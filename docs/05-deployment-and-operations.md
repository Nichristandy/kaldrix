# 05 - Deployment and Operations

## 1. Deployment target
Deploy Kaldrix as a Dockerized Node.js application using Dokploy. Route a subdomain through Dokploy's reverse proxy and enable HTTPS.

Suggested domain: `comic.architectonic.my.id` (confirm DNS before deployment).

## 2. Container requirements
- Node.js LTS base image.
- Install production dependencies only.
- Run as a non-root user where practical.
- Expose the application port internally (suggested: 3000).
- Bind to `0.0.0.0`.
- Provide `/health` health check.
- Handle SIGTERM gracefully.
- Do not store persistent user data only inside the container writable layer.

## 3. Persistent storage
Mount persistent volumes or Dokploy persistent directories:

- `/app/data` for SQLite database and sessions.
- `/app/storage/originals` for source uploads.
- `/app/storage/cache` for extracted and optimized pages.
- `/app/storage/thumbnails` for covers.

Cache is regenerable, but keeping it persistent avoids unnecessary reprocessing after redeployments.

## 4. Environment variables
Provide `.env.example` with documented variables. Suggested:

```env
NODE_ENV=production
PORT=3000
HOST=0.0.0.0
APP_BASE_URL=https://comic.example.com
SESSION_SECRET=replace-with-long-random-secret
DATA_DIR=/app/data
STORAGE_DIR=/app/storage
MAX_UPLOAD_SIZE_MB=500
IMAGE_FORMAT=webp
IMAGE_QUALITY=88
PRESERVE_IMAGE_DIMENSIONS=true
PROCESSING_CONCURRENCY=1
```

Do not commit real secrets. Generate `SESSION_SECRET` securely. The initial owner account should be created through a one-time setup screen or CLI bootstrap, not a permanent default password.

## 5. Docker Compose baseline
This is a starting point. The final Compose file must match the actual Dockerfile and application port.

```yaml
services:
  kaldrix:
    build:
      context: .
      dockerfile: Dockerfile
    restart: unless-stopped
    environment:
      NODE_ENV: production
      PORT: 3000
      HOST: 0.0.0.0
      DATA_DIR: /app/data
      STORAGE_DIR: /app/storage
      SESSION_SECRET: ${SESSION_SECRET}
      MAX_UPLOAD_SIZE_MB: ${MAX_UPLOAD_SIZE_MB:-500}
      IMAGE_FORMAT: ${IMAGE_FORMAT:-webp}
      IMAGE_QUALITY: ${IMAGE_QUALITY:-88}
      PRESERVE_IMAGE_DIMENSIONS: ${PRESERVE_IMAGE_DIMENSIONS:-true}
      PROCESSING_CONCURRENCY: ${PROCESSING_CONCURRENCY:-1}
    volumes:
      - kaldrix_data:/app/data
      - kaldrix_originals:/app/storage/originals
      - kaldrix_cache:/app/storage/cache
      - kaldrix_thumbnails:/app/storage/thumbnails
    expose:
      - "3000"

volumes:
  kaldrix_data:
  kaldrix_originals:
  kaldrix_cache:
  kaldrix_thumbnails:
```

Do not deploy until the app is implemented and tested. Configure the Dokploy domain to route to the internal application port.

## 6. Backup policy
Back up:
- SQLite database.
- Original uploads.

Cache and thumbnails can be regenerated, but backing them up can reduce recovery time.

Use SQLite's online backup mechanism or stop the app before copying the database. Do not rely on copying a live SQLite file without a safe backup method.

## 7. Monitoring and maintenance
- Monitor container health and logs.
- Monitor disk usage.
- Set a reasonable upload limit.
- Keep processing concurrency low on the target VPS.
- Test restoration from backup.
- Keep Node.js and dependencies patched.
- Never expose SQLite, storage directories, or internal ports directly to the public internet.

## 8. Implementation notes (Phase 6)
- The step-by-step Dokploy guide, environment table, backup and restore procedures live in
  [07-dokploy-deployment-guide.md](07-dokploy-deployment-guide.md).
- Added since the baseline above: `COOKIE_SECURE`, `TRUST_PROXY`, `ARCHIVE_*` variables; a fifth volume
  `kaldrix_backups` mounted at `/app/backup`; `docker-compose.yml` uses `expose` (no host port) and
  `docker-compose.override.yml` publishes `127.0.0.1:3000` for local testing only.
- Backup: `node server/src/cli/backup.js` (SQLite online backup + incremental copy of originals). Restore:
  `node server/src/cli/restore.js` (verifies SHA-256 of originals, clears sessions, queues rebuilds). Both are
  also available as `npm run backup` and `npm run restore`.
