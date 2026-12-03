/**
 * Dedicated Atomic JSON Store for AI-Predicted Locations
 *
 * Stored in .gallery_cache/predicted_locations.json (never mixed into SQLite verified GPS columns)
 * Keys are stringified mediaId -> { lat, lng, placeName, confidence, method, status, updatedAt }
 * status: "suggested" | "edited" | "removed"
 */
const fs = require('fs');
const path = require('path');
const config = require('../config');

const CACHE_DIR = path.join(config.ROOT_DIR, '.gallery_cache');
const STORE_PATH = path.join(CACHE_DIR, 'predicted_locations.json');

let cachedMtimeMs = -1;
let cachedData = { version: 1, updatedAt: null, items: {} };

function readFreshFromDisk() {
  try {
    const stat = fs.statSync(STORE_PATH);
    if (stat.mtimeMs !== cachedMtimeMs) {
      const raw = fs.readFileSync(STORE_PATH, 'utf8');
      const parsed = JSON.parse(raw);
      cachedData = {
        version: 1,
        updatedAt: parsed?.updatedAt || null,
        items: parsed?.items && typeof parsed.items === 'object' ? parsed.items : {},
      };
      cachedMtimeMs = stat.mtimeMs;
    }
  } catch (err) {
    if (err.code === 'ENOENT') {
      cachedData = { version: 1, updatedAt: null, items: {} };
      cachedMtimeMs = -1;
    } else {
      console.warn(`⚠ Failed reading ${STORE_PATH}: ${err.message}`);
    }
  }
  return cachedData;
}

function writeAtomic(data) {
  fs.mkdirSync(CACHE_DIR, { recursive: true });
  const payload = {
    version: 1,
    updatedAt: new Date().toISOString(),
    items: data.items || {},
  };
  const tmpPath = `${STORE_PATH}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 7)}.tmp`;
  try {
    fs.writeFileSync(tmpPath, JSON.stringify(payload, null, 2));
    fs.renameSync(tmpPath, STORE_PATH);
    try {
      cachedMtimeMs = fs.statSync(STORE_PATH).mtimeMs;
    } catch (_) {
      cachedMtimeMs = Date.now();
    }
    cachedData = payload;
  } catch (err) {
    try { fs.unlinkSync(tmpPath); } catch (_) {}
    throw err;
  }
}

function getAllPredictedRaw() {
  return readFreshFromDisk().items;
}

function getPredicted(mediaId) {
  const entry = readFreshFromDisk().items[String(mediaId)];
  if (!entry || entry.status === 'removed') return null;
  if (!Number.isFinite(entry.lat) || !Number.isFinite(entry.lng)) return null;
  return { mediaId: Number(mediaId), ...entry };
}

function getPredictedIncludingRemoved(mediaId) {
  return readFreshFromDisk().items[String(mediaId)] || null;
}

function getActivePredictedMap() {
  const items = readFreshFromDisk().items;
  const map = new Map();
  for (const [key, entry] of Object.entries(items)) {
    if (!entry || entry.status === 'removed') continue;
    if (!Number.isFinite(entry.lat) || !Number.isFinite(entry.lng)) continue;
    const id = parseInt(key, 10);
    if (Number.isInteger(id) && id > 0) {
      map.set(id, entry);
    }
  }
  return map;
}

function getPredictedStats() {
  const items = readFreshFromDisk().items;
  let suggested = 0;
  let edited = 0;
  let removed = 0;
  for (const entry of Object.values(items)) {
    if (!entry) continue;
    if (entry.status === 'edited') edited++;
    else if (entry.status === 'removed') removed++;
    else if (entry.status === 'suggested') suggested++;
  }
  return { totalEntries: Object.keys(items).length, active: suggested + edited, suggested, edited, removed };
}

function findMediaIdsMatchingPlace(query) {
  const clean = String(query || '').trim().toLowerCase();
  if (!clean) return [];
  const tokens = clean.split(/\s+/).filter(Boolean);
  const matchedIds = [];
  for (const [id, entry] of getActivePredictedMap().entries()) {
    const place = (entry.placeName || '').toLowerCase();
    if (!place) continue;
    if (tokens.every(t => place.includes(t))) {
      matchedIds.push(id);
      if (matchedIds.length >= 500) break;
    }
  }
  return matchedIds;
}

/**
 * Batch-save AI suggestions. Respects user choices:
 * never overwrites existing "edited" or "removed" entries.
 */
function saveSuggestedBatch(entries) {
  if (!Array.isArray(entries) || entries.length === 0) return 0;
  cachedMtimeMs = -1; // force reload before merge write
  const data = readFreshFromDisk();
  const nextItems = { ...data.items };
  const now = new Date().toISOString();
  let written = 0;

  for (const item of entries) {
    const key = String(item.mediaId);
    const existing = nextItems[key];
    if (existing && (existing.status === 'edited' || existing.status === 'removed')) {
      continue;
    }
    if (!Number.isFinite(item.lat) || !Number.isFinite(item.lng)) continue;

    nextItems[key] = {
      lat: Number(item.lat.toFixed(6)),
      lng: Number(item.lng.toFixed(6)),
      placeName: item.placeName || null,
      confidence: Math.round(Math.max(0, Math.min(1, item.confidence || 0.5)) * 100) / 100,
      method: item.method || 'temporal',
      status: 'suggested',
      updatedAt: now,
    };
    written++;
  }

  if (written > 0) {
    writeAtomic({ version: 1, items: nextItems });
  }
  return written;
}

function setUserPredictedLocation(mediaId, { lat, lng, placeName = null }) {
  const parsedLat = Number(lat);
  const parsedLng = Number(lng);
  if (!Number.isFinite(parsedLat) || !Number.isFinite(parsedLng) || Math.abs(parsedLat) > 90 || Math.abs(parsedLng) > 180) {
    throw new Error('Valid latitude (-90..90) and longitude (-180..180) required');
  }

  cachedMtimeMs = -1;
  const data = readFreshFromDisk();
  const key = String(mediaId);
  const cleanPlace = typeof placeName === 'string' && placeName.trim() ? placeName.trim() : null;
  const existing = data.items[key];

  const entry = {
    lat: Number(parsedLat.toFixed(6)),
    lng: Number(parsedLng.toFixed(6)),
    placeName: cleanPlace ?? existing?.placeName ?? null,
    confidence: 1.0,
    method: 'user_edited',
    status: 'edited',
    updatedAt: new Date().toISOString(),
  };

  writeAtomic({
    version: 1,
    items: { ...data.items, [key]: entry },
  });
  return { mediaId: Number(mediaId), ...entry };
}

function removePredictedLocation(mediaId) {
  cachedMtimeMs = -1;
  const data = readFreshFromDisk();
  const key = String(mediaId);
  const existing = data.items[key] || {};
  const entry = {
    lat: existing.lat ?? null,
    lng: existing.lng ?? null,
    placeName: existing.placeName ?? null,
    confidence: 0,
    method: existing.method || 'removed',
    status: 'removed',
    updatedAt: new Date().toISOString(),
  };

  writeAtomic({
    version: 1,
    items: { ...data.items, [key]: entry },
  });
  return { mediaId: Number(mediaId), ...entry };
}

/**
 * Restore or clear a prediction entry (useful for undo or cleanup)
 */
function deletePredictedEntryRaw(mediaId) {
  cachedMtimeMs = -1;
  const data = readFreshFromDisk();
  const key = String(mediaId);
  if (!(key in data.items)) return false;
  const next = { ...data.items };
  delete next[key];
  writeAtomic({ version: 1, items: next });
  return true;
}

function deletePredictedEntriesRaw(mediaIds) {
  if (!Array.isArray(mediaIds) || mediaIds.length === 0) return 0;
  cachedMtimeMs = -1;
  const data = readFreshFromDisk();
  const next = { ...data.items };
  let removed = 0;
  for (const id of mediaIds) {
    const key = String(id);
    if (key in next) {
      delete next[key];
      removed++;
    }
  }
  if (removed > 0) writeAtomic({ version: 1, items: next });
  return removed;
}

module.exports = {
  STORE_PATH,
  getAllPredictedRaw,
  getPredicted,
  getPredictedIncludingRemoved,
  getActivePredictedMap,
  getPredictedStats,
  findMediaIdsMatchingPlace,
  saveSuggestedBatch,
  setUserPredictedLocation,
  removePredictedLocation,
  deletePredictedEntryRaw,
  deletePredictedEntriesRaw,
};
