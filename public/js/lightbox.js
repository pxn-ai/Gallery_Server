import { settings } from './state.js';
import * as api from './api.js';
import { fmtDate, handleFavoriteToggle } from './grid.js';

const SVG_PLAY = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polygon points="5 3 19 12 5 21 5 3"/></svg>';
const SVG_PAUSE = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="6" y="4" width="4" height="16"/><rect x="14" y="4" width="4" height="16"/></svg>';

let currentIndex = -1;
let currentItems = [];
let infoOpen = false;
let filmstripOverride = null;
let slideshowTimer = null;
let zoom = 1;
let panX = 0;
let panY = 0;
let callbacks = {};

const $ = (id) => document.getElementById(id);
const els = {
  lightbox: $('lightbox'),
  backdrop: $('lightbox')?.querySelector('.lightbox-backdrop'),
  ambient: $('lightbox-ambient'),
  stage: $('lightbox-stage'),
  media: $('lightbox-media'),
  counter: $('lightbox-counter'),
  close: $('lightbox-close'),
  infoBtn: $('lightbox-info-btn'),
  favBtn: $('lightbox-fav-btn'),
  albumBtn: $('lightbox-album-btn'),
  downloadBtn: $('lightbox-download-btn'),
  filmstripBtn: $('lightbox-filmstrip-btn'),
  slideshowBtn: $('lightbox-slideshow-btn'),
  prev: $('lightbox-prev'),
  next: $('lightbox-next'),
  detail: $('lightbox-detail'),
  detailHandle: $('detail-handle'),
  filename: $('detail-filename'),
  date: $('detail-date'),
  size: $('detail-size'),
  dimensions: $('detail-dimensions'),
  location: $('detail-location'),
  faces: $('detail-faces'),
  filmstrip: $('lightbox-filmstrip'),
};

function applyZoomTransform() {
  const target = els.media.querySelector('img');
  if (!target) return;
  target.style.transform = `translate3d(${panX}px, ${panY}px, 0) scale(${zoom})`;
  target.style.cursor = zoom > 1 ? 'grab' : 'zoom-in';
}

function resetZoom() {
  zoom = 1;
  panX = 0;
  panY = 0;
  applyZoomTransform();
}

function clampPan() {
  const maxX = Math.max(0, ((zoom - 1) * window.innerWidth) / 2.2);
  const maxY = Math.max(0, ((zoom - 1) * window.innerHeight) / 2.2);
  panX = Math.max(-maxX, Math.min(maxX, panX));
  panY = Math.max(-maxY, Math.min(maxY, panY));
}

function stopSlideshow() {
  if (slideshowTimer) {
    clearInterval(slideshowTimer);
    slideshowTimer = null;
  }
  els.slideshowBtn.classList.remove('active');
  els.slideshowBtn.innerHTML = SVG_PLAY;
  els.media.querySelector('img')?.classList.remove('ken-burns');
}

function startSlideshow() {
  stopSlideshow();
  const ms = Math.max(2000, (Number(settings.slideshowInterval) || 5) * 1000);
  els.slideshowBtn.classList.add('active');
  els.slideshowBtn.innerHTML = SVG_PAUSE;
  if (settings.slideshowKenBurns) {
    els.media.querySelector('img')?.classList.add('ken-burns');
  }
  slideshowTimer = setInterval(() => {
    if (currentItems.length <= 1) return;
    const nextIdx = currentIndex + 1 < currentItems.length ? currentIndex + 1 : 0;
    navigateTo(nextIdx);
  }, ms);
}

function toggleSlideshow() {
  if (slideshowTimer) stopSlideshow();
  else startSlideshow();
}

export function toggleLightboxInfo(forceState) {
  infoOpen = typeof forceState === 'boolean' ? forceState : !infoOpen;
  els.detail.classList.toggle('open', infoOpen);
  els.infoBtn.classList.toggle('active', infoOpen);
}

function syncFilmstripVisibility() {
  const visible = filmstripOverride !== null ? filmstripOverride : Boolean(settings.lightboxFilmstrip);
  els.filmstrip.classList.toggle('hidden', !visible);
  els.filmstripBtn.classList.toggle('active', visible);
}

function renderFilmstrip() {
  const visible = filmstripOverride !== null ? filmstripOverride : Boolean(settings.lightboxFilmstrip);
  if (!visible || currentItems.length <= 1) {
    els.filmstrip.innerHTML = '';
    return;
  }

  const start = Math.max(0, currentIndex - 18);
  const end = Math.min(currentItems.length - 1, currentIndex + 18);
  const frag = document.createDocumentFragment();

  for (let i = start; i <= end; i++) {
    const it = currentItems[i];
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `filmstrip-item${i === currentIndex ? ' active' : ''}`;
    btn.dataset.index = String(i);
    const img = document.createElement('img');
    img.src = it.thumbUrl;
    img.alt = it.name || '';
    img.loading = 'lazy';
    btn.appendChild(img);
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      navigateTo(i);
    });
    frag.appendChild(btn);
  }

  els.filmstrip.innerHTML = '';
  els.filmstrip.appendChild(frag);
  const activeThumb = els.filmstrip.querySelector('.filmstrip-item.active');
  if (activeThumb) {
    activeThumb.scrollIntoView({ inline: 'center', block: 'nearest', behavior: 'smooth' });
  }
}

function preloadNeighbor(item) {
  if (!item || item.type === 'video') return;
  const url = item.previewUrl || item.thumbUrl;
  if (url) {
    const pre = new Image();
    pre.src = url;
  }
}

function renderItem(index) {
  const item = currentItems[index];
  if (!item) return;

  resetZoom();
  if (item.type === 'video' && infoOpen) toggleLightboxInfo(false);

  els.counter.textContent = `${index + 1} / ${currentItems.length}`;
  els.prev.style.visibility = index > 0 ? 'visible' : 'hidden';
  els.next.style.visibility = index < currentItems.length - 1 ? 'visible' : 'hidden';

  els.favBtn.classList.toggle('active', Boolean(item.isFavorite));
  els.downloadBtn.href = item.downloadUrl || `/api/download/${item.id}`;
  els.downloadBtn.setAttribute('download', item.name || 'media');

  if (settings.lightboxAmbient) {
    els.ambient.src = item.thumbUrl || '';
  }

  els.filename.textContent = item.name || '';
  els.date.innerHTML = item.date
    ? `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="4" width="18" height="18" rx="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/></svg><span>${fmtDate(item.date)}</span>`
    : '';
  els.size.innerHTML = item.sizeHuman
    ? `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/></svg><span>${item.sizeHuman}${item.durationHuman ? ' · ' + item.durationHuman : ''}</span>`
    : '';
  els.dimensions.innerHTML = item.width && item.height
    ? `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><path d="m21 15-5-5L5 21"/></svg><span>${item.width} × ${item.height}</span>`
    : '';

  els.location.innerHTML = '';
  if (item.latitude && item.longitude) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'detail-location-btn';
    btn.innerHTML = `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z"/><circle cx="12" cy="10" r="3"/></svg><span>${item.latitude.toFixed(4)}, ${item.longitude.toFixed(4)} · View on Map</span>`;
    btn.addEventListener('click', () => {
      closeLightbox();
      if (callbacks.onJumpToPlace) callbacks.onJumpToPlace(item.latitude, item.longitude, item.id);
    });
    els.location.appendChild(btn);
  }
  els.faces.innerHTML = '';

  preloadNeighbor(currentItems[index + 1]);
  preloadNeighbor(currentItems[index - 1]);

  if (item.type === 'video') {
    const video = document.createElement('video');
    video.src = item.videoUrl;
    video.poster = item.thumbUrl || '';
    video.controls = true;
    video.playsInline = true;
    video.preload = 'metadata';
    video.autoplay = Boolean(settings.videoAutoplay);
    video.muted = Boolean(settings.videoMuted);
    if (settings.videoLoopShort && item.duration && item.duration < 15) {
      video.loop = true;
    }
    els.media.innerHTML = '';
    els.media.appendChild(video);
  } else {
    els.media.innerHTML = '<div class="lightbox-loading"></div>';
    const img = document.createElement('img');
    img.alt = item.name || '';
    img.draggable = false;
    img.onload = () => {
      if (currentIndex !== index) return;
      els.media.innerHTML = '';
      img.classList.add('loaded');
      if (slideshowTimer && settings.slideshowKenBurns) img.classList.add('ken-burns');
      els.media.appendChild(img);
      applyZoomTransform();
    };
    img.onerror = () => {
      if (currentIndex !== index) return;
      els.media.innerHTML = '<p style="color:var(--text-muted)">Failed to load media</p>';
    };
    img.src = item.previewUrl || item.thumbUrl;
  }

  syncFilmstripVisibility();
  renderFilmstrip();

  const currentId = item.id;
  api.fetchMediaDetail(currentId)
    .then((detail) => {
      if (currentIndex < 0 || currentItems[currentIndex]?.id !== currentId) return;
      if (!detail.faces || detail.faces.length === 0) return;
      els.faces.innerHTML = '';
      detail.faces.forEach((face) => {
        if (!face.personId) return;
        const chip = document.createElement('button');
        chip.type = 'button';
        chip.className = 'face-chip';
        const avatar = document.createElement('img');
        avatar.src = face.avatarUrl;
        avatar.alt = face.personName || '';
        const span = document.createElement('span');
        span.textContent = face.personName;
        chip.appendChild(avatar);
        chip.appendChild(span);
        chip.addEventListener('click', () => {
          closeLightbox();
          if (callbacks.onJumpToPerson) callbacks.onJumpToPerson(face.personId, face.personName);
        });
        els.faces.appendChild(chip);
      });
    })
    .catch(() => {});
}

function navigateTo(nextIndex) {
  if (nextIndex < 0 || nextIndex >= currentItems.length) return;
  const video = els.media.querySelector('video');
  if (video) {
    video.pause();
    video.removeAttribute('src');
  }
  currentIndex = nextIndex;
  renderItem(nextIndex);
  if (nextIndex >= currentItems.length - 10 && callbacks.onNearEnd) {
    callbacks.onNearEnd(currentItems);
  }
}

export function openLightbox(index, items, opts = {}) {
  if (!Array.isArray(items) || !items[index]) return;
  currentItems = items;
  currentIndex = index;
  filmstripOverride = null;
  if (opts.callbacks) callbacks = { ...callbacks, ...opts.callbacks };
  toggleLightboxInfo(false);
  renderItem(index);
  els.lightbox.classList.remove('hidden');
  document.body.style.overflow = 'hidden';
}

export function closeLightbox() {
  stopSlideshow();
  els.lightbox.classList.add('hidden');
  document.body.style.overflow = '';
  const video = els.media.querySelector('video');
  if (video) {
    video.pause();
    video.removeAttribute('src');
  }
  els.ambient.removeAttribute('src');
  currentIndex = -1;
  currentItems = [];
}

export function initLightbox(cbs = {}) {
  callbacks = cbs;

  els.close.addEventListener('click', closeLightbox);
  els.backdrop.addEventListener('click', closeLightbox);
  els.infoBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    toggleLightboxInfo();
  });
  els.detailHandle.addEventListener('click', (e) => {
    e.stopPropagation();
    toggleLightboxInfo(false);
  });
  els.prev.addEventListener('click', (e) => {
    e.stopPropagation();
    navigateTo(currentIndex - 1);
  });
  els.next.addEventListener('click', (e) => {
    e.stopPropagation();
    navigateTo(currentIndex + 1);
  });

  els.slideshowBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    toggleSlideshow();
  });

  els.filmstripBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    const cur = filmstripOverride !== null ? filmstripOverride : Boolean(settings.lightboxFilmstrip);
    filmstripOverride = !cur;
    syncFilmstripVisibility();
    renderFilmstrip();
  });

  els.favBtn.addEventListener('click', async (e) => {
    e.stopPropagation();
    const item = currentItems[currentIndex];
    if (!item) return;
    const isFav = await handleFavoriteToggle(item);
    els.favBtn.classList.toggle('active', isFav);
  });

  els.albumBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    const item = currentItems[currentIndex];
    if (item && callbacks.onOpenAlbumPicker) {
      callbacks.onOpenAlbumPicker([item]);
    }
  });

  document.addEventListener('keydown', (e) => {
    if (els.lightbox.classList.contains('hidden')) return;
    if (e.key === 'Escape') closeLightbox();
    else if (e.key === 'ArrowLeft') navigateTo(currentIndex - 1);
    else if (e.key === 'ArrowRight') navigateTo(currentIndex + 1);
    else if (e.key === 'i' || e.key === 'I') toggleLightboxInfo();
    else if (e.key === ' ') {
      const item = currentItems[currentIndex];
      if (item && item.type !== 'video') {
        e.preventDefault();
        toggleSlideshow();
      }
    }
  });

  // Mouse wheel zoom
  els.stage.addEventListener(
    'wheel',
    (e) => {
      const img = els.media.querySelector('img');
      if (!img) return;
      e.preventDefault();
      const delta = e.deltaY < 0 ? 0.25 : -0.25;
      zoom = Math.max(1, Math.min(5, Number((zoom + delta).toFixed(2))));
      if (zoom === 1) {
        panX = 0;
        panY = 0;
      } else {
        clampPan();
      }
      applyZoomTransform();
    },
    { passive: false }
  );

  // Double-click zoom toggle
  els.media.addEventListener('dblclick', (e) => {
    const img = els.media.querySelector('img');
    if (!img) return;
    e.stopPropagation();
    if (zoom > 1) {
      resetZoom();
    } else {
      zoom = 2.5;
      panX = 0;
      panY = 0;
      applyZoomTransform();
    }
  });

  // Pointer drag pan when zoomed
  let dragging = false;
  let dragStartX = 0;
  let dragStartY = 0;
  let panStartX = 0;
  let panStartY = 0;

  els.media.addEventListener('mousedown', (e) => {
    if (zoom <= 1 || !els.media.querySelector('img')) return;
    dragging = true;
    dragStartX = e.clientX;
    dragStartY = e.clientY;
    panStartX = panX;
    panStartY = panY;
    e.preventDefault();
  });
  window.addEventListener('mousemove', (e) => {
    if (!dragging) return;
    panX = panStartX + (e.clientX - dragStartX);
    panY = panStartY + (e.clientY - dragStartY);
    clampPan();
    applyZoomTransform();
  });
  window.addEventListener('mouseup', () => {
    dragging = false;
  });

  // Touch pinch-to-zoom + swipe nav
  let sx = 0;
  let sy = 0;
  let st = 0;
  let pinchDist = 0;
  let pinchStartZoom = 1;
  let lastTapAt = 0;

  const touchDist = (t1, t2) => Math.hypot(t2.clientX - t1.clientX, t2.clientY - t1.clientY);

  els.media.addEventListener(
    'touchstart',
    (e) => {
      if (e.touches.length === 2) {
        pinchDist = touchDist(e.touches[0], e.touches[1]);
        pinchStartZoom = zoom;
      } else if (e.touches.length === 1) {
        sx = e.touches[0].clientX;
        sy = e.touches[0].clientY;
        st = Date.now();
        panStartX = panX;
        panStartY = panY;
      }
    },
    { passive: true }
  );

  els.media.addEventListener(
    'touchmove',
    (e) => {
      const img = els.media.querySelector('img');
      if (!img) return;
      if (e.touches.length === 2 && pinchDist > 0) {
        const d = touchDist(e.touches[0], e.touches[1]);
        zoom = Math.max(1, Math.min(5, pinchStartZoom * (d / pinchDist)));
        if (zoom === 1) {
          panX = 0;
          panY = 0;
        } else {
          clampPan();
        }
        applyZoomTransform();
      } else if (e.touches.length === 1 && zoom > 1) {
        panX = panStartX + (e.touches[0].clientX - sx);
        panY = panStartY + (e.touches[0].clientY - sy);
        clampPan();
        applyZoomTransform();
      }
    },
    { passive: true }
  );

  els.media.addEventListener(
    'touchend',
    (e) => {
      if (e.touches.length < 2) pinchDist = 0;
      if (e.changedTouches.length === 1 && zoom === 1) {
        const dx = e.changedTouches[0].clientX - sx;
        const dy = e.changedTouches[0].clientY - sy;
        const dt = Date.now() - st;
        if (dt < 400 && Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.5) {
          dx > 0 ? navigateTo(currentIndex - 1) : navigateTo(currentIndex + 1);
          return;
        }
        const now = Date.now();
        if (dt < 250 && Math.abs(dx) < 12 && Math.abs(dy) < 12) {
          if (now - lastTapAt < 300 && els.media.querySelector('img')) {
            zoom = 2.5;
            applyZoomTransform();
          }
          lastTapAt = now;
        }
      }
    },
    { passive: true }
  );
}
