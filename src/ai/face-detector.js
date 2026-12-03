/**
 * Face Detector — SCRFD-500M ONNX model
 *
 * Detects faces in images and returns normalized bounding boxes + 5-point landmarks.
 * Handles EXIF rotation, aspect-preserving letterboxing, (px - 127.5)/128.0 normalization,
 * dynamic ONNX output matching, and SCRFD distance2bbox / distance2kps decoding.
 */
const fs = require('fs');
const os = require('os');
const crypto = require('crypto');
const ort = require('onnxruntime-node');
const sharp = require('sharp');
const path = require('path');
const { isHeic, decodeHeicToJpeg } = require('../heic');

const PREVIEW_DIR = path.join(__dirname, '..', '..', '.gallery_cache', 'previews');

const MODELS_DIR = path.join(__dirname, '..', '..', 'models');
const MODEL_CANDIDATES = [
  path.join(MODELS_DIR, 'face', 'det_500m.onnx'),
  path.join(MODELS_DIR, 'det_500m.onnx'),
  path.join(MODELS_DIR, 'face', 'scrfd_500m_bnkps_shape640x640.onnx'),
  path.join(MODELS_DIR, 'scrfd_500m_bnkps_shape640x640.onnx'),
];

const INPUT_SIZE = 640;
const CONF_THRESHOLD = 0.5;
const NMS_THRESHOLD = 0.4;
const STRIDES = [8, 16, 32];
const MIN_MODEL_BYTES = 500 * 1024;

let session = null;
let inputName = null;
let loadFailed = false;

// Cache anchor grids per stride since INPUT_SIZE is constant (640x640)
const ANCHOR_CACHE = new Map();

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
  if (loadFailed) throw new Error('SCRFD model failed to load (previous attempt failed)');

  const modelPath = resolveModelPath();
  if (!modelPath) {
    loadFailed = true;
    throw new Error(`SCRFD detector model not found in ${MODELS_DIR}. Run: npm run download-models`);
  }

  console.log(`🔍 Loading SCRFD face detection model (${path.basename(modelPath)})...`);
  try {
    session = await ort.InferenceSession.create(modelPath, {
      executionProviders: ['cpu'],
      graphOptimizationLevel: 'all',
      intraOpNumThreads: 2,
      interOpNumThreads: 1,
    });
    inputName = session.inputNames[0];
    console.log(`   ✅ SCRFD loaded (input: ${inputName})`);
  } catch (err) {
    loadFailed = true;
    throw err;
  }
}

/**
 * Decode an image file ONCE into an EXIF-oriented, bounded RGB buffer.
 * Shared with face-embedder so large HEIC/PNG photos are never decoded repeatedly.
 */
async function loadNormalizedImage(imageInput, maxDim = 1280) {
  let sourceInput = imageInput;
  let needsRotate = true;
  let tmpHeicJpg = null;

  if (typeof imageInput === 'string' && isHeic(imageInput)) {
    const hash = crypto.createHash('md5').update(imageInput).digest('hex');
    const cachedPreview = path.join(PREVIEW_DIR, `${hash}.jpg`);
    if (fs.existsSync(cachedPreview) && fs.statSync(cachedPreview).size >= 100) {
      sourceInput = cachedPreview;
      needsRotate = false;
    } else {
      tmpHeicJpg = path.join(
        os.tmpdir(),
        `gallery_ai_${process.pid}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}.jpg`
      );
      await decodeHeicToJpeg(imageInput, tmpHeicJpg, 85);
      sourceInput = tmpHeicJpg;
      needsRotate = false;
    }
  }

  try {
    let pipeline = sharp(sourceInput, { failOn: 'none' });
    if (needsRotate) pipeline = pipeline.rotate();

    const { data, info } = await pipeline
      .resize(maxDim, maxDim, { fit: 'inside', withoutEnlargement: true })
      .removeAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });

    return {
      data,
      width: info.width,
      height: info.height,
      channels: info.channels,
    };
  } finally {
    if (tmpHeicJpg) {
      try { fs.unlinkSync(tmpHeicJpg); } catch (_) {}
    }
  }
}

/**
 * Preprocess upright RGB image with aspect-preserving top-left letterbox to 640x640
 * and InsightFace normalization: (pixel - 127.5) / 128.0
 */
async function preprocessImage(imageInput) {
  const img =
    imageInput && Buffer.isBuffer(imageInput.data) && imageInput.width && imageInput.height
      ? imageInput
      : await loadNormalizedImage(imageInput, 1280);

  const imRatio = img.height / img.width;
  let newW, newH;
  if (imRatio > 1) {
    newH = INPUT_SIZE;
    newW = Math.max(1, Math.round(INPUT_SIZE / imRatio));
  } else {
    newW = INPUT_SIZE;
    newH = Math.max(1, Math.round(INPUT_SIZE * imRatio));
  }

  const { data } = await sharp(img.data, {
    raw: { width: img.width, height: img.height, channels: img.channels || 3 },
  })
    .resize(newW, newH, { fit: 'fill' })
    .extend({
      top: 0,
      bottom: INPUT_SIZE - newH,
      left: 0,
      right: INPUT_SIZE - newW,
      background: { r: 0, g: 0, b: 0 },
    })
    .raw()
    .toBuffer({ resolveWithObject: true });

  const pixelCount = INPUT_SIZE * INPUT_SIZE;
  const float32 = new Float32Array(3 * pixelCount);
  const invStd = 1 / 128.0;

  for (let i = 0; i < pixelCount; i++) {
    const base = i * 3;
    float32[i] = (data[base] - 127.5) * invStd;
    float32[pixelCount + i] = (data[base + 1] - 127.5) * invStd;
    float32[2 * pixelCount + i] = (data[base + 2] - 127.5) * invStd;
  }

  return { float32, newW, newH };
}

function getAnchors(stride) {
  if (ANCHOR_CACHE.has(stride)) return ANCHOR_CACHE.get(stride);
  const anchors = [];
  const fh = Math.ceil(INPUT_SIZE / stride);
  const fw = Math.ceil(INPUT_SIZE / stride);
  for (let i = 0; i < fh; i++) {
    for (let j = 0; j < fw; j++) {
      anchors.push([j, i]);
      anchors.push([j, i]);
    }
  }
  ANCHOR_CACHE.set(stride, anchors);
  return anchors;
}

function computeIoU(boxA, boxB) {
  const x1 = Math.max(boxA[0], boxB[0]);
  const y1 = Math.max(boxA[1], boxB[1]);
  const x2 = Math.min(boxA[2], boxB[2]);
  const y2 = Math.min(boxA[3], boxB[3]);

  const intersection = Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
  const areaA = (boxA[2] - boxA[0]) * (boxA[3] - boxA[1]);
  const areaB = (boxB[2] - boxB[0]) * (boxB[3] - boxB[1]);
  const union = areaA + areaB - intersection;
  return union > 0 ? intersection / union : 0;
}

function nms(detections, iouThreshold) {
  if (detections.length === 0) return [];
  detections.sort((a, b) => b.confidence - a.confidence);

  const kept = [];
  const suppressed = new Set();

  for (let i = 0; i < detections.length; i++) {
    if (suppressed.has(i)) continue;
    kept.push(detections[i]);

    for (let j = i + 1; j < detections.length; j++) {
      if (suppressed.has(j)) continue;
      const iou = computeIoU(
        [detections[i].bbox.x1, detections[i].bbox.y1, detections[i].bbox.x2, detections[i].bbox.y2],
        [detections[j].bbox.x1, detections[j].bbox.y1, detections[j].bbox.x2, detections[j].bbox.y2]
      );
      if (iou > iouThreshold) suppressed.add(j);
    }
  }
  return kept;
}

/**
 * Group SCRFD outputs by stride using tensor dims (anchorCount, lastDim)
 * so both named and unnamed ONNX exports decode reliably.
 */
function mapOutputsByStride(outputs) {
  const byStride = new Map();
  for (const stride of STRIDES) {
    byStride.set(stride, { anchors: getAnchors(stride), score: null, bbox: null, kps: null });
  }

  for (const tensor of Object.values(outputs)) {
    const dims = tensor.dims || [];
    const lastDim = dims.length > 0 ? dims[dims.length - 1] : 1;
    const rowCount = Math.round(tensor.data.length / lastDim);

    for (const stride of STRIDES) {
      const entry = byStride.get(stride);
      if (rowCount === entry.anchors.length) {
        if (lastDim === 1) entry.score = tensor.data;
        else if (lastDim === 4) entry.bbox = tensor.data;
        else if (lastDim === 10) entry.kps = tensor.data;
      }
    }
  }

  return byStride;
}

/**
 * Post-process SCRFD outputs into normalized [0, 1] bounding boxes & landmarks
 */
function postProcess(outputs, newW, newH) {
  const detections = [];
  const byStride = mapOutputsByStride(outputs);

  for (const stride of STRIDES) {
    const { anchors, score: scoreData, bbox: bboxData, kps: kpsData } = byStride.get(stride);
    if (!scoreData || !bboxData) continue;

    for (let i = 0; i < anchors.length; i++) {
      const score = scoreData[i];
      if (score < CONF_THRESHOLD) continue;

      const [anchorX, anchorY] = anchors[i];

      // SCRFD distance2bbox: [left, top, right, bottom] distances from anchor center
      const x1 = (anchorX - bboxData[i * 4]) * stride;
      const y1 = (anchorY - bboxData[i * 4 + 1]) * stride;
      const x2 = (anchorX + bboxData[i * 4 + 2]) * stride;
      const y2 = (anchorY + bboxData[i * 4 + 3]) * stride;

      // Map from letterboxed 640-space to [0, 1] normalized coordinates of upright image
      const nx1 = Math.max(0, Math.min(1, x1 / newW));
      const ny1 = Math.max(0, Math.min(1, y1 / newH));
      const nx2 = Math.max(0, Math.min(1, x2 / newW));
      const ny2 = Math.max(0, Math.min(1, y2 / newH));

      if (nx2 - nx1 < 0.012 || ny2 - ny1 < 0.012) continue;

      let landmarks = null;
      if (kpsData) {
        landmarks = [];
        for (let k = 0; k < 5; k++) {
          const lx = ((anchorX + kpsData[i * 10 + k * 2]) * stride) / newW;
          const ly = ((anchorY + kpsData[i * 10 + k * 2 + 1]) * stride) / newH;
          landmarks.push({
            x: Math.max(0, Math.min(1, lx)),
            y: Math.max(0, Math.min(1, ly)),
          });
        }
      }

      detections.push({
        bbox: { x1: nx1, y1: ny1, x2: nx2, y2: ny2 },
        confidence: score,
        landmarks,
      });
    }
  }

  return nms(detections, NMS_THRESHOLD).map(d => ({
    bbox: {
      x: d.bbox.x1,
      y: d.bbox.y1,
      w: d.bbox.x2 - d.bbox.x1,
      h: d.bbox.y2 - d.bbox.y1,
    },
    confidence: d.confidence,
    landmarks: d.landmarks,
  }));
}

/**
 * Detect faces in an image (accepts file path, Buffer, or pre-decoded loadNormalizedImage result)
 *
 * @returns {Promise<Array<{bbox, confidence, landmarks}>>}
 */
async function detectFaces(imageInput) {
  await ensureSession();

  const { float32, newW, newH } = await preprocessImage(imageInput);
  const inputTensor = new ort.Tensor('float32', float32, [1, 3, INPUT_SIZE, INPUT_SIZE]);

  const results = await session.run({ [inputName]: inputTensor });
  return postProcess(results, newW, newH);
}

/**
 * Release the ONNX session
 */
async function dispose() {
  if (session) {
    await session.release();
    session = null;
    console.log('   SCRFD session released');
  }
}

module.exports = { detectFaces, loadNormalizedImage, dispose, resolveModelPath };
