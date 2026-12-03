/**
 * Standalone Always-On Clutter & Document Organizer Daemon
 *
 * Runs persistently in the background — even when server.js is stopped.
 * Strict Safety Rule: NEVER moves, renames, or deletes user files automatically.
 *
 * Classifies clutter via lightweight Raspberry Pi friendly hybrid heuristics:
 *   - Filename & path patterns (Screenshots, Scans, Receipts, WhatsApp/Telegram)
 *   - Missing EXIF camera Make/Model + screen aspect ratios
 *   - FastVLM/ai_caption keyword signals when available
 *   - Sharp 96x96 RGB luminance, low chroma saturation & text-edge density statistics
 */
require('../config');
const fs = require('fs');
const path = require('path');
const sharp = require('sharp');
const exifr = require('exifr');
const config = require('../config');
const db = require('../db');
const { getThumbnail } = require('../thumbnailer');

sharp.concurrency(2);
sharp.cache({ memory: 16, files: 6, items: 30 });

const CACHE_DIR = path.join(config.ROOT_DIR, '.gallery_cache');
const PID_FILE = path.join(CACHE_DIR, 'clutter-indexer.pid');
const ACTIVE_MODEL = 'EXIF + Vision Heuristics + FastVLM';

const SCREENSHOT_NAME_RE = /(screenshot|screen[_\s-]?shot|scrn|screen[_\s-]?capture|captura)/i;
const DOCUMENT_NAME_RE = /(?:^|[\s_-])(scan|scanned|receipt|invoice|bill|document|doc|notes|whiteboard|slide|syllabus|timetable|certificate|form|prescription)(?:[\s_.-]|$)/i;
const CHAT_NAME_RE = /^(IMG-\d{8}-WA\d+|VID-\d{8}-WA\d+|FB_IMG_|photo_\d{4}-\d{2}-\d{2}|received_\d+|Screenshot_)/i;
const CHAT_PATH_RE = /(whatsapp|telegram|messenger|viber|signal|downloads)/i;
const DOC_CAPTION_RE = /\b(document|receipt|invoice|handwritten|text page|whiteboard|presentation slide|flyer|poster|notice|letter|form|certificate|printed page|map of land|plan of|diagram|notebook|worksheet|schedule of)\b/i;
const SCREENSHOT_CAPTION_RE = /\b(screenshot|user interface|app screen|browser window|phone screen|menu screen)\b/i;

const COMMON_SCREEN_DIMS = new Set([
  '1080x1920', '1080x2400', '1080x2340', '1080x2280', '1170x2532', '1179x2556',
  '1284x2778', '1290x2796', '1206x2622', '1320x2868', '1440x3200', '1440x3088',
  '750x1334', '828x1792', '1242x2688', '1920x1080', '2560x1440', '2560x1600',
  '2880x1800', '3024x1964', '3840x2160', '1366x768', '1280x720', '1440x900',
]);

let shouldStop = false;
let startedAt = new Date().toISOString();
let errorCount = 0;
let lastError = null;
let currentFile = null;
let avgMsPerItem = 0;

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function isPidDaemonAlive(pid) {
  if (!pid || pid === process.pid) return false;
  try {
    process.kill(pid, 0);
    const cmdlinePath = `/proc/${pid}/cmdline`;
    if (fs.existsSync(cmdlinePath)) {
      const cmd = fs.readFileSync(cmdlinePath, 'utf8').replace(/\0/g, ' ');
      return cmd.includes('clutter-daemon.js');
    }
    return true;
  } catch (err) {
    return err.code === 'EPERM';
  }
}

function acquirePidLock() {
  fs.mkdirSync(CACHE_DIR, { recursive: true });
  if (fs.existsSync(PID_FILE)) {
    const existingPid = parseInt(fs.readFileSync(PID_FILE, 'utf8').trim(), 10);
    if (isPidDaemonAlive(existingPid)) {
      console.log(`🗂 Clutter organizer daemon already running (PID ${existingPid}). Exiting duplicate.`);
      process.exit(0);
    }
  }
  fs.writeFileSync(PID_FILE, `${process.pid}\n`);
}

function releasePidLock() {
  try {
    if (fs.existsSync(PID_FILE)) {
      const pid = parseInt(fs.readFileSync(PID_FILE, 'utf8').trim(), 10);
      if (pid === process.pid) fs.unlinkSync(PID_FILE);
    }
  } catch (_) {}
}

function updateState(running, statusOverride = null) {
  try {
    const total = db.db
      .prepare(`SELECT COUNT(*) as c FROM media WHERE media_type = 'photo' AND deleted_at IS NULL AND COALESCE(is_hidden, 0) = 0 AND COALESCE(is_live_companion, 0) = 0 AND COALESCE(is_archived, 0) = 0`)
      .get().c;
    const processed = db.db
      .prepare(`SELECT COUNT(*) as c FROM clutter_suggestions cs JOIN media m ON m.id = cs.media_id WHERE m.deleted_at IS NULL AND COALESCE(m.is_hidden, 0) = 0`)
      .get().c;
    const status = statusOverride || (!running ? 'stopped' : currentFile ? 'running' : 'idle');

    db.upsertWorkerState('clutter', {
      status,
      running,
      pid: process.pid,
      currentFile,
      startedAt,
      processed,
      total,
      errors: errorCount,
      lastError,
      activeModel: ACTIVE_MODEL,
      avgMsPerItem: Math.round(avgMsPerItem),
      mode: 'daemon',
    });
  } catch (_) {}
}

async function inspectExifCamera(filePath) {
  try {
    const exif = await exifr.parse(filePath, {
      pick: ['Make', 'Model', 'Software', 'UserComment'],
      translateValues: false,
      reviveValues: false,
    });
    return {
      hasCamera: Boolean(exif && (exif.Make || exif.Model)),
      software: exif?.Software ? String(exif.Software) : '',
    };
  } catch (_) {
    return { hasCamera: false, software: '' };
  }
}

async function analyzeImageVisionStats(mediaItem) {
  const thumbPath = await getThumbnail(mediaItem, { priority: 'low' });
  if (!thumbPath || !fs.existsSync(thumbPath)) return null;

  const size = 96;
  const buf = await sharp(thumbPath, { failOn: 'none' })
    .resize(size, size, { fit: 'fill' })
    .removeAlpha()
    .raw()
    .toBuffer();

  const totalPx = size * size;
  let brightCount = 0;
  let darkInkCount = 0;
  let lowSatCount = 0;
  let edgeCount = 0;

  const luma = new Float32Array(totalPx);
  for (let i = 0; i < totalPx; i++) {
    const r = buf[i * 3];
    const g = buf[i * 3 + 1];
    const b = buf[i * 3 + 2];
    const maxC = Math.max(r, g, b);
    const minC = Math.min(r, g, b);
    const sat = maxC > 0 ? (maxC - minC) / maxC : 0;
    const y = 0.299 * r + 0.587 * g + 0.114 * b;
    luma[i] = y;
    if (y >= 200) brightCount++;
    else if (y <= 85) darkInkCount++;
    if (sat <= 0.16) lowSatCount++;
  }

  for (let y = 0; y < size - 1; y++) {
    const rowOff = y * size;
    for (let x = 0; x < size - 1; x++) {
      const c = luma[rowOff + x];
      const dx = Math.abs(c - luma[rowOff + x + 1]);
      const dy = Math.abs(c - luma[rowOff + size + x]);
      if (dx > 28 || dy > 28) edgeCount++;
    }
  }

  return {
    brightRatio: brightCount / totalPx,
    darkInkRatio: darkInkCount / totalPx,
    lowSatRatio: lowSatCount / totalPx,
    edgeRatio: edgeCount / totalPx,
  };
}

async function classifyMedia(mediaItem) {
  const baseFolder = db.getAppSetting('clutter_base_folder', '_Organized') || '_Organized';
  const fileName = mediaItem.file_name || path.basename(mediaItem.file_path);
  const ext = path.extname(fileName).toLowerCase();
  const dimKey = mediaItem.width && mediaItem.height ? `${mediaItem.width}x${mediaItem.height}` : '';
  const swapDimKey = mediaItem.width && mediaItem.height ? `${mediaItem.height}x${mediaItem.width}` : '';
  const caption = (mediaItem.ai_caption || mediaItem.user_caption || '').trim();

  // 1. Filename / Caption quick hits
  if (SCREENSHOT_NAME_RE.test(fileName) || SCREENSHOT_CAPTION_RE.test(caption)) {
    return {
      category: 'screenshots',
      confidence: 0.94,
      reason: SCREENSHOT_NAME_RE.test(fileName)
        ? 'Screenshot filename pattern detected'
        : 'AI caption identifies screen capture',
      suggestedAlbum: 'Screenshots',
      suggestedFolder: `${baseFolder}/Screenshots`,
      status: 'pending',
    };
  }

  const exif = await inspectExifCamera(mediaItem.file_path);

  if (!exif.hasCamera && ext === '.png' && (COMMON_SCREEN_DIMS.has(dimKey) || COMMON_SCREEN_DIMS.has(swapDimKey))) {
    return {
      category: 'screenshots',
      confidence: 0.89,
      reason: `Device display PNG (${mediaItem.width}×${mediaItem.height}) without camera EXIF`,
      suggestedAlbum: 'Screenshots',
      suggestedFolder: `${baseFolder}/Screenshots`,
      status: 'pending',
    };
  }

  if (DOCUMENT_NAME_RE.test(fileName) || DOC_CAPTION_RE.test(caption)) {
    return {
      category: 'documents',
      confidence: DOC_CAPTION_RE.test(caption) ? 0.92 : 0.85,
      reason: DOC_CAPTION_RE.test(caption)
        ? 'AI caption identifies document, plan, or text page'
        : 'Document/scan filename pattern detected',
      suggestedAlbum: 'Documents & Notes',
      suggestedFolder: `${baseFolder}/Documents`,
      status: 'pending',
    };
  }

  const stats = await analyzeImageVisionStats(mediaItem);

  // Vision check for documents/notes/whiteboards (bright background, low color saturation, crisp ink edges)
  if (
    stats &&
    stats.brightRatio >= 0.48 &&
    stats.lowSatRatio >= 0.72 &&
    stats.edgeRatio >= 0.08 &&
    stats.edgeRatio <= 0.55 &&
    (!exif.hasCamera || stats.brightRatio >= 0.6)
  ) {
    return {
      category: 'documents',
      confidence: Math.min(0.93, Math.round((0.62 + stats.brightRatio * 0.25 + stats.lowSatRatio * 0.1) * 100) / 100),
      reason: `Document/page profile (${Math.round(stats.brightRatio * 100)}% light background, ${Math.round(stats.edgeRatio * 100)}% crisp edges)`,
      suggestedAlbum: 'Documents & Notes',
      suggestedFolder: `${baseFolder}/Documents`,
      status: 'pending',
    };
  }

  // Screenshots via un-EXIFed PNG with sharp UI edges
  if (!exif.hasCamera && ext === '.png' && stats && stats.edgeRatio >= 0.09) {
    return {
      category: 'screenshots',
      confidence: 0.8,
      reason: 'PNG graphics/UI without camera metadata',
      suggestedAlbum: 'Screenshots',
      suggestedFolder: `${baseFolder}/Screenshots`,
      status: 'pending',
    };
  }

  // Saved / Chat Media (WhatsApp, Telegram, low-res un-EXIFed web saves)
  if (CHAT_NAME_RE.test(fileName) || CHAT_PATH_RE.test(mediaItem.file_path || '')) {
    return {
      category: 'chat_saved',
      confidence: 0.88,
      reason: 'Messaging app / web download naming pattern',
      suggestedAlbum: 'Saved & Chat Media',
      suggestedFolder: `${baseFolder}/Saved_Chat`,
      status: 'pending',
    };
  }

  const maxDim = Math.max(mediaItem.width || 0, mediaItem.height || 0);
  if (!exif.hasCamera && !mediaItem.date_taken && maxDim > 0 && maxDim <= 1280 && (mediaItem.file_size || 0) < 260 * 1024) {
    return {
      category: 'chat_saved',
      confidence: 0.72,
      reason: `Compressed non-camera image (${mediaItem.width}×${mediaItem.height}, missing EXIF)`,
      suggestedAlbum: 'Saved & Chat Media',
      suggestedFolder: `${baseFolder}/Saved_Chat`,
      status: 'pending',
    };
  }

  return {
    category: 'none',
    confidence: 0,
    reason: null,
    suggestedAlbum: null,
    suggestedFolder: null,
    status: 'dismissed',
  };
}

async function main() {
  acquirePidLock();
  updateState(true, 'running');

  const shutdown = () => {
    if (shouldStop) return;
    shouldStop = true;
    console.log('\n🗂 Clutter organizer daemon shutting down...');
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  console.log(`🗂 Clutter organizer daemon started (PID ${process.pid})`);

  while (!shouldStop) {
    try {
      // Pick photos not yet evaluated OR 'none' entries whose caption arrived after evaluation
      const pending = db.db
        .prepare(
          `SELECT m.* FROM media m
           LEFT JOIN clutter_suggestions cs ON cs.media_id = m.id
           WHERE m.media_type = 'photo'
             AND m.deleted_at IS NULL
             AND COALESCE(m.is_hidden, 0) = 0
             AND COALESCE(m.is_live_companion, 0) = 0
             AND COALESCE(m.is_archived, 0) = 0
             AND (
               cs.media_id IS NULL
               OR (cs.category = 'none' AND m.caption_updated_at IS NOT NULL AND m.caption_updated_at > cs.scanned_at)
             )
           ORDER BY COALESCE(m.date_taken, m.date_modified) DESC, m.id DESC
           LIMIT 40`
        )
        .all();

      if (pending.length === 0) {
        currentFile = null;
        updateState(true, 'idle');
        await sleep(12000);
        continue;
      }

      for (const item of pending) {
        if (shouldStop) break;
        currentFile = item.file_name;
        const t0 = Date.now();
        try {
          if (!fs.existsSync(item.file_path)) {
            db.upsertClutterSuggestion({ mediaId: item.id, category: 'none', status: 'dismissed' });
            continue;
          }
          const result = await classifyMedia(item);
          db.upsertClutterSuggestion({ mediaId: item.id, ...result });
          const elapsed = Date.now() - t0;
          avgMsPerItem = avgMsPerItem ? avgMsPerItem * 0.85 + elapsed * 0.15 : elapsed;
        } catch (err) {
          db.upsertClutterSuggestion({ mediaId: item.id, category: 'none', status: 'dismissed' });
          errorCount++;
          lastError = err.message;
        }
        updateState(true, 'running');
        await sleep(30);
      }

      currentFile = null;
      await sleep(300);
    } catch (err) {
      errorCount++;
      lastError = err.message;
      console.error(`   ⚠ Clutter daemon error: ${err.message}`);
      updateState(true, 'error');
      await sleep(5000);
    }
  }

  currentFile = null;
  updateState(false, 'stopped');
  releasePidLock();
  console.log('👋 Clutter daemon stopped cleanly');
  process.exit(0);
}

main().catch((err) => {
  errorCount++;
  lastError = err.message;
  updateState(false, 'error');
  releasePidLock();
  console.error('Clutter daemon fatal error:', err);
  process.exit(1);
});
