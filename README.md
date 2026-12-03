# Gallery Server

A self-hosted, modern photo and video gallery designed for Raspberry Pi and Linux servers. Features a zero-build modular ES frontend inspired by Apple Photos and Immich, viewport-prioritized media loading, five always-on independent background AI & library hygiene daemons (**Face Recognition**, **Location Prediction**, **Contextual AI Captions**, **Duplicate Detection**, and **Clutter & Document Organizer**), smart album recommendations, people relationships & categories, an interactive sticky timeline, explorable Google Maps with AI-suggested pins, Live Photo pairing & inline H.264 playback, a 30-day recoverable Recycle Bin, PIN-protected Hidden Vault, direct web/PWA upload with SHA-256 deduplication, date/time & rotation editor, passcode-protected share links with QR codes, and a live Stats dashboard.

---

## Features

### Modern Design System, Installable PWA & Navigation
- **Zero-Build Modular Frontend:** Vanilla HTML, CSS custom properties, and ES modules (`public/js/`) — lightweight with no bundler overhead on Raspberry Pi.
- **Responsive Chrome:**
  - **Desktop:** Collapsible frosted-glass left sidebar with main navigation (`Photos`, `Timeline`, `People`, `Places`, `Favorites`, `Albums`), a **Cleanup & Tools** section (`Duplicates`, `Clutter & Docs`, `Hidden`, `Trash`) with live badges, `Stats`, `Settings`, header `Upload` button, AI status summary (`AI Daemons (X/5)`), and storage footprint.
  - **Mobile:** Edge-to-edge 5-item bottom tab bar (`Photos`, `Timeline`, `People`, `Places`, `More`) opening a glassmorphic **More** bottom sheet (`Albums`, `Favorites`, `Duplicates`, `Clutter`, `Hidden`, `Trash`, `Stats`, `Upload`, `Settings`), paired with an auto-hiding top header.
- **Installable PWA:** Includes `/manifest.json`, dynamic PNG icons (`/api/pwa-icon/192`, `/api/pwa-icon/512`), SVG icon (`public/icons/icon.svg`), and offline app-shell caching (`public/sw.js`) for mobile home-screen installation.
- **Themes & Appearance:** Switch between `System`, `Slate Dark`, `AMOLED` pure black, and `Light` themes with 5 accent presets (`Violet`, `Blue`, `Emerald`, `Amber`, `Rose`), toggleable frosted glass blur, reduce-motion mode, shimmer skeleton placeholders, and smooth decode transitions.

### Media Gallery, Live Photos, Upload & Metadata Editor
- **Wide Format Support:**
  - **Photos:** `.jpg`, `.jpeg`, `.png`, `.gif`, `.webp`, `.bmp`, `.heic`, `.heif`, `.avif`, `.dng` — native multi-tile Apple HEIC/HEIF decoding via `libheif` (`heif-thumbnailer` & `heif-dec`) and Sharp conversion for browsers.
  - **Videos:** `.mp4`, `.mov`, `.avi`, `.mkv`, `.webm`, `.m4v` — HTTP `206` Range-request streaming for instant scrubbing, plus FFmpeg thumbnail/preview extraction and QuickTime ISO-609 GPS / creation-time parsing.
- **Apple Live Photo Pairing:** Automatically pairs matching-stem photo + short `.mov`/`.mp4` (`duration <= 5.5s`) files on scan via `live_video_id` / `is_live_companion`, collapsing them cleanly in grids under a `LIVE` badge and transcoding `.mov` companions lazily to cached H.264/AAC previews (`/api/video/:id?live=1`) so browsers can play Live Photo motion inline (`click`, hover, hold, or `Space`).
- **Direct Web Upload:** Drag-and-drop overlay anywhere on desktop or click the **Upload** button (`POST /api/upload`) to stream files with real-time progress, automatic SHA-256 deduplication against existing library hashes, automatic YYYY-MM folder placement under `<MEDIA_PATH>/<UPLOAD_DIR_NAME>/`, and immediate SQLite indexing.
- **Single & Batch Date/Time & Rotation Editor:** Non-destructive rotation override (`0°`, `90°`, `180°`, `270°` — rotates cached thumbs/previews/full renders via `?r=` and swaps dimensions cleanly), exact date assignment or `±days` / `±hours` shift, plus optional EXIF `DateTimeOriginal` write-back when `exiftool` is installed (`PUT /api/media/metadata`).
- **Unified Search, Filters & Memories:** Instant search (`Cmd/Ctrl + K`) across filenames, captions, person names, relations, categories, verified & predicted place names, and dates, plus **All / Photos / Videos** tabs, **Favorites**, **Geotagged**, and **Archived** filter pills, the collapsible **"On This Day"** Memories strip, and right-edge **Quick Timeline Scrubber**.

### Library Hygiene & Safety (`Trash`, `Duplicates`, `Clutter & Docs`)
- **30-Day Recoverable Recycle Bin (`Trash`):**
  - Moving items to Trash (from Lightbox, `Del`/`Backspace`, grid, or Multi-Select) performs an atomic rename (`fs.rename` with cross-device fallback) into `<MEDIA_PATH>/.gallery_trash/<mediaId>_<filename>` and offers an instant **Undo** toast action.
  - Trashed files are ignored by the scanner and excluded from all standard views, Search, People, Places, Favorites, Albums, Shares, and AI daemons.
  - Configurable retention (`TRASH_RETENTION_DAYS`, default `30`, adjustable to `7`/`14`/`30`/`60` days in Settings) with automatic startup + 12-hour expiration sweeps and an explicit confirmation modal for **Restore**, **Delete Forever**, and **Empty Trash**.
- **Automatic Duplicate Detection (Never Auto-Deletes):**
  - `duplicate-daemon.js` groups identical files (`file_size` + streaming `SHA-256`) and visually similar shots (64-bit `dHash` computed with Sharp + 10-band Pigeonhole Hamming search under `Strict`/`Balanced`/`Loose` sensitivity), scoring resolution/exif/format to mark the **Best Copy**.
  - Side-by-side comparison cards let you toggle **Keep** / **To Trash**, **Keep All (Ignore)**, or **Trash X & Keep Y** (with reversible Trash + Undo).
- **Automatic Clutter & Document Organizer (Never Auto-Moves):**
  - `clutter-daemon.js` combines EXIF camera absence, filename heuristics (`Screenshot`, `WhatsApp`, `Document`, etc.), FastVLM caption signals, and `96×96` Sharp luminance/saturation/edge analysis to flag `documents`, `screenshots`, and `chat_saved` items for user review.
  - **Organize Selected** supports **Move to Folder on Disk + Add to Album** (defaulting to `<MEDIA_PATH>/_Organized/...` + archiving via `is_archived` out of the main feed unless **Archived** filter is enabled), **Add to Album Only**, **Move to Hidden Vault**, or **Not Clutter** dismissal.

### Privacy & Sharing (`Hidden Vault`, `Share Links`)
- **PIN-Protected Hidden Vault:**
  - Protected by salted `crypto.scryptSync` PIN verification and an `HttpOnly; SameSite=Strict` cookie session (`src/services/vault.js`) with configurable auto-lock (`1m`, `5m`, `15m`, or `On Tab Switch`).
  - Strictly enforces HTTP `403` across `/api/thumb/:id`, `/api/preview/:id`, `/api/full/:id`, `/api/download/:id`, `/api/video/:id`, `/api/media/:id`, `/api/face-crop/:faceId`, and `/api/hidden/media` when locked; hidden items never appear in Search, Timeline, People, Places, Albums, Recommendations, Duplicates, Clutter, or Shares.
  - Can optionally be hidden from the sidebar via Settings (`hideSidebarHiddenEntry`) and revealed anytime with `Ctrl/Cmd + Shift + H`.
- **Shareable Read-Only Links (`/s/:token`):**
  - Generate time-limited (`24h`, `7d`, `30d`, `never`) read-only links for a single photo/video, Multi-Select batch, or album, with optional scrypt-hashed passcode protection, download toggle, and offline zero-dependency SVG QR code (`public/js/qr.js`).
  - Strictly scoped to non-hidden, non-trashed items belonging to the token (`403` for out-of-scope IDs, `401` when locked, `404`/`410` once revoked or expired), plus an Active Shared Links manager & 1-click **Revoke** inside Settings.

### Five Independent Always-On Background AI & Hygiene Daemons
All five workers run as **standalone, PID-locked Node.js daemons** managed via `systemd --user` with `Nice`, `CPUQuota`, `MemoryHigh`, and `MemoryMax` resource limits so they continue processing **even when `server.js` is stopped**, reporting independent state in SQLite `ai_worker_state`:

1. **Face Recognition Daemon (`src/ai/daemon.js` → `gallery-face-indexer.service`):** Local `onnxruntime-node` inference using **SCRFD-500M** and **MobileFaceNet WebFace600K** + incremental DBSCAN cosine clustering.
2. **Location Prediction Daemon (`src/ai/location-daemon.js` → `gallery-location-indexer.service`):** Temporal-spatial interpolation + **DINOv2-small quantized** visual embedding k-NN predictions stored in `.gallery_cache/predicted_locations.json`.
3. **Caption Suggestion Daemon (`src/ai/caption-daemon.js` → `gallery-caption-indexer.service`):** Local `@huggingface/transformers` **`onnx-community/FastVLM-0.5B-ONNX`** contextual captions incorporating tagged people/relations and location names (with optional `florence2-base` / `florence2-large` fallback).
4. **Duplicate Detection Daemon (`src/ai/duplicate-daemon.js` → `gallery-duplicate-indexer.service`):** Two-stage exact SHA-256 and 64-bit dHash similarity detector with best-copy scoring (read-only suggestions only).
5. **Clutter & Document Organizer Daemon (`src/ai/clutter-daemon.js` → `gallery-clutter-indexer.service`):** Hybrid EXIF + filename + caption + Sharp luminance/saturation/edge classifier for documents, screenshots, and saved chat media (review-first, never auto-moves).

### People, Sticky Timeline, Google Maps Places, Lightbox & Stats
- **People:** Inline **Name**, **Category** (`Family`, `Friends`, `Teachers`, `Colleagues`, `Acquaintances`, `Other`, or custom), and **Relation** (`Father`, `Mother`, `Sister`, `Brother`, `Partner`, etc.), category filter pills, optional **Group by Category**, and cluster **Merge**.
- **Sticky Timeline:** `Month`, `Day`, and `Stream` modes with collapsible 4-thumb stacks, Year Quick-Jump bar, scroll-spy, and synchronized `--sticky-header-offset` across desktop and mobile.
- **Places:** Locally vendored Leaflet 1.9.4 + Google Maps tile layers (or optional `GOOGLE_MAPS_API_KEY`), verified vs. AI-suggested pin filter, and interactive **Edit Pin** (`PUT/DELETE /api/locations/predicted/:id`).
- **Upgraded Lightbox:** Dynamic ambient blur, pinch/wheel/double-tap zoom + pan, slideshow + Ken Burns, bottom filmstrip, Live Photo playback, Rotate `+90°`, Share, Hide, Trash (`Del`/`Backspace`), inline FastVLM caption editor, and interactive People/Place metadata drawer.
- **Stats Dashboard:** Library & cache footprint KPIs, **Storage & Hygiene** summary cards (Recycle Bin, Duplicate Savings, Clutter Queue), 5 independent daemon control cards with Start/Stop and throughput telemetry, and zero-dependency SVG charts.

---

## Requirements

- **Node.js** 18+ (Node.js 20 or 22 LTS recommended)
- **FFmpeg** (`ffmpeg` & `ffprobe`) for video metadata, thumbnails, keyframes, and Live Photo H.264 previews
- **libheif** CLI tools & plugins for HEIC/HEIF decoding on Debian / Raspberry Pi OS:
  ```bash
  sudo apt-get update && sudo apt-get install -y ffmpeg libheif-examples heif-thumbnailer libheif-plugin-libde265 libheif-plugin-jpegdec libheif-plugin-jpegenc
  ```
- **Optional:** `exiftool` (`libimage-exiftool-perl`) if you want the Metadata Editor to write `DateTimeOriginal` back into image files on disk
- **systemd** (user session with lingering) for running all five background AI & hygiene services across logins/reboots

---

## Quick Start

```bash
# 1. Install Node.js dependencies
npm install

# 2. Configure environment variables
cp .env.example .env
# Edit .env to set MEDIA_PATH, PORT, CAPTION_MODEL, TRASH_RETENTION_DAYS, UPLOAD_DIR_NAME, and optional GOOGLE_MAPS_API_KEY

# 3. Download all AI models into models/face, models/location, and models/caption
npm run download-models

# 4. Install, enable & start all five always-on systemd --user services
npm run install-service

# 5. Start the web gallery server
npm start
```

The server listens on port **3050** by default:
- Local: `http://localhost:3050`
- Network: `http://<your-device-ip>:3050`

### NPM Scripts

| Script | Command | Description |
|--------|---------|-------------|
| `npm start` | `node server.js` | Start Express server, initial scan, expired-trash sweep, idle thumbnail pre-warmer, and ensure all 5 daemons are active |
| `npm run dev` | `node --watch server.js` | Start server with automatic restart on file edits |
| `npm run scan` | `node -e "..."` | Run a standalone media directory scan + Live Photo pairing and exit |
| `npm run download-models` | `node scripts/download-models.js` | Download ONNX models into `models/face/`, `models/location/`, and `models/caption/` |
| `npm run face-indexer` | `node src/ai/daemon.js` | Run Face Recognition daemon in foreground |
| `npm run location-indexer` | `node src/ai/location-daemon.js` | Run Location Prediction daemon in foreground |
| `npm run caption-indexer` | `node src/ai/caption-daemon.js` | Run AI Caption Suggestion daemon in foreground |
| `npm run duplicate-indexer` | `node src/ai/duplicate-daemon.js` | Run Duplicate Detection daemon in foreground |
| `npm run clutter-indexer` | `node src/ai/clutter-daemon.js` | Run Clutter & Document Organizer daemon in foreground |
| `npm run install-service` | `node scripts/install-indexer-service.js` | Install, enable, and start all 5 `systemd --user` services with linger enabled |

### Managing the Background Daemons

```bash
# Check live status of all five services
systemctl --user status gallery-face-indexer gallery-location-indexer gallery-caption-indexer gallery-duplicate-indexer gallery-clutter-indexer

# Stream logs for a service
journalctl --user -u gallery-duplicate-indexer.service -f

# Restart or stop a worker individually
systemctl --user restart gallery-clutter-indexer.service
systemctl --user stop gallery-caption-indexer.service
```

---

## Configuration

Set environment variables or create a `.env` file in the project root (see [.env.example](.env.example)):

| Variable | Default | Description |
|----------|---------|-------------|
| `MEDIA_PATH` | `/media/pasan/PHOTOS/` | Absolute path to your photo & video library |
| `PORT` | `3050` | HTTP server port (falls back automatically to next free port on `EADDRINUSE`) |
| `GOOGLE_MAPS_API_KEY` | *(empty)* | Optional Google Maps JavaScript API key; uses keyless Google tile layers with Leaflet if omitted |
| `CAPTION_MODEL` | `fastvlm` | AI captioning engine key: `fastvlm` (default) \| `florence2-base` \| `florence2-large` |
| `TRASH_RETENTION_DAYS` | `30` | Default retention window (days) before trashed items in `.gallery_trash` are permanently purged |
| `UPLOAD_DIR_NAME` | `Uploads` | Relative subfolder inside `MEDIA_PATH` where direct web/PWA uploads are stored (`YYYY-MM/`) |

Persistent cleanup & privacy settings (`trash_retention_days`, `trash_auto_purge`, `duplicate_sensitivity`, `clutter_default_mode`, `clutter_base_folder`, `clutter_hide_from_main`, `hidden_auto_lock_minutes`) are also configurable live in **Settings → Cleanup & Privacy** (`PUT /api/settings/server`).

---

## REST API

### Core Media, Streaming & PWA
| Method & Endpoint | Query / Body | Description |
|-------------------|--------------|-------------|
| `GET /manifest.json`, `GET /sw.js` | — | PWA web manifest and offline shell service worker |
| `GET /api/pwa-icon/:size` | `:size` = `192\|512` | Cached generated PNG app icon |
| `GET /api/config` | — | Client configuration (`googleMapsApiKey`, `captionModel`, `exiftoolAvailable`, `hasHiddenPin`, `appSettings`) |
| `PUT /api/settings/server` | `{ key: value, ... }` | Update server-side cleanup, duplicate sensitivity, clutter folder, and vault auto-lock rules |
| `GET /api/stats` | — | Library totals, storage, scan state, people, locations, favorites, albums, captions, trash, duplicates, clutter, and 5-daemon status |
| `GET /api/stats/detailed` | — | Rich analytics payload, cache footprint breakdown, hygiene stats, SVG chart series, and all 5 worker telemetry cards |
| `GET /api/media` | `?page=1&limit=60&type=...&q=...&favorite=1&geotagged=1&includeArchived=1&personId=...&year=...&month=...` | Paginated media list (excludes trashed, locked hidden, and Live companion videos) |
| `POST /api/media/batch` | `{ "ids": [1, 2, ...] }` | Batch metadata lookup (up to 500 IDs; excludes hidden items unless unlocked) |
| `POST /api/media/favorites/batch` | `{ "ids": [1, 2], "isFavorite": true }` | Bulk favorite / unfavorite |
| `POST /api/media/:id/favorite` | `{ "isFavorite": true }` *(optional)* | Toggle or set favorite |
| `GET /api/media/:id` | — | Single item metadata with `faces`, captions, Live Photo info, and verified/predicted location (`403` if hidden & locked) |
| `PUT /api/media/:id/caption` | `{ "caption": "..." }` | Save or clear user caption |
| `POST /api/media/:id/caption/regenerate` | — | Queue priority AI caption regeneration |
| `PUT /api/media/metadata` | `{ "ids": [...], "dateTaken": "...", "shiftMinutes": 0, "rotationDelta": 90, "writeExif": false }` | Batch/single date-time edit or shift + non-destructive rotation override (with optional `exiftool` write-back) |
| `POST /api/upload` | `multipart/form-data` (`files`) | Streaming upload with SHA-256 duplicate skipping & immediate SQLite indexing |
| `GET /api/thumb/:id` | `?p=high&r=...` | 320px cover thumbnail (`403` if hidden & locked) |
| `GET /api/preview/:id` | `?r=...` | 1400px preview JPEG (`403` if hidden & locked) |
| `GET /api/full/:id` | `?r=...` | Full-resolution converted JPEG (`403` if hidden & locked) |
| `GET /api/download/:id` | — | Original unmodified file download (`403` if hidden & locked) |
| `GET /api/video/:id` | `Range`, `?live=1` | HTTP `206` video streaming (`?live=1` serves cached H.264/AAC preview for `.mov` Live Photos) |
| `POST /api/scan` | — | Trigger manual library scan & Live Photo pairing |

### People, Timeline, Places, Albums & Memories
| Method & Endpoint | Query / Body | Description |
|-------------------|--------------|-------------|
| `GET /api/people` | `?page=1&limit=48` | Person clusters with avatars, `relation`, `category`, counts |
| `GET /api/people/:id/media` | `?page=1&limit=60` | Paginated media for a person |
| `PUT /api/people/:id` | `{ "name": "...", "relation": "...", "category": "..." }` | Update person metadata (flags related captions stale) |
| `POST /api/people/merge` | `{ "sourceId": 1, "targetId": 2 }` | Merge two person clusters |
| `GET /api/face-crop/:faceId` | — | `200×200` face avatar (`403` if source media is hidden & locked) |
| `GET /api/timeline` | `?mode=month\|day\|continuous&period=...&page=1` | Collapsible period summaries or continuous date stream |
| `GET /api/locations` | `?source=all\|verified\|predicted` | Map pins combining verified GPS & AI-predicted coordinates |
| `PUT /api/locations/predicted/:id` | `{ "lat": ..., "lng": ..., "placeName": "..." }` | Confirm or edit location pin in `predicted_locations.json` |
| `DELETE /api/locations/predicted/:id` | — | Dismiss AI location prediction (`status: "removed"`) |
| `GET /api/albums/recommendations` | — | Smart album suggestions |
| `POST /api/albums/recommendations/dismiss` | `{ "key": "..." }` | Dismiss suggested album |
| `GET/POST /api/albums`, `GET/PUT/DELETE /api/albums/:id`, `POST/DELETE /api/albums/:id/media` | JSON | Full custom album CRUD & membership management |
| `GET /api/memories/on-this-day` | `?monthDay=MM-DD` | Prior-year highlights matching today's calendar day |

### Trash, Duplicates, Clutter, Hidden Vault, Share Links & AI Daemons
| Method & Endpoint | Query / Body | Description |
|-------------------|--------------|-------------|
| `POST /api/media/trash` | `{ "ids": [...] }` | Soft-delete items atomically to `.gallery_trash/` (paired Live Photos move together) |
| `GET /api/trash` | `?page=1&limit=60` | Paginated Trash items with `daysRemaining` and `totalSizeHuman` |
| `POST /api/trash/restore` | `{ "ids": [...] }` | Restore trashed files back to original paths cleanly |
| `DELETE /api/trash` | `{ "ids": [...], "confirm": true }` or `{ "emptyAll": true, "confirm": true }` | Permanently delete files in `.gallery_trash/`, caches & DB rows |
| `GET /api/duplicates` | `?type=all\|exact\|similar&page=1` | Pending duplicate comparison groups with best-copy markers & savings |
| `POST /api/duplicates/:groupId/dismiss` | — | Mark group ignored (`Keep All`) |
| `POST /api/duplicates/:groupId/resolve` | `{ "trashIds": [...] }` | Trash chosen duplicate copies and mark group resolved |
| `GET /api/clutter` | `?category=all\|documents\|screenshots\|chat_saved` | Pending clutter/document review items with confidence & suggested destination |
| `POST /api/clutter/apply` | `{ "ids": [...], "mode": "move_folder_album\|album_only\|hide", ... }` | Execute user-confirmed move/album/archive/hide action |
| `POST /api/clutter/dismiss` | `{ "ids": [...] }` | Mark selected items as `Not Clutter` |
| `GET /api/hidden/status` | — | Vault PIN configuration & session lock status |
| `POST /api/hidden/pin` | `{ "pin": "...", "currentPin": "..." }` | Set or change scrypt-hashed Hidden PIN & issue `HttpOnly` cookie |
| `POST /api/hidden/unlock` / `POST /api/hidden/lock` | `{ "pin": "..." }` / — | Unlock vault session cookie or lock & expire immediately |
| `POST /api/media/hide` | `{ "ids": [...], "hidden": true\|false }` | Hide media (unhiding requires unlocked session) |
| `GET /api/hidden/media` | `?page=1&limit=60` | List hidden items (`403` when locked) |
| `GET/POST /api/shares`, `DELETE /api/shares/:token` | `{ "shareType": "...", "expiresIn": "7d", "passcode": "..." }` | Create, list, and revoke read-only share links |
| `GET /s/:token`, `GET /api/s/:token`, `POST /api/s/:token/unlock` | `{ "passcode": "..." }` | Standalone public read-only gallery viewer & passcode verification |
| `GET /api/s/:token/{thumb\|preview\|video\|download}/:mediaId` | — | Strictly scoped share asset delivery (`401`/`403`/`404`/`410`) |
| `GET /api/ai/status`, `POST /api/ai/:worker/{start\|stop}` | `:worker` = `face\|location\|caption\|duplicate\|clutter` | Control any of the 5 independent daemons (`POST /api/ai/caption/regenerate-all` queues global caption refresh) |

---

## Architecture

```text
Gallery_Server/
├── server.js                          # Express server, static assets, initial scan, auto-purge sweep & 5-daemon check
├── package.json                       # Dependencies and npm scripts (all 5 indexers + install-service)
├── .env.example                       # Sample env config (CAPTION_MODEL, TRASH_RETENTION_DAYS, UPLOAD_DIR_NAME)
├── scripts/
│   ├── download-models.js             # Downloads face, DINOv2-small location, and FastVLM caption models
│   └── install-indexer-service.js     # Installs all 5 systemd --user services with Nice/CPUQuota/MemoryMax
├── models/
│   ├── face/                          # det_500m.onnx, w600k_mbf.onnx
│   ├── location/                      # dinov2_small_quantized.onnx
│   └── caption/                       # Cached onnx-community/FastVLM-0.5B-ONNX (q8/q4) or Florence-2 weights
├── src/
│   ├── config.js                      # Zero-dependency .env loader, TRASH_DIR, TRASH_RETENTION_DAYS, UPLOAD_DIR_NAME
│   ├── db.js                          # SQLite WAL DB, v1-v5 migrations, Live Photo pairing, Trash/Vault/Shares queries
│   ├── heic.js                        # Native libheif decoding helpers (heif-thumbnailer & heif-dec)
│   ├── scanner.js                     # Media scanner (ignores .gallery_trash), EXIF/GPS, FFprobe, Live Photo pairing
│   ├── thumbnailer.js                 # Rotation-aware thumb/preview/full cache, Live Photo H.264 preview & pre-warmer
│   ├── routes/
│   │   ├── api.js                     # Protected library, hygiene, vault, upload, metadata, share admin & daemon APIs
│   │   └── share.js                   # Strictly scoped public read-only share routes (/api/s/:token/*)
│   ├── services/
│   │   ├── album-recommender.js       # Smart album recommendation engine
│   │   ├── file-ops.js                # Atomic trash/restore/purge, Live companion expansion, HTTP 206 streaming & clutter moves
│   │   ├── predicted-locations.js     # Atomic JSON store (.gallery_cache/predicted_locations.json)
│   │   ├── upload-handler.js          # Streaming multipart uploader with SHA-256 dedup & YYYY-MM placement
│   │   └── vault.js                   # Salted scrypt PIN/passcode hashing & HttpOnly vault/share sessions
│   └── ai/
│       ├── daemon.js                  # Standalone Face Recognition daemon (SCRFD + MobileFaceNet + DBSCAN)
│       ├── location-daemon.js         # Standalone Location Prediction daemon (Temporal + DINOv2 k-NN)
│       ├── caption-daemon.js          # Standalone AI Caption daemon (FastVLM-0.5B + context sync)
│       ├── caption-engine.js          # @huggingface/transformers FastVLM / Florence-2 engine & video keyframes
│       ├── duplicate-daemon.js        # Standalone Duplicate Detection daemon (SHA-256 + 64-bit dHash Pigeonhole)
│       ├── clutter-daemon.js          # Standalone Clutter & Document daemon (EXIF + Vision stats + FastVLM)
│       ├── indexer.js                 # 5-worker coordinator (systemd --user & spawn fallback)
│       ├── face-detector.js           # SCRFD-500M detector with letterboxing
│       ├── face-embedder.js           # MobileFaceNet embedder with 5-point warp
│       └── clustering.js              # Incremental matching + DBSCAN cosine clustering
├── public/
│   ├── index.html                     # Zero-build SPA shell (sidebar, 5-tab mobile bar + More sheet, v5 views & modals)
│   ├── share.html                     # Standalone zero-dependency public read-only share viewer
│   ├── manifest.json                  # PWA web app manifest
│   ├── sw.js                          # Offline app-shell cache service worker
│   ├── icons/icon.svg                 # Vector gallery app icon
│   ├── css/style.css                  # Multi-theme design system, v5 Cleanup/Vault/Share/Mobile styles
│   ├── js/
│   │   ├── app.js                     # Navigation, Mobile More sheet, search/filters, memories, timeline, people, albums
│   │   ├── cleanup.js                 # Trash, Duplicates, Clutter Organizer, Hidden Vault, Upload, Metadata & Share UI
│   │   ├── qr.js                      # Zero-dependency SVG QR code generator
│   │   ├── stats.js                   # Stats dashboard, Hygiene summary cards, SVG charts & 5-daemon controls
│   │   ├── state.js                   # Settings persistence (localStorage) & shared client state
│   │   ├── api.js                     # REST API client wrappers
│   │   ├── image-loader.js            # Two-tier IntersectionObserver scheduler & LIFO prefetching
│   │   ├── grid.js                    # Gallery cards, multi-select, favorite/toast/live/trash badges
│   │   ├── lightbox.js                # Zoom/pan, Live Photo playback, rotation/share/hide/trash tools & metadata drawer
│   │   ├── places.js                  # Leaflet / Google Maps explorer, AI pins, Edit Pin & drawer
│   │   └── settings.js                # 6-tab Settings modal including Cleanup & Privacy and Active Shares manager
│   └── vendor/leaflet/                # Locally vendored Leaflet 1.9.4 assets
└── .gallery_cache/                    # Generated caches, SQLite DB, predicted JSON & 5 daemon PID locks (gitignored)
```

---

## License

MIT
