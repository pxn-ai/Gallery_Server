/**
 * Gallery v5 Cleanup, Hidden Vault, Upload, Metadata & Share Controllers
 */
import { settings, state, saveSettings } from './state.js';
import * as api from './api.js';
import {
  appendGalleryItems,
  clearSelection,
  setSelectionMode,
  showToast,
  fmtNum,
  fmtDate,
  syncMediaFieldsInMemory,
} from './grid.js';
import { createQrSvg } from './qr.js';

const $ = (id) => document.getElementById(id);

let callbacks = {};
let trashObserver = null;
let clutterObserver = null;
let hiddenObserver = null;
let dupObserver = null;

// ═══════════════════════════════════════════
// CONFIRMATION MODAL
// ═══════════════════════════════════════════
let pendingConfirmAction = null;

export function openConfirmModal({ title, message, confirmLabel = 'Confirm', onConfirm }) {
  const modal = $('confirm-modal');
  const titleEl = $('confirm-modal-title');
  const msgEl = $('confirm-modal-message');
  const okBtn = $('confirm-modal-ok');
  if (!modal || !okBtn) return;

  if (titleEl) titleEl.textContent = title || 'Confirm Action';
  if (msgEl) msgEl.textContent = message || 'Are you sure?';
  okBtn.textContent = confirmLabel;
  pendingConfirmAction = onConfirm;
  modal.classList.remove('hidden');
}

function removeMediaIdFromStandardViews(mediaIds) {
  const idSet = new Set(mediaIds);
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
    for (let i = list.length - 1; i >= 0; i--) {
      if (list[i] && idSet.has(list[i].id)) list.splice(i, 1);
    }
  }
  for (const id of idSet) {
    document.querySelectorAll(`.gallery-item[data-media-id="${id}"]`).forEach((node) => {
      if (!node.closest('#view-trash') && !node.closest('#view-hidden')) node.remove();
    });
  }
}

// ═══════════════════════════════════════════
// 30-DAY RECYCLE BIN (TRASH)
// ═══════════════════════════════════════════
export async function trashItemsWithUndo(items) {
  const ids = items.map((i) => (typeof i === 'object' ? i.id : i)).filter(Boolean);
  if (ids.length === 0) return;

  try {
    const res = await api.trashMedia(ids);
    const trashedIds = res.trashedIds || ids;
    removeMediaIdFromStandardViews(trashedIds);
    state.places.loaded = false;
    state.timeline.data = null;
    if (callbacks.onRefreshStats) callbacks.onRefreshStats();

    showToast(`Moved ${trashedIds.length} item${trashedIds.length === 1 ? '' : 's'} to Trash`, {
      durationMs: 6500,
      actionLabel: 'Undo',
      onAction: async () => {
        await api.restoreTrash(trashedIds);
        showToast(`Restored ${trashedIds.length} item${trashedIds.length === 1 ? '' : 's'}`);
        if (callbacks.onMediaRestored) callbacks.onMediaRestored();
      },
    });
  } catch (err) {
    showToast(`Trash failed: ${err.message}`);
  }
}

export async function restoreTrashIds(ids) {
  if (!ids || ids.length === 0) return;
  try {
    const res = await api.restoreTrash(ids);
    showToast(`Restored ${res.count || ids.length} item${ids.length === 1 ? '' : 's'}`);
    clearSelection();
    await loadTrashView(true);
    if (callbacks.onMediaRestored) callbacks.onMediaRestored();
  } catch (err) {
    showToast(`Restore failed: ${err.message}`);
  }
}

export function purgeTrashIdsWithConfirm(ids) {
  if (!ids || ids.length === 0) return;
  openConfirmModal({
    title: 'Delete Permanently',
    message: `Permanently delete ${ids.length} item${ids.length === 1 ? '' : 's'} from disk and clear thumbnails? This cannot be undone.`,
    confirmLabel: 'Delete Forever',
    onConfirm: async () => {
      const res = await api.purgeTrash({ ids });
      showToast(`Permanently deleted ${res.count || ids.length} items`);
      clearSelection();
      await loadTrashView(true);
      if (callbacks.onRefreshStats) callbacks.onRefreshStats();
    },
  });
}

export function emptyTrashWithConfirm() {
  openConfirmModal({
    title: 'Empty Recycle Bin',
    message: `Permanently delete all items in Trash (${state.trash.totalSizeHuman})? Files will be erased from disk immediately.`,
    confirmLabel: 'Empty Trash',
    onConfirm: async () => {
      const res = await api.purgeTrash({ emptyAll: true });
      showToast(`Emptied Trash (${res.count || 0} items deleted)`);
      clearSelection();
      await loadTrashView(true);
      if (callbacks.onRefreshStats) callbacks.onRefreshStats();
    },
  });
}

export async function loadTrashView(reset = true) {
  if (reset) {
    state.trash.page = 1;
    state.trash.hasMore = true;
    state.trash.items = [];
    const grid = $('trash-grid');
    if (grid) grid.innerHTML = '';
  }
  if (state.trash.loading || !state.trash.hasMore) return;
  state.trash.loading = true;
  $('trash-loader')?.classList.remove('hidden');

  try {
    const data = await api.fetchTrash(state.trash.page, 60);
    state.trash.total = data.total || 0;
    state.trash.totalSizeHuman = data.totalSizeHuman || '0 B';
    state.trash.retentionDays = data.retentionDays || 30;

    const summary = $('trash-summary');
    if (summary) {
      summary.textContent = data.total > 0
        ? `${data.total} items · ${data.totalSizeHuman} reclaimable · Auto-purged after ${data.retentionDays} days`
        : `Items stay here for ${data.retentionDays} days before permanent removal`;
    }
    const emptyBtn = $('trash-empty-btn');
    if (emptyBtn) emptyBtn.classList.toggle('hidden', data.total === 0);

    const grid = $('trash-grid');
    const emptyEl = $('trash-empty');
    if (data.items.length === 0 && state.trash.page === 1) {
      emptyEl?.classList.remove('hidden');
      grid?.classList.add('hidden');
    } else {
      emptyEl?.classList.add('hidden');
      grid?.classList.remove('hidden');
      appendGalleryItems(data.items, grid, state.trash.items, {
        mode: 'trash',
        onOpen: (idx) => callbacks.onOpenLightbox?.(idx, state.trash.items),
      });
      state.trash.hasMore = data.hasMore;
      state.trash.page++;
    }
  } catch (err) {
    console.error('Trash load:', err);
  } finally {
    state.trash.loading = false;
    $('trash-loader')?.classList.toggle('hidden', !state.trash.hasMore);
  }
}

// ═══════════════════════════════════════════
// DUPLICATE DETECTION VIEW
// ═══════════════════════════════════════════
function renderDuplicateGroupCard(grp) {
  const card = document.createElement('div');
  card.className = 'dup-group-card';
  card.dataset.groupId = String(grp.id);

  const selectedToTrash = new Set(
    grp.items.filter((it) => it.id !== grp.recommendedKeepId).map((it) => it.id)
  );

  const simPct = Math.round((grp.similarity || 1) * 100);
  const typeLabel = grp.matchType === 'exact' ? 'Exact SHA-256 Match' : `Visual Similar (${simPct}%)`;

  card.innerHTML = `
    <div class="dup-group-head">
      <div class="dup-group-meta">
        <span class="detail-caption-badge ${grp.matchType === 'exact' ? 'ai' : ''}">${typeLabel}</span>
        <strong>${grp.items.length} copies</strong>
        <span class="view-subtitle">Save ${grp.reclaimableHuman}</span>
      </div>
      <div class="dup-group-actions">
        <button type="button" class="btn-chip dup-dismiss-btn">Keep All (Ignore)</button>
        <button type="button" class="btn-chip btn-chip-danger dup-resolve-btn">Move Selected to Trash</button>
      </div>
    </div>
    <div class="dup-items-row"></div>
  `;

  const row = card.querySelector('.dup-items-row');
  const resolveBtn = card.querySelector('.dup-resolve-btn');

  const syncResolveLabel = () => {
    if (!resolveBtn) return;
    if (selectedToTrash.size === 0) {
      resolveBtn.textContent = 'Select Copies to Trash';
      resolveBtn.disabled = true;
    } else {
      resolveBtn.textContent = `Trash ${selectedToTrash.size} & Keep ${grp.items.length - selectedToTrash.size}`;
      resolveBtn.disabled = false;
    }
  };

  grp.items.forEach((it, idx) => {
    const itemEl = document.createElement('div');
    const isBest = it.id === grp.recommendedKeepId;
    itemEl.className = `dup-item-card${isBest ? ' is-best' : ''}${selectedToTrash.has(it.id) ? ' marked-trash' : ''}`;

    const resText = it.width && it.height ? `${it.width}×${it.height}` : '—';
    itemEl.innerHTML = `
      <div class="dup-thumb-wrap">
        <img src="${it.thumbUrl}" loading="lazy" alt="${it.name}">
        ${isBest ? '<span class="dup-best-pill">Best Copy</span>' : ''}
        <span class="dup-state-pill">${selectedToTrash.has(it.id) ? 'To Trash' : 'Keep'}</span>
      </div>
      <div class="dup-item-info">
        <div class="dup-item-name" title="${it.relativePath || it.name}">${it.name}</div>
        <div class="dup-item-specs tabular">${it.ext} · ${it.sizeHuman} · ${resText}</div>
        <div class="dup-item-path" title="${it.relativePath || ''}">${it.relativePath || ''}</div>
      </div>
      <button type="button" class="btn-chip dup-item-toggle-btn">${selectedToTrash.has(it.id) ? 'Keep Instead' : 'Trash Copy'}</button>
    `;

    itemEl.querySelector('.dup-thumb-wrap')?.addEventListener('click', () => {
      callbacks.onOpenLightbox?.(idx, grp.items);
    });

    const toggleBtn = itemEl.querySelector('.dup-item-toggle-btn');
    const statePill = itemEl.querySelector('.dup-state-pill');
    toggleBtn?.addEventListener('click', () => {
      if (selectedToTrash.has(it.id)) {
        selectedToTrash.delete(it.id);
        itemEl.classList.remove('marked-trash');
        if (statePill) statePill.textContent = 'Keep';
        toggleBtn.textContent = 'Trash Copy';
      } else {
        if (selectedToTrash.size >= grp.items.length - 1) {
          showToast('Keep at least one copy (or use Lightbox Trash for all)');
          return;
        }
        selectedToTrash.add(it.id);
        itemEl.classList.add('marked-trash');
        if (statePill) statePill.textContent = 'To Trash';
        toggleBtn.textContent = 'Keep Instead';
      }
      syncResolveLabel();
    });

    row.appendChild(itemEl);
  });

  syncResolveLabel();

  card.querySelector('.dup-dismiss-btn')?.addEventListener('click', async () => {
    try {
      await api.dismissDuplicateGroup(grp.id);
      card.remove();
      showToast('Ignored duplicate group (all copies kept)');
      if (callbacks.onRefreshStats) callbacks.onRefreshStats();
      if (!$('duplicates-list')?.children.length) loadDuplicatesView(true);
    } catch (err) {
      showToast(`Dismiss failed: ${err.message}`);
    }
  });

  resolveBtn?.addEventListener('click', async () => {
    const trashIds = [...selectedToTrash];
    if (trashIds.length === 0) return;
    try {
      const res = await api.resolveDuplicateGroup(grp.id, trashIds);
      card.remove();
      removeMediaIdFromStandardViews(trashIds);
      showToast(`Moved ${res.count || trashIds.length} duplicate(s) to Trash`, {
        durationMs: 6000,
        actionLabel: 'Undo',
        onAction: async () => {
          await api.restoreTrash(trashIds);
          showToast('Restored items from Trash');
          if (callbacks.onMediaRestored) callbacks.onMediaRestored();
        },
      });
      if (callbacks.onRefreshStats) callbacks.onRefreshStats();
      if (!$('duplicates-list')?.children.length) loadDuplicatesView(true);
    } catch (err) {
      showToast(`Resolve failed: ${err.message}`);
    }
  });

  return card;
}

export async function loadDuplicatesView(reset = true) {
  if (reset) {
    state.duplicates.page = 1;
    state.duplicates.hasMore = true;
    state.duplicates.groups = [];
    const list = $('duplicates-list');
    if (list) list.innerHTML = '';
  }
  if (state.duplicates.loading || !state.duplicates.hasMore) return;
  state.duplicates.loading = true;
  $('duplicates-loader')?.classList.remove('hidden');

  try {
    const data = await api.fetchDuplicates(state.duplicates.type, state.duplicates.page, 20);
    state.duplicates.total = data.total || 0;
    state.duplicates.reclaimableHuman = data.reclaimableHuman || '0 B';

    const sum = $('duplicates-summary');
    if (sum) {
      sum.textContent = data.total > 0
        ? `${data.total} pending group${data.total === 1 ? '' : 's'} (${data.exactCount} exact · ${data.similarCount} similar) · ${data.reclaimableHuman} reclaimable`
        : 'No pending duplicates (files are never deleted automatically)';
    }

    const listEl = $('duplicates-list');
    const emptyEl = $('duplicates-empty');
    if (data.groups.length === 0 && state.duplicates.page === 1) {
      emptyEl?.classList.remove('hidden');
      listEl?.classList.add('hidden');
    } else {
      emptyEl?.classList.add('hidden');
      listEl?.classList.remove('hidden');
      const frag = document.createDocumentFragment();
      for (const grp of data.groups) {
        state.duplicates.groups.push(grp);
        frag.appendChild(renderDuplicateGroupCard(grp));
      }
      listEl.appendChild(frag);
      state.duplicates.hasMore = data.hasMore;
      state.duplicates.page++;
    }
  } catch (err) {
    console.error('Duplicates:', err);
  } finally {
    state.duplicates.loading = false;
    $('duplicates-loader')?.classList.toggle('hidden', !state.duplicates.hasMore);
  }
}

// ═══════════════════════════════════════════
// CLUTTER & DOCUMENT ORGANIZER VIEW
// ═══════════════════════════════════════════
const CAT_LABEL = {
  documents: 'Document',
  screenshots: 'Screenshot',
  chat_saved: 'Saved / Chat',
};

function syncClutterActionButtons() {
  const n = state.clutter.selectedIds.size;
  const orgBtn = $('clutter-organize-btn');
  const disBtn = $('clutter-dismiss-btn');
  if (orgBtn) {
    orgBtn.textContent = n > 0 ? `Organize (${n})` : 'Organize Selected';
    orgBtn.disabled = n === 0;
  }
  if (disBtn) {
    disBtn.textContent = n > 0 ? `Not Clutter (${n})` : 'Not Clutter';
    disBtn.disabled = n === 0;
  }
}

function renderClutterCard(item, idx) {
  const card = document.createElement('div');
  const isSel = state.clutter.selectedIds.has(item.id);
  card.className = `clutter-card${isSel ? ' selected' : ''}`;
  card.dataset.mediaId = String(item.id);
  const pct = Math.round((item.confidence || 0.75) * 100);

  card.innerHTML = `
    <div class="clutter-thumb-wrap">
      <img src="${item.thumbUrl}" loading="lazy" alt="${item.name}">
      <button type="button" class="clutter-check-btn" aria-label="Select item">✓</button>
      <span class="clutter-cat-pill">${CAT_LABEL[item.clutterCategory] || item.clutterCategory} · ${pct}%</span>
    </div>
    <div class="clutter-card-body">
      <div class="clutter-title" title="${item.name}">${item.name}</div>
      <div class="clutter-reason" title="${item.reason || ''}">${item.reason || 'Suggested for cleanup'}</div>
      <div class="clutter-dest-hint">${item.suggestedFolder || ''}</div>
    </div>
  `;

  const toggleSelect = () => {
    if (state.clutter.selectedIds.has(item.id)) {
      state.clutter.selectedIds.delete(item.id);
      card.classList.remove('selected');
    } else {
      state.clutter.selectedIds.add(item.id);
      card.classList.add('selected');
    }
    syncClutterActionButtons();
  };

  card.querySelector('.clutter-check-btn')?.addEventListener('click', (e) => {
    e.stopPropagation();
    toggleSelect();
  });
  card.querySelector('.clutter-thumb-wrap')?.addEventListener('click', (e) => {
    if (e.target.closest('.clutter-check-btn')) return;
    callbacks.onOpenLightbox?.(idx, state.clutter.items);
  });
  card.querySelector('.clutter-card-body')?.addEventListener('click', toggleSelect);
  return card;
}

export async function loadClutterView(reset = true) {
  if (reset) {
    state.clutter.page = 1;
    state.clutter.hasMore = true;
    state.clutter.items = [];
    state.clutter.selectedIds.clear();
    const grid = $('clutter-grid');
    if (grid) grid.innerHTML = '';
    syncClutterActionButtons();
  }
  if (state.clutter.loading || !state.clutter.hasMore) return;
  state.clutter.loading = true;
  $('clutter-loader')?.classList.remove('hidden');

  try {
    const data = await api.fetchClutter(state.clutter.category, state.clutter.page, 60);
    state.clutter.counts = data.counts || state.clutter.counts;

    const tabs = $('clutter-cat-tabs');
    if (tabs) {
      tabs.querySelectorAll('.filter-tab').forEach((btn) => {
        const c = btn.dataset.ccat;
        const labelBase =
          c === 'all' ? 'All' : c === 'documents' ? 'Documents & Notes' : c === 'screenshots' ? 'Screenshots' : 'Saved / Chat Media';
        const cnt = state.clutter.counts[c] || 0;
        btn.textContent = cnt > 0 ? `${labelBase} (${cnt})` : labelBase;
        btn.classList.toggle('active', c === state.clutter.category);
      });
    }

    const sum = $('clutter-summary');
    if (sum) {
      const totalAll = state.clutter.counts.all || 0;
      sum.textContent = totalAll > 0
        ? `${totalAll} item${totalAll === 1 ? '' : 's'} flagged for review (confirm before moving)`
        : 'All clutter suggestions reviewed';
    }

    const grid = $('clutter-grid');
    const emptyEl = $('clutter-empty');
    if (data.items.length === 0 && state.clutter.page === 1) {
      emptyEl?.classList.remove('hidden');
      grid?.classList.add('hidden');
    } else {
      emptyEl?.classList.add('hidden');
      grid?.classList.remove('hidden');
      const frag = document.createDocumentFragment();
      data.items.forEach((it) => {
        const idx = state.clutter.items.length;
        state.clutter.items.push(it);
        frag.appendChild(renderClutterCard(it, idx));
      });
      grid.appendChild(frag);
      state.clutter.hasMore = data.hasMore;
      state.clutter.page++;
    }
  } catch (err) {
    console.error('Clutter:', err);
  } finally {
    state.clutter.loading = false;
    $('clutter-loader')?.classList.toggle('hidden', !state.clutter.hasMore);
  }
}

export function openClutterOrganizeModal() {
  const ids = [...state.clutter.selectedIds];
  if (ids.length === 0) return showToast('Select clutter items first');
  const first = state.clutter.items.find((it) => ids.includes(it.id));
  const srv = state.config?.appSettings || {};
  const modeSel = $('clutter-mode-select');
  const folderInp = $('clutter-folder-input');
  const albumInp = $('clutter-album-input');
  const hideCheck = $('clutter-hide-main-check');
  const title = $('clutter-modal-title');

  if (title) title.textContent = `Organize ${ids.length} Item${ids.length === 1 ? '' : 's'}`;
  if (modeSel) modeSel.value = srv.clutter_default_mode || 'move_folder_album';
  if (folderInp) folderInp.value = first?.suggestedFolder || `${srv.clutter_base_folder || '_Organized'}/Documents`;
  if (albumInp) albumInp.value = first?.suggestedAlbum || 'Documents & Notes';
  if (hideCheck) hideCheck.checked = srv.clutter_hide_from_main !== '0';

  const syncModeInputs = () => {
    const m = modeSel?.value || 'move_folder_album';
    $('clutter-folder-row')?.classList.toggle('hidden', m !== 'move_folder_album');
    $('clutter-album-row')?.classList.toggle('hidden', m === 'hide');
    $('clutter-hide-main-row')?.classList.toggle('hidden', m === 'hide');
  };
  syncModeInputs();
  if (modeSel) modeSel.onchange = syncModeInputs;

  $('clutter-modal')?.classList.remove('hidden');
}

// ═══════════════════════════════════════════
// PIN-PROTECTED HIDDEN VAULT VIEW
// ═══════════════════════════════════════════
export function applySidebarHiddenEntryVisibility() {
  const hidden = Boolean(settings.hideSidebarHiddenEntry);
  $('nav-item-hidden')?.classList.toggle('hidden', hidden);
  $('mob-item-hidden')?.classList.toggle('hidden', hidden);
}

export async function refreshHiddenStatus() {
  try {
    const st = await api.fetchHiddenStatus();
    state.hidden.hasPin = Boolean(st.hasPin);
    state.hidden.unlocked = Boolean(st.unlocked);
    state.config.hasHiddenPin = Boolean(st.hasPin);
    const badge = $('nav-count-hidden');
    if (badge) badge.textContent = st.unlocked && st.hiddenCount > 0 ? fmtNum(st.hiddenCount) : '';
    return st;
  } catch (_) {
    return { hasPin: false, unlocked: false };
  }
}

export async function loadHiddenView(reset = true) {
  const st = await refreshHiddenStatus();
  const lockedScreen = $('hidden-locked-screen');
  const unlockedView = $('hidden-unlocked-view');
  const titleEl = $('vault-title');
  const subEl = $('vault-subtitle');
  const confirmInp = $('vault-pin-confirm');
  const submitBtn = $('vault-submit-btn');
  const errEl = $('vault-error');
  errEl?.classList.add('hidden');

  if (!st.unlocked) {
    lockedScreen?.classList.remove('hidden');
    unlockedView?.classList.add('hidden');
    if (!st.hasPin) {
      if (titleEl) titleEl.textContent = 'Create Hidden Folder PIN';
      if (subEl) subEl.textContent = 'Set a passcode (4+ digits/chars) to protect private photos & videos.';
      confirmInp?.classList.remove('hidden');
      confirmInp && (confirmInp.required = true);
      if (submitBtn) submitBtn.textContent = 'Set PIN & Unlock';
    } else {
      if (titleEl) titleEl.textContent = 'Hidden Folder Locked';
      if (subEl) subEl.textContent = 'Enter your PIN to access hidden media.';
      confirmInp?.classList.add('hidden');
      confirmInp && (confirmInp.required = false);
      if (submitBtn) submitBtn.textContent = 'Unlock Vault';
    }
    setTimeout(() => $('vault-pin-input')?.focus(), 80);
    return;
  }

  lockedScreen?.classList.add('hidden');
  unlockedView?.classList.remove('hidden');

  if (reset) {
    state.hidden.page = 1;
    state.hidden.hasMore = true;
    state.hidden.items = [];
    const g = $('hidden-grid');
    if (g) g.innerHTML = '';
  }
  if (state.hidden.loading || !state.hidden.hasMore) return;
  state.hidden.loading = true;
  $('hidden-loader')?.classList.remove('hidden');

  try {
    const data = await api.fetchHiddenMedia(state.hidden.page, 60);
    const lbl = $('hidden-count-label');
    if (lbl) lbl.textContent = `${data.total} hidden item${data.total === 1 ? '' : 's'} · Excluded from Search, Timeline & Shares`;
    const grid = $('hidden-grid');
    const emptyEl = $('hidden-empty');

    if (data.items.length === 0 && state.hidden.page === 1) {
      emptyEl?.classList.remove('hidden');
      grid?.classList.add('hidden');
    } else {
      emptyEl?.classList.add('hidden');
      grid?.classList.remove('hidden');
      appendGalleryItems(data.items, grid, state.hidden.items, {
        mode: 'hidden',
        onOpen: (idx) => callbacks.onOpenLightbox?.(idx, state.hidden.items),
      });
      state.hidden.hasMore = data.hasMore;
      state.hidden.page++;
    }
  } catch (err) {
    if (/locked/i.test(err.message)) {
      state.hidden.unlocked = false;
      loadHiddenView(true);
    }
  } finally {
    state.hidden.loading = false;
    $('hidden-loader')?.classList.toggle('hidden', !state.hidden.hasMore);
  }
}

export async function hideOrUnhideItems(items, hide = true) {
  const ids = items.map((i) => (typeof i === 'object' ? i.id : i)).filter(Boolean);
  if (ids.length === 0) return false;

  const st = await refreshHiddenStatus();
  if (hide && !st.hasPin) {
    showToast('Set a Hidden Folder PIN first');
    callbacks.onSwitchTab?.('hidden');
    return false;
  }
  if (!hide && !st.unlocked) {
    showToast('Unlock Hidden Folder first');
    callbacks.onSwitchTab?.('hidden');
    return false;
  }

  try {
    const res = await api.setMediaHidden(ids, hide);
    if (hide) {
      removeMediaIdFromStandardViews(ids);
      showToast(`Moved ${res.updated || ids.length} item(s) to Hidden Folder`);
    } else {
      showToast(`Unhid ${res.updated || ids.length} item(s)`);
      if (state.activeTab === 'hidden') await loadHiddenView(true);
      if (callbacks.onMediaRestored) callbacks.onMediaRestored();
    }
    clearSelection();
    if (callbacks.onRefreshStats) callbacks.onRefreshStats();
    return true;
  } catch (err) {
    showToast(`Failed: ${err.message}`);
    return false;
  }
}

// ═══════════════════════════════════════════
// DIRECT STREAMING UPLOAD (Button + Drag & Drop)
// ═══════════════════════════════════════════
async function handleUploadFiles(fileList) {
  const files = [...(fileList || [])].filter((f) => f && f.size >= 0);
  if (files.length === 0) return;

  const pill = $('upload-toast-pill');
  const titleEl = $('upload-toast-title');
  const barEl = $('upload-toast-bar');
  const subEl = $('upload-toast-sub');

  pill?.classList.remove('hidden');
  if (titleEl) titleEl.textContent = `Uploading ${files.length} file${files.length === 1 ? '' : 's'}…`;
  if (barEl) barEl.style.width = '5%';
  if (subEl) subEl.textContent = 'Streaming to server with SHA-256 deduplication';

  try {
    const res = await api.uploadMediaFiles(files, (pct) => {
      if (barEl) barEl.style.width = `${Math.max(5, pct)}%`;
    });
    const upCount = res.uploaded?.length || 0;
    const skipCount = res.skippedDuplicates?.length || 0;
    const errCount = res.errors?.length || 0;

    if (barEl) barEl.style.width = '100%';
    if (titleEl) titleEl.textContent = 'Upload Complete';
    const parts = [];
    if (upCount > 0) parts.push(`${upCount} uploaded`);
    if (skipCount > 0) parts.push(`${skipCount} duplicate${skipCount === 1 ? '' : 's'} skipped`);
    if (errCount > 0) parts.push(`${errCount} unsupported/failed`);
    if (subEl) subEl.textContent = parts.join(' · ') || 'Done';

    if (upCount > 0 && callbacks.onMediaRestored) callbacks.onMediaRestored();
    setTimeout(() => pill?.classList.add('hidden'), 6500);
  } catch (err) {
    if (titleEl) titleEl.textContent = 'Upload Failed';
    if (subEl) subEl.textContent = err.message;
  }
}

export function initUploader() {
  const fileInp = $('upload-file-input');
  const btn = $('header-upload-btn');
  const mobBtn = $('mob-more-upload-btn');
  const dropzone = $('upload-dropzone');

  btn?.addEventListener('click', () => fileInp?.click());
  mobBtn?.addEventListener('click', () => {
    $('mobile-more-sheet')?.classList.add('hidden');
    fileInp?.click();
  });
  $('upload-toast-close')?.addEventListener('click', () => $('upload-toast-pill')?.classList.add('hidden'));

  fileInp?.addEventListener('change', (e) => {
    if (e.target.files?.length) handleUploadFiles(e.target.files);
    e.target.value = '';
  });

  let dragDepth = 0;
  window.addEventListener('dragenter', (e) => {
    if (!e.dataTransfer?.types?.includes('Files')) return;
    dragDepth++;
    dropzone?.classList.remove('hidden');
  });
  window.addEventListener('dragover', (e) => {
    if (!e.dataTransfer?.types?.includes('Files')) return;
    e.preventDefault();
  });
  window.addEventListener('dragleave', () => {
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) dropzone?.classList.add('hidden');
  });
  window.addEventListener('drop', (e) => {
    dragDepth = 0;
    dropzone?.classList.add('hidden');
    if (e.dataTransfer?.files?.length) {
      e.preventDefault();
      handleUploadFiles(e.dataTransfer.files);
    }
  });
}

// ═══════════════════════════════════════════
// DATE/TIME & QUICK ROTATION EDITOR MODAL
// ═══════════════════════════════════════════
let metaEditingItems = [];
let selectedRotDelta = 0;

function toLocalDatetimeInputValue(isoStr) {
  if (!isoStr) return '';
  const d = new Date(isoStr);
  if (isNaN(d.getTime())) return '';
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function openMetadataModal(items = []) {
  if (!items || items.length === 0) return;
  metaEditingItems = items;
  selectedRotDelta = 0;

  const title = $('metadata-modal-title');
  if (title) {
    title.textContent = items.length === 1 ? `Edit Date & Rotation · ${items[0].name}` : `Edit ${items.length} Selected Items`;
  }
  const dateInp = $('meta-date-input');
  if (dateInp) {
    dateInp.value = items.length === 1 ? toLocalDatetimeInputValue(items[0].date) : '';
  }
  $('meta-shift-days') && ($('meta-shift-days').value = '0');
  $('meta-shift-hours') && ($('meta-shift-hours').value = '0');

  $('meta-rot-control')?.querySelectorAll('button').forEach((b) => {
    b.classList.toggle('active', b.dataset.rot === '0');
  });
  $('meta-exiftool-row')?.classList.toggle('hidden', !state.config?.exiftoolAvailable);
  $('metadata-modal')?.classList.remove('hidden');
}

export async function quickRotateMediaItems(items, deltaDeg = 90) {
  const ids = items.map((i) => i.id).filter(Boolean);
  if (ids.length === 0) return null;
  try {
    const res = await api.updateMediaMetadata({ ids, rotationDelta: deltaDeg });
    for (const updated of res.items || []) {
      syncMediaFieldsInMemory(updated.id, updated);
      document.querySelectorAll(`.gallery-item[data-media-id="${updated.id}"] img`).forEach((imgEl) => {
        imgEl.src = updated.thumbUrl;
        imgEl.dataset.src = updated.thumbUrl;
      });
    }
    showToast(`Rotated ${ids.length} item${ids.length === 1 ? '' : 's'}`);
    return res.items?.[0] || null;
  } catch (err) {
    showToast(`Rotate failed: ${err.message}`);
    return null;
  }
}

// ═══════════════════════════════════════════
// SHAREABLE LINK & SVG QR MODAL
// ═══════════════════════════════════════════
let pendingShareTarget = null;

export function openShareModal({ shareType = 'batch', albumId = null, mediaIds = [], title = '' }) {
  pendingShareTarget = { shareType, albumId, mediaIds };
  const titleInp = $('share-title-input');
  if (titleInp) titleInp.value = title || '';
  $('share-passcode-input') && ($('share-passcode-input').value = '');
  $('share-result-box')?.classList.add('hidden');
  $('share-modal')?.classList.remove('hidden');
}

// ═══════════════════════════════════════════
// INITIALIZE MODALS & VIEW LISTENERS
// ═══════════════════════════════════════════
export function initCleanupModule(cbs = {}) {
  callbacks = cbs;

  $('confirm-modal-ok')?.addEventListener('click', async () => {
    const fn = pendingConfirmAction;
    pendingConfirmAction = null;
    $('confirm-modal')?.classList.add('hidden');
    if (fn) await fn();
  });

  // Trash view buttons
  $('trash-empty-btn')?.addEventListener('click', emptyTrashWithConfirm);
  const trashLoader = $('trash-loader');
  if (trashLoader) {
    trashObserver = new IntersectionObserver(
      (entries) => {
        if (entries[0].isIntersecting && state.activeTab === 'trash' && state.trash.hasMore) {
          loadTrashView(false);
        }
      },
      { rootMargin: '400px' }
    );
    trashObserver.observe(trashLoader);
  }

  // Duplicates tabs & scroll
  $('duplicates-type-tabs')?.querySelectorAll('[data-duptype]').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (btn.dataset.duptype === state.duplicates.type) return;
      $('duplicates-type-tabs').querySelectorAll('[data-duptype]').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      state.duplicates.type = btn.dataset.duptype;
      loadDuplicatesView(true);
    });
  });
  const dupLoader = $('duplicates-loader');
  if (dupLoader) {
    dupObserver = new IntersectionObserver(
      (entries) => {
        if (entries[0].isIntersecting && state.activeTab === 'duplicates' && state.duplicates.hasMore) {
          loadDuplicatesView(false);
        }
      },
      { rootMargin: '400px' }
    );
    dupObserver.observe(dupLoader);
  }

  // Clutter category tabs, buttons & organizer modal
  $('clutter-cat-tabs')?.querySelectorAll('[data-ccat]').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (btn.dataset.ccat === state.clutter.category) return;
      state.clutter.category = btn.dataset.ccat;
      loadClutterView(true);
    });
  });
  $('clutter-select-all-btn')?.addEventListener('click', () => {
    const allSelected =
      state.clutter.items.length > 0 &&
      state.clutter.items.every((it) => state.clutter.selectedIds.has(it.id));
    if (allSelected) {
      state.clutter.selectedIds.clear();
    } else {
      for (const it of state.clutter.items) state.clutter.selectedIds.add(it.id);
    }
    $('clutter-grid')?.querySelectorAll('.clutter-card').forEach((card) => {
      const id = parseInt(card.dataset.mediaId, 10);
      card.classList.toggle('selected', state.clutter.selectedIds.has(id));
    });
    syncClutterActionButtons();
  });
  $('clutter-organize-btn')?.addEventListener('click', openClutterOrganizeModal);
  $('clutter-dismiss-btn')?.addEventListener('click', async () => {
    const ids = [...state.clutter.selectedIds];
    if (ids.length === 0) return showToast('Select clutter items first');
    try {
      await api.dismissClutter(ids);
      showToast(`Dismissed ${ids.length} item(s)`);
      await loadClutterView(true);
      if (callbacks.onRefreshStats) callbacks.onRefreshStats();
    } catch (err) {
      showToast(`Dismiss failed: ${err.message}`);
    }
  });
  $('clutter-apply-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const ids = [...state.clutter.selectedIds];
    if (ids.length === 0) return;
    const mode = $('clutter-mode-select')?.value || 'move_folder_album';
    const targetFolder = $('clutter-folder-input')?.value.trim() || null;
    const albumName = $('clutter-album-input')?.value.trim() || null;
    const hideFromMain = Boolean($('clutter-hide-main-check')?.checked);

    try {
      const res = await api.applyClutter({ ids, mode, targetFolder, albumName, hideFromMain });
      $('clutter-modal')?.classList.add('hidden');
      if (mode === 'hide' || hideFromMain) removeMediaIdFromStandardViews(ids);
      showToast(
        mode === 'hide'
          ? `Moved ${res.applied} item(s) to Hidden Vault`
          : `Organized ${res.applied} item(s)${res.album ? ` into "${res.album.name}"` : ''}`
      );
      await loadClutterView(true);
      if (callbacks.onMediaRestored) callbacks.onMediaRestored();
    } catch (err) {
      showToast(`Organize failed: ${err.message}`);
    }
  });
  const clutterLoader = $('clutter-loader');
  if (clutterLoader) {
    clutterObserver = new IntersectionObserver(
      (entries) => {
        if (entries[0].isIntersecting && state.activeTab === 'clutter' && state.clutter.hasMore) {
          loadClutterView(false);
        }
      },
      { rootMargin: '400px' }
    );
    clutterObserver.observe(clutterLoader);
  }

  // Hidden Vault PIN form, Lock button, tab-switch auto-lock & Cmd/Ctrl+Shift+H
  $('vault-pin-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const pin = $('vault-pin-input')?.value.trim() || '';
    const confirmInp = $('vault-pin-confirm');
    const errEl = $('vault-error');
    errEl?.classList.add('hidden');

    try {
      if (!state.hidden.hasPin) {
        if (pin.length < 4) throw new Error('PIN must be at least 4 characters');
        if (confirmInp && !confirmInp.classList.contains('hidden') && pin !== confirmInp.value.trim()) {
          throw new Error('PINs do not match');
        }
        await api.setHiddenPin(pin);
        showToast('Hidden Folder PIN created');
      } else {
        await api.unlockHidden(pin);
        showToast('Hidden Folder unlocked', 1800);
      }
      if ($('vault-pin-input')) $('vault-pin-input').value = '';
      if (confirmInp) confirmInp.value = '';
      await loadHiddenView(true);
    } catch (err) {
      if (errEl) {
        errEl.textContent = err.message;
        errEl.classList.remove('hidden');
      }
    }
  });

  $('hidden-lock-btn')?.addEventListener('click', async () => {
    await api.lockHidden();
    state.hidden.unlocked = false;
    state.hidden.items = [];
    const g = $('hidden-grid');
    if (g) g.innerHTML = '';
    showToast('Hidden Folder locked');
    loadHiddenView(true);
  });

  document.addEventListener('visibilitychange', () => {
    const autoLock = state.config?.appSettings?.hidden_auto_lock_minutes;
    if (document.hidden && autoLock === '0' && state.hidden.unlocked) {
      api.lockHidden().catch(() => {});
      state.hidden.unlocked = false;
      if (state.activeTab === 'hidden') loadHiddenView(true);
    }
  });

  document.addEventListener('keydown', (e) => {
    if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === 'h') {
      e.preventDefault();
      if (settings.hideSidebarHiddenEntry) {
        saveSettings({ hideSidebarHiddenEntry: false });
        applySidebarHiddenEntryVisibility();
      }
      callbacks.onSwitchTab?.('hidden');
    }
  });

  const hiddenLoader = $('hidden-loader');
  if (hiddenLoader) {
    hiddenObserver = new IntersectionObserver(
      (entries) => {
        if (entries[0].isIntersecting && state.activeTab === 'hidden' && state.hidden.unlocked && state.hidden.hasMore) {
          loadHiddenView(false);
        }
      },
      { rootMargin: '400px' }
    );
    hiddenObserver.observe(hiddenLoader);
  }

  // Metadata edit modal
  $('meta-rot-control')?.querySelectorAll('button').forEach((btn) => {
    btn.addEventListener('click', () => {
      selectedRotDelta = parseInt(btn.dataset.rot, 10) || 0;
      $('meta-rot-control').querySelectorAll('button').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
    });
  });

  $('metadata-edit-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const ids = metaEditingItems.map((i) => i.id).filter(Boolean);
    if (ids.length === 0) return;

    const dateVal = $('meta-date-input')?.value.trim();
    const shiftDays = parseInt($('meta-shift-days')?.value, 10) || 0;
    const shiftHours = parseInt($('meta-shift-hours')?.value, 10) || 0;
    const shiftMinutes = shiftDays * 1440 + shiftHours * 60;
    const writeExif = Boolean($('meta-write-exif')?.checked);

    try {
      const payload = {
        ids,
        rotationDelta: selectedRotDelta,
        writeExif,
      };
      if (dateVal && shiftMinutes === 0) {
        payload.dateTaken = new Date(dateVal).toISOString();
      } else if (shiftMinutes !== 0) {
        payload.shiftMinutes = shiftMinutes;
      }

      const res = await api.updateMediaMetadata(payload);
      for (const updated of res.items || []) {
        syncMediaFieldsInMemory(updated.id, updated);
        document.querySelectorAll(`.gallery-item[data-media-id="${updated.id}"] img`).forEach((imgEl) => {
          imgEl.src = updated.thumbUrl;
          imgEl.dataset.src = updated.thumbUrl;
        });
      }
      $('metadata-modal')?.classList.add('hidden');
      clearSelection();
      showToast(`Updated metadata for ${res.updated} item(s)`);
      if (callbacks.onMediaRestored) callbacks.onMediaRestored();
    } catch (err) {
      showToast(`Metadata update failed: ${err.message}`);
    }
  });

  // Share link modal
  $('share-create-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!pendingShareTarget) return;
    try {
      const res = await api.createShare({
        ...pendingShareTarget,
        title: $('share-title-input')?.value.trim() || null,
        expiresIn: $('share-expiry-select')?.value || '7d',
        passcode: $('share-passcode-input')?.value.trim() || null,
        allowDownload: Boolean($('share-download-check')?.checked),
      });
      const fullUrl = `${window.location.origin}${res.share.url}`;
      const urlOut = $('share-url-output');
      const qrWrap = $('share-qr-wrap');
      if (urlOut) urlOut.value = fullUrl;
      if (qrWrap) {
        try {
          qrWrap.innerHTML = createQrSvg(fullUrl, 168);
        } catch (_) {
          qrWrap.innerHTML = '';
        }
      }
      $('share-result-box')?.classList.remove('hidden');
      clearSelection();
      showToast('Share link created');
    } catch (err) {
      showToast(`Share failed: ${err.message}`);
    }
  });

  $('share-copy-btn')?.addEventListener('click', async () => {
    const val = $('share-url-output')?.value;
    if (!val) return;
    try {
      await navigator.clipboard.writeText(val);
      showToast('Link copied to clipboard');
    } catch (_) {
      $('share-url-output')?.select();
      document.execCommand('copy');
      showToast('Link copied');
    }
  });

  applySidebarHiddenEntryVisibility();
  initUploader();
}
