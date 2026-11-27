# Gallery Server

A self-hosted, mobile-first photo and video gallery designed for Raspberry Pi and Linux servers. Features viewport-prioritized media loading, always-on background AI face recognition, an interactive collapsible timeline, and an explorable Google Maps view.

---

## Features

### Media Gallery & Streaming
- **Wide Format Support**
  - **Photos:** `.jpg`, `.jpeg`, `.png`, `.gif`, `.webp`, `.bmp`, `.heic`, `.heif`, `.avif`, `.dng` — native multi-tile Apple HEIC/HEIF decoding via `libheif` (`heif-thumbnailer` & `heif-dec`) and Sharp conversion for browsers.
  - **Videos:** `.mp4`, `.mov`, `.avi`, `.mkv`, `.webm`, `.m4v` — HTTP `206` Range-request streaming for instant scrubbing, plus single-pass FFmpeg thumbnail/preview extraction and QuickTime ISO-6709 GPS / creation-time parsing.
- **Filter Tabs & Infinite Scroll:** Switch between **All**, **Photos**, and **Videos** with smooth pagination.
- **Responsive Lightbox Viewer:**
  - `1400px` medium previews (`GET /api/preview/:id`) with neighbor preloading and touch-swipe / keyboard navigation (`←`, `→`, `Esc`, `I`).
  - Toggleable `ⓘ` metadata sheet (kept closed by default on videos so playback controls are never obstructed) displaying filename, capture date, file size/duration, dimensions, clickable **View on Map** GPS jump link, and detected **People** chips.

### Viewport-First Loading Efficiency
- **Two-Tier Client Image Scheduler:** Uses dual `IntersectionObserver`s (`visibleImageObserver` and `nearImageObserver`, max 8 concurrent requests) to load items currently in the viewing window first (`?p=high`, `fetchPriority="high"`, LIFO) and preempt off-screen prefetch requests when the user scrolls quickly.
- **Priority Thumbnail Queue & Disconnect Abort:** Server-side worker pool (`MAX_CONCURRENCY = 3`) with LIFO `high` / FIFO `normal` / idle `low` queues, in-flight deduplication, request-close cancellation (`AbortController`), in-memory cache sets (`thumbs`, `previews`, `faces`), atomic temp-file writes, immutable HTTP caching (`max-age=31536000, immutable`), and an idle background thumbnail pre-warmer.
- **Fast SQLite Queries:** WAL mode with `busy_timeout = 5000`, pre-compiled prepared statements, and expression indexes (`COALESCE(date_taken, date_modified)`, `strftime('%Y-%m', ...)`, `strftime('%Y-%m-%d', ...)`).

### Always-On Background AI Face Recognition (`People`)
- **Local ONNX Inference (`onnxruntime-node`):**
  - **SCRFD-500M** (`models/det_500m.onnx`) for EXIF-oriented face & 5-point landmark detection.
  - **MobileFaceNet WebFace600K** (`models/w600k_mbf.onnx`) for 5-point least-squares affine face alignment and 512-dimensional L2-normalized embeddings.
- **Smart Person Clustering:** Incremental face matching combined with periodic **DBSCAN** cosine clustering (`EPSILON = 0.45`) that preserves existing person IDs and user-assigned names across runs.
- **People Tab:** Displays cached `200×200` EXIF-oriented face-crop avatars with distinct photo counts, infinite-scroll person galleries, inline click-to-rename (`PUT /api/people/:id`), and cluster merging (`POST /api/people/merge`).
- **24/7 Background Daemon:** Runs independently via [src/ai/daemon.js](src/ai/daemon.js) and a lingering `systemd --user` service (`gallery-face-indexer.service`), continuing face indexing and periodic media rescans **even when `server.js` is stopped**. Live indexing progress is shared via SQLite (`ai_worker_state`) and shown in the app header progress bar and status pill.

### Expandable / Collapsible `Timeline` View
- **Three Viewing Modes:** Switch between **Month**, **Day**, and **Stream** (continuous date-grouped feed).
- **Interactive Collapse & Expand:**
  - Collapse or expand individual Month groups (**Month** mode) or two-level Month banners and Day groups (**Day** mode).
  - Collapsed rows display a 4-thumbnail preview stack (`previewThumbs`) and photo/video counts; expanded groups lazy-load responsive photo grids with `Show more` pagination.
- **Quick Navigation:** One-click **Collapse All / Expand All** toggle and sticky **Year Quick-Jump** pill bar.

### Explorable Google Maps `Places` View
- **Interactive Map Explorer:** Plots every geotagged photo and video across the globe with dynamic screen-space zoom clustering, photo-thumbnail pin markers, and cluster count badges.
- **Works Out-of-the-Box (No API Key Required):** Uses locally vendored **Leaflet 1.9.4** (`public/vendor/leaflet/`) with Google Maps **Map**, **Satellite**, and **Terrain** tile layers by default.
- **Optional Official Google Maps JS SDK:** Set `GOOGLE_MAPS_API_KEY` in `.env` to use the official Google Maps JavaScript SDK (with automatic fallback to Google tile layers if unavailable).
- **Location Controls & Drawer:** `Fit All` bounds button, `In View` viewport browser, `Zoom In`, direct `Google Maps ↗` links, and a slide-up / side photo drawer backed by `POST /api/media/batch`.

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
| `GET /api/stats` | — | Total photos/videos, size, scan status, people count, location count, and background AI progress |
| `GET /api/media` | `?page=1&limit=60&type=all\|photo\|video` | Paginated media list sorted newest first |
| `POST /api/media/batch` | `{ "ids": [1, 2, ...] }` | Fetch metadata for up to 500 media IDs in a single query |
| `GET /api/media/:id` | — | Single media item metadata including detected `faces` |
| `GET /api/thumb/:id` | `?p=high` | 320px thumbnail JPEG (`?p=high` prioritizes viewport items) |
| `GET /api/preview/:id` | — | 1400px medium preview JPEG |
| `GET /api/full/:id` | — | Full-resolution photo (auto-converts HEIC/HEIF/DNG/AVIF to JPEG) |
| `GET /api/video/:id` | `Range` header | Video stream with HTTP `206` partial content range support |
| `POST /api/scan` | — | Trigger a manual background media directory rescan |
| `GET /api/people` | — | List all detected person clusters with face-crop avatars and photo counts |
| `GET /api/people/:id/media` | `?page=1&limit=60` | Paginated media containing a specific person |
| `PUT /api/people/:id` | `{ "name": "Alice" }` | Rename a person cluster (send `null` or empty string to clear) |
| `POST /api/people/merge` | `{ "sourceId": 1, "targetId": 2 }` | Merge two person clusters into one |
| `GET /api/face-crop/:faceId` | — | Cached `200×200` EXIF-oriented face crop JPEG |
| `GET /api/timeline` | `?mode=month\|day\|continuous&period=...&page=1&limit=60` | Period summaries (with `previewThumbs`) or paginated media for a specific month/day/stream |
| `GET /api/locations` | — | Compact GPS coordinates (`id`, `lat`, `lng`, `type`, `date`) for map exploration |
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
│   ├── db.js                          # SQLite database (WAL, busy_timeout, expression indexes, prepared queries)
│   ├── heic.js                        # Native libheif decoding helpers (heif-thumbnailer & heif-dec)
│   ├── scanner.js                     # Recursive media scanner, EXIF/GPS & FFprobe video metadata extraction
│   ├── thumbnailer.js                 # Viewport-priority worker queue, Sharp/FFmpeg generators, cache sets & pre-warmer
│   ├── routes/
│   │   └── api.js                     # REST API endpoints
│   └── ai/
│       ├── daemon.js                  # Always-on standalone background face-indexing daemon (PID lock + rescan loop)
│       ├── indexer.js                 # Daemon lifecycle coordinator & status reader
│       ├── face-detector.js           # SCRFD-500M detector with letterboxing & distance2bbox decoding
│       ├── face-embedder.js           # MobileFaceNet embedder with 5-point similarity warp
│       └── clustering.js              # Incremental matching + DBSCAN cosine clustering (preserves names)
├── public/
│   ├── index.html                     # Mobile-first SPA shell (Photos, People, Timeline, Places, Lightbox)
│   ├── css/style.css                  # Dark-mode responsive design system
│   ├── js/app.js                      # Viewport-priority scheduler, collapsible Timeline, Google Maps Places & Lightbox
│   ├── vendor/leaflet/                # Locally vendored Leaflet 1.9.4 assets
│   │   ├── leaflet.css
│   │   └── leaflet.js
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
