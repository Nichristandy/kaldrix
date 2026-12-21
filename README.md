# Kaldrix

Private, self-hosted comic library for one owner (CBR/CBZ/PDF) with a responsive PWA reader.
Specifications live in `docs/` and are the source of truth.

**Status:** Phase 6 (Dokploy deployment, backup and restore) implemented and tested locally. A real deployment on your server is the remaining check: see the go-live checklist in `docs/07-dokploy-deployment-guide.md`.

## Requirements
- Node.js >= 22.12 (developed on 26.x; Docker image uses Node 24 on Debian bookworm-slim)
- npm
- Docker (optional, for the container)

## Local development
```bash
npm install
cp .env.example .env     # then adjust; NODE_ENV=development for local work
npm run dev              # API on :3000, Vite on :5173 (proxies /api and /health)
```
Open http://localhost:5173 — it should show "Server status: OK".

For local dev set `NODE_ENV=development` in `.env` (the example file targets production).

## Scripts
| Script | Purpose |
|---|---|
| `npm run dev` | Server (watch) + Vite dev server |
| `npm run build` | Production client build to `client/dist` |
| `npm start` | Run the server (serves `client/dist` if built) |
| `npm run lint` | ESLint |
| `npm test` | Vitest |

## Docker
```bash
SESSION_SECRET=$(node -e "console.log(require('crypto').randomBytes(48).toString('hex'))") docker compose up --build
curl http://127.0.0.1:3000/health
```
Persistent paths: `/app/data`, `/app/storage/{originals,cache,thumbnails}` (named volumes in Compose).

## Authentication (Phase 1)
- First visit shows a one-time "Create your account" screen. After the owner exists, `POST /api/auth/setup` returns 409 permanently.
  **Open the URL and create the account right after deploying**, before anyone else can reach it.
- Password: min 12 characters, hashed with Argon2id. Sessions are stored in SQLite (`kaldrix.sqlite` in `DATA_DIR`) and survive restarts.
- Cookie `kaldrix.sid`: HttpOnly, SameSite=Lax, Secure in production. Behind plain HTTP (local Docker test) set `COOKIE_SECURE=false`.
- State-changing authenticated requests need the `X-CSRF-Token` header (returned by login/setup/status) and a same-origin `Origin`.
- Login/setup are rate limited (10 attempts / 15 min per IP).
- Migrations live in `server/src/database/migrations/` and run on startup.

## Library and upload (Phase 2)
- `GET /api/comics` (search `q`, `status`, `format`, `sort`, `order`, `page`, `limit`), `GET /api/comics/:id`, `POST /api/comics` (multipart field `file`).
- Uploads are streamed with busboy to `STORAGE_DIR/originals/.tmp`, hashed (SHA-256) and size-limited on the fly, then moved atomically to `originals/<uuid>.<ext>`. The uploaded filename is display-only.
- Format is detected from file content (ZIP, RAR4/RAR5, PDF). A mislabeled file (e.g. RAR named `.cbz`) is stored under its real format.
- Exact duplicates (same SHA-256) are rejected with `409 DUPLICATE_COMIC`.
- New comics are `queued`, then processed in the background by a bounded queue (`PROCESSING_CONCURRENCY`, default 1).
- Not yet implemented (later phases): delete, page endpoint, reader.

## Processing (Phase 3)
- **CBZ** (yauzl) and **CBR** (node-unrar-js, WASM) are inspected before extraction. The whole archive is rejected for path traversal (`..`, absolute, drive letters, backslash tricks), symbolic links, password protection, duplicate names, or when limits are exceeded (`ARCHIVE_MAX_ENTRIES`, `ARCHIVE_MAX_UNCOMPRESSED_MB`, `ARCHIVE_MAX_PAGE_MB`). Archive entry names are never used as file paths: pages are written under generated names.
- Pages are sorted naturally (`2` before `10`, across folders); non-images, `__MACOSX` and dotfiles are ignored.
- Each page becomes WebP (quality 88, original pixel dimensions, EXIF orientation applied, metadata stripped). The source page is kept instead when it is already WebP, when a side exceeds WebP's 16383 px limit (very tall strips), or when WebP would be larger. TIFF becomes WebP (or PNG if too large).
- Output goes to `cache/<id>/00001.webp…`; the cover to `thumbnails/<id>.webp` (max 400 px wide). Work happens in per-job temp dirs and is moved into place atomically; a failed rebuild keeps the previous cache.
- **PDF** is rendered in the browser with PDF.js (see Reader below). The server only validates it and reads the page count (pdfjs-dist); PDFs have no cover image yet.
- Failed comics keep their original. Retry or rebuild with `POST /api/comics/:id/rebuild-cache` (the library shows "Retry processing" on failed cards).
- `GET /api/comics/:id/cover` and `GET /api/comics/:id/original` (authenticated, supports Range requests).
- Compare WebP settings on your own pages: `node tools/compare-quality.js <folder-of-pages>` (sizes and PSNR for several qualities and lossless).

## Notes
- Debian-based Node image chosen over Alpine: Sharp and RAR extraction (Phase 3) target glibc.

## Reader (Phase 4)
- Open a ready comic from the library (`/read/<id>`). It resumes at the last saved page, on any signed-in device.
- Keyboard: arrows / PageUp / PageDown, Home / End, `+` `-` `0` zoom, `f` fullscreen. Touch: swipe to turn pages, pinch to zoom, tap to hide the bars. Mouse: Ctrl+wheel or double-click to zoom, drag to pan. Fit width or fit page (remembered per browser).
- Only the current page and its neighbours are loaded; PDFs render one page at a time with PDF.js (loaded only when a PDF is opened).
- Progress is saved shortly after each page turn and when you leave; a small "Progress not saved" note shows if the server is unreachable.

## Install as an app (Phase 5)
- Production builds are installable (Chrome/Edge: install icon in the address bar; Android: "Install app"; iOS: Share > Add to Home Screen). Browsers only offer this on HTTPS or on `localhost`.
- The service worker caches only the app shell. Comic data, covers and pages are never stored by it, so nothing private stays on the device after you log out.
- Offline, the app opens and says a connection is needed; reading comics offline is not part of the MVP.
- After a new deploy, an "update available" banner offers a one-click refresh.
- `npm run dev` does not register the service worker. To try it, use `npm run build` then `npm start`.

## Deploy, backup, restore (Phase 6)
- Full guide: [docs/07-dokploy-deployment-guide.md](docs/07-dokploy-deployment-guide.md) (Dokploy setup, environment table, HTTPS/proxy notes, go-live checklist).
- `SESSION_SECRET` must be generated per deployment and kept out of the repository. The app refuses placeholder or previously published values in production.
- Backup (safe while running): `npm run backup -- --out <folder>`. Restore into stopped/empty storage: `npm run restore -- --from <folder> --force`. In Docker use `node server/src/cli/backup.js --out /app/backup` inside the container.
- Local container test: `docker compose up --build` (publishes 127.0.0.1:3000 through `docker-compose.override.yml`; set `SESSION_SECRET` and `COOKIE_SECURE=false`).
