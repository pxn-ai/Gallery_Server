/**
 * Public Read-Only Scoped Share Link Routes (/api/s/:token)
 *
 * Strictly permits access ONLY to non-hidden, non-trashed items belonging to
 * the validated share token. Never leaks other gallery items or routes.
 */
const express = require('express');
const db = require('../db');
const vault = require('../services/vault');
const { getThumbnail, getPreview, getFullImage, getLiveVideoPreview } = require('../thumbnailer');
const { streamVideoFile } = require('../services/file-ops');

const router = express.Router();

function loadValidShare(req, res) {
  const token = String(req.params.token || '').trim();
  const share = db.getShareByToken(token);
  if (!share) {
    res.status(404).json({ error: 'Shared link not found or revoked' });
    return null;
  }
  if (share.expires_at) {
    const exp = Date.parse(share.expires_at);
    if (Number.isFinite(exp) && Date.now() > exp) {
      res.status(410).json({ error: 'Shared link has expired' });
      return null;
    }
  }
  return share;
}

function getScopedShareItems(share) {
  let rawRows = [];
  if (share.share_type === 'album' && share.album_id) {
    rawRows = db.getAlbumMedia(share.album_id, 1, 500);
  } else {
    let ids = [];
    try {
      ids = JSON.parse(share.media_ids_json || '[]');
    } catch (_) {}
    rawRows = db.getMediaByIds(ids);
  }

  // Filter strictly: never expose trashed, hidden, or standalone live companions
  const visible = rawRows.filter(m => !m.deleted_at && !m.is_hidden && !m.is_live_companion);
  const allowedMediaIds = new Set();
  const allowedVideoIds = new Set();

  for (const m of visible) {
    allowedMediaIds.add(m.id);
    if (m.media_type === 'video') allowedVideoIds.add(m.id);
    if (m.live_video_id) allowedVideoIds.add(m.live_video_id);
  }

  return { visible, allowedMediaIds, allowedVideoIds };
}

function formatSharedMediaItem(m, share) {
  const rot = m.rotation_override || 0;
  const rQ = rot ? `?r=${rot}` : '';
  const tok = encodeURIComponent(share.token);
  return {
    id: m.id,
    name: m.file_name,
    type: m.media_type,
    width: m.width,
    height: m.height,
    duration: m.duration,
    date: m.date_taken || m.date_modified,
    caption: m.user_caption || m.ai_caption || null,
    isLivePhoto: Boolean(m.live_video_id),
    liveVideoUrl: m.live_video_id ? `/api/s/${tok}/video/${m.live_video_id}?live=1` : null,
    thumbUrl: `/api/s/${tok}/thumb/${m.id}${rQ}`,
    previewUrl: `/api/s/${tok}/preview/${m.id}${rQ}`,
    videoUrl: m.media_type === 'video' ? `/api/s/${tok}/video/${m.id}` : null,
    downloadUrl: share.allow_download ? `/api/s/${tok}/download/${m.id}` : null,
  };
}

router.get('/:token', (req, res) => {
  const share = loadValidShare(req, res);
  if (!share) return;

  const locked = !vault.hasShareAccess(req, share);
  const { visible } = getScopedShareItems(share);

  if (locked) {
    return res.json({
      locked: true,
      title: share.title || share.album_name || 'Shared Gallery',
      shareType: share.share_type,
      itemCount: visible.length,
      expiresAt: share.expires_at,
      allowDownload: Boolean(share.allow_download),
    });
  }

  if (req.query.meta !== '1') {
    try { db.incrementShareViews(share.token); } catch (_) {}
  }

  res.json({
    locked: false,
    title: share.title || share.album_name || 'Shared Gallery',
    shareType: share.share_type,
    expiresAt: share.expires_at,
    allowDownload: Boolean(share.allow_download),
    items: visible.map(m => formatSharedMediaItem(m, share)),
  });
});

router.post('/:token/unlock', (req, res) => {
  const share = loadValidShare(req, res);
  if (!share) return;

  if (!share.passcode_hash) {
    return res.json({ unlocked: true });
  }
  const passcode = String(req.body?.passcode || '').trim();
  if (!vault.verifySharePasscode(passcode, share.passcode_salt, share.passcode_hash)) {
    return res.status(403).json({ error: 'Incorrect passcode' });
  }
  vault.grantShareAccess(req, res, share.token);
  res.json({ unlocked: true });
});

router.get('/:token/thumb/:mediaId', async (req, res) => {
  const share = loadValidShare(req, res);
  if (!share) return;
  if (!vault.hasShareAccess(req, share)) return res.status(401).json({ error: 'Passcode required' });

  const mediaId = parseInt(req.params.mediaId, 10);
  const { allowedMediaIds } = getScopedShareItems(share);
  if (!allowedMediaIds.has(mediaId)) return res.status(403).json({ error: 'Not in shared scope' });

  const item = db.getMediaById(mediaId);
  if (!item || item.deleted_at || item.is_hidden) return res.status(403).json({ error: 'Unavailable' });

  const thumbPath = await getThumbnail(item, { priority: 'high' });
  if (!thumbPath) return res.status(500).json({ error: 'Thumbnail unavailable' });
  res.set('Cache-Control', 'private, max-age=3600');
  res.type('image/jpeg');
  res.sendFile(thumbPath);
});

router.get('/:token/preview/:mediaId', async (req, res) => {
  const share = loadValidShare(req, res);
  if (!share) return;
  if (!vault.hasShareAccess(req, share)) return res.status(401).json({ error: 'Passcode required' });

  const mediaId = parseInt(req.params.mediaId, 10);
  const { allowedMediaIds } = getScopedShareItems(share);
  if (!allowedMediaIds.has(mediaId)) return res.status(403).json({ error: 'Not in shared scope' });

  const item = db.getMediaById(mediaId);
  if (!item || item.deleted_at || item.is_hidden) return res.status(403).json({ error: 'Unavailable' });

  const previewPath = await getPreview(item);
  if (!previewPath) return res.status(500).json({ error: 'Preview unavailable' });
  res.set('Cache-Control', 'private, max-age=3600');
  res.type('image/jpeg');
  res.sendFile(previewPath);
});

router.get('/:token/video/:mediaId', async (req, res) => {
  const share = loadValidShare(req, res);
  if (!share) return;
  if (!vault.hasShareAccess(req, share)) return res.status(401).json({ error: 'Passcode required' });

  const mediaId = parseInt(req.params.mediaId, 10);
  const { allowedVideoIds } = getScopedShareItems(share);
  if (!allowedVideoIds.has(mediaId)) return res.status(403).json({ error: 'Not in shared scope' });

  const item = db.getMediaById(mediaId);
  if (!item || item.deleted_at || item.is_hidden || item.media_type !== 'video') {
    return res.status(403).json({ error: 'Unavailable' });
  }
  const playPath = req.query.live === '1'
    ? (await getLiveVideoPreview(item)) || item.file_path
    : item.file_path;
  streamVideoFile(req, res, playPath, 'private, max-age=3600');
});

router.get('/:token/download/:mediaId', (req, res) => {
  const share = loadValidShare(req, res);
  if (!share) return;
  if (!vault.hasShareAccess(req, share)) return res.status(401).json({ error: 'Passcode required' });
  if (!share.allow_download) return res.status(403).json({ error: 'Downloads disabled for this link' });

  const mediaId = parseInt(req.params.mediaId, 10);
  const { allowedMediaIds } = getScopedShareItems(share);
  if (!allowedMediaIds.has(mediaId)) return res.status(403).json({ error: 'Not in shared scope' });

  const item = db.getMediaById(mediaId);
  if (!item || item.deleted_at || item.is_hidden) return res.status(403).json({ error: 'Unavailable' });
  res.download(item.file_path, item.file_name);
});

module.exports = router;
