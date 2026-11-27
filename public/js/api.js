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
export const fetchAiStatus = () => api('/api/ai/status');
export const startAiDaemon = () => api('/api/ai/start', { method: 'POST' });
export const stopAiDaemon = () => api('/api/ai/stop', { method: 'POST' });
export const triggerMediaScan = () => api('/api/scan', { method: 'POST' });

export function fetchMedia({
  page = 1,
  limit = 60,
  type = 'all',
  q = '',
  favorite = false,
  geotagged = false,
} = {}) {
  const params = new URLSearchParams({
    page: String(page),
    limit: String(limit),
    type,
  });
  if (q) params.set('q', q);
  if (favorite) params.set('favorite', '1');
  if (geotagged) params.set('geotagged', '1');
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

export const renamePerson = (personId, name) =>
  api(`/api/people/${personId}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name }),
  });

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
