/**
 * Standalone Always-On AI Face Indexer Daemon
 *
 * Runs persistently in the background — even when server.js is NOT running —
 * scanning media directories for new photos, detecting faces, extracting
 * embeddings, and clustering people into gallery.db.
 */
require('../config');
const fs = require('fs');
const path = require('path');
const config = require('../config');
const db = require('../db');
const { scanMedia } = require('../scanner');
const { downloadModels } = require('../../scripts/download-models');
const detector = require('./face-detector');
const embedder = require('./face-embedder');
const { clusterAllFaces } = require('./clustering');

const CACHE_DIR = path.join(config.ROOT_DIR, '.gallery_cache');
const PID_FILE = path.join(CACHE_DIR, 'face-indexer.pid');

const BATCH_SIZE = 10;
const YIELD_DELAY_MS = 150;
const CLUSTER_INTERVAL_FACES = 25;
const IDLE_POLL_MS = 15000;
const MEDIA_RESCAN_INTERVAL_MS = 10 * 60 * 1000;

let shouldStop = false;
let pendingFacesSinceCluster = 0;
let startedAt = new Date().toISOString();
let errorCount = 0;
let lastError = null;
let currentFile = null;
let processedInSession = 0;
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
      return cmd.includes('src/ai/daemon.js') || cmd.endsWith('daemon.js');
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
      console.log(`🧠 Face indexer daemon already running (PID ${existingPid}). Exiting duplicate.`);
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
    const processed = db.getAiScanCount();
    const total = db.getAiTotalPhotos();
    const status = statusOverride || (!running ? 'stopped' : currentFile ? 'running' : 'idle');
    db.upsertWorkerState('face', {
      status,
      running,
      pid: process.pid,
      currentFile,
      startedAt,
      processed,
      total,
      errors: errorCount,
      lastError,
      activeModel: 'SCRFD-500M + MobileFaceNet',
      avgMsPerItem: Math.round(avgMsPerItem),
      mode: 'daemon',
    });
  } catch (_) {}
}

async function ensureModelsAvailable() {
  if (detector.resolveModelPath() && embedder.resolveModelPath()) {
    return true;
  }
  console.log('🤖 AI models missing — attempting automatic download...');
  const ok = await downloadModels();
  return ok && Boolean(detector.resolveModelPath() && embedder.resolveModelPath());
}

/**
 * Clear bogus 0-face scan rows left behind when models were 0 bytes
 */
function repairLegacyEmptyAiScan() {
  const totalFaces = db.getAiTotalFaces();
  const scanCount = db.getAiScanCount();
  const peopleCount = db.getPeopleCount();
  if (totalFaces === 0 && scanCount > 100 && peopleCount === 0) {
    console.log(`🔧 Clearing ${scanCount} stale 0-face scan entries from prior uninitialized run...`);
    db.resetAllAiScanStatus();
  }
}

async function processPhoto(media) {
  currentFile = media.file_name;

  if (!fs.existsSync(media.file_path)) {
    db.markAiScanned(media.id, 0);
    return 0;
  }

  try {
    // Decode and orient photo ONCE, then pass buffer to both detector and embedder
    const img = await detector.loadNormalizedImage(media.file_path, 1280);
    const faces = await detector.detectFaces(img);

    if (faces.length === 0) {
      db.markAiScanned(media.id, 0);
      return 0;
    }

    let storedFaces = 0;
    for (const face of faces) {
      try {
        if (!face.landmarks) continue;
        const embedding = await embedder.getEmbedding(img, face.landmarks);
        if (!embedding) continue;

        const embeddingBlob = Buffer.from(embedding.buffer);
        const matchedPersonId = require('./clustering').findMatchingPerson(embedding);

        db.insertFace({
          media_id: media.id,
          bbox_x: face.bbox.x,
          bbox_y: face.bbox.y,
          bbox_w: face.bbox.w,
          bbox_h: face.bbox.h,
          confidence: face.confidence,
          embedding: embeddingBlob,
          person_id: matchedPersonId,
        });

        if (matchedPersonId) {
          db.updatePersonFaceCount(matchedPersonId);
        }

        storedFaces++;
        pendingFacesSinceCluster++;
      } catch (err) {
        console.warn(`   ⚠ Face embedding failed (${media.file_name}): ${err.message}`);
      }
    }

    db.markAiScanned(media.id, storedFaces);
    return storedFaces;
  } catch (err) {
    if (err.message.includes('not found') || err.message.includes('failed to load')) {
      throw err;
    }
    console.warn(`   ⚠ Face detection failed for ${media.file_name}: ${err.message}`);
    errorCount++;
    lastError = err.message;
    db.markAiScanned(media.id, 0);
    return 0;
  }
}

async function runPeriodicMediaScan() {
  if (!fs.existsSync(config.MEDIA_PATH)) return;
  try {
    await scanMedia();
  } catch (err) {
    console.warn(`   ⚠ Background media scan error: ${err.message}`);
  }
}

async function main() {
  acquirePidLock();
  updateState(true);

  const shutdown = async () => {
    if (shouldStop) return;
    shouldStop = true;
    console.log('\n🧠 Face indexer daemon shutting down...');
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  const modelsReady = await ensureModelsAvailable();
  if (!modelsReady) {
    console.error('❌ Cannot start face indexer daemon without ONNX models.');
    updateState(false);
    releasePidLock();
    process.exit(1);
  }

  repairLegacyEmptyAiScan();
  await runPeriodicMediaScan();
  let lastMediaScanAt = Date.now();

  console.log(`🧠 Face indexer daemon started (PID ${process.pid})`);

  while (!shouldStop) {
    try {
      const unscanned = db.getUnscannedPhotos(BATCH_SIZE);

      if (unscanned.length === 0) {
        if (pendingFacesSinceCluster > 0) {
          try {
            clusterAllFaces();
            pendingFacesSinceCluster = 0;
          } catch (err) {
            console.warn(`   ⚠ Clustering failed: ${err.message}`);
          }
        }

        currentFile = null;
        updateState(true);

        if (Date.now() - lastMediaScanAt >= MEDIA_RESCAN_INTERVAL_MS) {
          await runPeriodicMediaScan();
          lastMediaScanAt = Date.now();
        }

        await sleep(IDLE_POLL_MS);
        continue;
      }

      for (const photo of unscanned) {
        if (shouldStop) break;
        const t0 = Date.now();
        await processPhoto(photo);
        const elapsed = Date.now() - t0;
        avgMsPerItem = avgMsPerItem ? (avgMsPerItem * 0.8 + elapsed * 0.2) : elapsed;
        processedInSession++;

        if (processedInSession % 3 === 0) {
          updateState(true, 'running');
        }
        if (processedInSession % 20 === 0) {
          const scanned = db.getAiScanCount();
          const total = db.getAiTotalPhotos();
          const faces = db.getAiTotalFaces();
          const pct = total > 0 ? Math.round((scanned / total) * 100) : 0;
          console.log(`   🧠 Daemon AI: ${scanned}/${total} (${pct}%) — ${faces} faces`);
        }

        // Cluster early once first 10 faces exist so People tab populates rapidly
        if (
          pendingFacesSinceCluster >= CLUSTER_INTERVAL_FACES ||
          (pendingFacesSinceCluster >= 10 && db.getPeopleCount() === 0)
        ) {
          try {
            updateState(true, 'running');
            clusterAllFaces();
            pendingFacesSinceCluster = 0;
            updateState(true, 'running');
          } catch (err) {
            console.warn(`   ⚠ Clustering failed: ${err.message}`);
          }
        }
      }

      updateState(true, 'running');
      await sleep(YIELD_DELAY_MS);
    } catch (err) {
      console.error(`   ⚠ Face indexer daemon loop error: ${err.message}`);
      errorCount++;
      lastError = err.message;
      updateState(true, 'error');
      await sleep(5000);
    }
  }

  if (pendingFacesSinceCluster > 0) {
    try {
      updateState(true, 'running');
      clusterAllFaces();
      updateState(true, 'running');
    } catch (_) {}
  }

  currentFile = null;
  updateState(false);
  await detector.dispose();
  await embedder.dispose();
  releasePidLock();
  console.log('🧠 Face indexer daemon stopped cleanly.');
  process.exit(0);
}

main().catch(err => {
  console.error('Face indexer daemon crashed:', err);
  updateState(false);
  releasePidLock();
  process.exit(1);
});
