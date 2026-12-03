const fs = require('fs');
const path = require('path');
const sharp = require('sharp');
const { execFile } = require('child_process');
const crypto = require('crypto');
const db = require('./db');
const { isHeic, decodeHeicThumbnailToFile, decodeHeicToJpeg } = require('./heic');

// Tune Sharp for Raspberry Pi 5 (4 cores, 4 GB RAM)
sharp.concurrency(2);
sharp.cache({ memory: 32, files: 10, items: 60 });

const CACHE_DIR = path.join(__dirname, '..', '.gallery_cache');
const THUMB_DIR = path.join(CACHE_DIR, 'thumbs');
const PREVIEW_DIR = path.join(CACHE_DIR, 'previews');
const FULL_DIR = path.join(CACHE_DIR, 'full');
const FACE_DIR = path.join(CACHE_DIR, 'faces');

[THUMB_DIR, PREVIEW_DIR, FULL_DIR, FACE_DIR].forEach(dir => {
  fs.mkdirSync(dir, { recursive: true });
});

const THUMB_SIZE = 320;
const PREVIEW_SIZE = 1400;
const JPEG_QUALITY = 78;
const MAX_CONCURRENCY = 3;

const NEEDS_CONVERSION = new Set(['.heic', '.heif', '.dng', '.avif']);

// In-memory cache index sets to eliminate repeated fs.existsSync syscalls
const cachedThumbs = new Set();
const cachedPreviews = new Set();
const cachedFaces = new Set();

function loadCacheDirectory(dir, targetSet) {
  try {
    for (const name of fs.readdirSync(dir)) {
      const fullPath = path.join(dir, name);
      if (name.includes('.tmp')) {
        try { fs.unlinkSync(fullPath); } catch (_) {}
        continue;
      }
      try {
        const stat = fs.statSync(fullPath);
        if (!stat.isFile() || stat.size < 100) {
          fs.unlinkSync(fullPath);
          continue;
        }
        targetSet.add(name);
      } catch (_) {}
    }
  } catch (_) {}
}

loadCacheDirectory(THUMB_DIR, cachedThumbs);
loadCacheDirectory(PREVIEW_DIR, cachedPreviews);
loadCacheDirectory(FACE_DIR, cachedFaces);

function normalizeRotation(rot) {
  const r = ((parseInt(rot, 10) || 0) % 360 + 360) % 360;
  return r === 90 || r === 180 || r === 270 ? r : 0;
}

function getCacheFilename(filePath, rotationOverride = 0) {
  const rot = normalizeRotation(rotationOverride);
  const key = rot ? `${filePath}:rot${rot}` : filePath;
  return crypto.createHash('md5').update(key).digest('hex') + '.jpg';
}

function getUniqueTmpPath(outputPath) {
  return `${outputPath}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 7)}.tmp.jpg`;
}

async function generatePhotoThumb(filePath, outputPath, rotationOverride = 0) {
  const tmpPath = getUniqueTmpPath(outputPath);
  const extraRot = normalizeRotation(rotationOverride);
  let tmpDecoded = null;
  try {
    if (isHeic(filePath)) {
      tmpDecoded = await decodeHeicThumbnailToFile(filePath, `${tmpPath}.src`, 512);
      let pipeline = sharp(tmpDecoded, { failOn: 'none', sequentialRead: true });
      if (extraRot) pipeline = pipeline.rotate(extraRot);
      await pipeline
        .resize(THUMB_SIZE, THUMB_SIZE, { fit: 'cover', position: 'centre' })
        .jpeg({ quality: JPEG_QUALITY })
        .toFile(tmpPath);
    } else {
      let pipeline = sharp(filePath, { failOn: 'none', sequentialRead: true }).rotate();
      if (extraRot) {
        const preRotated = await pipeline.toBuffer();
        pipeline = sharp(preRotated, { failOn: 'none' }).rotate(extraRot);
      }
      await pipeline
        .resize(THUMB_SIZE, THUMB_SIZE, {
          fit: 'cover',
          position: 'centre',
          fastShrinkOnLoad: true,
        })
        .jpeg({ quality: JPEG_QUALITY })
        .toFile(tmpPath);
    }
    fs.renameSync(tmpPath, outputPath);
  } catch (err) {
    try { fs.unlinkSync(tmpPath); } catch (_) {}
    throw err;
  } finally {
    if (tmpDecoded) {
      try { fs.unlinkSync(tmpDecoded); } catch (_) {}
    }
  }
}

async function generatePhotoPreview(filePath, outputPath, rotationOverride = 0) {
  const tmpPath = getUniqueTmpPath(outputPath);
  const extraRot = normalizeRotation(rotationOverride);
  let tmpDecoded = null;
  try {
    if (isHeic(filePath)) {
      tmpDecoded = `${tmpPath}.src.jpg`;
      await decodeHeicToJpeg(filePath, tmpDecoded, 88);
      let pipeline = sharp(tmpDecoded, { failOn: 'none', sequentialRead: true });
      if (extraRot) pipeline = pipeline.rotate(extraRot);
      await pipeline
        .resize(PREVIEW_SIZE, PREVIEW_SIZE, { fit: 'inside', withoutEnlargement: true })
        .jpeg({ quality: 82 })
        .toFile(tmpPath);
    } else {
      let pipeline = sharp(filePath, { failOn: 'none', sequentialRead: true }).rotate();
      if (extraRot) {
        const preRotated = await pipeline.toBuffer();
        pipeline = sharp(preRotated, { failOn: 'none' }).rotate(extraRot);
      }
      await pipeline
        .resize(PREVIEW_SIZE, PREVIEW_SIZE, { fit: 'inside', withoutEnlargement: true })
        .jpeg({ quality: 82 })
        .toFile(tmpPath);
    }
    fs.renameSync(tmpPath, outputPath);
  } catch (err) {
    try { fs.unlinkSync(tmpPath); } catch (_) {}
    throw err;
  } finally {
    if (tmpDecoded) {
      try { fs.unlinkSync(tmpDecoded); } catch (_) {}
    }
  }
}

async function convertToJpeg(filePath, outputPath, rotationOverride = 0) {
  const tmpPath = getUniqueTmpPath(outputPath);
  const extraRot = normalizeRotation(rotationOverride);
  try {
    if (isHeic(filePath)) {
      await decodeHeicToJpeg(filePath, tmpPath, 92);
      if (extraRot) {
        const rotatedBuf = await sharp(tmpPath, { failOn: 'none' }).rotate(extraRot).jpeg({ quality: 92 }).toBuffer();
        fs.writeFileSync(tmpPath, rotatedBuf);
      }
    } else {
      let pipeline = sharp(filePath, { failOn: 'none' }).rotate();
      if (extraRot) {
        const preRotated = await pipeline.toBuffer();
        pipeline = sharp(preRotated, { failOn: 'none' }).rotate(extraRot);
      }
      await pipeline.jpeg({ quality: 92 }).toFile(tmpPath);
    }
    fs.renameSync(tmpPath, outputPath);
  } catch (err) {
    try { fs.unlinkSync(tmpPath); } catch (_) {}
    throw err;
  }
}

function runFfmpegFrame(filePath, outputPath, seekSec, vfFilter, qScale) {
  return new Promise((resolve, reject) => {
    const tmpPath = getUniqueTmpPath(outputPath);
    const args = [
      '-hide_banner',
      '-loglevel', 'error',
      '-y',
      '-ss', String(seekSec),
      '-i', filePath,
      '-frames:v', '1',
      '-vf', vfFilter,
      '-q:v', String(qScale),
      '-f', 'image2',
      tmpPath,
    ];

    execFile('ffmpeg', args, { timeout: 25000 }, (err) => {
      if (err || !fs.existsSync(tmpPath) || fs.statSync(tmpPath).size === 0) {
        try { fs.unlinkSync(tmpPath); } catch (_) {}
        reject(err || new Error('FFmpeg produced empty output'));
        return;
      }
      try {
        fs.renameSync(tmpPath, outputPath);
        resolve();
      } catch (renameErr) {
        try { fs.unlinkSync(tmpPath); } catch (_) {}
        reject(renameErr);
      }
    });
  });
}

function videoRotationFilterPrefix(rotationOverride = 0) {
  const rot = normalizeRotation(rotationOverride);
  if (rot === 90) return 'transpose=1,';
  if (rot === 180) return 'transpose=1,transpose=1,';
  if (rot === 270) return 'transpose=2,';
  return '';
}

async function generateVideoThumb(filePath, outputPath, rotationOverride = 0) {
  const filter = `${videoRotationFilterPrefix(rotationOverride)}scale=${THUMB_SIZE}:${THUMB_SIZE}:force_original_aspect_ratio=increase,crop=${THUMB_SIZE}:${THUMB_SIZE}`;
  try {
    await runFfmpegFrame(filePath, outputPath, 0.5, filter, 5);
  } catch (_) {
    await runFfmpegFrame(filePath, outputPath, 0, filter, 5);
  }
}

async function generateVideoPreview(filePath, outputPath, rotationOverride = 0) {
  const filter = `${videoRotationFilterPrefix(rotationOverride)}scale=${PREVIEW_SIZE}:-2:force_original_aspect_ratio=decrease`;
  try {
    await runFfmpegFrame(filePath, outputPath, 0.5, filter, 4);
  } catch (_) {
    await runFfmpegFrame(filePath, outputPath, 0, filter, 4);
  }
}

// ═══════════════════════════════════════════════════════════════════
// VIEWPORT-PRIORITY WORKER QUEUE & IN-FLIGHT DEDUPLICATION
// ═══════════════════════════════════════════════════════════════════
const inFlightThumbs = new Map();
const highQueue = [];   // LIFO: newest viewport requests first
const normalQueue = []; // FIFO: prefetch near viewport
const lowQueue = [];    // FIFO: idle background pre-warmer
let activeWorkers = 0;

function removeFromArray(arr, job) {
  const idx = arr.indexOf(job);
  if (idx !== -1) arr.splice(idx, 1);
}

function hasActiveSubscribers(job) {
  return job.waiters.some(w => !w.aborted);
}

function pumpQueue() {
  while (activeWorkers < MAX_CONCURRENCY) {
    const job = highQueue.pop() || normalQueue.shift() || lowQueue.shift();
    if (!job) break;

    // Skip jobs whose clients already scrolled away / disconnected
    if (!hasActiveSubscribers(job)) {
      inFlightThumbs.delete(job.key);
      continue;
    }

    job.running = true;
    activeWorkers++;

    (async () => {
      let resultPath = null;
      try {
        const rot = normalizeRotation(job.mediaItem.rotation_override);
        if (!cachedThumbs.has(job.cacheFile) && !fs.existsSync(job.thumbPath)) {
          if (job.mediaItem.media_type === 'photo') {
            await generatePhotoThumb(job.mediaItem.file_path, job.thumbPath, rot);
          } else {
            await generateVideoThumb(job.mediaItem.file_path, job.thumbPath, rot);
          }
          cachedThumbs.add(job.cacheFile);
          try { db.updateThumbPath(job.mediaItem.id, job.thumbPath); } catch (_) {}
        } else {
          cachedThumbs.add(job.cacheFile);
        }
        resultPath = job.thumbPath;
      } catch (err) {
        console.error(`Failed to generate thumb for ${job.mediaItem.file_name}: ${err.message}`);
        resultPath = null;
      } finally {
        inFlightThumbs.delete(job.key);
        activeWorkers--;

        for (const w of job.waiters) {
          if (!w.aborted) w.resolve(resultPath);
        }

        pumpQueue();
      }
    })();
  }
}

/**
 * Get or generate thumbnail for a media item with viewport priority & cancellation.
 */
function getThumbnail(mediaItem, { priority = 'normal', signal = null } = {}) {
  const rot = normalizeRotation(mediaItem.rotation_override);
  const cacheFile = getCacheFilename(mediaItem.file_path, rot);
  const thumbPath = path.join(THUMB_DIR, cacheFile);

  if (cachedThumbs.has(cacheFile)) {
    return Promise.resolve(thumbPath);
  }
  if (fs.existsSync(thumbPath)) {
    try {
      if (fs.statSync(thumbPath).size >= 100) {
        cachedThumbs.add(cacheFile);
        return Promise.resolve(thumbPath);
      }
      fs.unlinkSync(thumbPath);
    } catch (_) {}
  }
  if (signal && signal.aborted) {
    return Promise.resolve(null);
  }

  const key = `thumb:${mediaItem.id}:r${rot}`;
  let job = inFlightThumbs.get(key);

  if (!job) {
    job = {
      key,
      mediaItem,
      cacheFile,
      thumbPath,
      priority,
      running: false,
      waiters: [],
    };
    inFlightThumbs.set(key, job);
    if (priority === 'high') highQueue.push(job);
    else if (priority === 'low') lowQueue.push(job);
    else normalQueue.push(job);
  } else if (!job.running && priority === 'high' && job.priority !== 'high') {
    // Promote existing queued job to high priority
    removeFromArray(normalQueue, job);
    removeFromArray(lowQueue, job);
    job.priority = 'high';
    highQueue.push(job);
  }

  return new Promise((resolve) => {
    const waiter = { aborted: false, resolve };
    job.waiters.push(waiter);

    if (signal) {
      const onAbort = () => {
        if (waiter.aborted) return;
        waiter.aborted = true;
        resolve(null);
      };
      signal.addEventListener('abort', onAbort, { once: true });
      const origResolve = waiter.resolve;
      waiter.resolve = (val) => {
        signal.removeEventListener('abort', onAbort);
        origResolve(val);
      };
    }

    pumpQueue();
  });
}

// ═══════════════════════════════════════════════════════════════════
// PREVIEW / FULL IMAGE / FACE CROP
// ═══════════════════════════════════════════════════════════════════
const inFlightPreviews = new Map();

async function getPreview(mediaItem) {
  const rot = normalizeRotation(mediaItem.rotation_override);
  const cacheFile = getCacheFilename(mediaItem.file_path, rot);
  const previewPath = path.join(PREVIEW_DIR, cacheFile);

  if (cachedPreviews.has(cacheFile)) return previewPath;
  if (fs.existsSync(previewPath)) {
    cachedPreviews.add(cacheFile);
    return previewPath;
  }

  const key = `preview:${mediaItem.id}:r${rot}`;
  if (inFlightPreviews.has(key)) return inFlightPreviews.get(key);

  const promise = (async () => {
    try {
      if (mediaItem.media_type === 'photo') {
        await generatePhotoPreview(mediaItem.file_path, previewPath, rot);
      } else {
        await generateVideoPreview(mediaItem.file_path, previewPath, rot);
      }
      cachedPreviews.add(cacheFile);
      try { db.updatePreviewPath(mediaItem.id, previewPath); } catch (_) {}
      return previewPath;
    } catch (err) {
      console.error(`Failed to generate preview for ${mediaItem.file_name}: ${err.message}`);
      return null;
    } finally {
      inFlightPreviews.delete(key);
    }
  })();

  inFlightPreviews.set(key, promise);
  return promise;
}

async function getFullImage(mediaItem) {
  const ext = path.extname(mediaItem.file_path).toLowerCase();
  const rot = normalizeRotation(mediaItem.rotation_override);
  if (!NEEDS_CONVERSION.has(ext) && rot === 0) {
    return mediaItem.file_path;
  }

  const cacheFile = getCacheFilename(mediaItem.file_path, rot);
  const fullPath = path.join(FULL_DIR, cacheFile);

  if (fs.existsSync(fullPath)) return fullPath;

  try {
    await convertToJpeg(mediaItem.file_path, fullPath, rot);
    return fullPath;
  } catch (err) {
    console.error(`Failed to convert ${mediaItem.file_name}: ${err.message}`);
    return null;
  }
}

const inFlightFaces = new Map();

/**
 * Generate and disk-cache a 200x200 EXIF-oriented face crop avatar.
 */
async function getFaceCrop(face, media) {
  const cacheFile = `face_${face.id}.jpg`;
  const facePath = path.join(FACE_DIR, cacheFile);

  if (cachedFaces.has(cacheFile)) return facePath;
  if (fs.existsSync(facePath)) {
    cachedFaces.add(cacheFile);
    return facePath;
  }

  if (inFlightFaces.has(face.id)) return inFlightFaces.get(face.id);

  const promise = (async () => {
    const tmpPath = getUniqueTmpPath(facePath);
    try {
      let sourcePath = media.file_path;
      let needsRotate = true;
      if (isHeic(media.file_path)) {
        // Use/cache upright 1400px JPEG preview so multi-face HEIC photos crop instantaneously
        sourcePath = await getPreview(media);
        if (!sourcePath) return null;
        needsRotate = false;
      }

      const meta = await sharp(sourcePath, { failOn: 'none' }).metadata();
      const swapped = needsRotate && (meta.orientation || 1) >= 5;
      const imgW = swapped ? meta.height : meta.width;
      const imgH = swapped ? meta.width : meta.height;

      if (!imgW || !imgH) return null;

      const padding = 0.35;
      let x = Math.round(face.bbox_x * imgW);
      let y = Math.round(face.bbox_y * imgH);
      let w = Math.round(face.bbox_w * imgW);
      let h = Math.round(face.bbox_h * imgH);

      const padW = Math.round(w * padding);
      const padH = Math.round(h * padding);
      x = Math.max(0, x - padW);
      y = Math.max(0, y - padH);
      w = Math.min(imgW - x, w + padW * 2);
      h = Math.min(imgH - y, h + padH * 2);

      const size = Math.min(Math.max(w, h), Math.min(imgW, imgH));
      const cx = x + w / 2;
      const cy = y + h / 2;
      x = Math.max(0, Math.min(imgW - size, Math.round(cx - size / 2)));
      y = Math.max(0, Math.min(imgH - size, Math.round(cy - size / 2)));
      w = Math.max(1, Math.min(imgW - x, size));
      h = Math.max(1, Math.min(imgH - y, size));

      let pipeline = sharp(sourcePath, { failOn: 'none' });
      if (needsRotate) pipeline = pipeline.rotate();

      await pipeline
        .extract({ left: x, top: y, width: w, height: h })
        .resize(200, 200, { fit: 'cover' })
        .jpeg({ quality: 85 })
        .toFile(tmpPath);

      fs.renameSync(tmpPath, facePath);
      cachedFaces.add(cacheFile);
      return facePath;
    } catch (err) {
      try { fs.unlinkSync(tmpPath); } catch (_) {}
      console.error(`Failed to crop face ${face.id}: ${err.message}`);
      return null;
    } finally {
      inFlightFaces.delete(face.id);
    }
  })();

  inFlightFaces.set(face.id, promise);
  return promise;
}

// ═══════════════════════════════════════════════════════════════════
// GENTLE IDLE THUMBNAIL PRE-WARMER
// ═══════════════════════════════════════════════════════════════════
let prewarmerRunning = false;

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function startThumbPrewarmer() {
  if (prewarmerRunning) return;
  prewarmerRunning = true;

  (async () => {
    await sleep(4000); // Let initial viewport requests settle first
    let offset = 0;
    const batchSize = 200;

    while (prewarmerRunning) {
      try {
        // Yield whenever user HTTP requests are active or queued
        if (activeWorkers > 0 || highQueue.length > 0 || normalQueue.length > 0) {
          await sleep(1000);
          continue;
        }

        const batch = db.getRecentMediaBatch(batchSize, offset);
        if (batch.length === 0) {
          offset = 0;
          await sleep(60000);
          continue;
        }

        let warmedAny = false;
        for (const item of batch) {
          if (highQueue.length > 0 || normalQueue.length > 0) {
            await sleep(800);
            break;
          }
          const cacheFile = getCacheFilename(item.file_path, item.rotation_override || 0);
          if (cachedThumbs.has(cacheFile)) continue;
          if (!fs.existsSync(item.file_path)) continue;

          warmedAny = true;
          await getThumbnail(item, { priority: 'low' });
          await sleep(250);
        }

        offset += batch.length;
        if (!warmedAny) await sleep(50);
      } catch (_) {
        await sleep(5000);
      }
    }
  })();
}

function migrateCacheForMovedFile(oldPath, newPath) {
  if (!oldPath || !newPath || oldPath === newPath) return;
  for (const rot of [0, 90, 180, 270]) {
    const oldName = getCacheFilename(oldPath, rot);
    const newName = getCacheFilename(newPath, rot);
    for (const [dir, memSet] of [
      [THUMB_DIR, cachedThumbs],
      [PREVIEW_DIR, cachedPreviews],
      [FULL_DIR, null],
    ]) {
      const src = path.join(dir, oldName);
      const dst = path.join(dir, newName);
      if (fs.existsSync(src)) {
        try {
          if (!fs.existsSync(dst)) fs.renameSync(src, dst);
          else fs.unlinkSync(src);
          if (memSet) {
            memSet.delete(oldName);
            memSet.add(newName);
          }
        } catch (_) {}
      }
    }
  }
}

async function getLiveVideoPreview(mediaItem) {
  const filePath = mediaItem?.file_path;
  if (!filePath || !fs.existsSync(filePath)) return null;
  const rot = mediaItem.rotation_override || 0;
  if (path.extname(filePath).toLowerCase() === '.mp4' && !rot) {
    return filePath;
  }

  const cacheName = `live_${getCacheFilename(filePath, rot).replace(/\.jpg$/i, '.mp4')}`;
  const cachePath = path.join(PREVIEW_DIR, cacheName);
  if (fs.existsSync(cachePath)) return cachePath;

  const tmpPath = path.join(PREVIEW_DIR, `.${cacheName}.${process.pid}.tmp.mp4`);
  try {
    const vfParts = ["scale='min(1280,iw)':-2"];
    if (rot === 90) vfParts.push('transpose=1');
    else if (rot === 180) vfParts.push('transpose=2,transpose=2');
    else if (rot === 270) vfParts.push('transpose=2');

    await new Promise((resolve, reject) => {
      execFile(
        'ffmpeg',
        [
          '-y',
          '-i', filePath,
          '-vf', vfParts.join(','),
          '-c:v', 'libx264',
          '-preset', 'ultrafast',
          '-crf', '24',
          '-pix_fmt', 'yuv420p',
          '-c:a', 'aac',
          '-b:a', '96k',
          '-movflags', '+faststart',
          tmpPath,
        ],
        { timeout: 15000 },
        (err) => (err ? reject(err) : resolve())
      );
    });
    fs.renameSync(tmpPath, cachePath);
    return cachePath;
  } catch (err) {
    try { if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath); } catch (_) {}
    return filePath;
  }
}

function purgeMediaCaches(filePath, faceIds = []) {
  if (filePath) {
    for (const rot of [0, 90, 180, 270]) {
      const name = getCacheFilename(filePath, rot);
      for (const [dir, memSet] of [
        [THUMB_DIR, cachedThumbs],
        [PREVIEW_DIR, cachedPreviews],
        [FULL_DIR, null],
      ]) {
        const p = path.join(dir, name);
        try { if (fs.existsSync(p)) fs.unlinkSync(p); } catch (_) {}
        if (memSet) memSet.delete(name);
      }
      const liveMp4 = path.join(PREVIEW_DIR, `live_${name.replace(/\.jpg$/i, '.mp4')}`);
      try { if (fs.existsSync(liveMp4)) fs.unlinkSync(liveMp4); } catch (_) {}
    }
  }
  for (const faceId of faceIds) {
    const fName = `face_${faceId}.jpg`;
    const fPath = path.join(FACE_DIR, fName);
    try { if (fs.existsSync(fPath)) fs.unlinkSync(fPath); } catch (_) {}
    cachedFaces.delete(fName);
  }
}

module.exports = {
  getThumbnail,
  getPreview,
  getFullImage,
  getFaceCrop,
  getLiveVideoPreview,
  startThumbPrewarmer,
  migrateCacheForMovedFile,
  purgeMediaCaches,
  THUMB_DIR,
  PREVIEW_DIR,
  FULL_DIR,
  FACE_DIR,
};
