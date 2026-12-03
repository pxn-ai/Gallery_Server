const fs = require('fs');
const path = require('path');
const sharp = require('sharp');
const ffmpeg = require('fluent-ffmpeg');
const exifr = require('exifr');
const config = require('./config');
const db = require('./db');
const { isHeic } = require('./heic');

const MEDIA_PATH = config.MEDIA_PATH;

// Supported extensions
const PHOTO_EXTS = new Set(['.jpg', '.jpeg', '.png', '.gif', '.webp', '.bmp', '.heic', '.heif', '.avif', '.dng']);
const VIDEO_EXTS = new Set(['.mp4', '.mov', '.avi', '.mkv', '.webm', '.m4v']);
const IGNORE_DIRS = new Set(['.gallery_trash', '.Spotlight-V100', '.Trashes', '.fseventsd', '@eaDir', '.DS_Store']);

function parseIso6709(str) {
  if (!str || typeof str !== 'string') return null;
  const m = str.match(/([+-]\d+(?:\.\d+)?)([+-]\d+(?:\.\d+)?)/);
  if (!m) return null;
  const lat = parseFloat(m[1]);
  const lng = parseFloat(m[2]);
  if (isNaN(lat) || isNaN(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180) return null;
  return { latitude: lat, longitude: lng };
}

/**
 * Get video metadata via ffprobe (dimensions, duration, creation_time, GPS)
 */
function probeVideo(filePath) {
  return new Promise((resolve) => {
    ffmpeg.ffprobe(filePath, (err, metadata) => {
      if (err) {
        resolve({ width: null, height: null, duration: null, dateTaken: null, latitude: null, longitude: null });
        return;
      }
      const videoStream = metadata.streams.find(s => s.codec_type === 'video');
      const formatTags = metadata.format?.tags || {};
      const streamTags = videoStream?.tags || {};

      let dateTaken = formatTags.creation_time || streamTags.creation_time || null;
      if (dateTaken) {
        const parsed = new Date(dateTaken);
        if (!isNaN(parsed)) dateTaken = parsed.toISOString();
      }

      const locStr =
        formatTags['com.apple.quicktime.location.ISO6709'] ||
        formatTags.location ||
        streamTags['com.apple.quicktime.location.ISO6709'] ||
        streamTags.location;
      const gps = parseIso6709(locStr);

      resolve({
        width: videoStream?.width || null,
        height: videoStream?.height || null,
        duration: metadata.format?.duration || null,
        dateTaken,
        latitude: gps ? gps.latitude : null,
        longitude: gps ? gps.longitude : null,
      });
    });
  });
}

/**
 * Get photo metadata via Sharp (dimensions) + exifr (EXIF date + GPS)
 */
async function probePhoto(filePath) {
  let width = null, height = null, dateTaken = null;
  let latitude = null, longitude = null;

  // Get dimensions via Sharp for non-HEIC files (Sharp lacks libde265 on Linux)
  if (!isHeic(filePath)) {
    try {
      const meta = await sharp(filePath).metadata();
      width = meta.width || null;
      height = meta.height || null;
    } catch (err) {
      console.warn(`  ⚠ Sharp metadata failed for: ${path.basename(filePath)} — ${err.message}`);
    }
  }

  // Get EXIF date + GPS + fallback dimensions via exifr (supports HEIC natively)
  try {
    const exif = await exifr.parse(filePath, {
      pick: [
        'DateTimeOriginal', 'CreateDate', 'ModifyDate',
        'GPSLatitude', 'GPSLongitude',
        'ExifImageWidth', 'ExifImageHeight', 'ImageWidth', 'ImageHeight', 'Orientation',
      ],
      translateValues: true,
      reviveValues: true,
    });

    if (exif) {
      if (!width || !height) {
        const w = exif.ExifImageWidth || exif.ImageWidth || null;
        const h = exif.ExifImageHeight || exif.ImageHeight || null;
        const orient = exif.Orientation;
        const isRotated =
          (typeof orient === 'number' && orient >= 5) ||
          (typeof orient === 'string' && /90|270/.test(orient));
        if (w && h) {
          width = isRotated ? h : w;
          height = isRotated ? w : h;
        }
      }

      // Date extraction — prefer DateTimeOriginal, fall back to CreateDate
      const dateVal = exif.DateTimeOriginal || exif.CreateDate || exif.ModifyDate;
      if (dateVal instanceof Date && !isNaN(dateVal)) {
        dateTaken = dateVal.toISOString();
      } else if (typeof dateVal === 'string') {
        dateTaken = dateVal;
      }

      // GPS extraction — exifr auto-converts to decimal degrees
      if (typeof exif.latitude === 'number' && typeof exif.longitude === 'number') {
        latitude = exif.latitude;
        longitude = exif.longitude;
      }
    }

    // If no GPS from main parse, try the dedicated gps() method
    if (latitude === null) {
      try {
        const gps = await exifr.gps(filePath);
        if (gps && typeof gps.latitude === 'number' && typeof gps.longitude === 'number') {
          latitude = gps.latitude;
          longitude = gps.longitude;
        }
      } catch (_) { /* no GPS data */ }
    }
  } catch (err) {
    console.warn(`  ⚠ EXIF parse failed for: ${path.basename(filePath)} — ${err.message}`);
  }

  return { width, height, dateTaken, latitude, longitude };
}

/**
 * Recursively collect media file paths
 */
function collectMediaFiles(dir) {
  const results = [];

  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch (err) {
    console.warn(`  ⚠ Cannot read directory: ${dir}`);
    return results;
  }

  for (const entry of entries) {
    if (IGNORE_DIRS.has(entry.name)) continue;

    const fullPath = path.join(dir, entry.name);

    if (entry.isDirectory()) {
      results.push(...collectMediaFiles(fullPath));
    } else if (entry.isFile()) {
      // Skip macOS resource fork files, hidden files, and AAE sidecar files
      if (entry.name.startsWith('._') || entry.name.startsWith('.')) continue;

      const ext = path.extname(entry.name).toLowerCase();

      // Skip Apple AAE edit sidecar files
      if (ext === '.aae') continue;

      if (PHOTO_EXTS.has(ext)) {
        results.push({ path: fullPath, type: 'photo' });
      } else if (VIDEO_EXTS.has(ext)) {
        results.push({ path: fullPath, type: 'video' });
      }
    }
  }

  return results;
}

/**
 * Scan all media and populate the database
 */
async function scanMedia(progressCallback) {
  console.log(`\n📂 Scanning media in: ${MEDIA_PATH}`);
  const startTime = Date.now();

  const files = collectMediaFiles(MEDIA_PATH);
  console.log(`   Found ${files.length} media files`);

  // Load all existing DB entries in one query instead of N individual lookups
  const existingRows = db.getAllMediaPathsAndSizes();
  const existingMap = new Map(existingRows.map(r => [r.file_path, r]));

  // Remove DB entries for files that no longer exist (never purge items safely stored in .gallery_trash)
  const currentPaths = new Set(files.map(f => f.path));
  let removed = 0;
  for (const existingRow of existingRows) {
    if (existingRow.deleted_at) continue;
    if (!currentPaths.has(existingRow.file_path)) {
      db.deleteFacesByMedia(existingRow.id);
      db.clearAiScanForMedia(existingRow.id);
      db.deleteByPath(existingRow.file_path);
      removed++;
    }
  }
  if (removed > 0) {
    console.log(`   🗑  Removed ${removed} stale entries`);
  }

  // Skip files already in DB (by file path + size match)
  let scanned = 0;
  let skipped = 0;
  let errors = 0;
  let gpsFound = 0;

  for (const file of files) {
    try {
      const stat = fs.statSync(file.path);
      const existing = existingMap.get(file.path);

      // Skip if already scanned and file size matches (hasn't changed)
      if (existing && existing.file_size === stat.size) {
        skipped++;
        continue;
      }

      // If file changed, clear its old AI scan data so it gets re-indexed
      if (existing && existing.file_size !== stat.size) {
        db.deleteFacesByMedia(existing.id);
        db.clearAiScanForMedia(existing.id);
      }

      let width = null, height = null, duration = null, dateTaken = null;
      let latitude = null, longitude = null;

      if (file.type === 'photo') {
        const meta = await probePhoto(file.path);
        width = meta.width;
        height = meta.height;
        dateTaken = meta.dateTaken;
        latitude = meta.latitude;
        longitude = meta.longitude;
        if (latitude !== null) gpsFound++;
      } else {
        const meta = await probeVideo(file.path);
        width = meta.width;
        height = meta.height;
        duration = meta.duration;
        dateTaken = meta.dateTaken;
        latitude = meta.latitude;
        longitude = meta.longitude;
        if (latitude !== null) gpsFound++;
      }

      db.upsertMedia({
        file_path: file.path,
        file_name: path.basename(file.path),
        media_type: file.type,
        file_size: stat.size,
        width,
        height,
        duration,
        date_taken: dateTaken,
        date_modified: stat.mtime.toISOString(),
        latitude: latitude,
        longitude: longitude,
      });

      scanned++;

      // Log progress every 100 files
      if (scanned % 100 === 0) {
        const pct = Math.round(((scanned + skipped) / files.length) * 100);
        console.log(`   📸 Scanned ${scanned} new files (${pct}% complete, ${gpsFound} with GPS)`);
        if (progressCallback) progressCallback(scanned, skipped, files.length);
      }
    } catch (err) {
      errors++;
      console.warn(`  ⚠ Error scanning ${path.basename(file.path)}: ${err.message}`);
    }
  }

  const livePairs = db.pairAllLivePhotos();

  const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);
  console.log(`\n✅ Scan complete in ${elapsed}s`);
  console.log(`   📸 ${scanned} new | ⏭ ${skipped} cached | 📍 ${gpsFound} GPS | 🎞 ${livePairs} Live Photos | ❌ ${errors} errors\n`);

  return { scanned, skipped, errors, total: files.length, gpsFound, livePairs };
}

/**
 * Index or refresh a single newly uploaded / moved media file immediately.
 */
async function indexSingleFile(filePath, fileHash = null) {
  const ext = path.extname(filePath).toLowerCase();
  const type = PHOTO_EXTS.has(ext) ? 'photo' : VIDEO_EXTS.has(ext) ? 'video' : null;
  if (!type) throw new Error(`Unsupported file format: ${ext}`);

  const stat = fs.statSync(filePath);
  let width = null, height = null, duration = null, dateTaken = null;
  let latitude = null, longitude = null;

  if (type === 'photo') {
    const meta = await probePhoto(filePath);
    ({ width, height, dateTaken, latitude, longitude } = meta);
  } else {
    const meta = await probeVideo(filePath);
    ({ width, height, duration, dateTaken, latitude, longitude } = meta);
  }

  db.upsertMedia({
    file_path: filePath,
    file_name: path.basename(filePath),
    media_type: type,
    file_size: stat.size,
    width,
    height,
    duration,
    date_taken: dateTaken,
    date_modified: stat.mtime.toISOString(),
    latitude,
    longitude,
  });

  const item = db.getMediaByPath(filePath);
  if (item && fileHash) {
    db.setFileHash(item.id, fileHash);
  }
  db.pairAllLivePhotos();
  return db.getMediaById(item.id);
}

module.exports = {
  scanMedia,
  collectMediaFiles,
  indexSingleFile,
  probePhoto,
  probeVideo,
  PHOTO_EXTS,
  VIDEO_EXTS,
};
