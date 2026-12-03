/**
 * Standalone Always-On AI Location Prediction Daemon
 *
 * Runs persistently in the background — even when server.js is stopped.
 * Predicts likely GPS coordinates for unlocated media via:
 *   1. Temporal-Spatial interpolation/inheritance from nearby geotagged media
 *   2. Visual embedding k-NN fallback (quantized DINOv2-small ONNX via onnxruntime-node)
 *
 * Stores all suggestions exclusively in .gallery_cache/predicted_locations.json
 * and never overwrites user "edited" or "removed" entries.
 */
require('../config');
const fs = require('fs');
const path = require('path');
const ort = require('onnxruntime-node');
const sharp = require('sharp');
const config = require('../config');
const db = require('../db');
const { getThumbnail } = require('../thumbnailer');
const predictedStore = require('../services/predicted-locations');
const { downloadModels } = require('../../scripts/download-models');

sharp.concurrency(2);
sharp.cache({ memory: 24, files: 8, items: 40 });

const CACHE_DIR = path.join(config.ROOT_DIR, '.gallery_cache');
const PID_FILE = path.join(CACHE_DIR, 'location-indexer.pid');
const PLACE_CACHE_FILE = path.join(CACHE_DIR, 'place_names.json');
const CHECKED_FILE = path.join(CACHE_DIR, 'location_checked.json');

const MODEL_PATH = path.join(config.ROOT_DIR, 'models', 'location', 'dinov2_small_quantized.onnx');
const MIN_MODEL_BYTES = 500 * 1024;
const INPUT_SIZE = 224;
const MEAN = [0.485, 0.456, 0.406];
const STD = [0.229, 0.224, 0.225];

const THREE_HOURS_MS = 3 * 3600 * 1000;
const SAME_DAY_MS = 18 * 3600 * 1000;
const IDLE_POLL_MS = 20000;
const YIELD_MS = 90;

let shouldStop = false;
let session = null;
let inputName = null;
let startedAt = new Date().toISOString();
let errorCount = 0;
let lastError = null;
let currentFile = null;
let avgMsPerItem = 0;
let lastGeocodeAt = 0;

let placeCache = {};
let transientPlaceCache = new Map();
let checkedMap = {};

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function loadJsonFile(filePath, fallback) {
  try {
    if (fs.existsSync(filePath)) {
      return JSON.parse(fs.readFileSync(filePath, 'utf8'));
    }
  } catch (_) {}
  return fallback;
}

function saveJsonAtomic(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(data));
    fs.renameSync(tmp, filePath);
  } catch (_) {
    try { fs.unlinkSync(tmp); } catch (_) {}
  }
}

function isPidDaemonAlive(pid) {
  if (!pid || pid === process.pid) return false;
  try {
    process.kill(pid, 0);
    const cmdlinePath = `/proc/${pid}/cmdline`;
    if (fs.existsSync(cmdlinePath)) {
      const cmd = fs.readFileSync(cmdlinePath, 'utf8').replace(/\0/g, ' ');
      return cmd.includes('location-daemon.js');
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
      console.log(`📍 Location prediction daemon already running (PID ${existingPid}). Exiting duplicate.`);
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

function updateState(running, statusOverride = null, processedOverride = null, totalOverride = null) {
  try {
    const unlocated = db.getUnlocatedMediaForPrediction().length;
    const stats = predictedStore.getPredictedStats();
    const total = totalOverride ?? unlocated;
    let resolvedChecked = 0;
    const rawMap = predictedStore.getAllPredictedRaw();
    for (const val of Object.values(rawMap)) {
      if (val && val.status) resolvedChecked++;
    }
    const processed = processedOverride ?? Math.min(total, Math.max(stats.active, resolvedChecked + Object.keys(checkedMap).length));
    const status = statusOverride || (!running ? 'stopped' : currentFile ? 'running' : 'idle');

    db.upsertWorkerState('location', {
      status,
      running,
      pid: process.pid,
      currentFile,
      startedAt,
      processed,
      total,
      errors: errorCount,
      lastError,
      activeModel: 'Temporal + DINOv2-small-q8',
      avgMsPerItem: Math.round(avgMsPerItem),
      mode: 'daemon',
    });
  } catch (_) {}
}

function haversineKm(lat1, lng1, lat2, lng2) {
  const R = 6371;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLng = ((lng2 - lng1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((lat1 * Math.PI) / 180) * Math.cos((lat2 * Math.PI) / 180) * Math.sin(dLng / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function parseTimestampMs(dateStr) {
  if (!dateStr) return null;
  const t = Date.parse(dateStr);
  return Number.isFinite(t) ? t : null;
}

function seedPlaceCacheFromVerified(verifiedPoints) {
  for (const pt of verifiedPoints) {
    if (!pt.location_name) continue;
    const cell = `${pt.latitude.toFixed(2)},${pt.longitude.toFixed(2)}`;
    if (!placeCache[cell]) placeCache[cell] = pt.location_name;
  }
}

async function resolvePlaceLabel(lat, lng, allowNetwork = true) {
  const cell = `${lat.toFixed(2)},${lng.toFixed(2)}`;
  if (placeCache[cell]) return placeCache[cell];
  if (transientPlaceCache.has(cell)) return transientPlaceCache.get(cell);

  if (allowNetwork && Date.now() - lastGeocodeAt >= 1500) {
    lastGeocodeAt = Date.now();
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 2000);
      const res = await fetch(
        `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${lat}&lon=${lng}&zoom=12&accept-language=en`,
        {
          headers: { 'User-Agent': 'GalleryServer/3.0 (personal-photo-library)' },
          signal: controller.signal,
        }
      );
      clearTimeout(timer);
      if (res.ok) {
        const json = await res.json();
        const addr = json.address || {};
        const primary = addr.suburb || addr.town || addr.city || addr.village || addr.county || addr.state;
        const country = addr.country;
        const label = [primary, country].filter(Boolean).join(', ') || json.name || null;
        if (label) {
          placeCache[cell] = label;
          saveJsonAtomic(PLACE_CACHE_FILE, placeCache);
          return label;
        }
      }
    } catch (_) {}
  }

  const fallback = `Near ${lat.toFixed(2)}, ${lng.toFixed(2)}`;
  transientPlaceCache.set(cell, fallback);
  return fallback;
}

function binarySearchBeforeIndex(sortedPts, ts) {
  let lo = 0;
  let hi = sortedPts.length - 1;
  let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (sortedPts[mid].ts <= ts) {
      ans = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return ans;
}

function temporalPredict(item, sortedVerified) {
  if (sortedVerified.length === 0) return null;
  const rawDate = item.date_taken || item.date_modified;
  const ts = parseTimestampMs(rawDate);
  if (!ts) return null;
  const hasExifDate = Boolean(item.date_taken);

  const beforeIdx = binarySearchBeforeIndex(sortedVerified, ts);
  const afterIdx = beforeIdx + 1;
  const before = beforeIdx >= 0 ? sortedVerified[beforeIdx] : null;
  const after = afterIdx < sortedVerified.length ? sortedVerified[afterIdx] : null;

  const dBefore = before ? ts - before.ts : Infinity;
  const dAfter = after ? after.ts - ts : Infinity;

  if (before && after && dBefore <= THREE_HOURS_MS && dAfter <= THREE_HOURS_MS) {
    const dist = haversineKm(before.latitude, before.longitude, after.latitude, after.longitude);
    if (dist <= 25) {
      const span = Math.max(1, after.ts - before.ts);
      const w = (ts - before.ts) / span;
      return {
        lat: before.latitude + (after.latitude - before.latitude) * w,
        lng: before.longitude + (after.longitude - before.longitude) * w,
        confidence: hasExifDate ? 0.9 : 0.78,
        method: 'temporal_interp',
        hintName: before.location_name || after.location_name || null,
      };
    }
  }

  const nearest = dBefore <= dAfter ? before : after;
  const minDiff = Math.min(dBefore, dAfter);
  if (!nearest) return null;

  if (minDiff <= THREE_HOURS_MS) {
    const factor = 1 - minDiff / (THREE_HOURS_MS * 2.5);
    return {
      lat: nearest.latitude,
      lng: nearest.longitude,
      confidence: Math.min(0.9, (hasExifDate ? 0.85 : 0.72) * Math.max(0.85, factor)),
      method: 'temporal_3h',
      hintName: nearest.location_name || null,
    };
  }

  if (minDiff <= SAME_DAY_MS) {
    return {
      lat: nearest.latitude,
      lng: nearest.longitude,
      confidence: hasExifDate ? 0.65 : 0.56,
      method: 'temporal_sameday',
      hintName: nearest.location_name || null,
    };
  }

  return null;
}

async function ensureVisionSession() {
  if (session) return session;
  if (!fs.existsSync(MODEL_PATH) || fs.statSync(MODEL_PATH).size < MIN_MODEL_BYTES) {
    console.log('📍 DINOv2-small quantized model missing — attempting download...');
    await downloadModels({ onlyWorker: 'location' });
  }
  if (!fs.existsSync(MODEL_PATH) || fs.statSync(MODEL_PATH).size < MIN_MODEL_BYTES) {
    throw new Error(`Location vision model not found at ${MODEL_PATH}`);
  }
  session = await ort.InferenceSession.create(MODEL_PATH, {
    executionProviders: ['cpu'],
    graphOptimizationLevel: 'all',
    intraOpNumThreads: 2,
    interOpNumThreads: 1,
  });
  inputName = session.inputNames[0];
  console.log(`📍 Loaded DINOv2-small quantized ONNX (input: ${inputName})`);
  return session;
}

async function disposeVisionSession() {
  if (!session) return;
  try {
    if (typeof session.release === 'function') await session.release();
  } catch (_) {}
  session = null;
  inputName = null;
}

async function extractDinoEmbedding(media) {
  await ensureVisionSession();
  const thumbPath = await getThumbnail(media, { priority: 'low' });
  if (!thumbPath || !fs.existsSync(thumbPath)) return null;

  const { data } = await sharp(thumbPath, { failOn: 'none' })
    .resize(INPUT_SIZE, INPUT_SIZE, { fit: 'cover', position: 'centre' })
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });

  const area = INPUT_SIZE * INPUT_SIZE;
  const floatData = new Float32Array(3 * area);
  for (let i = 0; i < area; i++) {
    const r = data[i * 3] / 255;
    const g = data[i * 3 + 1] / 255;
    const b = data[i * 3 + 2] / 255;
    floatData[i] = (r - MEAN[0]) / STD[0];
    floatData[area + i] = (g - MEAN[1]) / STD[1];
    floatData[2 * area + i] = (b - MEAN[2]) / STD[2];
  }

  const tensor = new ort.Tensor('float32', floatData, [1, 3, INPUT_SIZE, INPUT_SIZE]);
  const outputs = await session.run({ [inputName]: tensor });
  const outTensor = outputs.pooler_output || outputs.last_hidden_state || outputs[session.outputNames[0]];
  if (!outTensor || !outTensor.data) return null;

  const dims = outTensor.dims || [];
  const hiddenDim = dims[dims.length - 1] || 384;
  const vec = new Float32Array(hiddenDim);
  let norm = 0;
  for (let i = 0; i < hiddenDim; i++) {
    const v = outTensor.data[i];
    vec[i] = v;
    norm += v * v;
  }
  norm = Math.sqrt(norm);
  if (norm === 0) return null;
  for (let i = 0; i < hiddenDim; i++) vec[i] /= norm;
  return vec;
}

function cosineSim(a, b) {
  const len = Math.min(a.length, b.length);
  let dot = 0;
  for (let i = 0; i < len; i++) dot += a[i] * b[i];
  return dot;
}

function matchKnnLocation(targetVec, refList) {
  if (refList.length === 0) return null;
  const top = [];
  for (const ref of refList) {
    const sim = cosineSim(targetVec, ref.vec);
    if (sim < 0.72) continue;
    if (top.length < 5) {
      top.push({ sim, ref });
      top.sort((a, b) => b.sim - a.sim);
    } else if (sim > top[4].sim) {
      top[4] = { sim, ref };
      top.sort((a, b) => b.sim - a.sim);
    }
  }

  if (top.length === 0) return null;
  const best = top[0];
  const cluster = top.filter(m => haversineKm(best.ref.latitude, best.ref.longitude, m.ref.latitude, m.ref.longitude) <= 5);
  const clusterWeightedSim = cluster.reduce((s, m) => s + m.sim, 0) / cluster.length;

  const accepted = best.sim >= 0.85 || (cluster.length >= 2 && clusterWeightedSim >= 0.79);
  if (!accepted) return null;

  let weightSum = 0;
  let latSum = 0;
  let lngSum = 0;
  for (const m of cluster) {
    const w = Math.max(0.01, m.sim - 0.5);
    weightSum += w;
    latSum += m.ref.latitude * w;
    lngSum += m.ref.longitude * w;
  }

  const conf = Math.min(0.84, Math.max(0.55, 0.55 + (best.sim - 0.78) * 1.4));
  return {
    lat: latSum / weightSum,
    lng: lngSum / weightSum,
    confidence: conf,
    method: 'visual_knn',
    hintName: best.ref.location_name || null,
  };
}

async function runPredictionCycle() {
  const verifiedRaw = db.db
    .prepare(
      `SELECT id, file_path, file_name, media_type, latitude, longitude, location_name,
              COALESCE(date_taken, date_modified) as sort_date, date_taken, date_modified
       FROM media
       WHERE latitude IS NOT NULL AND longitude IS NOT NULL
         AND deleted_at IS NULL AND COALESCE(is_hidden, 0) = 0 AND COALESCE(is_live_companion, 0) = 0`
    )
    .all();

  const sortedVerified = verifiedRaw
    .map(m => ({ ...m, ts: parseTimestampMs(m.sort_date) }))
    .filter(m => m.ts !== null)
    .sort((a, b) => a.ts - b.ts);

  seedPlaceCacheFromVerified(verifiedRaw);

  const unlocated = db.getUnlocatedMediaForPrediction();
  const rawPredicted = predictedStore.getAllPredictedRaw();
  const verifiedSig = `${verifiedRaw.length}`;

  let geocodeBudget = 3;
  const temporalPending = [];
  const knnCandidates = [];

  for (const item of unlocated) {
    if (shouldStop) return false;
    const existing = rawPredicted[String(item.id)];
    if (existing && (existing.status === 'edited' || existing.status === 'removed' || existing.status === 'suggested')) {
      continue;
    }

    const t0 = Date.now();
    const match = temporalPredict(item, sortedVerified);
    if (match) {
      const label =
        match.hintName || (await resolvePlaceLabel(match.lat, match.lng, geocodeBudget-- > 0));
      temporalPending.push({
        mediaId: item.id,
        lat: match.lat,
        lng: match.lng,
        placeName: label,
        confidence: match.confidence,
        method: match.method,
      });
      const dt = Date.now() - t0;
      avgMsPerItem = avgMsPerItem ? avgMsPerItem * 0.85 + dt * 0.15 : dt;
      if (temporalPending.length >= 25) {
        predictedStore.saveSuggestedBatch(temporalPending.splice(0, temporalPending.length));
        updateState(true, 'running');
      }
    } else if (checkedMap[String(item.id)] !== verifiedSig) {
      knnCandidates.push(item);
    }
  }

  if (temporalPending.length > 0) {
    predictedStore.saveSuggestedBatch(temporalPending);
    updateState(true, 'running');
  }

  if (knnCandidates.length === 0 || verifiedRaw.length === 0) {
    currentFile = null;
    await disposeVisionSession();
    return false;
  }

  // Step 2: Embed verified geotagged media lazily in batches
  while (!shouldStop) {
    const missingRefs = db.getUnembeddedGeotaggedMedia(20);
    if (missingRefs.length === 0) break;
    for (const ref of missingRefs) {
      if (shouldStop) break;
      currentFile = `ref:${ref.file_name}`;
      try {
        if (fs.existsSync(ref.file_path)) {
          const vec = await extractDinoEmbedding(ref);
          if (vec) db.upsertVisualEmbedding(ref.id, Buffer.from(vec.buffer));
        }
      } catch (err) {
        errorCount++;
        lastError = err.message;
      }
      await sleep(YIELD_MS);
    }
    updateState(true, 'running');
  }

  if (shouldStop) return false;

  const refRows = db.getAllGeotaggedEmbeddings();
  if (refRows.length === 0) {
    currentFile = null;
    await disposeVisionSession();
    return false;
  }

  const refList = refRows.map(r => ({
    id: r.id,
    latitude: r.latitude,
    longitude: r.longitude,
    location_name: r.location_name,
    vec: new Float32Array(r.embedding.buffer, r.embedding.byteOffset, r.embedding.byteLength / 4),
  }));

  const knnBatch = [];
  let checkedDirty = 0;

  for (const item of knnCandidates.slice(0, 60)) {
    if (shouldStop) break;
    currentFile = item.file_name;
    const t0 = Date.now();
    try {
      if (!fs.existsSync(item.file_path)) {
        checkedMap[String(item.id)] = verifiedSig;
        checkedDirty++;
        continue;
      }
      const vec = await extractDinoEmbedding(item);
      const match = vec ? matchKnnLocation(vec, refList) : null;
      if (match) {
        const label = match.hintName || (await resolvePlaceLabel(match.lat, match.lng, geocodeBudget-- > 0));
        knnBatch.push({
          mediaId: item.id,
          lat: match.lat,
          lng: match.lng,
          placeName: label,
          confidence: match.confidence,
          method: match.method,
        });
      } else {
        checkedMap[String(item.id)] = verifiedSig;
        checkedDirty++;
      }
    } catch (err) {
      errorCount++;
      lastError = err.message;
      checkedMap[String(item.id)] = verifiedSig;
      checkedDirty++;
    }

    const elapsed = Date.now() - t0;
    avgMsPerItem = avgMsPerItem ? avgMsPerItem * 0.8 + elapsed * 0.2 : elapsed;

    if (knnBatch.length >= 10) {
      predictedStore.saveSuggestedBatch(knnBatch.splice(0, knnBatch.length));
      updateState(true, 'running');
    }
    if (checkedDirty >= 20) {
      saveJsonAtomic(CHECKED_FILE, checkedMap);
      checkedDirty = 0;
    }
    await sleep(YIELD_MS);
  }

  if (knnBatch.length > 0) predictedStore.saveSuggestedBatch(knnBatch);
  if (checkedDirty > 0) saveJsonAtomic(CHECKED_FILE, checkedMap);
  currentFile = null;

  return knnCandidates.length > 60;
}

async function main() {
  acquirePidLock();
  placeCache = loadJsonFile(PLACE_CACHE_FILE, {});
  checkedMap = loadJsonFile(CHECKED_FILE, {});
  updateState(true, 'running');

  const shutdown = () => {
    if (shouldStop) return;
    shouldStop = true;
    console.log('\n📍 Location prediction daemon shutting down...');
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  console.log(`📍 Location prediction daemon started (PID ${process.pid})`);

  while (!shouldStop) {
    try {
      const hasMoreWork = await runPredictionCycle();
      updateState(true, hasMoreWork ? 'running' : 'idle');
      if (!hasMoreWork) {
        await disposeVisionSession();
        await sleep(IDLE_POLL_MS);
      } else {
        await sleep(250);
      }
    } catch (err) {
      console.error(`   ⚠ Location daemon error: ${err.message}`);
      errorCount++;
      lastError = err.message;
      updateState(true, 'error');
      await sleep(5000);
    }
  }

  currentFile = null;
  updateState(false, 'stopped');
  await disposeVisionSession();
  releasePidLock();
  console.log('📍 Location prediction daemon stopped cleanly.');
  process.exit(0);
}

main().catch(err => {
  console.error('Location prediction daemon crashed:', err);
  updateState(false, 'error');
  releasePidLock();
  process.exit(1);
});
