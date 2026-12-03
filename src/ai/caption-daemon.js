/**
 * Standalone Always-On AI Caption Suggestion Daemon
 *
 * Runs persistently in the background — even when server.js is stopped.
 * Processes 1 item at a time using quantized ONNX weights (FastVLM-0.5B-ONNX default,
 * or Florence-2 fallbacks via CAPTION_MODEL) capped at intraOpNumThreads = 2.
 *
 * Never overwrites manual user_caption entries; only regenerates ai_caption when
 * caption_context_hash changes or user triggers Regenerate.
 */
require('../config');
const fs = require('fs');
const path = require('path');
const config = require('../config');
const db = require('../db');
const captionEngine = require('./caption-engine');

const CACHE_DIR = path.join(config.ROOT_DIR, '.gallery_cache');
const PID_FILE = path.join(CACHE_DIR, 'caption-indexer.pid');

const YIELD_BETWEEN_ITEMS_MS = 600;
const IDLE_POLL_MS = 2000;

let shouldStop = false;
let startedAt = new Date().toISOString();
let errorCount = 0;
let lastError = null;
let currentFile = null;
let avgMsPerItem = 0;
let processedInSession = 0;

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
      return cmd.includes('caption-daemon.js');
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
      console.log(`💬 Caption indexer daemon already running (PID ${existingPid}). Exiting duplicate.`);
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
    const spec = captionEngine.getConfiguredSpec();
    const processed = db.getCaptionedCount();
    const total = db.getMediaCount('all');
    const status = statusOverride || (!running ? 'stopped' : currentFile ? 'running' : 'idle');

    db.upsertWorkerState('caption', {
      status,
      running,
      pid: process.pid,
      currentFile,
      startedAt,
      processed,
      total,
      errors: errorCount,
      lastError,
      activeModel: spec.modelId,
      avgMsPerItem: Math.round(avgMsPerItem),
      mode: 'daemon',
    });
  } catch (_) {}
}

async function main() {
  acquirePidLock();
  updateState(true, 'loading');

  const shutdown = () => {
    if (shouldStop) return;
    shouldStop = true;
    console.log('\n💬 Caption indexer daemon shutting down...');
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  const spec = captionEngine.getConfiguredSpec();
  console.log(`💬 Caption daemon starting (${spec.modelId}, PID ${process.pid})`);

  while (!shouldStop) {
    try {
      const pending = db.getNextUncaptionedMedia(1);
      if (pending.length === 0) {
        currentFile = null;
        updateState(true, 'idle');
        await sleep(IDLE_POLL_MS);
        continue;
      }

      const item = pending[0];
      currentFile = item.file_name;

      if (!fs.existsSync(item.file_path)) {
        db.markCaptionUpToDate(item.id);
        currentFile = null;
        continue;
      }

      // Skip VLM inference if hash matches and not force-regenerated (caption_stale === 2)
      const ctx = captionEngine.buildMediaCaptionContext(item);
      if (
        item.caption_stale === 1 &&
        item.ai_caption &&
        item.caption_context_hash === ctx.contextHash &&
        item.caption_model === ctx.modelId
      ) {
        db.markCaptionUpToDate(item.id);
        currentFile = null;
        continue;
      }

      updateState(true, 'running');
      const t0 = Date.now();
      const result = await captionEngine.generateCaptionForMedia(item);
      const elapsed = Date.now() - t0;

      avgMsPerItem = avgMsPerItem ? avgMsPerItem * 0.8 + elapsed * 0.2 : elapsed;
      db.saveAiCaption({
        id: item.id,
        aiCaption: result.caption,
        contextHash: result.contextHash,
        model: result.modelId,
      });

      processedInSession++;
      currentFile = null;
      updateState(true, 'running');

      if (processedInSession === 1 || processedInSession % 5 === 0) {
        console.log(`   💬 [${item.file_name}] (${elapsed}ms) "${result.caption}"`);
      }

      await sleep(YIELD_BETWEEN_ITEMS_MS);
    } catch (err) {
      console.error(`   ⚠ Caption error (${currentFile || 'loop'}): ${err.message}`);
      errorCount++;
      lastError = err.message;
      // Avoid infinite poison-pill loop on a single corrupt file
      try {
        const failed = db.getNextUncaptionedMedia(1)[0];
        if (failed && failed.file_name === currentFile) {
          db.markCaptionUpToDate(failed.id);
        }
      } catch (_) {}
      currentFile = null;
      updateState(true, 'error');
      await sleep(3000);
    }
  }

  currentFile = null;
  updateState(false, 'stopped');
  await captionEngine.disposeModel();
  releasePidLock();
  console.log('💬 Caption indexer daemon stopped cleanly.');
  process.exit(0);
}

main().catch(async (err) => {
  console.error('Caption indexer daemon crashed:', err);
  errorCount++;
  lastError = err.message;
  updateState(false, 'error');
  try { await captionEngine.disposeModel(); } catch (_) {}
  releasePidLock();
  process.exit(1);
});
