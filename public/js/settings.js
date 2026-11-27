import {
  settings,
  state,
  saveSettings,
  resetSettings,
  exportSettingsJson,
  importSettingsJson,
} from './state.js';
import * as api from './api.js';
import { showToast, fmtNum } from './grid.js';

let activeTab = 'appearance';
let callbacks = {};

const ACCENTS = [
  { id: 'violet', label: 'Violet', color: '#7c5cff' },
  { id: 'blue', label: 'Blue', color: '#3b82f6' },
  { id: 'emerald', label: 'Emerald', color: '#10b981' },
  { id: 'amber', label: 'Amber', color: '#f59e0b' },
  { id: 'rose', label: 'Rose', color: '#f43f5e' },
];

function toggleRow(key, title, desc) {
  return `
    <label class="setting-row">
      <div class="setting-info">
        <span class="setting-title">${title}</span>
        ${desc ? `<span class="setting-desc">${desc}</span>` : ''}
      </div>
      <input type="checkbox" class="toggle-switch" data-setting="${key}" ${settings[key] ? 'checked' : ''}>
    </label>
  `;
}

function segmentedRow(key, title, desc, options) {
  return `
    <div class="setting-row setting-row-col">
      <div class="setting-info">
        <span class="setting-title">${title}</span>
        ${desc ? `<span class="setting-desc">${desc}</span>` : ''}
      </div>
      <div class="segmented-control" data-setting-seg="${key}">
        ${options
          .map(
            (opt) => `
          <button type="button" class="seg-btn${String(settings[key]) === String(opt.value) ? ' active' : ''}" data-val="${opt.value}">
            ${opt.label}
          </button>`
          )
          .join('')}
      </div>
    </div>
  `;
}

function renderPanel() {
  const panels = document.getElementById('settings-panels');
  if (!panels) return;

  if (activeTab === 'appearance') {
    panels.innerHTML = `
      <div class="settings-section">
        ${segmentedRow('theme', 'Theme', 'Choose color surface across the app', [
          { value: 'system', label: 'System' },
          { value: 'dark', label: 'Slate Dark' },
          { value: 'amoled', label: 'AMOLED' },
          { value: 'light', label: 'Light' },
        ])}
        <div class="setting-row setting-row-col">
          <div class="setting-info">
            <span class="setting-title">Accent Color</span>
            <span class="setting-desc">Highlight color for active tabs, badges, and buttons</span>
          </div>
          <div class="accent-swatches">
            ${ACCENTS.map(
              (a) => `
              <button type="button" class="accent-swatch${settings.accent === a.id ? ' active' : ''}" data-accent-pick="${a.id}" style="--swatch:${a.color}" title="${a.label}">
                <span class="swatch-dot"></span>
                <span>${a.label}</span>
              </button>`
            ).join('')}
          </div>
        </div>
        ${toggleRow('glassBlur', 'Frosted Glass Blur', 'Use translucent backdrop blur on bars and drawers')}
        ${toggleRow('reduceMotion', 'Reduce Motion', 'Minimize transitions, shimmers, and slideshow animations')}
      </div>
    `;
  } else if (activeTab === 'grid') {
    panels.innerHTML = `
      <div class="settings-section">
        ${segmentedRow('gridLayout', 'Grid Layout', 'Crop squares uniformly or preserve original aspect ratios', [
          { value: 'square', label: 'Square Crop' },
          { value: 'justified', label: 'Justified Aspect' },
        ])}
        <div class="setting-row setting-row-col">
          <div class="setting-info">
            <span class="setting-title">Desktop Columns: <strong id="val-desk-cols">${settings.desktopColumns}</strong></span>
            <span class="setting-desc">Number of columns (or density in Justified mode) on wide screens</span>
          </div>
          <input type="range" min="3" max="8" step="1" class="range-input" data-range="desktopColumns" value="${settings.desktopColumns}">
        </div>
        <div class="setting-row setting-row-col">
          <div class="setting-info">
            <span class="setting-title">Mobile Columns: <strong id="val-mob-cols">${settings.mobileColumns}</strong></span>
            <span class="setting-desc">Grid density on phone screens</span>
          </div>
          <input type="range" min="2" max="4" step="1" class="range-input" data-range="mobileColumns" value="${settings.mobileColumns}">
        </div>
        ${segmentedRow('gridGap', 'Grid Spacing', 'Gap between thumbnails', [
          { value: 'tight', label: 'Tight' },
          { value: 'normal', label: 'Normal' },
          { value: 'relaxed', label: 'Relaxed' },
        ])}
        ${toggleRow('showVideoDuration', 'Show Video Duration Pills', 'Display video length badges in grid')}
        ${toggleRow('showFavoriteHearts', 'Show Favorite Hearts', 'Display heart toggle overlay on thumbnails')}
        ${toggleRow('showHoverCaptions', 'Show Hover Captions', 'Reveal date and filename on thumbnail hover')}
      </div>
    `;
  } else if (activeTab === 'viewer') {
    panels.innerHTML = `
      <div class="settings-section">
        ${toggleRow('lightboxAmbient', 'Ambient Blurred Backdrop', 'Tint the Lightbox background using the active photo')}
        ${toggleRow('lightboxFilmstrip', 'Bottom Thumbnail Filmstrip', 'Show a scrubbable thumbnail strip below the viewer')}
        ${toggleRow('videoAutoplay', 'Autoplay Videos', 'Start video playback automatically on Lightbox open')}
        ${toggleRow('videoMuted', 'Start Videos Muted', 'Mute video audio by default when opening')}
        ${toggleRow('videoLoopShort', 'Loop Short Clips (<15s)', 'Automatically loop Live Photos and short video clips')}
        ${segmentedRow('slideshowInterval', 'Slideshow Interval', 'Time per slide during Lightbox slideshow playback', [
          { value: 3, label: '3s' },
          { value: 5, label: '5s' },
          { value: 8, label: '8s' },
          { value: 12, label: '12s' },
        ])}
        ${toggleRow('slideshowKenBurns', 'Ken Burns Pan & Zoom', 'Subtle motion effect during Lightbox slideshow')}
      </div>
    `;
  } else if (activeTab === 'navigation') {
    panels.innerHTML = `
      <div class="settings-section">
        ${segmentedRow('defaultView', 'Default Startup View', 'View opened automatically when loading Gallery', [
          { value: 'photos', label: 'Photos' },
          { value: 'timeline', label: 'Timeline' },
          { value: 'people', label: 'People' },
          { value: 'places', label: 'Places' },
          { value: 'favorites', label: 'Favorites' },
        ])}
        ${segmentedRow('defaultTimelineMode', 'Default Timeline Mode', 'Initial grouping when opening Timeline', [
          { value: 'month', label: 'Month' },
          { value: 'day', label: 'Day' },
          { value: 'continuous', label: 'Stream' },
        ])}
        ${segmentedRow('defaultMapLayer', 'Default Places Map Layer', 'Google Maps tile style in Places explorer', [
          { value: 'roadmap', label: 'Map' },
          { value: 'satellite', label: 'Satellite' },
          { value: 'terrain', label: 'Terrain' },
        ])}
      </div>
    `;
  } else if (activeTab === 'performance') {
    const st = state.stats || {};
    const ai = state.aiStatus || {};
    panels.innerHTML = `
      <div class="settings-section">
        ${segmentedRow('prefetchProfile', 'Image Prefetch Profile', 'Tunes off-screen preload margin and concurrent thumbnail requests (capped <= 8)', [
          { value: 'conservative', label: 'Battery' },
          { value: 'balanced', label: 'Balanced' },
          { value: 'aggressive', label: 'LAN Fast' },
        ])}

        <div class="server-card">
          <div class="server-card-header">
            <strong>Library Statistics</strong>
            <button type="button" id="settings-rescan-btn" class="btn-chip">Rescan Library</button>
          </div>
          <div class="server-stats-grid">
            <div class="stat-box"><span class="stat-num">${fmtNum(st.total || 0)}</span><span class="stat-lbl">Total Items</span></div>
            <div class="stat-box"><span class="stat-num">${fmtNum(st.photos || 0)}</span><span class="stat-lbl">Photos</span></div>
            <div class="stat-box"><span class="stat-num">${fmtNum(st.videos || 0)}</span><span class="stat-lbl">Videos</span></div>
            <div class="stat-box"><span class="stat-num">${st.totalSizeHuman || '0 B'}</span><span class="stat-lbl">Storage</span></div>
            <div class="stat-box"><span class="stat-num">${fmtNum(st.favoritesCount || 0)}</span><span class="stat-lbl">Favorites</span></div>
            <div class="stat-box"><span class="stat-num">${fmtNum(st.albumsCount || 0)}</span><span class="stat-lbl">Albums</span></div>
          </div>
        </div>

        <div class="server-card">
          <div class="server-card-header">
            <div style="display:flex;align-items:center;gap:8px;">
              <span class="ai-dot" style="background:${ai.running ? 'var(--success)' : 'var(--text-muted)'}"></span>
              <strong>Background Face Indexer</strong>
            </div>
            <div style="display:flex;gap:6px;">
              <button type="button" id="settings-ai-start-btn" class="btn-chip btn-chip-accent">Start</button>
              <button type="button" id="settings-ai-stop-btn" class="btn-chip">Stop</button>
            </div>
          </div>
          <div class="ai-readout">
            <span>Status: <strong>${ai.running ? `Running (PID ${ai.pid || '—'})` : 'Stopped'}</strong></span>
            <span>Progress: <strong>${ai.scanned || 0} / ${ai.totalPhotos || 0} (${ai.progress || 0}%)</strong></span>
            <span>Faces: <strong>${ai.facesFound || 0}</strong> · People: <strong>${ai.peopleCount || 0}</strong></span>
            <span>Last heartbeat: <strong>${ai.lastActivity || '—'}</strong></span>
          </div>
        </div>
      </div>
    `;
  }

  bindPanelEvents(panels);
}

function bindPanelEvents(panels) {
  panels.querySelectorAll('input[data-setting]').forEach((input) => {
    input.addEventListener('change', () => {
      saveSettings({ [input.dataset.setting]: input.checked });
    });
  });

  panels.querySelectorAll('[data-setting-seg]').forEach((group) => {
    const key = group.dataset.settingSeg;
    group.querySelectorAll('.seg-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const raw = btn.dataset.val;
        const val = key === 'slideshowInterval' ? Number(raw) : raw;
        saveSettings({ [key]: val });
        group.querySelectorAll('.seg-btn').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
      });
    });
  });

  panels.querySelectorAll('[data-accent-pick]').forEach((btn) => {
    btn.addEventListener('click', () => {
      saveSettings({ accent: btn.dataset.accentPick });
      panels.querySelectorAll('[data-accent-pick]').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
    });
  });

  panels.querySelectorAll('input[data-range]').forEach((slider) => {
    slider.addEventListener('input', () => {
      const key = slider.dataset.range;
      const val = Number(slider.value);
      saveSettings({ [key]: val });
      const labelEl = document.getElementById(key === 'desktopColumns' ? 'val-desk-cols' : 'val-mob-cols');
      if (labelEl) labelEl.textContent = String(val);
    });
  });

  const rescanBtn = document.getElementById('settings-rescan-btn');
  if (rescanBtn) {
    rescanBtn.addEventListener('click', () => {
      closeSettings();
      if (callbacks.onTriggerScan) callbacks.onTriggerScan();
    });
  }

  const aiStartBtn = document.getElementById('settings-ai-start-btn');
  const aiStopBtn = document.getElementById('settings-ai-stop-btn');
  if (aiStartBtn) {
    aiStartBtn.addEventListener('click', async () => {
      await api.startAiDaemon();
      showToast('Background face indexer started');
      if (callbacks.onRefreshStatus) await callbacks.onRefreshStatus();
      renderPanel();
    });
  }
  if (aiStopBtn) {
    aiStopBtn.addEventListener('click', async () => {
      await api.stopAiDaemon();
      showToast('Stop signal sent to face indexer');
      setTimeout(async () => {
        if (callbacks.onRefreshStatus) await callbacks.onRefreshStatus();
        renderPanel();
      }, 600);
    });
  }
}

export function openSettings(tab = activeTab) {
  activeTab = tab;
  document.querySelectorAll('#settings-tabs .settings-tab').forEach((t) => {
    t.classList.toggle('active', t.dataset.stab === activeTab);
  });
  renderPanel();
  document.getElementById('settings-modal')?.classList.remove('hidden');
}

export function closeSettings() {
  document.getElementById('settings-modal')?.classList.add('hidden');
}

export function initSettingsModal(cbs = {}) {
  callbacks = cbs;

  document.querySelectorAll('#settings-tabs .settings-tab').forEach((tab) => {
    tab.addEventListener('click', () => {
      activeTab = tab.dataset.stab;
      document.querySelectorAll('#settings-tabs .settings-tab').forEach((t) => {
        t.classList.toggle('active', t.dataset.stab === activeTab);
      });
      renderPanel();
    });
  });

  document.getElementById('settings-reset-btn')?.addEventListener('click', () => {
    resetSettings();
    renderPanel();
    showToast('Settings reset to defaults');
  });

  document.getElementById('settings-export-btn')?.addEventListener('click', () => {
    const blob = new Blob([exportSettingsJson()], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'gallery-settings.json';
    a.click();
    URL.revokeObjectURL(url);
  });

  document.getElementById('settings-import-input')?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      importSettingsJson(text);
      renderPanel();
      showToast('Settings imported');
    } catch (err) {
      showToast(`Import failed: ${err.message}`);
    }
    e.target.value = '';
  });
}
