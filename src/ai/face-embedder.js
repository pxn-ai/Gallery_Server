/**
 * Face Embedder — MobileFaceNet / ArcFace ONNX model
 *
 * Aligns each detected face via 5-point least-squares similarity transform
 * into a 112x112 RGB crop and extracts an L2-normalized 512-dim embedding vector.
 */
const fs = require('fs');
const ort = require('onnxruntime-node');
const path = require('path');
const { loadNormalizedImage } = require('./face-detector');

const MODELS_DIR = path.join(__dirname, '..', '..', 'models');
const MODEL_CANDIDATES = [
  path.join(MODELS_DIR, 'face', 'w600k_mbf.onnx'),
  path.join(MODELS_DIR, 'w600k_mbf.onnx'),
  path.join(MODELS_DIR, 'face', 'arcface_r100_v1.onnx'),
  path.join(MODELS_DIR, 'arcface_r100_v1.onnx'),
];

const FACE_SIZE = 112;
const MIN_MODEL_BYTES = 500 * 1024;

let session = null;
let inputName = null;
let loadFailed = false;

// InsightFace ArcFace 112x112 reference coordinates:
// [left_eye, right_eye, nose, left_mouth, right_mouth]
const REF_POINTS = [
  [38.2946, 51.6963],
  [73.5318, 51.5014],
  [56.0252, 71.7366],
  [41.5493, 92.3655],
  [70.7299, 92.2041],
];

function resolveModelPath() {
  for (const candidate of MODEL_CANDIDATES) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).size >= MIN_MODEL_BYTES) {
      return candidate;
    }
  }
  return null;
}

/**
 * Initialize the ONNX session (lazy, cached)
 */
async function ensureSession() {
  if (session) return;
  if (loadFailed) throw new Error('Face embedding model failed to load (previous attempt failed)');

  const modelPath = resolveModelPath();
  if (!modelPath) {
    loadFailed = true;
    throw new Error(`Face embedding model not found in ${MODELS_DIR}. Run: npm run download-models`);
  }

  console.log(`🧠 Loading face embedding model (${path.basename(modelPath)})...`);
  try {
    session = await ort.InferenceSession.create(modelPath, {
      executionProviders: ['cpu'],
      graphOptimizationLevel: 'all',
      intraOpNumThreads: 2,
      interOpNumThreads: 1,
    });
    inputName = session.inputNames[0];
    console.log(`   ✅ Embedder loaded (input: ${inputName})`);
  } catch (err) {
    loadFailed = true;
    throw err;
  }
}

/**
 * Compute centered 2D similarity transform (rotation, uniform scale, translation)
 * fitting all 5 facial landmarks onto REF_POINTS via least squares.
 *
 * Mapping:
 *   dst_x = a * src_x - b * src_y + tx
 *   dst_y = b * src_x + a * src_y + ty
 */
function estimateSimilarityTransform(src, dst) {
  const n = Math.min(src.length, dst.length);
  if (n < 2) return null;

  let srcCx = 0, srcCy = 0, dstCx = 0, dstCy = 0;
  for (let i = 0; i < n; i++) {
    srcCx += src[i][0];
    srcCy += src[i][1];
    dstCx += dst[i][0];
    dstCy += dst[i][1];
  }
  srcCx /= n;
  srcCy /= n;
  dstCx /= n;
  dstCy /= n;

  let srcVar = 0;
  let numA = 0;
  let numB = 0;

  for (let i = 0; i < n; i++) {
    const sx = src[i][0] - srcCx;
    const sy = src[i][1] - srcCy;
    const dx = dst[i][0] - dstCx;
    const dy = dst[i][1] - dstCy;
    srcVar += sx * sx + sy * sy;
    numA += sx * dx + sy * dy;
    numB += sx * dy - sy * dx;
  }

  if (srcVar < 1e-6) return null;

  const a = numA / srcVar;
  const b = numB / srcVar;
  const tx = dstCx - (a * srcCx - b * srcCy);
  const ty = dstCy - (b * srcCx + a * srcCy);

  return { a, b, tx, ty };
}

/**
 * Bilinearly warp the 112x112 aligned face directly from the upright RGB buffer
 * into an NCHW normalized Float32Array: (pixel - 127.5) / 128.0.
 */
function warpFaceToTensorData(img, landmarks) {
  const srcPoints = landmarks.map(l => [l.x * img.width, l.y * img.height]);
  const transform = estimateSimilarityTransform(srcPoints, REF_POINTS);
  if (!transform) return null;

  const { a, b, tx, ty } = transform;
  const det = a * a + b * b;
  if (det < 1e-10) return null;

  const invA = a / det;
  const invB = b / det;

  const pixelCount = FACE_SIZE * FACE_SIZE;
  const float32 = new Float32Array(3 * pixelCount);
  const data = img.data;
  const w = img.width;
  const h = img.height;
  const ch = img.channels || 3;
  const invStd = 1 / 128.0;

  for (let outY = 0; outY < FACE_SIZE; outY++) {
    const dy = outY - ty;
    for (let outX = 0; outX < FACE_SIZE; outX++) {
      const dx = outX - tx;
      const sx = invA * dx + invB * dy;
      const sy = -invB * dx + invA * dy;

      const x0 = Math.max(0, Math.min(w - 1, Math.floor(sx)));
      const y0 = Math.max(0, Math.min(h - 1, Math.floor(sy)));
      const x1 = Math.max(0, Math.min(w - 1, x0 + 1));
      const y1 = Math.max(0, Math.min(h - 1, y0 + 1));

      const wx = Math.max(0, Math.min(1, sx - x0));
      const wy = Math.max(0, Math.min(1, sy - y0));
      const w00 = (1 - wx) * (1 - wy);
      const w10 = wx * (1 - wy);
      const w01 = (1 - wx) * wy;
      const w11 = wx * wy;

      const idx00 = (y0 * w + x0) * ch;
      const idx10 = (y0 * w + x1) * ch;
      const idx01 = (y1 * w + x0) * ch;
      const idx11 = (y1 * w + x1) * ch;

      const r = data[idx00] * w00 + data[idx10] * w10 + data[idx01] * w01 + data[idx11] * w11;
      const g = data[idx00 + 1] * w00 + data[idx10 + 1] * w10 + data[idx01 + 1] * w01 + data[idx11 + 1] * w11;
      const bl = data[idx00 + 2] * w00 + data[idx10 + 2] * w10 + data[idx01 + 2] * w01 + data[idx11 + 2] * w11;

      const outIdx = outY * FACE_SIZE + outX;
      float32[outIdx] = (r - 127.5) * invStd;
      float32[pixelCount + outIdx] = (g - 127.5) * invStd;
      float32[2 * pixelCount + outIdx] = (bl - 127.5) * invStd;
    }
  }

  return float32;
}

/**
 * Extract L2-normalized 512-dim embedding from image path, Buffer, or loadNormalizedImage result
 */
async function getEmbedding(imageInput, landmarks) {
  if (!landmarks || landmarks.length < 5) return null;
  await ensureSession();

  const img =
    imageInput && Buffer.isBuffer(imageInput.data) && imageInput.width && imageInput.height
      ? imageInput
      : await loadNormalizedImage(imageInput, 1280);

  const tensorData = warpFaceToTensorData(img, landmarks);
  if (!tensorData) return null;

  const inputTensor = new ort.Tensor('float32', tensorData, [1, 3, FACE_SIZE, FACE_SIZE]);
  const results = await session.run({ [inputName]: inputTensor });
  const outputName = session.outputNames[0];
  const embedding = new Float32Array(results[outputName].data);

  // L2 normalize
  let norm = 0;
  for (let i = 0; i < embedding.length; i++) {
    norm += embedding[i] * embedding[i];
  }
  norm = Math.sqrt(norm);
  if (norm > 0) {
    for (let i = 0; i < embedding.length; i++) {
      embedding[i] /= norm;
    }
  }

  return embedding;
}

/**
 * Release the ONNX session
 */
async function dispose() {
  if (session) {
    await session.release();
    session = null;
    console.log('   Embedder session released');
  }
}

module.exports = { getEmbedding, estimateSimilarityTransform, dispose, resolveModelPath };
