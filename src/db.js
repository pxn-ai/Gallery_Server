const Database = require('better-sqlite3');
const path = require('path');
const fs = require('fs');
const config = require('./config');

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
db.pragma('foreign_keys = ON');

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
try {
  db.exec(`ALTER TABLE media ADD COLUMN is_favorite INTEGER DEFAULT 0`);
} catch (_) { /* column already exists */ }
try {
  db.exec(`ALTER TABLE media ADD COLUMN ai_caption TEXT`);
} catch (_) { /* column already exists */ }
try {
  db.exec(`ALTER TABLE media ADD COLUMN user_caption TEXT`);
} catch (_) { /* column already exists */ }
try {
  db.exec(`ALTER TABLE media ADD COLUMN caption_context_hash TEXT`);
} catch (_) { /* column already exists */ }
try {
  db.exec(`ALTER TABLE media ADD COLUMN caption_model TEXT`);
} catch (_) { /* column already exists */ }
try {
  db.exec(`ALTER TABLE media ADD COLUMN caption_updated_at TEXT`);
} catch (_) { /* column already exists */ }
try {
  db.exec(`ALTER TABLE media ADD COLUMN caption_stale INTEGER DEFAULT 1`);
} catch (_) { /* column already exists */ }
try {
  db.exec(`ALTER TABLE media ADD COLUMN deleted_at TEXT`);
} catch (_) { /* column already exists */ }
try {
  db.exec(`ALTER TABLE media ADD COLUMN original_path TEXT`);
} catch (_) { /* column already exists */ }
try {
  db.exec(`ALTER TABLE media ADD COLUMN is_hidden INTEGER DEFAULT 0`);
} catch (_) { /* column already exists */ }
try {
  db.exec(`ALTER TABLE media ADD COLUMN is_archived INTEGER DEFAULT 0`);
} catch (_) { /* column already exists */ }
try {
  db.exec(`ALTER TABLE media ADD COLUMN live_video_id INTEGER`);
} catch (_) { /* column already exists */ }
try {
  db.exec(`ALTER TABLE media ADD COLUMN is_live_companion INTEGER DEFAULT 0`);
} catch (_) { /* column already exists */ }
try {
  db.exec(`ALTER TABLE media ADD COLUMN rotation_override INTEGER DEFAULT 0`);
} catch (_) { /* column already exists */ }
try {
  db.exec(`ALTER TABLE media ADD COLUMN file_hash TEXT`);
} catch (_) { /* column already exists */ }
try {
  db.exec(`ALTER TABLE media ADD COLUMN phash TEXT`);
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
  CREATE INDEX IF NOT EXISTS idx_media_favorite ON media(is_favorite, COALESCE(date_taken, date_modified) DESC);
  CREATE INDEX IF NOT EXISTS idx_media_caption_stale ON media(caption_stale, COALESCE(date_taken, date_modified) DESC);
  CREATE INDEX IF NOT EXISTS idx_media_deleted ON media(deleted_at);
  CREATE INDEX IF NOT EXISTS idx_media_hidden ON media(is_hidden);
  CREATE INDEX IF NOT EXISTS idx_media_live_comp ON media(is_live_companion);
  CREATE INDEX IF NOT EXISTS idx_media_live_vid ON media(live_video_id);
  CREATE INDEX IF NOT EXISTS idx_media_file_size ON media(file_size);
  CREATE INDEX IF NOT EXISTS idx_media_file_hash ON media(file_hash);
`);

// Step 4: Create AI-related & feature tables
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
    relation TEXT,
    category TEXT,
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

  -- Custom albums
  CREATE TABLE IF NOT EXISTS albums (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    description TEXT,
    cover_media_id INTEGER REFERENCES media(id) ON DELETE SET NULL,
    created_at TEXT DEFAULT (datetime('now')),
    updated_at TEXT DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS album_media (
    album_id INTEGER NOT NULL REFERENCES albums(id) ON DELETE CASCADE,
    media_id INTEGER NOT NULL REFERENCES media(id) ON DELETE CASCADE,
    added_at TEXT DEFAULT (datetime('now')),
    PRIMARY KEY (album_id, media_id)
  );

  CREATE INDEX IF NOT EXISTS idx_album_media_album ON album_media(album_id, added_at DESC);
  CREATE INDEX IF NOT EXISTS idx_album_media_media ON album_media(media_id);

  -- Visual embeddings for Location Prediction k-NN fallback
  CREATE TABLE IF NOT EXISTS location_visual_embeddings (
    media_id INTEGER PRIMARY KEY REFERENCES media(id) ON DELETE CASCADE,
    embedding BLOB NOT NULL,
    updated_at TEXT DEFAULT (datetime('now'))
  );

  -- Dismissed automatic album recommendations
  CREATE TABLE IF NOT EXISTS dismissed_album_recommendations (
    rec_key TEXT PRIMARY KEY,
    dismissed_at TEXT DEFAULT (datetime('now'))
  );

  -- Persistent app & security settings (trash, duplicate, clutter, hidden vault PIN hash/salt)
  CREATE TABLE IF NOT EXISTS app_settings (
    key TEXT PRIMARY KEY,
    value TEXT,
    updated_at TEXT DEFAULT (datetime('now'))
  );

  -- Duplicate detection groups & members (never auto-deletes)
  CREATE TABLE IF NOT EXISTS duplicate_groups (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    group_sig TEXT UNIQUE NOT NULL,
    match_type TEXT NOT NULL CHECK(match_type IN ('exact', 'similar')),
    max_distance INTEGER DEFAULT 0,
    similarity REAL DEFAULT 1.0,
    recommended_keep_id INTEGER,
    status TEXT DEFAULT 'pending' CHECK(status IN ('pending', 'resolved', 'dismissed')),
    created_at TEXT DEFAULT (datetime('now')),
    updated_at TEXT DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS duplicate_group_items (
    group_id INTEGER NOT NULL REFERENCES duplicate_groups(id) ON DELETE CASCADE,
    media_id INTEGER NOT NULL REFERENCES media(id) ON DELETE CASCADE,
    PRIMARY KEY (group_id, media_id)
  );

  CREATE INDEX IF NOT EXISTS idx_dup_groups_status ON duplicate_groups(status, match_type);
  CREATE INDEX IF NOT EXISTS idx_dup_items_media ON duplicate_group_items(media_id);

  -- Clutter & document detection suggestions (never auto-moves)
  CREATE TABLE IF NOT EXISTS clutter_suggestions (
    media_id INTEGER PRIMARY KEY REFERENCES media(id) ON DELETE CASCADE,
    category TEXT NOT NULL CHECK(category IN ('none', 'documents', 'screenshots', 'chat_saved')),
    confidence REAL DEFAULT 0,
    reason TEXT,
    suggested_album TEXT,
    suggested_folder TEXT,
    status TEXT DEFAULT 'pending' CHECK(status IN ('pending', 'accepted', 'dismissed')),
    scanned_at TEXT DEFAULT (datetime('now'))
  );

  CREATE INDEX IF NOT EXISTS idx_clutter_status_cat ON clutter_suggestions(status, category);

  -- Shareable read-only links
  CREATE TABLE IF NOT EXISTS shares (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    token TEXT UNIQUE NOT NULL,
    title TEXT,
    share_type TEXT NOT NULL CHECK(share_type IN ('media', 'batch', 'album')),
    album_id INTEGER REFERENCES albums(id) ON DELETE CASCADE,
    media_ids_json TEXT,
    passcode_salt TEXT,
    passcode_hash TEXT,
    expires_at TEXT,
    allow_download INTEGER DEFAULT 1,
    views INTEGER DEFAULT 0,
    created_at TEXT DEFAULT (datetime('now'))
  );

  CREATE INDEX IF NOT EXISTS idx_shares_token ON shares(token);
`);

// Step 5: Safe migrations for people columns and multi-worker ai_worker_state
try {
  db.exec(`ALTER TABLE people ADD COLUMN relation TEXT`);
} catch (_) { /* column already exists */ }
try {
  db.exec(`ALTER TABLE people ADD COLUMN category TEXT`);
} catch (_) { /* column already exists */ }
db.exec(`CREATE INDEX IF NOT EXISTS idx_people_category ON people(category)`);

(function migrateWorkerStateTable() {
  const cols = db.pragma('table_info(ai_worker_state)');
  const hasWorkerName = cols.some(c => c.name === 'worker_name');
  if (!hasWorkerName) {
    let legacyRow = null;
    if (cols.length > 0) {
      try {
        legacyRow = db.prepare(`SELECT * FROM ai_worker_state WHERE id = 1`).get();
      } catch (_) {}
      db.exec(`DROP TABLE IF EXISTS ai_worker_state`);
    }
    db.exec(`
      CREATE TABLE IF NOT EXISTS ai_worker_state (
        worker_name TEXT PRIMARY KEY,
        status TEXT DEFAULT 'idle',
        running INTEGER DEFAULT 0,
        pid INTEGER,
        current_file TEXT,
        started_at TEXT,
        last_heartbeat TEXT,
        processed INTEGER DEFAULT 0,
        total INTEGER DEFAULT 0,
        errors INTEGER DEFAULT 0,
        last_error TEXT,
        active_model TEXT,
        avg_ms_per_item REAL DEFAULT 0,
        mode TEXT DEFAULT 'daemon'
      );
    `);
    if (legacyRow) {
      db.prepare(`
        INSERT OR REPLACE INTO ai_worker_state (
          worker_name, status, running, pid, current_file, started_at, last_heartbeat, errors, active_model, mode
        ) VALUES ('face', ?, ?, ?, ?, ?, ?, ?, 'SCRFD-500M + MobileFaceNet', ?)
      `).run(
        legacyRow.running ? 'running' : 'stopped',
        legacyRow.running || 0,
        legacyRow.pid || null,
        legacyRow.current_file || null,
        legacyRow.started_at || null,
        legacyRow.last_heartbeat || null,
        legacyRow.errors || 0,
        legacyRow.mode || 'daemon'
      );
    }
  }

  const seed = db.prepare(`
    INSERT OR IGNORE INTO ai_worker_state (worker_name, status, running, active_model)
    VALUES (?, 'stopped', 0, ?)
  `);
  seed.run('face', 'SCRFD-500M + MobileFaceNet');
  seed.run('location', 'Temporal + DINOv2-small-q8');
  seed.run('caption', 'onnx-community/FastVLM-0.5B-ONNX');
  seed.run('duplicate', 'SHA-256 + 64-bit dHash');
  seed.run('clutter', 'EXIF + Vision Heuristics + FastVLM');

  const seedSetting = db.prepare(`
    INSERT OR IGNORE INTO app_settings (key, value) VALUES (?, ?)
  `);
  seedSetting.run('trash_retention_days', String(config.TRASH_RETENTION_DAYS));
  seedSetting.run('trash_auto_purge', '1');
  seedSetting.run('duplicate_sensitivity', 'balanced');
  seedSetting.run('clutter_default_mode', 'move_folder_album');
  seedSetting.run('clutter_base_folder', '_Organized');
  seedSetting.run('clutter_hide_from_main', '1');
  seedSetting.run('hidden_auto_lock_minutes', '5');
})();

const ACTIVE_WHERE = `deleted_at IS NULL AND COALESCE(is_hidden, 0) = 0 AND COALESCE(is_live_companion, 0) = 0`;
const ACTIVE_MAIN_WHERE = `${ACTIVE_WHERE} AND COALESCE(is_archived, 0) = 0`;
const ACTIVE_M_WHERE = `m.deleted_at IS NULL AND COALESCE(m.is_hidden, 0) = 0 AND COALESCE(m.is_live_companion, 0) = 0`;
const ACTIVE_M_MAIN_WHERE = `${ACTIVE_M_WHERE} AND COALESCE(m.is_archived, 0) = 0`;

// Prepared statements
const stmts = {
  // Media CRUD
  upsert: db.prepare(`
    INSERT INTO media (file_path, file_name, media_type, file_size, width, height, duration, date_taken, date_modified, latitude, longitude)
    VALUES (@file_path, @file_name, @media_type, @file_size, @width, @height, @duration, @date_taken, @date_modified, @latitude, @longitude)
    ON CONFLICT(file_path) DO UPDATE SET
      file_size = @file_size, width = @width, height = @height, duration = @duration,
      date_taken = COALESCE(media.date_taken, @date_taken),
      date_modified = @date_modified,
      latitude = @latitude, longitude = @longitude,
      file_hash = NULL, phash = NULL,
      scanned_at = datetime('now')
  `),
  updateThumb: db.prepare(`UPDATE media SET thumb_path = @thumb_path WHERE id = @id`),
  updatePreview: db.prepare(`UPDATE media SET preview_path = @preview_path WHERE id = @id`),
  getById: db.prepare(`SELECT * FROM media WHERE id = ?`),
  getPage: db.prepare(`
    SELECT * FROM media
    WHERE (@type = 'all' OR media_type = @type)
      AND ${ACTIVE_MAIN_WHERE}
    ORDER BY COALESCE(date_taken, date_modified) DESC
    LIMIT @limit OFFSET @offset
  `),
  getCount: db.prepare(`
    SELECT COUNT(*) as count FROM media
    WHERE (@type = 'all' OR media_type = @type)
      AND ${ACTIVE_MAIN_WHERE}
  `),
  getStats: db.prepare(`
    SELECT
      COUNT(*) as total,
      SUM(CASE WHEN media_type = 'photo' THEN 1 ELSE 0 END) as photos,
      SUM(CASE WHEN media_type = 'video' THEN 1 ELSE 0 END) as videos,
      SUM(file_size) as total_size
    FROM media
    WHERE ${ACTIVE_WHERE}
  `),
  getAll: db.prepare(`SELECT file_path FROM media WHERE deleted_at IS NULL`),
  getAllPathsAndSizes: db.prepare(`SELECT id, file_path, file_size, deleted_at FROM media`),
  getRecentMediaBatch: db.prepare(`
    SELECT id, file_path, file_name, media_type, rotation_override FROM media
    WHERE ${ACTIVE_WHERE}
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
    SELECT f.id, f.person_id, f.bbox_x, f.bbox_y, f.bbox_w, f.bbox_h, f.confidence,
           p.name as person_name, p.relation as person_relation, p.category as person_category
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
    SELECT p.*,
      COALESCE(
        (SELECT f_vis.id FROM faces f_vis JOIN media m_vis ON m_vis.id = f_vis.media_id
         WHERE f_vis.id = p.representative_face_id AND m_vis.deleted_at IS NULL AND COALESCE(m_vis.is_hidden, 0) = 0),
        (SELECT f_any.id FROM faces f_any JOIN media m_any ON m_any.id = f_any.media_id
         WHERE f_any.person_id = p.id AND m_any.deleted_at IS NULL AND COALESCE(m_any.is_hidden, 0) = 0
         ORDER BY f_any.confidence DESC LIMIT 1)
      ) as effective_rep_face_id,
      (SELECT COUNT(DISTINCT f2.media_id) FROM faces f2
       JOIN media m2 ON m2.id = f2.media_id
       WHERE f2.person_id = p.id AND m2.deleted_at IS NULL AND COALESCE(m2.is_hidden, 0) = 0) as photo_count
    FROM people p
    WHERE (SELECT COUNT(DISTINCT f3.media_id) FROM faces f3
           JOIN media m3 ON m3.id = f3.media_id
           WHERE f3.person_id = p.id AND m3.deleted_at IS NULL AND COALESCE(m3.is_hidden, 0) = 0) > 0
    ORDER BY photo_count DESC
  `),
  getAllPeopleRows: db.prepare(`SELECT * FROM people`),
  getPersonById: db.prepare(`SELECT * FROM people WHERE id = ?`),
  updatePersonName: db.prepare(`UPDATE people SET name = @name WHERE id = @id`),
  updatePersonMeta: db.prepare(`UPDATE people SET name = @name, relation = @relation, category = @category WHERE id = @id`),
  markCaptionStaleForPerson: db.prepare(`
    UPDATE media SET caption_stale = CASE WHEN caption_stale = 2 THEN 2 ELSE 1 END
    WHERE id IN (SELECT DISTINCT media_id FROM faces WHERE person_id = ?)
  `),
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
    WHERE f.person_id = @person_id AND m.deleted_at IS NULL AND COALESCE(m.is_hidden, 0) = 0 AND COALESCE(m.is_live_companion, 0) = 0
    ORDER BY COALESCE(m.date_taken, m.date_modified) DESC
    LIMIT @limit OFFSET @offset
  `),
  getMediaCountByPerson: db.prepare(`
    SELECT COUNT(DISTINCT m.id) as count FROM media m
    INNER JOIN faces f ON f.media_id = m.id
    WHERE f.person_id = ? AND m.deleted_at IS NULL AND COALESCE(m.is_hidden, 0) = 0 AND COALESCE(m.is_live_companion, 0) = 0
  `),

  // AI scan status
  markAiScanned: db.prepare(`
    INSERT OR REPLACE INTO ai_scan_status (media_id, faces_found, scanned_at)
    VALUES (@media_id, @faces_found, datetime('now'))
  `),
  isAiScanned: db.prepare(`SELECT 1 FROM ai_scan_status WHERE media_id = ?`),
  getAiScanCount: db.prepare(`
    SELECT COUNT(*) as count FROM ai_scan_status a
    JOIN media m ON m.id = a.media_id
    WHERE m.deleted_at IS NULL AND COALESCE(m.is_hidden, 0) = 0
  `),
  getAiTotalPhotos: db.prepare(`SELECT COUNT(*) as count FROM media WHERE media_type = 'photo' AND deleted_at IS NULL AND COALESCE(is_hidden, 0) = 0`),
  getAiTotalFaces: db.prepare(`
    SELECT COUNT(*) as count FROM faces f
    JOIN media m ON m.id = f.media_id
    WHERE m.deleted_at IS NULL AND COALESCE(m.is_hidden, 0) = 0
  `),
  getUnscannedPhotos: db.prepare(`
    SELECT m.* FROM media m
    LEFT JOIN ai_scan_status a ON a.media_id = m.id
    WHERE a.media_id IS NULL AND m.media_type = 'photo' AND m.deleted_at IS NULL AND COALESCE(m.is_hidden, 0) = 0
    ORDER BY COALESCE(m.date_taken, m.date_modified) DESC, m.id DESC
    LIMIT ?
  `),
  clearAiScanForMedia: db.prepare(`DELETE FROM ai_scan_status WHERE media_id = ?`),
  resetAllAiScanStatus: db.prepare(`DELETE FROM ai_scan_status`),
  upsertAiWorkerState: db.prepare(`
    INSERT INTO ai_worker_state (
      worker_name, status, running, pid, current_file, started_at, last_heartbeat,
      processed, total, errors, last_error, active_model, avg_ms_per_item, mode
    ) VALUES (
      @worker_name, @status, @running, @pid, @current_file, COALESCE(@started_at, datetime('now')), datetime('now'),
      @processed, @total, @errors, @last_error, @active_model, @avg_ms_per_item, COALESCE(@mode, 'daemon')
    )
    ON CONFLICT(worker_name) DO UPDATE SET
      status = COALESCE(@status, ai_worker_state.status),
      running = @running,
      pid = @pid,
      current_file = @current_file,
      started_at = COALESCE(@started_at, ai_worker_state.started_at),
      last_heartbeat = datetime('now'),
      processed = COALESCE(@processed, ai_worker_state.processed),
      total = COALESCE(@total, ai_worker_state.total),
      errors = COALESCE(@errors, ai_worker_state.errors),
      last_error = @last_error,
      active_model = COALESCE(@active_model, ai_worker_state.active_model),
      avg_ms_per_item = COALESCE(@avg_ms_per_item, ai_worker_state.avg_ms_per_item),
      mode = COALESCE(@mode, ai_worker_state.mode)
  `),
  getWorkerStateByName: db.prepare(`
    SELECT *, (unixepoch('now') - unixepoch(last_heartbeat)) as heartbeat_age_sec
    FROM ai_worker_state
    WHERE worker_name = ?
  `),
  getAllWorkerStates: db.prepare(`
    SELECT *, (unixepoch('now') - unixepoch(last_heartbeat)) as heartbeat_age_sec
    FROM ai_worker_state
  `),

  // Captions & Smart Re-Captioning
  getNextUncaptionedMedia: db.prepare(`
    SELECT * FROM media
    WHERE caption_stale > 0 AND ${ACTIVE_WHERE}
    ORDER BY caption_stale DESC, COALESCE(date_taken, date_modified) DESC, id DESC
    LIMIT ?
  `),
  saveAiCaption: db.prepare(`
    UPDATE media SET
      ai_caption = @ai_caption,
      caption_context_hash = @caption_context_hash,
      caption_model = @caption_model,
      caption_updated_at = datetime('now'),
      caption_stale = 0
    WHERE id = @id
  `),
  markCaptionUpToDate: db.prepare(`UPDATE media SET caption_stale = 0 WHERE id = ?`),
  setUserCaption: db.prepare(`
    UPDATE media SET
      user_caption = @user_caption,
      caption_updated_at = datetime('now')
    WHERE id = @id
  `),
  markMediaCaptionPriorityRegen: db.prepare(`
    UPDATE media SET caption_stale = 2, caption_context_hash = NULL WHERE id = ?
  `),
  markMediaCaptionStale: db.prepare(`
    UPDATE media SET caption_stale = CASE WHEN caption_stale = 2 THEN 2 ELSE 1 END WHERE id = ?
  `),
  markAllCaptionsStale: db.prepare(`
    UPDATE media SET caption_stale = CASE WHEN caption_stale = 2 THEN 2 ELSE 1 END
  `),
  getCaptionedCount: db.prepare(`SELECT COUNT(*) as count FROM media WHERE (ai_caption IS NOT NULL OR user_caption IS NOT NULL) AND ${ACTIVE_WHERE}`),
  getUserCaptionedCount: db.prepare(`SELECT COUNT(*) as count FROM media WHERE user_caption IS NOT NULL AND TRIM(user_caption) != '' AND ${ACTIVE_WHERE}`),

  // Visual embeddings for Location Prediction
  upsertVisualEmbedding: db.prepare(`
    INSERT INTO location_visual_embeddings (media_id, embedding, updated_at)
    VALUES (@media_id, @embedding, datetime('now'))
    ON CONFLICT(media_id) DO UPDATE SET
      embedding = @embedding,
      updated_at = datetime('now')
  `),
  getVisualEmbedding: db.prepare(`SELECT embedding FROM location_visual_embeddings WHERE media_id = ?`),
  getAllGeotaggedEmbeddings: db.prepare(`
    SELECT m.id, m.latitude, m.longitude, m.location_name, lve.embedding
    FROM media m
    INNER JOIN location_visual_embeddings lve ON lve.media_id = m.id
    WHERE m.latitude IS NOT NULL AND m.longitude IS NOT NULL AND ${ACTIVE_M_WHERE}
  `),
  getUnembeddedGeotaggedMedia: db.prepare(`
    SELECT m.* FROM media m
    LEFT JOIN location_visual_embeddings lve ON lve.media_id = m.id
    WHERE m.latitude IS NOT NULL AND m.longitude IS NOT NULL AND lve.media_id IS NULL AND ${ACTIVE_M_WHERE}
    ORDER BY COALESCE(m.date_taken, m.date_modified) DESC
    LIMIT ?
  `),
  getUnlocatedMediaForPrediction: db.prepare(`
    SELECT id, file_path, file_name, media_type, date_taken, date_modified, duration, rotation_override
    FROM media
    WHERE (latitude IS NULL OR longitude IS NULL) AND ${ACTIVE_WHERE}
    ORDER BY COALESCE(date_taken, date_modified) DESC, id DESC
  `),

  // Album Recommendations Dismissals
  getDismissedRecommendations: db.prepare(`SELECT rec_key FROM dismissed_album_recommendations`),
  dismissRecommendation: db.prepare(`INSERT OR IGNORE INTO dismissed_album_recommendations (rec_key) VALUES (?)`),

  // Detailed Stats queries
  getPeopleCategoryBreakdown: db.prepare(`
    SELECT COALESCE(NULLIF(TRIM(p.category), ''), 'Uncategorized') as category,
           COUNT(DISTINCT p.id) as people_count,
           COUNT(DISTINCT CASE WHEN m.id IS NOT NULL THEN f.media_id END) as face_count
    FROM people p
    LEFT JOIN faces f ON f.person_id = p.id
    LEFT JOIN media m ON m.id = f.media_id AND m.deleted_at IS NULL AND COALESCE(m.is_hidden, 0) = 0
    GROUP BY COALESCE(NULLIF(TRIM(p.category), ''), 'Uncategorized')
    HAVING face_count > 0
    ORDER BY people_count DESC
  `),
  getNamedPeopleCount: db.prepare(`
    SELECT COUNT(*) as count FROM people p
    WHERE p.name IS NOT NULL AND TRIM(p.name) != ''
      AND EXISTS (SELECT 1 FROM faces f JOIN media m ON m.id = f.media_id WHERE f.person_id = p.id AND m.deleted_at IS NULL AND COALESCE(m.is_hidden, 0) = 0)
  `),
  getMediaCountsByYear: db.prepare(`
    SELECT strftime('%Y', COALESCE(date_taken, date_modified)) as year,
           COUNT(*) as total,
           SUM(CASE WHEN media_type = 'photo' THEN 1 ELSE 0 END) as photos,
           SUM(CASE WHEN media_type = 'video' THEN 1 ELSE 0 END) as videos
    FROM media
    WHERE COALESCE(date_taken, date_modified) IS NOT NULL AND ${ACTIVE_WHERE}
    GROUP BY year
    ORDER BY year DESC
  `),
  getMediaCountsByMonthRecent: db.prepare(`
    SELECT strftime('%Y-%m', COALESCE(date_taken, date_modified)) as ym,
           COUNT(*) as total,
           SUM(CASE WHEN media_type = 'photo' THEN 1 ELSE 0 END) as photos,
           SUM(CASE WHEN media_type = 'video' THEN 1 ELSE 0 END) as videos
    FROM media
    WHERE COALESCE(date_taken, date_modified) IS NOT NULL AND ${ACTIVE_WHERE}
    GROUP BY ym
    ORDER BY ym DESC
    LIMIT 18
  `),
  getAllMediaCompactForRecs: db.prepare(`
    SELECT id, file_name, media_type, COALESCE(date_taken, date_modified) as sort_date, date_taken, latitude, longitude, location_name
    FROM media
    WHERE ${ACTIVE_WHERE}
    ORDER BY COALESCE(date_taken, date_modified) ASC, id ASC
  `),
  getAllAlbumMemberIds: db.prepare(`
    SELECT am.album_id, am.media_id FROM album_media am
    JOIN media m ON m.id = am.media_id
    WHERE m.deleted_at IS NULL AND COALESCE(m.is_hidden, 0) = 0
  `),
  getAllFacesCompact: db.prepare(`
    SELECT f.media_id, f.person_id, p.name, p.relation, p.category
    FROM faces f
    INNER JOIN people p ON p.id = f.person_id
    INNER JOIN media m ON m.id = f.media_id
    WHERE f.person_id IS NOT NULL AND m.deleted_at IS NULL AND COALESCE(m.is_hidden, 0) = 0
  `),
  getFileExtensionsSample: db.prepare(`SELECT file_name, media_type, file_size FROM media WHERE ${ACTIVE_WHERE}`),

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
      WHERE ${ACTIVE_WHERE}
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
      WHERE ${ACTIVE_WHERE}
      ORDER BY COALESCE(date_taken, date_modified) DESC
    )
    GROUP BY period
    ORDER BY period DESC
  `),

  // Media for a specific month
  getMediaByMonth: db.prepare(`
    SELECT * FROM media
    WHERE strftime('%Y-%m', COALESCE(date_taken, date_modified)) = @month AND ${ACTIVE_WHERE}
    ORDER BY COALESCE(date_taken, date_modified) DESC
    LIMIT @limit OFFSET @offset
  `),
  getMediaCountByMonth: db.prepare(`
    SELECT COUNT(*) as count FROM media
    WHERE strftime('%Y-%m', COALESCE(date_taken, date_modified)) = ? AND ${ACTIVE_WHERE}
  `),

  // Media for a specific day
  getMediaByDay: db.prepare(`
    SELECT * FROM media
    WHERE strftime('%Y-%m-%d', COALESCE(date_taken, date_modified)) = @day AND ${ACTIVE_WHERE}
    ORDER BY COALESCE(date_taken, date_modified) DESC
    LIMIT @limit OFFSET @offset
  `),
  getMediaCountByDay: db.prepare(`
    SELECT COUNT(*) as count FROM media
    WHERE strftime('%Y-%m-%d', COALESCE(date_taken, date_modified)) = ? AND ${ACTIVE_WHERE}
  `),

  // Continuous timeline
  getTimelineContinuous: db.prepare(`
    SELECT * FROM media
    WHERE ${ACTIVE_WHERE}
    ORDER BY COALESCE(date_taken, date_modified) DESC
    LIMIT @limit OFFSET @offset
  `),
  getTimelineContinuousCount: db.prepare(`
    SELECT COUNT(*) as count FROM media WHERE ${ACTIVE_WHERE}
  `),

  // Location queries
  getMediaWithLocation: db.prepare(`
    SELECT id, file_name, media_type, latitude, longitude, date_taken, date_modified, rotation_override
    FROM media
    WHERE latitude IS NOT NULL AND longitude IS NOT NULL AND ${ACTIVE_WHERE}
    ORDER BY COALESCE(date_taken, date_modified) DESC
  `),
  getMediaByLocationBounds: db.prepare(`
    SELECT * FROM media
    WHERE latitude BETWEEN @lat_min AND @lat_max
      AND longitude BETWEEN @lng_min AND @lng_max
      AND ${ACTIVE_WHERE}
    ORDER BY COALESCE(date_taken, date_modified) DESC
    LIMIT @limit OFFSET @offset
  `),

  // People & location counts
  getPeopleCount: db.prepare(`
    SELECT COUNT(*) as count FROM people p
    WHERE EXISTS (
      SELECT 1 FROM faces f JOIN media m ON m.id = f.media_id
      WHERE f.person_id = p.id AND m.deleted_at IS NULL AND COALESCE(m.is_hidden, 0) = 0
    )
  `),
  getLocationCount: db.prepare(`
    SELECT COUNT(DISTINCT CAST(latitude * 100 AS INT) || ',' || CAST(longitude * 100 AS INT)) as count
    FROM media WHERE latitude IS NOT NULL AND ${ACTIVE_WHERE}
  `),

  // Favorites
  getFavoritesCount: db.prepare(`SELECT COUNT(*) as count FROM media WHERE is_favorite = 1 AND ${ACTIVE_WHERE}`),
  setFavorite: db.prepare(`UPDATE media SET is_favorite = @is_favorite WHERE id = @id`),
  toggleFavorite: db.prepare(`UPDATE media SET is_favorite = 1 - COALESCE(is_favorite, 0) WHERE id = ?`),

  // Albums
  getAlbumsCount: db.prepare(`SELECT COUNT(*) as count FROM albums`),
  getAllAlbums: db.prepare(`
    SELECT a.*,
      (SELECT COUNT(*) FROM album_media am JOIN media m0 ON m0.id = am.media_id WHERE am.album_id = a.id AND m0.deleted_at IS NULL AND COALESCE(m0.is_hidden, 0) = 0) as media_count,
      COALESCE(
        (SELECT m_cov.id FROM media m_cov WHERE m_cov.id = a.cover_media_id AND m_cov.deleted_at IS NULL AND COALESCE(m_cov.is_hidden, 0) = 0),
        (SELECT m.id FROM album_media am JOIN media m ON m.id = am.media_id WHERE am.album_id = a.id AND m.deleted_at IS NULL AND COALESCE(m.is_hidden, 0) = 0 ORDER BY COALESCE(m.date_taken, m.date_modified) DESC LIMIT 1)
      ) as effective_cover_id,
      (SELECT SUBSTR(GROUP_CONCAT(media_id), 1, 80) FROM (
        SELECT am2.media_id FROM album_media am2
        JOIN media m2 ON m2.id = am2.media_id
        WHERE am2.album_id = a.id AND m2.deleted_at IS NULL AND COALESCE(m2.is_hidden, 0) = 0
        ORDER BY COALESCE(m2.date_taken, m2.date_modified) DESC
      )) as preview_ids_raw
    FROM albums a
    ORDER BY a.updated_at DESC, a.id DESC
  `),
  getAlbumById: db.prepare(`
    SELECT a.*,
      (SELECT COUNT(*) FROM album_media am JOIN media m0 ON m0.id = am.media_id WHERE am.album_id = a.id AND m0.deleted_at IS NULL AND COALESCE(m0.is_hidden, 0) = 0) as media_count,
      COALESCE(
        (SELECT m_cov.id FROM media m_cov WHERE m_cov.id = a.cover_media_id AND m_cov.deleted_at IS NULL AND COALESCE(m_cov.is_hidden, 0) = 0),
        (SELECT m.id FROM album_media am JOIN media m ON m.id = am.media_id WHERE am.album_id = a.id AND m.deleted_at IS NULL AND COALESCE(m.is_hidden, 0) = 0 ORDER BY COALESCE(m.date_taken, m.date_modified) DESC LIMIT 1)
      ) as effective_cover_id
    FROM albums a
    WHERE a.id = ?
  `),
  getAlbumByName: db.prepare(`SELECT * FROM albums WHERE LOWER(TRIM(name)) = LOWER(TRIM(?)) LIMIT 1`),
  insertAlbum: db.prepare(`INSERT INTO albums (name, description, cover_media_id) VALUES (@name, @description, @cover_media_id)`),
  updateAlbum: db.prepare(`
    UPDATE albums SET
      name = COALESCE(@name, name),
      description = @description,
      cover_media_id = @cover_media_id,
      updated_at = datetime('now')
    WHERE id = @id
  `),
  deleteAlbum: db.prepare(`DELETE FROM albums WHERE id = ?`),
  insertAlbumMedia: db.prepare(`INSERT OR IGNORE INTO album_media (album_id, media_id) VALUES (@album_id, @media_id)`),
  deleteAlbumMedia: db.prepare(`DELETE FROM album_media WHERE album_id = @album_id AND media_id = @media_id`),
  touchAlbum: db.prepare(`UPDATE albums SET updated_at = datetime('now') WHERE id = ?`),
  getAlbumMedia: db.prepare(`
    SELECT m.* FROM media m
    INNER JOIN album_media am ON am.media_id = m.id
    WHERE am.album_id = @album_id AND m.deleted_at IS NULL AND COALESCE(m.is_hidden, 0) = 0
    ORDER BY COALESCE(m.date_taken, m.date_modified) DESC
    LIMIT @limit OFFSET @offset
  `),
  getAlbumMediaCount: db.prepare(`
    SELECT COUNT(*) as count FROM album_media am
    JOIN media m ON m.id = am.media_id
    WHERE am.album_id = ? AND m.deleted_at IS NULL AND COALESCE(m.is_hidden, 0) = 0
  `),

  // Memories ("On This Day")
  getOnThisDayMedia: db.prepare(`
    SELECT * FROM media
    WHERE strftime('%m-%d', COALESCE(date_taken, date_modified)) = @month_day
      AND CAST(strftime('%Y', COALESCE(date_taken, date_modified)) AS INT) < @before_year
      AND ${ACTIVE_WHERE}
    ORDER BY COALESCE(date_taken, date_modified) DESC
    LIMIT 120
  `),

  // App Settings KV
  getAppSettingStmt: db.prepare(`SELECT value FROM app_settings WHERE key = ?`),
  getAllAppSettingsStmt: db.prepare(`SELECT key, value FROM app_settings`),
  setAppSettingStmt: db.prepare(`
    INSERT INTO app_settings (key, value, updated_at) VALUES (@key, @value, datetime('now'))
    ON CONFLICT(key) DO UPDATE SET value = @value, updated_at = datetime('now')
  `),

  // Recycle Bin / File Ops / Metadata
  markMediaTrashedStmt: db.prepare(`
    UPDATE media SET deleted_at = @deleted_at, original_path = @original_path, file_path = @trash_path WHERE id = @id
  `),
  restoreTrashedMediaStmt: db.prepare(`
    UPDATE media SET deleted_at = NULL, original_path = NULL, file_path = @file_path, file_name = @file_name WHERE id = @id
  `),
  deleteMediaById: db.prepare(`DELETE FROM media WHERE id = ?`),
  getTrashedMediaStmt: db.prepare(`
    SELECT * FROM media
    WHERE deleted_at IS NOT NULL AND COALESCE(is_live_companion, 0) = 0
    ORDER BY deleted_at DESC, id DESC
    LIMIT @limit OFFSET @offset
  `),
  getTrashStatsStmt: db.prepare(`
    SELECT COUNT(CASE WHEN COALESCE(is_live_companion, 0) = 0 THEN 1 END) as count,
           COALESCE(SUM(file_size), 0) as total_bytes
    FROM media
    WHERE deleted_at IS NOT NULL
  `),
  getExpiredTrashStmt: db.prepare(`
    SELECT id FROM media
    WHERE deleted_at IS NOT NULL AND julianday('now') - julianday(deleted_at) >= @days
  `),
  setMediaHiddenStmt: db.prepare(`UPDATE media SET is_hidden = @is_hidden WHERE id = @id`),
  getHiddenMediaStmt: db.prepare(`
    SELECT * FROM media
    WHERE deleted_at IS NULL AND COALESCE(is_hidden, 0) = 1 AND COALESCE(is_live_companion, 0) = 0
    ORDER BY COALESCE(date_taken, date_modified) DESC
    LIMIT @limit OFFSET @offset
  `),
  getHiddenCountStmt: db.prepare(`
    SELECT COUNT(*) as count FROM media
    WHERE deleted_at IS NULL AND COALESCE(is_hidden, 0) = 1 AND COALESCE(is_live_companion, 0) = 0
  `),
  updateMediaPathStmt: db.prepare(`
    UPDATE media SET file_path = @file_path, file_name = @file_name WHERE id = @id
  `),
  setArchivedStmt: db.prepare(`UPDATE media SET is_archived = @is_archived WHERE id = @id`),
  setFileHashStmt: db.prepare(`UPDATE media SET file_hash = @file_hash WHERE id = @id`),
  setPhashStmt: db.prepare(`UPDATE media SET phash = @phash WHERE id = @id`),
  getBySizeStmt: db.prepare(`SELECT id, file_path, file_size, file_hash FROM media WHERE file_size = ? AND deleted_at IS NULL`),

  // Duplicate Groups
  getDuplicateStatsStmt: db.prepare(`
    SELECT COUNT(*) as total_groups,
           SUM(CASE WHEN match_type = 'exact' THEN 1 ELSE 0 END) as exact_groups,
           SUM(CASE WHEN match_type = 'similar' THEN 1 ELSE 0 END) as similar_groups
    FROM duplicate_groups
    WHERE status = 'pending'
  `),

  // Clutter Suggestions
  getClutterCountsStmt: db.prepare(`
    SELECT cs.category, COUNT(*) as count
    FROM clutter_suggestions cs
    JOIN media m ON m.id = cs.media_id
    WHERE cs.status = 'pending' AND cs.category != 'none' AND ${ACTIVE_M_WHERE}
    GROUP BY cs.category
  `),

  // Shares
  insertShareStmt: db.prepare(`
    INSERT INTO shares (token, title, share_type, album_id, media_ids_json, passcode_salt, passcode_hash, expires_at, allow_download)
    VALUES (@token, @title, @share_type, @album_id, @media_ids_json, @passcode_salt, @passcode_hash, @expires_at, @allow_download)
  `),
  getAllSharesStmt: db.prepare(`
    SELECT s.*, a.name as album_name
    FROM shares s
    LEFT JOIN albums a ON a.id = s.album_id
    ORDER BY s.created_at DESC
  `),
  getShareByTokenStmt: db.prepare(`
    SELECT s.*, a.name as album_name
    FROM shares s
    LEFT JOIN albums a ON a.id = s.album_id
    WHERE s.token = ?
  `),
  incrementShareViewsStmt: db.prepare(`UPDATE shares SET views = views + 1 WHERE token = ?`),
  deleteShareByTokenStmt: db.prepare(`DELETE FROM shares WHERE token = ?`),
};

const MONTH_TOKEN_MAP = {
  jan: '01', january: '01',
  feb: '02', february: '02',
  mar: '03', march: '03',
  apr: '04', april: '04',
  may: '05',
  jun: '06', june: '06',
  jul: '07', july: '07',
  aug: '08', august: '08',
  sep: '09', sept: '09', september: '09',
  oct: '10', october: '10',
  nov: '11', november: '11',
  dec: '12', december: '12',
};

function escapeLike(str) {
  return String(str).replace(/[\\%_]/g, '\\$&');
}

function queryMedia({
  page = 1,
  limit = 60,
  type = 'all',
  q = '',
  favorite = false,
  geotagged = false,
  personId = null,
  year = null,
  month = null,
  includeArchived = false,
  predictedPlaceIds = null,
  predictedGeoIds = null,
} = {}) {
  const cleanQ = (q || '').trim();
  if (!cleanQ && !favorite && !geotagged && !personId && !year && !month && !includeArchived) {
    const offset = (page - 1) * limit;
    return {
      items: stmts.getPage.all({ type, limit, offset }),
      total: stmts.getCount.get({ type }).count,
    };
  }

  const conditions = [ACTIVE_M_WHERE];
  const params = [];

  if (!includeArchived && !personId && !favorite) {
    conditions.push('COALESCE(m.is_archived, 0) = 0');
  }

  if (type !== 'all') {
    conditions.push('m.media_type = ?');
    params.push(type);
  }
  if (favorite) {
    conditions.push('m.is_favorite = 1');
  }
  if (geotagged) {
    const extra = Array.isArray(predictedGeoIds) && predictedGeoIds.length > 0
      ? sanitizeIdList(predictedGeoIds, 2000)
      : [];
    if (extra.length > 0 && extra.length <= 900) {
      const ph = extra.map(() => '?').join(',');
      conditions.push(`((m.latitude IS NOT NULL AND m.longitude IS NOT NULL) OR m.id IN (${ph}))`);
      params.push(...extra);
    } else {
      conditions.push('m.latitude IS NOT NULL AND m.longitude IS NOT NULL');
    }
  }
  if (personId) {
    conditions.push('EXISTS (SELECT 1 FROM faces f WHERE f.media_id = m.id AND f.person_id = ?)');
    params.push(personId);
  }
  if (year && /^\d{4}$/.test(String(year))) {
    conditions.push("strftime('%Y', COALESCE(m.date_taken, m.date_modified)) = ?");
    params.push(String(year));
  }
  if (month && /^\d{4}-\d{2}$/.test(String(month))) {
    conditions.push("strftime('%Y-%m', COALESCE(m.date_taken, m.date_modified)) = ?");
    params.push(String(month));
  }

  const cleanPredictedPlaceIds = Array.isArray(predictedPlaceIds) && predictedPlaceIds.length > 0
    ? sanitizeIdList(predictedPlaceIds, 500)
    : [];

  if (cleanQ) {
    const tokens = cleanQ.split(/\s+/).filter(Boolean).slice(0, 6);
    tokens.forEach((rawToken, tokenIdx) => {
      const likePattern = `%${escapeLike(rawToken)}%`;
      const monthNum = MONTH_TOKEN_MAP[rawToken.toLowerCase()];
      const placeIdClause =
        tokenIdx === 0 && cleanPredictedPlaceIds.length > 0
          ? ` OR m.id IN (${cleanPredictedPlaceIds.map(() => '?').join(',')})`
          : '';
      const placeIdParams = tokenIdx === 0 && cleanPredictedPlaceIds.length > 0 ? cleanPredictedPlaceIds : [];

      if (monthNum) {
        conditions.push(`(
          m.file_name LIKE ? ESCAPE '\\' COLLATE NOCASE
          OR COALESCE(m.date_taken, m.date_modified) LIKE ? ESCAPE '\\'
          OR strftime('%m', COALESCE(m.date_taken, m.date_modified)) = ?
          OR COALESCE(m.user_caption, m.ai_caption) LIKE ? ESCAPE '\\' COLLATE NOCASE
          OR m.location_name LIKE ? ESCAPE '\\' COLLATE NOCASE
          OR EXISTS (
            SELECT 1 FROM faces f
            JOIN people p ON p.id = f.person_id
            WHERE f.media_id = m.id AND (
              p.name LIKE ? ESCAPE '\\' COLLATE NOCASE
              OR p.relation LIKE ? ESCAPE '\\' COLLATE NOCASE
              OR p.category LIKE ? ESCAPE '\\' COLLATE NOCASE
            )
          )${placeIdClause}
        )`);
        params.push(
          likePattern, likePattern, monthNum, likePattern, likePattern,
          likePattern, likePattern, likePattern,
          ...placeIdParams
        );
      } else {
        conditions.push(`(
          m.file_name LIKE ? ESCAPE '\\' COLLATE NOCASE
          OR COALESCE(m.date_taken, m.date_modified) LIKE ? ESCAPE '\\'
          OR COALESCE(m.user_caption, m.ai_caption) LIKE ? ESCAPE '\\' COLLATE NOCASE
          OR m.location_name LIKE ? ESCAPE '\\' COLLATE NOCASE
          OR EXISTS (
            SELECT 1 FROM faces f
            JOIN people p ON p.id = f.person_id
            WHERE f.media_id = m.id AND (
              p.name LIKE ? ESCAPE '\\' COLLATE NOCASE
              OR p.relation LIKE ? ESCAPE '\\' COLLATE NOCASE
              OR p.category LIKE ? ESCAPE '\\' COLLATE NOCASE
            )
          )${placeIdClause}
        )`);
        params.push(
          likePattern, likePattern, likePattern, likePattern,
          likePattern, likePattern, likePattern,
          ...placeIdParams
        );
      }
    });
  }

  const whereSql = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const offset = (page - 1) * limit;

  const total = db.prepare(`SELECT COUNT(*) as count FROM media m ${whereSql}`).get(...params).count;
  const items = db
    .prepare(
      `SELECT m.* FROM media m ${whereSql} ORDER BY COALESCE(m.date_taken, m.date_modified) DESC LIMIT ? OFFSET ?`
    )
    .all(...params, limit, offset);

  return { items, total };
}

function sanitizeIdList(ids, max = 500) {
  if (!Array.isArray(ids) || ids.length === 0) return [];
  const cleanIds = [];
  const seen = new Set();
  for (const raw of ids) {
    const id = parseInt(raw, 10);
    if (Number.isInteger(id) && id > 0 && !seen.has(id)) {
      seen.add(id);
      cleanIds.push(id);
    }
    if (cleanIds.length >= max) break;
  }
  return cleanIds;
}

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

function pairAllLivePhotos() {
  const rows = db
    .prepare(
      `SELECT id, file_path, file_name, media_type, duration, live_video_id, is_live_companion
       FROM media WHERE deleted_at IS NULL`
    )
    .all();

  const byKey = new Map();
  for (const r of rows) {
    const rawName = r.file_name || r.file_path;
    const rawExt = path.extname(rawName);
    const ext = rawExt.toLowerCase();
    const stem = path.basename(rawName, rawExt).toLowerCase();
    const key = `${path.dirname(r.file_path)}/${stem}`;
    let grp = byKey.get(key);
    if (!grp) {
      grp = { photos: [], videos: [] };
      byKey.set(key, grp);
    }
    if (r.media_type === 'photo') grp.photos.push({ ...r, ext });
    else if (r.media_type === 'video') grp.videos.push({ ...r, ext });
  }

  const desiredLiveVideo = new Map(); // photoId -> videoId
  const companionIds = new Set();

  const extScore = (ext) =>
    ext === '.heic' || ext === '.heif' ? 4 : ext === '.dng' ? 3 : ext === '.jpg' || ext === '.jpeg' ? 2 : 1;

  for (const grp of byKey.values()) {
    if (grp.photos.length === 0 || grp.videos.length === 0) continue;
    const shortVideos = grp.videos.filter(
      (v) => (v.ext === '.mov' || v.ext === '.mp4') && v.duration && v.duration > 0 && v.duration <= 5.5
    );
    if (shortVideos.length === 0) continue;

    grp.photos.sort((a, b) => extScore(b.ext) - extScore(a.ext) || a.id - b.id);
    shortVideos.sort((a, b) => (a.ext === '.mov' ? -1 : 1) - (b.ext === '.mov' ? -1 : 1) || a.id - b.id);

    const primaryPhoto = grp.photos[0];
    const primaryVideo = shortVideos[0];
    desiredLiveVideo.set(primaryPhoto.id, primaryVideo.id);
    companionIds.add(primaryVideo.id);
  }

  const updPhoto = db.prepare(`UPDATE media SET live_video_id = ? WHERE id = ?`);
  const updVideo = db.prepare(`UPDATE media SET is_live_companion = ? WHERE id = ?`);

  let pairedCount = 0;
  const tx = db.transaction(() => {
    for (const r of rows) {
      const nextLiveVid = desiredLiveVideo.get(r.id) || null;
      const nextIsComp = companionIds.has(r.id) ? 1 : 0;
      if ((r.live_video_id || null) !== nextLiveVid) {
        updPhoto.run(nextLiveVid, r.id);
      }
      if ((r.is_live_companion || 0) !== nextIsComp) {
        updVideo.run(nextIsComp, r.id);
      }
      if (nextLiveVid) pairedCount++;
    }
  });
  tx();
  return pairedCount;
}

// Pair existing Live Photos cleanly once at startup
try {
  pairAllLivePhotos();
} catch (_) {}

function normalizeRot(rot) {
  const r = ((parseInt(rot, 10) || 0) % 360 + 360) % 360;
  return r === 90 || r === 180 || r === 270 ? r : 0;
}

module.exports = {
  db,
  sanitizeIdList,

  // Media operations
  upsertMedia(data) { return stmts.upsert.run(data); },
  updateThumbPath(id, thumbPath) { return stmts.updateThumb.run({ id, thumb_path: thumbPath }); },
  updatePreviewPath(id, previewPath) { return stmts.updatePreview.run({ id, preview_path: previewPath }); },
  getMediaById(id) { return stmts.getById.get(id); },
  getMediaByIdsRaw(ids) {
    const cleanIds = sanitizeIdList(ids, 500);
    if (cleanIds.length === 0) return [];
    const results = [];
    for (let i = 0; i < cleanIds.length; i += 400) {
      const chunk = cleanIds.slice(i, i + 400);
      const placeholders = chunk.map(() => '?').join(',');
      const rows = db.prepare(`SELECT * FROM media WHERE id IN (${placeholders})`).all(...chunk);
      results.push(...rows);
    }
    return results;
  },
  getMediaByIds(ids) {
    const cleanIds = sanitizeIdList(ids, 500);
    if (cleanIds.length === 0) return [];
    const results = [];
    for (let i = 0; i < cleanIds.length; i += 400) {
      const chunk = cleanIds.slice(i, i + 400);
      const placeholders = chunk.map(() => '?').join(',');
      const rows = db
        .prepare(
          `SELECT * FROM media WHERE id IN (${placeholders}) AND deleted_at IS NULL AND COALESCE(is_hidden, 0) = 0`
        )
        .all(...chunk);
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

  // Live Photo pairing
  pairAllLivePhotos,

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
  getAllPeople() {
    return stmts.getAllPeople.all().map(p => ({
      ...p,
      representative_face_id: p.effective_rep_face_id || p.representative_face_id,
    }));
  },
  getAllPeopleRows() { return stmts.getAllPeopleRows.all(); },
  getPersonById(id) { return stmts.getPersonById.get(id); },
  updatePersonName(id, name) {
    const info = stmts.updatePersonName.run({ id, name });
    stmts.markCaptionStaleForPerson.run(id);
    return info;
  },
  updatePersonMetadata(id, { name, relation, category } = {}) {
    const existing = stmts.getPersonById.get(id);
    if (!existing) return null;
    const cleanStr = (val, fallback) => {
      if (val === undefined) return fallback ?? null;
      if (val === null) return null;
      const trimmed = String(val).trim();
      return trimmed || null;
    };
    const next = {
      id,
      name: cleanStr(name, existing.name),
      relation: cleanStr(relation, existing.relation),
      category: cleanStr(category, existing.category),
    };
    stmts.updatePersonMeta.run(next);
    stmts.markCaptionStaleForPerson.run(id);
    return stmts.getPersonById.get(id);
  },
  markCaptionStaleForPerson(personId) { return stmts.markCaptionStaleForPerson.run(personId); },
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
  upsertWorkerState(workerName, data = {}) {
    return stmts.upsertAiWorkerState.run({
      worker_name: workerName,
      status: data.status ?? (data.running ? 'running' : 'stopped'),
      running: data.running ? 1 : 0,
      pid: data.pid ?? process.pid,
      current_file: data.currentFile ?? null,
      started_at: data.startedAt ?? null,
      processed: data.processed ?? null,
      total: data.total ?? null,
      errors: data.errors ?? 0,
      last_error: data.lastError ?? null,
      active_model: data.activeModel ?? null,
      avg_ms_per_item: data.avgMsPerItem ?? null,
      mode: data.mode ?? 'daemon',
    });
  },
  getWorkerState(workerName) { return stmts.getWorkerStateByName.get(workerName); },
  getAllWorkerStates() { return stmts.getAllWorkerStates.all(); },
  updateAiWorkerState(data) {
    return stmts.upsertAiWorkerState.run({
      worker_name: 'face',
      status: data.status ?? (data.running ? 'running' : 'stopped'),
      running: data.running ? 1 : 0,
      pid: data.pid ?? process.pid,
      current_file: data.currentFile ?? null,
      started_at: data.startedAt ?? null,
      processed: data.processed ?? null,
      total: data.total ?? null,
      errors: data.errors ?? 0,
      last_error: data.lastError ?? null,
      active_model: data.activeModel ?? null,
      avg_ms_per_item: data.avgMsPerItem ?? null,
      mode: data.mode ?? null,
    });
  },
  getAiWorkerState() { return stmts.getWorkerStateByName.get('face'); },

  // Captions
  getNextUncaptionedMedia(limit = 5) { return stmts.getNextUncaptionedMedia.all(limit); },
  saveAiCaption({ id, aiCaption, contextHash, model }) {
    return stmts.saveAiCaption.run({
      id,
      ai_caption: aiCaption,
      caption_context_hash: contextHash,
      caption_model: model,
    });
  },
  markCaptionUpToDate(id) { return stmts.markCaptionUpToDate.run(id); },
  setUserCaption(id, userCaption) {
    const clean = typeof userCaption === 'string' && userCaption.trim() ? userCaption.trim() : null;
    stmts.setUserCaption.run({ id, user_caption: clean });
    return stmts.getById.get(id);
  },
  markMediaCaptionPriorityRegen(id) { return stmts.markMediaCaptionPriorityRegen.run(id); },
  markMediaCaptionStale(id) { return stmts.markMediaCaptionStale.run(id); },
  markAllCaptionsStale() { return stmts.markAllCaptionsStale.run(); },
  getCaptionedCount() { return stmts.getCaptionedCount.get().count; },
  getUserCaptionedCount() { return stmts.getUserCaptionedCount.get().count; },

  // Visual Embeddings (Location k-NN)
  upsertVisualEmbedding(mediaId, buffer) {
    return stmts.upsertVisualEmbedding.run({ media_id: mediaId, embedding: buffer });
  },
  getVisualEmbedding(mediaId) { return stmts.getVisualEmbedding.get(mediaId)?.embedding || null; },
  getAllGeotaggedEmbeddings() { return stmts.getAllGeotaggedEmbeddings.all(); },
  getUnembeddedGeotaggedMedia(limit = 40) { return stmts.getUnembeddedGeotaggedMedia.all(limit); },
  getUnlocatedMediaForPrediction() { return stmts.getUnlocatedMediaForPrediction.all(); },

  // Album Recommendations Dismissals
  getDismissedRecommendationKeys() {
    return new Set(stmts.getDismissedRecommendations.all().map(r => r.rec_key));
  },
  dismissRecommendation(key) { return stmts.dismissRecommendation.run(key); },

  // Detailed Stats
  getPeopleCategoryBreakdown() { return stmts.getPeopleCategoryBreakdown.all(); },
  getNamedPeopleCount() { return stmts.getNamedPeopleCount.get().count; },
  getMediaCountsByYear() { return stmts.getMediaCountsByYear.all(); },
  getMediaCountsByMonthRecent() { return stmts.getMediaCountsByMonthRecent.all(); },
  getAllMediaCompactForRecs() { return stmts.getAllMediaCompactForRecs.all(); },
  getAllAlbumMemberIds() { return stmts.getAllAlbumMemberIds.all(); },
  getAllFacesCompact() { return stmts.getAllFacesCompact.all(); },
  getFileExtensionsSample() { return stmts.getFileExtensionsSample.all(); },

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

  // Search & Filtering
  queryMedia,

  // Favorites
  getFavoritesCount() { return stmts.getFavoritesCount.get().count; },
  setMediaFavorite(id, isFavorite) {
    if (typeof isFavorite === 'boolean') {
      stmts.setFavorite.run({ id, is_favorite: isFavorite ? 1 : 0 });
    } else {
      stmts.toggleFavorite.run(id);
    }
    const row = stmts.getById.get(id);
    return row ? Boolean(row.is_favorite) : null;
  },
  setMediaFavoriteBatch(ids, isFavorite = true) {
    const cleanIds = sanitizeIdList(ids);
    if (cleanIds.length === 0) return 0;
    const val = isFavorite ? 1 : 0;
    const tx = db.transaction(() => {
      for (const id of cleanIds) stmts.setFavorite.run({ id, is_favorite: val });
    });
    tx();
    return cleanIds.length;
  },

  // Albums
  getAlbumsCount() { return stmts.getAlbumsCount.get().count; },
  getAllAlbums() {
    return stmts.getAllAlbums.all().map(row => {
      const preview_ids = parsePreviewIds(row.preview_ids_raw, row.effective_cover_id);
      return { ...row, preview_ids };
    });
  },
  getAlbumById(id) { return stmts.getAlbumById.get(id); },
  getAlbumByName(name) { return stmts.getAlbumByName.get(String(name || '').trim()); },
  findOrCreateAlbum(name, description = null) {
    const clean = String(name || '').trim();
    if (!clean) throw new Error('Album name required');
    const existing = stmts.getAlbumByName.get(clean);
    if (existing) return existing;
    const info = stmts.insertAlbum.run({
      name: clean,
      description: description ? String(description).trim() : null,
      cover_media_id: null,
    });
    return stmts.getAlbumById.get(info.lastInsertRowid);
  },
  createAlbum({ name, description = null, coverMediaId = null }) {
    const info = stmts.insertAlbum.run({
      name: String(name).trim(),
      description: description ? String(description).trim() : null,
      cover_media_id: coverMediaId || null,
    });
    return stmts.getAlbumById.get(info.lastInsertRowid);
  },
  updateAlbum(id, { name, description, coverMediaId }) {
    const existing = stmts.getAlbumById.get(id);
    if (!existing) return null;
    stmts.updateAlbum.run({
      id,
      name: typeof name === 'string' && name.trim() ? name.trim() : existing.name,
      description: description !== undefined ? (description ? String(description).trim() : null) : existing.description,
      cover_media_id: coverMediaId !== undefined ? (coverMediaId || null) : existing.cover_media_id,
    });
    return stmts.getAlbumById.get(id);
  },
  deleteAlbum(id) { return stmts.deleteAlbum.run(id); },
  addMediaToAlbum(albumId, mediaIds) {
    const cleanIds = sanitizeIdList(mediaIds);
    if (cleanIds.length === 0) return 0;
    const tx = db.transaction(() => {
      for (const mediaId of cleanIds) {
        stmts.insertAlbumMedia.run({ album_id: albumId, media_id: mediaId });
      }
      stmts.touchAlbum.run(albumId);
    });
    tx();
    return cleanIds.length;
  },
  removeMediaFromAlbum(albumId, mediaIds) {
    const cleanIds = sanitizeIdList(mediaIds);
    if (cleanIds.length === 0) return 0;
    const tx = db.transaction(() => {
      for (const mediaId of cleanIds) {
        stmts.deleteAlbumMedia.run({ album_id: albumId, media_id: mediaId });
      }
      stmts.touchAlbum.run(albumId);
    });
    tx();
    return cleanIds.length;
  },
  getAlbumMedia(albumId, page = 1, limit = 60) {
    const offset = (page - 1) * limit;
    return stmts.getAlbumMedia.all({ album_id: albumId, limit, offset });
  },
  getAlbumMediaCount(albumId) { return stmts.getAlbumMediaCount.get(albumId).count; },

  // Memories
  getOnThisDayMedia(monthDay, beforeYear) {
    return stmts.getOnThisDayMedia.all({ month_day: monthDay, before_year: beforeYear });
  },

  // App Settings
  getAppSetting(key, fallback = null) {
    const row = stmts.getAppSettingStmt.get(key);
    return row && row.value !== undefined && row.value !== null ? row.value : fallback;
  },
  setAppSetting(key, value) {
    return stmts.setAppSettingStmt.run({ key, value: value === null || value === undefined ? null : String(value) });
  },
  deleteAppSetting(key) {
    return db.prepare(`DELETE FROM app_settings WHERE key = ?`).run(key);
  },
  getPublicAppSettings() {
    const rows = stmts.getAllAppSettingsStmt.all();
    const map = {};
    for (const r of rows) {
      if (r.key === 'hidden_pin_hash' || r.key === 'hidden_pin_salt') continue;
      map[r.key] = r.value;
    }
    return map;
  },

  // Recycle Bin & File Ops
  markMediaTrashed(id, { originalPath, trashPath, deletedAt }) {
    return stmts.markMediaTrashedStmt.run({ id, original_path: originalPath, trash_path: trashPath, deleted_at: deletedAt });
  },
  restoreTrashedMedia(id, { filePath, fileName }) {
    return stmts.restoreTrashedMediaStmt.run({ id, file_path: filePath, file_name: fileName });
  },
  deleteMediaPermanently(id) {
    return stmts.deleteMediaById.run(id);
  },
  getTrashedMedia(page = 1, limit = 60) {
    const offset = (page - 1) * limit;
    return stmts.getTrashedMediaStmt.all({ limit, offset });
  },
  getTrashStats() {
    return stmts.getTrashStatsStmt.get();
  },
  getExpiredTrashMedia(days) {
    return stmts.getExpiredTrashStmt.all({ days: Number(days) || 30 });
  },

  // Hidden Vault
  setMediaHiddenBatch(ids, hidden = true) {
    const cleanIds = sanitizeIdList(ids, 500);
    if (cleanIds.length === 0) return 0;
    const val = hidden ? 1 : 0;
    const rows = module.exports.getMediaByIdsRaw(cleanIds);
    const allTargetIds = new Set();
    for (const r of rows) {
      allTargetIds.add(r.id);
      if (r.live_video_id) allTargetIds.add(r.live_video_id);
    }
    const tx = db.transaction(() => {
      for (const id of allTargetIds) {
        stmts.setMediaHiddenStmt.run({ id, is_hidden: val });
      }
    });
    tx();
    return cleanIds.length;
  },
  getHiddenMedia(page = 1, limit = 60) {
    const offset = (page - 1) * limit;
    return stmts.getHiddenMediaStmt.all({ limit, offset });
  },
  getHiddenCount() {
    return stmts.getHiddenCountStmt.get().count;
  },

  // File Moves, Archival & Metadata Edits
  updateMediaFilePath(id, { filePath, fileName }) {
    return stmts.updateMediaPathStmt.run({ id, file_path: filePath, file_name: fileName });
  },
  setMediaArchivedBatch(ids, archived = true) {
    const cleanIds = sanitizeIdList(ids, 500);
    const val = archived ? 1 : 0;
    const tx = db.transaction(() => {
      for (const id of cleanIds) stmts.setArchivedStmt.run({ id, is_archived: val });
    });
    tx();
    return cleanIds.length;
  },
  updateMediaDateAndRotation(ids, { dateTaken = undefined, shiftMinutes = 0, rotationDelta = 0, rotationOverride = undefined } = {}) {
    const cleanIds = sanitizeIdList(ids, 500);
    if (cleanIds.length === 0) return [];
    const rows = module.exports.getMediaByIdsRaw(cleanIds);
    const updStmt = db.prepare(`
      UPDATE media SET date_taken = @date_taken, rotation_override = @rotation_override, width = @width, height = @height
      WHERE id = @id
    `);
    const results = [];
    const tx = db.transaction(() => {
      for (const r of rows) {
        let nextDate = r.date_taken;
        if (typeof dateTaken === 'string' && dateTaken.trim()) {
          const parsed = new Date(dateTaken.trim());
          nextDate = isNaN(parsed.getTime()) ? dateTaken.trim() : parsed.toISOString();
        } else if (Number.isFinite(shiftMinutes) && shiftMinutes !== 0) {
          const baseTs = Date.parse(r.date_taken || r.date_modified || '') || Date.now();
          nextDate = new Date(baseTs + shiftMinutes * 60000).toISOString();
        }

        const prevRot = normalizeRot(r.rotation_override || 0);
        let nextRot = prevRot;
        if (rotationOverride !== undefined && rotationOverride !== null) {
          nextRot = normalizeRot(rotationOverride);
        } else if (Number.isFinite(rotationDelta) && rotationDelta !== 0) {
          nextRot = normalizeRot(prevRot + rotationDelta);
        }

        const deltaRot = ((nextRot - prevRot) % 360 + 360) % 360;
        let nextW = r.width;
        let nextH = r.height;
        if ((deltaRot === 90 || deltaRot === 270) && r.width && r.height) {
          nextW = r.height;
          nextH = r.width;
        }

        updStmt.run({
          id: r.id,
          date_taken: nextDate,
          rotation_override: nextRot,
          width: nextW,
          height: nextH,
        });
        results.push({ id: r.id, prevRot, nextRot, row: stmts.getById.get(r.id) });
      }
    });
    tx();
    return results;
  },

  // Hashing helpers
  setFileHash(id, hash) { return stmts.setFileHashStmt.run({ id, file_hash: hash }); },
  setPhash(id, phash) { return stmts.setPhashStmt.run({ id, phash }); },
  getActiveMediaBySize(fileSize) { return stmts.getBySizeStmt.all(fileSize); },

  // Duplicate groups
  upsertDuplicateGroup({ groupSig, matchType, maxDistance = 0, similarity = 1.0, recommendedKeepId, mediaIds }) {
    const cleanIds = sanitizeIdList(mediaIds, 100);
    if (cleanIds.length < 2) return null;

    const existing = db.prepare(`SELECT id, status FROM duplicate_groups WHERE group_sig = ?`).get(groupSig);
    if (existing && (existing.status === 'dismissed' || existing.status === 'resolved')) {
      return existing;
    }

    const tx = db.transaction(() => {
      const ph = cleanIds.map(() => '?').join(',');
      const activeIds = db
        .prepare(`SELECT id FROM media WHERE id IN (${ph}) AND ${ACTIVE_WHERE}`)
        .all(...cleanIds)
        .map((r) => r.id);
      if (activeIds.length < 2) return null;
      const keepId = activeIds.includes(recommendedKeepId) ? recommendedKeepId : activeIds[0];

      let groupId;
      if (existing) {
        groupId = existing.id;
        db.prepare(`
          UPDATE duplicate_groups SET max_distance = @max_distance, similarity = @similarity,
            recommended_keep_id = @recommended_keep_id, updated_at = datetime('now')
          WHERE id = @id
        `).run({
          id: groupId,
          max_distance: maxDistance,
          similarity,
          recommended_keep_id: keepId,
        });
        db.prepare(`DELETE FROM duplicate_group_items WHERE group_id = ?`).run(groupId);
      } else {
        const info = db.prepare(`
          INSERT INTO duplicate_groups (group_sig, match_type, max_distance, similarity, recommended_keep_id, status)
          VALUES (@group_sig, @match_type, @max_distance, @similarity, @recommended_keep_id, 'pending')
        `).run({
          group_sig: groupSig,
          match_type: matchType,
          max_distance: maxDistance,
          similarity,
          recommended_keep_id: keepId,
        });
        groupId = info.lastInsertRowid;
      }

      const insItem = db.prepare(`INSERT OR IGNORE INTO duplicate_group_items (group_id, media_id) VALUES (?, ?)`);
      for (const mid of activeIds) insItem.run(groupId, mid);
      return { id: groupId, status: 'pending' };
    });
    return tx();
  },
  cleanupStaleDuplicateGroups() {
    const res = db.prepare(`
      UPDATE duplicate_groups
      SET status = 'resolved', updated_at = datetime('now')
      WHERE status = 'pending'
        AND id IN (
          SELECT dg.id
          FROM duplicate_groups dg
          LEFT JOIN duplicate_group_items dgi ON dgi.group_id = dg.id
          LEFT JOIN media m ON m.id = dgi.media_id AND ${ACTIVE_M_WHERE}
          WHERE dg.status = 'pending'
          GROUP BY dg.id
          HAVING COUNT(m.id) < 2
        )
    `).run();
    return res.changes || 0;
  },
  getDuplicateGroups({ type = 'all', page = 1, limit = 20 } = {}) {
    const typeClause = type === 'exact' || type === 'similar' ? `AND match_type = '${type}'` : '';
    const offset = (page - 1) * limit;
    const allPending = db
      .prepare(
        `SELECT * FROM duplicate_groups WHERE status = 'pending' ${typeClause} ORDER BY CASE WHEN match_type = 'exact' THEN 0 ELSE 1 END, similarity DESC, id DESC`
      )
      .all();

    const getItemsStmt = db.prepare(`
      SELECT m.* FROM media m
      JOIN duplicate_group_items dgi ON dgi.media_id = m.id
      WHERE dgi.group_id = ? AND ${ACTIVE_M_WHERE}
      ORDER BY COALESCE(m.width * m.height, 0) DESC, m.file_size DESC, m.id ASC
    `);

    const validGroups = [];
    let totalReclaimableBytes = 0;
    for (const grp of allPending) {
      const items = getItemsStmt.all(grp.id);
      if (items.length < 2) continue;
      const keepId = items.some(it => it.id === grp.recommended_keep_id) ? grp.recommended_keep_id : items[0].id;
      let groupReclaim = 0;
      for (const it of items) {
        if (it.id !== keepId) groupReclaim += it.file_size || 0;
      }
      totalReclaimableBytes += groupReclaim;
      validGroups.push({ ...grp, recommended_keep_id: keepId, items, reclaimableBytes: groupReclaim });
    }

    const stats = stmts.getDuplicateStatsStmt.get();
    return {
      groups: validGroups.slice(offset, offset + limit),
      total: validGroups.length,
      exactCount: stats.exact_groups || 0,
      similarCount: stats.similar_groups || 0,
      reclaimableBytes: totalReclaimableBytes,
    };
  },
  getDuplicateStats() {
    const groups = module.exports.getDuplicateGroups({ type: 'all', page: 1, limit: 1 });
    return {
      totalGroups: groups.total,
      exactCount: groups.exactCount,
      similarCount: groups.similarCount,
      reclaimableBytes: groups.reclaimableBytes,
    };
  },
  dismissDuplicateGroup(groupId) {
    return db.prepare(`UPDATE duplicate_groups SET status = 'dismissed', updated_at = datetime('now') WHERE id = ?`).run(groupId);
  },
  resolveDuplicateGroup(groupId) {
    return db.prepare(`UPDATE duplicate_groups SET status = 'resolved', updated_at = datetime('now') WHERE id = ?`).run(groupId);
  },
  clearPendingSimilarDuplicateGroups() {
    return db.prepare(`DELETE FROM duplicate_groups WHERE status = 'pending' AND match_type = 'similar'`).run();
  },

  // Clutter suggestions
  upsertClutterSuggestion({ mediaId, category, confidence = 0, reason = null, suggestedAlbum = null, suggestedFolder = null, status = 'pending' }) {
    if (!stmts.getById.get(mediaId)) return null;
    return db
      .prepare(
        `INSERT INTO clutter_suggestions (media_id, category, confidence, reason, suggested_album, suggested_folder, status, scanned_at)
         VALUES (@media_id, @category, @confidence, @reason, @suggested_album, @suggested_folder, @status, datetime('now'))
         ON CONFLICT(media_id) DO UPDATE SET
           category = CASE WHEN clutter_suggestions.status IN ('accepted', 'dismissed') AND clutter_suggestions.category != 'none' THEN clutter_suggestions.category ELSE @category END,
           confidence = CASE WHEN clutter_suggestions.status IN ('accepted', 'dismissed') AND clutter_suggestions.category != 'none' THEN clutter_suggestions.confidence ELSE @confidence END,
           reason = CASE WHEN clutter_suggestions.status IN ('accepted', 'dismissed') AND clutter_suggestions.category != 'none' THEN clutter_suggestions.reason ELSE @reason END,
           suggested_album = CASE WHEN clutter_suggestions.status IN ('accepted', 'dismissed') AND clutter_suggestions.category != 'none' THEN clutter_suggestions.suggested_album ELSE @suggested_album END,
           suggested_folder = CASE WHEN clutter_suggestions.status IN ('accepted', 'dismissed') AND clutter_suggestions.category != 'none' THEN clutter_suggestions.suggested_folder ELSE @suggested_folder END,
           status = CASE WHEN clutter_suggestions.status IN ('accepted', 'dismissed') AND clutter_suggestions.category != 'none' THEN clutter_suggestions.status ELSE @status END,
           scanned_at = datetime('now')`
      )
      .run({
        media_id: mediaId,
        category,
        confidence,
        reason,
        suggested_album: suggestedAlbum,
        suggested_folder: suggestedFolder,
        status,
      });
  },
  getClutterSuggestions({ category = 'all', page = 1, limit = 60 } = {}) {
    const offset = (page - 1) * limit;
    const catFilter = ['documents', 'screenshots', 'chat_saved'].includes(category) ? `AND cs.category = '${category}'` : '';
    const whereSql = `WHERE cs.status = 'pending' AND cs.category != 'none' AND ${ACTIVE_M_WHERE} ${catFilter}`;
    const total = db.prepare(`SELECT COUNT(*) as c FROM clutter_suggestions cs JOIN media m ON m.id = cs.media_id ${whereSql}`).get().c;
    const items = db
      .prepare(
        `SELECT m.*, cs.category as clutter_category, cs.confidence as clutter_confidence, cs.reason as clutter_reason,
                cs.suggested_album as clutter_suggested_album, cs.suggested_folder as clutter_suggested_folder
         FROM clutter_suggestions cs
         JOIN media m ON m.id = cs.media_id
         ${whereSql}
         ORDER BY cs.confidence DESC, COALESCE(m.date_taken, m.date_modified) DESC
         LIMIT ? OFFSET ?`
      )
      .all(limit, offset);

    const countsRows = stmts.getClutterCountsStmt.all();
    const counts = { documents: 0, screenshots: 0, chat_saved: 0, all: 0 };
    for (const r of countsRows) {
      if (r.category in counts) counts[r.category] = r.count;
      counts.all += r.count;
    }
    return { items, total, counts };
  },
  getClutterStats() {
    const countsRows = stmts.getClutterCountsStmt.all();
    const counts = { documents: 0, screenshots: 0, chat_saved: 0, total: 0 };
    for (const r of countsRows) {
      if (r.category in counts) counts[r.category] = r.count;
      counts.total += r.count;
    }
    return counts;
  },
  updateClutterStatusBatch(mediaIds, status) {
    const cleanIds = sanitizeIdList(mediaIds, 500);
    const upd = db.prepare(`UPDATE clutter_suggestions SET status = ? WHERE media_id = ?`);
    const tx = db.transaction(() => {
      for (const id of cleanIds) upd.run(status, id);
    });
    tx();
    return cleanIds.length;
  },

  // Shareable links
  createShare({ token, title = null, shareType, albumId = null, mediaIds = null, passcodeSalt = null, passcodeHash = null, expiresAt = null, allowDownload = true }) {
    stmts.insertShareStmt.run({
      token,
      title,
      share_type: shareType,
      album_id: albumId || null,
      media_ids_json: mediaIds ? JSON.stringify(sanitizeIdList(mediaIds, 500)) : null,
      passcode_salt: passcodeSalt,
      passcode_hash: passcodeHash,
      expires_at: expiresAt,
      allow_download: allowDownload ? 1 : 0,
    });
    return stmts.getShareByTokenStmt.get(token);
  },
  getShares() { return stmts.getAllSharesStmt.all(); },
  getShareByToken(token) { return stmts.getShareByTokenStmt.get(token); },
  incrementShareViews(token) { return stmts.incrementShareViewsStmt.run(token); },
  deleteShareByToken(token) { return stmts.deleteShareByTokenStmt.run(token); },
};
