const express = require('express');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');
const mime = require('mime-types');
const sharp = require('sharp');
const config = require('../config');
const db = require('../db');
const { getThumbnail, getPreview, getFullImage, getFaceCrop, getLiveVideoPreview, THUMB_DIR, PREVIEW_DIR, FULL_DIR, FACE_DIR } = require('../thumbnailer');
const { scanMedia } = require('../scanner');
const aiIndexer = require('../ai/indexer');
const { invalidateCache } = require('../ai/clustering');
const predictedStore = require('../services/predicted-locations');
const { getAlbumRecommendations } = require('../services/album-recommender');
const fileOps = require('../services/file-ops');
const vault = require('../services/vault');
const { handleUploadRequest } = require('../services/upload-handler');

const router = express.Router();

let exiftoolAvailable = false;
execFile('exiftool', ['-ver'], { timeout: 2500 }, (err) => {
  exiftoolAvailable = !err;
});

function assertMediaAccess(req, res, item) {
  if (!item) {
    res.status(404).json({ error: 'Not found' });
    return false;
  }
  if (item.is_hidden && !vault.isVaultUnlocked(req)) {
    res.status(403).json({ error: 'Hidden media requires vault unlock' });
    return false;
  }
  return true;
}

let scanInProgress = false;
let cacheSizeCache = null;
let cacheSizeCacheAt = 0;

function dirSizeBytes(dirPath) {
  let total = 0;
  try {
    for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
      const p = path.join(dirPath, entry.name);
      if (entry.isFile()) {
        try { total += fs.statSync(p).size; } catch (_) {}
      }
    }
  } catch (_) {}
  return total;
}

function getCacheSizesSnapshot() {
  const now = Date.now();
  if (cacheSizeCache && now - cacheSizeCacheAt < 20000) return cacheSizeCache;
  const thumbsBytes = dirSizeBytes(THUMB_DIR);
  const previewsBytes = dirSizeBytes(PREVIEW_DIR);
  const facesBytes = dirSizeBytes(FACE_DIR);
  const fullBytes = dirSizeBytes(FULL_DIR);
  let dbBytes = 0;
  try {
    const dbDir = path.join(config.ROOT_DIR, '.gallery_cache');
    for (const f of ['gallery.db', 'gallery.db-wal', 'gallery.db-shm', 'predicted_locations.json']) {
      const p = path.join(dbDir, f);
      if (fs.existsSync(p)) dbBytes += fs.statSync(p).size;
    }
  } catch (_) {}
  const totalCacheBytes = thumbsBytes + previewsBytes + facesBytes + fullBytes + dbBytes;
  cacheSizeCache = {
    thumbsBytes,
    previewsBytes,
    facesBytes,
    fullBytes,
    dbBytes,
    totalCacheBytes,
    thumbsHuman: formatBytes(thumbsBytes),
    previewsHuman: formatBytes(previewsBytes),
    facesHuman: formatBytes(facesBytes),
    fullHuman: formatBytes(fullBytes),
    dbHuman: formatBytes(dbBytes),
    totalCacheHuman: formatBytes(totalCacheBytes),
  };
  cacheSizeCacheAt = now;
  return cacheSizeCache;
}

// ════════════════════════════════════════
// CONFIG & STATS
// ════════════════════════════════════════

/**
 * GET /api/config
 * Public client configuration (optional Google Maps JS API key & caption model)
 */
router.get('/config', (req, res) => {
  res.json({
    googleMapsApiKey: config.GOOGLE_MAPS_API_KEY,
    captionModel: config.CAPTION_MODEL,
    exiftoolAvailable,
    hasHiddenPin: vault.hasPin(),
    appSettings: db.getPublicAppSettings(),
  });
});

router.get('/pwa-icon/:size', async (req, res) => {
  try {
    const rawSize = parseInt(req.params.size, 10);
    const size = rawSize === 512 ? 512 : 192;
    const outPath = path.join(config.ROOT_DIR, '.gallery_cache', `pwa-icon-${size}.png`);
    if (!fs.existsSync(outPath)) {
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 128 128">
        <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#7c6cff"/><stop offset="100%" stop-color="#a78bfa"/></linearGradient></defs>
        <rect width="128" height="128" rx="28" fill="#0b0e14"/>
        <rect x="14" y="14" width="100" height="100" rx="22" fill="url(#g)" fill-opacity="0.18" stroke="url(#g)" stroke-width="5"/>
        <circle cx="46" cy="46" r="9" fill="#a78bfa"/>
        <path d="M24 94 L56 62 L76 82 L90 68 L104 94 Z" fill="url(#g)"/>
      </svg>`;
      await sharp(Buffer.from(svg)).png().toFile(outPath);
    }
    res.set('Cache-Control', 'public, max-age=604800');
    res.type('image/png');
    res.sendFile(outPath);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.put('/settings/server', (req, res) => {
  try {
    const allowed = new Set([
      'trash_retention_days',
      'trash_auto_purge',
      'duplicate_sensitivity',
      'clutter_default_mode',
      'clutter_base_folder',
      'clutter_hide_from_main',
      'hidden_auto_lock_minutes',
    ]);
    const body = req.body || {};
    for (const [k, v] of Object.entries(body)) {
      if (!allowed.has(k)) continue;
      if (k === 'trash_retention_days') {
        const n = parseInt(v, 10);
        if (Number.isFinite(n)) db.setAppSetting(k, String(Math.max(1, Math.min(365, n))));
      } else if (k === 'clutter_base_folder') {
        const { rel } = fileOps.sanitizeSubfolderRelative(v, '_Organized');
        db.setAppSetting(k, rel);
      } else if (k === 'duplicate_sensitivity') {
        const val = ['strict', 'balanced', 'loose'].includes(String(v)) ? String(v) : 'balanced';
        const prev = db.getAppSetting(k, 'balanced');
        db.setAppSetting(k, val);
        if (prev !== val) db.clearPendingSimilarDuplicateGroups();
      } else {
        db.setAppSetting(k, String(v));
      }
    }
    res.json({ appSettings: db.getPublicAppSettings() });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

/**
 * GET /api/stats
 * Gallery statistics + background AI & hygiene status
 */
router.get('/stats', (req, res) => {
  try {
    const stats = db.getStats();
    const aiStatus = aiIndexer.getStatus();
    const predStats = predictedStore.getPredictedStats();
    const trashStats = db.getTrashStats();
    const dupStats = db.getDuplicateStats();
    const clutterStats = db.getClutterStats();

    res.json({
      total: stats.total || 0,
      photos: stats.photos || 0,
      videos: stats.videos || 0,
      totalSize: stats.total_size || 0,
      totalSizeHuman: formatBytes(stats.total_size || 0),
      scanInProgress,
      peopleCount: db.getPeopleCount(),
      locationCount: db.getLocationCount(),
      predictedLocationCount: predStats.active,
      favoritesCount: db.getFavoritesCount(),
      albumsCount: db.getAlbumsCount(),
      captionedCount: db.getCaptionedCount(),
      trashCount: trashStats.count || 0,
      trashBytes: trashStats.total_bytes || 0,
      trashSizeHuman: formatBytes(trashStats.total_bytes || 0),
      duplicateGroupsCount: dupStats.totalGroups || 0,
      duplicateReclaimableBytes: dupStats.reclaimableBytes || 0,
      duplicateReclaimableHuman: formatBytes(dupStats.reclaimableBytes || 0),
      clutterPendingCount: clutterStats.total || 0,
      hiddenCount: vault.isVaultUnlocked(req) ? db.getHiddenCount() : null,
      aiProgress: aiStatus.progress,
      aiRunning: aiStatus.running,
      aiScanned: aiStatus.scanned,
      aiTotalPhotos: aiStatus.totalPhotos,
      aiFacesFound: aiStatus.facesFound,
      workers: aiStatus.workers,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * GET /api/stats/detailed
 * Rich analytics + 5-daemon status + storage hygiene dashboard for Stats view
 */
router.get('/stats/detailed', (req, res) => {
  try {
    const stats = db.getStats();
    const total = stats.total || 0;
    const photos = stats.photos || 0;
    const videos = stats.videos || 0;

    const cacheSizes = getCacheSizesSnapshot();
    const extRows = db.getFileExtensionsSample();
    const extMap = new Map();
    for (const r of extRows) {
      const ext = (path.extname(r.file_name || '').slice(1) || 'OTHER').toUpperCase();
      let bucket = extMap.get(ext);
      if (!bucket) {
        bucket = { ext, count: 0, bytes: 0, type: r.media_type };
        extMap.set(ext, bucket);
      }
      bucket.count++;
      bucket.bytes += r.file_size || 0;
    }
    const formatBreakdown = [...extMap.values()]
      .sort((a, b) => b.count - a.count)
      .slice(0, 10)
      .map(b => ({ ...b, sizeHuman: formatBytes(b.bytes) }));

    const byYear = db.getMediaCountsByYear();
    const recentMonths = db.getMediaCountsByMonthRecent().reverse();

    const verifiedGeoCount = db.db
      .prepare(`SELECT COUNT(*) as c FROM media WHERE latitude IS NOT NULL AND longitude IS NOT NULL AND deleted_at IS NULL AND COALESCE(is_hidden, 0) = 0 AND COALESCE(is_live_companion, 0) = 0`)
      .get().c;
    const predStats = predictedStore.getPredictedStats();
    const activePredMap = predictedStore.getActivePredictedMap();
    let predictedOnlyCount = 0;
    let predictedSuggestedOnly = 0;
    let predictedEditedOnly = 0;
    if (activePredMap.size > 0) {
      const verifiedIdSet = new Set(
        db.db
          .prepare(`SELECT id FROM media WHERE latitude IS NOT NULL AND longitude IS NOT NULL AND deleted_at IS NULL AND COALESCE(is_hidden, 0) = 0 AND COALESCE(is_live_companion, 0) = 0`)
          .all()
          .map(r => r.id)
      );
      for (const [id, entry] of activePredMap.entries()) {
        if (verifiedIdSet.has(id)) continue;
        predictedOnlyCount++;
        if (entry.status === 'edited') predictedEditedOnly++;
        else predictedSuggestedOnly++;
      }
    }
    const unlocatedCount = Math.max(0, total - verifiedGeoCount - predictedOnlyCount);

    const allPeople = db.getAllPeople();
    const totalClusters = allPeople.length;
    const namedCount = db.getNamedPeopleCount();
    const categorizedCount = allPeople.filter(p => p.category && p.category.trim()).length;
    const peopleCategories = db.getPeopleCategoryBreakdown();
    const topPeople = allPeople.slice(0, 8).map(p => ({
      id: p.id,
      name: p.name || `Person ${p.id}`,
      relation: p.relation || null,
      category: p.category || null,
      photoCount: p.photo_count || p.face_count,
      avatarUrl: p.representative_face_id ? `/api/face-crop/${p.representative_face_id}` : null,
    }));

    const totalCaptioned = db.getCaptionedCount();
    const userEdited = db.getUserCaptionedCount();
    const aiStatus = aiIndexer.getStatus();
    const recs = getAlbumRecommendations({ limit: 14 });
    const trashStats = db.getTrashStats();
    const dupStats = db.getDuplicateStats();
    const clutterStats = db.getClutterStats();

    res.json({
      overview: {
        total,
        photos,
        videos,
        totalSize: stats.total_size || 0,
        totalSizeHuman: formatBytes(stats.total_size || 0),
        favoritesCount: db.getFavoritesCount(),
        albumsCount: db.getAlbumsCount(),
        scanInProgress,
        cacheSizes,
        formatBreakdown,
      },
      hygiene: {
        trashCount: trashStats.count || 0,
        trashBytes: trashStats.total_bytes || 0,
        trashSizeHuman: formatBytes(trashStats.total_bytes || 0),
        retentionDays: fileOps.getTrashRetentionDays(),
        duplicateGroupsCount: dupStats.totalGroups || 0,
        duplicateExactCount: dupStats.exactCount || 0,
        duplicateSimilarCount: dupStats.similarCount || 0,
        duplicateReclaimableBytes: dupStats.reclaimableBytes || 0,
        duplicateReclaimableHuman: formatBytes(dupStats.reclaimableBytes || 0),
        clutterPendingCount: clutterStats.total || 0,
        clutterByCategory: clutterStats,
      },
      activity: {
        byYear,
        last12Months: recentMonths.slice(-12),
      },
      locations: {
        verifiedCount: verifiedGeoCount,
        predictedCount: predictedOnlyCount,
        predictedSuggestedCount: predictedSuggestedOnly,
        predictedEditedCount: predictedEditedOnly,
        predictedRemovedCount: predStats.removed,
        unlocatedCount,
        distinctPlacesCount: db.getLocationCount(),
      },
      people: {
        totalClusters,
        namedCount,
        unnamedCount: Math.max(0, totalClusters - namedCount),
        categorizedCount,
        categories: peopleCategories,
        topPeople,
      },
      captionsAndAlbums: {
        totalCaptioned,
        userEdited,
        aiCaptioned: Math.max(0, totalCaptioned - userEdited),
        activeModel: aiStatus.workers?.caption?.activeModel || config.CAPTION_MODEL,
        savedAlbums: db.getAlbumsCount(),
        suggestedAlbumsCount: recs.length,
      },
      daemons: aiStatus.workers,
      legacyAi: {
        running: aiStatus.running,
        scanned: aiStatus.scanned,
        totalPhotos: aiStatus.totalPhotos,
        facesFound: aiStatus.facesFound,
        progress: aiStatus.progress,
      },
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ════════════════════════════════════════
// MEDIA
// ════════════════════════════════════════

/**
 * GET /api/media
 * Paginated media list with unified search & filters
 */
router.get('/media', (req, res) => {
  try {
    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const limit = Math.min(200, Math.max(1, parseInt(req.query.limit, 10) || 60));
    const type = ['all', 'photo', 'video'].includes(req.query.type) ? req.query.type : 'all';
    const q = typeof req.query.q === 'string' ? req.query.q : '';
    const favorite = req.query.favorite === '1' || req.query.favorite === 'true';
    const geotagged = req.query.geotagged === '1' || req.query.geotagged === 'true';
    const personId = req.query.personId ? parseInt(req.query.personId, 10) || null : null;
    const year = req.query.year || null;
    const month = req.query.month || null;
    const includeArchived = req.query.includeArchived === '1' || req.query.includeArchived === 'true';

    const predMap = predictedStore.getActivePredictedMap();
    const predictedPlaceIds = q.trim() ? predictedStore.findMediaIdsMatchingPlace(q) : null;
    const predictedGeoIds = geotagged ? [...predMap.keys()] : null;

    const { items, total } = db.queryMedia({
      page,
      limit,
      type,
      q,
      favorite,
      geotagged,
      personId,
      year,
      month,
      includeArchived,
      predictedPlaceIds,
      predictedGeoIds,
    });
    const totalPages = Math.ceil(total / limit);

    res.json({
      items: items.map(it => formatMediaItem(it, predMap)),
      page,
      limit,
      total,
      totalPages,
      hasMore: page < totalPages,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * POST /api/media/batch
 * Fetch metadata for up to 500 media IDs in one query (used by Places map drawer)
 */
router.post('/media/batch', (req, res) => {
  try {
    const ids = Array.isArray(req.body?.ids) ? req.body.ids : [];
    const items = db.getMediaByIds(ids);
    const predMap = predictedStore.getActivePredictedMap();
    res.json({ items: items.map(it => formatMediaItem(it, predMap)) });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * POST /api/media/favorites/batch
 * Set or clear favorite flag on multiple media items
 */
router.post('/media/favorites/batch', (req, res) => {
  try {
    const ids = Array.isArray(req.body?.ids) ? req.body.ids : [];
    const isFavorite = req.body?.isFavorite !== false;
    const updated = db.setMediaFavoriteBatch(ids, isFavorite);
    res.json({ updated, isFavorite });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * POST /api/media/:id/favorite
 * Toggle or set favorite flag for a single media item
 */
router.post('/media/:id/favorite', (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    const item = db.getMediaById(id);
    if (!item) return res.status(404).json({ error: 'Not found' });

    const desired = typeof req.body?.isFavorite === 'boolean' ? req.body.isFavorite : undefined;
    const isFavorite = db.setMediaFavorite(id, desired);
    res.json({ id, isFavorite });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * GET /api/media/:id
 * Single media item metadata with detected faces/people
 */
router.get('/media/:id', (req, res) => {
  try {
    const item = db.getMediaById(parseInt(req.params.id, 10));
    if (!assertMediaAccess(req, res, item)) return;

    const predMap = predictedStore.getActivePredictedMap();
    const formatted = formatMediaItem(item, predMap);
    const faces = db.getFacesWithPersonByMedia(item.id).map(f => ({
      faceId: f.id,
      personId: f.person_id,
      personName: f.person_name || (f.person_id ? `Person ${f.person_id}` : null),
      relation: f.person_relation || null,
      category: f.person_category || null,
      avatarUrl: `/api/face-crop/${f.id}`,
    }));

    res.json({ ...formatted, faces });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * PUT /api/media/:id/caption
 * Save or clear user_caption (never overwrites ai_caption)
 */
router.put('/media/:id/caption', (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    const item = db.getMediaById(id);
    if (!item) return res.status(404).json({ error: 'Not found' });

    const userCaption = req.body?.userCaption ?? null;
    const updated = db.setUserCaption(id, userCaption);
    const predMap = predictedStore.getActivePredictedMap();
    res.json({ media: formatMediaItem(updated, predMap) });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * POST /api/media/:id/caption/regenerate
 * Queue single item at high priority for AI caption regeneration
 */
router.post('/media/:id/caption/regenerate', (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    const item = db.getMediaById(id);
    if (!item) return res.status(404).json({ error: 'Not found' });

    db.markMediaCaptionPriorityRegen(id);
    try { aiIndexer.startWorker('caption'); } catch (_) {}
    res.json({ queued: true, id });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ════════════════════════════════════════
// THUMBNAILS / PREVIEWS / FULL
// ════════════════════════════════════════

/**
 * GET /api/thumb/:id
 * Thumbnail image (320px, lazy generated, viewport priority + client abort support)
 */
router.get('/thumb/:id', async (req, res) => {
  const controller = new AbortController();
  res.on('close', () => {
    if (!res.writableEnded) controller.abort();
  });

  try {
    const item = db.getMediaById(parseInt(req.params.id, 10));
    if (!assertMediaAccess(req, res, item)) return;

    const priority = req.query.p === 'high' ? 'high' : 'normal';
    const thumbPath = await getThumbnail(item, { priority, signal: controller.signal });

    if (controller.signal.aborted || res.writableEnded) return;
    if (!thumbPath) return res.status(500).json({ error: 'Thumbnail generation failed' });

    res.set('Cache-Control', item.is_hidden ? 'private, no-store' : 'public, max-age=31536000, immutable');
    res.type('image/jpeg');
    res.sendFile(thumbPath);
  } catch (err) {
    if (!controller.signal.aborted && !res.headersSent) {
      res.status(500).json({ error: err.message });
    }
  }
});

/**
 * GET /api/preview/:id
 * Medium preview (1400px, lazy generated)
 */
router.get('/preview/:id', async (req, res) => {
  try {
    const item = db.getMediaById(parseInt(req.params.id, 10));
    if (!assertMediaAccess(req, res, item)) return;

    const previewPath = await getPreview(item);
    if (!previewPath) return res.status(500).json({ error: 'Preview generation failed' });

    res.set('Cache-Control', item.is_hidden ? 'private, no-store' : 'public, max-age=31536000, immutable');
    res.type('image/jpeg');
    res.sendFile(previewPath);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * GET /api/full/:id
 * Full resolution image (HEIC converted to JPEG)
 */
router.get('/full/:id', async (req, res) => {
  try {
    const item = db.getMediaById(parseInt(req.params.id, 10));
    if (!assertMediaAccess(req, res, item)) return;
    if (item.media_type !== 'photo') return res.status(400).json({ error: 'Not a photo' });

    const fullPath = await getFullImage(item);
    if (!fullPath) return res.status(500).json({ error: 'Conversion failed' });

    res.set('Cache-Control', item.is_hidden ? 'private, no-store' : 'public, max-age=86400');
    const mimeType = mime.lookup(fullPath) || 'image/jpeg';
    res.type(mimeType);
    res.sendFile(fullPath);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * GET /api/download/:id
 * Download original media file directly
 */
router.get('/download/:id', (req, res) => {
  try {
    const item = db.getMediaById(parseInt(req.params.id, 10));
    if (!assertMediaAccess(req, res, item)) return;
    if (!fs.existsSync(item.file_path)) {
      return res.status(404).json({ error: 'Original file not found on disk' });
    }
    res.download(item.file_path, item.file_name);
  } catch (err) {
    if (!res.headersSent) res.status(500).json({ error: err.message });
  }
});

// ════════════════════════════════════════
// VIDEO STREAMING
// ════════════════════════════════════════

/**
 * GET /api/video/:id
 * Video streaming with validated range request support
 */
router.get('/video/:id', async (req, res) => {
  try {
    const item = db.getMediaById(parseInt(req.params.id, 10));
    if (!assertMediaAccess(req, res, item)) return;
    if (item.media_type !== 'video') return res.status(400).json({ error: 'Not a video' });

    const playPath = req.query.live === '1'
      ? (await getLiveVideoPreview(item)) || item.file_path
      : item.file_path;
    fileOps.streamVideoFile(
      req,
      res,
      playPath,
      item.is_hidden ? 'private, no-store' : 'public, max-age=86400'
    );
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ════════════════════════════════════════
// MEDIA SCAN
// ════════════════════════════════════════

router.post('/scan', async (req, res) => {
  if (scanInProgress) {
    return res.status(409).json({ error: 'Scan already in progress' });
  }

  scanInProgress = true;
  res.json({ message: 'Scan started' });

  try {
    await scanMedia();
  } catch (err) {
    console.error('Scan error:', err);
  } finally {
    scanInProgress = false;
  }
});

// ════════════════════════════════════════
// PEOPLE (Face Clusters)
// ════════════════════════════════════════

router.get('/people', (req, res) => {
  try {
    const people = db.getAllPeople();
    res.json(people.map(p => ({
      id: p.id,
      name: p.name,
      relation: p.relation || null,
      category: p.category || null,
      faceCount: p.photo_count || p.face_count,
      representativeFaceId: p.representative_face_id,
      repMediaId: p.rep_media_id,
      avatarUrl: p.representative_face_id ? `/api/face-crop/${p.representative_face_id}` : null,
      thumbUrl: p.rep_media_id ? `/api/thumb/${p.rep_media_id}` : null,
    })));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get('/people/:id/media', (req, res) => {
  try {
    const personId = parseInt(req.params.id, 10);
    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const limit = Math.min(200, Math.max(1, parseInt(req.query.limit, 10) || 60));

    const person = db.getPersonById(personId);
    if (!person) return res.status(404).json({ error: 'Person not found' });

    const items = db.getMediaByPerson(personId, page, limit);
    const total = db.getMediaCountByPerson(personId);
    const totalPages = Math.ceil(total / limit);
    const predMap = predictedStore.getActivePredictedMap();

    res.json({
      person: {
        id: person.id,
        name: person.name,
        relation: person.relation || null,
        category: person.category || null,
        faceCount: total,
      },
      items: items.map(it => formatMediaItem(it, predMap)),
      page,
      limit,
      total,
      totalPages,
      hasMore: page < totalPages,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.put('/people/:id', (req, res) => {
  try {
    const personId = parseInt(req.params.id, 10);
    const person = db.getPersonById(personId);
    if (!person) return res.status(404).json({ error: 'Person not found' });

    const { name, relation, category } = req.body || {};
    const updated = db.updatePersonMetadata(personId, { name, relation, category });
    res.json({
      id: updated.id,
      name: updated.name,
      relation: updated.relation || null,
      category: updated.category || null,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/people/merge', (req, res) => {
  try {
    const { sourceId, targetId } = req.body || {};
    if (!sourceId || !targetId || sourceId === targetId) {
      return res.status(400).json({ error: 'Distinct sourceId and targetId required' });
    }

    const source = db.getPersonById(sourceId);
    const target = db.getPersonById(targetId);
    if (!source || !target) return res.status(404).json({ error: 'Person not found' });

    const faces = db.getFacesByPerson(sourceId);
    for (const face of faces) {
      db.updateFacePerson(face.id, targetId);
    }

    db.updatePersonFaceCount(targetId);
    db.deletePerson(sourceId);
    db.markCaptionStaleForPerson(targetId);
    invalidateCache();

    res.json({ message: 'Merged', targetId, newFaceCount: db.getMediaCountByPerson(targetId) });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get('/face-crop/:faceId', async (req, res) => {
  try {
    const face = db.getFaceById(parseInt(req.params.faceId, 10));
    if (!face) return res.status(404).json({ error: 'Face not found' });

    const media = db.getMediaById(face.media_id);
    if (!assertMediaAccess(req, res, media)) return;

    const facePath = await getFaceCrop(face, media);
    if (!facePath) return res.status(500).json({ error: 'Face crop failed' });

    res.set('Cache-Control', media.is_hidden ? 'private, no-store' : 'public, max-age=31536000, immutable');
    res.type('image/jpeg');
    res.sendFile(facePath);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ════════════════════════════════════════
// TIMELINE
// ════════════════════════════════════════

router.get('/timeline', (req, res) => {
  try {
    const mode = ['month', 'day', 'continuous'].includes(req.query.mode) ? req.query.mode : 'month';
    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const limit = Math.min(200, Math.max(1, parseInt(req.query.limit, 10) || 60));

    if (mode === 'month') {
      const period = req.query.period;
      if (period) {
        const items = db.getMediaByMonth(period, page, limit);
        const total = db.getMediaCountByMonth(period);
        res.json({
          mode: 'month',
          period,
          items: items.map(formatMediaItem),
          total,
          hasMore: page * limit < total,
          page,
        });
      } else {
        const timeline = db.getTimelineByMonth();
        res.json({
          mode: 'month',
          periods: timeline.map(t => ({
            period: t.period,
            count: t.count,
            photos: t.photos,
            videos: t.videos,
            thumbUrl: t.first_media_id ? `/api/thumb/${t.first_media_id}` : null,
            previewIds: t.preview_ids || [],
            previewThumbs: (t.preview_ids || []).map(id => `/api/thumb/${id}`),
          })),
        });
      }
    } else if (mode === 'day') {
      const period = req.query.period;
      if (period) {
        const items = db.getMediaByDay(period, page, limit);
        const total = db.getMediaCountByDay(period);
        res.json({
          mode: 'day',
          period,
          items: items.map(formatMediaItem),
          total,
          hasMore: page * limit < total,
          page,
        });
      } else {
        const timeline = db.getTimelineByDay();
        res.json({
          mode: 'day',
          periods: timeline.map(t => ({
            period: t.period,
            count: t.count,
            photos: t.photos,
            videos: t.videos,
            thumbUrl: t.first_media_id ? `/api/thumb/${t.first_media_id}` : null,
            previewIds: t.preview_ids || [],
            previewThumbs: (t.preview_ids || []).map(id => `/api/thumb/${id}`),
          })),
        });
      }
    } else {
      const items = db.getTimelineContinuous(page, limit);
      const total = db.getTimelineContinuousCount();
      res.json({
        mode: 'continuous',
        items: items.map(formatMediaItem),
        total,
        page,
        hasMore: page * limit < total,
      });
    }
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ════════════════════════════════════════
// LOCATIONS
// ════════════════════════════════════════

/**
 * GET /api/locations
 * Returns verified GPS points + AI-predicted points from .gallery_cache/predicted_locations.json
 */
router.get('/locations', (req, res) => {
  try {
    const verifiedMedia = db.getMediaWithLocation();
    const verifiedIds = new Set();
    const points = verifiedMedia.map(m => {
      verifiedIds.add(m.id);
      return {
        id: m.id,
        lat: m.latitude,
        lng: m.longitude,
        type: m.media_type,
        date: m.date_taken || m.date_modified,
        isPredicted: false,
        status: 'verified',
        confidence: 1,
        method: 'exif',
        placeName: null,
      };
    });

    const predMap = predictedStore.getActivePredictedMap();
    let predictedCount = 0;
    if (predMap.size > 0) {
      const predIds = [...predMap.keys()].filter(id => !verifiedIds.has(id));
      const metaRows = predIds.length > 0 ? db.getMediaByIds(predIds) : [];
      const metaMap = new Map(metaRows.map(m => [m.id, m]));
      for (const id of predIds) {
        const entry = predMap.get(id);
        const m = metaMap.get(id);
        if (!entry || !m) continue;
        predictedCount++;
        points.push({
          id,
          lat: entry.lat,
          lng: entry.lng,
          type: m.media_type,
          date: m.date_taken || m.date_modified,
          isPredicted: true,
          status: entry.status || 'suggested',
          confidence: entry.confidence ?? 0.6,
          method: entry.method || 'temporal',
          placeName: entry.placeName || null,
        });
      }
    }

    res.json({
      totalWithLocation: points.length,
      verifiedCount: verifiedMedia.length,
      predictedCount,
      points,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * PUT /api/locations/predicted/:id
 * Save or update user-edited location coordinates/label in predicted_locations.json
 */
router.put('/locations/predicted/:id', (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    const media = db.getMediaById(id);
    if (!media) return res.status(404).json({ error: 'Media not found' });

    const { lat, lng, placeName } = req.body || {};
    const saved = predictedStore.setUserPredictedLocation(id, { lat, lng, placeName });
    db.markMediaCaptionStale(id);
    res.json({ predictedLocation: saved });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

/**
 * DELETE /api/locations/predicted/:id
 * Mark AI-suggested location as removed so daemon never overwrites it
 */
router.delete('/locations/predicted/:id', (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    const media = db.getMediaById(id);
    if (!media) return res.status(404).json({ error: 'Media not found' });

    const removed = predictedStore.removePredictedLocation(id);
    db.markMediaCaptionStale(id);
    res.json({ removed });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ════════════════════════════════════════
// ALBUMS, RECOMMENDATIONS & MEMORIES
// ════════════════════════════════════════

function formatAlbum(a) {
  const previewIds = Array.isArray(a.preview_ids) ? a.preview_ids : [];
  return {
    id: a.id,
    name: a.name,
    description: a.description || null,
    coverMediaId: a.effective_cover_id || null,
    coverUrl: a.effective_cover_id ? `/api/thumb/${a.effective_cover_id}` : null,
    previewThumbs: previewIds.map(id => `/api/thumb/${id}`),
    count: a.media_count || 0,
    createdAt: a.created_at,
    updatedAt: a.updated_at,
  };
}

router.get('/albums/recommendations', (req, res) => {
  try {
    const limit = Math.min(24, Math.max(1, parseInt(req.query.limit, 10) || 14));
    const recommendations = getAlbumRecommendations({ limit });
    res.json({ recommendations });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/albums/recommendations/dismiss', (req, res) => {
  try {
    const key = typeof req.body?.key === 'string' ? req.body.key.trim() : '';
    if (!key) return res.status(400).json({ error: 'Recommendation key required' });
    db.dismissRecommendation(key);
    res.json({ dismissed: true, key });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get('/albums', (req, res) => {
  try {
    const albums = db.getAllAlbums().map(formatAlbum);
    res.json({ albums });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/albums', (req, res) => {
  try {
    const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
    if (!name) return res.status(400).json({ error: 'Album name is required' });

    const description = typeof req.body?.description === 'string' ? req.body.description.trim() : null;
    const coverMediaId = req.body?.coverMediaId ? parseInt(req.body.coverMediaId, 10) : null;
    const mediaIds = Array.isArray(req.body?.mediaIds) ? req.body.mediaIds : [];

    let album = db.createAlbum({ name, description, coverMediaId });
    if (mediaIds.length > 0) {
      db.addMediaToAlbum(album.id, mediaIds);
      album = db.getAlbumById(album.id);
    }

    res.status(201).json({ album: formatAlbum(album) });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get('/albums/:id', (req, res) => {
  try {
    const albumId = parseInt(req.params.id, 10);
    const album = db.getAlbumById(albumId);
    if (!album) return res.status(404).json({ error: 'Album not found' });

    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const limit = Math.min(200, Math.max(1, parseInt(req.query.limit, 10) || 60));
    const items = db.getAlbumMedia(albumId, page, limit);
    const total = db.getAlbumMediaCount(albumId);
    const totalPages = Math.ceil(total / limit);

    res.json({
      album: formatAlbum(album),
      items: items.map(formatMediaItem),
      page,
      limit,
      total,
      totalPages,
      hasMore: page < totalPages,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.put('/albums/:id', (req, res) => {
  try {
    const albumId = parseInt(req.params.id, 10);
    const { name, description, coverMediaId } = req.body || {};
    const updated = db.updateAlbum(albumId, { name, description, coverMediaId });
    if (!updated) return res.status(404).json({ error: 'Album not found' });
    res.json({ album: formatAlbum(updated) });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.delete('/albums/:id', (req, res) => {
  try {
    const albumId = parseInt(req.params.id, 10);
    const album = db.getAlbumById(albumId);
    if (!album) return res.status(404).json({ error: 'Album not found' });
    db.deleteAlbum(albumId);
    res.json({ message: 'Album deleted', id: albumId });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/albums/:id/media', (req, res) => {
  try {
    const albumId = parseInt(req.params.id, 10);
    const album = db.getAlbumById(albumId);
    if (!album) return res.status(404).json({ error: 'Album not found' });

    const mediaIds = Array.isArray(req.body?.mediaIds) ? req.body.mediaIds : [];
    const added = db.addMediaToAlbum(albumId, mediaIds);
    const updated = db.getAlbumById(albumId);
    res.json({ added, album: formatAlbum(updated) });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.delete('/albums/:id/media', (req, res) => {
  try {
    const albumId = parseInt(req.params.id, 10);
    const album = db.getAlbumById(albumId);
    if (!album) return res.status(404).json({ error: 'Album not found' });

    const mediaIds = Array.isArray(req.body?.mediaIds) ? req.body.mediaIds : [];
    const removed = db.removeMediaFromAlbum(albumId, mediaIds);
    const updated = db.getAlbumById(albumId);
    res.json({ removed, album: formatAlbum(updated) });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get('/memories/on-this-day', (req, res) => {
  try {
    const now = new Date();
    const currentYear = now.getFullYear();
    const defaultMd = `${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    const monthDay =
      typeof req.query.monthDay === 'string' && /^\d{2}-\d{2}$/.test(req.query.monthDay)
        ? req.query.monthDay
        : defaultMd;

    const rows = db.getOnThisDayMedia(monthDay, currentYear);
    const items = rows.map(formatMediaItem);
    const byYear = new Map();
    for (const item of items) {
      const yr = parseInt(String(item.date || '').slice(0, 4), 10);
      if (!yr || yr >= currentYear) continue;
      if (!byYear.has(yr)) byYear.set(yr, []);
      byYear.get(yr).push(item);
    }

    const groups = [...byYear.entries()]
      .sort((a, b) => b[0] - a[0])
      .map(([year, list]) => ({
        year,
        yearsAgo: currentYear - year,
        count: list.length,
        coverThumbUrl: list[0]?.thumbUrl || null,
        items: list,
      }));

    res.json({ monthDay, total: items.length, groups, items });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ════════════════════════════════════════
// AI STATUS & 3-DAEMON CONTROLS
// ════════════════════════════════════════

router.get('/ai/status', (req, res) => {
  try {
    res.json(aiIndexer.getStatus());
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/ai/start', (req, res) => {
  try {
    const result = aiIndexer.start();
    res.json({ message: 'AI face indexing started', ...result });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/ai/stop', (req, res) => {
  try {
    const result = aiIndexer.stop();
    res.json({ message: 'AI face indexing stopping', ...result });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/ai/caption/regenerate-all', (req, res) => {
  try {
    const info = db.markAllCaptionsStale();
    try { aiIndexer.startWorker('caption'); } catch (_) {}
    res.json({ message: 'Queued all media for caption refresh', affected: info.changes });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/ai/:worker/start', (req, res) => {
  try {
    const worker = req.params.worker;
    if (!aiIndexer.isValidWorker(worker)) {
      return res.status(404).json({ error: `Unknown AI worker: ${worker}` });
    }
    const result = aiIndexer.startWorker(worker);
    res.json({ message: `AI ${worker} daemon started`, ...result });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/ai/:worker/stop', (req, res) => {
  try {
    const worker = req.params.worker;
    if (!aiIndexer.isValidWorker(worker)) {
      return res.status(404).json({ error: `Unknown AI worker: ${worker}` });
    }
    const result = aiIndexer.stopWorker(worker);
    res.json({ message: `AI ${worker} daemon stopping`, ...result });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ════════════════════════════════════════
// 30-DAY RECYCLE BIN (TRASH)
// ════════════════════════════════════════

router.post('/media/trash', (req, res) => {
  try {
    const ids = Array.isArray(req.body?.ids) ? req.body.ids : [];
    const result = fileOps.trashMediaIds(ids);
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get('/trash', (req, res) => {
  try {
    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const limit = Math.min(200, Math.max(1, parseInt(req.query.limit, 10) || 60));
    const retentionDays = fileOps.getTrashRetentionDays();
    const items = db.getTrashedMedia(page, limit);
    const stats = db.getTrashStats();
    const total = stats.count || 0;
    const totalPages = Math.ceil(total / limit);

    res.json({
      items: items.map(it => {
        const delTs = Date.parse(it.deleted_at || '') || Date.now();
        const ageDays = (Date.now() - delTs) / (86400 * 1000);
        const daysRemaining = Math.max(0, Math.ceil(retentionDays - ageDays));
        return {
          ...formatMediaItem(it),
          deletedAt: it.deleted_at,
          originalPath: it.original_path,
          daysRemaining,
        };
      }),
      page,
      limit,
      total,
      totalPages,
      hasMore: page < totalPages,
      totalBytes: stats.total_bytes || 0,
      totalSizeHuman: formatBytes(stats.total_bytes || 0),
      retentionDays,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/trash/restore', (req, res) => {
  try {
    const ids = Array.isArray(req.body?.ids) ? req.body.ids : [];
    const result = fileOps.restoreMediaIds(ids);
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.delete('/trash', (req, res) => {
  try {
    const { ids, emptyAll, confirm } = req.body || {};
    if (confirm !== true) {
      return res.status(400).json({ error: 'Explicit confirmation flag required' });
    }
    let targetIds = Array.isArray(ids) ? ids : [];
    if (emptyAll) {
      targetIds = db.db.prepare(`SELECT id FROM media WHERE deleted_at IS NOT NULL`).all().map(r => r.id);
    }
    const result = fileOps.purgeMediaIdsPermanently(targetIds);
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ════════════════════════════════════════
// DUPLICATE DETECTION REVIEW
// ════════════════════════════════════════

router.get('/duplicates', (req, res) => {
  try {
    const type = ['all', 'exact', 'similar'].includes(req.query.type) ? req.query.type : 'all';
    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const limit = Math.min(50, Math.max(1, parseInt(req.query.limit, 10) || 20));
    const data = db.getDuplicateGroups({ type, page, limit });
    const mediaRoot = path.resolve(config.MEDIA_PATH);

    const groups = data.groups.map(grp => ({
      id: grp.id,
      matchType: grp.match_type,
      maxDistance: grp.max_distance,
      similarity: grp.similarity,
      recommendedKeepId: grp.recommended_keep_id,
      reclaimableBytes: grp.reclaimableBytes,
      reclaimableHuman: formatBytes(grp.reclaimableBytes),
      items: grp.items.map(it => {
        const rel = path.relative(mediaRoot, path.resolve(it.file_path || ''));
        return {
          ...formatMediaItem(it),
          ext: (path.extname(it.file_name || '').slice(1) || 'FILE').toUpperCase(),
          relativePath: rel && !rel.startsWith('..') ? rel : it.file_name,
          isRecommendedKeep: it.id === grp.recommended_keep_id,
        };
      }),
    }));

    const totalPages = Math.ceil(data.total / limit);
    res.json({
      groups,
      page,
      limit,
      total: data.total,
      exactCount: data.exactCount,
      similarCount: data.similarCount,
      reclaimableBytes: data.reclaimableBytes,
      reclaimableHuman: formatBytes(data.reclaimableBytes),
      totalPages,
      hasMore: page < totalPages,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/duplicates/:groupId/dismiss', (req, res) => {
  try {
    const groupId = parseInt(req.params.groupId, 10);
    db.dismissDuplicateGroup(groupId);
    res.json({ dismissed: true, groupId });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/duplicates/:groupId/resolve', (req, res) => {
  try {
    const groupId = parseInt(req.params.groupId, 10);
    const trashIds = Array.isArray(req.body?.trashIds) ? req.body.trashIds : [];
    const trashed = trashIds.length > 0 ? fileOps.trashMediaIds(trashIds) : { trashedIds: [], count: 0 };
    db.resolveDuplicateGroup(groupId);
    res.json({ resolved: true, groupId, ...trashed });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ════════════════════════════════════════
// CLUTTER & DOCUMENT ORGANIZER
// ════════════════════════════════════════

router.get('/clutter', (req, res) => {
  try {
    const category = ['all', 'documents', 'screenshots', 'chat_saved'].includes(req.query.category)
      ? req.query.category
      : 'all';
    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const limit = Math.min(200, Math.max(1, parseInt(req.query.limit, 10) || 60));

    const data = db.getClutterSuggestions({ category, page, limit });
    const totalPages = Math.ceil(data.total / limit);
    res.json({
      items: data.items.map(it => ({
        ...formatMediaItem(it),
        clutterCategory: it.clutter_category,
        confidence: it.clutter_confidence,
        reason: it.clutter_reason,
        suggestedAlbum: it.clutter_suggested_album,
        suggestedFolder: it.clutter_suggested_folder,
      })),
      counts: data.counts,
      page,
      limit,
      total: data.total,
      totalPages,
      hasMore: page < totalPages,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/clutter/apply', (req, res) => {
  try {
    const {
      ids = [],
      mode = db.getAppSetting('clutter_default_mode', 'move_folder_album'),
      targetFolder = null,
      albumName = null,
      hideFromMain = db.getAppSetting('clutter_hide_from_main', '1') === '1',
    } = req.body || {};

    const cleanIds = db.sanitizeIdList(ids, 500);
    if (cleanIds.length === 0) return res.status(400).json({ error: 'No items selected' });

    if (mode === 'hide') {
      if (!vault.hasPin()) {
        return res.status(400).json({ error: 'Please set up a Hidden Folder PIN first' });
      }
      db.setMediaHiddenBatch(cleanIds, true);
      db.updateClutterStatusBatch(cleanIds, 'accepted');
      return res.json({ applied: cleanIds.length, mode: 'hide' });
    }

    const rows = db.getMediaByIdsRaw(cleanIds).filter(r => !r.deleted_at);
    let movedCount = 0;

    if (mode === 'move_folder_album') {
      const baseFolder = db.getAppSetting('clutter_base_folder', '_Organized') || '_Organized';
      for (const item of rows) {
        const sugRow = db.db.prepare(`SELECT suggested_folder FROM clutter_suggestions WHERE media_id = ?`).get(item.id);
        const destSub = targetFolder || sugRow?.suggested_folder || `${baseFolder}/Clutter`;
        fileOps.moveClutterMediaOnDisk(item, destSub);
        movedCount++;
      }
    }

    let createdOrUpdatedAlbum = null;
    if (albumName && String(albumName).trim()) {
      const album = db.findOrCreateAlbum(String(albumName).trim(), 'Organized clutter & documents');
      db.addMediaToAlbum(album.id, cleanIds);
      createdOrUpdatedAlbum = formatAlbum(db.getAlbumById(album.id));
    } else {
      // Group into per-item suggested albums automatically
      const byAlbum = new Map();
      for (const id of cleanIds) {
        const sug = db.db.prepare(`SELECT suggested_album FROM clutter_suggestions WHERE media_id = ?`).get(id);
        const aName = sug?.suggested_album || 'Documents & Notes';
        if (!byAlbum.has(aName)) byAlbum.set(aName, []);
        byAlbum.get(aName).push(id);
      }
      for (const [aName, aIds] of byAlbum.entries()) {
        const album = db.findOrCreateAlbum(aName, 'Organized clutter & documents');
        db.addMediaToAlbum(album.id, aIds);
        createdOrUpdatedAlbum = formatAlbum(db.getAlbumById(album.id));
      }
    }

    if (hideFromMain) {
      db.setMediaArchivedBatch(cleanIds, true);
    }
    db.updateClutterStatusBatch(cleanIds, 'accepted');

    res.json({
      applied: cleanIds.length,
      movedCount,
      mode,
      hideFromMain: Boolean(hideFromMain),
      album: createdOrUpdatedAlbum,
    });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

router.post('/clutter/dismiss', (req, res) => {
  try {
    const ids = Array.isArray(req.body?.ids) ? req.body.ids : [];
    const updated = db.updateClutterStatusBatch(ids, 'dismissed');
    res.json({ dismissed: updated });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ════════════════════════════════════════
// PIN-PROTECTED HIDDEN VAULT
// ════════════════════════════════════════

router.get('/hidden/status', (req, res) => {
  try {
    const hasPin = vault.hasPin();
    const unlocked = vault.isVaultUnlocked(req);
    res.json({
      hasPin,
      unlocked,
      hiddenCount: unlocked ? db.getHiddenCount() : null,
      autoLockMinutes: db.getAppSetting('hidden_auto_lock_minutes', '5'),
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/hidden/pin', (req, res) => {
  try {
    const { pin, currentPin } = req.body || {};
    vault.setPin(pin, currentPin);
    vault.issueVaultCookie(res);
    res.json({ ok: true, hasPin: true, unlocked: true });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

router.post('/hidden/unlock', (req, res) => {
  try {
    const { pin } = req.body || {};
    if (!vault.hasPin()) {
      return res.status(400).json({ error: 'PIN has not been set yet' });
    }
    const ok = vault.verifyPinAndUnlock(pin, res);
    if (!ok) {
      return res.status(403).json({ error: 'Incorrect PIN' });
    }
    res.json({ unlocked: true, hiddenCount: db.getHiddenCount() });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

router.post('/hidden/lock', (req, res) => {
  vault.lockVaultSession(req, res);
  res.json({ locked: true, unlocked: false });
});

router.post('/media/hide', (req, res) => {
  try {
    const ids = Array.isArray(req.body?.ids) ? req.body.ids : [];
    const hidden = req.body?.hidden !== false;

    if (!vault.hasPin()) {
      return res.status(400).json({ error: 'Configure a Hidden Folder PIN before hiding items' });
    }
    if (!hidden && !vault.isVaultUnlocked(req)) {
      return res.status(403).json({ error: 'Unlock Hidden Folder before unhiding items' });
    }
    const updated = db.setMediaHiddenBatch(ids, hidden);
    db.cleanupStaleDuplicateGroups();
    res.json({ updated, hidden });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get('/hidden/media', (req, res) => {
  try {
    if (!vault.isVaultUnlocked(req)) {
      return res.status(403).json({ error: 'Hidden Folder is locked' });
    }
    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const limit = Math.min(200, Math.max(1, parseInt(req.query.limit, 10) || 60));
    const items = db.getHiddenMedia(page, limit);
    const total = db.getHiddenCount();
    const totalPages = Math.ceil(total / limit);

    res.json({
      items: items.map(it => formatMediaItem(it)),
      page,
      limit,
      total,
      totalPages,
      hasMore: page < totalPages,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ════════════════════════════════════════
// DIRECT STREAMING UPLOAD & METADATA EDITOR
// ════════════════════════════════════════

router.post('/upload', async (req, res) => {
  try {
    const result = await handleUploadRequest(req);
    res.json({
      uploaded: result.uploaded.map(u => ({
        ...u,
        media: u.media ? formatMediaItem(u.media) : null,
      })),
      skippedDuplicates: result.skippedDuplicates,
      errors: result.errors,
      total: result.total,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.put('/media/metadata', async (req, res) => {
  try {
    const {
      ids = [],
      dateTaken = undefined,
      shiftMinutes = 0,
      rotationDelta = 0,
      rotationOverride = undefined,
      writeExif = false,
    } = req.body || {};

    const cleanIds = db.sanitizeIdList(ids, 500);
    if (cleanIds.length === 0) return res.status(400).json({ error: 'No media IDs provided' });

    const existingRows = db.getMediaByIdsRaw(cleanIds);
    for (const r of existingRows) {
      if (r.is_hidden && !vault.isVaultUnlocked(req)) {
        return res.status(403).json({ error: 'Locked hidden media cannot be modified' });
      }
    }

    const updatedList = db.updateMediaDateAndRotation(cleanIds, {
      dateTaken,
      shiftMinutes: Number(shiftMinutes) || 0,
      rotationDelta: Number(rotationDelta) || 0,
      rotationOverride,
    });

    // Trigger eager thumbnail warm for rotated items so grid reflects orientation at once
    for (const u of updatedList) {
      if (u.prevRot !== u.nextRot && u.row) {
        getThumbnail(u.row, { priority: 'high' }).catch(() => {});
      }
      if (writeExif && exiftoolAvailable && u.row && u.row.media_type === 'photo' && fs.existsSync(u.row.file_path)) {
        const dt = u.row.date_taken ? u.row.date_taken.replace('T', ' ').slice(0, 19).replace(/-/g, ':') : null;
        if (dt) {
          execFile('exiftool', ['-overwrite_original', `-DateTimeOriginal=${dt}`, u.row.file_path], { timeout: 8000 }, () => {});
        }
      }
    }

    const predMap = predictedStore.getActivePredictedMap();
    res.json({
      updated: updatedList.length,
      items: updatedList.map(u => formatMediaItem(u.row, predMap)),
    });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// ════════════════════════════════════════
// SHAREABLE READ-ONLY LINKS MANAGEMENT
// ════════════════════════════════════════

router.post('/shares', (req, res) => {
  try {
    const {
      title = null,
      shareType = 'batch',
      albumId = null,
      mediaIds = [],
      expiresIn = '7d',
      passcode = null,
      allowDownload = true,
    } = req.body || {};

    const cleanIds = db.sanitizeIdList(mediaIds, 500);
    if (shareType === 'album') {
      if (!albumId || !db.getAlbumById(parseInt(albumId, 10))) {
        return res.status(404).json({ error: 'Album not found' });
      }
    } else if (cleanIds.length === 0) {
      return res.status(400).json({ error: 'Select at least one photo or video to share' });
    } else {
      // Never share locked hidden or trashed items
      const rows = db.getMediaByIdsRaw(cleanIds);
      if (rows.some(r => r.deleted_at || r.is_hidden)) {
        return res.status(403).json({ error: 'Hidden or trashed items cannot be added to public share links' });
      }
    }

    let expiresAt = null;
    const now = Date.now();
    if (expiresIn === '24h') expiresAt = new Date(now + 24 * 3600 * 1000).toISOString();
    else if (expiresIn === '7d') expiresAt = new Date(now + 7 * 86400 * 1000).toISOString();
    else if (expiresIn === '30d') expiresAt = new Date(now + 30 * 86400 * 1000).toISOString();

    const { salt, hash } = vault.hashSharePasscode(passcode);
    const token = crypto.randomBytes(12).toString('base64url');
    const created = db.createShare({
      token,
      title: title ? String(title).trim() : null,
      shareType: ['media', 'batch', 'album'].includes(shareType) ? shareType : 'batch',
      albumId: shareType === 'album' ? parseInt(albumId, 10) : null,
      mediaIds: shareType === 'album' ? null : cleanIds,
      passcodeSalt: salt,
      passcodeHash: hash,
      expiresAt,
      allowDownload: Boolean(allowDownload),
    });

    res.status(201).json({
      share: {
        token: created.token,
        url: `/s/${created.token}`,
        title: created.title || created.album_name || 'Shared Gallery',
        shareType: created.share_type,
        hasPasscode: Boolean(created.passcode_hash),
        allowDownload: Boolean(created.allow_download),
        expiresAt: created.expires_at,
        views: created.views || 0,
        createdAt: created.created_at,
      },
    });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

router.get('/shares', (req, res) => {
  try {
    const shares = db.getShares().map(s => {
      let itemCount = 0;
      if (s.share_type === 'album' && s.album_id) {
        itemCount = db.getAlbumMediaCount(s.album_id);
      } else {
        try { itemCount = JSON.parse(s.media_ids_json || '[]').length; } catch (_) {}
      }
      return {
        token: s.token,
        url: `/s/${s.token}`,
        title: s.title || s.album_name || 'Shared Gallery',
        shareType: s.share_type,
        itemCount,
        hasPasscode: Boolean(s.passcode_hash),
        allowDownload: Boolean(s.allow_download),
        expiresAt: s.expires_at,
        expired: Boolean(s.expires_at && Date.now() > Date.parse(s.expires_at)),
        views: s.views || 0,
        createdAt: s.created_at,
      };
    });
    res.json({ shares });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.delete('/shares/:token', (req, res) => {
  try {
    const info = db.deleteShareByToken(String(req.params.token || '').trim());
    res.json({ revoked: info.changes > 0 });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ════════════════════════════════════════
// HELPERS
// ════════════════════════════════════════

function formatMediaItem(item, predMap = null) {
  const validPredMap = predMap instanceof Map ? predMap : null;
  const hasVerifiedGps = Boolean(item.latitude && item.longitude);
  let pred = null;
  if (!hasVerifiedGps) {
    pred = validPredMap ? validPredMap.get(item.id) || null : predictedStore.getPredicted(item.id);
  }
  const caption = item.user_caption || item.ai_caption || null;
  const rot = item.rotation_override || 0;
  const rQ = rot ? `?r=${rot}` : '';
  const liveVideoId = item.live_video_id || null;

  return {
    id: item.id,
    name: item.file_name,
    type: item.media_type,
    size: item.file_size,
    sizeHuman: formatBytes(item.file_size),
    width: item.width,
    height: item.height,
    duration: item.duration,
    durationHuman: item.duration ? formatDuration(item.duration) : null,
    dateTaken: item.date_taken,
    dateModified: item.date_modified,
    date: item.date_taken || item.date_modified,
    rotationOverride: rot,
    isLivePhoto: Boolean(liveVideoId),
    liveVideoId,
    liveVideoUrl: liveVideoId ? `/api/video/${liveVideoId}?live=1` : null,
    isArchived: Boolean(item.is_archived),
    isHidden: Boolean(item.is_hidden),
    latitude: item.latitude || null,
    longitude: item.longitude || null,
    locationName: item.location_name || null,
    predictedLocation: pred
      ? {
          lat: pred.lat,
          lng: pred.lng,
          placeName: pred.placeName || null,
          confidence: pred.confidence,
          method: pred.method,
          status: pred.status,
          updatedAt: pred.updatedAt,
        }
      : null,
    displayLat: hasVerifiedGps ? item.latitude : pred?.lat || null,
    displayLng: hasVerifiedGps ? item.longitude : pred?.lng || null,
    displayPlaceName: item.location_name || pred?.placeName || null,
    isLocationPredicted: !hasVerifiedGps && Boolean(pred),
    caption,
    aiCaption: item.ai_caption || null,
    userCaption: item.user_caption || null,
    captionModel: item.caption_model || null,
    captionUpdatedAt: item.caption_updated_at || null,
    isFavorite: Boolean(item.is_favorite),
    thumbUrl: `/api/thumb/${item.id}${rQ}`,
    previewUrl: `/api/preview/${item.id}${rQ}`,
    fullUrl: item.media_type === 'photo' ? `/api/full/${item.id}${rQ}` : null,
    videoUrl: item.media_type === 'video' ? `/api/video/${item.id}` : null,
    downloadUrl: `/api/download/${item.id}`,
  };
}

function formatBytes(bytes) {
  if (!bytes || bytes === 0) return '0 B';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return parseFloat((bytes / Math.pow(k, i)).toFixed(1)) + ' ' + sizes[i];
}

function formatDuration(seconds) {
  const mins = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  return `${mins}:${secs.toString().padStart(2, '0')}`;
}

module.exports = router;
