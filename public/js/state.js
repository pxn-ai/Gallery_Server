const SETTINGS_STORAGE_KEY = 'gallery_settings_v3';

export const DEFAULT_SETTINGS = {
  theme: 'dark', // 'system' | 'dark' | 'amoled' | 'light'
  accent: 'violet', // 'violet' | 'blue' | 'emerald' | 'amber' | 'rose'
  glassBlur: true,
  reduceMotion: false,
  sidebarCollapsed: false,

  gridLayout: 'square', // 'square' | 'justified'
  desktopColumns: 5,
  mobileColumns: 3,
  gridGap: 'normal', // 'tight' | 'normal' | 'relaxed'
  showVideoDuration: true,
  showFavoriteHearts: true,
  showHoverCaptions: false,

  lightboxAmbient: true,
  lightboxFilmstrip: true,
  videoAutoplay: true,
  videoMuted: false,
  videoLoopShort: true,
  slideshowInterval: 5,
  slideshowKenBurns: true,

  defaultView: 'photos',
  defaultTimelineMode: 'month',
  defaultMapLayer: 'roadmap',
  hideSidebarHiddenEntry: false,

  prefetchProfile: 'balanced', // 'conservative' | 'balanced' | 'aggressive'
};

export let settings = { ...DEFAULT_SETTINGS };

const listeners = new Set();
const systemDarkQuery = typeof window !== 'undefined' && window.matchMedia
  ? window.matchMedia('(prefers-color-scheme: dark)')
  : null;

function resolveEffectiveTheme(pref) {
  if (pref === 'system') {
    return systemDarkQuery && !systemDarkQuery.matches ? 'light' : 'dark';
  }
  return ['dark', 'amoled', 'light'].includes(pref) ? pref : 'dark';
}

export function applySettingsToDom(s = settings) {
  const root = document.documentElement;
  const effectiveTheme = resolveEffectiveTheme(s.theme);
  root.dataset.theme = effectiveTheme;
  root.dataset.accent = s.accent || 'violet';
  root.dataset.glass = s.glassBlur ? 'on' : 'off';
  root.dataset.reduceMotion = s.reduceMotion ? 'true' : 'false';
  root.dataset.gridLayout = s.gridLayout || 'square';
  root.dataset.gridGap = s.gridGap || 'normal';
  root.dataset.showDuration = s.showVideoDuration ? 'true' : 'false';
  root.dataset.showHearts = s.showFavoriteHearts ? 'true' : 'false';
  root.dataset.showCaptions = s.showHoverCaptions ? 'true' : 'false';
  root.dataset.lightboxAmbient = s.lightboxAmbient ? 'true' : 'false';
  root.dataset.lightboxFilmstrip = s.lightboxFilmstrip ? 'true' : 'false';

  const gapMap = { tight: '2px', normal: '6px', relaxed: '12px' };
  const deskCols = Math.min(8, Math.max(3, Number(s.desktopColumns) || 5));
  const mobCols = Math.min(4, Math.max(2, Number(s.mobileColumns) || 3));
  const rowHeight = Math.round(Math.max(130, Math.min(300, 1080 / deskCols)));
  const mobRowHeight = Math.round(Math.max(105, Math.min(200, 460 / mobCols)));

  root.style.setProperty('--grid-cols-desktop', String(deskCols));
  root.style.setProperty('--grid-cols-mobile', String(mobCols));
  root.style.setProperty('--grid-gap', gapMap[s.gridGap] || '6px');
  root.style.setProperty('--justified-row-height', `${rowHeight}px`);
  root.style.setProperty('--justified-row-height-mobile', `${mobRowHeight}px`);

  document.body.classList.toggle('sidebar-collapsed', Boolean(s.sidebarCollapsed));
}

export function loadSettings() {
  try {
    const raw = localStorage.getItem(SETTINGS_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      settings = { ...DEFAULT_SETTINGS, ...parsed };
    }
  } catch (_) {
    settings = { ...DEFAULT_SETTINGS };
  }
  applySettingsToDom(settings);
  if (systemDarkQuery) {
    systemDarkQuery.addEventListener('change', () => {
      if (settings.theme === 'system') applySettingsToDom(settings);
    });
  }
  return settings;
}

export function saveSettings(partial) {
  settings = { ...settings, ...partial };
  try {
    localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(settings));
  } catch (_) {}
  applySettingsToDom(settings);
  for (const fn of listeners) fn(settings, partial);
  return settings;
}

export function resetSettings() {
  settings = { ...DEFAULT_SETTINGS };
  try {
    localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(settings));
  } catch (_) {}
  applySettingsToDom(settings);
  for (const fn of listeners) fn(settings, settings);
  return settings;
}

export function exportSettingsJson() {
  return JSON.stringify(settings, null, 2);
}

export function importSettingsJson(jsonText) {
  const parsed = JSON.parse(jsonText);
  if (!parsed || typeof parsed !== 'object') throw new Error('Invalid settings JSON');
  const next = {};
  for (const key of Object.keys(DEFAULT_SETTINGS)) {
    if (key in parsed) next[key] = parsed[key];
  }
  return saveSettings(next);
}

export function onSettingsChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export const state = {
  config: { googleMapsApiKey: null, exiftoolAvailable: false, hasHiddenPin: false, appSettings: {} },
  stats: null,
  aiStatus: null,
  activeTab: 'photos',

  photos: {
    page: 1,
    filter: 'all',
    q: '',
    favOnly: false,
    geoOnly: false,
    includeArchived: false,
    loading: false,
    hasMore: true,
    items: [],
  },

  duplicates: {
    type: 'all',
    page: 1,
    hasMore: true,
    loading: false,
    groups: [],
    reclaimableHuman: '0 B',
    total: 0,
  },

  clutter: {
    category: 'all',
    page: 1,
    hasMore: true,
    loading: false,
    items: [],
    selectedIds: new Set(),
    counts: { all: 0, documents: 0, screenshots: 0, chat_saved: 0 },
  },

  hidden: {
    hasPin: false,
    unlocked: false,
    page: 1,
    hasMore: true,
    loading: false,
    items: [],
  },

  trash: {
    page: 1,
    hasMore: true,
    loading: false,
    items: [],
    total: 0,
    totalSizeHuman: '0 B',
    retentionDays: 30,
  },

  memories: {
    loaded: false,
    collapsed: false,
    groups: [],
    items: [],
  },

  selection: {
    active: false,
    selectedIds: new Set(),
    selectedMap: new Map(),
    lastIndex: -1,
    context: null, // null or { type: 'album', albumId }
  },

  favorites: {
    loaded: false,
    page: 1,
    loading: false,
    hasMore: true,
    items: [],
  },

  albums: {
    loaded: false,
    list: [],
    recommendations: [],
    detail: null, // { album, page, hasMore, loading, items }
  },

  people: {
    loaded: false,
    list: [],
    categoryFilter: 'all',
    groupByCategory: false,
    dirty: false,
    detail: null,
    page: 1,
    hasMore: true,
    loading: false,
    items: [],
  },

  statsDetailed: null,

  timeline: {
    mode: 'month',
    data: null,
    groups: new Map(),
    allCollapsed: false,
    continuousPage: 1,
    continuousHasMore: true,
    continuousLoading: false,
    continuousItems: [],
  },

  places: {
    loaded: false,
    allPoints: [],
    sourceFilter: 'all', // 'all' | 'verified' | 'predicted'
    overridePoints: null,
    editingItem: null,
    mapEngine: null,
    leafletMap: null,
    googleMap: null,
    googleMarkers: [],
    googleTileLayers: null,
    activeMapLayer: 'roadmap',
    markerLayer: null,
    clusterTimer: null,
    activeClusterKey: null,
    drawerIds: [],
    drawerOffset: 0,
    drawerItems: [],
  },
};
