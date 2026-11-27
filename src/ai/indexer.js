/**
 * AI Face Indexer Coordinator
 *
 * Interfaces with the persistent background face-indexer daemon (src/ai/daemon.js)
 * so face indexing continues independently even when server.js is stopped.
 */
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const config = require('../config');
const db = require('../db');

const DAEMON_PATH = path.join(__dirname, 'daemon.js');
const PID_FILE = path.join(config.ROOT_DIR, '.gallery_cache', 'face-indexer.pid');

function readLivePid() {
  const candidates = [];
  try {
    if (fs.existsSync(PID_FILE)) {
      const p = parseInt(fs.readFileSync(PID_FILE, 'utf8').trim(), 10);
      if (p > 0) candidates.push(p);
    }
  } catch (_) {}

  try {
    const state = db.getAiWorkerState();
    if (state && state.pid > 0 && !candidates.includes(state.pid)) {
      candidates.push(state.pid);
    }
  } catch (_) {}

  for (const pid of candidates) {
    try {
      process.kill(pid, 0);
      const cmdlinePath = `/proc/${pid}/cmdline`;
      if (fs.existsSync(cmdlinePath)) {
        const cmd = fs.readFileSync(cmdlinePath, 'utf8').replace(/\0/g, ' ');
        if (cmd.includes('daemon.js')) return pid;
      } else {
        return pid;
      }
    } catch (err) {
      if (err.code === 'EPERM') return pid;
    }
  }
  return null;
}

function isDaemonAlive() {
  if (readLivePid() !== null) return true;
  try {
    const state = db.getAiWorkerState();
    return Boolean(
      state &&
      state.running === 1 &&
      state.heartbeat_age_sec !== null &&
      state.heartbeat_age_sec < 45
    );
  } catch (_) {
    return false;
  }
}

/**
 * Ensure the detached background face-indexer daemon is running
 */
function ensureDaemonRunning() {
  const existingPid = readLivePid();
  if (existingPid !== null) {
    return { started: false, alreadyRunning: true, pid: existingPid };
  }

  const child = spawn(process.execPath, [DAEMON_PATH], {
    cwd: config.ROOT_DIR,
    detached: true,
    stdio: 'ignore',
  });
  child.unref();
  console.log(`🧠 Spawned detached AI face-indexer daemon (PID ${child.pid})`);
  return { started: true, alreadyRunning: false, pid: child.pid };
}

function start() {
  return ensureDaemonRunning();
}

function stop() {
  const pid = readLivePid();
  if (!pid) return { stopped: false, reason: 'not_running' };
  try {
    process.kill(pid, 'SIGTERM');
    return { stopped: true, pid };
  } catch (err) {
    return { stopped: false, error: err.message };
  }
}

function getStatus() {
  const worker = db.getAiWorkerState() || {};
  const scanned = db.getAiScanCount();
  const totalPhotos = db.getAiTotalPhotos();
  const facesFound = db.getAiTotalFaces();
  const peopleCount = db.getPeopleCount();
  const livePid = readLivePid();
  const running =
    livePid !== null ||
    Boolean(worker.running === 1 && worker.heartbeat_age_sec !== null && worker.heartbeat_age_sec < 45);

  return {
    running,
    pid: livePid || worker.pid || null,
    mode: worker.mode || 'daemon',
    scanned,
    totalPhotos,
    facesFound,
    peopleCount,
    currentFile: running ? worker.current_file : null,
    startedAt: worker.started_at || null,
    lastActivity: worker.last_heartbeat || null,
    errors: worker.errors || 0,
    progress: totalPhotos > 0 ? Math.round((scanned / totalPhotos) * 100) : 0,
  };
}

module.exports = { start, stop, ensureDaemonRunning, getStatus, isDaemonAlive };
