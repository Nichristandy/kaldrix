# 02 - Technical Architecture

## 1. Recommended stack
Keep the stack intentionally small.

- Runtime: Node.js LTS
- Backend: Express
- Frontend: Vite + Vanilla JavaScript (ES modules)
- Database: SQLite
- Database access: a maintained SQLite library/ORM selected by the implementation agent; keep migrations explicit
- Password hashing: Argon2id
- Sessions: server-side sessions stored in SQLite
- Image processing: Sharp
- CBR extraction: a maintained RAR extraction library compatible with the deployment environment
- CBZ extraction: a maintained ZIP library
- PDF rendering: PDF.js in the browser for MVP, or server-side rasterization only if required by implementation constraints
- PWA: Web App Manifest + Service Worker
- Deployment: Docker + Dokploy

Do not add React/Next.js unless a concrete requirement justifies the added complexity.

## 2. High-level architecture

```text
Phone / Tablet / Desktop
        |
      HTTPS
        |
 Dokploy / Reverse Proxy
        |
   Node.js + Express
     |       |       |
  Auth    Library  Processing Queue
     |       |       |
   SQLite  Metadata  Original + Cache Storage
```

## 3. Suggested repository structure

```text
kaldrix/
├── client/
│   ├── public/
│   │   ├── icons/
│   │   ├── manifest.webmanifest
│   │   └── service-worker.js
│   └── src/
│       ├── components/
│       ├── pages/
│       ├── services/
│       ├── styles/
│       ├── utils/
│       └── main.js
├── server/
│   └── src/
│       ├── config/
│       ├── middleware/
│       ├── auth/
│       ├── comics/
│       ├── reader/
│       ├── processing/
│       ├── jobs/
│       ├── database/
│       ├── routes/
│       ├── utils/
│       └── app.js
├── storage/                 # Runtime mount, not committed
│   ├── originals/
│   ├── cache/
│   └── thumbnails/
├── data/                    # Runtime mount, not committed
│   └── kaldrix.sqlite
├── tests/
├── .env.example
├── .dockerignore
├── Dockerfile
├── docker-compose.yml
├── package.json
└── README.md
```

The implementation may adjust file names, but keep clear boundaries between frontend, API, authentication, processing, and storage.

## 4. Storage model
Use separate persistent paths:

- `/app/data`: SQLite database and session data.
- `/app/storage/originals`: immutable uploaded source archives/PDFs.
- `/app/storage/cache`: extracted and optimized reader pages.
- `/app/storage/thumbnails`: generated cover images.

Originals are source-of-truth. Cache and thumbnails are derived data and can be regenerated.

Use opaque internal comic IDs for paths. Never use user-supplied filenames as filesystem paths.

## 5. Upload and processing pipeline
1. Authenticate request.
2. Stream upload to a temporary file under a controlled temp directory.
3. Enforce configured upload size limit.
4. Validate extension and file signature.
5. Calculate SHA-256.
6. Create a database record with `processing` status.
7. Move the original to its final opaque-ID path.
8. Enqueue processing job.
9. Inspect archive entries before extraction.
10. Reject absolute paths, `..` traversal, symlinks, suspicious entry counts, and unreasonable uncompressed sizes.
11. Extract supported image files into a temporary job directory.
12. Sort pages using natural numeric ordering.
13. Convert eligible raster images to WebP using Sharp, preserving original pixel dimensions by default.
14. Generate a thumbnail from a suitable cover page.
15. Atomically move completed output into the comic cache directory.
16. Update status to `ready` and persist page metadata.
17. On failure, mark status `failed`, retain the original, and clean temporary files.

Use a queue with concurrency 1 by default on a 2-vCPU / 4-GB RAM VPS. Make concurrency configurable. Avoid processing multiple large archives simultaneously.

## 6. Image optimization policy
Initial default:
- Output format: WebP
- Quality: 88
- Preserve source dimensions. No default resize.
- Strip unnecessary metadata.
- Do not upscale images.
- Keep original archive unchanged.

Important:
- Quality 88 is a starting point, not a universal optimum.
- For line art and black-and-white manga, compare WebP lossy and lossless on representative pages. Lossless may be larger.
- For color comics, WebP lossy quality 85-90 is a reasonable starting range.
- Store the selected output settings and processing version in database metadata.
- Cache regeneration must be possible when settings or processing implementation changes.
- If a source page is already an efficient format or conversion would reduce quality excessively, the processing service may preserve the source page format.
- Never claim a guaranteed compression ratio. Actual results depend on image content.

## 7. Reader delivery
- Serve pages through authenticated endpoints.
- Use page index and comic ID, not filesystem paths, in URLs.
- Support HTTP caching with private cache directives and ETags where appropriate.
- Use progressive loading: current page first, then nearby pages.
- Avoid preloading many high-resolution pages on mobile.
- Do not expose original files through a public static directory.

## 8. Security
- Argon2id password hashing.
- Server-side sessions with persistent SQLite store.
- Cookies: HttpOnly, Secure in production, SameSite=Lax or stricter where compatible.
- Regenerate session ID after login.
- Rate-limit login attempts.
- CSRF protection for state-changing authenticated requests.
- Validate all request parameters and file metadata.
- Restrict CORS to same-origin unless there is a documented reason.
- Protect every private API and file endpoint.
- Use secure headers.
- Do not commit `.env`, database files, originals, cache, or secrets.
- First-run account setup must not remain publicly available after initialization.

## 9. Operational behavior
- `/health` returns minimal health status without exposing secrets.
- Graceful shutdown stops accepting new jobs and safely handles current work.
- Failed jobs retain original files for retry.
- Cache rebuild does not delete the original.
- Use atomic file operations where practical.

## 10. Implementation decisions (Phase 3)
- CBZ: `yauzl` (central directory is read and validated before any extraction). CBR: `node-unrar-js` (official unrar compiled to WASM; no system binary, works on Debian and Alpine). PDF: `pdfjs-dist` on the server only for validation and page count; rendering is in the browser.
- Image policy details: see README "Processing". Quality 88 / lossless comparison must still be done on real pages with `tools/compare-quality.js`. On synthetic clean line art, lossless WebP was smaller than lossy q88, which is the case the policy above warns about.
