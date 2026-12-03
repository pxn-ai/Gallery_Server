/**
 * AI Caption Engine (@huggingface/transformers + ONNX Runtime CPU)
 *
 * Default: onnx-community/FastVLM-0.5B-ONNX (quantized q8/q4 CPU-safe for Raspberry Pi)
 * Optional .env fallbacks: onnx-community/Florence-2-base-ft | onnx-community/Florence-2-large
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');
const sharp = require('sharp');
const config = require('../config');
const db = require('../db');
const { getPreview, getThumbnail } = require('../thumbnailer');
const predictedStore = require('../services/predicted-locations');

sharp.concurrency(2);

const CAPTION_CACHE_DIR = path.join(config.ROOT_DIR, 'models', 'caption');
const SESSION_OPTIONS = { intraOpNumThreads: 2, interOpNumThreads: 1 };

const MODEL_SPECS = {
  fastvlm: {
    key: 'fastvlm',
    modelId: 'onnx-community/FastVLM-0.5B-ONNX',
    family: 'fastvlm',
    primaryDtype: {
      embed_tokens: 'q8',
      vision_encoder: 'q4',
      decoder_model_merged: 'q4',
    },
    fallbackDtype: {
      embed_tokens: 'int8',
      vision_encoder: 'fp32',
      decoder_model_merged: 'q4',
    },
  },
  'florence2-base': {
    key: 'florence2-base',
    modelId: 'onnx-community/Florence-2-base-ft',
    family: 'florence2',
    primaryDtype: {
      embed_tokens: 'q8',
      vision_encoder: 'q4',
      encoder_model: 'q4',
      decoder_model_merged: 'q4',
    },
    fallbackDtype: {
      embed_tokens: 'int8',
      vision_encoder: 'q4',
      encoder_model: 'q4',
      decoder_model_merged: 'q4',
    },
  },
  'florence2-large': {
    key: 'florence2-large',
    modelId: 'onnx-community/Florence-2-large',
    family: 'florence2',
    primaryDtype: {
      embed_tokens: 'q8',
      vision_encoder: 'q4',
      encoder_model: 'q4',
      decoder_model_merged: 'q4',
    },
    fallbackDtype: {
      embed_tokens: 'int8',
      vision_encoder: 'q4',
      encoder_model: 'q4',
      decoder_model_merged: 'q4',
    },
  },
};

let tfPromise = null;
let loadedKey = null;
let loadedSpec = null;
let loadedProcessor = null;
let loadedModel = null;
let loadingPromise = null;

function getConfiguredSpec(overrideKey = null) {
  const key = (overrideKey || config.CAPTION_MODEL || 'fastvlm').toLowerCase();
  return MODEL_SPECS[key] || MODEL_SPECS.fastvlm;
}

async function getTransformers() {
  if (!tfPromise) {
    tfPromise = import('@huggingface/transformers').then((mod) => {
      fs.mkdirSync(CAPTION_CACHE_DIR, { recursive: true });
      mod.env.cacheDir = CAPTION_CACHE_DIR;
      mod.env.allowLocalModels = true;
      mod.env.allowRemoteModels = true;
      if (mod.env.backends?.onnx?.wasm) {
        mod.env.backends.onnx.wasm.numThreads = 2;
      }
      return mod;
    });
  }
  return tfPromise;
}

async function disposeModel() {
  if (loadedModel && typeof loadedModel.dispose === 'function') {
    try { await loadedModel.dispose(); } catch (_) {}
  }
  loadedModel = null;
  loadedProcessor = null;
  loadedKey = null;
  loadedSpec = null;
}

async function ensureModelLoaded(modelKey = null) {
  const spec = getConfiguredSpec(modelKey);
  if (loadedModel && loadedProcessor && loadedKey === spec.key) {
    return { spec: loadedSpec, processor: loadedProcessor, model: loadedModel };
  }
  if (loadingPromise) return loadingPromise;

  loadingPromise = (async () => {
    try {
      if (loadedKey && loadedKey !== spec.key) {
        await disposeModel();
      }
      const tf = await getTransformers();
      console.log(`💬 Loading caption model: ${spec.modelId}...`);

      const processor = await tf.AutoProcessor.from_pretrained(spec.modelId);
      const LoaderCls =
        spec.family === 'florence2'
          ? tf.Florence2ForConditionalGeneration
          : tf.AutoModelForImageTextToText;

      let model;
      try {
        model = await LoaderCls.from_pretrained(spec.modelId, {
          dtype: spec.primaryDtype,
          device: 'cpu',
          session_options: SESSION_OPTIONS,
        });
      } catch (primaryErr) {
        console.warn(`   ⚠ Primary dtype failed (${primaryErr.message}), retrying fallback dtype...`);
        model = await LoaderCls.from_pretrained(spec.modelId, {
          dtype: spec.fallbackDtype,
          device: 'cpu',
          session_options: SESSION_OPTIONS,
        });
      }

      loadedKey = spec.key;
      loadedSpec = spec;
      loadedProcessor = processor;
      loadedModel = model;
      console.log(`   ✅ Caption model ready: ${spec.modelId}`);
      return { spec, processor, model };
    } finally {
      loadingPromise = null;
    }
  })();

  return loadingPromise;
}

async function ensureModelDownloaded(modelKey = null) {
  const spec = getConfiguredSpec(modelKey);
  const { model } = await ensureModelLoaded(spec.key);
  return { spec, modelId: spec.modelId, ok: Boolean(model) };
}

function runFfmpegFrame(videoPath, timestampSec, outJpg) {
  return new Promise((resolve) => {
    execFile(
      'ffmpeg',
      [
        '-ss',
        String(Math.max(0, timestampSec).toFixed(2)),
        '-i',
        videoPath,
        '-frames:v',
        '1',
        '-vf',
        'scale=768:-2',
        '-q:v',
        '3',
        '-y',
        outJpg,
      ],
      { timeout: 15000 },
      (err) => resolve(!err && fs.existsSync(outJpg))
    );
  });
}

async function prepareInputImage(media, spec) {
  const tf = await getTransformers();
  const stamp = `${process.pid}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  const tmpFiles = [];

  try {
    const targetPath = path.join(os.tmpdir(), `gal_cap_${stamp}.jpg`);
    tmpFiles.push(targetPath);

    if (media.media_type === 'video' && fs.existsSync(media.file_path)) {
      const duration = Number(media.duration) || 0;
      const useGrid = spec.family === 'fastvlm' && duration >= 3;

      if (useGrid) {
        const fractions = [0.15, 0.4, 0.65, 0.85];
        const frameBuffers = [];
        for (let i = 0; i < fractions.length; i++) {
          const frameFile = path.join(os.tmpdir(), `gal_cap_f${i}_${stamp}.jpg`);
          tmpFiles.push(frameFile);
          const ok = await runFfmpegFrame(media.file_path, duration * fractions[i], frameFile);
          if (ok) {
            const buf = await sharp(frameFile, { failOn: 'none' })
              .resize(512, 512, { fit: 'cover' })
              .toBuffer();
            frameBuffers.push(buf);
          }
        }

        if (frameBuffers.length === 4) {
          await sharp({
            create: {
              width: 1024,
              height: 1024,
              channels: 3,
              background: { r: 0, g: 0, b: 0 },
            },
          })
            .composite([
              { input: frameBuffers[0], left: 0, top: 0 },
              { input: frameBuffers[1], left: 512, top: 0 },
              { input: frameBuffers[2], left: 0, top: 512 },
              { input: frameBuffers[3], left: 512, top: 512 },
            ])
            .jpeg({ quality: 88 })
            .toFile(targetPath);
          const raw = await tf.RawImage.read(targetPath);
          return { rawImage: raw, isMultiFrameVideo: true };
        }
      }

      const previewPath = (await getPreview(media)) || (await getThumbnail(media, { priority: 'low' }));
      if (!previewPath || !fs.existsSync(previewPath)) {
        throw new Error('Could not extract frame for video captioning');
      }
      await sharp(previewPath, { failOn: 'none' })
        .resize(1024, 1024, { fit: 'inside', withoutEnlargement: true })
        .jpeg({ quality: 88 })
        .toFile(targetPath);
      const raw = await tf.RawImage.read(targetPath);
      return { rawImage: raw, isMultiFrameVideo: false };
    }

    // Photo path: use 1400px cached preview (already handles HEIC/EXIF cleanly)
    const previewPath = (await getPreview(media)) || (await getThumbnail(media, { priority: 'low' }));
    if (!previewPath || !fs.existsSync(previewPath)) {
      throw new Error('Preview image unavailable for captioning');
    }
    await sharp(previewPath, { failOn: 'none' })
      .resize(1024, 1024, { fit: 'inside', withoutEnlargement: true })
      .jpeg({ quality: 88 })
      .toFile(targetPath);
    const raw = await tf.RawImage.read(targetPath);
    return { rawImage: raw, isMultiFrameVideo: false };
  } finally {
    for (const f of tmpFiles) {
      try { if (fs.existsSync(f)) fs.unlinkSync(f); } catch (_) {}
    }
  }
}

function getTimeOfDayBucket(dateTakenStr) {
  if (!dateTakenStr) return null;
  const m = String(dateTakenStr).match(/T(\d{2}):/);
  if (!m) return null;
  const hr = parseInt(m[1], 10);
  if (isNaN(hr)) return null;
  if (hr >= 5 && hr < 12) return 'morning';
  if (hr >= 12 && hr < 17) return 'afternoon';
  if (hr >= 17 && hr < 21) return 'evening';
  return 'night';
}

function formatReadableDate(dateStr, includeTimeOfDay) {
  if (!dateStr) return null;
  const d = new Date(dateStr);
  if (isNaN(d.getTime())) return null;
  const datePart = d.toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' });
  if (!includeTimeOfDay) return datePart;
  const tod = getTimeOfDayBucket(dateStr);
  return tod ? `${datePart}, ${tod}` : datePart;
}

function isUsefulPlaceName(name) {
  if (!name || typeof name !== 'string') return false;
  const trimmed = name.trim();
  if (!trimmed) return false;
  if (/^Near\s+-?\d/i.test(trimmed)) return false;
  return true;
}

/**
 * Assemble structured context + deterministic SHA-1 hash for smart regeneration.
 */
function buildMediaCaptionContext(media, modelKey = null) {
  const spec = getConfiguredSpec(modelKey);
  const rawFaces = db.getFacesWithPersonByMedia(media.id);
  const seenPeople = new Set();
  const peopleHashList = [];
  const peopleDescriptions = [];

  for (const f of rawFaces) {
    if (!f.person_id || seenPeople.has(f.person_id)) continue;
    seenPeople.add(f.person_id);

    const name = f.person_name ? f.person_name.trim() : '';
    const relation = f.person_relation ? f.person_relation.trim() : '';
    const category = f.person_category ? f.person_category.trim() : '';

    if (!name && !relation && !category) continue;

    peopleHashList.push({ id: f.person_id, name, relation, category });

    const quals = [relation, category].filter(Boolean);
    if (name && quals.length > 0) {
      peopleDescriptions.push(`${name} (${quals.join(', ')})`);
    } else if (name) {
      peopleDescriptions.push(name);
    } else if (relation) {
      peopleDescriptions.push(category ? `${relation} (${category})` : relation);
    } else if (category) {
      peopleDescriptions.push(`someone from ${category}`);
    }
  }

  peopleHashList.sort((a, b) => a.id - b.id);

  let placeName = null;
  if (isUsefulPlaceName(media.location_name)) {
    placeName = media.location_name.trim();
  } else {
    const pred = predictedStore.getPredicted(media.id);
    if (pred && isUsefulPlaceName(pred.placeName) && (pred.status === 'edited' || pred.confidence >= 0.6)) {
      placeName = pred.placeName.trim();
    }
  }

  const rawDate = media.date_taken || media.date_modified;
  const dateLabel = formatReadableDate(rawDate, Boolean(media.date_taken));

  const contextHash = crypto
    .createHash('sha1')
    .update(
      JSON.stringify({
        modelId: spec.modelId,
        people: peopleHashList,
        placeName,
        dateLabel,
      })
    )
    .digest('hex')
    .slice(0, 20);

  return {
    modelId: spec.modelId,
    spec,
    peopleDescriptions,
    placeName,
    dateLabel,
    contextHash,
  };
}

function cleanGeneratedCaption(text) {
  let out = String(text || '')
    .replace(/<\|im_end\|>/g, '')
    .replace(/<\|endoftext\|>/g, '')
    .replace(/<\/?s>/g, '')
    .replace(/\s+/g, ' ')
    .trim();

  out = out.replace(/^["'`]+|["'`]+$/g, '').trim();
  out = out.replace(
    /^(?:The|This)\s+(?:image|photo|picture|scene|video)\s+(?:shows|depicts|captures|features|presents|displays|highlights|is of)\s+/i,
    (m) => {
      const rest = out.slice(m.length);
      return rest ? '' : m;
    }
  );
  if (out) {
    out = out.charAt(0).toUpperCase() + out.slice(1);
  }

  // Drop trailing truncated clause when max_new_tokens cuts off mid-sentence
  const sentences = out.match(/[^.!?]+[.!?]+/g);
  if (sentences && sentences.length > 0) {
    out = sentences.slice(0, 2).map((s) => s.trim()).join(' ').trim();
  }
  if (out && !/[.!?]$/.test(out)) {
    out += '.';
  }
  return out;
}

function joinNaturalList(items) {
  if (items.length === 0) return '';
  if (items.length === 1) return items[0];
  if (items.length === 2) return `${items[0]} and ${items[1]}`;
  return `${items.slice(0, -1).join(', ')}, and ${items[items.length - 1]}`;
}

function enrichCaptionWithContext(baseCaption, ctx) {
  let out = (baseCaption || '').trim();
  const lower = out.toLowerCase();

  const missingPeople = (ctx.peopleDescriptions || []).filter((desc) => {
    const coreName = desc.replace(/\s*\([^)]*\)\s*$/, '').trim().toLowerCase();
    return coreName && !lower.includes(coreName);
  });

  const placeMissing =
    ctx.placeName && !lower.includes(ctx.placeName.trim().toLowerCase()) ? ctx.placeName.trim() : null;

  const parts = [];
  if (missingPeople.length > 0) {
    parts.push(`Featuring ${joinNaturalList(missingPeople)}`);
  }
  if (placeMissing) {
    parts.push(missingPeople.length > 0 ? `at ${placeMissing}` : `Captured at ${placeMissing}`);
  }

  if (parts.length > 0) {
    const clause = `${parts.join(' ')}.`;
    out = out ? `${out.replace(/[.!?]+$/, '')}. ${clause}` : clause;
  }

  return out;
}

async function generateCaptionForMedia(media, modelKey = null) {
  const ctx = buildMediaCaptionContext(media, modelKey);
  const { spec, processor, model } = await ensureModelLoaded(ctx.spec.key);
  const { rawImage, isMultiFrameVideo } = await prepareInputImage(media, spec);

  if (spec.family === 'florence2') {
    const task = '<MORE_DETAILED_CAPTION>';
    const prompts = processor.construct_prompts(task);
    const inputs = await processor(rawImage, prompts);
    const generatedIds = await model.generate({
      ...inputs,
      max_new_tokens: 80,
      do_sample: false,
      repetition_penalty: 1.15,
    });
    const rawText = processor.batch_decode(generatedIds, { skip_special_tokens: false })[0] || '';
    const parsed = processor.post_process_generation(rawText, task, rawImage.size);
    const base = cleanGeneratedCaption(parsed?.[task] || rawText);
    const fallback = media.media_type === 'video' ? 'Recorded video clip.' : 'Captured photograph.';
    const finalCaption = enrichCaptionWithContext(base || fallback, ctx);

    return {
      caption: finalCaption,
      contextHash: ctx.contextHash,
      modelId: spec.modelId,
    };
  }

  // FastVLM concise visual inference with deterministic metadata weaving
  const userContent =
    media.media_type === 'video'
      ? isMultiFrameVideo
        ? '<image>Describe the scene and action in this video concisely in one or two accurate sentences.'
        : '<image>Describe this video frame concisely in one or two accurate sentences.'
      : '<image>Describe this photo concisely in one or two accurate sentences.';

  const prompt = processor.apply_chat_template([{ role: 'user', content: userContent }], {
    add_generation_prompt: true,
  });
  const inputs = await processor(rawImage, prompt, {
    add_special_tokens: false,
  });

  const outputs = await model.generate({
    ...inputs,
    max_new_tokens: 80,
    do_sample: false,
    repetition_penalty: 1.15,
  });

  const decoded = processor.batch_decode(
    outputs.slice(null, [inputs.input_ids.dims.at(-1), null]),
    { skip_special_tokens: true }
  );

  const cleaned = cleanGeneratedCaption(decoded?.[0] || '');
  const fallback = media.media_type === 'video' ? 'Recorded video clip.' : 'Captured photograph.';
  const caption = enrichCaptionWithContext(cleaned || fallback, ctx);

  return {
    caption,
    contextHash: ctx.contextHash,
    modelId: spec.modelId,
  };
}

module.exports = {
  CAPTION_CACHE_DIR,
  MODEL_SPECS,
  getConfiguredSpec,
  buildMediaCaptionContext,
  generateCaptionForMedia,
  ensureModelLoaded,
  ensureModelDownloaded,
  disposeModel,
};
