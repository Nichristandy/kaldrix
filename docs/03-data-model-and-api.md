# 03 - Data Model and API Contract

This is the proposed MVP contract. The implementation agent may refine it, but must keep equivalent behavior and update this document if routes or fields change.

## 1. SQLite tables

### `owner`
Single-row owner account.

- `id` TEXT PRIMARY KEY
- `username` TEXT UNIQUE NOT NULL
- `password_hash` TEXT NOT NULL
- `created_at` TEXT NOT NULL
- `updated_at` TEXT NOT NULL
- `password_changed_at` TEXT

No public registration endpoint.

### `sessions`
Server-side session store. Use a compatible maintained session store implementation rather than writing a custom session engine.

### `comics`
- `id` TEXT PRIMARY KEY
- `title` TEXT NOT NULL
- `original_filename` TEXT NOT NULL
- `source_format` TEXT NOT NULL (`cbr`, `cbz`, `pdf`)
- `original_path` TEXT NOT NULL
- `original_size_bytes` INTEGER NOT NULL
- `sha256` TEXT NOT NULL
- `status` TEXT NOT NULL (`uploading`, `queued`, `processing`, `ready`, `failed`)
- `page_count` INTEGER
- `cover_path` TEXT
- `cache_path` TEXT
- `processing_error` TEXT
- `processing_version` TEXT
- `optimization_format` TEXT
- `optimization_quality` INTEGER
- `created_at` TEXT NOT NULL
- `updated_at` TEXT NOT NULL

### `comic_pages`
- `id` INTEGER PRIMARY KEY AUTOINCREMENT
- `comic_id` TEXT NOT NULL REFERENCES comics(id) ON DELETE CASCADE
- `page_number` INTEGER NOT NULL
- `relative_path` TEXT NOT NULL
- `mime_type` TEXT NOT NULL
- `width` INTEGER
- `height` INTEGER
- `size_bytes` INTEGER
- UNIQUE (`comic_id`, `page_number`)

### `reading_progress`
- `comic_id` TEXT PRIMARY KEY REFERENCES comics(id) ON DELETE CASCADE
- `current_page` INTEGER NOT NULL DEFAULT 1
- `updated_at` TEXT NOT NULL

### `app_settings`
- `key` TEXT PRIMARY KEY
- `value` TEXT NOT NULL
- `updated_at` TEXT NOT NULL

Enable SQLite foreign keys. Add indexes for comic title, creation date, status, and progress update time.

## 2. API conventions
- JSON responses for metadata.
- Use consistent error shape:
  `{ "error": { "code": "ERROR_CODE", "message": "Human-readable message" } }`
- All routes except login, initial setup (only before initialization), and health must require authentication.
- Never accept or return arbitrary filesystem paths.
- Validate IDs and pagination inputs.

## 3. Authentication routes

### `GET /api/auth/status`
Returns whether initial setup is complete and whether the current request is authenticated.

### `POST /api/auth/setup`
Available only if no owner exists. Creates the single owner account. Must be disabled permanently after successful setup.
Request:
```json
{ "username": "owner", "password": "strong-password" }
```

### `POST /api/auth/login`
Request:
```json
{ "username": "owner", "password": "strong-password" }
```
On success, create/regenerate server-side session and set secure session cookie.

### `POST /api/auth/logout`
Destroy current session and clear cookie.

### `GET /api/auth/me`
Return minimal owner identity, never password data.

## 4. Library routes

### `GET /api/comics`
Optional query parameters:
- `q`: title search
- `status`: processing status
- `sort`: `title`, `createdAt`, `lastRead`
- `order`: `asc` or `desc`
- `page`, `limit`: pagination

### `POST /api/comics`
Multipart upload. Field name: `file`.
Returns comic ID and initial status. Use streaming upload and enforce configured size limit.

### `GET /api/comics/:comicId`
Return comic metadata and processing status.

### `DELETE /api/comics/:comicId`
Delete database metadata, original, cache, thumbnail, and progress. Require confirmation in UI. Ensure filesystem deletion is constrained to the configured storage root.

### `POST /api/comics/:comicId/rebuild-cache`
Queue cache rebuild from original. Do not delete the original.

### `GET /api/comics/:comicId/pages/:pageNumber`
Return one optimized page image after checking session and page ownership.

### `GET /api/comics/:comicId/cover`
Return the generated cover image after authentication.

### `GET /api/comics/:comicId/original`
Optional download endpoint. Must be authenticated. Do not expose originals through static file serving.

## 5. Reading progress routes

### `GET /api/comics/:comicId/progress`
Return current page and updated timestamp.

### `PUT /api/comics/:comicId/progress`
Request:
```json
{ "currentPage": 12 }
```
Validate page number against comic page count. Debounce writes in the frontend.

## 6. Settings routes
- `GET /api/settings`
- `PUT /api/settings/optimization`

Initial optimization settings:
```json
{
  "format": "webp",
  "quality": 88,
  "preserveDimensions": true
}
```

Only allow supported values. Settings apply to future processing and explicit cache rebuilds. They must not alter original uploads.

## 7. Health route
### `GET /health`
Return a minimal status such as:
```json
{ "status": "ok" }
```
Do not reveal database paths, environment variables, or internal diagnostics.

## 8. Implementation notes (Phase 1)
- `owner.id` is the fixed value `owner` with a CHECK constraint, enforcing a single owner row. `sessions` columns: `sid`, `sess` (JSON), `expires_at` (epoch ms).
- `POST /api/auth/setup` also signs the owner in. Setup/login/status responses include `csrfToken` (status only when authenticated); authenticated state-changing requests must send it as `X-CSRF-Token`. Cross-origin `Origin` headers are rejected.
- Any `/api` route other than `/api/auth/*` returns `401 UNAUTHENTICATED` when not signed in, including unknown routes.
- Password policy: at least 12 characters. Added env var `COOKIE_SECURE` (default true in production).

## 9. Implementation notes (Phase 2)
- `GET /api/comics` also accepts `format` (`cbr`, `cbz`, `pdf`) and returns `{ items, page, limit, total, limits }`. `limits` carries `maxUploadBytes` and accepted extensions for the client.
- `POST /api/comics` rejects: unsupported extension or content (415 `UNSUPPORTED_TYPE` / `INVALID_FILE`), oversize (413 `FILE_TOO_LARGE`), exact duplicate (409 `DUPLICATE_COMIC`, `details.existingId`), non-multipart (415), missing file (400).
- `comics.original_path` is relative to `STORAGE_DIR` (`originals/<id>.<ext>`). Partial uploads live in `originals/.tmp` (same volume, so the final move is an atomic rename) and are purged on startup.
- `reading_progress` is created in migration 002 so the library can show last-read info; its routes are described in section 10. `comic_pages` arrived with Phase 3.
- Node's request timeout is disabled so large uploads on slow links can finish; the upload route is only reachable after authentication.

## 10. Implementation notes (Phase 3)
- Migration 003 adds `comic_pages` (`relative_path` is relative to `STORAGE_DIR`, e.g. `cache/<comicId>/00001.webp`). PDFs have no page rows; the reader uses PDF.js on `/original`.
- `POST /api/comics/:id/rebuild-cache` returns 202 and queues a comic that is `ready` or `failed`; 409 `BUSY` otherwise. It replaces the cache atomically and never touches the original.
- `GET /api/comics/:id/cover` (404 until a cover exists) and `GET /api/comics/:id/original` (inline for PDF, attachment otherwise; `Content-Security-Policy: sandbox`; Range supported).
- Comic DTO gains `hasCover`. Processing failures expose a short, safe `processingError`; details go to the server log.
- New env vars: `ARCHIVE_MAX_ENTRIES`, `ARCHIVE_MAX_UNCOMPRESSED_MB`, `ARCHIVE_MAX_PAGE_MB`. `PRESERVE_IMAGE_DIMENSIONS=false` is rejected at startup until resizing exists.
- Each storage directory is a separate Docker volume and `rename()` cannot cross volumes, so temp files live on the destination volume (`originals/.tmp`, `cache/.tmp`, hidden staging files in `thumbnails/`).

## 10. Implementation notes (Phase 4)
- `GET /api/comics/:comicId/pages/:pageNumber` serves the cached WebP/original-format page with its stored `Content-Type`, `Cache-Control: private, max-age=86400` and an ETag. The client appends `?v=<comic.updatedAt>` so a rebuilt cache never serves stale pages. `pageNumber` must be a plain positive integer within `1..pageCount` (otherwise 404). A comic that is not `ready` returns 409 `NOT_READY`. PDFs have no page rows: they return 404 and the reader streams `/original` with PDF.js instead.
- `GET /api/comics/:comicId/progress` returns `{ currentPage, updatedAt }`; with no saved progress it returns `{ currentPage: 1, updatedAt: null }`.
- `PUT /api/comics/:comicId/progress` accepts `{ currentPage }` (integer, `1..pageCount`; else 400 `VALIDATION_ERROR`; 409 `NOT_READY` before processing). It upserts, last write wins, and requires the CSRF token. Progress is deleted with its comic (FK cascade).
- Client routes: `/read/<comic uuid>` (the route guard still applies). The reader keeps at most about 4 page images in memory (1 behind, 2 ahead; 1 ahead on small screens or Save-Data) and aborts requests that leave the window. Progress is saved after 800 ms of no page change and flushed when the tab is hidden, the page closes, or the reader is left (`fetch` with `keepalive`).
