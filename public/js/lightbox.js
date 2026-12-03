import { settings } from './state.js';
import * as api from './api.js';
import { fmtDate, handleFavoriteToggle, showToast, syncMediaFieldsInMemory } from './grid.js';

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
  liveBtn: $('lightbox-live-btn'),
  infoBtn: $('lightbox-info-btn'),
  favBtn: $('lightbox-fav-btn'),
  rotateBtn: $('lightbox-rotate-btn'),
  albumBtn: $('lightbox-album-btn'),
  shareBtn: $('lightbox-share-btn'),
  hideBtn: $('lightbox-hide-btn'),
  trashBtn: $('lightbox-trash-btn'),
  downloadBtn: $('lightbox-download-btn'),
  filmstripBtn: $('lightbox-filmstrip-btn'),
  slideshowBtn: $('lightbox-slideshow-btn'),
  prev: $('lightbox-prev'),
  next: $('lightbox-next'),
  detail: $('lightbox-detail'),
  detailHandle: $('detail-handle'),
  filename: $('detail-filename'),
  captionBlock: $('detail-caption-block'),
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

let regenPollTimer = null;

function stopRegenPoll() {
  if (regenPollTimer) {
    clearTimeout(regenPollTimer);
    regenPollTimer = null;
  }
}

function renderCaptionBlock(item, editing = false, regenerating = false) {
  if (!els.captionBlock) return;
  const activeCaption = item.userCaption || item.aiCaption || item.caption || '';
  const isUserEdited = Boolean(item.userCaption);
  const modelShort = item.captionModel ? item.captionModel.split('/').pop().replace('-ONNX', '') : 'FastVLM';

  if (editing) {
    els.captionBlock.innerHTML = `
      <div class="detail-caption-header">
        <span class="detail-caption-badge">${isUserEdited ? 'Edited Caption' : 'Edit Caption'}</span>
      </div>
      <textarea id="detail-caption-input" class="input-field detail-caption-input" rows="3" placeholder="Write a caption for this moment..."></textarea>
      <div class="detail-caption-edit-actions">
        <button type="button" id="detail-caption-save-btn" class="btn-chip btn-chip-accent">Save</button>
        ${isUserEdited ? '<button type="button" id="detail-caption-revert-btn" class="btn-chip">Use AI</button>' : ''}
        <button type="button" id="detail-caption-cancel-btn" class="btn-chip">Cancel</button>
      </div>
    `;
    const ta = document.getElementById('detail-caption-input');
    if (ta) {
      ta.value = activeCaption;
      ta.focus();
    }
    document.getElementById('detail-caption-save-btn')?.addEventListener('click', async () => {
      const val = document.getElementById('detail-caption-input')?.value.trim() || null;
      try {
        const res = await api.updateMediaCaption(item.id, val);
        Object.assign(item, res.media);
        syncMediaFieldsInMemory(item.id, res.media);
        renderCaptionBlock(item, false, false);
        showToast(val ? 'Caption saved' : 'Custom caption cleared');
      } catch (err) {
        showToast(`Save failed: ${err.message}`);
      }
    });
    document.getElementById('detail-caption-revert-btn')?.addEventListener('click', async () => {
      try {
        const res = await api.updateMediaCaption(item.id, null);
        Object.assign(item, res.media);
        syncMediaFieldsInMemory(item.id, res.media);
        renderCaptionBlock(item, false, false);
        showToast('Reverted to AI caption');
      } catch (err) {
        showToast(`Failed: ${err.message}`);
      }
    });
    document.getElementById('detail-caption-cancel-btn')?.addEventListener('click', () => {
      renderCaptionBlock(item, false, false);
    });
    return;
  }

  els.captionBlock.innerHTML = `
    <div class="detail-caption-header">
      <span class="detail-caption-badge ${isUserEdited ? 'edited' : 'ai'}">${
        isUserEdited ? '✓ Custom Caption' : activeCaption ? `✦ ${modelShort}` : '✦ AI Caption'
      }</span>
      <div class="detail-caption-btns">
        <button type="button" id="detail-caption-edit-btn" class="icon-btn-sm" title="Edit caption" aria-label="Edit caption">
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>
        </button>
        <button type="button" id="detail-caption-regen-btn" class="icon-btn-sm${regenerating ? ' scanning' : ''}" title="Regenerate AI caption" aria-label="Regenerate AI caption">
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="23 4 23 10 17 10"/><polyline points="1 20 1 14 7 14"/><path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15"/></svg>
        </button>
      </div>
    </div>
    <p class="detail-caption-text${activeCaption ? '' : ' muted'}">${
      regenerating
        ? 'Generating AI caption…'
        : activeCaption || 'Pending background AI captioning'
    }</p>
  `;

  document.getElementById('detail-caption-edit-btn')?.addEventListener('click', () => {
    renderCaptionBlock(item, true, false);
  });

  document.getElementById('detail-caption-regen-btn')?.addEventListener('click', async () => {
    if (regenerating) return;
    try {
      const prevStamp = item.captionUpdatedAt || '';
      await api.regenerateMediaCaption(item.id);
      renderCaptionBlock(item, false, true);
      showToast('Queued AI caption refresh');

      let attempts = 0;
      const pollUpdate = async () => {
        if (currentIndex < 0 || currentItems[currentIndex]?.id !== item.id) return;
        attempts++;
        try {
          const fresh = await api.fetchMediaDetail(item.id);
          if (fresh && (fresh.captionUpdatedAt !== prevStamp || (!prevStamp && fresh.aiCaption))) {
            Object.assign(item, fresh);
            syncMediaFieldsInMemory(item.id, fresh);
            renderCaptionBlock(item, false, false);
            return;
          }
        } catch (_) {}
        if (attempts < 18) {
          regenPollTimer = setTimeout(pollUpdate, 1500);
        } else {
          renderCaptionBlock(item, false, false);
        }
      };
      stopRegenPoll();
      regenPollTimer = setTimeout(pollUpdate, 1500);
    } catch (err) {
      showToast(`Regenerate failed: ${err.message}`);
      renderCaptionBlock(item, false, false);
    }
  });
}

function renderLocationBlock(item) {
  if (!els.location) return;
  els.location.innerHTML = '';

  const hasVerified = Boolean(item.latitude && item.longitude);
  const pred = item.predictedLocation;

  if (hasVerified) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'detail-location-btn';
    const label = item.locationName || `${item.latitude.toFixed(4)}, ${item.longitude.toFixed(4)}`;
    btn.innerHTML = `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z"/><circle cx="12" cy="10" r="3"/></svg><span>${label} · View on Map</span>`;
    btn.addEventListener('click', () => {
      closeLightbox();
      if (callbacks.onJumpToPlace) callbacks.onJumpToPlace(item.latitude, item.longitude, item.id);
    });
    els.location.appendChild(btn);
    return;
  }

  if (pred && Number.isFinite(pred.lat) && Number.isFinite(pred.lng)) {
    const wrap = document.createElement('div');
    wrap.className = 'detail-location-predicted';
    const pct = Math.round((pred.confidence || 0.7) * 100);
    const badgeLabel = pred.status === 'edited' ? '✓ Verified Pin' : `✦ AI Suggested (${pct}%)`;
    const placeLabel = pred.placeName || `${pred.lat.toFixed(4)}, ${pred.lng.toFixed(4)}`;

    wrap.innerHTML = `
      <div class="detail-location-pred-head">
        <span class="detail-caption-badge ${pred.status === 'edited' ? 'edited' : 'ai'}">${badgeLabel}</span>
        ${pred.method ? `<span class="text-muted" style="font-size:11px;">${pred.method.replace('_', ' ')}</span>` : ''}
      </div>
      <div class="detail-location-pred-actions">
        <button type="button" class="detail-location-btn" id="detail-loc-view-btn">
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z"/><circle cx="12" cy="10" r="3"/></svg>
          <span>${placeLabel}</span>
        </button>
        <button type="button" class="btn-chip" id="detail-loc-edit-btn">Edit Pin</button>
        <button type="button" class="btn-chip btn-chip-danger" id="detail-loc-remove-btn">Remove</button>
      </div>
    `;
    els.location.appendChild(wrap);

    document.getElementById('detail-loc-view-btn')?.addEventListener('click', () => {
      closeLightbox();
      if (callbacks.onJumpToPlace) callbacks.onJumpToPlace(pred.lat, pred.lng, item.id);
    });
    document.getElementById('detail-loc-edit-btn')?.addEventListener('click', () => {
      closeLightbox();
      if (callbacks.onEditPlacePin) callbacks.onEditPlacePin(item);
    });
    document.getElementById('detail-loc-remove-btn')?.addEventListener('click', async () => {
      try {
        await api.deletePredictedLocation(item.id);
        item.predictedLocation = null;
        item.displayLat = null;
        item.displayLng = null;
        item.displayPlaceName = null;
        item.isLocationPredicted = false;
        syncMediaFieldsInMemory(item.id, {
          predictedLocation: null,
          displayLat: null,
          displayLng: null,
          displayPlaceName: null,
          isLocationPredicted: false,
        });
        renderLocationBlock(item);
        if (callbacks.onLocationChanged) callbacks.onLocationChanged();
        showToast('Suggested location removed');
      } catch (err) {
        showToast(`Remove failed: ${err.message}`);
      }
    });
    return;
  }

  const addBtn = document.createElement('button');
  addBtn.type = 'button';
  addBtn.className = 'btn-chip';
  addBtn.textContent = '+ Pin Location on Map';
  addBtn.addEventListener('click', () => {
    closeLightbox();
    if (callbacks.onEditPlacePin) callbacks.onEditPlacePin(item);
  });
  els.location.appendChild(addBtn);
}

function renderItem(index) {
  const item = currentItems[index];
  if (!item) return;

  stopRegenPoll();
  resetZoom();
  if (item.type === 'video' && infoOpen) toggleLightboxInfo(false);

  els.counter.textContent = `${index + 1} / ${currentItems.length}`;
  els.prev.style.visibility = index > 0 ? 'visible' : 'hidden';
  els.next.style.visibility = index < currentItems.length - 1 ? 'visible' : 'hidden';

  els.favBtn.classList.toggle('active', Boolean(item.isFavorite));
  if (els.liveBtn) {
    els.liveBtn.classList.toggle('hidden', !item.isLivePhoto);
    els.liveBtn.classList.remove('playing');
  }
  if (els.hideBtn) {
    els.hideBtn.title = item.isHidden ? 'Unhide item' : 'Move to Hidden Vault';
    els.hideBtn.classList.toggle('active', Boolean(item.isHidden));
  }
  els.downloadBtn.href = item.downloadUrl || `/api/download/${item.id}`;
  els.downloadBtn.setAttribute('download', item.name || 'media');

  if (settings.lightboxAmbient) {
    els.ambient.src = item.thumbUrl || '';
  }

  els.filename.textContent = item.name || '';
  renderCaptionBlock(item, false, false);
  els.date.innerHTML = item.date
    ? `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="4" width="18" height="18" rx="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/></svg><span>${fmtDate(item.date)}</span>`
    : '';
  els.size.innerHTML = item.sizeHuman
    ? `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/></svg><span>${item.sizeHuman}${item.durationHuman ? ' · ' + item.durationHuman : ''}</span>`
    : '';
  els.dimensions.innerHTML = item.width && item.height
    ? `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><path d="m21 15-5-5L5 21"/></svg><span>${item.width} × ${item.height}</span>`
    : '';

  renderLocationBlock(item);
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
      Object.assign(item, detail);
      if (!document.getElementById('detail-caption-input')) {
        renderCaptionBlock(item, false, Boolean(regenPollTimer));
      }
      renderLocationBlock(item);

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
        span.textContent = face.relation ? `${face.personName} · ${face.relation}` : face.personName;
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
  stopRegenPoll();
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

  els.media.querySelector('.lightbox-live-video')?.remove();

  els.albumBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    const item = currentItems[currentIndex];
    if (item && callbacks.onOpenAlbumPicker) {
      callbacks.onOpenAlbumPicker([item]);
    }
  });

  const playLivePhotoInline = () => {
    const item = currentItems[currentIndex];
    if (!item || !item.isLivePhoto || !item.liveVideoUrl) return;
    if (els.media.querySelector('.lightbox-live-video')) return;
    const vid = document.createElement('video');
    vid.className = 'lightbox-live-video';
    vid.src = item.liveVideoUrl;
    vid.playsInline = true;
    vid.muted = Boolean(settings.videoMuted);
    vid.autoplay = true;
    vid.controls = false;
    els.liveBtn?.classList.add('playing');
    vid.onloadeddata = () => {
      if (vid.videoWidth > 0) {
        vid.classList.add('ready');
      } else {
        stopLivePhotoInline();
      }
    };
    vid.onended = () => {
      vid.remove();
      els.liveBtn?.classList.remove('playing');
    };
    vid.onerror = () => {
      stopLivePhotoInline();
    };
    els.media.appendChild(vid);
    vid.play().catch(() => {
      if (!vid.muted) {
        vid.muted = true;
        vid.play().catch(() => stopLivePhotoInline());
      } else {
        stopLivePhotoInline();
      }
    });
  };

  const stopLivePhotoInline = () => {
    const vid = els.media.querySelector('.lightbox-live-video');
    if (vid) {
      vid.pause();
      vid.remove();
    }
    els.liveBtn?.classList.remove('playing');
  };

  els.liveBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    if (els.media.querySelector('.lightbox-live-video')) stopLivePhotoInline();
    else playLivePhotoInline();
  });
  els.liveBtn?.addEventListener('mouseenter', playLivePhotoInline);
  els.liveBtn?.addEventListener('mouseleave', stopLivePhotoInline);

  // Hold / long-press on Live Photo stage
  let liveHoldTimer = null;
  els.media.addEventListener('pointerdown', () => {
    const item = currentItems[currentIndex];
    if (!item || !item.isLivePhoto || zoom > 1) return;
    clearTimeout(liveHoldTimer);
    liveHoldTimer = setTimeout(playLivePhotoInline, 260);
  });
  window.addEventListener('pointerup', () => {
    clearTimeout(liveHoldTimer);
    stopLivePhotoInline();
  });

  els.rotateBtn?.addEventListener('click', async (e) => {
    e.stopPropagation();
    const item = currentItems[currentIndex];
    if (!item || !callbacks.onRotate) return;
    const updated = await callbacks.onRotate(item, 90);
    if (updated) {
      Object.assign(item, updated);
      renderItem(currentIndex);
    }
  });

  els.shareBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    const item = currentItems[currentIndex];
    if (item && callbacks.onShare) callbacks.onShare(item);
  });

  els.hideBtn?.addEventListener('click', async (e) => {
    e.stopPropagation();
    const item = currentItems[currentIndex];
    if (!item || !callbacks.onHideToggle) return;
    const ok = await callbacks.onHideToggle(item, !item.isHidden);
    if (ok) {
      const idx = currentIndex;
      currentItems.splice(idx, 1);
      if (currentItems.length === 0) closeLightbox();
      else navigateTo(Math.min(idx, currentItems.length - 1));
    }
  });

  const handleTrashCurrent = async () => {
    const item = currentItems[currentIndex];
    if (!item || !callbacks.onTrash) return;
    const idx = currentIndex;
    await callbacks.onTrash(item);
    currentItems.splice(idx, 1);
    if (currentItems.length === 0) closeLightbox();
    else navigateTo(Math.min(idx, currentItems.length - 1));
  };

  els.trashBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    handleTrashCurrent();
  });

  els.date?.addEventListener('click', () => {
    const item = currentItems[currentIndex];
    if (item && callbacks.onEditMetadata) {
      callbacks.onEditMetadata([item]);
    }
  });
  if (els.date) els.date.style.cursor = 'pointer';

  document.addEventListener('keydown', (e) => {
    if (els.lightbox.classList.contains('hidden')) return;
    const tag = e.target?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || e.target?.isContentEditable) {
      if (e.key === 'Escape') e.stopPropagation();
      return;
    }
    if (e.key === 'Escape') closeLightbox();
    else if (e.key === 'ArrowLeft') navigateTo(currentIndex - 1);
    else if (e.key === 'ArrowRight') navigateTo(currentIndex + 1);
    else if (e.key === 'i' || e.key === 'I') toggleLightboxInfo();
    else if (e.key === 'Delete' || e.key === 'Backspace') {
      e.preventDefault();
      handleTrashCurrent();
    } else if (e.key === ' ') {
      const item = currentItems[currentIndex];
      if (item && item.isLivePhoto) {
        e.preventDefault();
        if (els.media.querySelector('.lightbox-live-video')) stopLivePhotoInline();
        else playLivePhotoInline();
      } else if (item && item.type !== 'video') {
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
