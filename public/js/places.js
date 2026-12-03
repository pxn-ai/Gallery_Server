import { state, settings } from './state.js';
import * as api from './api.js';
import { appendGalleryItems, fmtNum, showToast, syncMediaFieldsInMemory } from './grid.js';
import { openLightbox } from './lightbox.js';

const $ = (id) => document.getElementById(id);
const els = {
  mapWrap: $('places-map-wrap'),
  map: $('places-map'),
  count: $('places-count'),
  empty: $('places-empty'),
  resetSubsetBtn: $('places-reset-subset-btn'),
  sourceFilter: $('places-source-filter'),
  layerSwitcher: $('map-layer-switcher'),
  fitBtn: $('places-fit-btn'),
  browseViewBtn: $('places-browse-view-btn'),
  drawer: $('places-drawer'),
  drawerTitle: $('places-drawer-title'),
  drawerSubtitle: $('places-drawer-subtitle'),
  drawerZoomBtn: $('places-drawer-zoom-btn'),
  drawerGmapsLink: $('places-drawer-gmaps-link'),
  drawerClose: $('places-drawer-close'),
  drawerGrid: $('places-drawer-grid'),
  drawerMore: $('places-drawer-more'),
  drawerMoreBtn: $('places-drawer-more-btn'),
  editBanner: $('places-edit-banner'),
  editTitle: $('places-edit-title'),
  editCoords: $('places-edit-coords'),
  editLabelInput: $('places-edit-label-input'),
  editSaveBtn: $('places-edit-save-btn'),
  editRemoveBtn: $('places-edit-remove-btn'),
  editCancelBtn: $('places-edit-cancel-btn'),
};

let placesLoadPromise = null;
let editMarker = null;
let editCoordsState = null;

function activePoints() {
  const base = state.places.overridePoints || state.places.allPoints;
  if (state.places.sourceFilter === 'verified') return base.filter((p) => !p.isPredicted);
  if (state.places.sourceFilter === 'predicted') return base.filter((p) => Boolean(p.isPredicted));
  return base;
}

export function setMapLayer(layer) {
  const valid = ['roadmap', 'satellite', 'terrain'].includes(layer) ? layer : 'roadmap';
  state.places.activeMapLayer = valid;
  els.layerSwitcher?.querySelectorAll('.map-layer-btn').forEach((b) => {
    b.classList.toggle('active', b.dataset.layer === valid);
  });

  if (state.places.mapEngine === 'google' && state.places.googleMap) {
    state.places.googleMap.setMapTypeId(valid === 'satellite' ? 'hybrid' : valid);
    return;
  }
  if (state.places.leafletMap && state.places.googleTileLayers) {
    Object.values(state.places.googleTileLayers).forEach((tl) => {
      if (state.places.leafletMap.hasLayer(tl)) state.places.leafletMap.removeLayer(tl);
    });
    state.places.googleTileLayers[valid].addTo(state.places.leafletMap);
  }
}

export function invalidatePlacesMap() {
  if (state.places.leafletMap) {
    requestAnimationFrame(() => state.places.leafletMap.invalidateSize());
    setTimeout(() => state.places.leafletMap && state.places.leafletMap.invalidateSize(), 150);
  }
}

export function fitMapToAllPoints() {
  const pts = activePoints();
  if (pts.length === 0) return;

  if (state.places.mapEngine === 'google' && state.places.googleMap) {
    const bounds = new window.google.maps.LatLngBounds();
    pts.forEach((p) => bounds.extend({ lat: p.lat, lng: p.lng }));
    state.places.googleMap.fitBounds(bounds);
    return;
  }

  if (state.places.leafletMap) {
    const latLngs = pts.map((p) => [p.lat, p.lng]);
    const bounds = window.L.latLngBounds(latLngs);
    state.places.leafletMap.fitBounds(bounds, { padding: [56, 56], maxZoom: 14 });
  }
}

function scheduleRenderMapClusters() {
  if (state.places.clusterTimer) clearTimeout(state.places.clusterTimer);
  state.places.clusterTimer = setTimeout(renderMapClusters, 60);
}

function renderMapClusters() {
  if (state.places.mapEngine === 'google' && state.places.googleMap) {
    renderGoogleSdkClusters();
    return;
  }
  if (!state.places.leafletMap || !state.places.markerLayer) return;

  const L = window.L;
  const map = state.places.leafletMap;
  const pts = activePoints();
  const zoom = map.getZoom();
  const viewBounds = map.getBounds();
  const paddedBounds = viewBounds.pad(0.25);

  let inViewCount = 0;
  const cellSize = zoom >= 19 ? 22 : 68;
  const buckets = new Map();

  for (const p of pts) {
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
        predictedCount: p.isPredicted ? 1 : 0,
        verifiedCount: p.isPredicted ? 0 : 1,
        placeName: p.placeName || null,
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
      if (p.isPredicted) bucket.predictedCount++;
      else bucket.verifiedCount++;
      if (!bucket.placeName && p.placeName) bucket.placeName = p.placeName;
      bucket.sumLat += p.lat;
      bucket.sumLng += p.lng;
      if (p.lat < bucket.minLat) bucket.minLat = p.lat;
      if (p.lat > bucket.maxLat) bucket.maxLat = p.lat;
      if (p.lng < bucket.minLng) bucket.minLng = p.lng;
      if (p.lng > bucket.maxLng) bucket.maxLng = p.lng;
    }
  }

  const label = state.places.overridePoints
    ? 'selected located'
    : state.places.sourceFilter === 'predicted'
    ? 'AI suggested'
    : state.places.sourceFilter === 'verified'
    ? 'verified GPS'
    : 'located';
  els.count.textContent = `${fmtNum(pts.length)} ${label} · ${fmtNum(inViewCount)} in view`;

  state.places.markerLayer.clearLayers();
  for (const bucket of buckets.values()) {
    const count = bucket.ids.length;
    const lat = bucket.sumLat / count;
    const lng = bucket.sumLng / count;
    const isActive = state.places.activeClusterKey === bucket.key;
    const allPredicted = bucket.predictedCount > 0 && bucket.verifiedCount === 0;
    const hasPredicted = bucket.predictedCount > 0;

    const html = `
      <div class="map-photo-pin${isActive ? ' active' : ''}${allPredicted ? ' is-predicted' : ''}">
        <div class="map-photo-pin-card">
          <img src="/api/thumb/${bucket.repId}?p=high" alt="" decoding="async" onload="this.classList.add('loaded')">
        </div>
        ${count > 1 ? `<span class="map-photo-pin-badge">${allPredicted ? '✦ ' : ''}${fmtNum(count)}</span>` : allPredicted ? `<span class="map-photo-pin-badge map-pin-ai-tag" title="AI Suggested Location">✦</span>` : ''}
        <div class="map-photo-pin-tip"></div>
      </div>
    `;

    const icon = L.divIcon({
      html,
      className: 'map-photo-marker',
      iconSize: [54, 62],
      iconAnchor: [27, 60],
    });

    const marker = L.marker([lat, lng], {
      icon,
      zIndexOffset: count > 1 ? Math.min(count, 500) : 0,
    });
    marker.on('click', () => {
      if (state.places.editingItem) return; // Keep map clicks clean during pin edit
      state.places.activeClusterKey = bucket.key;
      renderMapClusters();
      const baseTitle = bucket.placeName
        ? (count === 1 ? bucket.placeName : `${count} Photos · ${bucket.placeName}`)
        : (count === 1 ? (allPredicted ? 'AI Suggested Location' : 'Photo Location') : `${count} Photos Nearby`);
      openPlacesDrawer({
        title: baseTitle,
        lat,
        lng,
        ids: bucket.ids,
        predictedCount: bucket.predictedCount,
        bounds: {
          minLat: bucket.minLat,
          maxLat: bucket.maxLat,
          minLng: bucket.minLng,
          maxLng: bucket.maxLng,
        },
      });
    });
    marker.addTo(state.places.markerLayer);
  }
}

function renderGoogleSdkClusters() {
  const map = state.places.googleMap;
  if (!map) return;
  const bounds = map.getBounds();
  if (!bounds) return;

  const pts = activePoints();
  const zoom = map.getZoom() || 8;
  const cellDeg = Math.max(0.0005, 18 / Math.pow(2, zoom));
  const buckets = new Map();
  let inViewCount = 0;

  for (const p of pts) {
    if (bounds.contains({ lat: p.lat, lng: p.lng })) inViewCount++;
    const key = `${Math.floor(p.lat / cellDeg)}:${Math.floor(p.lng / cellDeg)}`;
    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = {
        key,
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

  els.count.textContent = `${fmtNum(pts.length)} geotagged · ${fmtNum(inViewCount)} in view`;
  state.places.googleMarkers.forEach((m) => m.setMap(null));
  state.places.googleMarkers = [];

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
    state.places.googleMarkers.push(marker);
  }
}

function initLeafletGoogleMap() {
  if (state.places.leafletMap) {
    invalidatePlacesMap();
    return;
  }
  if (typeof window.L === 'undefined') {
    els.count.textContent = 'Map library failed to load';
    return;
  }

  state.places.mapEngine = 'leaflet';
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

  state.places.googleTileLayers = { roadmap, satellite, terrain };
  const initialLayer = ['roadmap', 'satellite', 'terrain'].includes(settings.defaultMapLayer)
    ? settings.defaultMapLayer
    : 'roadmap';
  state.places.activeMapLayer = initialLayer;
  els.layerSwitcher?.querySelectorAll('.map-layer-btn').forEach((b) => {
    b.classList.toggle('active', b.dataset.layer === initialLayer);
  });

  const map = L.map(els.map, {
    zoomControl: false,
    layers: [state.places.googleTileLayers[initialLayer]],
  });
  L.control.zoom({ position: 'bottomright' }).addTo(map);

  state.places.markerLayer = L.layerGroup().addTo(map);
  state.places.leafletMap = map;

  fitMapToAllPoints();
  map.on('moveend zoomend', scheduleRenderMapClusters);
  requestAnimationFrame(() => {
    map.invalidateSize();
    renderMapClusters();
  });
}

function initOfficialGoogleMap(apiKey) {
  return new Promise((resolve, reject) => {
    let settled = false;
    window.gm_authFailure = () => {
      if (!settled) {
        settled = true;
        reject(new Error('Google Maps auth failure'));
      } else {
        state.places.googleMap = null;
        els.map.innerHTML = '';
        initLeafletGoogleMap();
      }
    };

    const startGoogleMap = () => {
      try {
        const bounds = new window.google.maps.LatLngBounds();
        activePoints().forEach((p) => bounds.extend({ lat: p.lat, lng: p.lng }));

        state.places.mapEngine = 'google';
        state.places.googleMap = new window.google.maps.Map(els.map, {
          center: bounds.getCenter(),
          zoom: 8,
          mapTypeId: state.places.activeMapLayer === 'satellite' ? 'hybrid' : state.places.activeMapLayer,
          streetViewControl: false,
          fullscreenControl: false,
        });
        state.places.googleMap.fitBounds(bounds);
        state.places.googleMap.addListener('idle', scheduleRenderMapClusters);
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

async function initPlacesMap() {
  state.places.activeMapLayer = settings.defaultMapLayer || 'roadmap';
  if (state.config.googleMapsApiKey && !state.places.googleMap && !state.places.leafletMap) {
    try {
      await initOfficialGoogleMap(state.config.googleMapsApiKey);
      return;
    } catch (err) {
      console.warn('Official Google Maps SDK unavailable, using Google tile layer:', err.message);
    }
  }
  initLeafletGoogleMap();
}

export async function loadPlaces(forceReload = false) {
  if (state.places.loaded && !forceReload) {
    invalidatePlacesMap();
    renderMapClusters();
    return;
  }
  if (placesLoadPromise) return placesLoadPromise;

  placesLoadPromise = (async () => {
    try {
      const data = await api.fetchLocations();
      state.places.allPoints = data.points || [];
      state.places.loaded = true;

      if (state.places.allPoints.length === 0) {
        els.mapWrap.classList.add('hidden');
        els.empty.classList.remove('hidden');
        return;
      }

      els.empty.classList.add('hidden');
      els.mapWrap.classList.remove('hidden');
      await initPlacesMap();
      if (forceReload) renderMapClusters();
    } catch (err) {
      console.error('Places:', err);
    } finally {
      placesLoadPromise = null;
    }
  })();

  return placesLoadPromise;
}

export async function reloadPlaces() {
  return loadPlaces(true);
}

export async function openPlacesDrawer({ title, lat, lng, ids, predictedCount = 0, bounds }) {
  state.places.drawerIds = ids;
  state.places.drawerOffset = 0;
  state.places.drawerItems = [];

  els.drawerTitle.textContent = title;
  const subParts = [`${lat.toFixed(4)}, ${lng.toFixed(4)}`];
  if (predictedCount > 0) subParts.push(`${predictedCount} AI suggested`);
  els.drawerSubtitle.textContent = subParts.join(' · ');
  els.drawerGmapsLink.href = `https://www.google.com/maps?q=${lat.toFixed(6)},${lng.toFixed(6)}`;
  els.drawerGrid.innerHTML = '';
  els.drawer.classList.remove('hidden');

  const canZoomIn =
    bounds &&
    state.places.leafletMap &&
    (bounds.maxLat - bounds.minLat > 0.0004 || bounds.maxLng - bounds.minLng > 0.0004) &&
    state.places.leafletMap.getZoom() < 18;

  els.drawerZoomBtn.classList.toggle('hidden', !canZoomIn);
  if (canZoomIn) {
    els.drawerZoomBtn.onclick = () => {
      state.places.leafletMap.fitBounds(
        [
          [bounds.minLat, bounds.minLng],
          [bounds.maxLat, bounds.maxLng],
        ],
        { padding: [60, 60], maxZoom: 17 }
      );
    };
  }

  if (ids.length === 0) {
    els.drawerMore.classList.add('hidden');
    return;
  }

  await loadMoreDrawerPhotos();
}

async function loadMoreDrawerPhotos() {
  const batchIds = state.places.drawerIds.slice(state.places.drawerOffset, state.places.drawerOffset + 60);
  if (batchIds.length === 0) {
    els.drawerMore.classList.add('hidden');
    return;
  }

  els.drawerMoreBtn.textContent = 'Loading...';
  try {
    const data = await api.fetchMediaBatch(batchIds);
    appendGalleryItems(data.items || [], els.drawerGrid, state.places.drawerItems, {
      onOpen: (idx) => openLightbox(idx, state.places.drawerItems),
    });

    state.places.drawerOffset += batchIds.length;
    const remaining = state.places.drawerIds.length - state.places.drawerOffset;
    if (remaining > 0) {
      els.drawerMore.classList.remove('hidden');
      els.drawerMoreBtn.textContent = `Load more (${remaining} remaining)`;
    } else {
      els.drawerMore.classList.add('hidden');
    }
  } catch (err) {
    console.error('Places drawer:', err);
    els.drawerMoreBtn.textContent = 'Retry';
  }
}

export function closePlacesDrawer() {
  els.drawer?.classList.add('hidden');
  state.places.activeClusterKey = null;
  if (state.places.leafletMap) renderMapClusters();
}

function openInViewDrawer() {
  if (!state.places.leafletMap && !state.places.googleMap) return;
  const inViewIds = [];
  let sumLat = 0;
  let sumLng = 0;

  for (const p of activePoints()) {
    const inside = state.places.leafletMap
      ? state.places.leafletMap.getBounds().contains([p.lat, p.lng])
      : state.places.googleMap.getBounds().contains({ lat: p.lat, lng: p.lng });
    if (inside) {
      inViewIds.push(p.id);
      sumLat += p.lat;
      sumLng += p.lng;
    }
  }

  if (inViewIds.length === 0) {
    const center = state.places.leafletMap ? state.places.leafletMap.getCenter() : { lat: 0, lng: 0 };
    openPlacesDrawer({ title: 'No photos in current view', lat: center.lat, lng: center.lng, ids: [], bounds: null });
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

export async function focusMapAt(lat, lng, mediaId) {
  await loadPlaces();
  if (state.places.leafletMap) {
    state.places.leafletMap.setView([lat, lng], 16);
    setTimeout(renderMapClusters, 200);
  } else if (state.places.googleMap) {
    state.places.googleMap.setCenter({ lat, lng });
    state.places.googleMap.setZoom(16);
  }
  if (mediaId) {
    openPlacesDrawer({ title: 'Photo Location', lat, lng, ids: [mediaId], bounds: null });
  }
}

export async function showSubsetOnMap(items) {
  const geo = items
    .filter((i) => (i.displayLat && i.displayLng) || (i.latitude && i.longitude))
    .map((i) => ({
      id: i.id,
      lat: i.displayLat || i.latitude,
      lng: i.displayLng || i.longitude,
      type: i.type,
      date: i.date,
      isPredicted: Boolean(i.isLocationPredicted),
      placeName: i.displayPlaceName || null,
    }));

  await loadPlaces();
  state.places.overridePoints = geo;
  els.resetSubsetBtn.classList.remove('hidden');
  fitMapToAllPoints();
  renderMapClusters();
}

export function stopPinEdit() {
  state.places.editingItem = null;
  editCoordsState = null;
  els.editBanner?.classList.add('hidden');
  if (editMarker && state.places.leafletMap) {
    state.places.leafletMap.removeLayer(editMarker);
  }
  editMarker = null;
  if (els.map) els.map.style.cursor = '';
}

export async function startPinEdit(mediaItem) {
  if (!mediaItem) return;
  await loadPlaces();
  closePlacesDrawer();

  const startLat = mediaItem.displayLat || mediaItem.predictedLocation?.lat || mediaItem.latitude || 7.2;
  const startLng = mediaItem.displayLng || mediaItem.predictedLocation?.lng || mediaItem.longitude || 80.0;
  const startPlace = mediaItem.displayPlaceName || mediaItem.predictedLocation?.placeName || '';

  state.places.editingItem = mediaItem;
  editCoordsState = { lat: startLat, lng: startLng };

  if (els.editTitle) els.editTitle.textContent = `Edit Pin · ${mediaItem.name}`;
  if (els.editCoords) els.editCoords.textContent = `${startLat.toFixed(5)}, ${startLng.toFixed(5)} · Click map or drag marker`;
  if (els.editLabelInput) els.editLabelInput.value = startPlace;
  if (els.editRemoveBtn) {
    els.editRemoveBtn.classList.toggle('hidden', !mediaItem.predictedLocation && !mediaItem.isLocationPredicted);
  }
  els.editBanner?.classList.remove('hidden');

  if (state.places.leafletMap && window.L) {
    const map = state.places.leafletMap;
    map.setView([startLat, startLng], Math.max(map.getZoom(), 14));
    if (editMarker) map.removeLayer(editMarker);

    const pinIcon = window.L.divIcon({
      className: 'map-edit-pin',
      html: '<div class="map-edit-pin-dot"></div>',
      iconSize: [24, 24],
      iconAnchor: [12, 12],
    });
    editMarker = window.L.marker([startLat, startLng], { draggable: true, icon: pinIcon, zIndexOffset: 2000 }).addTo(map);
    editMarker.on('dragend', () => {
      const ll = editMarker.getLatLng();
      editCoordsState = { lat: ll.lat, lng: ll.lng };
      if (els.editCoords) els.editCoords.textContent = `${ll.lat.toFixed(5)}, ${ll.lng.toFixed(5)} · Ready to save`;
    });
    if (els.map) els.map.style.cursor = 'crosshair';
  }
}

export function setMapSourceFilter(source) {
  const valid = ['all', 'verified', 'predicted'].includes(source) ? source : 'all';
  state.places.sourceFilter = valid;
  els.sourceFilter?.querySelectorAll('[data-source]').forEach((b) => {
    b.classList.toggle('active', b.dataset.source === valid);
  });
  renderMapClusters();
}

export function initPlacesView() {
  els.drawerClose?.addEventListener('click', closePlacesDrawer);
  els.fitBtn?.addEventListener('click', fitMapToAllPoints);
  els.browseViewBtn?.addEventListener('click', openInViewDrawer);
  els.drawerMoreBtn?.addEventListener('click', loadMoreDrawerPhotos);
  els.resetSubsetBtn?.addEventListener('click', () => {
    state.places.overridePoints = null;
    els.resetSubsetBtn.classList.add('hidden');
    fitMapToAllPoints();
    renderMapClusters();
  });

  els.sourceFilter?.querySelectorAll('[data-source]').forEach((btn) => {
    btn.addEventListener('click', () => setMapSourceFilter(btn.dataset.source));
  });

  els.layerSwitcher?.querySelectorAll('.map-layer-btn').forEach((btn) => {
    btn.addEventListener('click', () => setMapLayer(btn.dataset.layer));
  });

  // Map click moves edit marker when editing pin
  document.addEventListener('click', () => {});
  const attachMapClickLater = () => {
    const map = state.places.leafletMap;
    if (map && !map._hasEditClickHook) {
      map._hasEditClickHook = true;
      map.on('click', (e) => {
        if (!state.places.editingItem || !editMarker) return;
        editCoordsState = { lat: e.latlng.lat, lng: e.latlng.lng };
        editMarker.setLatLng([e.latlng.lat, e.latlng.lng]);
        if (els.editCoords) {
          els.editCoords.textContent = `${e.latlng.lat.toFixed(5)}, ${e.latlng.lng.toFixed(5)} · Ready to save`;
        }
      });
    }
  };
  setInterval(attachMapClickLater, 1000);

  els.editCancelBtn?.addEventListener('click', stopPinEdit);

  els.editSaveBtn?.addEventListener('click', async () => {
    const item = state.places.editingItem;
    if (!item || !editCoordsState) return;
    const placeName = els.editLabelInput?.value.trim() || null;
    try {
      const res = await api.updatePredictedLocation(item.id, {
        lat: editCoordsState.lat,
        lng: editCoordsState.lng,
        placeName,
      });
      const saved = res.predictedLocation;
      syncMediaFieldsInMemory(item.id, {
        predictedLocation: saved,
        displayLat: saved.lat,
        displayLng: saved.lng,
        displayPlaceName: saved.placeName,
        isLocationPredicted: !(item.latitude && item.longitude),
      });
      stopPinEdit();
      await reloadPlaces();
      showToast('Location pin updated');
    } catch (err) {
      showToast(`Save failed: ${err.message}`);
    }
  });

  els.editRemoveBtn?.addEventListener('click', async () => {
    const item = state.places.editingItem;
    if (!item) return;
    try {
      await api.deletePredictedLocation(item.id);
      syncMediaFieldsInMemory(item.id, {
        predictedLocation: null,
        displayLat: item.latitude || null,
        displayLng: item.longitude || null,
        displayPlaceName: item.locationName || null,
        isLocationPredicted: false,
      });
      stopPinEdit();
      await reloadPlaces();
      showToast('Location suggestion removed');
    } catch (err) {
      showToast(`Remove failed: ${err.message}`);
    }
  });
}
