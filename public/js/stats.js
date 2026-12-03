/**
 * Dedicated App Stats & 3-Daemon AI Dashboard
 * Renders KPI summaries, zero-dependency responsive SVG charts, and live AI controls.
 */
import * as api from './api.js';
import { state } from './state.js';
import { showToast, fmtNum } from './grid.js';

let refreshTimer = null;
let callbacks = {};
let isLoading = false;

function formatRelHeartbeat(isoOrAgeSec, ageSecRaw) {
  const age = typeof ageSecRaw === 'number' ? ageSecRaw : null;
  if (age !== null && age >= 0) {
    if (age < 5) return 'Just now';
    if (age < 60) return `${Math.round(age)}s ago`;
    if (age < 3600) return `${Math.round(age / 60)}m ago`;
    return `${Math.round(age / 3600)}h ago`;
  }
  return isoOrAgeSec || '—';
}

function buildMonthlyActivitySvg(months = []) {
  if (!months || months.length === 0) {
    return '<div class="stats-empty-chart">No timeline activity data yet</div>';
  }
  const w = 620;
  const h = 190;
  const padL = 36;
  const padR = 12;
  const padT = 14;
  const padB = 34;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;
  const maxVal = Math.max(10, ...months.map(m => m.total || 0));
  const barStep = plotW / months.length;
  const barW = Math.max(8, Math.min(34, barStep * 0.62));

  const gridLines = [0, 0.5, 1].map((f) => {
    const y = padT + plotH * (1 - f);
    const val = Math.round(maxVal * f);
    return `
      <line x1="${padL}" y1="${y.toFixed(1)}" x2="${w - padR}" y2="${y.toFixed(1)}" stroke="currentColor" stroke-opacity="0.1" stroke-dasharray="3 3"/>
      <text x="${padL - 6}" y="${(y + 3).toFixed(1)}" text-anchor="end" font-size="10" fill="currentColor" opacity="0.55">${fmtNum(val)}</text>
    `;
  }).join('');

  const bars = months.map((m, idx) => {
    const cx = padL + idx * barStep + barStep / 2;
    const x = cx - barW / 2;
    const photoH = ((m.photos || 0) / maxVal) * plotH;
    const videoH = ((m.videos || 0) / maxVal) * plotH;
    const yVideo = padT + plotH - videoH;
    const yPhoto = yVideo - photoH;
    const shortLbl = String(m.ym || '').slice(2); // YY-MM

    return `
      <g class="svg-bar-group">
        <title>${m.ym}: ${m.photos || 0} photos, ${m.videos || 0} videos</title>
        ${photoH > 0 ? `<rect x="${x.toFixed(1)}" y="${yPhoto.toFixed(1)}" width="${barW.toFixed(1)}" height="${Math.max(1.5, photoH).toFixed(1)}" rx="3" fill="var(--accent)"/>` : ''}
        ${videoH > 0 ? `<rect x="${x.toFixed(1)}" y="${yVideo.toFixed(1)}" width="${barW.toFixed(1)}" height="${Math.max(1.5, videoH).toFixed(1)}" rx="2" fill="var(--accent-bright)" opacity="0.52"/>` : ''}
        ${months.length <= 12 || idx % 2 === 0 ? `<text x="${cx.toFixed(1)}" y="${h - 10}" text-anchor="middle" font-size="10" fill="currentColor" opacity="0.65">${shortLbl}</text>` : ''}
      </g>
    `;
  }).join('');

  return `
    <svg class="stats-svg-chart" viewBox="0 0 ${w} ${h}" role="img" aria-label="Monthly media activity">
      ${gridLines}
      ${bars}
    </svg>
    <div class="stats-chart-legend">
      <span><i class="legend-dot" style="background:var(--accent)"></i> Photos</span>
      <span><i class="legend-dot" style="background:var(--accent-bright);opacity:0.55"></i> Videos</span>
    </div>
  `;
}

function buildLocationDonutSvg(loc) {
  const verified = loc.verifiedCount || 0;
  const predicted = loc.predictedCount || 0;
  const unlocated = loc.unlocatedCount || 0;
  const total = Math.max(1, verified + predicted + unlocated);

  const r = 46;
  const c = 2 * Math.PI * r;
  const segs = [
    { val: verified, color: 'var(--success)', label: 'Verified GPS' },
    { val: predicted, color: 'var(--accent)', label: 'AI Suggested' },
    { val: unlocated, color: 'rgba(128,138,160,0.28)', label: 'Unlocated' },
  ];

  let offset = 0;
  const arcs = segs
    .filter(s => s.val > 0)
    .map(s => {
      const len = (s.val / total) * c;
      const svg = `<circle cx="64" cy="64" r="${r}" fill="none" stroke="${s.color}" stroke-width="15" stroke-dasharray="${len.toFixed(2)} ${(c - len).toFixed(2)}" stroke-dashoffset="${(-offset).toFixed(2)}" transform="rotate(-90 64 64)"/>`;
      offset += len;
      return svg;
    })
    .join('');

  const pctLocated = Math.round(((verified + predicted) / total) * 100);

  return `
    <div class="stats-donut-wrap">
      <svg width="128" height="128" viewBox="0 0 128 128" role="img" aria-label="Location coverage breakdown">
        <circle cx="64" cy="64" r="${r}" fill="none" stroke="rgba(128,138,160,0.12)" stroke-width="15"/>
        ${arcs}
        <text x="64" y="61" text-anchor="middle" font-size="18" font-weight="700" fill="currentColor">${pctLocated}%</text>
        <text x="64" y="76" text-anchor="middle" font-size="10" fill="currentColor" opacity="0.65">Located</text>
      </svg>
      <div class="stats-donut-legend">
        <div class="stats-legend-row">
          <span><i class="legend-dot" style="background:var(--success)"></i> Verified GPS</span>
          <strong class="tabular">${fmtNum(verified)}</strong>
        </div>
        <div class="stats-legend-row">
          <span><i class="legend-dot" style="background:var(--accent)"></i> AI Suggested</span>
          <strong class="tabular">${fmtNum(predicted)}</strong>
        </div>
        <div class="stats-legend-row">
          <span><i class="legend-dot" style="background:rgba(128,138,160,0.45)"></i> Unlocated</span>
          <strong class="tabular">${fmtNum(unlocated)}</strong>
        </div>
        ${loc.predictedEditedCount > 0 ? `<div class="stats-legend-sub">${loc.predictedEditedCount} manually verified pins · ${loc.predictedRemovedCount} dismissed</div>` : ''}
      </div>
    </div>
  `;
}

function renderDaemonCard(key, w) {
  const info = w || {};
  const statusClass = info.status === 'error' ? 'error' : info.running ? (info.currentFile ? 'indexing' : 'ready') : 'stopped';
  const statusText = !info.running
    ? 'Stopped'
    : info.currentFile
    ? `Active · ${info.currentFile}`
    : 'Idle (Watching)';

  return `
    <div class="daemon-card">
      <div class="daemon-card-head">
        <div class="daemon-title-wrap">
          <span class="ai-dot ${statusClass}"></span>
          <div>
            <div class="daemon-name">${info.label || key}</div>
            <div class="daemon-model">${info.activeModel || '—'}</div>
          </div>
        </div>
        <div class="daemon-actions">
          <button type="button" class="btn-chip ${!info.running ? 'btn-chip-accent' : ''}" data-daemon-start="${key}">Start</button>
          <button type="button" class="btn-chip" data-daemon-stop="${key}">Stop</button>
        </div>
      </div>

      <div class="daemon-progress-row">
        <div class="daemon-progress-bar">
          <div class="daemon-progress-fill" style="width:${info.progress || 0}%"></div>
        </div>
        <span class="daemon-pct tabular">${info.progress || 0}%</span>
      </div>

      <div class="daemon-meta-grid">
        <div><span class="text-muted">Status</span><strong title="${statusText}">${info.running ? `PID ${info.pid || '—'}` : 'Stopped'}</strong></div>
        <div><span class="text-muted">Processed</span><strong class="tabular">${fmtNum(info.processed || 0)} / ${fmtNum(info.total || 0)}</strong></div>
        <div><span class="text-muted">Speed</span><strong class="tabular">${info.avgMsPerItem ? `${info.avgMsPerItem} ms/item` : '—'}</strong></div>
        <div><span class="text-muted">Heartbeat</span><strong>${formatRelHeartbeat(info.lastActivity, info.heartbeatAgeSec)}</strong></div>
        <div><span class="text-muted">Errors</span><strong class="tabular">${info.errors || 0}</strong></div>
        <div><span class="text-muted">Activity</span><strong class="daemon-file-txt">${statusText}</strong></div>
      </div>
      ${info.lastError ? `<div class="daemon-last-error">Last error: ${info.lastError}</div>` : ''}
    </div>
  `;
}

function renderDashboard(data) {
  const container = document.getElementById('stats-dashboard');
  if (!container) return;

  const ov = data.overview || {};
  const act = data.activity || {};
  const loc = data.locations || {};
  const ppl = data.people || {};
  const cap = data.captionsAndAlbums || {};
  const daemons = data.daemons || {};
  const hy = data.hygiene || {};
  const cs = ov.cacheSizes || {};

  const maxYearTotal = Math.max(1, ...(act.byYear || []).map(y => y.total || 0));
  const maxCatFaces = Math.max(1, ...(ppl.categories || []).map(c => c.face_count || 0));

  container.innerHTML = `
    <div class="view-header">
      <div class="view-header-left">
        <h2 class="view-title">Stats & AI Indexers</h2>
        <span class="view-subtitle">Library analytics, cache footprint & independent background daemons</span>
      </div>
      <div class="view-header-actions">
        <button type="button" id="stats-regen-captions-btn" class="btn-chip">Regenerate All Captions</button>
        <button type="button" id="stats-rescan-btn" class="btn-chip btn-chip-accent">${ov.scanInProgress ? 'Scanning...' : 'Rescan Library'}</button>
      </div>
    </div>

    <div class="stats-kpi-grid">
      <div class="stats-kpi-card">
        <div class="stats-kpi-label">Library Media</div>
        <div class="stats-kpi-value tabular">${fmtNum(ov.total || 0)}</div>
        <div class="stats-kpi-sub">${fmtNum(ov.photos || 0)} photos · ${fmtNum(ov.videos || 0)} videos · ${ov.totalSizeHuman || '0 B'}</div>
      </div>
      <div class="stats-kpi-card">
        <div class="stats-kpi-label">Cache Footprint</div>
        <div class="stats-kpi-value tabular">${cs.totalCacheHuman || '0 B'}</div>
        <div class="stats-kpi-sub">Thumbs ${cs.thumbsHuman || '0 B'} · Previews ${cs.previewsHuman || '0 B'} · DB ${cs.dbHuman || '0 B'}</div>
      </div>
      <div class="stats-kpi-card">
        <div class="stats-kpi-label">AI & User Captions</div>
        <div class="stats-kpi-value tabular">${fmtNum(cap.totalCaptioned || 0)}</div>
        <div class="stats-kpi-sub">${fmtNum(cap.aiCaptioned || 0)} AI · ${fmtNum(cap.userEdited || 0)} edited · ${cap.activeModel || 'fastvlm'}</div>
      </div>
      <div class="stats-kpi-card">
        <div class="stats-kpi-label">Albums & Favorites</div>
        <div class="stats-kpi-value tabular">${fmtNum(ov.albumsCount || 0)} <small>/ ${fmtNum(ov.favoritesCount || 0)} favs</small></div>
        <div class="stats-kpi-sub">${cap.suggestedAlbumsCount || 0} smart album suggestions ready</div>
      </div>
    </div>

    <div class="stats-section-block">
      <h3 class="stats-section-title">Storage &amp; Hygiene</h3>
      <div class="hygiene-grid">
        <button type="button" class="hygiene-card" data-stats-tab="trash">
          <div class="stats-kpi-label">Recycle Bin (30-Day Recovery)</div>
          <div class="stats-kpi-value tabular">${hy.trashSizeHuman || '0 B'}</div>
          <div class="stats-kpi-sub">${fmtNum(hy.trashCount || 0)} trashed item${hy.trashCount === 1 ? '' : 's'} · Retention ${hy.retentionDays || 30}d</div>
        </button>
        <button type="button" class="hygiene-card" data-stats-tab="duplicates">
          <div class="stats-kpi-label">Potential Duplicate Savings</div>
          <div class="stats-kpi-value tabular">${hy.duplicateReclaimableHuman || '0 B'}</div>
          <div class="stats-kpi-sub">${fmtNum(hy.duplicateGroupsCount || 0)} groups (${fmtNum(hy.duplicateExactCount || 0)} exact · ${fmtNum(hy.duplicateSimilarCount || 0)} similar)</div>
        </button>
        <button type="button" class="hygiene-card" data-stats-tab="clutter">
          <div class="stats-kpi-label">Clutter &amp; Documents Queue</div>
          <div class="stats-kpi-value tabular">${fmtNum(hy.clutterPendingCount || 0)}</div>
          <div class="stats-kpi-sub">${fmtNum(hy.clutterByCategory?.documents || 0)} docs · ${fmtNum(hy.clutterByCategory?.screenshots || 0)} screenshots · ${fmtNum(hy.clutterByCategory?.chat_saved || 0)} chat</div>
        </button>
      </div>
    </div>

    <div class="stats-section-block">
      <h3 class="stats-section-title">Independent Background AI Daemons</h3>
      <div class="daemons-grid">
        ${renderDaemonCard('face', daemons.face)}
        ${renderDaemonCard('location', daemons.location)}
        ${renderDaemonCard('caption', daemons.caption)}
        ${renderDaemonCard('duplicate', daemons.duplicate)}
        ${renderDaemonCard('clutter', daemons.clutter)}
      </div>
    </div>

    <div class="stats-charts-grid">
      <div class="stats-panel stats-panel-wide">
        <div class="stats-panel-head">
          <h4>Activity (Recent Months)</h4>
        </div>
        ${buildMonthlyActivitySvg(act.last12Months)}
      </div>

      <div class="stats-panel">
        <div class="stats-panel-head">
          <h4>Location Coverage</h4>
          <span class="view-subtitle">${fmtNum(loc.distinctPlacesCount || 0)} places</span>
        </div>
        ${buildLocationDonutSvg(loc)}
      </div>

      <div class="stats-panel">
        <div class="stats-panel-head">
          <h4>Media by Year</h4>
        </div>
        <div class="stats-bars-list">
          ${(act.byYear || []).slice(0, 8).map(y => `
            <div class="stats-bar-item">
              <span class="stats-bar-lbl">${y.year}</span>
              <div class="stats-bar-track"><div class="stats-bar-fill" style="width:${Math.max(4, Math.round((y.total / maxYearTotal) * 100))}%"></div></div>
              <span class="stats-bar-val tabular">${fmtNum(y.total)}</span>
            </div>
          `).join('') || '<p class="text-muted">No dated items</p>'}
        </div>
      </div>

      <div class="stats-panel">
        <div class="stats-panel-head">
          <h4>People & Categories</h4>
          <span class="view-subtitle">${ppl.namedCount || 0} named / ${ppl.totalClusters || 0} total</span>
        </div>
        <div class="stats-bars-list" style="margin-bottom:12px;">
          ${(ppl.categories || []).slice(0, 6).map(c => `
            <div class="stats-bar-item">
              <span class="stats-bar-lbl">${c.category} (${c.people_count})</span>
              <div class="stats-bar-track"><div class="stats-bar-fill" style="width:${Math.max(4, Math.round((c.face_count / maxCatFaces) * 100))}%"></div></div>
              <span class="stats-bar-val tabular">${fmtNum(c.face_count)} faces</span>
            </div>
          `).join('')}
        </div>
        <div class="stats-top-people">
          ${(ppl.topPeople || []).map(p => `
            <button type="button" class="stats-person-chip" data-stats-person="${p.id}" title="${p.name}">
              ${p.avatarUrl ? `<img src="${p.avatarUrl}" alt="">` : ''}
              <span>${p.name}</span>
              <small class="tabular">${fmtNum(p.photoCount)}</small>
            </button>
          `).join('')}
        </div>
      </div>

      <div class="stats-panel">
        <div class="stats-panel-head">
          <h4>File Formats</h4>
        </div>
        <div class="stats-formats-grid">
          ${(ov.formatBreakdown || []).map(f => `
            <div class="stats-format-pill">
              <strong>.${f.ext}</strong>
              <span class="tabular">${fmtNum(f.count)}</span>
              <small class="text-muted">${f.sizeHuman}</small>
            </div>
          `).join('')}
        </div>
      </div>
    </div>
  `;

  bindStatsEvents(container);
}

function bindStatsEvents(container) {
  container.querySelectorAll('[data-daemon-start]').forEach(btn => {
    btn.addEventListener('click', async () => {
      const worker = btn.dataset.daemonStart;
      try {
        await api.startAiWorker(worker);
        showToast(`Started ${worker} daemon`);
        setTimeout(() => loadStatsDashboard(true), 450);
      } catch (err) {
        showToast(`Failed to start ${worker}: ${err.message}`);
      }
    });
  });

  container.querySelectorAll('[data-daemon-stop]').forEach(btn => {
    btn.addEventListener('click', async () => {
      const worker = btn.dataset.daemonStop;
      try {
        await api.stopAiWorker(worker);
        showToast(`Stopping ${worker} daemon`);
        setTimeout(() => loadStatsDashboard(true), 600);
      } catch (err) {
        showToast(`Failed to stop ${worker}: ${err.message}`);
      }
    });
  });

  document.getElementById('stats-rescan-btn')?.addEventListener('click', () => {
    if (callbacks.onTriggerScan) callbacks.onTriggerScan();
  });

  document.getElementById('stats-regen-captions-btn')?.addEventListener('click', async () => {
    try {
      const res = await api.regenerateAllCaptions();
      showToast(`Queued ${res.affected || 0} items for caption refresh`);
      loadStatsDashboard(true);
    } catch (err) {
      showToast(`Failed: ${err.message}`);
    }
  });

  container.querySelectorAll('[data-stats-person]').forEach(btn => {
    btn.addEventListener('click', () => {
      const pid = parseInt(btn.dataset.statsPerson, 10);
      if (pid && callbacks.onOpenPerson) callbacks.onOpenPerson(pid);
    });
  });

  container.querySelectorAll('[data-stats-tab]').forEach(btn => {
    btn.addEventListener('click', () => {
      if (callbacks.onSwitchTab) callbacks.onSwitchTab(btn.dataset.statsTab);
    });
  });
}

export async function loadStatsDashboard(silent = false) {
  const container = document.getElementById('stats-dashboard');
  if (!container || isLoading) return;
  isLoading = true;
  if (!silent && !state.statsDetailed) {
    container.innerHTML = '<div class="loader"><div class="loader-spinner"></div><p class="loader-text">Loading analytics...</p></div>';
  }
  try {
    const data = await api.fetchStatsDetailed();
    state.statsDetailed = data;
    renderDashboard(data);
  } catch (err) {
    if (!silent) {
      container.innerHTML = `<div class="empty-state"><p>Failed to load stats</p><p class="text-muted">${err.message}</p></div>`;
    }
  } finally {
    isLoading = false;
  }
}

export function initStatsView(cbs = {}) {
  callbacks = cbs;
  if (refreshTimer) clearInterval(refreshTimer);
  refreshTimer = setInterval(() => {
    if (state.activeTab === 'stats') loadStatsDashboard(true);
  }, 5000);
}
