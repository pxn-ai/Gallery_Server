/**
 * Standalone Always-On Duplicate Detection Daemon
 *
 * Runs persistently in the background — even when server.js is stopped.
 * Strict Safety Rule: NEVER deletes, moves, or modifies any user file.
 *
 * Two-stage Raspberry Pi friendly detection:
 *   1. Exact duplicates: group by identical file_size first, compute SHA-256 only on collisions
 *   2. Visual/near duplicates: compute 64-bit dHash on thumbnails, multi-index band matching
 */
require('../config');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const sharp = require('sharp');
const config = require('../config');
const db = require('../db');
const { getThumbnail } = require('../thumbnailer');

sharp.concurrency(2);
sharp.cache({ memory: 16, files: 6, items: 30 });

const CACHE_DIR = path.join(config.ROOT_DIR, '.gallery_cache');
const PID_FILE = path.join(CACHE_DIR, 'duplicate-indexer.pid');
const ACTIVE_MODEL = 'SHA-256 + 64-bit dHash';

const SENSITIVITY_DIST = {
  strict: 3,
  balanced: 6,
  loose: 9,
};

let shouldStop = false;
let startedAt = new Date().toISOString();
let errorCount = 0;
let lastError = null;
let currentFile = null;
let avgMsPerItem = 0;
let lastSensitivity = null;
let lastVisualGroupCountSig = '';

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
      return cmd.includes('duplicate-daemon.js');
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
      console.log(`🪞 Duplicate daemon already running (PID ${existingPid}). Exiting duplicate.`);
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
      .prepare(`SELECT COUNT(*) as c FROM media WHERE deleted_at IS NULL AND COALESCE(is_hidden, 0) = 0 AND COALESCE(is_live_companion, 0) = 0`)
      .get().c;
    const processed = db.db
      .prepare(`SELECT COUNT(*) as c FROM media WHERE deleted_at IS NULL AND COALESCE(is_hidden, 0) = 0 AND COALESCE(is_live_companion, 0) = 0 AND phash IS NOT NULL`)
      .get().c;
    const status = statusOverride || (!running ? 'stopped' : currentFile ? 'running' : 'idle');

    db.upsertWorkerState('duplicate', {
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

function computeFileSha256(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('data', chunk => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
    stream.on('error', reject);
  });
}

async function computeDHashHex(mediaItem) {
  const thumbPath = await getThumbnail(mediaItem, { priority: 'low' });
  if (!thumbPath || !fs.existsSync(thumbPath)) return 'unhashable';

  const buf = await sharp(thumbPath, { failOn: 'none' })
    .greyscale()
    .resize(9, 8, { fit: 'fill' })
    .raw()
    .toBuffer();

  if (!buf || buf.length < 72) return 'unhashable';

  let hi = 0;
  let lo = 0;
  let bitIdx = 0;
  for (let row = 0; row < 8; row++) {
    const base = row * 9;
    for (let col = 0; col < 8; col++) {
      const bit = buf[base + col] > buf[base + col + 1] ? 1 : 0;
      if (bitIdx < 32) hi = ((hi << 1) | bit) >>> 0;
      else lo = ((lo << 1) | bit) >>> 0;
      bitIdx++;
    }
  }
  return hi.toString(16).padStart(8, '0') + lo.toString(16).padStart(8, '0');
}

function popcount32(v) {
  v = v - ((v >>> 1) & 0x55555555);
  v = (v & 0x33333333) + ((v >>> 2) & 0x33333333);
  return (((v + (v >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24;
}

function hammingDist(aHi, aLo, bHi, bLo) {
  return popcount32((aHi ^ bHi) >>> 0) + popcount32((aLo ^ bLo) >>> 0);
}

const RAW_PREF_EXT = { '.dng': 5, '.heic': 4, '.heif': 4, '.png': 3, '.webp': 2, '.jpg': 1, '.jpeg': 1 };

function selectRecommendedKeepId(items) {
  let best = items[0];
  let bestScore = -1e18;
  for (const it of items) {
    const pixels = (it.width || 0) * (it.height || 0);
    const ext = path.extname(it.file_name || '').toLowerCase();
    const extBonus = (RAW_PREF_EXT[ext] || 0) * 1e6;
    const exifBonus = it.date_taken ? 5e5 : 0;
    const sizeScore = Math.min(it.file_size || 0, 5e8) / 1000;
    const score = pixels + extBonus + exifBonus + sizeScore - it.id * 0.001;
    if (score > bestScore) {
      bestScore = score;
      best = it;
    }
  }
  return best.id;
}

async function detectExactDuplicates() {
  const sizeBuckets = db.db
    .prepare(
      `SELECT file_size FROM media
       WHERE deleted_at IS NULL AND COALESCE(is_hidden, 0) = 0 AND COALESCE(is_live_companion, 0) = 0 AND file_size > 128
       GROUP BY file_size
       HAVING COUNT(*) > 1`
    )
    .all();

  const exactPairKeys = new Set();
  for (const bucket of sizeBuckets) {
    if (shouldStop) break;
    const candidates = db.db
      .prepare(
        `SELECT id, file_path, file_name, media_type, file_size, width, height, duration, date_taken, date_modified, file_hash
         FROM media
         WHERE file_size = ? AND deleted_at IS NULL AND COALESCE(is_hidden, 0) = 0 AND COALESCE(is_live_companion, 0) = 0`
      )
      .all(bucket.file_size);

    const byHash = new Map();
    for (const c of candidates) {
      if (shouldStop) break;
      let hash = c.file_hash;
      if (!hash && fs.existsSync(c.file_path)) {
        try {
          currentFile = `sha256: ${c.file_name}`;
          updateState(true, 'running');
          hash = await computeFileSha256(c.file_path);
          db.setFileHash(c.id, hash);
        } catch (_) {
          continue;
        }
      }
      if (!hash) continue;
      if (!byHash.has(hash)) byHash.set(hash, []);
      byHash.get(hash).push(c);
    }

    for (const grp of byHash.values()) {
      if (grp.length < 2) continue;
      const sortedIds = grp.map(g => g.id).sort((a, b) => a - b);
      for (let i = 0; i < sortedIds.length; i++) {
        for (let j = i + 1; j < sortedIds.length; j++) {
          exactPairKeys.add(`${sortedIds[i]}:${sortedIds[j]}`);
        }
      }
      const keepId = selectRecommendedKeepId(grp);
      db.upsertDuplicateGroup({
        groupSig: `exact:${sortedIds.join(',')}`,
        matchType: 'exact',
        maxDistance: 0,
        similarity: 1.0,
        recommendedKeepId: keepId,
        mediaIds: sortedIds,
      });
    }
  }
  return exactPairKeys;
}

// 10 disjoint bit segments summing to 64 bits (4x7-bit + 6x6-bit).
// Pigeonhole principle: any 64-bit hashes with Hamming distance <= 9 match on >= 1 segment!
const BAND_SPECS = [
  { hi: true, shift: 25, mask: 0x7f },
  { hi: true, shift: 18, mask: 0x7f },
  { hi: true, shift: 11, mask: 0x7f },
  { hi: true, shift: 4, mask: 0x7f },
  { hi: true, shift: 0, mask: 0x0f, loShift: 30, loMask: 0x03 }, // bridges bits 28..33 (6 bits)
  { hi: false, shift: 24, mask: 0x3f },
  { hi: false, shift: 18, mask: 0x3f },
  { hi: false, shift: 12, mask: 0x3f },
  { hi: false, shift: 6, mask: 0x3f },
  { hi: false, shift: 0, mask: 0x3f },
];

function extractBandKey(bandIdx, hi, lo) {
  const b = BAND_SPECS[bandIdx];
  if (b.loShift !== undefined) {
    return (((hi & b.mask) << 2) | ((lo >>> b.loShift) & b.loMask)) >>> 0;
  }
  const word = b.hi ? hi : lo;
  return (word >>> b.shift) & b.mask;
}

async function detectSimilarDuplicates(exactPairKeys) {
  const sensitivityRaw = (db.getAppSetting('duplicate_sensitivity', 'balanced') || 'balanced').toLowerCase();
  const maxDist = SENSITIVITY_DIST[sensitivityRaw] ?? SENSITIVITY_DIST.balanced;
  if (lastSensitivity && lastSensitivity !== sensitivityRaw) {
    db.clearPendingSimilarDuplicateGroups();
    lastVisualGroupCountSig = '';
  }
  lastSensitivity = sensitivityRaw;

  const rows = db.db
    .prepare(
      `SELECT id, file_name, media_type, file_size, width, height, duration, date_taken, date_modified, phash
       FROM media
       WHERE deleted_at IS NULL AND COALESCE(is_hidden, 0) = 0 AND COALESCE(is_live_companion, 0) = 0 AND LENGTH(phash) = 16`
    )
    .all();

  const sig = `${sensitivityRaw}:${rows.length}:${exactPairKeys.size}`;
  if (sig === lastVisualGroupCountSig) return;

  const parsed = rows.map(r => {
    const hi = parseInt(r.phash.slice(0, 8), 16) >>> 0;
    const lo = parseInt(r.phash.slice(8, 16), 16) >>> 0;
    const ar = r.width && r.height ? r.width / r.height : null;
    return { ...r, hi, lo, ar };
  });

  // Build 10 Pigeonhole buckets
  const tables = Array.from({ length: BAND_SPECS.length }, () => new Map());
  for (let i = 0; i < parsed.length; i++) {
    const it = parsed[i];
    for (let b = 0; b < BAND_SPECS.length; b++) {
      const k = extractBandKey(b, it.hi, it.lo);
      let list = tables[b].get(k);
      if (!list) {
        list = [];
        tables[b].set(k, list);
      }
      list.push(i);
    }
  }

  const adj = new Map();
  const checkedPairs = new Set();

  for (let i = 0; i < parsed.length; i++) {
    if (shouldStop) return;
    const a = parsed[i];
    for (let b = 0; b < BAND_SPECS.length; b++) {
      const k = extractBandKey(b, a.hi, a.lo);
      const bucket = tables[b].get(k);
      if (!bucket || bucket.length < 2) continue;

      for (const j of bucket) {
        if (j <= i) continue;
        const pKey = `${i}:${j}`;
        if (checkedPairs.has(pKey)) continue;
        checkedPairs.add(pKey);

        const c = parsed[j];
        if (a.media_type !== c.media_type) continue;
        if (a.ar && c.ar && Math.abs(a.ar - c.ar) > 0.18) continue;
        if (a.media_type === 'video' && a.duration && c.duration && Math.abs(a.duration - c.duration) > 2.5) continue;

        const minId = Math.min(a.id, c.id);
        const maxId = Math.max(a.id, c.id);
        if (exactPairKeys.has(`${minId}:${maxId}`)) continue;

        const d = hammingDist(a.hi, a.lo, c.hi, c.lo);
        if (d <= maxDist) {
          if (!adj.has(i)) adj.set(i, []);
          if (!adj.has(j)) adj.set(j, []);
          adj.get(i).push({ idx: j, dist: d });
          adj.get(j).push({ idx: i, dist: d });
        }
      }
    }
    if (i % 500 === 0) await sleep(5);
  }

  // Extract bounded connected components
  const visited = new Set();
  for (const startIdx of adj.keys()) {
    if (visited.has(startIdx) || shouldStop) continue;
    const queue = [startIdx];
    const comp = [];
    let maxClusterDist = 0;
    visited.add(startIdx);

    while (queue.length > 0 && comp.length < 12) {
      const cur = queue.shift();
      comp.push(parsed[cur]);
      for (const edge of adj.get(cur) || []) {
        maxClusterDist = Math.max(maxClusterDist, edge.dist);
        if (!visited.has(edge.idx) && comp.length + queue.length < 12) {
          visited.add(edge.idx);
          queue.push(edge.idx);
        }
      }
    }

    if (comp.length >= 2) {
      const sortedIds = comp.map(m => m.id).sort((a, b) => a - b);
      const keepId = selectRecommendedKeepId(comp);
      const similarity = Math.max(0.5, Math.round((1 - maxClusterDist / 64) * 100) / 100);
      db.upsertDuplicateGroup({
        groupSig: `sim:${sortedIds.join(',')}`,
        matchType: 'similar',
        maxDistance: maxClusterDist,
        similarity,
        recommendedKeepId: keepId,
        mediaIds: sortedIds,
      });
    }
  }

  lastVisualGroupCountSig = sig;
}

async function main() {
  acquirePidLock();
  updateState(true, 'running');

  const shutdown = () => {
    if (shouldStop) return;
    shouldStop = true;
    console.log('\n🪞 Duplicate detection daemon shutting down...');
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  console.log(`🪞 Duplicate daemon started (PID ${process.pid})`);

  while (!shouldStop) {
    try {
      db.cleanupStaleDuplicateGroups();
      const exactPairKeys = await detectExactDuplicates();

      // Hash batch of unhashed items (up to 60 per pass)
      const pendingHash = db.db
        .prepare(
          `SELECT id, file_path, file_name, media_type, rotation_override
           FROM media
           WHERE deleted_at IS NULL AND COALESCE(is_hidden, 0) = 0 AND COALESCE(is_live_companion, 0) = 0 AND phash IS NULL
           ORDER BY COALESCE(date_taken, date_modified) DESC
           LIMIT 60`
        )
        .all();

      for (const item of pendingHash) {
        if (shouldStop) break;
        currentFile = item.file_name;
        const t0 = Date.now();
        try {
          if (!fs.existsSync(item.file_path)) {
            db.setPhash(item.id, 'missing');
            continue;
          }
          const dhash = await computeDHashHex(item);
          db.setPhash(item.id, dhash);
          const elapsed = Date.now() - t0;
          avgMsPerItem = avgMsPerItem ? avgMsPerItem * 0.85 + elapsed * 0.15 : elapsed;
        } catch (err) {
          db.setPhash(item.id, 'unhashable');
          errorCount++;
          lastError = err.message;
        }
        updateState(true, 'running');
        await sleep(30);
      }

      if (!shouldStop) {
        currentFile = null;
        await detectSimilarDuplicates(exactPairKeys);
        updateState(true, pendingHash.length > 0 ? 'running' : 'idle');
      }

      await sleep(pendingHash.length > 0 ? 400 : 12000);
    } catch (err) {
      errorCount++;
      lastError = err.message;
      console.error(`   ⚠ Duplicate daemon error: ${err.message}`);
      updateState(true, 'error');
      await sleep(5000);
    }
  }

  currentFile = null;
  updateState(false, 'stopped');
  releasePidLock();
  console.log('👋 Duplicate daemon stopped cleanly');
  process.exit(0);
}

main().catch((err) => {
  errorCount++;
  lastError = err.message;
  updateState(false, 'error');
  releasePidLock();
  console.error('Duplicate daemon fatal error:', err);
  process.exit(1);
});
