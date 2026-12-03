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

async function loadCleanupAndPrivacyData() {
  const sharesBox = document.getElementById('settings-shares-list');
  try {
    const [cfg, sh] = await Promise.all([api.fetchConfig(), api.fetchShares()]);
    state.config = { ...(state.config || {}), ...cfg };
    if (sharesBox) {
      const shares = sh.shares || [];
      if (shares.length === 0) {
        sharesBox.innerHTML = '<p class="text-muted" style="font-size:12.5px;">No active share links created yet.</p>';
      } else {
        sharesBox.innerHTML = shares
          .map(
            (s) => `
          <div class="share-manage-row">
            <div style="min-width:0;flex:1;">
              <strong style="font-size:13px;">${s.title}</strong>
              <div class="text-muted" style="font-size:11.5px;">
                ${s.itemCount} items · ${s.views} views · ${s.hasPasscode ? 'Passcode' : 'Open'} · ${
              s.expired ? 'Expired' : s.expiresAt ? `Expires ${new Date(s.expiresAt).toLocaleDateString()}` : 'Never expires'
            }
              </div>
            </div>
            <div style="display:flex;gap:6px;flex-shrink:0;">
              <button type="button" class="btn-chip" data-copy-share="${s.url}">Copy</button>
              <button type="button" class="btn-chip btn-chip-danger" data-revoke-share="${s.token}">Revoke</button>
            </div>
          </div>`
          )
          .join('');
        sharesBox.querySelectorAll('[data-copy-share]').forEach((b) => {
          b.addEventListener('click', async () => {
            const full = `${window.location.origin}${b.dataset.copyShare}`;
            await navigator.clipboard?.writeText(full).catch(() => {});
            showToast('Share URL copied');
          });
        });
        sharesBox.querySelectorAll('[data-revoke-share]').forEach((b) => {
          b.addEventListener('click', async () => {
            await api.deleteShare(b.dataset.revokeShare);
            showToast('Share link revoked');
            loadCleanupAndPrivacyData();
          });
        });
      }
    }
  } catch (_) {}
}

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
          { value: 'albums', label: 'Albums' },
          { value: 'stats', label: 'Stats' },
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
  } else if (activeTab === 'cleanup') {
    const srv = state.config?.appSettings || {};
    const retDays = srv.trash_retention_days || '30';
    const autoPurge = srv.trash_auto_purge !== '0';
    const dupSens = srv.duplicate_sensitivity || 'balanced';
    const clutterMode = srv.clutter_default_mode || 'move_folder_album';
    const clutterBase = srv.clutter_base_folder || '_Organized';
    const hideArchived = srv.clutter_hide_from_main !== '0';
    const autoLock = srv.hidden_auto_lock_minutes || '5';
    const hasPin = Boolean(state.config?.hasHiddenPin);

    panels.innerHTML = `
      <div class="settings-section">
        <div class="server-card">
          <strong>Recycle Bin</strong>
          <div class="setting-row setting-row-col">
            <div class="setting-info"><span class="setting-title">Retention Period</span><span class="setting-desc">Days before deleted items in .gallery_trash are permanently purged</span></div>
            <div class="segmented-control" data-server-seg="trash_retention_days">
              ${['7', '14', '30', '60'].map((d) => `<button type="button" class="${retDays === d ? 'active' : ''}" data-sval="${d}">${d} Days</button>`).join('')}
            </div>
          </div>
          <label class="setting-row">
            <div class="setting-info"><span class="setting-title">Auto-Purge Expired Trash</span><span class="setting-desc">Automatically remove items older than retention period</span></div>
            <input type="checkbox" class="toggle-switch" data-server-toggle="trash_auto_purge" ${autoPurge ? 'checked' : ''}>
          </label>
        </div>

        <div class="server-card">
          <strong>Duplicate Detection &amp; Clutter Organizer</strong>
          <div class="setting-row setting-row-col">
            <div class="setting-info"><span class="setting-title">Visual Similarity Sensitivity</span><span class="setting-desc">Controls Hamming threshold on 64-bit perceptual dHashes</span></div>
            <div class="segmented-control" data-server-seg="duplicate_sensitivity">
              ${[['strict', 'Strict'], ['balanced', 'Balanced'], ['loose', 'Loose']].map(([k, l]) => `<button type="button" class="${dupSens === k ? 'active' : ''}" data-sval="${k}">${l}</button>`).join('')}
            </div>
          </div>
          <div class="setting-row setting-row-col">
            <div class="setting-info"><span class="setting-title">Default Clutter Confirmation Mode</span></div>
            <div class="segmented-control" data-server-seg="clutter_default_mode">
              <button type="button" class="${clutterMode === 'move_folder_album' ? 'active' : ''}" data-sval="move_folder_album">Move to Folder + Album</button>
              <button type="button" class="${clutterMode === 'album_only' ? 'active' : ''}" data-sval="album_only">Album Only</button>
            </div>
          </div>
          <div class="setting-row">
            <div class="setting-info"><span class="setting-title">Organized Base Folder</span><span class="setting-desc">Relative subfolder inside MEDIA_PATH</span></div>
            <div style="display:flex;gap:6px;">
              <input id="setting-clutter-base" type="text" class="input-field" style="width:150px;" value="${clutterBase}">
              <button type="button" id="setting-clutter-base-save" class="btn-chip">Save</button>
            </div>
          </div>
          <label class="setting-row">
            <div class="setting-info"><span class="setting-title">Archive Organized Clutter from Main Stream</span><span class="setting-desc">Hide confirmed documents/screenshots from Photos while keeping in Albums</span></div>
            <input type="checkbox" class="toggle-switch" data-server-toggle="clutter_hide_from_main" ${hideArchived ? 'checked' : ''}>
          </label>
        </div>

        <div class="server-card">
          <strong>Privacy &amp; Hidden Folder</strong>
          <div class="setting-row setting-row-col">
            <div class="setting-info"><span class="setting-title">${hasPin ? 'Change Hidden PIN' : 'Set Hidden PIN'}</span><span class="setting-desc">Uses salted scrypt verification with HttpOnly session cookie</span></div>
            <div style="display:flex;gap:8px;flex-wrap:wrap;width:100%;">
              ${hasPin ? '<input id="settings-cur-pin" type="password" class="input-field" style="flex:1;min-width:120px;" placeholder="Current PIN...">' : ''}
              <input id="settings-new-pin" type="password" class="input-field" style="flex:1;min-width:120px;" placeholder="New PIN (4+ chars)...">
              <button type="button" id="settings-save-pin-btn" class="btn-chip btn-chip-accent">${hasPin ? 'Change PIN' : 'Set PIN'}</button>
            </div>
          </div>
          <div class="setting-row setting-row-col">
            <div class="setting-info"><span class="setting-title">Auto-Lock Timeout</span></div>
            <div class="segmented-control" data-server-seg="hidden_auto_lock_minutes">
              ${[['1', '1m'], ['5', '5m'], ['15', '15m'], ['0', 'On Tab Switch']].map(([v, l]) => `<button type="button" class="${autoLock === v ? 'active' : ''}" data-sval="${v}">${l}</button>`).join('')}
            </div>
          </div>
          ${toggleRow('hideSidebarHiddenEntry', 'Hide "Hidden" from Sidebar', 'Access vault from Settings or press Ctrl/Cmd + Shift + H')}
        </div>

        <div class="server-card">
          <strong>Active Shared Links</strong>
          <div id="settings-shares-list" style="display:flex;flex-direction:column;gap:8px;">
            <span class="text-muted" style="font-size:12px;">Loading active shares…</span>
          </div>
        </div>
      </div>
    `;
    loadCleanupAndPrivacyData();
  } else if (activeTab === 'performance') {
    const st = state.stats || {};
    const workers = state.aiStatus?.workers || {
      face: {
        label: 'Face Recognition',
        running: state.aiStatus?.running,
        pid: state.aiStatus?.pid,
        processed: state.aiStatus?.scanned || 0,
        total: state.aiStatus?.totalPhotos || 0,
        progress: state.aiStatus?.progress || 0,
        lastActivity: state.aiStatus?.lastActivity,
      },
    };
    const workerCards = ['face', 'location', 'caption', 'duplicate', 'clutter'].map((wk) => {
      const w = workers[wk] || {};
      return `
        <div class="server-card">
          <div class="server-card-header">
            <div style="display:flex;align-items:center;gap:8px;">
              <span class="ai-dot ${w.running ? (w.currentFile ? 'indexing' : 'ready') : ''}"></span>
              <strong>${w.label || wk}</strong>
            </div>
            <div style="display:flex;gap:6px;">
              <button type="button" class="btn-chip btn-chip-accent" data-worker-start="${wk}">Start</button>
              <button type="button" class="btn-chip" data-worker-stop="${wk}">Stop</button>
            </div>
          </div>
          <div class="ai-readout">
            <span>Status: <strong>${w.running ? `Running (PID ${w.pid || '—'})` : 'Stopped'}</strong></span> ·
            <span>Progress: <strong>${fmtNum(w.processed || 0)} / ${fmtNum(w.total || 0)} (${w.progress || 0}%)</strong></span>
            ${w.activeModel ? ` · <span>Model: <strong>${w.activeModel}</strong></span>` : ''}
          </div>
        </div>
      `;
    }).join('');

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
            <div style="display:flex;gap:6px;flex-wrap:wrap;">
              <button type="button" id="settings-regen-captions-btn" class="btn-chip">Regenerate Captions</button>
              <button type="button" id="settings-rescan-btn" class="btn-chip">Rescan Library</button>
            </div>
          </div>
          <div class="server-stats-grid">
            <div class="stat-box"><span class="stat-num">${fmtNum(st.total || 0)}</span><span class="stat-lbl">Total Items</span></div>
            <div class="stat-box"><span class="stat-num">${fmtNum(st.photos || 0)}</span><span class="stat-lbl">Photos</span></div>
            <div class="stat-box"><span class="stat-num">${fmtNum(st.videos || 0)}</span><span class="stat-lbl">Videos</span></div>
            <div class="stat-box"><span class="stat-num">${st.totalSizeHuman || '0 B'}</span><span class="stat-lbl">Storage</span></div>
            <div class="stat-box"><span class="stat-num">${fmtNum(st.captionedCount || 0)}</span><span class="stat-lbl">Captioned</span></div>
            <div class="stat-box"><span class="stat-num">${fmtNum(st.albumsCount || 0)}</span><span class="stat-lbl">Albums</span></div>
          </div>
        </div>

        ${workerCards}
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

  const regenCaptionsBtn = document.getElementById('settings-regen-captions-btn');
  if (regenCaptionsBtn) {
    regenCaptionsBtn.addEventListener('click', async () => {
      try {
        const res = await api.regenerateAllCaptions();
        showToast(`Queued ${res.affected || 0} items for caption refresh`);
        if (callbacks.onRefreshStatus) await callbacks.onRefreshStatus();
        renderPanel();
      } catch (err) {
        showToast(`Failed: ${err.message}`);
      }
    });
  }

  panels.querySelectorAll('[data-worker-start]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const worker = btn.dataset.workerStart;
      await api.startAiWorker(worker);
      showToast(`Started background ${worker} daemon`);
      setTimeout(async () => {
        if (callbacks.onRefreshStatus) await callbacks.onRefreshStatus();
        renderPanel();
      }, 450);
    });
  });

  panels.querySelectorAll('[data-worker-stop]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const worker = btn.dataset.workerStop;
      await api.stopAiWorker(worker);
      showToast(`Stop signal sent to ${worker} daemon`);
      setTimeout(async () => {
        if (callbacks.onRefreshStatus) await callbacks.onRefreshStatus();
        renderPanel();
      }, 600);
    });
  });

  panels.querySelectorAll('[data-server-seg]').forEach((group) => {
    const key = group.dataset.serverSeg;
    group.querySelectorAll('button[data-sval]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const val = btn.dataset.sval;
        const res = await api.updateServerSettings({ [key]: val });
        state.config.appSettings = res.appSettings;
        group.querySelectorAll('button').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        showToast('Server setting updated');
      });
    });
  });

  panels.querySelectorAll('input[data-server-toggle]').forEach((inp) => {
    inp.addEventListener('change', async () => {
      const res = await api.updateServerSettings({ [inp.dataset.serverToggle]: inp.checked ? '1' : '0' });
      state.config.appSettings = res.appSettings;
      showToast('Server setting updated');
    });
  });

  document.getElementById('setting-clutter-base-save')?.addEventListener('click', async () => {
    const val = document.getElementById('setting-clutter-base')?.value.trim();
    if (!val) return;
    try {
      const res = await api.updateServerSettings({ clutter_base_folder: val });
      state.config.appSettings = res.appSettings;
      showToast(`Updated base folder to ${res.appSettings.clutter_base_folder}`);
    } catch (err) {
      showToast(`Invalid folder: ${err.message}`);
    }
  });

  document.getElementById('settings-save-pin-btn')?.addEventListener('click', async () => {
    const newPin = document.getElementById('settings-new-pin')?.value.trim() || '';
    const curPin = document.getElementById('settings-cur-pin')?.value.trim() || null;
    try {
      await api.setHiddenPin(newPin, curPin);
      state.config.hasHiddenPin = true;
      state.hidden.hasPin = true;
      state.hidden.unlocked = true;
      showToast('Hidden Folder PIN saved');
      renderPanel();
    } catch (err) {
      showToast(`PIN update failed: ${err.message}`);
    }
  });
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
