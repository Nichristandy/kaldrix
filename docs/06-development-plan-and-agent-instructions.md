# 06 - Development Plan and Antigravity Instructions

## 1. Instructions for the coding agent

You are implementing Kaldrix from scratch. Treat the other documents in this folder as the source of truth.

### Required working style
1. Inspect the repository before making changes.
2. Present a short implementation plan before each major phase.
3. Implement one phase at a time.
4. Keep the application runnable after each phase.
5. Add tests for security-sensitive and data-processing behavior.
6. Run lint, tests, and production build after each phase.
7. Report files changed, commands run, test results, and known limitations.
8. Do not silently change product decisions. Ask before changing scope or architecture.
9. Do not add unnecessary dependencies or a heavyweight frontend framework.
10. Do not invent successful test results.

### Engineering constraints
- Use JavaScript ES modules unless TypeScript provides a clear benefit.
- Keep frontend and backend boundaries explicit.
- Use parameterized database queries.
- Use migrations.
- Validate all inputs on the server.
- Never trust filenames or archive paths from uploads.
- Never serve private files from a public static directory.
- Keep originals immutable.
- Cache is derived and rebuildable.
- Use bounded processing concurrency.
- Avoid reading complete large files into memory when streaming is possible.
- Do not cache private comic content in the service worker by default.
- Do not add multi-user support to MVP.

## 2. Development phases

### Phase 0 - Project foundation
Deliver:
- Repository structure.
- Root package scripts.
- Vite frontend and Express backend.
- Environment configuration and validation.
- Basic error handling and logging.
- `/health`.
- Dockerfile and local Compose.
- README with local development steps.

Acceptance:
- `npm install` succeeds.
- Development server starts.
- Frontend can call backend health endpoint.
- Docker image builds and runs.

### Phase 1 - Authentication and database
Deliver:
- SQLite database initialization and migrations.
- Owner setup flow, available only before initialization.
- Argon2id password hashing.
- Server-side sessions stored persistently.
- Login/logout/me/status APIs.
- Login rate limiting.
- CSRF protection for state-changing requests.
- Protected frontend routes and APIs.

Acceptance:
- Owner can initialize once, log in, and log out.
- Private APIs reject unauthenticated requests.
- Session persists across application restart when data volume persists.
- Setup endpoint cannot create a second owner after initialization.

### Phase 2 - Library and upload
Deliver:
- Comic metadata model and APIs.
- Responsive library screen.
- Upload UI with progress.
- Streaming upload and size validation.
- SHA-256 duplicate detection.
- Original file storage.
- Processing queue and status display.

Acceptance:
- Valid CBR, CBZ, and PDF uploads are accepted.
- Invalid formats are rejected.
- Original files are retained unchanged.
- Large uploads do not crash the process.

### Phase 3 - Processing and optimization
Deliver:
- Safe archive inspection and extraction.
- Natural page sorting.
- WebP conversion with quality 88 and original dimensions.
- Cover thumbnail generation.
- Processing status and error handling.
- Cache rebuild endpoint.
- Cleanup of temporary job files.

Acceptance:
- CBR and CBZ pages are extracted and ordered correctly.
- PDF is readable through the chosen PDF.js approach.
- Archive traversal attempts are rejected.
- Cache can be deleted and regenerated.
- Original archive hash remains unchanged after processing.
- Compare output quality and size using representative manga and color comic pages.

### Phase 4 - Reader and progress
Deliver:
- Reader screen.
- Page navigation, fit modes, zoom, fullscreen.
- Keyboard and touch controls.
- Progressive page loading.
- Reading progress persistence.

Acceptance:
- Reader does not load all pages at once.
- Page navigation works on desktop and mobile.
- Progress restores correctly across devices.
- Authenticated user can access pages; unauthenticated requests are rejected.

### Phase 5 - PWA and polish
Deliver:
- Manifest and icons.
- Service worker for app shell.
- Installability checks.
- Responsive refinements.
- Loading, empty, error, and offline states.

Acceptance:
- PWA install prompt/installation works where browser supports it.
- Private comic data is not accidentally cached publicly.
- App shell loads from service worker cache.

### Phase 6 - Dokploy deployment
Deliver:
- Production Dockerfile.
- Compose/deployment configuration.
- Persistent volume mapping.
- Environment variable documentation.
- Dokploy deployment guide.
- Backup and restore guide.

Acceptance:
- Clean deployment succeeds.
- HTTPS works on configured domain.
- Data survives redeploy.
- Health check passes.
- Backup restore is tested.

## 3. First task to execute
Start with Phase 0 only.

Before coding:
1. Inspect the current repository and available runtime.
2. Confirm Node.js version and package manager.
3. Propose the exact directory structure and dependency list.
4. Identify any compatibility concerns for CBR extraction on Alpine Linux versus Debian-based Node images.
5. Then implement Phase 0.

Do not start authentication, upload processing, reader, or PWA until Phase 0 is working and verified.

## 4. Definition of done
A phase is done only when:
- Its acceptance criteria pass.
- Automated tests exist for critical logic.
- The application builds.
- The README is updated.
- No secrets or personal comic files are committed.
- The agent reports test evidence and remaining limitations.
