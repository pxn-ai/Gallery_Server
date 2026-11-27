const Database = require('better-sqlite3');
const path = require('path');
const fs = require('fs');

const DB_PATH = path.join(__dirname, '..', '.gallery_cache', 'gallery.db');

// Ensure cache directory exists
fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });

const db = new Database(DB_PATH);

// Enable WAL mode and concurrency/performance pragmas
db.pragma('journal_mode = WAL');
db.pragma('synchronous = NORMAL');
db.pragma('busy_timeout = 5000');
db.pragma('cache_size = -16000');
db.pragma('temp_store = MEMORY');

// Create tables
// Step 1: Create media table (without GPS columns if upgrading from v1)
db.exec(`
  CREATE TABLE IF NOT EXISTS media (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    file_path TEXT UNIQUE NOT NULL,
    file_name TEXT NOT NULL,
    media_type TEXT NOT NULL CHECK(media_type IN ('photo', 'video')),
    file_size INTEGER DEFAULT 0,
    width INTEGER,
    height INTEGER,
    duration REAL,
    date_taken TEXT,
    date_modified TEXT,
    latitude REAL,
    longitude REAL,
    location_name TEXT,
    thumb_path TEXT,
    preview_path TEXT,
    scanned_at TEXT DEFAULT (datetime('now'))
  );
`);

// Step 2: Add GPS columns if upgrading from v1 schema (before creating indexes)
try {
  db.exec(`ALTER TABLE media ADD COLUMN latitude REAL`);
} catch (_) { /* column already exists */ }
try {
  db.exec(`ALTER TABLE media ADD COLUMN longitude REAL`);
} catch (_) { /* column already exists */ }
try {
  db.exec(`ALTER TABLE media ADD COLUMN location_name TEXT`);
} catch (_) { /* column already exists */ }

// Step 3: Create indexes (now that all columns exist)
db.exec(`
  CREATE INDEX IF NOT EXISTS idx_media_type ON media(media_type);
  CREATE INDEX IF NOT EXISTS idx_media_date ON media(date_taken DESC);
  CREATE INDEX IF NOT EXISTS idx_media_modified ON media(date_modified DESC);
  CREATE INDEX IF NOT EXISTS idx_media_sort_date ON media(COALESCE(date_taken, date_modified) DESC);
  CREATE INDEX IF NOT EXISTS idx_media_type_sort_date ON media(media_type, COALESCE(date_taken, date_modified) DESC);
  CREATE INDEX IF NOT EXISTS idx_media_month ON media(strftime('%Y-%m', COALESCE(date_taken, date_modified)));
  CREATE INDEX IF NOT EXISTS idx_media_day ON media(strftime('%Y-%m-%d', COALESCE(date_taken, date_modified)));
  CREATE INDEX IF NOT EXISTS idx_media_path ON media(file_path);
  CREATE INDEX IF NOT EXISTS idx_media_location ON media(latitude, longitude);
`);

// Step 4: Create AI-related tables
db.exec(`
  -- Face detections (one row per face found in a photo)
  CREATE TABLE IF NOT EXISTS faces (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    media_id INTEGER NOT NULL REFERENCES media(id) ON DELETE CASCADE,
    bbox_x REAL NOT NULL,
    bbox_y REAL NOT NULL,
    bbox_w REAL NOT NULL,
    bbox_h REAL NOT NULL,
    confidence REAL,
    embedding BLOB,
    person_id INTEGER REFERENCES people(id) ON DELETE SET NULL,
    created_at TEXT DEFAULT (datetime('now'))
  );

  CREATE INDEX IF NOT EXISTS idx_faces_media ON faces(media_id);
  CREATE INDEX IF NOT EXISTS idx_faces_person ON faces(person_id);

  -- Person clusters (one row per unique person)
  CREATE TABLE IF NOT EXISTS people (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT,
    representative_face_id INTEGER,
    face_count INTEGER DEFAULT 0,
    created_at TEXT DEFAULT (datetime('now'))
  );

  -- Track AI scan progress
  CREATE TABLE IF NOT EXISTS ai_scan_status (
    media_id INTEGER PRIMARY KEY REFERENCES media(id) ON DELETE CASCADE,
    scanned_at TEXT DEFAULT (datetime('now')),
    faces_found INTEGER DEFAULT 0
  );

  CREATE INDEX IF NOT EXISTS idx_ai_scan ON ai_scan_status(media_id);

  -- Shared state for the always-on background AI face-indexer daemon
  CREATE TABLE IF NOT EXISTS ai_worker_state (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    pid INTEGER,
    running INTEGER DEFAULT 0,
    current_file TEXT,
    started_at TEXT,
    last_heartbeat TEXT,
    errors INTEGER DEFAULT 0,
    mode TEXT DEFAULT 'daemon'
  );
  INSERT OR IGNORE INTO ai_worker_state (id, running, errors) VALUES (1, 0, 0);
`);

// Prepared statements
const stmts = {
  // Media CRUD
  upsert: db.prepare(`
    INSERT INTO media (file_path, file_name, media_type, file_size, width, height, duration, date_taken, date_modified, latitude, longitude)
    VALUES (@file_path, @file_name, @media_type, @file_size, @width, @height, @duration, @date_taken, @date_modified, @latitude, @longitude)
    ON CONFLICT(file_path) DO UPDATE SET
      file_size = @file_size, width = @width, height = @height, duration = @duration,
      date_taken = @date_taken, date_modified = @date_modified,
      latitude = @latitude, longitude = @longitude,
      scanned_at = datetime('now')
  `),
  updateThumb: db.prepare(`UPDATE media SET thumb_path = @thumb_path WHERE id = @id`),
  updatePreview: db.prepare(`UPDATE media SET preview_path = @preview_path WHERE id = @id`),
  getById: db.prepare(`SELECT * FROM media WHERE id = ?`),
  getPage: db.prepare(`
    SELECT * FROM media
    WHERE (@type = 'all' OR media_type = @type)
    ORDER BY COALESCE(date_taken, date_modified) DESC
    LIMIT @limit OFFSET @offset
  `),
  getCount: db.prepare(`
    SELECT COUNT(*) as count FROM media WHERE (@type = 'all' OR media_type = @type)
  `),
  getStats: db.prepare(`
    SELECT
      COUNT(*) as total,
      SUM(CASE WHEN media_type = 'photo' THEN 1 ELSE 0 END) as photos,
      SUM(CASE WHEN media_type = 'video' THEN 1 ELSE 0 END) as videos,
      SUM(file_size) as total_size
    FROM media
  `),
  getAll: db.prepare(`SELECT file_path FROM media`),
  getAllPathsAndSizes: db.prepare(`SELECT id, file_path, file_size FROM media`),
  getRecentMediaBatch: db.prepare(`
    SELECT id, file_path, file_name, media_type FROM media
    ORDER BY COALESCE(date_taken, date_modified) DESC
    LIMIT @limit OFFSET @offset
  `),
  deleteByPath: db.prepare(`DELETE FROM media WHERE file_path = ?`),
  getByPath: db.prepare(`SELECT * FROM media WHERE file_path = ?`),

  // Face CRUD
  insertFace: db.prepare(`
    INSERT INTO faces (media_id, bbox_x, bbox_y, bbox_w, bbox_h, confidence, embedding, person_id)
    VALUES (@media_id, @bbox_x, @bbox_y, @bbox_w, @bbox_h, @confidence, @embedding, @person_id)
  `),
  getFacesByMedia: db.prepare(`SELECT * FROM faces WHERE media_id = ?`),
  getFacesWithPersonByMedia: db.prepare(`
    SELECT f.id, f.person_id, f.bbox_x, f.bbox_y, f.bbox_w, f.bbox_h, f.confidence, p.name as person_name
    FROM faces f
    LEFT JOIN people p ON p.id = f.person_id
    WHERE f.media_id = ?
    ORDER BY f.confidence DESC
  `),
  getFaceById: db.prepare(`SELECT * FROM faces WHERE id = ?`),
  getFacesByPerson: db.prepare(`SELECT * FROM faces WHERE person_id = ?`),
  updateFacePerson: db.prepare(`UPDATE faces SET person_id = @person_id WHERE id = @id`),
  getAllFacesWithEmbeddings: db.prepare(`SELECT id, embedding, person_id FROM faces WHERE embedding IS NOT NULL`),
  deleteFacesByMedia: db.prepare(`DELETE FROM faces WHERE media_id = ?`),

  // People CRUD
  insertPerson: db.prepare(`
    INSERT INTO people (name, representative_face_id, face_count) VALUES (@name, @representative_face_id, @face_count)
  `),
  getAllPeople: db.prepare(`
    SELECT p.*, f.media_id as rep_media_id, f.bbox_x, f.bbox_y, f.bbox_w, f.bbox_h,
      (SELECT COUNT(DISTINCT media_id) FROM faces WHERE person_id = p.id) as photo_count
    FROM people p
    LEFT JOIN faces f ON f.id = p.representative_face_id
    WHERE p.face_count > 0
    ORDER BY p.face_count DESC
  `),
  getAllPeopleRows: db.prepare(`SELECT * FROM people`),
  getPersonById: db.prepare(`SELECT * FROM people WHERE id = ?`),
  updatePersonName: db.prepare(`UPDATE people SET name = @name WHERE id = @id`),
  updatePersonFaceCount: db.prepare(`
    UPDATE people SET face_count = (SELECT COUNT(*) FROM faces WHERE person_id = @id) WHERE id = @id
  `),
  updatePersonRepFace: db.prepare(`
    UPDATE people SET representative_face_id = @face_id WHERE id = @id
  `),
  deletePerson: db.prepare(`DELETE FROM people WHERE id = ?`),
  deleteEmptyPeople: db.prepare(`DELETE FROM people WHERE face_count = 0`),

  // Media for a person (through faces)
  getMediaByPerson: db.prepare(`
    SELECT DISTINCT m.* FROM media m
    INNER JOIN faces f ON f.media_id = m.id
    WHERE f.person_id = @person_id
    ORDER BY COALESCE(m.date_taken, m.date_modified) DESC
    LIMIT @limit OFFSET @offset
  `),
  getMediaCountByPerson: db.prepare(`
    SELECT COUNT(DISTINCT m.id) as count FROM media m
    INNER JOIN faces f ON f.media_id = m.id
    WHERE f.person_id = ?
  `),

  // AI scan status
  markAiScanned: db.prepare(`
    INSERT OR REPLACE INTO ai_scan_status (media_id, faces_found, scanned_at)
    VALUES (@media_id, @faces_found, datetime('now'))
  `),
  isAiScanned: db.prepare(`SELECT 1 FROM ai_scan_status WHERE media_id = ?`),
  getAiScanCount: db.prepare(`SELECT COUNT(*) as count FROM ai_scan_status`),
  getAiTotalPhotos: db.prepare(`SELECT COUNT(*) as count FROM media WHERE media_type = 'photo'`),
  getAiTotalFaces: db.prepare(`SELECT COALESCE(SUM(faces_found), 0) as count FROM ai_scan_status`),
  getUnscannedPhotos: db.prepare(`
    SELECT m.* FROM media m
    LEFT JOIN ai_scan_status a ON a.media_id = m.id
    WHERE a.media_id IS NULL AND m.media_type = 'photo'
    ORDER BY COALESCE(m.date_taken, m.date_modified) DESC, m.id DESC
    LIMIT ?
  `),
  clearAiScanForMedia: db.prepare(`DELETE FROM ai_scan_status WHERE media_id = ?`),
  resetAllAiScanStatus: db.prepare(`DELETE FROM ai_scan_status`),
  updateAiWorkerState: db.prepare(`
    UPDATE ai_worker_state SET
      pid = @pid,
      running = @running,
      current_file = @current_file,
      started_at = COALESCE(@started_at, started_at),
      last_heartbeat = datetime('now'),
      errors = @errors,
      mode = COALESCE(@mode, mode)
    WHERE id = 1
  `),
  getAiWorkerState: db.prepare(`
    SELECT *, (unixepoch('now') - unixepoch(last_heartbeat)) as heartbeat_age_sec
    FROM ai_worker_state
    WHERE id = 1
  `),

  // Timeline queries — by month
  getTimelineByMonth: db.prepare(`
    SELECT
      period,
      COUNT(*) as count,
      SUM(CASE WHEN media_type = 'photo' THEN 1 ELSE 0 END) as photos,
      SUM(CASE WHEN media_type = 'video' THEN 1 ELSE 0 END) as videos,
      MAX(id) as first_media_id,
      SUBSTR(GROUP_CONCAT(id), 1, 80) as preview_ids_raw
    FROM (
      SELECT id, media_type, strftime('%Y-%m', COALESCE(date_taken, date_modified)) as period
      FROM media
      ORDER BY COALESCE(date_taken, date_modified) DESC
    )
    GROUP BY period
    ORDER BY period DESC
  `),

  // Timeline queries — by day
  getTimelineByDay: db.prepare(`
    SELECT
      period,
      COUNT(*) as count,
      SUM(CASE WHEN media_type = 'photo' THEN 1 ELSE 0 END) as photos,
      SUM(CASE WHEN media_type = 'video' THEN 1 ELSE 0 END) as videos,
      MAX(id) as first_media_id,
      SUBSTR(GROUP_CONCAT(id), 1, 80) as preview_ids_raw
    FROM (
      SELECT id, media_type, strftime('%Y-%m-%d', COALESCE(date_taken, date_modified)) as period
      FROM media
      ORDER BY COALESCE(date_taken, date_modified) DESC
    )
    GROUP BY period
    ORDER BY period DESC
  `),

  // Media for a specific month
  getMediaByMonth: db.prepare(`
    SELECT * FROM media
    WHERE strftime('%Y-%m', COALESCE(date_taken, date_modified)) = @month
    ORDER BY COALESCE(date_taken, date_modified) DESC
    LIMIT @limit OFFSET @offset
  `),
  getMediaCountByMonth: db.prepare(`
    SELECT COUNT(*) as count FROM media
    WHERE strftime('%Y-%m', COALESCE(date_taken, date_modified)) = ?
  `),

  // Media for a specific day
  getMediaByDay: db.prepare(`
    SELECT * FROM media
    WHERE strftime('%Y-%m-%d', COALESCE(date_taken, date_modified)) = @day
    ORDER BY COALESCE(date_taken, date_modified) DESC
    LIMIT @limit OFFSET @offset
  `),
  getMediaCountByDay: db.prepare(`
    SELECT COUNT(*) as count FROM media
    WHERE strftime('%Y-%m-%d', COALESCE(date_taken, date_modified)) = ?
  `),

  // Continuous timeline (paginated, all media ordered by date)
  getTimelineContinuous: db.prepare(`
    SELECT * FROM media
    ORDER BY COALESCE(date_taken, date_modified) DESC
    LIMIT @limit OFFSET @offset
  `),
  getTimelineContinuousCount: db.prepare(`
    SELECT COUNT(*) as count FROM media
  `),

  // Location queries
  getMediaWithLocation: db.prepare(`
    SELECT id, file_name, media_type, latitude, longitude, date_taken, date_modified
    FROM media
    WHERE latitude IS NOT NULL AND longitude IS NOT NULL
    ORDER BY COALESCE(date_taken, date_modified) DESC
  `),
  getMediaByLocationBounds: db.prepare(`
    SELECT * FROM media
    WHERE latitude BETWEEN @lat_min AND @lat_max
      AND longitude BETWEEN @lng_min AND @lng_max
    ORDER BY COALESCE(date_taken, date_modified) DESC
    LIMIT @limit OFFSET @offset
  `),

  // People count
  getPeopleCount: db.prepare(`SELECT COUNT(*) as count FROM people WHERE face_count > 0`),
  getLocationCount: db.prepare(`SELECT COUNT(DISTINCT CAST(latitude * 100 AS INT) || ',' || CAST(longitude * 100 AS INT)) as count FROM media WHERE latitude IS NOT NULL`),
};

function parsePreviewIds(raw, fallbackId) {
  if (!raw) return fallbackId ? [fallbackId] : [];
  const str = String(raw);
  const parts = str.split(',');
  const completeParts = str.length >= 80 && parts.length > 1 ? parts.slice(0, -1) : parts;
  const ids = [];
  for (const p of completeParts) {
    if (!/^\d+$/.test(p)) continue;
    const n = parseInt(p, 10);
    if (n > 0) ids.push(n);
    if (ids.length >= 4) break;
  }
  return ids.length > 0 ? ids : (fallbackId ? [fallbackId] : []);
}

module.exports = {
  db,

  // Media operations
  upsertMedia(data) { return stmts.upsert.run(data); },
  updateThumbPath(id, thumbPath) { return stmts.updateThumb.run({ id, thumb_path: thumbPath }); },
  updatePreviewPath(id, previewPath) { return stmts.updatePreview.run({ id, preview_path: previewPath }); },
  getMediaById(id) { return stmts.getById.get(id); },
  getMediaByIds(ids) {
    if (!Array.isArray(ids) || ids.length === 0) return [];
    const cleanIds = [];
    const seen = new Set();
    for (const raw of ids) {
      const id = parseInt(raw, 10);
      if (Number.isInteger(id) && id > 0 && !seen.has(id)) {
        seen.add(id);
        cleanIds.push(id);
      }
      if (cleanIds.length >= 500) break;
    }
    if (cleanIds.length === 0) return [];
    const results = [];
    for (let i = 0; i < cleanIds.length; i += 400) {
      const chunk = cleanIds.slice(i, i + 400);
      const placeholders = chunk.map(() => '?').join(',');
      const rows = db.prepare(`SELECT * FROM media WHERE id IN (${placeholders})`).all(...chunk);
      results.push(...rows);
    }
    results.sort((a, b) => {
      const da = a.date_taken || a.date_modified || '';
      const dbStr = b.date_taken || b.date_modified || '';
      return dbStr.localeCompare(da);
    });
    return results;
  },
  getMediaByPath(filePath) { return stmts.getByPath.get(filePath); },
  getMediaPage(page = 1, limit = 60, type = 'all') {
    const offset = (page - 1) * limit;
    return stmts.getPage.all({ type, limit, offset });
  },
  getMediaCount(type = 'all') { return stmts.getCount.get({ type }).count; },
  getStats() { return stmts.getStats.get(); },
  getAllPaths() { return stmts.getAll.all().map(r => r.file_path); },
  getAllMediaPathsAndSizes() { return stmts.getAllPathsAndSizes.all(); },
  getRecentMediaBatch(limit = 200, offset = 0) { return stmts.getRecentMediaBatch.all({ limit, offset }); },
  deleteByPath(filePath) { return stmts.deleteByPath.run(filePath); },

  // Face operations
  insertFace(data) { return stmts.insertFace.run(data); },
  getFacesByMedia(mediaId) { return stmts.getFacesByMedia.all(mediaId); },
  getFacesWithPersonByMedia(mediaId) { return stmts.getFacesWithPersonByMedia.all(mediaId); },
  getFaceById(id) { return stmts.getFaceById.get(id); },
  getFacesByPerson(personId) { return stmts.getFacesByPerson.all(personId); },
  updateFacePerson(faceId, personId) { return stmts.updateFacePerson.run({ id: faceId, person_id: personId }); },
  getAllFacesWithEmbeddings() { return stmts.getAllFacesWithEmbeddings.all(); },
  deleteFacesByMedia(mediaId) { return stmts.deleteFacesByMedia.run(mediaId); },

  // People operations
  insertPerson(data) { return stmts.insertPerson.run(data); },
  getAllPeople() { return stmts.getAllPeople.all(); },
  getAllPeopleRows() { return stmts.getAllPeopleRows.all(); },
  getPersonById(id) { return stmts.getPersonById.get(id); },
  updatePersonName(id, name) { return stmts.updatePersonName.run({ id, name }); },
  updatePersonFaceCount(id) { return stmts.updatePersonFaceCount.run({ id }); },
  updatePersonRepFace(id, faceId) { return stmts.updatePersonRepFace.run({ id, face_id: faceId }); },
  deletePerson(id) { return stmts.deletePerson.run(id); },
  deleteEmptyPeople() { return stmts.deleteEmptyPeople.run(); },
  getMediaByPerson(personId, page = 1, limit = 60) {
    const offset = (page - 1) * limit;
    return stmts.getMediaByPerson.all({ person_id: personId, limit, offset });
  },
  getMediaCountByPerson(personId) { return stmts.getMediaCountByPerson.get(personId).count; },

  // AI scan
  markAiScanned(mediaId, facesFound) { return stmts.markAiScanned.run({ media_id: mediaId, faces_found: facesFound }); },
  isAiScanned(mediaId) { return !!stmts.isAiScanned.get(mediaId); },
  getAiScanCount() { return stmts.getAiScanCount.get().count; },
  getAiTotalPhotos() { return stmts.getAiTotalPhotos.get().count; },
  getAiTotalFaces() { return stmts.getAiTotalFaces.get().count; },
  getUnscannedPhotos(limit = 50) { return stmts.getUnscannedPhotos.all(limit); },
  clearAiScanForMedia(mediaId) { return stmts.clearAiScanForMedia.run(mediaId); },
  resetAllAiScanStatus() { return stmts.resetAllAiScanStatus.run(); },
  updateAiWorkerState(data) {
    return stmts.updateAiWorkerState.run({
      pid: data.pid ?? process.pid,
      running: data.running ? 1 : 0,
      current_file: data.currentFile ?? null,
      started_at: data.startedAt ?? null,
      errors: data.errors ?? 0,
      mode: data.mode ?? null,
    });
  },
  getAiWorkerState() { return stmts.getAiWorkerState.get(); },

  // Timeline
  getTimelineByMonth() {
    return stmts.getTimelineByMonth.all().map(row => {
      const preview_ids = parsePreviewIds(row.preview_ids_raw, row.first_media_id);
      return { ...row, first_media_id: preview_ids[0] || row.first_media_id, preview_ids };
    });
  },
  getTimelineByDay() {
    return stmts.getTimelineByDay.all().map(row => {
      const preview_ids = parsePreviewIds(row.preview_ids_raw, row.first_media_id);
      return { ...row, first_media_id: preview_ids[0] || row.first_media_id, preview_ids };
    });
  },
  getMediaByMonth(month, page = 1, limit = 60) {
    const offset = (page - 1) * limit;
    return stmts.getMediaByMonth.all({ month, limit, offset });
  },
  getMediaCountByMonth(month) { return stmts.getMediaCountByMonth.get(month).count; },
  getMediaByDay(day, page = 1, limit = 60) {
    const offset = (page - 1) * limit;
    return stmts.getMediaByDay.all({ day, limit, offset });
  },
  getMediaCountByDay(day) { return stmts.getMediaCountByDay.get(day).count; },
  getTimelineContinuous(page = 1, limit = 60) {
    const offset = (page - 1) * limit;
    return stmts.getTimelineContinuous.all({ limit, offset });
  },
  getTimelineContinuousCount() { return stmts.getTimelineContinuousCount.get().count; },

  // Locations
  getMediaWithLocation() { return stmts.getMediaWithLocation.all(); },
  getMediaByLocationBounds(latMin, latMax, lngMin, lngMax, page = 1, limit = 60) {
    const offset = (page - 1) * limit;
    return stmts.getMediaByLocationBounds.all({ lat_min: latMin, lat_max: latMax, lng_min: lngMin, lng_max: lngMax, limit, offset });
  },

  // Counts
  getPeopleCount() { return stmts.getPeopleCount.get().count; },
  getLocationCount() { return stmts.getLocationCount.get().count; },
};
