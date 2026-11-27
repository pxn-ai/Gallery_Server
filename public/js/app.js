/**
 * Gallery v2 — Client Application
 * Features: Viewport-priority image scheduler, collapsible Month/Day timeline,
 * Google Maps Places explorer, People clusters, and responsive Lightbox.
 */
(function () {
  'use strict';

  // ═══════════════════════════════════════════
  // STATE
  // ═══════════════════════════════════════════
  const state = {
    // Config
    config: { googleMapsApiKey: null },

    // Photos
    currentPage: 1,
    currentFilter: 'all',
    photosLoading: false,
    hasMore: true,
    allItems: [],

    // Lightbox
    lightboxIndex: -1,
    lightboxItems: null,
    lightboxInfoOpen: false,

    // Navigation
    activeTab: 'photos',

    // People
    people: [],
    peopleDirty: false,
    personDetail: null,
    personPage: 1,
    personHasMore: true,
    personLoading: false,
    personItems: [],

    // Timeline
    timelineMode: 'month',
    timelineData: null,
    timelineGroups: new Map(),
    timelineAllCollapsed: false,
    continuousPage: 1,
    continuousHasMore: true,
    continuousLoading: false,
    continuousItems: [],

    // Places (Map)
    placesLoaded: false,
    placePoints: [],
    placesMapEngine: null, // 'leaflet' | 'google'
    leafletMap: null,
    googleMap: null,
    googleMarkers: [],
    googleTileLayers: null,
    activeMapLayer: 'roadmap',
    placesMarkerLayer: null,
    placesClusterTimer: null,
    activeClusterKey: null,
    drawerIds: [],
    drawerOffset: 0,
    drawerItems: [],

    // AI
    aiStatus: null,
  };

  // ═══════════════════════════════════════════
  // DOM CACHE
  // ═══════════════════════════════════════════
  const $ = id => document.getElementById(id);
  const el = {
    header: $('app-header'),
    gallery: $('gallery'),
    loader: $('loader'),
    emptyState: $('empty-state'),
    statsBadge: $('stats-badge'),
    scanBtn: $('scan-btn'),
    scanOverlay: $('scan-overlay'),
    // AI
    aiProgressBar: $('ai-progress-bar'),
    aiProgressFill: $('ai-progress-fill'),
    aiStatusPill: $('ai-status-pill'),
    aiStatusText: $('ai-status-text'),
    // Lightbox
    lightbox: $('lightbox'),
    lightboxMedia: $('lightbox-media'),
    lightboxClose: $('lightbox-close'),
    lightboxInfoBtn: $('lightbox-info-btn'),
    lightboxPrev: $('lightbox-prev'),
    lightboxNext: $('lightbox-next'),
    lightboxCounter: $('lightbox-counter'),
    lightboxDetail: $('lightbox-detail'),
    detailHandle: $('detail-handle'),
    detailFilename: $('detail-filename'),
    detailDate: $('detail-date'),
    detailSize: $('detail-size'),
    detailDimensions: $('detail-dimensions'),
    detailLocation: $('detail-location'),
    detailFaces: $('detail-faces'),
    // Tabs
    tabBar: $('tab-bar'),
    // People
    peopleView: $('view-people'),
    peopleGrid: $('people-grid'),
    peopleCount: $('people-count'),
    peopleEmpty: $('people-empty'),
    peopleEmptySub: $('people-empty-sub'),
    personDetail: $('person-detail'),
    personBackBtn: $('person-back-btn'),
    personDetailName: $('person-detail-name'),
    personDetailCount: $('person-detail-count'),
    personDetailGrid: $('person-detail-grid'),
    personDetailLoader: $('person-detail-loader'),
    // Timeline
    timelineViewHeader: document.querySelector('#view-timeline .timeline-view-header'),
    timelineCollapseAllBtn: $('timeline-collapse-all-btn'),
    timelineModeSlider: $('timeline-mode-slider'),
    modeIndicator: $('mode-indicator'),
    timelineYearBar: $('timeline-year-bar'),
    timelineContent: $('timeline-content'),
    timelineLoader: $('timeline-loader'),
    // Places
    placesMapWrap: $('places-map-wrap'),
    placesMap: $('places-map'),
    placesCount: $('places-count'),
    placesEmpty: $('places-empty'),
    mapLayerSwitcher: $('map-layer-switcher'),
    placesFitBtn: $('places-fit-btn'),
    placesBrowseViewBtn: $('places-browse-view-btn'),
    placesDrawer: $('places-drawer'),
    placesDrawerTitle: $('places-drawer-title'),
    placesDrawerSubtitle: $('places-drawer-subtitle'),
    placesDrawerZoomBtn: $('places-drawer-zoom-btn'),
    placesDrawerGmapsLink: $('places-drawer-gmaps-link'),
    placesDrawerClose: $('places-drawer-close'),
    placesDrawerGrid: $('places-drawer-grid'),
    placesDrawerMore: $('places-drawer-more'),
    placesDrawerMoreBtn: $('places-drawer-more-btn'),
  };

  // ═══════════════════════════════════════════
  // INIT
  // ═══════════════════════════════════════════
  function init() {
    loadConfig();
    loadStats();
    loadMedia();
    setupInfiniteScroll();
    setupFilterTabs();
    setupLightbox();
    setupScanButton();
    setupTabNavigation();
    setupTimeline();
    setupPeopleView();
    setupPlacesView();
    pollAiStatus();
    window.addEventListener('resize', updateStickyOffsets);
  }

  async function api(url, options) {
    const res = await fetch(url, options);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json();
  }

  async function loadConfig() {
    try {
      state.config = await api('/api/config');
    } catch (_) {}
  }

  // ═══════════════════════════════════════════
  // VIEWPORT-PRIORITY IMAGE SCHEDULER
  // ═══════════════════════════════════════════
  const MAX_IMAGE_CONCURRENCY = 8;
  const activeImageLoads = new Set();
  const highImageQueue = [];
  const nearImageQueue = [];

  function removeFromImageQueue(queue, img) {
    const idx = queue.indexOf(img);
    if (idx !== -1) queue.splice(idx, 1);
  }

  function scheduleImageLoad(img, isHigh) {
    if (!img || img._loaded || !img._baseSrc) return;
    if (img._loading) return;

    if (isHigh) {
      removeFromImageQueue(nearImageQueue, img);
      if (!highImageQueue.includes(img)) highImageQueue.push(img);
    } else if (!highImageQueue.includes(img) && !nearImageQueue.includes(img)) {
      nearImageQueue.push(img);
    }
    pumpImageQueue();
  }

  function cancelOffscreenImage(img) {
    img._aborted = true;
    img._loading = false;
    if (img._loadTimer) {
      clearTimeout(img._loadTimer);
      img._loadTimer = null;
    }
    activeImageLoads.delete(img);
    img.onload = null;
    img.onerror = null;
    img.removeAttribute('src');
    img.dataset.src = img._baseSrc;
    if (img._nearView && !nearImageQueue.includes(img)) {
      nearImageQueue.push(img);
    }
  }

  function startImageLoad(img, isHigh) {
    img._aborted = false;
    img._loading = true;
    delete img.dataset.src;
    activeImageLoads.add(img);

    const finalize = (ok) => {
      if (img._aborted) return;
      img._loading = false;
      if (img._loadTimer) {
        clearTimeout(img._loadTimer);
        img._loadTimer = null;
      }
      activeImageLoads.delete(img);
      if (ok) {
        img._loaded = true;
        img.classList.add('loaded');
        if (img.parentElement) img.parentElement.classList.remove('skeleton');
      } else {
        if (img.parentElement) {
          img.parentElement.classList.remove('skeleton');
          img.parentElement.style.background = 'var(--bg-card)';
        }
      }
      pumpImageQueue();
    };

    img.onload = () => finalize(true);
    img.onerror = () => finalize(false);
    img._loadTimer = setTimeout(() => finalize(false), 25000);

    try {
      img.fetchPriority = isHigh ? 'high' : 'low';
    } catch (_) {}

    const base = img._baseSrc;
    img.src = isHigh ? `${base}${base.includes('?') ? '&' : '?'}p=high` : base;
  }

  function pruneImageQueues() {
    for (let i = highImageQueue.length - 1; i >= 0; i--) {
      const img = highImageQueue[i];
      if (!img.isConnected || img._loaded || !img._inView) {
        highImageQueue.splice(i, 1);
        if (img.isConnected && !img._loaded && img._nearView && !nearImageQueue.includes(img)) {
          nearImageQueue.push(img);
        }
      }
    }
    for (let i = nearImageQueue.length - 1; i >= 0; i--) {
      const img = nearImageQueue[i];
      if (!img.isConnected || img._loaded || !img._nearView) {
        nearImageQueue.splice(i, 1);
      }
    }
  }

  function pumpImageQueue() {
    pruneImageQueues();

    // Preempt off-screen inflight requests if visible viewport items are waiting
    if (highImageQueue.length > 0 && activeImageLoads.size >= MAX_IMAGE_CONCURRENCY) {
      for (const activeImg of activeImageLoads) {
        if (!activeImg._inView) {
          cancelOffscreenImage(activeImg);
          if (activeImageLoads.size < MAX_IMAGE_CONCURRENCY) break;
        }
      }
    }

    while (activeImageLoads.size < MAX_IMAGE_CONCURRENCY) {
      if (highImageQueue.length > 0) {
        const img = highImageQueue.pop(); // LIFO: newest visible viewport item first
        startImageLoad(img, true);
      } else if (nearImageQueue.length > 0) {
        const img = nearImageQueue.shift();
        startImageLoad(img, false);
      } else {
        break;
      }
    }
  }

  const visibleImageObserver = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      const img = entry.target;
      img._inView = entry.isIntersecting;
      if (entry.isIntersecting && !img._loaded) {
        scheduleImageLoad(img, true);
      }
    }
  }, { rootMargin: '50px 0px' });

  const nearImageObserver = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      const img = entry.target;
      img._nearView = entry.isIntersecting;
      if (entry.isIntersecting && !img._loaded && !img._inView) {
        scheduleImageLoad(img, false);
      }
    }
  }, { rootMargin: '450px 0px' });

  function observeImages(container) {
    const imgs = (container || document).querySelectorAll('img[data-src]');
    imgs.forEach(img => {
      if (!img._observed) {
        img._observed = true;
        img._baseSrc = img.dataset.src;
        visibleImageObserver.observe(img);
        nearImageObserver.observe(img);
      }
    });
  }

  // ═══════════════════════════════════════════
  // STATS
  // ═══════════════════════════════════════════
  async function loadStats() {
    try {
      const stats = await api('/api/stats');
      if (stats.total === 0) {
        el.statsBadge.textContent = 'Scanning...';
        setTimeout(pollForMedia, 3000);
      } else {
        const parts = [];
        if (stats.photos > 0) parts.push(`${fmtNum(stats.photos)} photos`);
        if (stats.videos > 0) parts.push(`${fmtNum(stats.videos)} videos`);
        el.statsBadge.textContent = parts.join(' · ') + ` · ${stats.totalSizeHuman}`;
      }
    } catch (err) {
      console.error('Stats:', err);
    }
  }

  async function pollForMedia() {
    try {
      const stats = await api('/api/stats');
      if (stats.total > 0) {
        loadStats();
        resetAndLoadPhotos();
        return;
      }
    } catch (_) {}
    setTimeout(pollForMedia, 3000);
  }

  // ═══════════════════════════════════════════
  // TAB NAVIGATION
  // ═══════════════════════════════════════════
  function setupTabNavigation() {
    el.tabBar.querySelectorAll('.tab').forEach(tab => {
      tab.addEventListener('click', () => switchTab(tab.dataset.tab));
    });
  }

  function switchTab(tabName) {
    if (state.activeTab === tabName) {
      // Tapping active tab pops nested sub-views or scrolls to top
      if (tabName === 'people' && !el.personDetail.classList.contains('hidden')) {
        closePeopleDetail();
      } else if (tabName === 'places' && !el.placesDrawer.classList.contains('hidden')) {
        closePlacesDrawer();
      } else {
        window.scrollTo({ top: 0, behavior: 'smooth' });
      }
      return;
    }

    state.activeTab = tabName;
    el.tabBar.querySelectorAll('.tab').forEach(t => t.classList.toggle('active', t.dataset.tab === tabName));
    document.querySelectorAll('.view').forEach(v => v.classList.toggle('active', v.dataset.view === tabName));
    window.scrollTo(0, 0);

    if (tabName === 'people') loadPeople();
    else if (tabName === 'timeline') {
      if (!state.timelineData && state.continuousItems.length === 0) {
        loadTimeline();
      } else {
        requestAnimationFrame(() => {
          updateModeIndicator();
          updateStickyOffsets();
        });
      }
    } else if (tabName === 'places') {
      loadPlaces();
    }
  }

  // ═══════════════════════════════════════════
  // PHOTOS VIEW
  // ═══════════════════════════════════════════
  async function loadMedia() {
    if (state.photosLoading || !state.hasMore) return;
    state.photosLoading = true;
    el.loader.classList.remove('hidden');

    try {
      const data = await api(`/api/media?page=${state.currentPage}&limit=60&type=${state.currentFilter}`);

      if (data.items.length === 0 && state.currentPage === 1) {
        el.emptyState.classList.remove('hidden');
        el.gallery.classList.add('hidden');
      } else {
        el.emptyState.classList.add('hidden');
        el.gallery.classList.remove('hidden');
        appendGalleryItems(data.items, el.gallery, state.allItems);
        state.hasMore = data.hasMore;
        state.currentPage++;
      }
    } catch (err) {
      console.error('Media:', err);
    } finally {
      state.photosLoading = false;
      el.loader.classList.toggle('hidden', !state.hasMore);
    }
  }

  function appendGalleryItems(items, container, itemList, clickHandler) {
    const fragment = document.createDocumentFragment();
    const startIndex = itemList.length;

    items.forEach((item, i) => {
      itemList.push(item);
      fragment.appendChild(createGalleryItem(item, startIndex + i, clickHandler));
    });

    container.appendChild(fragment);
    observeImages(container);
  }

  function createGalleryItem(item, index, clickHandler) {
    const div = document.createElement('div');
    div.className = 'gallery-item skeleton';
    div.dataset.index = index;

    const img = document.createElement('img');
    img.alt = item.name;
    img.decoding = 'async';
    img.dataset.src = item.thumbUrl;
    div.appendChild(img);

    if (item.type === 'video') {
      const badge = document.createElement('div');
      badge.className = 'video-badge';
      badge.innerHTML = `<svg width="10" height="10" viewBox="0 0 24 24" fill="currentColor"><polygon points="5 3 19 12 5 21 5 3"/></svg> ${item.durationHuman || ''}`;
      div.appendChild(badge);
    }

    div.addEventListener('click', () => {
      if (clickHandler) clickHandler(index);
      else openLightbox(index);
    });

    return div;
  }

  function setupInfiniteScroll() {
    const obs = new IntersectionObserver((entries) => {
      if (entries[0].isIntersecting && state.activeTab === 'photos') loadMedia();
    }, { rootMargin: '600px' });
    obs.observe(el.loader);
  }

  function setupFilterTabs() {
    document.querySelectorAll('.filter-tab').forEach(tab => {
      tab.addEventListener('click', () => {
        const filter = tab.dataset.filter;
        if (filter === state.currentFilter) return;
        document.querySelectorAll('.filter-tab').forEach(t => t.classList.remove('active'));
        tab.classList.add('active');
        state.currentFilter = filter;
        resetAndLoadPhotos();
      });
    });
  }

  function resetAndLoadPhotos() {
    state.currentPage = 1;
    state.hasMore = true;
    state.allItems = [];
    el.gallery.innerHTML = '';
    loadMedia();
    loadStats();
  }

  // ═══════════════════════════════════════════
  // LIGHTBOX
  // ═══════════════════════════════════════════
  function setupLightbox() {
    el.lightboxClose.addEventListener('click', closeLightbox);
    el.lightboxInfoBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      toggleLightboxInfo();
    });
    el.detailHandle.addEventListener('click', (e) => {
      e.stopPropagation();
      toggleLightboxInfo(false);
    });
    el.lightboxPrev.addEventListener('click', (e) => { e.stopPropagation(); navigateLightbox(-1); });
    el.lightboxNext.addEventListener('click', (e) => { e.stopPropagation(); navigateLightbox(1); });
    el.lightbox.querySelector('.lightbox-backdrop').addEventListener('click', closeLightbox);

    document.addEventListener('keydown', (e) => {
      if (el.lightbox.classList.contains('hidden')) return;
      if (e.key === 'Escape') closeLightbox();
      else if (e.key === 'ArrowLeft') navigateLightbox(-1);
      else if (e.key === 'ArrowRight') navigateLightbox(1);
      else if (e.key === 'i' || e.key === 'I') toggleLightboxInfo();
    });

    let sx = 0, sy = 0, st = 0;
    el.lightboxMedia.addEventListener('touchstart', e => {
      sx = e.touches[0].clientX;
      sy = e.touches[0].clientY;
      st = Date.now();
    }, { passive: true });
    el.lightboxMedia.addEventListener('touchend', e => {
      const dx = e.changedTouches[0].clientX - sx;
      const dy = e.changedTouches[0].clientY - sy;
      const dt = Date.now() - st;
      if (dt < 400 && Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.5) {
        dx > 0 ? navigateLightbox(-1) : navigateLightbox(1);
      }
    }, { passive: true });
  }

  function toggleLightboxInfo(forceState) {
    const next = typeof forceState === 'boolean' ? forceState : !state.lightboxInfoOpen;
    state.lightboxInfoOpen = next;
    el.lightboxDetail.classList.toggle('open', next);
    el.lightboxInfoBtn.classList.toggle('active', next);
  }

  function openLightbox(index, items) {
    state.lightboxIndex = index;
    state.lightboxItems = items || null;
    toggleLightboxInfo(false);
    renderLightboxItem(index);
    el.lightbox.classList.remove('hidden');
    document.body.style.overflow = 'hidden';
  }

  function closeLightbox() {
    el.lightbox.classList.add('hidden');
    document.body.style.overflow = '';
    const video = el.lightboxMedia.querySelector('video');
    if (video) {
      video.pause();
      video.removeAttribute('src');
    }
    state.lightboxIndex = -1;
    state.lightboxItems = null;
  }

  function navigateLightbox(dir) {
    const items = state.lightboxItems || state.allItems;
    const newIndex = state.lightboxIndex + dir;
    if (newIndex < 0 || newIndex >= items.length) return;
    const video = el.lightboxMedia.querySelector('video');
    if (video) video.pause();
    state.lightboxIndex = newIndex;
    renderLightboxItem(newIndex);
    if (newIndex >= items.length - 10 && state.hasMore && !state.lightboxItems) loadMedia();
  }

  function preloadNeighbor(item) {
    if (!item || item.type === 'video') return;
    const url = item.previewUrl || item.thumbUrl;
    if (url) {
      const pre = new Image();
      pre.src = url;
    }
  }

  function renderLightboxItem(index) {
    const items = state.lightboxItems || state.allItems;
    const item = items[index];
    if (!item) return;

    // Ensure info panel stays closed on videos unless user explicitly opens it
    if (item.type === 'video' && state.lightboxInfoOpen) {
      toggleLightboxInfo(false);
    }

    el.lightboxCounter.textContent = `${index + 1} / ${items.length}`;
    el.lightboxPrev.style.visibility = index > 0 ? 'visible' : 'hidden';
    el.lightboxNext.style.visibility = index < items.length - 1 ? 'visible' : 'hidden';

    el.detailFilename.textContent = item.name;
    el.detailDate.innerHTML = item.date
      ? `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="4" width="18" height="18" rx="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/></svg><span>${fmtDate(item.date)}</span>`
      : '';
    el.detailSize.innerHTML = item.sizeHuman
      ? `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/></svg><span>${item.sizeHuman}${item.durationHuman ? ' · ' + item.durationHuman : ''}</span>`
      : '';
    el.detailDimensions.innerHTML = item.width && item.height
      ? `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><path d="m21 15-5-5L5 21"/></svg><span>${item.width} × ${item.height}</span>`
      : '';

    el.detailLocation.innerHTML = '';
    if (item.latitude && item.longitude) {
      const btn = document.createElement('button');
      btn.className = 'detail-location-btn';
      btn.innerHTML = `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z"/><circle cx="12" cy="10" r="3"/></svg><span>${item.latitude.toFixed(4)}, ${item.longitude.toFixed(4)} · View on Map</span>`;
      btn.addEventListener('click', () => {
        closeLightbox();
        focusMapAt(item.latitude, item.longitude, item.id);
      });
      el.detailLocation.appendChild(btn);
    }
    el.detailFaces.innerHTML = '';

    // Preload adjacent photos for instant swipe
    preloadNeighbor(items[index + 1]);
    preloadNeighbor(items[index - 1]);

    if (item.type === 'video') {
      el.lightboxMedia.innerHTML = `
        <video src="${item.videoUrl}" poster="${item.thumbUrl || ''}" controls playsinline preload="metadata" autoplay></video>`;
    } else {
      el.lightboxMedia.innerHTML = '<div class="lightbox-loading"></div>';
      const img = document.createElement('img');
      img.alt = item.name;
      img.onload = () => {
        if (state.lightboxIndex !== index) return;
        el.lightboxMedia.innerHTML = '';
        img.classList.add('loaded');
        el.lightboxMedia.appendChild(img);
      };
      img.onerror = () => {
        if (state.lightboxIndex !== index) return;
        el.lightboxMedia.innerHTML = '<p style="color:var(--text-muted)">Failed to load</p>';
      };
      img.src = item.previewUrl || item.thumbUrl;
    }

    // Fetch faces for this photo asynchronously
    const currentId = item.id;
    api(`/api/media/${currentId}`).then(detail => {
      const activeItems = state.lightboxItems || state.allItems;
      if (state.lightboxIndex < 0 || activeItems[state.lightboxIndex]?.id !== currentId) return;
      if (!detail.faces || detail.faces.length === 0) return;

      el.detailFaces.innerHTML = '';
      detail.faces.forEach(face => {
        if (!face.personId) return;
        const chip = document.createElement('button');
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
          switchTab('people');
          openPersonDetail({ id: face.personId, name: face.personName });
        });
        el.detailFaces.appendChild(chip);
      });
    }).catch(() => {});
  }

  // ═══════════════════════════════════════════
  // SCAN
  // ═══════════════════════════════════════════
  function setupScanButton() {
    el.scanBtn.addEventListener('click', triggerScan);
  }

  async function triggerScan() {
    el.scanBtn.classList.add('scanning');
    el.scanOverlay.classList.remove('hidden');
    try {
      await fetch('/api/scan', { method: 'POST' });
      const poll = setInterval(async () => {
        try {
          const stats = await api('/api/stats');
          if (!stats.scanInProgress) {
            clearInterval(poll);
            el.scanBtn.classList.remove('scanning');
            el.scanOverlay.classList.add('hidden');
            resetAndLoadPhotos();
          }
        } catch (_) {}
      }, 2000);
    } catch (err) {
      console.error('Scan:', err);
      el.scanBtn.classList.remove('scanning');
      el.scanOverlay.classList.add('hidden');
    }
  }

  // ═══════════════════════════════════════════
  // PEOPLE VIEW
  // ═══════════════════════════════════════════
  function setupPeopleView() {
    el.personBackBtn.addEventListener('click', closePeopleDetail);
    el.personDetailName.addEventListener('blur', savePeopleNameEdit);
    el.personDetailName.addEventListener('keydown', e => {
      if (e.key === 'Enter') {
        e.preventDefault();
        el.personDetailName.blur();
      }
    });

    const personObs = new IntersectionObserver((entries) => {
      if (
        entries[0].isIntersecting &&
        state.activeTab === 'people' &&
        !el.personDetail.classList.contains('hidden') &&
        state.personHasMore &&
        !state.personLoading
      ) {
        loadPersonMedia();
      }
    }, { rootMargin: '400px' });
    personObs.observe(el.personDetailLoader);
  }

  async function loadPeople() {
    try {
      const people = await api('/api/people');
      state.people = people;
      state.peopleDirty = false;

      const detailOpen = !el.personDetail.classList.contains('hidden');
      if (detailOpen) {
        state.peopleDirty = true;
        return;
      }

      if (people.length === 0) {
        el.peopleGrid.classList.add('hidden');
        el.peopleEmpty.classList.remove('hidden');
        el.peopleCount.textContent = '';
        if (state.aiStatus && state.aiStatus.running) {
          el.peopleEmptySub.textContent = `Background face indexer running (${state.aiStatus.scanned}/${state.aiStatus.totalPhotos} photos scanned)`;
        }
      } else {
        el.peopleEmpty.classList.add('hidden');
        el.peopleGrid.classList.remove('hidden');
        el.peopleCount.textContent = `${people.length} people`;
        renderPeopleGrid(people);
      }
    } catch (err) {
      console.error('People:', err);
    }
  }

  function renderPeopleGrid(people) {
    el.peopleGrid.innerHTML = '';
    const fragment = document.createDocumentFragment();

    people.forEach(person => {
      const card = document.createElement('div');
      card.className = 'person-card';

      const avatar = document.createElement('img');
      avatar.className = 'person-avatar';
      avatar.alt = person.name || 'Unknown';
      avatar.loading = 'lazy';
      avatar.src = person.avatarUrl || person.thumbUrl || '';
      avatar.onerror = () => { avatar.style.background = 'var(--accent-soft)'; };
      card.appendChild(avatar);

      const name = document.createElement('div');
      name.className = 'person-name';
      name.textContent = person.name || `Person ${person.id}`;
      card.appendChild(name);

      const count = document.createElement('div');
      count.className = 'person-count';
      count.textContent = `${person.faceCount} ${person.faceCount === 1 ? 'photo' : 'photos'}`;
      card.appendChild(count);

      card.addEventListener('click', () => openPersonDetail(person));
      fragment.appendChild(card);
    });

    el.peopleGrid.appendChild(fragment);
  }

  async function openPersonDetail(person) {
    state.personDetail = { ...person };
    state.personPage = 1;
    state.personHasMore = true;
    state.personLoading = false;
    state.personItems = [];

    el.personDetailName.dataset.rawName = person.name || '';
    el.personDetailName.textContent = person.name || `Person ${person.id}`;
    el.personDetailCount.textContent = person.faceCount ? `${person.faceCount} photos` : '';
    el.personDetailGrid.innerHTML = '';
    el.personDetail.classList.remove('hidden');
    el.peopleView.querySelector('.view-header').classList.add('hidden');
    el.peopleGrid.classList.add('hidden');
    el.peopleEmpty.classList.add('hidden');

    await loadPersonMedia();
  }

  async function loadPersonMedia() {
    if (!state.personDetail || state.personLoading || !state.personHasMore) return;
    state.personLoading = true;
    el.personDetailLoader.classList.remove('hidden');

    try {
      const data = await api(`/api/people/${state.personDetail.id}/media?page=${state.personPage}&limit=60`);
      if (data.person && data.person.name !== undefined) {
        state.personDetail.name = data.person.name;
        el.personDetailName.dataset.rawName = data.person.name || '';
        el.personDetailName.textContent = data.person.name || `Person ${state.personDetail.id}`;
      }
      el.personDetailCount.textContent = `${data.total} ${data.total === 1 ? 'photo' : 'photos'}`;
      appendGalleryItems(data.items, el.personDetailGrid, state.personItems, (idx) => openLightbox(idx, state.personItems));
      state.personHasMore = data.hasMore;
      state.personPage++;
    } catch (err) {
      console.error('Person media:', err);
    } finally {
      state.personLoading = false;
      el.personDetailLoader.classList.toggle('hidden', !state.personHasMore);
    }
  }

  function closePeopleDetail() {
    el.personDetail.classList.add('hidden');
    el.peopleView.querySelector('.view-header').classList.remove('hidden');
    if (state.people.length > 0) {
      el.peopleGrid.classList.remove('hidden');
      if (state.peopleDirty) {
        renderPeopleGrid(state.people);
        state.peopleDirty = false;
      }
    } else {
      el.peopleEmpty.classList.remove('hidden');
    }
    state.personDetail = null;
  }

  async function savePeopleNameEdit() {
    if (!state.personDetail) return;
    const raw = el.personDetailName.textContent.trim();
    const fallbackLabel = `Person ${state.personDetail.id}`;
    const prevRaw = el.personDetailName.dataset.rawName || '';

    // Do not persist placeholder "Person X" if user never actually entered a custom name
    if (!prevRaw && (raw === fallbackLabel || raw === '')) {
      el.personDetailName.textContent = fallbackLabel;
      return;
    }

    const newName = raw === fallbackLabel ? null : (raw || null);
    if ((newName || '') === prevRaw) return;

    try {
      await api(`/api/people/${state.personDetail.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: newName }),
      });
      state.personDetail.name = newName;
      el.personDetailName.dataset.rawName = newName || '';
      el.personDetailName.textContent = newName || fallbackLabel;

      const found = state.people.find(p => p.id === state.personDetail.id);
      if (found) found.name = newName;
      state.peopleDirty = true;
    } catch (err) {
      console.error('Rename:', err);
    }
  }

  // ═══════════════════════════════════════════
  // TIMELINE VIEW (Collapsible Month/Day + Stream)
  // ═══════════════════════════════════════════
  const timelineGroupObserver = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      const section = entry.target;
      if (section.classList.contains('collapsed')) continue;
      const group = state.timelineGroups.get(section.dataset.groupKey);
      if (group && !group.loaded && !group.loading) {
        loadTimelineGroupMedia(group);
      }
    }
  }, { rootMargin: '300px 0px' });

  function setupTimeline() {
    const buttons = el.timelineModeSlider.querySelectorAll('.mode-btn');
    updateModeIndicator();

    buttons.forEach(btn => {
      btn.addEventListener('click', () => {
        const mode = btn.dataset.mode;
        if (mode === state.timelineMode) return;

        buttons.forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        state.timelineMode = mode;
        state.continuousPage = 1;
        state.continuousHasMore = true;
        state.continuousItems = [];
        updateModeIndicator();
        loadTimeline();
      });
    });

    el.timelineCollapseAllBtn.addEventListener('click', toggleCollapseAllTimeline);

    const streamObs = new IntersectionObserver((entries) => {
      if (
        entries[0].isIntersecting &&
        state.activeTab === 'timeline' &&
        state.timelineMode === 'continuous' &&
        !state.continuousLoading &&
        state.continuousHasMore
      ) {
        loadTimelineContinuous();
      }
    }, { rootMargin: '600px' });
    streamObs.observe(el.timelineLoader);
  }

  function updateModeIndicator() {
    const activeBtn = el.timelineModeSlider.querySelector('.mode-btn.active');
    if (activeBtn && el.modeIndicator) {
      el.modeIndicator.style.width = `${activeBtn.offsetWidth}px`;
      el.modeIndicator.style.left = `${activeBtn.offsetLeft}px`;
    }
  }

  function updateStickyOffsets() {
    if (!el.header) return;
    const headerH = el.header.offsetHeight || 60;
    const timelineHeaderH = el.timelineViewHeader ? el.timelineViewHeader.offsetHeight : 54;
    const yearBarVisible = el.timelineYearBar && !el.timelineYearBar.classList.contains('hidden');
    const yearBarH = yearBarVisible ? el.timelineYearBar.offsetHeight : 0;

    if (el.timelineYearBar) {
      el.timelineYearBar.style.top = `${headerH + timelineHeaderH}px`;
    }
    document.documentElement.style.setProperty('--timeline-sticky-top', `${headerH + timelineHeaderH + yearBarH}px`);
  }

  async function loadTimeline() {
    timelineGroupObserver.disconnect();
    state.timelineGroups.clear();
    state.timelineAllCollapsed = false;
    el.timelineContent.innerHTML = '';

    const isStream = state.timelineMode === 'continuous';
    el.timelineCollapseAllBtn.classList.toggle('hidden', isStream);
    updateCollapseAllButtonUI();
    requestAnimationFrame(updateModeIndicator);

    if (isStream) {
      el.timelineYearBar.classList.add('hidden');
      state.continuousPage = 1;
      state.continuousHasMore = true;
      state.continuousItems = [];
      updateStickyOffsets();
      await loadTimelineContinuous();
      return;
    }

    el.timelineLoader.classList.remove('hidden');
    try {
      const data = await api(`/api/timeline?mode=${state.timelineMode}`);
      state.timelineData = data;
      renderTimeline(data);
    } catch (err) {
      console.error('Timeline:', err);
    } finally {
      el.timelineLoader.classList.add('hidden');
    }
  }

  function buildYearQuickJump(periods) {
    const years = [];
    const seen = new Set();
    for (const p of periods) {
      const y = (p.period || '').slice(0, 4);
      if (/^\d{4}$/.test(y) && !seen.has(y)) {
        seen.add(y);
        years.push(y);
      }
    }

    el.timelineYearBar.innerHTML = '';
    if (years.length <= 1) {
      el.timelineYearBar.classList.add('hidden');
      return;
    }

    el.timelineYearBar.classList.remove('hidden');
    years.forEach((yr, idx) => {
      const pill = document.createElement('button');
      pill.className = `timeline-year-pill${idx === 0 ? ' active' : ''}`;
      pill.textContent = yr;
      pill.addEventListener('click', () => {
        el.timelineYearBar.querySelectorAll('.timeline-year-pill').forEach(b => b.classList.remove('active'));
        pill.classList.add('active');
        const target = el.timelineContent.querySelector(`[data-year="${yr}"]`);
        if (!target) return;
        // Expand wrapper/group if collapsed so user immediately sees photos
        if (target.classList.contains('month-collapsed')) {
          target.classList.remove('month-collapsed');
        }
        const firstGroup = target.classList.contains('timeline-group')
          ? target
          : target.querySelector('.timeline-group');
        if (firstGroup && firstGroup.classList.contains('collapsed')) {
          const g = state.timelineGroups.get(firstGroup.dataset.groupKey);
          if (g) setTimelineGroupCollapsed(g, false);
        }
        const stickyTop = parseInt(getComputedStyle(document.documentElement).getPropertyValue('--timeline-sticky-top'), 10) || 110;
        const yPos = target.getBoundingClientRect().top + window.scrollY - stickyTop + 1;
        window.scrollTo({ top: Math.max(0, yPos), behavior: 'smooth' });
      });
      el.timelineYearBar.appendChild(pill);
    });
  }

  function createTimelineGroupElement(periodObj, mode, labelText, isMonthTopLevel) {
    const key = `${mode}:${periodObj.period}`;
    const section = document.createElement('section');
    section.className = `timeline-group ${isMonthTopLevel ? 'timeline-month-group' : 'timeline-day-group'}`;
    section.dataset.groupKey = key;
    section.dataset.period = periodObj.period;
    section.dataset.year = (periodObj.period || '').slice(0, 4);
    section.setAttribute('aria-expanded', 'true');

    const header = document.createElement('button');
    header.type = 'button';
    header.className = 'timeline-group-header';

    const thumbs = (periodObj.previewThumbs || []).slice(0, 4);
    const previewHtml = thumbs.map(url => `<img class="timeline-preview-thumb" src="${url}" loading="lazy" alt="">`).join('');
    const subParts = [];
    if (periodObj.photos > 0) subParts.push(`${periodObj.photos} ${periodObj.photos === 1 ? 'photo' : 'photos'}`);
    if (periodObj.videos > 0) subParts.push(`${periodObj.videos} ${periodObj.videos === 1 ? 'video' : 'videos'}`);

    header.innerHTML = `
      <div class="timeline-group-left">
        <svg class="timeline-chevron" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"/></svg>
        <div class="timeline-group-titles">
          <span class="timeline-group-label">${labelText}</span>
          <span class="timeline-group-sub">${subParts.join(' · ') || `${periodObj.count} items`}</span>
        </div>
      </div>
      <div class="timeline-group-right">
        <div class="timeline-preview-stack">${previewHtml}</div>
        <span class="timeline-count-badge">${periodObj.count}</span>
      </div>
    `;

    const body = document.createElement('div');
    body.className = 'timeline-group-body';

    const grid = document.createElement('div');
    grid.className = 'gallery';
    const placeholderCount = Math.min(periodObj.count, 12);
    for (let i = 0; i < placeholderCount; i++) {
      const sk = document.createElement('div');
      sk.className = 'gallery-item skeleton';
      grid.appendChild(sk);
    }
    body.appendChild(grid);

    const moreWrap = document.createElement('div');
    moreWrap.className = 'timeline-group-more hidden';
    const moreBtn = document.createElement('button');
    moreBtn.type = 'button';
    moreBtn.className = 'btn-chip';
    moreWrap.appendChild(moreBtn);
    body.appendChild(moreWrap);

    section.appendChild(header);
    section.appendChild(body);

    const groupState = {
      key,
      period: periodObj.period,
      mode,
      total: periodObj.count,
      loaded: false,
      loading: false,
      page: 1,
      hasMore: false,
      items: [],
      el: section,
      gridEl: grid,
      moreWrapEl: moreWrap,
      moreBtnEl: moreBtn,
    };
    state.timelineGroups.set(key, groupState);

    header.addEventListener('click', () => {
      const willCollapse = !section.classList.contains('collapsed');
      setTimelineGroupCollapsed(groupState, willCollapse);
      updateCollapseAllButtonUI();
    });

    moreBtn.addEventListener('click', () => {
      loadTimelineGroupMedia(groupState, true);
    });

    timelineGroupObserver.observe(section);
    return section;
  }

  function setTimelineGroupCollapsed(group, collapsed) {
    group.el.classList.toggle('collapsed', collapsed);
    group.el.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
    if (!collapsed && !group.loaded && !group.loading) {
      loadTimelineGroupMedia(group);
    }
  }

  function toggleCollapseAllTimeline() {
    const groups = [...state.timelineGroups.values()];
    if (groups.length === 0) return;
    const anyExpanded = groups.some(g => !g.el.classList.contains('collapsed'));
    const nextCollapsed = anyExpanded;

    // Ensure month wrappers in Day mode remain open so collapsed Day rows are visible
    el.timelineContent.querySelectorAll('.timeline-month-wrapper').forEach(w => {
      w.classList.remove('month-collapsed');
      const btn = w.querySelector('.timeline-month-banner');
      if (btn) btn.setAttribute('aria-expanded', 'true');
    });

    for (const group of groups) {
      group.el.classList.toggle('collapsed', nextCollapsed);
      group.el.setAttribute('aria-expanded', nextCollapsed ? 'false' : 'true');
    }

    if (!nextCollapsed) {
      // Re-trigger observer so currently visible groups populate immediately
      for (const group of groups) {
        timelineGroupObserver.unobserve(group.el);
        timelineGroupObserver.observe(group.el);
      }
    }
    state.timelineAllCollapsed = nextCollapsed;
    updateCollapseAllButtonUI();
  }

  function updateCollapseAllButtonUI() {
    const groups = [...state.timelineGroups.values()];
    const allCollapsed = groups.length > 0 && groups.every(g => g.el.classList.contains('collapsed'));
    state.timelineAllCollapsed = allCollapsed;
    const span = el.timelineCollapseAllBtn.querySelector('span');
    const svg = el.timelineCollapseAllBtn.querySelector('svg');
    if (span) span.textContent = allCollapsed ? 'Expand All' : 'Collapse All';
    if (svg) svg.style.transform = allCollapsed ? 'rotate(-90deg)' : '';
  }

  function renderTimeline(data) {
    el.timelineContent.innerHTML = '';
    const periods = data.periods || [];
    buildYearQuickJump(periods);

    const fragment = document.createDocumentFragment();

    if (data.mode === 'month') {
      periods.forEach(period => {
        fragment.appendChild(createTimelineGroupElement(period, 'month', fmtMonthLabel(period.period), true));
      });
    } else if (data.mode === 'day') {
      const byMonth = new Map();
      periods.forEach(period => {
        const month = period.period.slice(0, 7);
        if (!byMonth.has(month)) byMonth.set(month, []);
        byMonth.get(month).push(period);
      });

      for (const [month, days] of byMonth.entries()) {
        const wrapper = document.createElement('div');
        wrapper.className = 'timeline-month-wrapper';
        wrapper.dataset.year = month.slice(0, 4);

        const totalInMonth = days.reduce((sum, d) => sum + d.count, 0);
        const banner = document.createElement('button');
        banner.type = 'button';
        banner.className = 'timeline-month-banner';
        banner.setAttribute('aria-expanded', 'true');
        banner.innerHTML = `
          <div class="timeline-group-left">
            <svg class="timeline-chevron" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"/></svg>
            <span class="timeline-group-label">${fmtMonthLabel(month)}</span>
          </div>
          <span class="timeline-count-badge">${days.length} ${days.length === 1 ? 'day' : 'days'} · ${totalInMonth}</span>
        `;

        const daysContainer = document.createElement('div');
        daysContainer.className = 'timeline-month-days';
        days.forEach(day => {
          daysContainer.appendChild(createTimelineGroupElement(day, 'day', fmtDayLabel(day.period), false));
        });

        banner.addEventListener('click', () => {
          const isCollapsed = wrapper.classList.toggle('month-collapsed');
          banner.setAttribute('aria-expanded', isCollapsed ? 'false' : 'true');
        });

        wrapper.appendChild(banner);
        wrapper.appendChild(daysContainer);
        fragment.appendChild(wrapper);
      }
    }

    el.timelineContent.appendChild(fragment);
    updateCollapseAllButtonUI();
    requestAnimationFrame(() => {
      updateModeIndicator();
      updateStickyOffsets();
    });
  }

  async function loadTimelineGroupMedia(group, isNextPage = false) {
    if (group.loading) return;
    if (group.loaded && !isNextPage) return;

    group.loading = true;
    const limit = 36;
    if (isNextPage) group.moreBtnEl.textContent = 'Loading...';

    try {
      const data = await api(`/api/timeline?mode=${group.mode}&period=${encodeURIComponent(group.period)}&page=${group.page}&limit=${limit}`);
      if (!isNextPage) {
        group.gridEl.innerHTML = '';
        group.items = [];
      }

      appendGalleryItems(
        data.items || [],
        group.gridEl,
        group.items,
        (idx) => openLightbox(idx, group.items)
      );

      group.loaded = true;
      group.total = data.total ?? group.total;
      group.hasMore = Boolean(data.hasMore);
      group.page++;

      const remaining = Math.max(0, group.total - group.items.length);
      if (group.hasMore && remaining > 0) {
        group.moreWrapEl.classList.remove('hidden');
        group.moreBtnEl.textContent = `Show more (${remaining} remaining)`;
      } else {
        group.moreWrapEl.classList.add('hidden');
      }
    } catch (err) {
      console.error('Timeline group:', err);
      if (isNextPage) group.moreBtnEl.textContent = 'Retry';
    } finally {
      group.loading = false;
    }
  }

  async function loadTimelineContinuous() {
    if (state.continuousLoading || !state.continuousHasMore) return;
    state.continuousLoading = true;
    el.timelineLoader.classList.remove('hidden');

    try {
      const data = await api(`/api/timeline?mode=continuous&page=${state.continuousPage}&limit=60`);
      if (data.items && data.items.length > 0) {
        renderContinuousItems(data.items);
        state.continuousHasMore = data.hasMore;
        state.continuousPage++;
      } else {
        state.continuousHasMore = false;
      }
    } catch (err) {
      console.error('Continuous:', err);
    } finally {
      state.continuousLoading = false;
      el.timelineLoader.classList.toggle('hidden', !state.continuousHasMore);
    }
  }

  function renderContinuousItems(items) {
    const fragment = document.createDocumentFragment();
    const headers = el.timelineContent.querySelectorAll('.timeline-continuous-header');
    const lastDateHeader = headers.length ? headers[headers.length - 1] : null;
    let lastDate = lastDateHeader ? lastDateHeader.dataset.date : null;
    const grids = el.timelineContent.querySelectorAll('.gallery');
    let currentGrid = grids.length ? grids[grids.length - 1] : null;

    items.forEach(item => {
      state.continuousItems.push(item);
      const itemDate = item.date ? item.date.substring(0, 10) : 'Unknown';

      if (itemDate !== lastDate) {
        const header = document.createElement('div');
        header.className = 'timeline-continuous-header';
        header.dataset.date = itemDate;
        header.textContent = itemDate !== 'Unknown' ? fmtFullDate(itemDate) : 'Unknown Date';
        fragment.appendChild(header);

        currentGrid = document.createElement('div');
        currentGrid.className = 'gallery';
        fragment.appendChild(currentGrid);
        lastDate = itemDate;
      }

      const idx = state.continuousItems.length - 1;
      const galleryItem = createGalleryItem(item, idx, (i) => openLightbox(i, state.continuousItems));
      if (currentGrid) currentGrid.appendChild(galleryItem);
    });

    el.timelineContent.appendChild(fragment);
    observeImages(el.timelineContent);
  }

  // ═══════════════════════════════════════════
  // PLACES VIEW (Explorable Google Map)
  // ═══════════════════════════════════════════
  function setupPlacesView() {
    el.placesDrawerClose.addEventListener('click', closePlacesDrawer);
    el.placesFitBtn.addEventListener('click', fitMapToAllPoints);
    el.placesBrowseViewBtn.addEventListener('click', openInViewDrawer);
    el.placesDrawerMoreBtn.addEventListener('click', loadMoreDrawerPhotos);

    el.mapLayerSwitcher.querySelectorAll('.map-layer-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        const layer = btn.dataset.layer;
        if (layer === state.activeMapLayer) return;
        el.mapLayerSwitcher.querySelectorAll('.map-layer-btn').forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        setMapLayer(layer);
      });
    });
  }

  let placesLoadPromise = null;

  async function loadPlaces() {
    if (state.placesLoaded) {
      if (state.leafletMap) {
        requestAnimationFrame(() => state.leafletMap.invalidateSize());
        setTimeout(() => state.leafletMap && state.leafletMap.invalidateSize(), 120);
      }
      return;
    }
    if (placesLoadPromise) return placesLoadPromise;

    placesLoadPromise = (async () => {
      try {
        const data = await api('/api/locations');
        state.placePoints = data.points || [];
        state.placesLoaded = true;

        if (state.placePoints.length === 0) {
          el.placesMapWrap.classList.add('hidden');
          el.placesEmpty.classList.remove('hidden');
          return;
        }

        el.placesEmpty.classList.add('hidden');
        el.placesMapWrap.classList.remove('hidden');
        el.placesCount.textContent = `${fmtNum(state.placePoints.length)} geotagged photos`;

        await initPlacesMap();
      } catch (err) {
        console.error('Places:', err);
      } finally {
        placesLoadPromise = null;
      }
    })();

    return placesLoadPromise;
  }

  async function initPlacesMap() {
    if (state.config.googleMapsApiKey && !state.googleMap && !state.leafletMap) {
      try {
        await initOfficialGoogleMap(state.config.googleMapsApiKey);
        return;
      } catch (err) {
        console.warn('Official Google Maps SDK unavailable, switching to Google Maps tile layer:', err.message);
      }
    }
    initLeafletGoogleMap();
  }

  function initOfficialGoogleMap(apiKey) {
    return new Promise((resolve, reject) => {
      let settled = false;
      window.gm_authFailure = () => {
        if (!settled) {
          settled = true;
          reject(new Error('Google Maps auth failure'));
        } else {
          // Runtime auth failure: transparently switch to Leaflet + Google tiles
          state.googleMap = null;
          el.placesMap.innerHTML = '';
          initLeafletGoogleMap();
        }
      };

      const startGoogleMap = () => {
        try {
          const bounds = new window.google.maps.LatLngBounds();
          state.placePoints.forEach(p => bounds.extend({ lat: p.lat, lng: p.lng }));

          state.placesMapEngine = 'google';
          state.googleMap = new window.google.maps.Map(el.placesMap, {
            center: bounds.getCenter(),
            zoom: 8,
            mapTypeId: state.activeMapLayer,
            disableDefaultUI: false,
            streetViewControl: false,
            fullscreenControl: false,
          });
          state.googleMap.fitBounds(bounds);
          state.googleMap.addListener('idle', scheduleRenderMapClusters);
          settled = true;
          resolve();
        } catch (err) {
          reject(err);
        }
      };

      if (window.google && window.google.maps) {
        startGoogleMap();
        return;
      }

      const script = document.createElement('script');
      script.src = `https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(apiKey)}`;
      script.async = true;
      script.onload = startGoogleMap;
      script.onerror = () => reject(new Error('Failed to load Google Maps JS SDK'));
      document.head.appendChild(script);
    });
  }

  function initLeafletGoogleMap() {
    if (state.leafletMap) {
      requestAnimationFrame(() => state.leafletMap.invalidateSize());
      return;
    }

    if (typeof window.L === 'undefined') {
      el.placesCount.textContent = 'Map library failed to load';
      return;
    }

    state.placesMapEngine = 'leaflet';

    const L = window.L;
    const roadmap = L.tileLayer('https://mt{s}.google.com/vt/lyrs=m&x={x}&y={y}&z={z}', {
      subdomains: ['0', '1', '2', '3'],
      maxZoom: 20,
      attribution: '&copy; Google Maps',
    });
    const satellite = L.tileLayer('https://mt{s}.google.com/vt/lyrs=y&x={x}&y={y}&z={z}', {
      subdomains: ['0', '1', '2', '3'],
      maxZoom: 20,
      attribution: '&copy; Google Maps',
    });
    const terrain = L.tileLayer('https://mt{s}.google.com/vt/lyrs=p&x={x}&y={y}&z={z}', {
      subdomains: ['0', '1', '2', '3'],
      maxZoom: 20,
      attribution: '&copy; Google Maps',
    });

    state.googleTileLayers = { roadmap, satellite, terrain };

    const map = L.map(el.placesMap, {
      zoomControl: false,
      layers: [state.googleTileLayers[state.activeMapLayer]],
    });
    L.control.zoom({ position: 'bottomright' }).addTo(map);

    state.placesMarkerLayer = L.layerGroup().addTo(map);
    state.leafletMap = map;

    fitMapToAllPoints();

    map.on('moveend zoomend', scheduleRenderMapClusters);
    requestAnimationFrame(() => {
      map.invalidateSize();
      renderMapClusters();
    });
  }

  function setMapLayer(layer) {
    state.activeMapLayer = layer;
    if (state.placesMapEngine === 'google' && state.googleMap) {
      state.googleMap.setMapTypeId(layer === 'satellite' ? 'hybrid' : layer);
      return;
    }
    if (state.leafletMap && state.googleTileLayers) {
      Object.values(state.googleTileLayers).forEach(tl => {
        if (state.leafletMap.hasLayer(tl)) state.leafletMap.removeLayer(tl);
      });
      state.googleTileLayers[layer].addTo(state.leafletMap);
    }
  }

  function fitMapToAllPoints() {
    if (state.placePoints.length === 0) return;

    if (state.placesMapEngine === 'google' && state.googleMap) {
      const bounds = new window.google.maps.LatLngBounds();
      state.placePoints.forEach(p => bounds.extend({ lat: p.lat, lng: p.lng }));
      state.googleMap.fitBounds(bounds);
      return;
    }

    if (state.leafletMap) {
      const latLngs = state.placePoints.map(p => [p.lat, p.lng]);
      const bounds = window.L.latLngBounds(latLngs);
      state.leafletMap.fitBounds(bounds, { padding: [56, 56], maxZoom: 14 });
    }
  }

  function scheduleRenderMapClusters() {
    if (state.placesClusterTimer) clearTimeout(state.placesClusterTimer);
    state.placesClusterTimer = setTimeout(renderMapClusters, 60);
  }

  function renderMapClusters() {
    if (state.placesMapEngine === 'google' && state.googleMap) {
      renderGoogleSdkClusters();
      return;
    }
    if (!state.leafletMap || !state.placesMarkerLayer) return;

    const L = window.L;
    const map = state.leafletMap;
    const zoom = map.getZoom();
    const viewBounds = map.getBounds();
    const paddedBounds = viewBounds.pad(0.25);

    let inViewCount = 0;
    const cellSize = zoom >= 19 ? 22 : 68;
    const buckets = new Map();

    for (const p of state.placePoints) {
      const ll = L.latLng(p.lat, p.lng);
      if (viewBounds.contains(ll)) inViewCount++;
      if (!paddedBounds.contains(ll)) continue;

      const px = map.latLngToContainerPoint(ll);
      const cellKey = `${Math.floor(px.x / cellSize)}:${Math.floor(px.y / cellSize)}`;

      let bucket = buckets.get(cellKey);
      if (!bucket) {
        bucket = {
          key: cellKey,
          repId: p.id,
          ids: [p.id],
          sumLat: p.lat,
          sumLng: p.lng,
          minLat: p.lat,
          maxLat: p.lat,
          minLng: p.lng,
          maxLng: p.lng,
        };
        buckets.set(cellKey, bucket);
      } else {
        bucket.ids.push(p.id);
        bucket.sumLat += p.lat;
        bucket.sumLng += p.lng;
        if (p.lat < bucket.minLat) bucket.minLat = p.lat;
        if (p.lat > bucket.maxLat) bucket.maxLat = p.lat;
        if (p.lng < bucket.minLng) bucket.minLng = p.lng;
        if (p.lng > bucket.maxLng) bucket.maxLng = p.lng;
      }
    }

    el.placesCount.textContent = `${fmtNum(state.placePoints.length)} geotagged · ${fmtNum(inViewCount)} in view`;

    state.placesMarkerLayer.clearLayers();
    for (const bucket of buckets.values()) {
      const count = bucket.ids.length;
      const lat = bucket.sumLat / count;
      const lng = bucket.sumLng / count;
      const isActive = state.activeClusterKey === bucket.key;

      const html = `
        <div class="map-photo-pin${isActive ? ' active' : ''}">
          <div class="map-photo-pin-card">
            <img src="/api/thumb/${bucket.repId}?p=high" alt="" decoding="async" onload="this.classList.add('loaded')">
          </div>
          ${count > 1 ? `<span class="map-photo-pin-badge">${fmtNum(count)}</span>` : ''}
          <div class="map-photo-pin-tip"></div>
        </div>
      `;

      const icon = L.divIcon({
        html,
        className: 'map-photo-marker',
        iconSize: [54, 62],
        iconAnchor: [27, 60],
      });

      const marker = L.marker([lat, lng], { icon, zIndexOffset: count > 1 ? Math.min(count, 500) : 0 });
      marker.on('click', () => {
        state.activeClusterKey = bucket.key;
        renderMapClusters();
        openPlacesDrawer({
          title: count === 1 ? 'Photo Location' : `${count} Photos Nearby`,
          lat,
          lng,
          ids: bucket.ids,
          bounds: {
            minLat: bucket.minLat,
            maxLat: bucket.maxLat,
            minLng: bucket.minLng,
            maxLng: bucket.maxLng,
          },
        });
      });
      marker.addTo(state.placesMarkerLayer);
    }
  }

  function renderGoogleSdkClusters() {
    const map = state.googleMap;
    if (!map) return;
    const bounds = map.getBounds();
    if (!bounds) return;

    const zoom = map.getZoom() || 8;
    const cellDeg = Math.max(0.0005, 18 / Math.pow(2, zoom));
    const buckets = new Map();
    let inViewCount = 0;

    for (const p of state.placePoints) {
      if (bounds.contains({ lat: p.lat, lng: p.lng })) inViewCount++;
      const key = `${Math.floor(p.lat / cellDeg)}:${Math.floor(p.lng / cellDeg)}`;
      let bucket = buckets.get(key);
      if (!bucket) {
        bucket = {
          key,
          repId: p.id,
          ids: [p.id],
          sumLat: p.lat,
          sumLng: p.lng,
          minLat: p.lat,
          maxLat: p.lat,
          minLng: p.lng,
          maxLng: p.lng,
        };
        buckets.set(key, bucket);
      } else {
        bucket.ids.push(p.id);
        bucket.sumLat += p.lat;
        bucket.sumLng += p.lng;
        if (p.lat < bucket.minLat) bucket.minLat = p.lat;
        if (p.lat > bucket.maxLat) bucket.maxLat = p.lat;
        if (p.lng < bucket.minLng) bucket.minLng = p.lng;
        if (p.lng > bucket.maxLng) bucket.maxLng = p.lng;
      }
    }

    el.placesCount.textContent = `${fmtNum(state.placePoints.length)} geotagged · ${fmtNum(inViewCount)} in view`;

    state.googleMarkers.forEach(m => m.setMap(null));
    state.googleMarkers = [];

    for (const bucket of buckets.values()) {
      const count = bucket.ids.length;
      const lat = bucket.sumLat / count;
      const lng = bucket.sumLng / count;

      const marker = new window.google.maps.Marker({
        position: { lat, lng },
        map,
        label: count > 1 ? { text: String(fmtNum(count)), color: '#fff', fontWeight: '700' } : undefined,
      });
      marker.addListener('click', () => {
        openPlacesDrawer({
          title: count === 1 ? 'Photo Location' : `${count} Photos Nearby`,
          lat,
          lng,
          ids: bucket.ids,
          bounds: {
            minLat: bucket.minLat,
            maxLat: bucket.maxLat,
            minLng: bucket.minLng,
            maxLng: bucket.maxLng,
          },
        });
      });
      state.googleMarkers.push(marker);
    }
  }

  function openInViewDrawer() {
    if (!state.leafletMap && !state.googleMap) return;
    const inViewIds = [];
    let sumLat = 0;
    let sumLng = 0;

    for (const p of state.placePoints) {
      const inside = state.leafletMap
        ? state.leafletMap.getBounds().contains([p.lat, p.lng])
        : state.googleMap.getBounds().contains({ lat: p.lat, lng: p.lng });
      if (inside) {
        inViewIds.push(p.id);
        sumLat += p.lat;
        sumLng += p.lng;
      }
    }

    if (inViewIds.length === 0) {
      openPlacesDrawer({
        title: 'No photos in current view',
        lat: state.leafletMap ? state.leafletMap.getCenter().lat : 0,
        lng: state.leafletMap ? state.leafletMap.getCenter().lng : 0,
        ids: [],
        bounds: null,
      });
      return;
    }

    openPlacesDrawer({
      title: `${inViewIds.length} Photos in View`,
      lat: sumLat / inViewIds.length,
      lng: sumLng / inViewIds.length,
      ids: inViewIds,
      bounds: null,
    });
  }

  async function openPlacesDrawer({ title, lat, lng, ids, bounds }) {
    state.drawerIds = ids;
    state.drawerOffset = 0;
    state.drawerItems = [];

    el.placesDrawerTitle.textContent = title;
    el.placesDrawerSubtitle.textContent = `${lat.toFixed(4)}, ${lng.toFixed(4)}`;
    el.placesDrawerGmapsLink.href = `https://www.google.com/maps?q=${lat.toFixed(6)},${lng.toFixed(6)}`;
    el.placesDrawerGrid.innerHTML = '';
    el.placesDrawer.classList.remove('hidden');

    const canZoomIn =
      bounds &&
      state.leafletMap &&
      (bounds.maxLat - bounds.minLat > 0.0004 || bounds.maxLng - bounds.minLng > 0.0004) &&
      state.leafletMap.getZoom() < 18;

    el.placesDrawerZoomBtn.classList.toggle('hidden', !canZoomIn);
    if (canZoomIn) {
      el.placesDrawerZoomBtn.onclick = () => {
        state.leafletMap.fitBounds(
          [[bounds.minLat, bounds.minLng], [bounds.maxLat, bounds.maxLng]],
          { padding: [60, 60], maxZoom: 17 }
        );
      };
    }

    if (ids.length === 0) {
      el.placesDrawerMore.classList.add('hidden');
      return;
    }

    await loadMoreDrawerPhotos();
  }

  async function loadMoreDrawerPhotos() {
    const batchIds = state.drawerIds.slice(state.drawerOffset, state.drawerOffset + 60);
    if (batchIds.length === 0) {
      el.placesDrawerMore.classList.add('hidden');
      return;
    }

    el.placesDrawerMoreBtn.textContent = 'Loading...';
    try {
      const data = await api('/api/media/batch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ids: batchIds }),
      });

      appendGalleryItems(
        data.items || [],
        el.placesDrawerGrid,
        state.drawerItems,
        (idx) => openLightbox(idx, state.drawerItems)
      );

      state.drawerOffset += batchIds.length;
      const remaining = state.drawerIds.length - state.drawerOffset;
      if (remaining > 0) {
        el.placesDrawerMore.classList.remove('hidden');
        el.placesDrawerMoreBtn.textContent = `Load more (${remaining} remaining)`;
      } else {
        el.placesDrawerMore.classList.add('hidden');
      }
    } catch (err) {
      console.error('Places drawer:', err);
      el.placesDrawerMoreBtn.textContent = 'Retry';
    }
  }

  function closePlacesDrawer() {
    el.placesDrawer.classList.add('hidden');
    state.activeClusterKey = null;
    if (state.leafletMap) renderMapClusters();
  }

  async function focusMapAt(lat, lng, mediaId) {
    switchTab('places');
    await loadPlaces();
    if (state.leafletMap) {
      state.leafletMap.setView([lat, lng], 16);
      setTimeout(() => renderMapClusters(), 200);
    } else if (state.googleMap) {
      state.googleMap.setCenter({ lat, lng });
      state.googleMap.setZoom(16);
    }
    if (mediaId) {
      openPlacesDrawer({
        title: 'Photo Location',
        lat,
        lng,
        ids: [mediaId],
        bounds: null,
      });
    }
  }

  // ═══════════════════════════════════════════
  // AI STATUS POLLING
  // ═══════════════════════════════════════════
  async function pollAiStatus() {
    try {
      const status = await api('/api/ai/status');
      state.aiStatus = status;

      if (status.running && status.progress < 100) {
        el.aiProgressBar.classList.remove('hidden');
        el.aiProgressFill.style.width = `${status.progress}%`;
        el.aiStatusPill.classList.remove('hidden');
        el.aiStatusPill.classList.add('indexing');
        el.aiStatusText.textContent = `Faces ${status.progress}%`;
      } else if (status.running) {
        el.aiProgressBar.classList.add('hidden');
        el.aiStatusPill.classList.remove('hidden', 'indexing');
        el.aiStatusText.textContent = `${fmtNum(status.peopleCount || 0)} people`;
      } else {
        el.aiProgressBar.classList.add('hidden');
        el.aiStatusPill.classList.add('hidden');
      }
    } catch (_) {}

    setTimeout(pollAiStatus, 10000);
  }

  // ═══════════════════════════════════════════
  // HELPERS
  // ═══════════════════════════════════════════
  function fmtNum(n) {
    if (n >= 1000) return (n / 1000).toFixed(1).replace(/\.0$/, '') + 'k';
    return String(n);
  }

  function fmtDate(str) {
    try { return new Date(str).toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' }); }
    catch (_) { return str; }
  }

  function fmtFullDate(str) {
    try { return new Date(str + 'T00:00:00').toLocaleDateString('en-US', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' }); }
    catch (_) { return str; }
  }

  function fmtMonthLabel(ym) {
    try {
      const [y, m] = ym.split('-');
      return new Date(y, m - 1).toLocaleDateString('en-US', { year: 'numeric', month: 'long' });
    } catch (_) { return ym; }
  }

  function fmtDayLabel(ymd) {
    try { return new Date(ymd + 'T00:00:00').toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' }); }
    catch (_) { return ymd; }
  }

  window.Gallery = { triggerScan };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
