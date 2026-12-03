import {
  settings,
  state,
  loadSettings,
  saveSettings,
  onSettingsChange,
} from './state.js';
import * as api from './api.js';
import { configurePrefetchProfile, observeImages } from './image-loader.js';
import {
  appendGalleryItems,
  createGalleryItem,
  clearSelection,
  setSelectionMode,
  syncSelectionUI,
  syncFavoriteUI,
  showToast,
  fmtNum,
  fmtDate,
  fmtFullDate,
  fmtMonthLabel,
  fmtDayLabel,
} from './grid.js';
import { initLightbox, openLightbox } from './lightbox.js';
import { initPlacesView, loadPlaces, reloadPlaces, focusMapAt, showSubsetOnMap, startPinEdit, setMapLayer, invalidatePlacesMap } from './places.js';
import { initSettingsModal, openSettings } from './settings.js';
import { initStatsView, loadStatsDashboard } from './stats.js';
import {
  initCleanupModule,
  initUploader,
  applySidebarHiddenEntryVisibility,
  refreshHiddenStatus,
  loadTrashView,
  loadDuplicatesView,
  loadClutterView,
  loadHiddenView,
  trashItemsWithUndo,
  restoreTrashIds,
  purgeTrashIdsWithConfirm,
  hideOrUnhideItems,
  openMetadataModal,
  quickRotateMediaItems,
  openShareModal,
} from './cleanup.js';

const $ = (id) => document.getElementById(id);

const el = {
  sidebar: $('app-sidebar'),
  sidebarCollapseBtn: $('sidebar-collapse-btn'),
  sidebarSettingsBtn: $('sidebar-settings-btn'),
  headerSettingsBtn: $('header-settings-btn'),
  header: $('app-header'),
  statsBadge: $('stats-badge'),
  sidebarStorage: $('sidebar-storage'),
  sidebarAiDot: $('sidebar-ai-dot'),
  sidebarAiTitle: $('sidebar-ai-title'),
  sidebarAiPct: $('sidebar-ai-pct'),
  sidebarAiFill: $('sidebar-ai-fill'),
  aiProgressBar: $('ai-progress-bar'),
  aiProgressFill: $('ai-progress-fill'),
  aiStatusPill: $('ai-status-pill'),
  aiStatusText: $('ai-status-text'),

  searchInput: $('search-input'),
  searchClearBtn: $('search-clear-btn'),
  filterFavBtn: $('filter-fav-btn'),
  filterGeoBtn: $('filter-geo-btn'),
  filterArchivedBtn: $('filter-archived-btn'),
  searchResultsBadge: $('search-results-badge'),
  selectModeBtn: $('select-mode-btn'),
  scanBtn: $('scan-btn'),
  scanOverlay: $('scan-overlay'),

  memoriesStrip: $('memories-strip'),
  memoriesToggleBtn: $('memories-toggle-btn'),
  memoriesSubtitle: $('memories-subtitle'),
  memoriesCards: $('memories-cards'),

  gallery: $('gallery'),
  loader: $('loader'),
  emptyState: $('empty-state'),
  emptyScanBtn: $('empty-scan-btn'),

  timelineViewHeader: document.querySelector('#view-timeline .timeline-view-header'),
  timelineCollapseAllBtn: $('timeline-collapse-all-btn'),
  timelineModeSlider: $('timeline-mode-slider'),
  modeIndicator: $('mode-indicator'),
  timelineYearBar: $('timeline-year-bar'),
  timelineContent: $('timeline-content'),
  timelineLoader: $('timeline-loader'),

  peopleView: $('view-people'),
  peopleGrid: $('people-grid'),
  peopleCount: $('people-count'),
  peopleFilterBar: $('people-filter-bar'),
  peopleGroupToggle: $('people-group-toggle'),
  peopleEmpty: $('people-empty'),
  peopleEmptySub: $('people-empty-sub'),
  personDetail: $('person-detail'),
  personBackBtn: $('person-back-btn'),
  personDetailName: $('person-detail-name'),
  personDetailBadges: $('person-detail-badges'),
  personDetailEditBtn: $('person-detail-edit-btn'),
  personDetailCount: $('person-detail-count'),
  personDetailGrid: $('person-detail-grid'),
  personDetailLoader: $('person-detail-loader'),
  peopleMergeOpenBtn: $('people-merge-open-btn'),
  personDetailMergeBtn: $('person-detail-merge-btn'),
  mergeSourceSelect: $('merge-source-select'),
  mergeTargetSelect: $('merge-target-select'),
  mergeConfirmBtn: $('merge-confirm-btn'),
  personMetaModal: $('person-meta-modal'),
  personMetaForm: $('person-meta-form'),
  personMetaName: $('person-meta-name'),
  personMetaCategory: $('person-meta-category'),
  personMetaRelation: $('person-meta-relation'),
  personCatChips: $('person-cat-chips'),
  personRelChips: $('person-rel-chips'),
  personMetaClearBtn: $('person-meta-clear-btn'),

  favoritesGrid: $('favorites-grid'),
  favoritesCount: $('favorites-count'),
  favoritesLoader: $('favorites-loader'),
  favoritesEmpty: $('favorites-empty'),

  albumsMain: $('albums-main'),
  albumsSuggestionsStrip: $('albums-suggestions-strip'),
  albumsSuggestionsSub: $('albums-suggestions-sub'),
  albumsSuggestionsCards: $('albums-suggestions-cards'),
  albumsGrid: $('albums-grid'),
  albumsCount: $('albums-count'),
  albumsEmpty: $('albums-empty'),
  newAlbumBtn: $('new-album-btn'),
  emptyNewAlbumBtn: $('empty-new-album-btn'),
  albumDetail: $('album-detail'),
  albumBackBtn: $('album-back-btn'),
  albumDetailName: $('album-detail-name'),
  albumDetailCount: $('album-detail-count'),
  albumShareBtn: $('album-share-btn'),
  albumDeleteBtn: $('album-delete-btn'),
  albumDetailGrid: $('album-detail-grid'),
  albumDetailEmpty: $('album-detail-empty'),
  albumDetailLoader: $('album-detail-loader'),
  albumCreateForm: $('album-create-form'),
  albumNameInput: $('album-name-input'),
  albumDescInput: $('album-desc-input'),
  albumPickerList: $('album-picker-list'),

  batchSelectAllBtn: $('batch-select-all-btn'),
  batchFavBtn: $('batch-fav-btn'),
  batchAlbumBtn: $('batch-album-btn'),
  batchRemoveAlbumBtn: $('batch-remove-album-btn'),
  batchEditMetaBtn: $('batch-edit-meta-btn'),
  batchShareBtn: $('batch-share-btn'),
  batchHideBtn: $('batch-hide-btn'),
  batchUnhideBtn: $('batch-unhide-btn'),
  batchMapBtn: $('batch-map-btn'),
  batchDownloadBtn: $('batch-download-btn'),
  batchTrashBtn: $('batch-trash-btn'),
  batchRestoreBtn: $('batch-restore-btn'),
  batchPurgeBtn: $('batch-purge-btn'),
  batchCancelBtn: $('batch-cancel-btn'),

  tabMore: $('tab-more'),
  mobileMoreSheet: $('mobile-more-sheet'),
  moreSheetBackdrop: $('more-sheet-backdrop'),
  mobMoreSettingsBtn: $('mob-more-settings-btn'),

  quickScrubber: $('quick-scrubber'),
  quickScrubberPill: $('quick-scrubber-pill'),
  quickScrubberTrack: $('quick-scrubber-track'),
  quickScrubberThumb: $('quick-scrubber-thumb'),
};

let albumPickerPendingItems = [];
let searchDebounceTimer = null;

function reloadActiveLibraryViews() {
  state.timeline.data = null;
  state.photos.page = 1;
  state.photos.hasMore = true;
  state.photos.items = [];
  if (el.gallery) el.gallery.innerHTML = '';
  if (state.activeTab === 'photos') {
    updateMemoriesVisibility();
    loadPhotos();
  }
  if (state.activeTab === 'favorites' || state.favorites.loaded) {
    resetAndLoadFavorites();
  }
  if (state.albums.detail) {
    openAlbumDetail(state.albums.detail.album);
  } else if (state.activeTab === 'albums') {
    loadAlbums();
  }
  if (state.activeTab === 'people') {
    state.people.detail ? openPersonDetail(state.people.detail) : loadPeople();
  }
  if (state.activeTab === 'timeline') {
    loadTimeline();
  }
  if (state.places.loaded) {
    reloadPlaces();
  }
  if (state.activeTab === 'duplicates') {
    loadDuplicatesView(true);
  } else if (state.activeTab === 'clutter') {
    loadClutterView(true);
  } else if (state.activeTab === 'trash') {
    loadTrashView(true);
  } else if (state.activeTab === 'hidden') {
    loadHiddenView(true);
  }
}

// ═══════════════════════════════════════════
// BOOTSTRAP
// ═══════════════════════════════════════════
function init() {
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  }

  loadSettings();
  configurePrefetchProfile(settings.prefetchProfile);
  applySidebarHiddenEntryVisibility();
  state.timeline.mode = settings.defaultTimelineMode || 'month';
  syncTimelineModeButtons();

  onSettingsChange((next, changed) => {
    if ('prefetchProfile' in changed) configurePrefetchProfile(next.prefetchProfile);
    if ('defaultMapLayer' in changed) setMapLayer(next.defaultMapLayer);
    if ('hideSidebarHiddenEntry' in changed) applySidebarHiddenEntryVisibility();
  });

  setupNavigation();
  setupModals();
  setupSearchAndFilters();
  setupMemoriesStrip();
  setupInfiniteScrolls();
  setupBatchActions();
  setupTimeline();
  setupPeopleView();
  setupAlbumsView();
  setupMobileAutoHideHeader();
  setupQuickScrubber();

  initPlacesView();
  initStatsView({
    onTriggerScan: triggerScan,
    onSwitchTab: (tab) => switchTab(tab),
    onOpenPerson: (pid) => {
      const p = state.people.list.find((x) => x.id === pid) || { id: pid };
      switchTab('people');
      openPersonDetail(p);
    },
  });
  initSettingsModal({
    onTriggerScan: triggerScan,
    onRefreshStatus: async () => {
      await Promise.all([refreshStats(), refreshAiStatus(), refreshHiddenStatus()]);
    },
  });

  initUploader();
  initCleanupModule({
    onOpenLightbox: (idx, list) => openLightbox(idx, list),
    onRefreshStats: () => refreshStats(),
    onMediaRestored: () => {
      refreshStats();
      reloadActiveLibraryViews();
    },
    onSwitchTab: (tab) => switchTab(tab),
  });

  initLightbox({
    onOpenAlbumPicker: (items) => openAlbumModal(items),
    onJumpToPlace: (lat, lng, mediaId) => {
      switchTab('places');
      focusMapAt(lat, lng, mediaId);
    },
    onEditPlacePin: (item) => {
      switchTab('places');
      startPinEdit(item);
    },
    onLocationChanged: () => reloadPlaces(),
    onJumpToPerson: (personId, personName) => {
      switchTab('people');
      openPersonDetail({ id: personId, name: personName });
    },
    onTrash: async (item) => {
      await trashItemsWithUndo([item]);
    },
    onHideToggle: async (item, hide) => {
      const ok = await hideOrUnhideItems([item], hide);
      if (!ok && state.activeTab === 'hidden') {
        document.getElementById('lightbox-close')?.click();
      }
      return ok;
    },
    onShare: (item) => openShareModal({ shareType: 'single', mediaIds: [item.id], title: item.name }),
    onRotate: (item, deg) => quickRotateMediaItems([item], deg),
    onEditMetadata: (items) => openMetadataModal(items),
    onNearEnd: (items) => {
      if (items === state.photos.items && state.photos.hasMore) loadPhotos();
      else if (items === state.favorites.items && state.favorites.hasMore) loadFavorites();
      else if (items === state.trash.items && state.trash.hasMore) loadTrashView(false);
      else if (items === state.hidden.items && state.hidden.hasMore) loadHiddenView(false);
    },
  });

  loadConfig();
  refreshHiddenStatus();
  refreshStats();
  refreshAiStatus();
  setInterval(refreshAiStatus, 10000);

  const validTabs = ['photos', 'timeline', 'people', 'places', 'favorites', 'albums', 'duplicates', 'clutter', 'hidden', 'trash', 'stats'];
  const startTab = validTabs.includes(settings.defaultView) ? settings.defaultView : 'photos';

  loadMemories();
  if (startTab === 'photos') {
    loadPhotos();
  } else {
    switchTab(startTab);
  }
}

async function loadConfig() {
  try {
    state.config = await api.fetchConfig();
    state.hidden.hasPin = Boolean(state.config.hasHiddenPin);
  } catch (_) {}
}

// ═══════════════════════════════════════════
// STATS & AI DAEMON STATUS
// ═══════════════════════════════════════════
async function refreshStats() {
  try {
    const stats = await api.fetchStats();
    state.stats = stats;

    if (stats.total === 0) {
      el.statsBadge.textContent = 'Scanning...';
      setTimeout(pollForInitialMedia, 3000);
    } else {
      const parts = [];
      if (stats.photos > 0) parts.push(`${fmtNum(stats.photos)} photos`);
      if (stats.videos > 0) parts.push(`${fmtNum(stats.videos)} videos`);
      el.statsBadge.textContent = `${parts.join(' · ')} · ${stats.totalSizeHuman}`;
      if (el.sidebarStorage) el.sidebarStorage.textContent = `${parts.join(' · ')} · ${stats.totalSizeHuman}`;
    }

    const setBadge = (id, val) => {
      const node = $(id);
      if (node) node.textContent = val > 0 ? fmtNum(val) : '';
    };
    setBadge('nav-count-photos', stats.total);
    setBadge('nav-count-people', stats.peopleCount);
    setBadge('nav-count-places', (stats.locationCount || 0) + (stats.predictedLocationCount || 0));
    setBadge('nav-count-favorites', stats.favoritesCount);
    setBadge('nav-count-albums', stats.albumsCount);
    setBadge('nav-count-duplicates', stats.duplicateGroupsCount);
    setBadge('nav-count-clutter', stats.clutterPendingCount);
    setBadge('nav-count-trash', stats.trashCount);
    const hiddenBadge = $('nav-count-hidden');
    if (hiddenBadge) {
      hiddenBadge.textContent = stats.hiddenCount !== null && stats.hiddenCount !== undefined && stats.hiddenCount > 0 ? fmtNum(stats.hiddenCount) : '';
    }
    setBadge('mob-count-albums', stats.albumsCount);
    setBadge('mob-count-favorites', stats.favoritesCount);
    setBadge('mob-count-duplicates', stats.duplicateGroupsCount);
    setBadge('mob-count-clutter', stats.clutterPendingCount);
    setBadge('mob-count-trash', stats.trashCount);
  } catch (_) {}
}

async function pollForInitialMedia() {
  try {
    const stats = await api.fetchStats();
    if (stats.total > 0) {
      await refreshStats();
      resetAndLoadPhotos();
      return;
    }
  } catch (_) {}
  setTimeout(pollForInitialMedia, 3000);
}

async function refreshAiStatus() {
  try {
    const status = await api.fetchAiStatus();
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

    if (el.sidebarAiTitle) {
      const workerCount = status.workers
        ? Object.values(status.workers).filter((w) => w.running).length
        : (status.running ? 1 : 0);
      el.sidebarAiDot?.classList.toggle('indexing', Boolean(status.running && status.progress < 100));
      el.sidebarAiDot?.classList.toggle('ready', Boolean(status.running && status.progress >= 100));
      el.sidebarAiTitle.textContent = status.running
        ? (status.workers ? `AI Daemons (${workerCount}/5)` : 'Face Indexer')
        : 'Indexer Paused';
      el.sidebarAiPct.textContent = `${status.progress || 0}%`;
      el.sidebarAiFill.style.width = `${status.progress || 0}%`;
    }
  } catch (_) {}
}

// ═══════════════════════════════════════════
// NAVIGATION & SIDEBAR
// ═══════════════════════════════════════════
function setupNavigation() {
  document.querySelectorAll('#app-sidebar .nav-item[data-tab], #tab-bar .tab[data-tab]').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  });

  document.querySelectorAll('#mobile-more-sheet .more-sheet-item[data-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      el.mobileMoreSheet?.classList.add('hidden');
      switchTab(btn.dataset.tab);
    });
  });

  el.tabMore?.addEventListener('click', () => {
    el.mobileMoreSheet?.classList.toggle('hidden');
  });
  el.moreSheetBackdrop?.addEventListener('click', () => {
    el.mobileMoreSheet?.classList.add('hidden');
  });
  el.mobMoreSettingsBtn?.addEventListener('click', () => {
    el.mobileMoreSheet?.classList.add('hidden');
    openSettings();
  });

  el.sidebarCollapseBtn?.addEventListener('click', () => {
    saveSettings({ sidebarCollapsed: !settings.sidebarCollapsed });
    setTimeout(() => {
      if (state.activeTab === 'places') invalidatePlacesMap();
    }, 240);
  });

  el.sidebarSettingsBtn?.addEventListener('click', () => openSettings());
  el.headerSettingsBtn?.addEventListener('click', () => openSettings());
  el.scanBtn?.addEventListener('click', triggerScan);
  el.emptyScanBtn?.addEventListener('click', triggerScan);
}

export function switchTab(tabName) {
  el.mobileMoreSheet?.classList.add('hidden');
  const lb = document.getElementById('lightbox');
  if (lb && !lb.classList.contains('hidden')) {
    document.getElementById('lightbox-close')?.click();
  }

  if (state.activeTab === tabName) {
    if (tabName === 'people' && !el.personDetail.classList.contains('hidden')) {
      closePeopleDetail();
    } else if (tabName === 'albums' && !el.albumDetail.classList.contains('hidden')) {
      closeAlbumDetail();
    } else if (tabName === 'places') {
      document.getElementById('places-drawer-close')?.click();
    } else {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
    return;
  }

  const prevTab = state.activeTab;
  if (
    prevTab === 'hidden' &&
    tabName !== 'hidden' &&
    state.hidden.unlocked &&
    String(state.config?.appSettings?.hidden_auto_lock_minutes || '') === '0'
  ) {
    api.lockHidden().then(() => refreshHiddenStatus()).catch(() => {});
  }

  state.activeTab = tabName;
  el.header?.classList.remove('header-hidden');
  updateStickyOffsets();

  document.querySelectorAll('#app-sidebar .nav-item[data-tab]').forEach((n) => {
    n.classList.toggle('active', n.dataset.tab === tabName);
  });
  document.querySelectorAll('#tab-bar .tab[data-tab]').forEach((t) => {
    t.classList.toggle('active', t.dataset.tab === tabName);
  });
  const inMoreTabs = ['albums', 'favorites', 'duplicates', 'clutter', 'hidden', 'trash', 'stats'].includes(tabName);
  el.tabMore?.classList.toggle('active', inMoreTabs);
  document.querySelectorAll('#mobile-more-sheet .more-sheet-item[data-tab]').forEach((m) => {
    m.classList.toggle('active', m.dataset.tab === tabName);
  });

  document.querySelectorAll('.view').forEach((v) => {
    v.classList.toggle('active', v.dataset.view === tabName);
  });

  window.scrollTo(0, 0);
  syncSelectionUI();
  updateQuickScrubber();

  if (tabName === 'photos' && state.photos.items.length === 0 && !state.photos.loading) {
    loadPhotos();
  } else if (tabName === 'people') {
    loadPeople();
  } else if (tabName === 'timeline') {
    if (!state.timeline.data && state.timeline.continuousItems.length === 0) {
      loadTimeline();
    } else {
      requestAnimationFrame(() => {
        updateModeIndicator();
        updateStickyOffsets();
      });
    }
  } else if (tabName === 'places') {
    loadPlaces();
  } else if (tabName === 'favorites') {
    resetAndLoadFavorites();
  } else if (tabName === 'albums') {
    loadAlbums();
  } else if (tabName === 'duplicates') {
    loadDuplicatesView(true);
  } else if (tabName === 'clutter') {
    loadClutterView(true);
  } else if (tabName === 'hidden') {
    loadHiddenView(true);
  } else if (tabName === 'trash') {
    loadTrashView(true);
  } else if (tabName === 'stats') {
    loadStatsDashboard();
  }
}

function setupMobileAutoHideHeader() {
  let lastY = window.scrollY;
  let ticking = false;

  if (typeof ResizeObserver !== 'undefined' && el.header) {
    new ResizeObserver(() => updateStickyOffsets()).observe(el.header);
  }

  window.addEventListener(
    'scroll',
    () => {
      if (ticking) return;
      ticking = true;
      requestAnimationFrame(() => {
        ticking = false;
        if (
          window.innerWidth >= 1024 ||
          state.activeTab === 'places' ||
          state.selection.active ||
          document.activeElement === el.searchInput
        ) {
          if (el.header?.classList.contains('header-hidden')) {
            el.header.classList.remove('header-hidden');
            updateStickyOffsets();
          }
          lastY = window.scrollY;
          return;
        }
        const y = window.scrollY;
        const delta = y - lastY;
        let changed = false;
        if (y > 110 && delta > 8 && !el.header?.classList.contains('header-hidden')) {
          el.header?.classList.add('header-hidden');
          changed = true;
        } else if ((delta < -6 || y < 40) && el.header?.classList.contains('header-hidden')) {
          el.header?.classList.remove('header-hidden');
          changed = true;
        }
        if (changed) updateStickyOffsets();
        lastY = y;
      });
    },
    { passive: true }
  );
}

// ═══════════════════════════════════════════
// MODALS & SCAN
// ═══════════════════════════════════════════
function setupModals() {
  document.querySelectorAll('[data-close-modal]').forEach((trigger) => {
    trigger.addEventListener('click', () => {
      document.getElementById(trigger.dataset.closeModal)?.classList.add('hidden');
    });
  });

  document.addEventListener('keydown', (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      if (state.activeTab !== 'photos') switchTab('photos');
      el.searchInput?.focus();
      el.searchInput?.select();
      return;
    }
    if (e.key === 'Escape') {
      if (el.mobileMoreSheet && !el.mobileMoreSheet.classList.contains('hidden')) {
        el.mobileMoreSheet.classList.add('hidden');
        return;
      }
      const openModal = document.querySelector('.modal:not(.hidden)');
      if (openModal) {
        openModal.classList.add('hidden');
        return;
      }
      if (state.selection.active) {
        clearSelection();
      }
    }
  });
}

async function triggerScan() {
  el.scanBtn?.classList.add('scanning');
  el.scanOverlay?.classList.remove('hidden');
  try {
    await api.triggerMediaScan();
    const poll = setInterval(async () => {
      try {
        const stats = await api.fetchStats();
        if (!stats.scanInProgress) {
          clearInterval(poll);
          el.scanBtn?.classList.remove('scanning');
          el.scanOverlay?.classList.add('hidden');
          await refreshStats();
          resetAndLoadPhotos();
          showToast('Media scan complete');
        }
      } catch (_) {}
    }, 2000);
  } catch (err) {
    el.scanBtn?.classList.remove('scanning');
    el.scanOverlay?.classList.add('hidden');
    showToast(`Scan failed: ${err.message}`);
  }
}

// ═══════════════════════════════════════════
// PHOTOS, SEARCH & ON THIS DAY MEMORIES
// ═══════════════════════════════════════════
function setupSearchAndFilters() {
  document.querySelectorAll('.filter-tab[data-filter]').forEach((tab) => {
    tab.addEventListener('click', () => {
      const filter = tab.dataset.filter;
      if (filter === state.photos.filter) return;
      document.querySelectorAll('.filter-tab[data-filter]').forEach((t) => t.classList.remove('active'));
      tab.classList.add('active');
      state.photos.filter = filter;
      resetAndLoadPhotos();
    });
  });

  el.filterFavBtn?.addEventListener('click', () => {
    state.photos.favOnly = !state.photos.favOnly;
    el.filterFavBtn.classList.toggle('active', state.photos.favOnly);
    resetAndLoadPhotos();
  });

  el.filterGeoBtn?.addEventListener('click', () => {
    state.photos.geoOnly = !state.photos.geoOnly;
    el.filterGeoBtn.classList.toggle('active', state.photos.geoOnly);
    resetAndLoadPhotos();
  });

  el.filterArchivedBtn?.addEventListener('click', () => {
    state.photos.includeArchived = !state.photos.includeArchived;
    el.filterArchivedBtn.classList.toggle('active', state.photos.includeArchived);
    resetAndLoadPhotos();
  });

  el.searchInput?.addEventListener('input', () => {
    const val = el.searchInput.value;
    el.searchClearBtn?.classList.toggle('hidden', !val);
    clearTimeout(searchDebounceTimer);
    searchDebounceTimer = setTimeout(() => {
      if (state.activeTab !== 'photos') switchTab('photos');
      state.photos.q = val.trim();
      resetAndLoadPhotos();
    }, 220);
  });

  el.searchClearBtn?.addEventListener('click', () => {
    el.searchInput.value = '';
    el.searchClearBtn.classList.add('hidden');
    state.photos.q = '';
    resetAndLoadPhotos();
  });
}

function setupMemoriesStrip() {
  el.memoriesToggleBtn?.addEventListener('click', () => {
    state.memories.collapsed = !state.memories.collapsed;
    el.memoriesStrip.classList.toggle('collapsed', state.memories.collapsed);
  });
}

async function loadMemories() {
  try {
    const data = await api.fetchMemoriesOnThisDay();
    state.memories.loaded = true;
    state.memories.groups = data.groups || [];
    state.memories.items = data.items || [];

    if (state.memories.items.length === 0) {
      el.memoriesStrip?.classList.add('hidden');
      return;
    }

    el.memoriesSubtitle.textContent = `${state.memories.items.length} ${state.memories.items.length === 1 ? 'memory' : 'memories'} from past years`;
    el.memoriesCards.innerHTML = '';

    const frag = document.createDocumentFragment();
    state.memories.items.forEach((item, idx) => {
      const card = document.createElement('button');
      card.type = 'button';
      card.className = 'memory-card';
      const yr = String(item.date || '').slice(0, 4);
      const yrsAgo = yr ? new Date().getFullYear() - parseInt(yr, 10) : 0;
      const agoLabel = yrsAgo === 1 ? '1 year ago' : yrsAgo > 1 ? `${yrsAgo} years ago` : yr;

      card.innerHTML = `
        <img src="${item.thumbUrl}" alt="${item.name}" loading="lazy">
        <div class="memory-card-overlay">
          <span class="memory-year-tag">${yr}</span>
          <span class="memory-ago">${agoLabel}</span>
        </div>
      `;
      card.addEventListener('click', () => openLightbox(idx, state.memories.items));
      frag.appendChild(card);
    });

    el.memoriesCards.appendChild(frag);
    updateMemoriesVisibility();
  } catch (_) {}
}

function updateMemoriesVisibility() {
  if (!el.memoriesStrip) return;
  const hasActiveSearch = Boolean(
    state.photos.q || state.photos.favOnly || state.photos.geoOnly || state.photos.includeArchived || state.photos.filter !== 'all'
  );
  const shouldShow = state.memories.items.length > 0 && !hasActiveSearch;
  el.memoriesStrip.classList.toggle('hidden', !shouldShow);
}

async function loadPhotos() {
  if (state.photos.loading || !state.photos.hasMore) return;
  state.photos.loading = true;
  el.loader.classList.remove('hidden');

  try {
    const data = await api.fetchMedia({
      page: state.photos.page,
      limit: 60,
      type: state.photos.filter,
      q: state.photos.q,
      favorite: state.photos.favOnly,
      geotagged: state.photos.geoOnly,
      includeArchived: state.photos.includeArchived,
    });

    const isFiltered = Boolean(
      state.photos.q || state.photos.favOnly || state.photos.geoOnly || state.photos.includeArchived || state.photos.filter !== 'all'
    );
    if (isFiltered) {
      el.searchResultsBadge.textContent = `${fmtNum(data.total)} matches`;
      el.searchResultsBadge.classList.remove('hidden');
    } else {
      el.searchResultsBadge.classList.add('hidden');
    }

    if (data.items.length === 0 && state.photos.page === 1) {
      el.emptyState.classList.remove('hidden');
      el.gallery.classList.add('hidden');
    } else {
      el.emptyState.classList.add('hidden');
      el.gallery.classList.remove('hidden');
      appendGalleryItems(data.items, el.gallery, state.photos.items, {
        onOpen: (idx) => openLightbox(idx, state.photos.items),
      });
      state.photos.hasMore = data.hasMore;
      state.photos.page++;
    }
  } catch (err) {
    console.error('Media:', err);
  } finally {
    state.photos.loading = false;
    el.loader.classList.toggle('hidden', !state.photos.hasMore);
    updateQuickScrubber();
  }
}

function resetAndLoadPhotos() {
  state.photos.page = 1;
  state.photos.hasMore = true;
  state.photos.items = [];
  el.gallery.innerHTML = '';
  updateMemoriesVisibility();
  loadPhotos();
}

function setupInfiniteScrolls() {
  const photosObs = new IntersectionObserver(
    (entries) => {
      if (entries[0].isIntersecting && state.activeTab === 'photos') loadPhotos();
    },
    { rootMargin: '600px' }
  );
  photosObs.observe(el.loader);

  const favObs = new IntersectionObserver(
    (entries) => {
      if (entries[0].isIntersecting && state.activeTab === 'favorites') loadFavorites();
    },
    { rootMargin: '500px' }
  );
  favObs.observe(el.favoritesLoader);

  const albumObs = new IntersectionObserver(
    (entries) => {
      if (
        entries[0].isIntersecting &&
        state.activeTab === 'albums' &&
        !el.albumDetail.classList.contains('hidden')
      ) {
        loadAlbumDetailPage();
      }
    },
    { rootMargin: '500px' }
  );
  albumObs.observe(el.albumDetailLoader);
}

// ═══════════════════════════════════════════
// QUICK TIMELINE SCRUBBER
// ═══════════════════════════════════════════
function setupQuickScrubber() {
  if (!el.quickScrubberTrack) return;

  let scrubbing = false;
  const scrubToClientY = (clientY) => {
    const rect = el.quickScrubberTrack.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (clientY - rect.top) / Math.max(1, rect.height)));
    const maxScroll = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
    window.scrollTo({ top: Math.round(ratio * maxScroll), behavior: 'auto' });
  };

  el.quickScrubberTrack.addEventListener('pointerdown', (e) => {
    scrubbing = true;
    el.quickScrubberTrack.setPointerCapture(e.pointerId);
    scrubToClientY(e.clientY);
  });
  el.quickScrubberTrack.addEventListener('pointermove', (e) => {
    if (scrubbing) scrubToClientY(e.clientY);
  });
  el.quickScrubberTrack.addEventListener('pointerup', () => {
    scrubbing = false;
  });

  window.addEventListener('scroll', () => requestAnimationFrame(updateQuickScrubber), { passive: true });
}

function updateQuickScrubber() {
  if (!el.quickScrubber) return;
  const eligible =
    (state.activeTab === 'photos' || state.activeTab === 'timeline') &&
    document.documentElement.scrollHeight > window.innerHeight * 2;

  el.quickScrubber.classList.toggle('hidden', !eligible);
  if (!eligible) return;

  const maxScroll = Math.max(1, document.documentElement.scrollHeight - window.innerHeight);
  const ratio = Math.max(0, Math.min(1, window.scrollY / maxScroll));
  const trackH = el.quickScrubberTrack.clientHeight || 220;
  const thumbY = Math.round(ratio * Math.max(0, trackH - 36));
  el.quickScrubberThumb.style.transform = `translateY(${thumbY}px)`;

  let label = '';
  if (state.activeTab === 'photos') {
    const items = el.gallery.querySelectorAll('.gallery-item[data-date]');
    for (const node of items) {
      const r = node.getBoundingClientRect();
      if (r.bottom > 120) {
        label = fmtMonthLabel(node.dataset.date.slice(0, 7));
        break;
      }
    }
  } else if (state.activeTab === 'timeline') {
    const groups = el.timelineContent.querySelectorAll('.timeline-group[data-period], .timeline-continuous-header[data-date]');
    for (const node of groups) {
      const r = node.getBoundingClientRect();
      if (r.bottom > 140) {
        const val = node.dataset.period || node.dataset.date || '';
        label = val.length >= 7 ? fmtMonthLabel(val.slice(0, 7)) : val;
        break;
      }
    }
  }

  el.quickScrubberPill.textContent = label || 'Top';
}

// ═══════════════════════════════════════════
// MULTI-SELECT BATCH ACTIONS
// ═══════════════════════════════════════════
function setupBatchActions() {
  el.selectModeBtn?.addEventListener('click', () => {
    setSelectionMode(!state.selection.active);
  });
  el.batchCancelBtn?.addEventListener('click', clearSelection);

  el.batchSelectAllBtn?.addEventListener('click', () => {
    let items = [];
    if (state.activeTab === 'photos') items = state.photos.items;
    else if (state.activeTab === 'favorites') items = state.favorites.items;
    else if (state.activeTab === 'albums' && state.albums.detail) items = state.albums.detail.items;
    else if (state.activeTab === 'people' && state.people.detail) items = state.people.items;
    else if (state.activeTab === 'trash') items = state.trash.items;
    else if (state.activeTab === 'hidden') items = state.hidden.items;

    for (const it of items) {
      state.selection.selectedIds.add(it.id);
      state.selection.selectedMap.set(it.id, it);
    }
    state.selection.active = true;
    syncSelectionUI();
  });

  el.batchFavBtn?.addEventListener('click', async () => {
    const ids = [...state.selection.selectedIds];
    if (ids.length === 0) return;
    const selectedItems = [...state.selection.selectedMap.values()];
    const allFav = selectedItems.every((i) => i.isFavorite);
    const nextState = !allFav;
    try {
      await api.setFavoritesBatch(ids, nextState);
      for (const id of ids) syncFavoriteUI(id, nextState);
      refreshStats();
      showToast(nextState ? `Favorited ${ids.length} items` : `Removed ${ids.length} from favorites`);
      clearSelection();
    } catch (err) {
      showToast(`Action failed: ${err.message}`);
    }
  });

  el.batchAlbumBtn?.addEventListener('click', () => {
    const items = [...state.selection.selectedMap.values()];
    if (items.length === 0) return;
    openAlbumModal(items);
  });

  el.batchRemoveAlbumBtn?.addEventListener('click', async () => {
    const detail = state.albums.detail;
    const ids = [...state.selection.selectedIds];
    if (!detail || ids.length === 0) return;
    try {
      await api.removeMediaFromAlbum(detail.album.id, ids);
      showToast(`Removed ${ids.length} items from album`);
      clearSelection();
      await openAlbumDetail(detail.album);
      refreshStats();
    } catch (err) {
      showToast(`Failed: ${err.message}`);
    }
  });

  el.batchMapBtn?.addEventListener('click', () => {
    const items = [...state.selection.selectedMap.values()];
    const geoCount = items.filter((i) => (i.displayLat && i.displayLng) || (i.latitude && i.longitude)).length;
    if (geoCount === 0) {
      showToast('None of the selected items have GPS or suggested coordinates');
      return;
    }
    clearSelection();
    switchTab('places');
    showSubsetOnMap(items);
    showToast(`Showing ${geoCount} located items on map`);
  });

  el.batchDownloadBtn?.addEventListener('click', () => {
    const items = [...state.selection.selectedMap.values()];
    if (items.length === 0) return;
    const limit = Math.min(items.length, 12);
    if (items.length > 12) showToast('Downloading first 12 selected items');
    else showToast(`Downloading ${limit} item${limit > 1 ? 's' : ''}`);
    for (let i = 0; i < limit; i++) {
      setTimeout(() => {
        const a = document.createElement('a');
        a.href = items[i].downloadUrl || `/api/download/${items[i].id}`;
        a.download = items[i].name || 'media';
        document.body.appendChild(a);
        a.click();
        a.remove();
      }, i * 250);
    }
  });

  el.batchEditMetaBtn?.addEventListener('click', () => {
    const items = [...state.selection.selectedMap.values()];
    if (items.length === 0) return;
    openMetadataModal(items);
  });

  el.batchShareBtn?.addEventListener('click', () => {
    const ids = [...state.selection.selectedIds];
    if (ids.length === 0) return;
    openShareModal({
      shareType: 'batch',
      mediaIds: ids,
      title: `${ids.length} Shared Photo${ids.length === 1 ? '' : 's'}`,
    });
  });

  el.batchHideBtn?.addEventListener('click', async () => {
    const items = [...state.selection.selectedMap.values()];
    if (items.length === 0) return;
    const ok = await hideOrUnhideItems(items, true);
    if (ok) clearSelection();
  });

  el.batchUnhideBtn?.addEventListener('click', async () => {
    const items = [...state.selection.selectedMap.values()];
    if (items.length === 0) return;
    const ok = await hideOrUnhideItems(items, false);
    if (ok) clearSelection();
  });

  el.batchTrashBtn?.addEventListener('click', async () => {
    const items = [...state.selection.selectedMap.values()];
    if (items.length === 0) return;
    await trashItemsWithUndo(items);
    clearSelection();
  });

  el.batchRestoreBtn?.addEventListener('click', async () => {
    const ids = [...state.selection.selectedIds];
    if (ids.length === 0) return;
    await restoreTrashIds(ids);
  });

  el.batchPurgeBtn?.addEventListener('click', () => {
    const ids = [...state.selection.selectedIds];
    if (ids.length === 0) return;
    purgeTrashIdsWithConfirm(ids);
  });
}

// ═══════════════════════════════════════════
// FAVORITES VIEW
// ═══════════════════════════════════════════
function resetAndLoadFavorites() {
  state.favorites.page = 1;
  state.favorites.hasMore = true;
  state.favorites.items = [];
  el.favoritesGrid.innerHTML = '';
  loadFavorites();
}

async function loadFavorites() {
  if (state.favorites.loading || !state.favorites.hasMore) return;
  state.favorites.loading = true;
  el.favoritesLoader.classList.remove('hidden');

  try {
    const data = await api.fetchMedia({ page: state.favorites.page, limit: 60, favorite: true });
    el.favoritesCount.textContent = data.total > 0 ? `${data.total} items` : '';
    if (data.items.length === 0 && state.favorites.page === 1) {
      el.favoritesEmpty.classList.remove('hidden');
      el.favoritesGrid.classList.add('hidden');
    } else {
      el.favoritesEmpty.classList.add('hidden');
      el.favoritesGrid.classList.remove('hidden');
      appendGalleryItems(data.items, el.favoritesGrid, state.favorites.items, {
        onOpen: (idx) => openLightbox(idx, state.favorites.items),
        onFavoriteChanged: (item, isFav) => {
          refreshStats();
          if (!isFav && state.activeTab === 'favorites') {
            resetAndLoadFavorites();
          }
        },
      });
      state.favorites.hasMore = data.hasMore;
      state.favorites.page++;
    }
  } catch (err) {
    console.error('Favorites:', err);
  } finally {
    state.favorites.loading = false;
    el.favoritesLoader.classList.toggle('hidden', !state.favorites.hasMore);
  }
}

// ═══════════════════════════════════════════
// ALBUMS VIEW & MODAL
// ═══════════════════════════════════════════
function setupAlbumsView() {
  el.newAlbumBtn?.addEventListener('click', () => openAlbumModal([]));
  el.emptyNewAlbumBtn?.addEventListener('click', () => openAlbumModal([]));
  el.albumBackBtn?.addEventListener('click', closeAlbumDetail);

  el.albumShareBtn?.addEventListener('click', () => {
    const detail = state.albums.detail;
    if (!detail) return;
    openShareModal({
      shareType: 'album',
      albumId: detail.album.id,
      title: detail.album.name,
    });
  });

  el.albumDetailName?.addEventListener('blur', async () => {
    const detail = state.albums.detail;
    if (!detail) return;
    const newName = el.albumDetailName.textContent.trim();
    if (!newName || newName === detail.album.name) {
      el.albumDetailName.textContent = detail.album.name;
      return;
    }
    try {
      const res = await api.updateAlbum(detail.album.id, { name: newName });
      detail.album = res.album;
      showToast('Album renamed');
    } catch (err) {
      el.albumDetailName.textContent = detail.album.name;
      showToast(`Rename failed: ${err.message}`);
    }
  });
  el.albumDetailName?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      el.albumDetailName.blur();
    }
  });

  el.albumDeleteBtn?.addEventListener('click', async () => {
    const detail = state.albums.detail;
    if (!detail) return;
    try {
      await api.deleteAlbum(detail.album.id);
      showToast(`Deleted album "${detail.album.name}"`);
      closeAlbumDetail();
      await loadAlbums();
      refreshStats();
    } catch (err) {
      showToast(`Delete failed: ${err.message}`);
    }
  });

  el.albumCreateForm?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const name = el.albumNameInput.value.trim();
    const description = el.albumDescInput.value.trim();
    if (!name) return;
    const mediaIds = albumPickerPendingItems.map((i) => i.id);
    try {
      const res = await api.createAlbum({ name, description, mediaIds });
      el.albumNameInput.value = '';
      el.albumDescInput.value = '';
      document.getElementById('album-modal').classList.add('hidden');
      showToast(
        mediaIds.length > 0
          ? `Created "${res.album.name}" with ${mediaIds.length} items`
          : `Created album "${res.album.name}"`
      );
      if (state.selection.active) clearSelection();
      await loadAlbums();
      refreshStats();
    } catch (err) {
      showToast(`Create album failed: ${err.message}`);
    }
  });
}

async function openAlbumModal(itemsToAdd = []) {
  albumPickerPendingItems = itemsToAdd;
  const titleEl = document.getElementById('album-modal-title');
  if (titleEl) {
    titleEl.textContent = itemsToAdd.length > 0 ? `Add ${itemsToAdd.length} to Album` : 'Create New Album';
  }
  document.getElementById('album-modal')?.classList.remove('hidden');
  el.albumPickerList.innerHTML = '';

  try {
    const data = await api.fetchAlbums();
    const albums = data.albums || [];
    state.albums.list = albums;

    if (itemsToAdd.length > 0 && albums.length > 0) {
      const frag = document.createDocumentFragment();
      albums.forEach((album) => {
        const row = document.createElement('button');
        row.type = 'button';
        row.className = 'album-picker-row';
        row.innerHTML = `
          ${album.coverUrl ? `<img src="${album.coverUrl}" alt="">` : '<div class="album-picker-placeholder"></div>'}
          <div class="album-picker-meta">
            <strong>${album.name}</strong>
            <span>${album.count} items</span>
          </div>
          <span class="btn-chip">Add</span>
        `;
        row.addEventListener('click', async () => {
          try {
            await api.addMediaToAlbum(album.id, itemsToAdd.map((i) => i.id));
            document.getElementById('album-modal').classList.add('hidden');
            showToast(`Added ${itemsToAdd.length} to "${album.name}"`);
            if (state.selection.active) clearSelection();
            if (state.activeTab === 'albums') loadAlbums();
            refreshStats();
          } catch (err) {
            showToast(`Failed: ${err.message}`);
          }
        });
        frag.appendChild(row);
      });
      el.albumPickerList.appendChild(frag);
    }
  } catch (_) {}
}

async function loadAlbums() {
  try {
    const [data] = await Promise.all([api.fetchAlbums(), loadAlbumRecommendations()]);
    const albums = data.albums || [];
    state.albums.list = albums;
    state.albums.loaded = true;

    if (!el.albumDetail.classList.contains('hidden')) return;

    el.albumsCount.textContent = albums.length > 0 ? `${albums.length} ${albums.length === 1 ? 'album' : 'albums'}` : '';
    if (albums.length === 0) {
      el.albumsGrid.classList.add('hidden');
      el.albumsEmpty.classList.remove('hidden');
      return;
    }

    el.albumsEmpty.classList.add('hidden');
    el.albumsGrid.classList.remove('hidden');
    el.albumsGrid.innerHTML = '';
    const frag = document.createDocumentFragment();

    albums.forEach((album) => {
      const card = document.createElement('div');
      card.className = 'album-card';
      const thumbs = album.previewThumbs || [];
      let coverHtml = '<div class="album-cover-empty"><svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.4"><rect x="3" y="3" width="18" height="18" rx="3"/><circle cx="8.5" cy="8.5" r="1.5"/><path d="m21 15-5-5L5 21"/></svg></div>';
      if (thumbs.length >= 4) {
        coverHtml = `<div class="album-collage">${thumbs.slice(0, 4).map((u) => `<img src="${u}" loading="lazy" alt="">`).join('')}</div>`;
      } else if (album.coverUrl) {
        coverHtml = `<img class="album-cover-single" src="${album.coverUrl}" loading="lazy" alt="">`;
      }

      card.innerHTML = `
        <div class="album-cover-wrap">${coverHtml}</div>
        <div class="album-card-info">
          <div class="album-card-title">${album.name}</div>
          <div class="album-card-meta">${album.count} ${album.count === 1 ? 'item' : 'items'}</div>
        </div>
      `;
      card.addEventListener('click', () => openAlbumDetail(album));
      frag.appendChild(card);
    });

    el.albumsGrid.appendChild(frag);
  } catch (err) {
    console.error('Albums:', err);
  }
}

async function loadAlbumRecommendations() {
  if (!el.albumsSuggestionsStrip || !el.albumsSuggestionsCards) return;
  try {
    const data = await api.fetchAlbumRecommendations(14);
    const recs = data.recommendations || [];
    state.albums.recommendations = recs;

    if (recs.length === 0) {
      el.albumsSuggestionsStrip.classList.add('hidden');
      return;
    }

    el.albumsSuggestionsStrip.classList.remove('hidden');
    if (el.albumsSuggestionsSub) {
      el.albumsSuggestionsSub.textContent = `${recs.length} smart ${recs.length === 1 ? 'collection' : 'collections'} ready`;
    }
    el.albumsSuggestionsCards.innerHTML = '';

    const frag = document.createDocumentFragment();
    recs.forEach((rec) => {
      const card = document.createElement('div');
      card.className = 'suggested-album-card';
      const thumbs = rec.previewThumbs || [];
      let coverHtml = '';
      if (thumbs.length >= 4) {
        coverHtml = `<div class="album-collage">${thumbs.slice(0, 4).map((u) => `<img src="${u}" loading="lazy" alt="">`).join('')}</div>`;
      } else if (rec.coverUrl) {
        coverHtml = `<img class="album-cover-single" src="${rec.coverUrl}" loading="lazy" alt="">`;
      }

      card.innerHTML = `
        <div class="suggested-album-cover">
          ${coverHtml}
          <span class="suggested-reason-pill">${rec.reason}</span>
          <button type="button" class="suggested-dismiss-btn" title="Dismiss suggestion" aria-label="Dismiss">&times;</button>
        </div>
        <div class="suggested-album-body">
          <div class="suggested-album-title">${rec.title}</div>
          <div class="suggested-album-sub">${rec.subtitle || `${rec.count} items`} · ${rec.count}</div>
          <button type="button" class="btn-chip btn-chip-accent suggested-save-btn">Save as Album</button>
        </div>
      `;

      card.querySelector('.suggested-dismiss-btn')?.addEventListener('click', async (e) => {
        e.stopPropagation();
        try {
          await api.dismissAlbumRecommendation(rec.key);
          card.remove();
          state.albums.recommendations = state.albums.recommendations.filter((r) => r.key !== rec.key);
          if (state.albums.recommendations.length === 0) el.albumsSuggestionsStrip.classList.add('hidden');
          showToast('Suggestion dismissed');
        } catch (err) {
          showToast(`Failed: ${err.message}`);
        }
      });

      card.querySelector('.suggested-save-btn')?.addEventListener('click', async () => {
        await openAlbumModal(rec.mediaIds.map((id) => ({ id })));
        if (el.albumNameInput) {
          el.albumNameInput.value = rec.title;
          el.albumNameInput.focus();
          el.albumNameInput.select();
        }
        if (el.albumDescInput) {
          el.albumDescInput.value = rec.subtitle || '';
        }
      });

      frag.appendChild(card);
    });

    el.albumsSuggestionsCards.appendChild(frag);
  } catch (_) {}
}

async function openAlbumDetail(album) {
  state.albums.detail = { album, page: 1, hasMore: true, loading: false, items: [] };
  el.albumDetailName.textContent = album.name;
  el.albumDetailCount.textContent = `${album.count || 0} items`;
  el.albumDetailGrid.innerHTML = '';
  el.albumsMain.classList.add('hidden');
  el.albumDetail.classList.remove('hidden');
  syncSelectionUI();
  await loadAlbumDetailPage();
}

async function loadAlbumDetailPage() {
  const detail = state.albums.detail;
  if (!detail || detail.loading || !detail.hasMore) return;
  detail.loading = true;
  el.albumDetailLoader.classList.remove('hidden');

  try {
    const data = await api.fetchAlbumDetail(detail.album.id, detail.page, 60);
    detail.album = data.album;
    el.albumDetailCount.textContent = `${data.total} ${data.total === 1 ? 'item' : 'items'}`;
    if (data.items.length === 0 && detail.page === 1) {
      el.albumDetailEmpty.classList.remove('hidden');
      el.albumDetailGrid.classList.add('hidden');
    } else {
      el.albumDetailEmpty.classList.add('hidden');
      el.albumDetailGrid.classList.remove('hidden');
      appendGalleryItems(data.items, el.albumDetailGrid, detail.items, {
        onOpen: (idx) => openLightbox(idx, detail.items),
      });
      detail.hasMore = data.hasMore;
      detail.page++;
    }
  } catch (err) {
    console.error('Album detail:', err);
  } finally {
    detail.loading = false;
    el.albumDetailLoader.classList.toggle('hidden', !detail.hasMore);
  }
}

function closeAlbumDetail() {
  state.albums.detail = null;
  el.albumDetail.classList.add('hidden');
  el.albumsMain.classList.remove('hidden');
  syncSelectionUI();
  loadAlbums();
}

// ═══════════════════════════════════════════
// PEOPLE VIEW, RELATIONS, CATEGORIES & CLUSTER MERGE
// ═══════════════════════════════════════════
const PEOPLE_CATEGORIES = ['Family', 'Friends', 'Teachers', 'Colleagues', 'Acquaintances', 'Other'];
const PEOPLE_RELATIONS = [
  'Father', 'Mother', 'Sister', 'Brother', 'Partner', 'Child',
  'Grandparent', 'Relative', 'Best Friend', 'Classmate', 'Mentor', 'Teammate',
];
let editingPersonTarget = null;

function setupPeopleView() {
  el.personBackBtn?.addEventListener('click', closePeopleDetail);
  el.personDetailName?.addEventListener('blur', savePeopleNameEdit);
  el.personDetailName?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      el.personDetailName.blur();
    }
  });

  el.peopleGroupToggle?.addEventListener('click', () => {
    state.people.groupByCategory = !state.people.groupByCategory;
    el.peopleGroupToggle.classList.toggle('btn-chip-accent', state.people.groupByCategory);
    renderPeopleGrid(state.people.list);
  });

  el.personDetailEditBtn?.addEventListener('click', () => {
    if (state.people.detail) openPersonMetaModal(state.people.detail);
  });

  el.personMetaForm?.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!editingPersonTarget) return;
    const rawName = el.personMetaName.value.trim();
    const fallbackLabel = `Person ${editingPersonTarget.id}`;
    const name = rawName && rawName !== fallbackLabel ? rawName : null;
    const category = el.personMetaCategory.value.trim() || null;
    const relation = el.personMetaRelation.value.trim() || null;

    try {
      const updated = await api.updatePersonMetadata(editingPersonTarget.id, { name, category, relation });
      const inList = state.people.list.find((p) => p.id === updated.id);
      if (inList) Object.assign(inList, { name: updated.name, category: updated.category, relation: updated.relation });
      if (state.people.detail && state.people.detail.id === updated.id) {
        Object.assign(state.people.detail, { name: updated.name, category: updated.category, relation: updated.relation });
        el.personDetailName.dataset.rawName = updated.name || '';
        el.personDetailName.textContent = updated.name || `Person ${updated.id}`;
        renderPersonDetailBadges(state.people.detail);
      }
      el.personMetaModal?.classList.add('hidden');
      state.people.dirty = true;
      renderPeopleCategoryFilterBar(state.people.list);
      if (el.personDetail.classList.contains('hidden')) {
        renderPeopleGrid(state.people.list);
        state.people.dirty = false;
      }
      showToast('Person info updated');
    } catch (err) {
      showToast(`Failed to update person: ${err.message}`);
    }
  });

  el.personMetaClearBtn?.addEventListener('click', async () => {
    if (!editingPersonTarget) return;
    el.personMetaCategory.value = '';
    el.personMetaRelation.value = '';
    syncMetaPresetChips();
  });

  el.personMetaCategory?.addEventListener('input', syncMetaPresetChips);
  el.personMetaRelation?.addEventListener('input', syncMetaPresetChips);

  el.peopleMergeOpenBtn?.addEventListener('click', () => openMergePeopleModal());
  el.personDetailMergeBtn?.addEventListener('click', () => {
    openMergePeopleModal(state.people.detail?.id);
  });
  el.mergeConfirmBtn?.addEventListener('click', executeMergePeople);

  const personObs = new IntersectionObserver(
    (entries) => {
      if (
        entries[0].isIntersecting &&
        state.activeTab === 'people' &&
        !el.personDetail.classList.contains('hidden') &&
        state.people.hasMore &&
        !state.people.loading
      ) {
        loadPersonMedia();
      }
    },
    { rootMargin: '400px' }
  );
  personObs.observe(el.personDetailLoader);
}

function syncMetaPresetChips() {
  const catVal = (el.personMetaCategory?.value || '').trim().toLowerCase();
  const relVal = (el.personMetaRelation?.value || '').trim().toLowerCase();
  el.personCatChips?.querySelectorAll('.preset-chip').forEach((c) => {
    c.classList.toggle('active', c.dataset.val.toLowerCase() === catVal);
  });
  el.personRelChips?.querySelectorAll('.preset-chip').forEach((c) => {
    c.classList.toggle('active', c.dataset.val.toLowerCase() === relVal);
  });
}

function openPersonMetaModal(person) {
  editingPersonTarget = person;
  if (el.personMetaName) el.personMetaName.value = person.name || '';
  if (el.personMetaCategory) el.personMetaCategory.value = person.category || '';
  if (el.personMetaRelation) el.personMetaRelation.value = person.relation || '';

  if (el.personCatChips) {
    el.personCatChips.innerHTML = PEOPLE_CATEGORIES.map(
      (c) => `<button type="button" class="preset-chip" data-val="${c}">${c}</button>`
    ).join('');
    el.personCatChips.querySelectorAll('.preset-chip').forEach((btn) => {
      btn.addEventListener('click', () => {
        el.personMetaCategory.value = el.personMetaCategory.value === btn.dataset.val ? '' : btn.dataset.val;
        syncMetaPresetChips();
      });
    });
  }

  if (el.personRelChips) {
    el.personRelChips.innerHTML = PEOPLE_RELATIONS.map(
      (r) => `<button type="button" class="preset-chip" data-val="${r}">${r}</button>`
    ).join('');
    el.personRelChips.querySelectorAll('.preset-chip').forEach((btn) => {
      btn.addEventListener('click', () => {
        el.personMetaRelation.value = el.personMetaRelation.value === btn.dataset.val ? '' : btn.dataset.val;
        syncMetaPresetChips();
      });
    });
  }

  syncMetaPresetChips();
  el.personMetaModal?.classList.remove('hidden');
}

function renderPersonDetailBadges(person) {
  if (!el.personDetailBadges) return;
  const chips = [];
  if (person.category) chips.push(`<button type="button" class="person-meta-badge cat">${person.category}</button>`);
  if (person.relation) chips.push(`<button type="button" class="person-meta-badge rel">${person.relation}</button>`);
  el.personDetailBadges.innerHTML = chips.join('');
  el.personDetailBadges.querySelectorAll('button').forEach((b) => {
    b.addEventListener('click', () => openPersonMetaModal(person));
  });
}

function renderPeopleCategoryFilterBar(people) {
  if (!el.peopleFilterBar) return;
  if (!people || people.length === 0) {
    el.peopleFilterBar.classList.add('hidden');
    return;
  }

  const counts = new Map();
  for (const p of people) {
    const key = p.category && p.category.trim() ? p.category.trim() : 'Uncategorized';
    counts.set(key, (counts.get(key) || 0) + 1);
  }

  const tabs = ['all', ...PEOPLE_CATEGORIES.filter((c) => counts.has(c)), ...[...counts.keys()].filter((k) => !PEOPLE_CATEGORIES.includes(k) && k !== 'Uncategorized')];
  if (counts.has('Uncategorized')) tabs.push('Uncategorized');

  el.peopleFilterBar.classList.remove('hidden');
  el.peopleFilterBar.innerHTML = tabs
    .map((key) => {
      const label = key === 'all' ? `All (${people.length})` : `${key} (${counts.get(key) || 0})`;
      const active = state.people.categoryFilter === key ? ' active' : '';
      return `<button type="button" class="filter-pill${active}" data-pcat="${key}">${label}</button>`;
    })
    .join('');

  el.peopleFilterBar.querySelectorAll('[data-pcat]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.people.categoryFilter = btn.dataset.pcat;
      renderPeopleCategoryFilterBar(state.people.list);
      renderPeopleGrid(state.people.list);
    });
  });
}

async function loadPeople() {
  try {
    const people = await api.fetchPeople();
    state.people.list = people;
    state.people.dirty = false;

    if (!el.personDetail.classList.contains('hidden')) {
      state.people.dirty = true;
      return;
    }

    renderPeopleCategoryFilterBar(people);

    if (people.length === 0) {
      el.peopleGrid.classList.add('hidden');
      el.peopleEmpty.classList.remove('hidden');
      el.peopleCount.textContent = '';
      if (state.aiStatus?.running) {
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

function createPersonCardElement(person) {
  const card = document.createElement('div');
  card.className = 'person-card';

  const editBtn = document.createElement('button');
  editBtn.type = 'button';
  editBtn.className = 'person-card-edit-btn';
  editBtn.title = 'Edit name, relation, category';
  editBtn.innerHTML = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>';
  editBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    openPersonMetaModal(person);
  });
  card.appendChild(editBtn);

  const avatar = document.createElement('img');
  avatar.className = 'person-avatar';
  avatar.alt = person.name || 'Unknown';
  avatar.loading = 'lazy';
  avatar.src = person.avatarUrl || person.thumbUrl || '';
  card.appendChild(avatar);

  const name = document.createElement('div');
  name.className = 'person-name';
  name.textContent = person.name || `Person ${person.id}`;
  card.appendChild(name);

  if (person.relation || person.category) {
    const tags = document.createElement('div');
    tags.className = 'person-card-tags';
    if (person.relation) {
      const s = document.createElement('span');
      s.className = 'person-mini-pill rel';
      s.textContent = person.relation;
      tags.appendChild(s);
    }
    if (person.category) {
      const s = document.createElement('span');
      s.className = 'person-mini-pill cat';
      s.textContent = person.category;
      tags.appendChild(s);
    }
    card.appendChild(tags);
  }

  const count = document.createElement('div');
  count.className = 'person-count';
  count.textContent = `${person.faceCount} ${person.faceCount === 1 ? 'photo' : 'photos'}`;
  card.appendChild(count);

  card.addEventListener('click', () => openPersonDetail(person));
  return card;
}

function renderPeopleGrid(people) {
  el.peopleGrid.innerHTML = '';
  const filtered = people.filter((p) => {
    if (state.people.categoryFilter === 'all') return true;
    const cat = p.category && p.category.trim() ? p.category.trim() : 'Uncategorized';
    return cat === state.people.categoryFilter;
  });

  if (filtered.length === 0) {
    el.peopleGrid.className = 'people-grid people-grid-empty';
    el.peopleGrid.innerHTML = '<p class="text-muted" style="grid-column:1/-1;text-align:center;padding:36px 0;">No people in this category yet</p>';
    return;
  }

  if (state.people.groupByCategory && state.people.categoryFilter === 'all') {
    el.peopleGrid.className = 'people-grouped-wrap';
    const groups = new Map();
    for (const p of filtered) {
      const cat = p.category && p.category.trim() ? p.category.trim() : 'Uncategorized';
      if (!groups.has(cat)) groups.set(cat, []);
      groups.get(cat).push(p);
    }
    const order = [...PEOPLE_CATEGORIES, ...[...groups.keys()].filter((k) => !PEOPLE_CATEGORIES.includes(k) && k !== 'Uncategorized'), 'Uncategorized'];
    const seen = new Set();
    const fragment = document.createDocumentFragment();

    for (const cat of order) {
      if (seen.has(cat) || !groups.has(cat)) continue;
      seen.add(cat);
      const list = groups.get(cat);
      const sec = document.createElement('div');
      sec.className = 'people-category-section';
      sec.innerHTML = `<h3 class="people-category-heading">${cat} <span class="view-subtitle">(${list.length})</span></h3>`;
      const subGrid = document.createElement('div');
      subGrid.className = 'people-grid';
      list.forEach((p) => subGrid.appendChild(createPersonCardElement(p)));
      sec.appendChild(subGrid);
      fragment.appendChild(sec);
    }
    el.peopleGrid.appendChild(fragment);
    return;
  }

  el.peopleGrid.className = 'people-grid';
  const fragment = document.createDocumentFragment();
  filtered.forEach((person) => fragment.appendChild(createPersonCardElement(person)));
  el.peopleGrid.appendChild(fragment);
}

async function openPersonDetail(person) {
  state.people.detail = { ...person };
  state.people.page = 1;
  state.people.hasMore = true;
  state.people.loading = false;
  state.people.items = [];

  el.personDetailName.dataset.rawName = person.name || '';
  el.personDetailName.textContent = person.name || `Person ${person.id}`;
  renderPersonDetailBadges(state.people.detail);
  el.personDetailCount.textContent = person.faceCount ? `${person.faceCount} photos` : '';
  el.personDetailGrid.innerHTML = '';
  el.personDetail.classList.remove('hidden');
  el.peopleView.querySelector('.view-header').classList.add('hidden');
  el.peopleFilterBar?.classList.add('hidden');
  el.peopleGrid.classList.add('hidden');
  el.peopleEmpty.classList.add('hidden');

  await loadPersonMedia();
}

async function loadPersonMedia() {
  const detail = state.people.detail;
  if (!detail || state.people.loading || !state.people.hasMore) return;
  state.people.loading = true;
  el.personDetailLoader.classList.remove('hidden');

  try {
    const data = await api.fetchPersonMedia(detail.id, state.people.page, 60);
    if (data.person && data.person.name !== undefined) {
      detail.name = data.person.name;
      detail.relation = data.person.relation || null;
      detail.category = data.person.category || null;
      el.personDetailName.dataset.rawName = data.person.name || '';
      el.personDetailName.textContent = data.person.name || `Person ${detail.id}`;
      renderPersonDetailBadges(detail);
    }
    el.personDetailCount.textContent = `${data.total} ${data.total === 1 ? 'photo' : 'photos'}`;
    appendGalleryItems(data.items, el.personDetailGrid, state.people.items, {
      onOpen: (idx) => openLightbox(idx, state.people.items),
    });
    state.people.hasMore = data.hasMore;
    state.people.page++;
  } catch (err) {
    console.error('Person media:', err);
  } finally {
    state.people.loading = false;
    el.personDetailLoader.classList.toggle('hidden', !state.people.hasMore);
  }
}

function closePeopleDetail() {
  el.personDetail.classList.add('hidden');
  el.peopleView.querySelector('.view-header').classList.remove('hidden');
  renderPeopleCategoryFilterBar(state.people.list);
  if (state.people.list.length > 0) {
    el.peopleGrid.classList.remove('hidden');
    if (state.people.dirty) {
      renderPeopleGrid(state.people.list);
      state.people.dirty = false;
    }
  } else {
    el.peopleEmpty.classList.remove('hidden');
  }
  state.people.detail = null;
}

async function savePeopleNameEdit() {
  const detail = state.people.detail;
  if (!detail) return;
  const raw = el.personDetailName.textContent.trim();
  const fallbackLabel = `Person ${detail.id}`;
  const prevRaw = el.personDetailName.dataset.rawName || '';

  if (!prevRaw && (raw === fallbackLabel || raw === '')) {
    el.personDetailName.textContent = fallbackLabel;
    return;
  }

  const newName = raw === fallbackLabel ? null : raw || null;
  if ((newName || '') === prevRaw) return;

  try {
    await api.renamePerson(detail.id, newName);
    detail.name = newName;
    el.personDetailName.dataset.rawName = newName || '';
    el.personDetailName.textContent = newName || fallbackLabel;
    const found = state.people.list.find((p) => p.id === detail.id);
    if (found) found.name = newName;
    state.people.dirty = true;
    showToast('Person updated');
  } catch (err) {
    console.error('Rename:', err);
  }
}

async function openMergePeopleModal(preselectedSourceId = null) {
  if (state.people.list.length === 0) await loadPeople();
  const list = state.people.list;
  if (list.length < 2) {
    showToast('Need at least 2 person clusters to merge');
    return;
  }

  const optionsHtml = list
    .map((p) => `<option value="${p.id}">${p.name || `Person ${p.id}`} (${p.faceCount} photos)</option>`)
    .join('');

  el.mergeSourceSelect.innerHTML = optionsHtml;
  el.mergeTargetSelect.innerHTML = optionsHtml;
  if (preselectedSourceId) el.mergeSourceSelect.value = String(preselectedSourceId);
  const targetDefault = list.find((p) => String(p.id) !== el.mergeSourceSelect.value);
  if (targetDefault) el.mergeTargetSelect.value = String(targetDefault.id);

  document.getElementById('merge-people-modal')?.classList.remove('hidden');
}

async function executeMergePeople() {
  const sourceId = parseInt(el.mergeSourceSelect.value, 10);
  const targetId = parseInt(el.mergeTargetSelect.value, 10);
  if (!sourceId || !targetId || sourceId === targetId) {
    showToast('Select two different person clusters');
    return;
  }

  try {
    await api.mergePeople(sourceId, targetId);
    document.getElementById('merge-people-modal')?.classList.add('hidden');
    showToast('Merged person clusters');
    if (state.people.detail && state.people.detail.id === sourceId) {
      closePeopleDetail();
    }
    await loadPeople();
    refreshStats();
  } catch (err) {
    showToast(`Merge failed: ${err.message}`);
  }
}

// ═══════════════════════════════════════════
// TIMELINE VIEW (Collapsible Month / Day + Stream)
// ═══════════════════════════════════════════
const timelineGroupObserver = new IntersectionObserver(
  (entries) => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      const section = entry.target;
      if (section.classList.contains('collapsed')) continue;
      const group = state.timeline.groups.get(section.dataset.groupKey);
      if (group && !group.loaded && !group.loading) {
        loadTimelineGroupMedia(group);
      }
    }
  },
  { rootMargin: '300px 0px' }
);

function syncTimelineModeButtons() {
  el.timelineModeSlider?.querySelectorAll('.mode-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.mode === state.timeline.mode);
  });
}

function setupTimeline() {
  const buttons = el.timelineModeSlider?.querySelectorAll('.mode-btn') || [];
  updateModeIndicator();

  buttons.forEach((btn) => {
    btn.addEventListener('click', () => {
      const mode = btn.dataset.mode;
      if (mode === state.timeline.mode) return;
      buttons.forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      state.timeline.mode = mode;
      state.timeline.continuousPage = 1;
      state.timeline.continuousHasMore = true;
      state.timeline.continuousItems = [];
      updateModeIndicator();
      loadTimeline();
    });
  });

  el.timelineCollapseAllBtn?.addEventListener('click', toggleCollapseAllTimeline);
  window.addEventListener('resize', () => {
    updateStickyOffsets();
    updateModeIndicator();
  });

  window.addEventListener(
    'scroll',
    () => {
      if (state.activeTab === 'timeline' && state.timeline.mode !== 'continuous') {
        requestAnimationFrame(updateTimelineActiveYearPill);
      }
    },
    { passive: true }
  );

  const streamObs = new IntersectionObserver(
    (entries) => {
      if (
        entries[0].isIntersecting &&
        state.activeTab === 'timeline' &&
        state.timeline.mode === 'continuous' &&
        !state.timeline.continuousLoading &&
        state.timeline.continuousHasMore
      ) {
        loadTimelineContinuous();
      }
    },
    { rootMargin: '600px' }
  );
  streamObs.observe(el.timelineLoader);
}

function updateModeIndicator() {
  const activeBtn = el.timelineModeSlider?.querySelector('.mode-btn.active');
  if (activeBtn && el.modeIndicator) {
    el.modeIndicator.style.width = `${activeBtn.offsetWidth}px`;
    el.modeIndicator.style.left = `${activeBtn.offsetLeft}px`;
  }
}

function updateStickyOffsets() {
  if (!el.header) return;
  const isMobile = window.innerWidth < 1024;
  const headerHidden = isMobile && el.header.classList.contains('header-hidden');
  const headerH = headerHidden ? 0 : (el.header.offsetHeight || 58);

  document.documentElement.style.setProperty('--sticky-header-offset', `${headerH}px`);
  if (el.timelineYearBar) {
    el.timelineYearBar.style.top = '';
  }

  const yearBarVisible = el.timelineYearBar && !el.timelineYearBar.classList.contains('hidden');
  const yearBarH = yearBarVisible ? el.timelineYearBar.offsetHeight : 0;
  document.documentElement.style.setProperty('--timeline-sticky-top', `${headerH + yearBarH + 6}px`);
}

function updateTimelineActiveYearPill() {
  if (!el.timelineYearBar || el.timelineYearBar.classList.contains('hidden')) return;
  const stickyTop =
    parseInt(getComputedStyle(document.documentElement).getPropertyValue('--timeline-sticky-top'), 10) || 108;
  const nodes = el.timelineContent.querySelectorAll('[data-year]');
  let activeYear = null;
  for (const node of nodes) {
    const r = node.getBoundingClientRect();
    if (r.bottom > stickyTop + 4) {
      activeYear = node.dataset.year;
      break;
    }
  }
  if (!activeYear) return;
  el.timelineYearBar.querySelectorAll('.timeline-year-pill').forEach((pill) => {
    pill.classList.toggle('active', pill.textContent === activeYear);
  });
}

async function loadTimeline() {
  timelineGroupObserver.disconnect();
  state.timeline.groups.clear();
  state.timeline.allCollapsed = false;
  el.timelineContent.innerHTML = '';

  const isStream = state.timeline.mode === 'continuous';
  el.timelineCollapseAllBtn.classList.toggle('hidden', isStream);
  updateCollapseAllButtonUI();
  requestAnimationFrame(updateModeIndicator);

  if (isStream) {
    el.timelineYearBar.classList.add('hidden');
    state.timeline.continuousPage = 1;
    state.timeline.continuousHasMore = true;
    state.timeline.continuousItems = [];
    updateStickyOffsets();
    await loadTimelineContinuous();
    return;
  }

  el.timelineLoader.classList.remove('hidden');
  try {
    const data = await api.fetchTimeline({ mode: state.timeline.mode });
    state.timeline.data = data;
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
    pill.type = 'button';
    pill.className = `timeline-year-pill${idx === 0 ? ' active' : ''}`;
    pill.textContent = yr;
    pill.addEventListener('click', () => {
      el.timelineYearBar.querySelectorAll('.timeline-year-pill').forEach((b) => b.classList.remove('active'));
      pill.classList.add('active');
      const target = el.timelineContent.querySelector(`[data-year="${yr}"]`);
      if (!target) return;
      target.classList.remove('month-collapsed');
      const firstGroup = target.classList.contains('timeline-group')
        ? target
        : target.querySelector('.timeline-group');
      if (firstGroup && firstGroup.classList.contains('collapsed')) {
        const g = state.timeline.groups.get(firstGroup.dataset.groupKey);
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
  const previewHtml = thumbs.map((url) => `<img class="timeline-preview-thumb" src="${url}" loading="lazy" alt="">`).join('');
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
  const placeholderCount = Math.min(periodObj.count, 10);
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
  state.timeline.groups.set(key, groupState);

  header.addEventListener('click', () => {
    const willCollapse = !section.classList.contains('collapsed');
    setTimelineGroupCollapsed(groupState, willCollapse);
    updateCollapseAllButtonUI();
  });

  moreBtn.addEventListener('click', () => loadTimelineGroupMedia(groupState, true));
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
  const groups = [...state.timeline.groups.values()];
  if (groups.length === 0) return;
  const anyExpanded = groups.some((g) => !g.el.classList.contains('collapsed'));
  const nextCollapsed = anyExpanded;

  el.timelineContent.querySelectorAll('.timeline-month-wrapper').forEach((w) => {
    w.classList.remove('month-collapsed');
    w.querySelector('.timeline-month-banner')?.setAttribute('aria-expanded', 'true');
  });

  for (const group of groups) {
    group.el.classList.toggle('collapsed', nextCollapsed);
    group.el.setAttribute('aria-expanded', nextCollapsed ? 'false' : 'true');
  }

  if (!nextCollapsed) {
    for (const group of groups) {
      timelineGroupObserver.unobserve(group.el);
      timelineGroupObserver.observe(group.el);
    }
  }
  state.timeline.allCollapsed = nextCollapsed;
  updateCollapseAllButtonUI();
}

function updateCollapseAllButtonUI() {
  const groups = [...state.timeline.groups.values()];
  const allCollapsed = groups.length > 0 && groups.every((g) => g.el.classList.contains('collapsed'));
  state.timeline.allCollapsed = allCollapsed;
  const span = el.timelineCollapseAllBtn?.querySelector('span');
  const svg = el.timelineCollapseAllBtn?.querySelector('svg');
  if (span) span.textContent = allCollapsed ? 'Expand All' : 'Collapse All';
  if (svg) svg.style.transform = allCollapsed ? 'rotate(-90deg)' : '';
}

function renderTimeline(data) {
  el.timelineContent.innerHTML = '';
  const periods = data.periods || [];
  buildYearQuickJump(periods);

  const fragment = document.createDocumentFragment();
  if (data.mode === 'month') {
    periods.forEach((period) => {
      fragment.appendChild(createTimelineGroupElement(period, 'month', fmtMonthLabel(period.period), true));
    });
  } else if (data.mode === 'day') {
    const byMonth = new Map();
    periods.forEach((period) => {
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
      days.forEach((day) => {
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
    updateQuickScrubber();
  });
}

async function loadTimelineGroupMedia(group, isNextPage = false) {
  if (group.loading) return;
  if (group.loaded && !isNextPage) return;

  group.loading = true;
  const limit = 36;
  if (isNextPage) group.moreBtnEl.textContent = 'Loading...';

  try {
    const data = await api.fetchTimeline({
      mode: group.mode,
      period: group.period,
      page: group.page,
      limit,
    });
    if (!isNextPage) {
      group.gridEl.innerHTML = '';
      group.items = [];
    }

    appendGalleryItems(data.items || [], group.gridEl, group.items, {
      onOpen: (idx) => openLightbox(idx, group.items),
    });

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
  if (state.timeline.continuousLoading || !state.timeline.continuousHasMore) return;
  state.timeline.continuousLoading = true;
  el.timelineLoader.classList.remove('hidden');

  try {
    const data = await api.fetchTimeline({
      mode: 'continuous',
      page: state.timeline.continuousPage,
      limit: 60,
    });
    if (data.items && data.items.length > 0) {
      renderContinuousItems(data.items);
      state.timeline.continuousHasMore = data.hasMore;
      state.timeline.continuousPage++;
    } else {
      state.timeline.continuousHasMore = false;
    }
  } catch (err) {
    console.error('Continuous:', err);
  } finally {
    state.timeline.continuousLoading = false;
    el.timelineLoader.classList.toggle('hidden', !state.timeline.continuousHasMore);
  }
}

function renderContinuousItems(items) {
  const fragment = document.createDocumentFragment();
  const headers = el.timelineContent.querySelectorAll('.timeline-continuous-header');
  const lastDateHeader = headers.length ? headers[headers.length - 1] : null;
  let lastDate = lastDateHeader ? lastDateHeader.dataset.date : null;
  const grids = el.timelineContent.querySelectorAll('.gallery');
  let currentGrid = grids.length ? grids[grids.length - 1] : null;

  items.forEach((item) => {
    state.timeline.continuousItems.push(item);
    const itemDate = item.date ? item.date.substring(0, 10) : 'Unknown';

    if (itemDate !== lastDate) {
      const header = document.createElement('div');
      header.className = 'timeline-continuous-header';
      header.dataset.date = itemDate;
      header.dataset.year = /^\d{4}/.test(itemDate) ? itemDate.slice(0, 4) : '';
      header.textContent = itemDate !== 'Unknown' ? fmtFullDate(itemDate) : 'Unknown Date';
      fragment.appendChild(header);

      currentGrid = document.createElement('div');
      currentGrid.className = 'gallery';
      fragment.appendChild(currentGrid);
      lastDate = itemDate;
    }

    const idx = state.timeline.continuousItems.length - 1;
    const card = createGalleryItem(item, idx, state.timeline.continuousItems, {
      onOpen: (i) => openLightbox(i, state.timeline.continuousItems),
    });
    currentGrid.appendChild(card);
  });

  if (fragment.childNodes.length > 0) {
    el.timelineContent.appendChild(fragment);
  }
  observeImages(el.timelineContent);
  updateQuickScrubber();
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
else init();
