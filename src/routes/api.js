const express = require('express');
const fs = require('fs');
const mime = require('mime-types');
const config = require('../config');
const db = require('../db');
const { getThumbnail, getPreview, getFullImage, getFaceCrop } = require('../thumbnailer');
const { scanMedia } = require('../scanner');
const aiIndexer = require('../ai/indexer');
const { invalidateCache } = require('../ai/clustering');

const router = express.Router();

let scanInProgress = false;

// ════════════════════════════════════════
// CONFIG & STATS
// ════════════════════════════════════════

/**
 * GET /api/config
 * Public client configuration (optional Google Maps JS API key)
 */
router.get('/config', (req, res) => {
  res.json({
    googleMapsApiKey: config.GOOGLE_MAPS_API_KEY,
  });
});

/**
 * GET /api/stats
 * Gallery statistics + background AI status
 */
router.get('/stats', (req, res) => {
  try {
    const stats = db.getStats();
    const aiStatus = aiIndexer.getStatus();
    res.json({
      total: stats.total || 0,
      photos: stats.photos || 0,
      videos: stats.videos || 0,
      totalSize: stats.total_size || 0,
      totalSizeHuman: formatBytes(stats.total_size || 0),
      scanInProgress,
      peopleCount: db.getPeopleCount(),
      locationCount: db.getLocationCount(),
      favoritesCount: db.getFavoritesCount(),
      albumsCount: db.getAlbumsCount(),
      aiProgress: aiStatus.progress,
      aiRunning: aiStatus.running,
      aiScanned: aiStatus.scanned,
      aiTotalPhotos: aiStatus.totalPhotos,
      aiFacesFound: aiStatus.facesFound,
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
    });
    const totalPages = Math.ceil(total / limit);

    res.json({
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

/**
 * POST /api/media/batch
 * Fetch metadata for up to 500 media IDs in one query (used by Places map drawer)
 */
router.post('/media/batch', (req, res) => {
  try {
    const ids = Array.isArray(req.body?.ids) ? req.body.ids : [];
    const items = db.getMediaByIds(ids);
    res.json({ items: items.map(formatMediaItem) });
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
    if (!item) return res.status(404).json({ error: 'Not found' });

    const formatted = formatMediaItem(item);
    const faces = db.getFacesWithPersonByMedia(item.id).map(f => ({
      faceId: f.id,
      personId: f.person_id,
      personName: f.person_name || (f.person_id ? `Person ${f.person_id}` : null),
      avatarUrl: `/api/face-crop/${f.id}`,
    }));

    res.json({ ...formatted, faces });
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
    if (!item) return res.status(404).json({ error: 'Not found' });

    const priority = req.query.p === 'high' ? 'high' : 'normal';
    const thumbPath = await getThumbnail(item, { priority, signal: controller.signal });

    if (controller.signal.aborted || res.writableEnded) return;
    if (!thumbPath) return res.status(500).json({ error: 'Thumbnail generation failed' });

    res.set('Cache-Control', 'public, max-age=31536000, immutable');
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
    if (!item) return res.status(404).json({ error: 'Not found' });

    const previewPath = await getPreview(item);
    if (!previewPath) return res.status(500).json({ error: 'Preview generation failed' });

    res.set('Cache-Control', 'public, max-age=31536000, immutable');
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
    if (!item) return res.status(404).json({ error: 'Not found' });
    if (item.media_type !== 'photo') return res.status(400).json({ error: 'Not a photo' });

    const fullPath = await getFullImage(item);
    if (!fullPath) return res.status(500).json({ error: 'Conversion failed' });

    res.set('Cache-Control', 'public, max-age=86400');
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
    if (!item) return res.status(404).json({ error: 'Not found' });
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
router.get('/video/:id', (req, res) => {
  try {
    const item = db.getMediaById(parseInt(req.params.id, 10));
    if (!item) return res.status(404).json({ error: 'Not found' });
    if (item.media_type !== 'video') return res.status(400).json({ error: 'Not a video' });

    const filePath = item.file_path;
    if (!fs.existsSync(filePath)) return res.status(404).json({ error: 'Media file not found on disk' });

    const stat = fs.statSync(filePath);
    const fileSize = stat.size;
    const mimeType = mime.lookup(filePath) || 'video/mp4';

    const range = req.headers.range;
    if (range) {
      const parts = range.replace(/bytes=/, '').split('-');
      const start = parts[0] ? parseInt(parts[0], 10) : 0;
      const end = parts[1] ? parseInt(parts[1], 10) : fileSize - 1;

      if (isNaN(start) || isNaN(end) || start < 0 || start >= fileSize || end >= fileSize || start > end) {
        res.status(416).set('Content-Range', `bytes */${fileSize}`).end();
        return;
      }

      const chunkSize = end - start + 1;
      res.writeHead(206, {
        'Content-Range': `bytes ${start}-${end}/${fileSize}`,
        'Accept-Ranges': 'bytes',
        'Content-Length': chunkSize,
        'Content-Type': mimeType,
        'Cache-Control': 'public, max-age=86400',
      });

      const stream = fs.createReadStream(filePath, { start, end });
      stream.on('error', () => {
        if (!res.writableEnded) res.end();
      });
      res.on('close', () => stream.destroy());
      stream.pipe(res);
    } else {
      res.writeHead(200, {
        'Content-Length': fileSize,
        'Content-Type': mimeType,
        'Accept-Ranges': 'bytes',
        'Cache-Control': 'public, max-age=86400',
      });

      const stream = fs.createReadStream(filePath);
      stream.on('error', () => {
        if (!res.writableEnded) res.end();
      });
      res.on('close', () => stream.destroy());
      stream.pipe(res);
    }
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

    res.json({
      person: { id: person.id, name: person.name, faceCount: total },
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

router.put('/people/:id', (req, res) => {
  try {
    const personId = parseInt(req.params.id, 10);
    const rawName = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
    const cleanName = rawName || null;

    const person = db.getPersonById(personId);
    if (!person) return res.status(404).json({ error: 'Person not found' });

    db.updatePersonName(personId, cleanName);
    res.json({ id: personId, name: cleanName });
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
    if (!media) return res.status(404).json({ error: 'Media not found' });

    const facePath = await getFaceCrop(face, media);
    if (!facePath) return res.status(500).json({ error: 'Face crop failed' });

    res.set('Cache-Control', 'public, max-age=31536000, immutable');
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
 * Returns compact point dataset for client-side dynamic map zoom clustering.
 */
router.get('/locations', (req, res) => {
  try {
    const media = db.getMediaWithLocation();
    const points = media.map(m => ({
      id: m.id,
      lat: m.latitude,
      lng: m.longitude,
      type: m.media_type,
      date: m.date_taken || m.date_modified,
    }));

    res.json({
      totalWithLocation: points.length,
      points,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ════════════════════════════════════════
// ALBUMS & MEMORIES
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
// AI STATUS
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
    res.json({ message: 'AI indexing started', ...result });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/ai/stop', (req, res) => {
  try {
    const result = aiIndexer.stop();
    res.json({ message: 'AI indexing stopping', ...result });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ════════════════════════════════════════
// HELPERS
// ════════════════════════════════════════

function formatMediaItem(item) {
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
    latitude: item.latitude || null,
    longitude: item.longitude || null,
    isFavorite: Boolean(item.is_favorite),
    thumbUrl: `/api/thumb/${item.id}`,
    previewUrl: `/api/preview/${item.id}`,
    fullUrl: item.media_type === 'photo' ? `/api/full/${item.id}` : null,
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
