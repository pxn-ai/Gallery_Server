/**
 * Download ONNX models for all three independent AI daemons:
 *   - models/face/     (SCRFD-500M + MobileFaceNet WebFace600K)
 *   - models/location/ (DINOv2-small quantized ONNX for visual location k-NN)
 *   - models/caption/  (FastVLM-0.5B-ONNX default, plus optional Florence-2 fallbacks)
 */
const fs = require('fs');
const path = require('path');
const { Readable } = require('stream');
const { finished } = require('stream/promises');
const config = require('../src/config');

const MODELS_DIR = path.join(__dirname, '..', 'models');
const FACE_MODELS_DIR = path.join(MODELS_DIR, 'face');
const LOCATION_MODELS_DIR = path.join(MODELS_DIR, 'location');
const CAPTION_MODELS_DIR = path.join(MODELS_DIR, 'caption');
const MIN_MODEL_BYTES = 500 * 1024;

const FACE_MODELS = [
  {
    name: 'det_500m.onnx',
    legacyPath: path.join(MODELS_DIR, 'det_500m.onnx'),
    urls: [
      'https://huggingface.co/WePrompt/buffalo_sc/resolve/main/det_500m.onnx',
      'https://huggingface.co/deepghs/insightface/resolve/main/buffalo_s/det_500m.onnx',
    ],
    description: 'Face detection (SCRFD-500M)',
  },
  {
    name: 'w600k_mbf.onnx',
    legacyPath: path.join(MODELS_DIR, 'w600k_mbf.onnx'),
    urls: [
      'https://huggingface.co/WePrompt/buffalo_sc/resolve/main/w600k_mbf.onnx',
      'https://huggingface.co/deepghs/insightface/resolve/main/buffalo_s/w600k_mbf.onnx',
    ],
    description: 'Face recognition (MobileFaceNet WebFace600K)',
  },
];

const LOCATION_MODELS = [
  {
    name: 'dinov2_small_quantized.onnx',
    urls: [
      'https://huggingface.co/Xenova/dinov2-small/resolve/main/onnx/model_quantized.onnx',
    ],
    description: 'Location visual embeddings (DINOv2-small quantized)',
  },
];

async function downloadFromUrl(url, destPath) {
  const tmpPath = `${destPath}.${process.pid}.tmp`;
  try {
    const res = await fetch(url, {
      redirect: 'follow',
      headers: { 'User-Agent': 'GalleryServer/3.0' },
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status} ${res.statusText}`);
    }
    if (!res.body) {
      throw new Error('Empty response body');
    }

    const fileStream = fs.createWriteStream(tmpPath);
    await finished(Readable.fromWeb(res.body).pipe(fileStream));

    const stat = fs.statSync(tmpPath);
    if (stat.size < MIN_MODEL_BYTES) {
      throw new Error(`Downloaded file too small (${stat.size} bytes)`);
    }

    fs.renameSync(tmpPath, destPath);
    return stat.size;
  } catch (err) {
    try { fs.unlinkSync(tmpPath); } catch (_) {}
    throw err;
  }
}

async function ensureModelInDir(model, targetDir) {
  fs.mkdirSync(targetDir, { recursive: true });
  const destPath = path.join(targetDir, model.name);

  if (fs.existsSync(destPath)) {
    const size = fs.statSync(destPath).size;
    if (size >= MIN_MODEL_BYTES) {
      console.log(`  ✅ ${model.description} — ready (${(size / 1024 / 1024).toFixed(1)} MB)`);
      return true;
    }
    try { fs.unlinkSync(destPath); } catch (_) {}
  }

  // Migrate/copy legacy root model if present
  if (model.legacyPath && fs.existsSync(model.legacyPath)) {
    const legacySize = fs.statSync(model.legacyPath).size;
    if (legacySize >= MIN_MODEL_BYTES) {
      fs.copyFileSync(model.legacyPath, destPath);
      console.log(`  ✅ ${model.description} — migrated to ${path.relative(MODELS_DIR, destPath)} (${(legacySize / 1024 / 1024).toFixed(1)} MB)`);
      return true;
    }
  }

  console.log(`  ⬇️  Downloading ${model.description}...`);
  let lastErr = null;
  for (const url of model.urls) {
    try {
      const size = await downloadFromUrl(url, destPath);
      console.log(`  ✅ ${model.description} — ${(size / 1024 / 1024).toFixed(1)} MB`);
      return true;
    } catch (err) {
      lastErr = err;
      console.warn(`     ⚠ Mirror failed (${url}): ${err.message}`);
    }
  }
  throw lastErr || new Error(`Failed to download ${model.name}`);
}

async function downloadCaptionModels({ allCaptionModels = false } = {}) {
  fs.mkdirSync(CAPTION_MODELS_DIR, { recursive: true });
  const captionEngine = require('../src/ai/caption-engine');
  const keys = allCaptionModels
    ? ['fastvlm', 'florence2-base', 'florence2-large']
    : [config.CAPTION_MODEL || 'fastvlm'];

  let ok = true;
  for (const key of keys) {
    try {
      console.log(`  ⬇️  Caching caption model (${key}) into models/caption/...`);
      await captionEngine.ensureModelDownloaded(key);
      if (allCaptionModels) await captionEngine.disposeModel();
    } catch (err) {
      ok = false;
      console.error(`  ❌ Caption model (${key}) failed: ${err.message}`);
    }
  }
  if (!allCaptionModels) {
    try { await captionEngine.disposeModel(); } catch (_) {}
  }
  return ok;
}

async function downloadModels({ onlyWorker = null, allCaptionModels = false } = {}) {
  console.log('\n🤖 Gallery Server — AI Models Download\n');
  fs.mkdirSync(MODELS_DIR, { recursive: true });

  let allOk = true;

  if (!onlyWorker || onlyWorker === 'face') {
    for (const m of FACE_MODELS) {
      try {
        await ensureModelInDir(m, FACE_MODELS_DIR);
      } catch (err) {
        allOk = false;
        console.error(`  ❌ Failed ${m.description}: ${err.message}`);
      }
    }
  }

  if (!onlyWorker || onlyWorker === 'location') {
    for (const m of LOCATION_MODELS) {
      try {
        await ensureModelInDir(m, LOCATION_MODELS_DIR);
      } catch (err) {
        allOk = false;
        console.error(`  ❌ Failed ${m.description}: ${err.message}`);
      }
    }
  }

  if (!onlyWorker || onlyWorker === 'caption') {
    const capOk = await downloadCaptionModels({ allCaptionModels });
    if (!capOk) allOk = false;
  }

  console.log(allOk ? '\n✅ All requested AI models ready!\n' : '\n⚠ Some models failed to download.\n');
  return allOk;
}

if (require.main === module) {
  const args = new Set(process.argv.slice(2));
  const onlyWorker = args.has('--face') ? 'face' : args.has('--location') ? 'location' : args.has('--caption') ? 'caption' : null;
  const allCaptionModels = args.has('--all-captions');
  downloadModels({ onlyWorker, allCaptionModels })
    .then(ok => process.exit(ok ? 0 : 1))
    .catch(err => {
      console.error(err);
      process.exit(1);
    });
}

module.exports = {
  downloadModels,
  MODELS_DIR,
  FACE_MODELS_DIR,
  LOCATION_MODELS_DIR,
  CAPTION_MODELS_DIR,
  MODELS: FACE_MODELS,
};
