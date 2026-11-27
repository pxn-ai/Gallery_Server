/**
 * Download ONNX models for face detection and recognition
 * Uses lightweight InsightFace buffalo_sc / buffalo_s models optimized for Raspberry Pi.
 */
const fs = require('fs');
const path = require('path');
const { Readable } = require('stream');
const { finished } = require('stream/promises');

const MODELS_DIR = path.join(__dirname, '..', 'models');
const MIN_MODEL_BYTES = 500 * 1024; // 500 KB sanity threshold

const MODELS = [
  {
    name: 'det_500m.onnx',
    urls: [
      'https://huggingface.co/WePrompt/buffalo_sc/resolve/main/det_500m.onnx',
      'https://huggingface.co/deepghs/insightface/resolve/main/buffalo_s/det_500m.onnx',
    ],
    description: 'Face detection (SCRFD-500M)',
  },
  {
    name: 'w600k_mbf.onnx',
    urls: [
      'https://huggingface.co/WePrompt/buffalo_sc/resolve/main/w600k_mbf.onnx',
      'https://huggingface.co/deepghs/insightface/resolve/main/buffalo_s/w600k_mbf.onnx',
    ],
    description: 'Face recognition (MobileFaceNet WebFace600K)',
  },
];

async function downloadFromUrl(url, destPath) {
  const tmpPath = `${destPath}.${process.pid}.tmp`;
  try {
    const res = await fetch(url, {
      redirect: 'follow',
      headers: { 'User-Agent': 'GalleryServer/2.0' },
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

async function ensureModel(model) {
  const destPath = path.join(MODELS_DIR, model.name);
  if (fs.existsSync(destPath)) {
    const size = fs.statSync(destPath).size;
    if (size >= MIN_MODEL_BYTES) {
      console.log(`  ✅ ${model.description} — already present (${(size / 1024 / 1024).toFixed(1)} MB)`);
      return true;
    }
    try { fs.unlinkSync(destPath); } catch (_) {}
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

async function downloadModels() {
  console.log('\n🤖 Gallery Server — Model Download\n');
  fs.mkdirSync(MODELS_DIR, { recursive: true });

  let allOk = true;
  for (const model of MODELS) {
    try {
      await ensureModel(model);
    } catch (err) {
      allOk = false;
      console.error(`  ❌ Failed to download ${model.description}: ${err.message}`);
    }
  }
  console.log(allOk ? '\n✅ Models ready!\n' : '\n⚠ Some models failed to download.\n');
  return allOk;
}

if (require.main === module) {
  downloadModels()
    .then(ok => process.exit(ok ? 0 : 1))
    .catch(err => {
      console.error(err);
      process.exit(1);
    });
}

module.exports = { downloadModels, MODELS_DIR, MODELS };
