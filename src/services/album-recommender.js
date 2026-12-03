/**
 * Smart Automatic Album Recommendation Engine
 *
 * Detects candidate collections from SQLite metadata + .gallery_cache/predicted_locations.json:
 *   1. Trips & Outings  — multi-photo clusters >= 25 km from modal home coordinates
 *   2. Events & Days    — high-density photo bursts within a few hours
 *   3. People & Groups  — People categories (Family, Friends), frequent duos, top individuals
 */
const db = require('../db');
const predictedStore = require('./predicted-locations');

const MIN_TRIP_ITEMS = 6;
const MIN_EVENT_ITEMS = 12;
const HOME_RADIUS_KM = 25;
const TRIP_TIME_GAP_MS = 36 * 3600 * 1000;
const TRIP_JUMP_KM = 60;
const EVENT_GAP_MS = 3 * 3600 * 1000;

function haversineKm(lat1, lng1, lat2, lng2) {
  const R = 6371;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLng = ((lng2 - lng1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((lat1 * Math.PI) / 180) * Math.cos((lat2 * Math.PI) / 180) * Math.sin(dLng / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function parseTs(str) {
  const t = Date.parse(str || '');
  return Number.isFinite(t) ? t : null;
}

function fmtShortDateRange(startTs, endTs) {
  const a = new Date(startTs);
  const b = new Date(endTs);
  const mA = a.toLocaleDateString('en-US', { month: 'short' });
  const mB = b.toLocaleDateString('en-US', { month: 'short' });
  const dA = a.getDate();
  const dB = b.getDate();
  const yA = a.getFullYear();
  const yB = b.getFullYear();

  if (yA === yB && mA === mB && dA === dB) return `${mA} ${dA}, ${yA}`;
  if (yA === yB && mA === mB) return `${mA} ${dA}–${dB}, ${yA}`;
  if (yA === yB) return `${mA} ${dA} – ${mB} ${dB}, ${yA}`;
  return `${mA} ${yA} – ${mB} ${yB}`;
}

function overlapRatio(idsA, setB) {
  if (idsA.length === 0 || setB.size === 0) return 0;
  let shared = 0;
  for (const id of idsA) {
    if (setB.has(id)) shared++;
  }
  const smaller = Math.min(idsA.length, setB.size);
  return smaller > 0 ? shared / smaller : 0;
}

function findHomeCoords(located) {
  if (located.length < 15) return null;
  const cells = new Map();
  for (const p of located) {
    const key = `${p.lat.toFixed(1)},${p.lng.toFixed(1)}`;
    let c = cells.get(key);
    if (!c) {
      c = { count: 0, sumLat: 0, sumLng: 0 };
      cells.set(key, c);
    }
    c.count++;
    c.sumLat += p.lat;
    c.sumLng += p.lng;
  }
  let best = null;
  for (const c of cells.values()) {
    if (!best || c.count > best.count) best = c;
  }
  if (!best || best.count < Math.max(8, located.length * 0.12)) return null;
  return { lat: best.sumLat / best.count, lng: best.sumLng / best.count };
}

function cleanPlaceTitle(name) {
  if (!name || /^Near\s+-?\d/i.test(name)) return null;
  return String(name).split(',')[0].trim() || null;
}

function sampleDiversityThumbs(orderedIds, maxCount = 4) {
  if (orderedIds.length <= maxCount) return orderedIds;
  const picked = [];
  const seen = new Set();
  const last = orderedIds.length - 1;
  for (let i = 0; i < maxCount; i++) {
    const idx = Math.round((i / (maxCount - 1)) * last);
    const id = orderedIds[idx];
    if (!seen.has(id)) {
      seen.add(id);
      picked.push(id);
    }
  }
  for (const id of orderedIds) {
    if (picked.length >= maxCount) break;
    if (!seen.has(id)) {
      seen.add(id);
      picked.push(id);
    }
  }
  return picked;
}

function getAlbumRecommendations({ limit = 14 } = {}) {
  const allMedia = db.getAllMediaCompactForRecs();
  if (allMedia.length === 0) return [];

  const predictedMap = predictedStore.getActivePredictedMap();
  const dismissedKeys = db.getDismissedRecommendationKeys();

  // Existing album membership sets to skip duplicates
  const albumSets = new Map();
  for (const row of db.getAllAlbumMemberIds()) {
    if (!albumSets.has(row.album_id)) albumSets.set(row.album_id, new Set());
    albumSets.get(row.album_id).add(row.media_id);
  }
  const existingAlbumMemberSets = [...albumSets.values()];

  const candidates = [];
  const mediaById = new Map();

  // 1. Located items (verified GPS + confident predicted locations)
  const located = [];
  for (const m of allMedia) {
    mediaById.set(m.id, m);
    const ts = parseTs(m.sort_date);
    let lat = m.latitude;
    let lng = m.longitude;
    let placeName = m.location_name;

    if (lat == null || lng == null) {
      const pred = predictedMap.get(m.id);
      if (pred && (pred.status === 'edited' || pred.confidence >= 0.65)) {
        lat = pred.lat;
        lng = pred.lng;
        placeName = pred.placeName || placeName;
      }
    }

    if (lat != null && lng != null && ts !== null) {
      located.push({ id: m.id, lat, lng, ts, placeName, hasExifDate: Boolean(m.date_taken) });
    }
  }

  // Trips & Outings
  const home = findHomeCoords(located);
  const away = home
    ? located.filter(p => haversineKm(home.lat, home.lng, p.lat, p.lng) >= HOME_RADIUS_KM)
    : [];

  if (away.length >= MIN_TRIP_ITEMS) {
    const tripClusters = [];
    let cur = [away[0]];
    for (let i = 1; i < away.length; i++) {
      const prev = cur[cur.length - 1];
      const next = away[i];
      if (next.ts - prev.ts > TRIP_TIME_GAP_MS || haversineKm(prev.lat, prev.lng, next.lat, next.lng) > TRIP_JUMP_KM) {
        tripClusters.push(cur);
        cur = [next];
      } else {
        cur.push(next);
      }
    }
    tripClusters.push(cur);

    for (const grp of tripClusters) {
      if (grp.length < MIN_TRIP_ITEMS) continue;
      const startTs = grp[0].ts;
      const endTs = grp[grp.length - 1].ts;
      const placeCounts = new Map();
      for (const g of grp) {
        const clean = cleanPlaceTitle(g.placeName);
        if (clean) placeCounts.set(clean, (placeCounts.get(clean) || 0) + 1);
      }
      let topPlace = null;
      let topCount = 0;
      for (const [pl, c] of placeCounts.entries()) {
        if (c > topCount) {
          topPlace = pl;
          topCount = c;
        }
      }
      const dateStr = fmtShortDateRange(startTs, endTs);
      const dayKey = new Date(startTs).toISOString().slice(0, 10);
      const title = topPlace ? `Trip to ${topPlace}` : `Trip · ${dateStr}`;
      candidates.push({
        key: `trip:${dayKey}:${grp[0].id}`,
        title,
        subtitle: dateStr,
        reason: 'Trip',
        mediaIds: grp.map(g => g.id),
        score: grp.length * 1.4 + (topPlace ? 18 : 6) + startTs / 1e11,
      });
    }
  }

  // 2. Events & Days (dense bursts)
  const tripSets = candidates.map(c => new Set(c.mediaIds));
  const timed = allMedia
    .map(m => ({ ...m, ts: parseTs(m.sort_date) }))
    .filter(m => m.ts !== null);

  if (timed.length >= MIN_EVENT_ITEMS) {
    const bursts = [];
    let cur = [timed[0]];
    for (let i = 1; i < timed.length; i++) {
      const prev = cur[cur.length - 1];
      const next = timed[i];
      if (next.ts - prev.ts <= EVENT_GAP_MS && next.ts - cur[0].ts <= 12 * 3600 * 1000) {
        cur.push(next);
      } else {
        if (cur.length >= MIN_EVENT_ITEMS) bursts.push(cur);
        cur = [next];
      }
    }
    if (cur.length >= MIN_EVENT_ITEMS) bursts.push(cur);

    for (const grp of bursts) {
      const ids = grp.map(g => g.id);
      if (tripSets.some(ts => overlapRatio(ids, ts) >= 0.55)) continue;
      const startTs = grp[0].ts;
      const endTs = grp[grp.length - 1].ts;
      const dateStr = fmtShortDateRange(startTs, endTs);
      const dayKey = new Date(startTs).toISOString().slice(0, 10);
      candidates.push({
        key: `event:${dayKey}:${grp[0].id}`,
        title: `${dateStr} Event`,
        subtitle: `${grp.length} moments captured together`,
        reason: 'Event',
        mediaIds: ids,
        score: grp.length * 1.1 + startTs / 1e11,
      });
    }
  }

  // 3. People & Categories
  const facesCompact = db.getAllFacesCompact();
  const byCategory = new Map();
  const byPerson = new Map();
  const mediaPeople = new Map();

  for (const row of facesCompact) {
    if (!mediaPeople.has(row.media_id)) mediaPeople.set(row.media_id, []);
    mediaPeople.get(row.media_id).push(row);

    if (!byPerson.has(row.person_id)) {
      byPerson.set(row.person_id, {
        id: row.person_id,
        name: row.name,
        relation: row.relation,
        category: row.category,
        mediaIds: new Set(),
      });
    }
    byPerson.get(row.person_id).mediaIds.add(row.media_id);

    const cat = row.category ? row.category.trim() : '';
    if (cat) {
      if (!byCategory.has(cat)) byCategory.set(cat, new Set());
      byCategory.get(cat).add(row.media_id);
    }
  }

  for (const [cat, idSet] of byCategory.entries()) {
    if (idSet.size < 6) continue;
    const ids = [...idSet].sort((a, b) => b - a);
    const title = cat === 'Family' ? 'Family Moments' : cat === 'Friends' ? 'With Friends' : `${cat} Highlights`;
    candidates.push({
      key: `category:${cat.toLowerCase()}`,
      title,
      subtitle: `${ids.length} ${cat.toLowerCase()} memories`,
      reason: cat,
      mediaIds: ids,
      score: 40 + Math.min(ids.length, 200),
    });
  }

  // Co-occurring named/related pairs
  const duoCounts = new Map();
  for (const [mediaId, faces] of mediaPeople.entries()) {
    const uniq = [];
    const seen = new Set();
    for (const f of faces) {
      if (!seen.has(f.person_id)) {
        seen.add(f.person_id);
        uniq.push(f);
      }
    }
    if (uniq.length < 2 || uniq.length > 6) continue;
    uniq.sort((a, b) => a.person_id - b.person_id);
    for (let i = 0; i < uniq.length; i++) {
      for (let j = i + 1; j < uniq.length; j++) {
        const a = uniq[i];
        const b = uniq[j];
        if (!a.name && !b.name && !a.relation && !b.relation) continue;
        const dKey = `${a.person_id}_${b.person_id}`;
        if (!duoCounts.has(dKey)) {
          duoCounts.set(dKey, { a, b, ids: [] });
        }
        duoCounts.get(dKey).ids.push(mediaId);
      }
    }
  }

  for (const [dKey, duo] of duoCounts.entries()) {
    if (duo.ids.length < 6) continue;
    const labelA = duo.a.name || duo.a.relation || `Person ${duo.a.person_id}`;
    const labelB = duo.b.name || duo.b.relation || `Person ${duo.b.person_id}`;
    candidates.push({
      key: `duo:${dKey}`,
      title: `${labelA} & ${labelB}`,
      subtitle: `${duo.ids.length} photos together`,
      reason: 'People',
      mediaIds: duo.ids,
      score: 30 + Math.min(duo.ids.length, 150),
    });
  }

  // Top individual highlight collections (named or top recognized people)
  const personList = [...byPerson.values()]
    .filter(p => p.mediaIds.size >= 15)
    .sort((a, b) => {
      const aNamed = a.name || a.relation ? 1 : 0;
      const bNamed = b.name || b.relation ? 1 : 0;
      if (aNamed !== bNamed) return bNamed - aNamed;
      return b.mediaIds.size - a.mediaIds.size;
    })
    .slice(0, 6);

  for (const p of personList) {
    const label = p.name || p.relation || `Person ${p.id}`;
    const ids = [...p.mediaIds].sort((a, b) => b - a);
    candidates.push({
      key: `person:${p.id}`,
      title: `Best of ${label}`,
      subtitle: `${ids.length} appearances`,
      reason: p.category || 'People',
      mediaIds: ids,
      score: 15 + (p.name || p.relation ? 25 : 0) + Math.min(ids.length, 120) * 0.5,
    });
  }

  // Filter dismissed & near-duplicate saved albums, sort newest/highest scored first
  const filtered = [];
  for (const c of candidates) {
    if (dismissedKeys.has(c.key)) continue;
    if (existingAlbumMemberSets.some(set => overlapRatio(c.mediaIds, set) >= 0.65)) continue;
    filtered.push(c);
  }

  filtered.sort((a, b) => b.score - a.score);

  return filtered.slice(0, limit).map(c => {
    // Prefer newest items first inside album, but stride collage thumbs for visual diversity
    const orderedIds = [...c.mediaIds].sort((a, b) => b - a);
    const previewIds = sampleDiversityThumbs(orderedIds, 4);
    return {
      key: c.key,
      title: c.title,
      subtitle: c.subtitle,
      reason: c.reason,
      count: orderedIds.length,
      mediaIds: orderedIds.slice(0, 400),
      coverUrl: previewIds[0] ? `/api/thumb/${previewIds[0]}` : null,
      previewThumbs: previewIds.map(id => `/api/thumb/${id}`),
    };
  });
}

module.exports = { getAlbumRecommendations };
