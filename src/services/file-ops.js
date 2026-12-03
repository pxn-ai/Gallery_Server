/**
 * Safe File Operations, 30-Day Recoverable Recycle Bin & Clutter Organizer Disk Moves
 *
 * Strict Invariant: Physical files are NEVER removed unless explicitly purging
 * already-trashed items (inside .gallery_trash or expired retention sweep).
 */
const fs = require('fs');
const path = require('path');
const config = require('../config');
const db = require('../db');
const { migrateCacheForMovedFile, purgeMediaCaches } = require('../thumbnailer');
const predictedStore = require('./predicted-locations');

let purgeInterval = null;

function resolveCollisionSafePath(targetDir, desiredName) {
  fs.mkdirSync(targetDir, { recursive: true });
  const ext = path.extname(desiredName);
  const base = path.basename(desiredName, ext);
  let candidate = path.join(targetDir, desiredName);
  let n = 1;
  while (fs.existsSync(candidate)) {
    candidate = path.join(targetDir, `${base}_${n}${ext}`);
    n++;
  }
  return candidate;
}

function moveFileAtomicWithFallback(srcPath, destPath) {
  if (!fs.existsSync(srcPath)) return false;
  fs.mkdirSync(path.dirname(destPath), { recursive: true });
  try {
    fs.renameSync(srcPath, destPath);
    return true;
  } catch (err) {
    if (err.code === 'EXDEV') {
      fs.copyFileSync(srcPath, destPath);
      fs.unlinkSync(srcPath);
      return true;
    }
    throw err;
  }
}

function sanitizeSubfolderRelative(rawFolder, fallback = '_Organized') {
  const cleaned = String(rawFolder || fallback)
    .replace(/\\/g, '/')
    .split('/')
    .map(seg => seg.trim())
    .filter(seg => seg && seg !== '.' && seg !== '..')
    .join('/');
  const rel = cleaned || fallback;
  const mediaRoot = path.resolve(config.MEDIA_PATH);
  const abs = path.resolve(mediaRoot, rel);
  if (abs !== mediaRoot && !abs.startsWith(mediaRoot + path.sep)) {
    throw new Error('Destination folder must reside inside MEDIA_PATH');
  }
  return { rel, abs };
}

function expandLiveCompanions(ids, { includeTrashed = false } = {}) {
  const cleanIds = db.sanitizeIdList ? db.sanitizeIdList(ids, 500) : ids;
  const rows = db.getMediaByIdsRaw(cleanIds);
  const idSet = new Set();
  const expanded = [];
  for (const row of rows) {
    if (!includeTrashed && row.deleted_at) continue;
    if (!idSet.has(row.id)) {
      idSet.add(row.id);
      expanded.push(row);
    }
    if (row.live_video_id && !idSet.has(row.live_video_id)) {
      const comp = db.getMediaById(row.live_video_id);
      if (comp && (includeTrashed || !comp.deleted_at) && !idSet.has(comp.id)) {
        idSet.add(comp.id);
        expanded.push(comp);
      }
    }
  }
  return expanded;
}

function trashMediaIds(ids) {
  const items = expandLiveCompanions(ids, { includeTrashed: false });
  if (items.length === 0) return { trashedIds: [], count: 0 };

  fs.mkdirSync(config.TRASH_DIR, { recursive: true });
  const nowIso = new Date().toISOString();
  const trashedIds = [];

  for (const item of items) {
    const safeName = `${item.id}_${path.basename(item.file_name || item.file_path)}`;
    const trashPath = resolveCollisionSafePath(config.TRASH_DIR, safeName);
    const oldPath = item.file_path;

    if (fs.existsSync(oldPath)) {
      moveFileAtomicWithFallback(oldPath, trashPath);
      migrateCacheForMovedFile(oldPath, trashPath);
    }

    db.markMediaTrashed(item.id, {
      originalPath: oldPath,
      trashPath,
      deletedAt: nowIso,
    });
    trashedIds.push(item.id);
  }

  db.cleanupStaleDuplicateGroups();
  return { trashedIds, count: trashedIds.length };
}

function restoreMediaIds(ids) {
  const items = expandLiveCompanions(ids, { includeTrashed: true }).filter(it => Boolean(it.deleted_at));
  if (items.length === 0) return { restoredIds: [], count: 0 };

  const restoredIds = [];
  for (const item of items) {
    const fallbackDir = path.join(config.MEDIA_PATH, config.UPLOAD_DIR_NAME, 'Restored');
    const desiredPath = item.original_path || path.join(fallbackDir, item.file_name);
    const targetDir = path.dirname(desiredPath);
    const targetPath = fs.existsSync(desiredPath)
      ? resolveCollisionSafePath(targetDir, path.basename(desiredPath))
      : (fs.mkdirSync(targetDir, { recursive: true }), desiredPath);

    if (fs.existsSync(item.file_path)) {
      moveFileAtomicWithFallback(item.file_path, targetPath);
      migrateCacheForMovedFile(item.file_path, targetPath);
    }

    db.restoreTrashedMedia(item.id, {
      filePath: targetPath,
      fileName: path.basename(targetPath),
    });
    restoredIds.push(item.id);
  }

  db.pairAllLivePhotos();
  return { restoredIds, count: restoredIds.length };
}

function purgeMediaIdsPermanently(ids) {
  const items = expandLiveCompanions(ids, { includeTrashed: true }).filter(it => Boolean(it.deleted_at));
  if (items.length === 0) return { purgedIds: [], count: 0 };

  const trashRoot = path.resolve(config.TRASH_DIR);
  const touchedPeople = new Set();
  const purgedIds = [];

  for (const item of items) {
    const resolvedPath = path.resolve(item.file_path || '');
    // Extra safety check: unlink physical file only inside .gallery_trash
    if (resolvedPath.startsWith(trashRoot + path.sep) && fs.existsSync(resolvedPath)) {
      try { fs.unlinkSync(resolvedPath); } catch (_) {}
    }

    const faces = db.getFacesByMedia(item.id);
    const faceIds = faces.map(f => f.id);
    for (const f of faces) {
      if (f.person_id) touchedPeople.add(f.person_id);
    }

    purgeMediaCaches(item.file_path, faceIds);
    db.deleteMediaPermanently(item.id);
    purgedIds.push(item.id);
  }

  predictedStore.deletePredictedEntriesRaw(purgedIds);
  for (const pid of touchedPeople) {
    db.updatePersonFaceCount(pid);
  }
  db.deleteEmptyPeople();

  return { purgedIds, count: purgedIds.length };
}

function getTrashRetentionDays() {
  const raw = db.getAppSetting('trash_retention_days', String(config.TRASH_RETENTION_DAYS));
  const n = parseInt(raw, 10);
  return Number.isFinite(n) && n >= 1 && n <= 365 ? n : config.TRASH_RETENTION_DAYS;
}

function runExpiredTrashSweep() {
  try {
    const autoPurge = db.getAppSetting('trash_auto_purge', '1');
    if (autoPurge === '0' || autoPurge === 'false') return { purged: 0 };

    const days = getTrashRetentionDays();
    const expired = db.getExpiredTrashMedia(days);
    if (expired.length === 0) return { purged: 0 };

    const res = purgeMediaIdsPermanently(expired.map(r => r.id));
    if (res.count > 0) {
      console.log(`🗑 Auto-purged ${res.count} expired item(s) older than ${days} days from Trash`);
    }
    return { purged: res.count };
  } catch (err) {
    console.warn(`⚠ Trash auto-purge sweep failed: ${err.message}`);
    return { purged: 0, error: err.message };
  }
}

function startTrashAutoPurgeScheduler() {
  runExpiredTrashSweep();
  if (!purgeInterval) {
    purgeInterval = setInterval(runExpiredTrashSweep, 12 * 3600 * 1000);
    if (typeof purgeInterval.unref === 'function') purgeInterval.unref();
  }
}

function moveClutterMediaOnDisk(mediaItem, targetSubfolder) {
  const { rel, abs: destDir } = sanitizeSubfolderRelative(targetSubfolder, '_Organized');
  const items = [mediaItem];
  if (mediaItem.live_video_id) {
    const comp = db.getMediaById(mediaItem.live_video_id);
    if (comp && !comp.deleted_at) items.push(comp);
  }

  const movedPaths = [];
  for (const it of items) {
    const oldPath = it.file_path;
    const oldDir = path.dirname(oldPath);
    if (path.resolve(oldDir) === destDir) {
      movedPaths.push({ id: it.id, filePath: oldPath, fileName: it.file_name });
      continue;
    }
    const destPath = resolveCollisionSafePath(destDir, it.file_name || path.basename(oldPath));
    if (fs.existsSync(oldPath)) {
      moveFileAtomicWithFallback(oldPath, destPath);
      migrateCacheForMovedFile(oldPath, destPath);
    }
    db.updateMediaFilePath(it.id, {
      filePath: destPath,
      fileName: path.basename(destPath),
    });
    movedPaths.push({ id: it.id, filePath: destPath, fileName: path.basename(destPath), folder: rel });
  }
  return movedPaths;
}

const mime = require('mime-types');

function streamVideoFile(req, res, filePath, cacheControl = 'public, max-age=86400') {
  if (!fs.existsSync(filePath)) {
    return res.status(404).json({ error: 'Media file not found on disk' });
  }
  const stat = fs.statSync(filePath);
  const fileSize = stat.size;
  const mimeType = mime.lookup(filePath) || 'video/mp4';
  const range = req.headers.range;

  if (range) {
    const parts = range.replace(/bytes=/, '').split('-');
    const start = parts[0] ? parseInt(parts[0], 10) : 0;
    const end = parts[1] ? parseInt(parts[1], 10) : fileSize - 1;

    if (isNaN(start) || isNaN(end) || start < 0 || start >= fileSize || end >= fileSize || start > end) {
      res.status(416).set('Content-Range', `bytes */${fileSize}`).end();
      return;
    }

    const chunkSize = end - start + 1;
    res.writeHead(206, {
      'Content-Range': `bytes ${start}-${end}/${fileSize}`,
      'Accept-Ranges': 'bytes',
      'Content-Length': chunkSize,
      'Content-Type': mimeType,
      'Cache-Control': cacheControl,
    });

    const stream = fs.createReadStream(filePath, { start, end });
    stream.on('error', () => {
      if (!res.writableEnded) res.end();
    });
    res.on('close', () => stream.destroy());
    stream.pipe(res);
  } else {
    res.writeHead(200, {
      'Content-Length': fileSize,
      'Content-Type': mimeType,
      'Accept-Ranges': 'bytes',
      'Cache-Control': cacheControl,
    });

    const stream = fs.createReadStream(filePath);
    stream.on('error', () => {
      if (!res.writableEnded) res.end();
    });
    res.on('close', () => stream.destroy());
    stream.pipe(res);
  }
}

module.exports = {
  resolveCollisionSafePath,
  moveFileAtomicWithFallback,
  sanitizeSubfolderRelative,
  trashMediaIds,
  restoreMediaIds,
  purgeMediaIdsPermanently,
  getTrashRetentionDays,
  runExpiredTrashSweep,
  startTrashAutoPurgeScheduler,
  moveClutterMediaOnDisk,
  streamVideoFile,
};
