export async function api(url, options) {
  const res = await fetch(url, options);
  if (!res.ok) {
    let msg = `HTTP ${res.status}`;
    try {
      const body = await res.json();
      if (body?.error) msg = body.error;
    } catch (_) {}
    throw new Error(msg);
  }
  return res.json();
}

export const fetchConfig = () => api('/api/config');
export const fetchStats = () => api('/api/stats');
export const fetchStatsDetailed = () => api('/api/stats/detailed');
export const fetchAiStatus = () => api('/api/ai/status');
export const startAiDaemon = () => api('/api/ai/start', { method: 'POST' });
export const stopAiDaemon = () => api('/api/ai/stop', { method: 'POST' });
export const startAiWorker = (worker) => api(`/api/ai/${worker}/start`, { method: 'POST' });
export const stopAiWorker = (worker) => api(`/api/ai/${worker}/stop`, { method: 'POST' });
export const regenerateAllCaptions = () => api('/api/ai/caption/regenerate-all', { method: 'POST' });
export const triggerMediaScan = () => api('/api/scan', { method: 'POST' });

export function fetchMedia({
  page = 1,
  limit = 60,
  type = 'all',
  q = '',
  favorite = false,
  geotagged = false,
  includeArchived = false,
} = {}) {
  const params = new URLSearchParams({
    page: String(page),
    limit: String(limit),
    type,
  });
  if (q) params.set('q', q);
  if (favorite) params.set('favorite', '1');
  if (geotagged) params.set('geotagged', '1');
  if (includeArchived) params.set('includeArchived', '1');
  return api(`/api/media?${params.toString()}`);
}

export const fetchMediaBatch = (ids) =>
  api('/api/media/batch', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ids }),
  });

export const fetchMediaDetail = (id) => api(`/api/media/${id}`);

export const toggleFavorite = (id, isFavorite) =>
  api(`/api/media/${id}/favorite`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(typeof isFavorite === 'boolean' ? { isFavorite } : {}),
  });

export const setFavoritesBatch = (ids, isFavorite = true) =>
  api('/api/media/favorites/batch', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ids, isFavorite }),
  });

export const fetchMemoriesOnThisDay = () => api('/api/memories/on-this-day');

export const fetchAlbums = () => api('/api/albums');

export const fetchAlbumRecommendations = (limit = 14) =>
  api(`/api/albums/recommendations?limit=${limit}`);

export const dismissAlbumRecommendation = (key) =>
  api('/api/albums/recommendations/dismiss', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ key }),
  });

export const updateMediaCaption = (mediaId, userCaption) =>
  api(`/api/media/${mediaId}/caption`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ userCaption }),
  });

export const regenerateMediaCaption = (mediaId) =>
  api(`/api/media/${mediaId}/caption/regenerate`, { method: 'POST' });

export const createAlbum = ({ name, description = null, mediaIds = [] }) =>
  api('/api/albums', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, description, mediaIds }),
  });

export const fetchAlbumDetail = (albumId, page = 1, limit = 60) =>
  api(`/api/albums/${albumId}?page=${page}&limit=${limit}`);

export const updateAlbum = (albumId, payload) =>
  api(`/api/albums/${albumId}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });

export const deleteAlbum = (albumId) =>
  api(`/api/albums/${albumId}`, { method: 'DELETE' });

export const addMediaToAlbum = (albumId, mediaIds) =>
  api(`/api/albums/${albumId}/media`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ mediaIds }),
  });

export const removeMediaFromAlbum = (albumId, mediaIds) =>
  api(`/api/albums/${albumId}/media`, {
    method: 'DELETE',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ mediaIds }),
  });

export const fetchPeople = () => api('/api/people');

export const fetchPersonMedia = (personId, page = 1, limit = 60) =>
  api(`/api/people/${personId}/media?page=${page}&limit=${limit}`);

export const updatePersonMetadata = (personId, payload) =>
  api(`/api/people/${personId}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });

export const renamePerson = (personId, name) =>
  updatePersonMetadata(personId, { name });

export const mergePeople = (sourceId, targetId) =>
  api('/api/people/merge', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ sourceId, targetId }),
  });

export function fetchTimeline({ mode = 'month', period = null, page = 1, limit = 60 } = {}) {
  const params = new URLSearchParams({ mode, page: String(page), limit: String(limit) });
  if (period) params.set('period', period);
  return api(`/api/timeline?${params.toString()}`);
}

export const fetchLocations = () => api('/api/locations');

export const updatePredictedLocation = (mediaId, payload) =>
  api(`/api/locations/predicted/${mediaId}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });

export const deletePredictedLocation = (mediaId) =>
  api(`/api/locations/predicted/${mediaId}`, { method: 'DELETE' });

export const updateServerSettings = (payload) =>
  api('/api/settings/server', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });

// Recycle Bin (Trash)
export const trashMedia = (ids) =>
  api('/api/media/trash', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ids }),
  });

export const fetchTrash = (page = 1, limit = 60) => api(`/api/trash?page=${page}&limit=${limit}`);

export const restoreTrash = (ids) =>
  api('/api/trash/restore', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ids }),
  });

export const purgeTrash = (payload) =>
  api('/api/trash', {
    method: 'DELETE',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...payload, confirm: true }),
  });

// Duplicates
export const fetchDuplicates = (type = 'all', page = 1, limit = 20) =>
  api(`/api/duplicates?type=${encodeURIComponent(type)}&page=${page}&limit=${limit}`);

export const dismissDuplicateGroup = (groupId) =>
  api(`/api/duplicates/${groupId}/dismiss`, { method: 'POST' });

export const resolveDuplicateGroup = (groupId, trashIds) =>
  api(`/api/duplicates/${groupId}/resolve`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ trashIds }),
  });

// Clutter & Docs
export const fetchClutter = (category = 'all', page = 1, limit = 60) =>
  api(`/api/clutter?category=${encodeURIComponent(category)}&page=${page}&limit=${limit}`);

export const applyClutter = (payload) =>
  api('/api/clutter/apply', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });

export const dismissClutter = (ids) =>
  api('/api/clutter/dismiss', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ids }),
  });

// Hidden Vault
export const fetchHiddenStatus = () => api('/api/hidden/status');

export const setHiddenPin = (pin, currentPin = null) =>
  api('/api/hidden/pin', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ pin, currentPin }),
  });

export const unlockHidden = (pin) =>
  api('/api/hidden/unlock', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ pin }),
  });

export const lockHidden = () => api('/api/hidden/lock', { method: 'POST' });

export const setMediaHidden = (ids, hidden = true) =>
  api('/api/media/hide', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ids, hidden }),
  });

export const fetchHiddenMedia = (page = 1, limit = 60) => api(`/api/hidden/media?page=${page}&limit=${limit}`);

// Direct Upload with XHR progress
export function uploadMediaFiles(files, onProgress = null) {
  return new Promise((resolve, reject) => {
    const fd = new FormData();
    for (const f of files) fd.append('files', f, f.name);
    const xhr = new XMLHttpRequest();
    xhr.open('POST', '/api/upload');
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable && onProgress) {
        onProgress(Math.round((e.loaded / e.total) * 100));
      }
    };
    xhr.onload = () => {
      try {
        const body = JSON.parse(xhr.responseText || '{}');
        if (xhr.status >= 200 && xhr.status < 300) resolve(body);
        else reject(new Error(body.error || `Upload failed (${xhr.status})`));
      } catch (err) {
        reject(err);
      }
    };
    xhr.onerror = () => reject(new Error('Network error during upload'));
    xhr.send(fd);
  });
}

// Date/Time & Rotation Editor
export const updateMediaMetadata = (payload) =>
  api('/api/media/metadata', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });

// Shareable Links
export const createShare = (payload) =>
  api('/api/shares', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });

export const fetchShares = () => api('/api/shares');

export const deleteShare = (token) =>
  api(`/api/shares/${encodeURIComponent(token)}`, { method: 'DELETE' });
