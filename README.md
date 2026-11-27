# Gallery Server

A self-hosted, modern photo and video gallery designed for Raspberry Pi and Linux servers. Features a zero-build modular ES frontend inspired by Apple Photos and Immich, viewport-prioritized media loading, always-on background AI face recognition, an interactive collapsible timeline, favorites & custom albums, unified search, multi-select batch actions, an explorable Google Maps view, and a 5-tab customizable Settings panel.

---

## Features

### Modern Design System & Navigation
- **Zero-Build Modular Frontend:** Pure HTML, CSS custom properties, and ES modules (`public/js/`) — lightweight with no bundler overhead on Raspberry Pi.
- **Responsive Chrome:**
  - **Desktop:** Collapsible frosted-glass left sidebar (`Photos`, `Timeline`, `People`, `Places`, `Favorites`, `Albums`, `Settings`) with live counts, a compact AI Face Indexer progress card, and library storage stats.
  - **Mobile:** Edge-to-edge floating glassmorphic 6-tab bottom bar with safe-area padding plus a minimal auto-hiding top header on scroll.
- **Themes & Appearance:** Switch between `System`, `Slate Dark`, `AMOLED` pure black, and `Light` themes with 5 accent presets (`Violet`, `Blue`, `Emerald`, `Amber`, `Rose`), toggleable frosted glass blur, reduce-motion mode, shimmer skeleton placeholders, and crisp fade-in decode transitions.

### Media Gallery, Search & Discovery
- **Wide Format Support:**
  - **Photos:** `.jpg`, `.jpeg`, `.png`, `.gif`, `.webp`, `.bmp`, `.heic`, `.heif`, `.avif`, `.dng` — native multi-tile Apple HEIC/HEIF decoding via `libheif` (`heif-thumbnailer` & `heif-dec`) and Sharp conversion for browsers.
  - **Videos:** `.mp4`, `.mov`, `.avi`, `.mkv`, `.webm`, `.m4v` — HTTP `206` Range-request streaming for instant scrubbing, plus single-pass FFmpeg thumbnail/preview extraction and QuickTime ISO-6709 GPS / creation-time parsing.
- **Square & Justified Grids:** Toggle between uniform **Square Crop** and **Justified Aspect Ratio** rows preserving photo aspect ratios, with customizable desktop (`3–8`) and mobile (`2–4`) column counts and grid gap spacing (`Tight`, `Normal`, `Relaxed`).
- **Unified Search & Quick Filters:** Instant search bar (`Cmd/Ctrl + K` shortcut on desktop) filtering across filename, ISO date, month/year name, and named people, combined with **All / Photos / Videos** tabs and **Favorites** / **Geotagged** quick filter pills.
- **"On This Day" Memories Strip:** Collapsible horizontal strip at the top of **Photos** highlighting memories captured on the same month/day in past years (`GET /api/memories/on-this-day`), automatically hidden when none exist or when filtering.
- **Quick Timeline Scrubber:** Floating right-edge scrub track displaying the active month/year pill while scrolling **Photos** or **Timeline**.

### Favorites, Custom Albums & Multi-Select Batch Mode
- **Favorites:** One-click heart button on grid hover, inside the Lightbox, or in batch mode, backed by `is_favorite` in SQLite and a dedicated **Favorites** view.
- **Custom Albums:** Create albums, manage 2×2 preview collage covers (`previewThumbs`), rename albums inline, and add or remove media via `albums` / `album_media` tables in SQLite.
- **Multi-Select Batch Actions:** Enter selection mode from the header button, `Shift + Click` range selection on desktop, or long-press on mobile, using the floating bottom bar to bulk **Favorite**, **Add to Album** (or **Remove** inside an album), **View Selected on Map**, or **Download**.

### Upgraded Lightbox Viewer
- **Zoom, Pan & Backdrop:** `1400px` medium previews (`GET /api/preview/:id`) with neighbor preloading, optional dynamic ambient blurred backdrop (`#lightbox-ambient`), pinch-to-zoom, scroll-wheel zoom, double-click zoom (`2.5×`), and pointer drag panning.
- **Slideshow & Filmstrip:** Play/pause slideshow button with optional Ken Burns pan/zoom animation and configurable interval (`3s`, `5s`, `8s`, `12s`), plus a toggleable bottom thumbnail filmstrip and keyboard/touch navigation (`←`, `→`, `Esc`, `I`).
- **Details Panel & Video Defaults:** Slide-over (desktop) / bottom-sheet (mobile) `ⓘ` metadata drawer kept closed by default on videos so playback controls stay unobstructed, showing capture date, size/duration, resolution, interactive **People** chips, clickable **View on Map** coordinates, direct **Original Download** (`GET /api/download/:id`), plus configurable video defaults (autoplay on open, start muted, loop short clips `< 15s`).

### Viewport-First Loading Efficiency
- **Two-Tier Client Image Scheduler:** Dual `IntersectionObserver`s (`visibleImageObserver` and `nearImageObserver`) prioritize items currently inside the viewport (`?p=high`, `fetchPriority="high"`, LIFO) and abort off-screen prefetch requests during rapid scrolling, with configurable prefetch profiles (`Conservative`, `Balanced`, `Aggressive` capped safely at `<= 8` concurrent requests).
- **Priority Thumbnail Queue & Disconnect Abort:** Server-side worker pool (`MAX_CONCURRENCY = 3`) with LIFO `high` / FIFO `normal` / idle `low` queues, in-flight deduplication, request-close cancellation (`AbortController`), in-memory cache sets (`thumbs`, `previews`, `faces`), atomic temp-file writes, immutable HTTP caching (`max-age=31536000, immutable`), and an idle background thumbnail pre-warmer.
- **Fast SQLite Queries:** WAL mode with `busy_timeout = 5000`, foreign keys enabled, pre-compiled prepared statements, and expression indexes (`COALESCE(date_taken, date_modified)`, `strftime('%Y-%m', ...)`, `strftime('%Y-%m-%d', ...)`).

### Always-On Background AI Face Recognition (`People`)
- **Local ONNX Inference (`onnxruntime-node`):**
  - **SCRFD-500M** (`models/det_500m.onnx`) for EXIF-oriented face & 5-point landmark detection.
  - **MobileFaceNet WebFace600K** (`models/w600k_mbf.onnx`) for 5-point least-squares affine face alignment and 512-dimensional L2-normalized embeddings.
- **Smart Person Clustering:** Incremental face matching combined with periodic **DBSCAN** cosine clustering (`EPSILON = 0.45`) that preserves existing person IDs and user-assigned names across runs.
- **People Tab:** Displays cached `200×200` EXIF-oriented face-crop avatars with distinct photo counts, infinite-scroll person galleries, inline click-to-rename (`PUT /api/people/:id`), and interactive **Merge People** dialog (`POST /api/people/merge`).
- **24/7 Background Daemon:** Runs independently via [src/ai/daemon.js](src/ai/daemon.js) and a lingering `systemd --user` service (`gallery-face-indexer.service`), continuing face indexing and periodic media rescans **even when `server.js` is stopped**. Live progress is shared via SQLite (`ai_worker_state`) and displayed in the sidebar card, top status pill, and Settings modal.

### Expandable / Collapsible `Timeline` View
- **Three Viewing Modes:** Switch between **Month**, **Day**, and **Stream** (continuous date-grouped feed).
- **Interactive Collapse & Expand:** Collapse or expand individual Month groups (**Month** mode) or two-level Month banners and Day groups (**Day** mode); collapsed rows show a 4-thumbnail stack (`previewThumbs`) and item counts, while expanded groups lazy-load grids with `Show more` pagination.
- **Quick Navigation:** One-click **Collapse All / Expand All** toggle and sticky **Year Quick-Jump** pill bar.

### Explorable Google Maps `Places` View
- **Interactive Map Explorer:** Plots geotagged photos and videos with dynamic screen-space zoom clustering, photo-thumbnail pin markers, and cluster count badges.
- **Works Out-of-the-Box (No API Key Required):** Uses locally vendored **Leaflet 1.9.4** (`public/vendor/leaflet/`) with Google Maps **Map**, **Satellite**, and **Terrain** tile layers by default.
- **Optional Official Google Maps JS SDK:** Set `GOOGLE_MAPS_API_KEY` in `.env` to use the official Google Maps JavaScript SDK (with automatic fallback to Google tile layers if unavailable).
- **Location Controls & Subset View:** `Fit All`, `In View`, `Zoom In`, direct `Google Maps ↗` links, **View Selected on Map** multi-select filter, and slide-over / bottom drawer backed by `POST /api/media/batch`.

### Customizable Settings Panel
Accessible from the sidebar or mobile header (`gallery_settings_v3` persisted in `localStorage`, with JSON **Export**, **Import**, and **Reset Defaults**):
- **Appearance:** Theme (`System`, `Slate Dark`, `AMOLED`, `Light`), 5 Accent Color presets, Frosted Glass Blur toggle, Reduce Motion toggle.
- **Gallery & Grid:** Grid Layout (`Square Crop` / `Justified Aspect`), Desktop & Mobile Column sliders, Grid Gap (`Tight` / `Normal` / `Relaxed`), overlay toggles (Video Duration Badges, Favorite Hearts, Hover Captions).
- **Viewer & Playback:** Ambient Blur Backdrop toggle, Bottom Filmstrip toggle, Slideshow Interval (`3s` / `5s` / `8s` / `12s`) & Ken Burns Effect toggle, Video Autoplay / Start Muted / Loop Short Videos (`<15s`).
- **Navigation & Defaults:** Default Startup Tab, Default Timeline Mode (`Month` / `Day` / `Stream`), Default Places Map Layer (`Map` / `Satellite` / `Terrain`).
- **Performance & Server:** Prefetch Profile (`Conservative`, `Balanced`, `Aggressive`), live library & favorite/album counts, manual **Rescan Library**, and **Face Indexer Daemon** `Start` / `Stop` controls with PID & heartbeat readout.

---

## Requirements

- **Node.js** 18+ (Node.js 20 or 22 LTS recommended)
- **FFmpeg** (`ffmpeg` & `ffprobe`) for video metadata, range thumbnails, and previews
- **libheif** CLI tools & plugins for HEIC/HEIF decoding on Debian / Raspberry Pi OS:
  ```bash
  sudo apt-get update && sudo apt-get install -y ffmpeg libheif-examples heif-thumbnailer libheif-plugin-libde265 libheif-plugin-jpegdec libheif-plugin-jpegenc
  ```
- **systemd** (user session with lingering) if installing the always-on background face-indexer service

---

## Quick Start

```bash
# 1. Install Node.js dependencies
npm install

# 2. Configure environment variables
cp .env.example .env
# Edit .env to set MEDIA_PATH, PORT, and optional GOOGLE_MAPS_API_KEY

# 3. Download AI ONNX models (det_500m.onnx + w600k_mbf.onnx)
npm run download-models

# 4. Install & start the always-on background face-indexer service
npm run install-service

# 5. Start the web gallery server
npm start
```

The server listens on port **3001** by default:
- Local: `http://localhost:3001`
- Network: `http://<your-device-ip>:3001`

### NPM Scripts

| Script | Command | Description |
|--------|---------|-------------|
| `npm start` | `node server.js` | Start the Express gallery server, initial background media scan, idle thumbnail pre-warmer, and ensure the face-indexer daemon is running |
| `npm run dev` | `node --watch server.js` | Start server with automatic restart on file edits |
| `npm run scan` | `node -e "..."` | Run a standalone media directory scan and exit |
| `npm run download-models` | `node scripts/download-models.js` | Download `det_500m.onnx` and `w600k_mbf.onnx` into `models/` |
| `npm run face-indexer` | `node src/ai/daemon.js` | Run the persistent background face-indexer daemon in the foreground |
| `npm run install-service` | `node scripts/install-indexer-service.js` | Install, enable, and start `gallery-face-indexer.service` under `systemd --user` with linger enabled |

### Managing the Background Face-Indexer Service

```bash
# Check live service status
systemctl --user status gallery-face-indexer.service

# Stream background indexer logs
journalctl --user -u gallery-face-indexer.service -f

# Restart or stop the background indexer
systemctl --user restart gallery-face-indexer.service
systemctl --user stop gallery-face-indexer.service
```

---

## Configuration

Set environment variables or create a `.env` file in the project root (see [.env.example](.env.example)):

| Variable | Default | Description |
|----------|---------|-------------|
| `MEDIA_PATH` | `/media/pasan/PHOTOS/` | Absolute path to your photo & video library |
| `PORT` | `3001` | HTTP server port |
| `GOOGLE_MAPS_API_KEY` | *(empty)* | Optional Google Maps JavaScript API key; if omitted, uses keyless Google Maps tile layers with Leaflet |

---

## REST API

| Method & Endpoint | Query / Body | Description |
|-------------------|--------------|-------------|
| `GET /api/config` | — | Client configuration (`googleMapsApiKey`) |
| `GET /api/stats` | — | Total photos/videos, size, scan status, people count, location count, favorites count, albums count, and background AI progress |
| `GET /api/media` | `?page=1&limit=60&type=all\|photo\|video&q=...&favorite=1&geotagged=1&personId=...&year=...&month=...` | Paginated media list with unified multi-token search and filter flags |
| `POST /api/media/batch` | `{ "ids": [1, 2, ...] }` | Fetch metadata for up to 500 media IDs in a single query |
| `POST /api/media/favorites/batch` | `{ "ids": [1, 2, ...], "isFavorite": true }` | Bulk set or clear favorite status across selected media items |
| `POST /api/media/:id/favorite` | `{ "isFavorite": true }` *(optional, toggles if omitted)* | Toggle or set favorite status for a single media item |
| `GET /api/media/:id` | — | Single media item metadata including detected `faces` |
| `GET /api/thumb/:id` | `?p=high` | 320px thumbnail JPEG (`?p=high` prioritizes viewport items) |
| `GET /api/preview/:id` | — | 1400px medium preview JPEG |
| `GET /api/full/:id` | — | Full-resolution photo (auto-converts HEIC/HEIF/DNG/AVIF to JPEG) |
| `GET /api/download/:id` | — | Download original unmodified photo or video file (`Content-Disposition: attachment`) |
| `GET /api/video/:id` | `Range` header | Video stream with HTTP `206` partial content range support |
| `POST /api/scan` | — | Trigger a manual background media directory rescan |
| `GET /api/people` | `?page=1&limit=48` | Paginated detected person clusters with face-crop avatars and photo counts |
| `GET /api/people/:id/media` | `?page=1&limit=60` | Paginated media containing a specific person |
| `PUT /api/people/:id` | `{ "name": "Alice" }` | Rename a person cluster (send `null` or empty string to clear) |
| `POST /api/people/merge` | `{ "sourceId": 1, "targetId": 2 }` | Merge two person clusters into one |
| `GET /api/face-crop/:faceId` | — | Cached `200×200` EXIF-oriented face crop JPEG |
| `GET /api/timeline` | `?mode=month\|day\|continuous&period=...&page=1&limit=60` | Period summaries (with `previewThumbs`) or paginated media for a specific month/day/stream |
| `GET /api/locations` | — | Compact GPS coordinates (`id`, `lat`, `lng`, `type`, `date`) for map exploration |
| `GET /api/albums` | — | List all custom albums with cover URLs, 4-thumb previews (`previewThumbs`), and item counts |
| `POST /api/albums` | `{ "name": "...", "description": "...", "mediaIds": [1, 2] }` | Create a custom album and optionally add initial media items |
| `GET /api/albums/:id` | — | Fetch single album details |
| `PUT /api/albums/:id` | `{ "name": "...", "description": "..." }` | Update album name and/or description |
| `DELETE /api/albums/:id` | — | Delete an album (`album_media` rows cascade) |
| `GET /api/albums/:id/media` | `?page=1&limit=60` | Paginated media items inside an album |
| `POST /api/albums/:id/media` | `{ "mediaIds": [1, 2] }` | Add media items to an album |
| `DELETE /api/albums/:id/media` | `{ "mediaIds": [1, 2] }` | Remove media items from an album |
| `GET /api/memories/on-this-day` | `?monthDay=MM-DD` *(optional)* | Highlight groups & items captured on the same calendar day in prior years |
| `GET /api/ai/status` | — | Live status, PID, heartbeat, error count, and progress of the background face-indexer daemon |
| `POST /api/ai/start` | — | Ensure / spawn the detached background face-indexer daemon |
| `POST /api/ai/stop` | — | Send `SIGTERM` to a running face-indexer daemon |

---

## Architecture

```text
Gallery_Server/
├── server.js                          # Express server entry point, initial scan, daemon check & pre-warmer
├── package.json                       # Dependencies and npm scripts
├── .env.example                       # Sample environment configuration
├── scripts/
│   ├── download-models.js             # Downloads det_500m.onnx and w600k_mbf.onnx
│   └── install-indexer-service.js     # Installs systemd --user gallery-face-indexer.service
├── models/                            # Local ONNX models (det_500m.onnx, w600k_mbf.onnx)
├── src/
│   ├── config.js                      # Zero-dependency .env loader and exported runtime config
│   ├── db.js                          # SQLite database (WAL, foreign keys, migrations, prepared queries)
│   ├── heic.js                        # Native libheif decoding helpers (heif-thumbnailer & heif-dec)
│   ├── scanner.js                     # Recursive media scanner, EXIF/GPS & FFprobe video metadata extraction
│   ├── thumbnailer.js                 # Viewport-priority worker queue, Sharp/FFmpeg generators, cache sets & pre-warmer
│   ├── routes/
│   │   └── api.js                     # REST API endpoints (media, favorites, albums, memories, people, places, AI)
│   └── ai/
│       ├── daemon.js                  # Always-on standalone background face-indexing daemon (PID lock + rescan loop)
│       ├── indexer.js                 # Daemon lifecycle coordinator & status reader
│       ├── face-detector.js           # SCRFD-500M detector with letterboxing & distance2bbox decoding
│       ├── face-embedder.js           # MobileFaceNet embedder with 5-point similarity warp
│       └── clustering.js              # Incremental matching + DBSCAN cosine clustering (preserves names)
├── public/
│   ├── index.html                     # Zero-build SPA shell (sidebar, mobile tab bar, views, modals & lightbox)
│   ├── css/
│   │   └── style.css                  # Multi-theme design system (Slate Dark, AMOLED, Light + 5 accent presets)
│   ├── js/
│   │   ├── app.js                     # Navigation, search/filters, memories, timeline, albums, people & scrubber
│   │   ├── state.js                   # Settings persistence (localStorage), theme/grid CSS variables & app state
│   │   ├── api.js                     # REST API client wrappers
│   │   ├── image-loader.js            # Two-tier IntersectionObserver viewport scheduler & prefetch profiles
│   │   ├── grid.js                    # Gallery cards, Shift+Click / long-press multi-select, favorite sync & helpers
│   │   ├── lightbox.js                # Ambient backdrop, zoom/pan, slideshow/Ken Burns, filmstrip & metadata sheet
│   │   ├── places.js                  # Leaflet / Google Maps explorer, zoom clustering & location photo drawer
│   │   └── settings.js                # 5-tab Settings UI, JSON export/import, library rescan & AI daemon controls
│   └── vendor/leaflet/                # Locally vendored Leaflet 1.9.4 assets
│       ├── leaflet.css
│       └── leaflet.js
└── .gallery_cache/                    # Generated caches, SQLite DB & daemon PID lock (gitignored)
    ├── gallery.db
    ├── face-indexer.pid
    ├── thumbs/
    ├── previews/
    ├── full/
    └── faces/
```

---

## License

MIT
