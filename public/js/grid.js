import { state } from './state.js';
import { observeImages } from './image-loader.js';
import * as api from './api.js';

const SVG_HEART = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1"><path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"/></svg>';
const SVG_CHECK = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.8"><polyline points="20 6 9 17 4 12"/></svg>';
const SVG_PLAY = '<svg width="10" height="10" viewBox="0 0 24 24" fill="currentColor"><polygon points="5 3 19 12 5 21 5 3"/></svg>';

let toastTimer = null;
export function showToast(message, optsOrMs = 2600) {
  const el = document.getElementById('toast');
  if (!el) return;
  const opts = typeof optsOrMs === 'number' ? { durationMs: optsOrMs } : (optsOrMs || {});
  const durationMs = opts.durationMs || 2800;

  el.innerHTML = '';
  const span = document.createElement('span');
  span.textContent = message;
  el.appendChild(span);

  if (opts.actionLabel && typeof opts.onAction === 'function') {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'toast-action-btn';
    btn.textContent = opts.actionLabel;
    btn.addEventListener('click', async () => {
      el.classList.add('hidden');
      clearTimeout(toastTimer);
      await opts.onAction();
    });
    el.appendChild(btn);
  }

  el.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add('hidden'), durationMs);
}

export function setSelectionMode(active, context = state.selection.context) {
  state.selection.active = Boolean(active);
  state.selection.context = active ? context : null;
  if (!active) {
    state.selection.selectedIds.clear();
    state.selection.selectedMap.clear();
    state.selection.lastIndex = -1;
  }
  syncSelectionUI();
}

export function clearSelection() {
  setSelectionMode(false, null);
}

export function toggleItemSelection(item, index = -1) {
  if (!item) return;
  if (!state.selection.active) state.selection.active = true;
  if (state.selection.selectedIds.has(item.id)) {
    state.selection.selectedIds.delete(item.id);
    state.selection.selectedMap.delete(item.id);
  } else {
    state.selection.selectedIds.add(item.id);
    state.selection.selectedMap.set(item.id, item);
  }
  if (index >= 0) state.selection.lastIndex = index;
  syncSelectionUI();
}

export function selectRange(itemList, fromIndex, toIndex) {
  if (!Array.isArray(itemList) || itemList.length === 0) return;
  if (!state.selection.active) state.selection.active = true;
  const start = Math.max(0, Math.min(fromIndex, toIndex));
  const end = Math.min(itemList.length - 1, Math.max(fromIndex, toIndex));
  for (let i = start; i <= end; i++) {
    const it = itemList[i];
    if (it) {
      state.selection.selectedIds.add(it.id);
      state.selection.selectedMap.set(it.id, it);
    }
  }
  state.selection.lastIndex = toIndex;
  syncSelectionUI();
}

export function syncSelectionUI() {
  const count = state.selection.selectedIds.size;
  const active = state.selection.active || count > 0;

  document.body.classList.toggle('selection-active', active);

  const selectBtn = document.getElementById('select-mode-btn');
  if (selectBtn) selectBtn.classList.toggle('btn-chip-accent', active);

  document.querySelectorAll('.gallery-item[data-media-id]').forEach((node) => {
    const id = parseInt(node.dataset.mediaId, 10);
    node.classList.toggle('selected', state.selection.selectedIds.has(id));
  });

  const batchBar = document.getElementById('batch-bar');
  const batchCount = document.getElementById('batch-count');
  const removeAlbumBtn = document.getElementById('batch-remove-album-btn');
  const favBtn = document.getElementById('batch-fav-btn');
  const albumBtn = document.getElementById('batch-album-btn');
  const editMetaBtn = document.getElementById('batch-edit-meta-btn');
  const shareBtn = document.getElementById('batch-share-btn');
  const hideBtn = document.getElementById('batch-hide-btn');
  const unhideBtn = document.getElementById('batch-unhide-btn');
  const mapBtn = document.getElementById('batch-map-btn');
  const dlBtn = document.getElementById('batch-download-btn');
  const trashBtn = document.getElementById('batch-trash-btn');
  const restoreBtn = document.getElementById('batch-restore-btn');
  const purgeBtn = document.getElementById('batch-purge-btn');

  if (batchBar) batchBar.classList.toggle('hidden', !active);
  if (batchCount) batchCount.textContent = `${count} selected`;

  const inTrash = state.activeTab === 'trash';
  const inHidden = state.activeTab === 'hidden';
  const inAlbum = state.activeTab === 'albums' && Boolean(state.albums.detail);

  removeAlbumBtn?.classList.toggle('hidden', !inAlbum);
  favBtn?.classList.toggle('hidden', inTrash);
  albumBtn?.classList.toggle('hidden', inTrash || inHidden);
  editMetaBtn?.classList.toggle('hidden', inTrash);
  shareBtn?.classList.toggle('hidden', inTrash || inHidden);
  hideBtn?.classList.toggle('hidden', inTrash || inHidden);
  unhideBtn?.classList.toggle('hidden', !inHidden);
  mapBtn?.classList.toggle('hidden', inTrash || inHidden);
  dlBtn?.classList.toggle('hidden', inTrash);
  trashBtn?.classList.toggle('hidden', inTrash);
  restoreBtn?.classList.toggle('hidden', !inTrash);
  purgeBtn?.classList.toggle('hidden', !inTrash);
}

export function syncFavoriteUI(mediaId, isFavorite) {
  const lists = [
    state.photos.items,
    state.favorites.items,
    state.memories.items,
    state.people.items,
    state.albums.detail?.items,
    state.timeline.continuousItems,
    state.places.drawerItems,
  ];
  for (const list of lists) {
    if (!Array.isArray(list)) continue;
    for (const item of list) {
      if (item && item.id === mediaId) item.isFavorite = isFavorite;
    }
  }
  for (const g of state.timeline.groups.values()) {
    for (const item of g.items) {
      if (item && item.id === mediaId) item.isFavorite = isFavorite;
    }
  }

  document.querySelectorAll(`.gallery-item[data-media-id="${mediaId}"] .item-fav-btn`).forEach((btn) => {
    btn.classList.toggle('active', isFavorite);
    btn.setAttribute('aria-pressed', isFavorite ? 'true' : 'false');
    btn.title = isFavorite ? 'Remove from favorites' : 'Add to favorites';
  });
}

export function syncMediaFieldsInMemory(mediaId, fields) {
  const lists = [
    state.photos.items,
    state.favorites.items,
    state.memories.items,
    state.people.items,
    state.albums.detail?.items,
    state.timeline.continuousItems,
    state.places.drawerItems,
  ];
  for (const list of lists) {
    if (!Array.isArray(list)) continue;
    for (const item of list) {
      if (item && item.id === mediaId) Object.assign(item, fields);
    }
  }
  for (const g of state.timeline.groups.values()) {
    for (const item of g.items) {
      if (item && item.id === mediaId) Object.assign(item, fields);
    }
  }
  if (fields.caption !== undefined) {
    document.querySelectorAll(`.gallery-item[data-media-id="${mediaId}"] .gallery-caption`).forEach((capEl) => {
      if (fields.caption) {
        capEl.textContent = fields.caption;
      }
    });
  }
}

export async function handleFavoriteToggle(item) {
  const nextVal = !item.isFavorite;
  syncFavoriteUI(item.id, nextVal);
  try {
    const res = await api.toggleFavorite(item.id, nextVal);
    syncFavoriteUI(item.id, res.isFavorite);
    return res.isFavorite;
  } catch (err) {
    syncFavoriteUI(item.id, !nextVal);
    showToast(`Failed to update favorite: ${err.message}`);
    return !nextVal;
  }
}

export function createGalleryItem(item, index, itemList, opts = {}) {
  const { onOpen, onFavoriteChanged } = opts;
  const div = document.createElement('div');
  div.className = 'gallery-item skeleton';
  div.dataset.index = String(index);
  div.dataset.mediaId = String(item.id);
  if (item.date) div.dataset.date = String(item.date).slice(0, 10);

  const ar = item.width && item.height ? Math.max(0.45, Math.min(2.4, item.width / item.height)) : 1.333;
  div.style.setProperty('--ar', ar.toFixed(3));

  if (state.selection.selectedIds.has(item.id)) {
    div.classList.add('selected');
  }

  const img = document.createElement('img');
  img.alt = item.name;
  img.decoding = 'async';
  img.dataset.src = item.thumbUrl;
  div.appendChild(img);

  // Selection checkbox
  const selBtn = document.createElement('button');
  selBtn.type = 'button';
  selBtn.className = 'item-select-btn';
  selBtn.title = 'Select item';
  selBtn.setAttribute('aria-label', 'Select item');
  selBtn.innerHTML = SVG_CHECK;
  selBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    toggleItemSelection(item, index);
  });
  div.appendChild(selBtn);

  // Quick favorite heart (hidden inside Trash view)
  if (opts?.mode !== 'trash') {
    const favBtn = document.createElement('button');
    favBtn.type = 'button';
    favBtn.className = `item-fav-btn${item.isFavorite ? ' active' : ''}`;
    favBtn.title = item.isFavorite ? 'Remove from favorites' : 'Add to favorites';
    favBtn.setAttribute('aria-label', 'Toggle favorite');
    favBtn.setAttribute('aria-pressed', item.isFavorite ? 'true' : 'false');
    favBtn.innerHTML = SVG_HEART;
    favBtn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const updated = await handleFavoriteToggle(item);
      if (onFavoriteChanged) onFavoriteChanged(item, updated);
    });
    div.appendChild(favBtn);
  }

  // Live Photo or Trash retention pill badge
  if (item.daysRemaining !== undefined) {
    const tBadge = document.createElement('div');
    tBadge.className = 'trash-days-badge';
    tBadge.textContent = `${item.daysRemaining}d left`;
    div.appendChild(tBadge);
  } else if (item.isLivePhoto) {
    const lBadge = document.createElement('div');
    lBadge.className = 'live-badge';
    lBadge.textContent = 'LIVE';
    div.appendChild(lBadge);
  }

  // Video duration pill
  if (item.type === 'video') {
    const badge = document.createElement('div');
    badge.className = 'video-badge';
    badge.innerHTML = `${SVG_PLAY} <span>${item.durationHuman || ''}</span>`;
    div.appendChild(badge);
  }

  // Optional hover caption (AI/user caption takes priority, fallback to date + name)
  const caption = document.createElement('div');
  caption.className = 'gallery-caption';
  caption.textContent = item.caption || `${item.date ? fmtDate(item.date) + ' · ' : ''}${item.name}`;
  div.appendChild(caption);

  // Mobile long-press to enter selection mode
  let pressTimer = null;
  let startX = 0;
  let startY = 0;
  let longPressed = false;

  div.addEventListener(
    'touchstart',
    (e) => {
      if (e.touches.length !== 1) return;
      longPressed = false;
      startX = e.touches[0].clientX;
      startY = e.touches[0].clientY;
      pressTimer = setTimeout(() => {
        longPressed = true;
        toggleItemSelection(item, index);
      }, 450);
    },
    { passive: true }
  );
  div.addEventListener(
    'touchmove',
    (e) => {
      if (!pressTimer) return;
      const dx = Math.abs(e.touches[0].clientX - startX);
      const dy = Math.abs(e.touches[0].clientY - startY);
      if (dx > 10 || dy > 10) {
        clearTimeout(pressTimer);
        pressTimer = null;
      }
    },
    { passive: true }
  );
  const cancelPress = () => {
    if (pressTimer) {
      clearTimeout(pressTimer);
      pressTimer = null;
    }
  };
  div.addEventListener('touchend', cancelPress, { passive: true });
  div.addEventListener('touchcancel', cancelPress, { passive: true });

  div.addEventListener('click', (e) => {
    if (longPressed) {
      longPressed = false;
      e.preventDefault();
      return;
    }
    if (e.shiftKey) {
      e.preventDefault();
      const from = state.selection.lastIndex >= 0 ? state.selection.lastIndex : index;
      selectRange(itemList, from, index);
      return;
    }
    if (state.selection.active) {
      toggleItemSelection(item, index);
      return;
    }
    if (onOpen) onOpen(index);
  });

  return div;
}

export function appendGalleryItems(items, container, itemList, opts = {}) {
  const fragment = document.createDocumentFragment();
  const startIndex = itemList.length;

  items.forEach((item, i) => {
    itemList.push(item);
    fragment.appendChild(createGalleryItem(item, startIndex + i, itemList, opts));
  });

  container.appendChild(fragment);
  observeImages(container);
}

export function fmtNum(n) {
  if (n >= 1000) return (n / 1000).toFixed(1).replace(/\.0$/, '') + 'k';
  return String(n ?? 0);
}

export function fmtDate(str) {
  try {
    return new Date(str).toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' });
  } catch (_) {
    return str || '';
  }
}

export function fmtFullDate(str) {
  try {
    return new Date(str + 'T00:00:00').toLocaleDateString('en-US', {
      weekday: 'long',
      year: 'numeric',
      month: 'long',
      day: 'numeric',
    });
  } catch (_) {
    return str || '';
  }
}

export function fmtMonthLabel(ym) {
  try {
    const [y, m] = ym.split('-');
    return new Date(y, m - 1).toLocaleDateString('en-US', { year: 'numeric', month: 'long' });
  } catch (_) {
    return ym || '';
  }
}

export function fmtDayLabel(ymd) {
  try {
    return new Date(ymd + 'T00:00:00').toLocaleDateString('en-US', {
      weekday: 'short',
      month: 'short',
      day: 'numeric',
    });
  } catch (_) {
    return ymd || '';
  }
}
