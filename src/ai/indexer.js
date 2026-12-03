/**
 * Multi-Worker AI Coordinator (Face Recognition, Location Prediction, Caption Suggestion)
 *
 * Interfaces with all three independent background daemons so AI indexing
 * continues persistently even when server.js is stopped.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, execFileSync } = require('child_process');
const config = require('../config');
const db = require('../db');
const predictedStore = require('../services/predicted-locations');

const CACHE_DIR = path.join(config.ROOT_DIR, '.gallery_cache');
const SYSTEMD_USER_DIR = path.join(os.homedir(), '.config', 'systemd', 'user');

const WORKERS = {
  face: {
    name: 'face',
    label: 'Face Recognition',
    daemonPath: path.join(__dirname, 'daemon.js'),
    cmdMatch: 'daemon.js',
    pidFile: path.join(CACHE_DIR, 'face-indexer.pid'),
    serviceName: 'gallery-face-indexer.service',
    defaultModel: 'SCRFD-500M + MobileFaceNet',
  },
  location: {
    name: 'location',
    label: 'Location Prediction',
    daemonPath: path.join(__dirname, 'location-daemon.js'),
    cmdMatch: 'location-daemon.js',
    pidFile: path.join(CACHE_DIR, 'location-indexer.pid'),
    serviceName: 'gallery-location-indexer.service',
    defaultModel: 'Temporal + DINOv2-small-q8',
  },
  caption: {
    name: 'caption',
    label: 'Caption Suggestion',
    daemonPath: path.join(__dirname, 'caption-daemon.js'),
    cmdMatch: 'caption-daemon.js',
    pidFile: path.join(CACHE_DIR, 'caption-indexer.pid'),
    serviceName: 'gallery-caption-indexer.service',
    defaultModel: config.CAPTION_MODEL === 'florence2-base'
      ? 'onnx-community/Florence-2-base-ft'
      : config.CAPTION_MODEL === 'florence2-large'
      ? 'onnx-community/Florence-2-large'
      : 'onnx-community/FastVLM-0.5B-ONNX',
  },
  duplicate: {
    name: 'duplicate',
    label: 'Duplicate Detection',
    daemonPath: path.join(__dirname, 'duplicate-daemon.js'),
    cmdMatch: 'duplicate-daemon.js',
    pidFile: path.join(CACHE_DIR, 'duplicate-indexer.pid'),
    serviceName: 'gallery-duplicate-indexer.service',
    defaultModel: 'SHA-256 + 64-bit dHash',
  },
  clutter: {
    name: 'clutter',
    label: 'Clutter & Docs',
    daemonPath: path.join(__dirname, 'clutter-daemon.js'),
    cmdMatch: 'clutter-daemon.js',
    pidFile: path.join(CACHE_DIR, 'clutter-indexer.pid'),
    serviceName: 'gallery-clutter-indexer.service',
    defaultModel: 'EXIF + Vision Heuristics + FastVLM',
  },
};

function isValidWorker(worker) {
  return Boolean(worker && WORKERS[worker]);
}

function readLivePid(workerKey) {
  const def = WORKERS[workerKey];
  if (!def) return null;

  const candidates = [];
  try {
    if (fs.existsSync(def.pidFile)) {
      const p = parseInt(fs.readFileSync(def.pidFile, 'utf8').trim(), 10);
      if (p > 0) candidates.push(p);
    }
  } catch (_) {}

  try {
    const row = db.getWorkerState(workerKey);
    if (row && row.pid > 0 && !candidates.includes(row.pid)) {
      candidates.push(row.pid);
    }
  } catch (_) {}

  for (const pid of candidates) {
    try {
      process.kill(pid, 0);
      const cmdlinePath = `/proc/${pid}/cmdline`;
      if (fs.existsSync(cmdlinePath)) {
        const cmd = fs.readFileSync(cmdlinePath, 'utf8').replace(/\0/g, ' ');
        if (workerKey === 'face') {
          if (cmd.includes('src/ai/daemon.js') || cmd.endsWith('daemon.js')) return pid;
        } else if (cmd.includes(def.cmdMatch)) {
          return pid;
        }
      } else {
        return pid;
      }
    } catch (err) {
      if (err.code === 'EPERM') return pid;
    }
  }
  return null;
}

function hasSystemdUnit(serviceName) {
  return fs.existsSync(path.join(SYSTEMD_USER_DIR, serviceName));
}

function trySystemdAction(serviceName, action) {
  if (!hasSystemdUnit(serviceName)) return false;
  try {
    execFileSync('systemctl', ['--user', action, serviceName], { stdio: 'pipe', timeout: 5000 });
    return true;
  } catch (_) {
    return false;
  }
}

function startWorker(workerKey) {
  const def = WORKERS[workerKey];
  if (!def) throw new Error(`Unknown AI worker: ${workerKey}`);

  const existingPid = readLivePid(workerKey);
  if (existingPid !== null) {
    return { worker: workerKey, started: false, alreadyRunning: true, pid: existingPid };
  }

  if (trySystemdAction(def.serviceName, 'start')) {
    const newPid = readLivePid(workerKey);
    return { worker: workerKey, started: true, via: 'systemd', pid: newPid };
  }

  fs.mkdirSync(CACHE_DIR, { recursive: true });
  const child = spawn(process.execPath, [def.daemonPath], {
    cwd: config.ROOT_DIR,
    detached: true,
    stdio: 'ignore',
  });
  child.unref();
  console.log(`🧠 Spawned detached ${def.label} daemon (PID ${child.pid})`);
  return { worker: workerKey, started: true, via: 'spawn', pid: child.pid };
}

function stopWorker(workerKey) {
  const def = WORKERS[workerKey];
  if (!def) throw new Error(`Unknown AI worker: ${workerKey}`);

  if (trySystemdAction(def.serviceName, 'stop')) {
    try {
      db.upsertWorkerState(workerKey, { status: 'stopped', running: false, pid: null, currentFile: null });
    } catch (_) {}
    return { worker: workerKey, stopped: true, via: 'systemd' };
  }

  const pid = readLivePid(workerKey);
  if (!pid) {
    try {
      db.upsertWorkerState(workerKey, { status: 'stopped', running: false, pid: null, currentFile: null });
    } catch (_) {}
    return { worker: workerKey, stopped: false, reason: 'not_running' };
  }

  try {
    process.kill(pid, 'SIGTERM');
    return { worker: workerKey, stopped: true, via: 'sigterm', pid };
  } catch (err) {
    return { worker: workerKey, stopped: false, error: err.message };
  }
}

function ensureAllDaemonsRunning() {
  const results = {};
  for (const key of Object.keys(WORKERS)) {
    try {
      results[key] = startWorker(key);
    } catch (err) {
      results[key] = { worker: key, started: false, error: err.message };
    }
  }
  return results;
}

function getWorkerStatus(workerKey) {
  const def = WORKERS[workerKey];
  const row = db.getWorkerState(workerKey) || {};
  const livePid = readLivePid(workerKey);
  const heartbeatFresh = row.heartbeat_age_sec !== null && row.heartbeat_age_sec !== undefined && row.heartbeat_age_sec < 45;
  const running = livePid !== null || Boolean(row.running === 1 && heartbeatFresh);

  let processed = row.processed || 0;
  let total = row.total || 0;

  if (workerKey === 'face') {
    processed = db.getAiScanCount();
    total = db.getAiTotalPhotos();
  } else if (workerKey === 'location') {
    const locTotal = db.getMediaCount('all') - db.db.prepare(`SELECT COUNT(*) as c FROM media WHERE latitude IS NOT NULL AND longitude IS NOT NULL AND deleted_at IS NULL AND COALESCE(is_hidden, 0) = 0 AND COALESCE(is_live_companion, 0) = 0`).get().c;
    total = Math.max(total, locTotal);
    const predStats = predictedStore.getPredictedStats();
    processed = Math.max(processed, predStats.active + predStats.removed);
    if (processed > total && total > 0) processed = total;
  } else if (workerKey === 'caption') {
    processed = db.getCaptionedCount();
    total = db.db.prepare(`SELECT COUNT(*) as c FROM media WHERE deleted_at IS NULL AND COALESCE(is_hidden, 0) = 0 AND COALESCE(is_live_companion, 0) = 0`).get().c;
  } else if (workerKey === 'duplicate') {
    total = db.db.prepare(`SELECT COUNT(*) as c FROM media WHERE deleted_at IS NULL AND COALESCE(is_hidden, 0) = 0 AND COALESCE(is_live_companion, 0) = 0`).get().c;
    processed = db.db.prepare(`SELECT COUNT(*) as c FROM media WHERE deleted_at IS NULL AND COALESCE(is_hidden, 0) = 0 AND COALESCE(is_live_companion, 0) = 0 AND phash IS NOT NULL`).get().c;
  } else if (workerKey === 'clutter') {
    total = db.db.prepare(`SELECT COUNT(*) as c FROM media WHERE media_type = 'photo' AND deleted_at IS NULL AND COALESCE(is_hidden, 0) = 0 AND COALESCE(is_live_companion, 0) = 0 AND COALESCE(is_archived, 0) = 0`).get().c;
    processed = db.db.prepare(`SELECT COUNT(*) as c FROM clutter_suggestions cs JOIN media m ON m.id = cs.media_id WHERE m.deleted_at IS NULL AND COALESCE(m.is_hidden, 0) = 0`).get().c;
  }

  const progress = total > 0 ? Math.min(100, Math.round((processed / total) * 100)) : 0;
  const status = !running ? 'stopped' : row.status === 'error' ? 'error' : row.current_file ? 'running' : 'idle';

  return {
    worker: workerKey,
    label: def.label,
    running,
    status,
    pid: livePid || (running ? row.pid : null) || null,
    mode: row.mode || 'daemon',
    processed,
    total,
    progress,
    currentFile: running ? row.current_file : null,
    startedAt: row.started_at || null,
    lastActivity: row.last_heartbeat || null,
    heartbeatAgeSec: row.heartbeat_age_sec ?? null,
    errors: row.errors || 0,
    lastError: row.last_error || null,
    activeModel: row.active_model || def.defaultModel,
    avgMsPerItem: Math.round(row.avg_ms_per_item || 0),
  };
}

function getStatus() {
  const workers = {
    face: getWorkerStatus('face'),
    location: getWorkerStatus('location'),
    caption: getWorkerStatus('caption'),
    duplicate: getWorkerStatus('duplicate'),
    clutter: getWorkerStatus('clutter'),
  };
  const f = workers.face;
  const facesFound = db.getAiTotalFaces();
  const peopleCount = db.getPeopleCount();

  return {
    // Legacy top-level fields (backwards-compatible with face daemon contract)
    running: f.running,
    pid: f.pid,
    mode: f.mode,
    scanned: f.processed,
    totalPhotos: f.total,
    facesFound,
    peopleCount,
    currentFile: f.currentFile,
    startedAt: f.startedAt,
    lastActivity: f.lastActivity,
    errors: f.errors,
    progress: f.progress,
    // Detailed 3-daemon status
    workers,
  };
}

module.exports = {
  WORKERS,
  isValidWorker,
  start: () => startWorker('face'),
  stop: () => stopWorker('face'),
  startWorker,
  stopWorker,
  ensureDaemonRunning: () => startWorker('face'),
  ensureAllDaemonsRunning,
  isDaemonAlive: () => getWorkerStatus('face').running,
  getWorkerStatus,
  getStatus,
};
