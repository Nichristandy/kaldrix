# 07 - Dokploy deployment, backup and restore guide

Everything here was written against this repository's `docker-compose.yml` and tested locally with Docker
(clean deploy, redeploy, backup while running, full restore into empty volumes). **What could not be tested
from a development machine** is marked *(verify on your server)*: the Dokploy screens, Let's Encrypt, and your DNS.

## 1. Before you start
- A VPS with Dokploy installed and a domain you control (suggested in doc 05: `comic.architectonic.my.id`).
- DNS: an **A record** for the subdomain pointing at the VPS IP, created and propagated *before* adding the domain.
- The repository on GitHub (private is fine) connected to Dokploy.
- A fresh secret for this deployment (never reuse one from a file in the repo):
  ```powershell
  node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"
  ```

## 2. Environment variables
Set these in the Dokploy **Environment** tab of the Compose service. Dokploy writes them to a `.env` file and
`docker-compose.yml` reads them through `${VAR}` substitution.

| Variable | Required | Default | Notes |
|---|---|---|---|
| `SESSION_SECRET` | **yes** | - | At least 32 random characters. The app refuses to start with a short value, the `change-me…` placeholder, or a value that was ever published in this repository. Changing it signs everyone out. |
| `COOKIE_SECURE` | no | `true` | Keep `true` in production (needs HTTPS). `false` is only for plain-HTTP local tests. |
| `TRUST_PROXY` | no | `1` | Proxy hops whose `X-Forwarded-*` headers are trusted. Dokploy's Traefik = `1`. Put Cloudflare in front of Traefik = `2`. See section 6. |
| `MAX_UPLOAD_SIZE_MB` | no | `500` | Per-file upload limit. |
| `IMAGE_FORMAT` / `IMAGE_QUALITY` | no | `webp` / `88` | Page optimization. |
| `PRESERVE_IMAGE_DIMENSIONS` | no | `true` | Must stay `true` for now. |
| `PROCESSING_CONCURRENCY` | no | `1` | Keep low on a small VPS (each job decodes large images). |
| `ARCHIVE_MAX_ENTRIES` / `ARCHIVE_MAX_UNCOMPRESSED_MB` / `ARCHIVE_MAX_PAGE_MB` | no | `20000` / `4096` / `128` | Archive safety limits (zip-bomb protection). |

`NODE_ENV`, `PORT`, `HOST`, `DATA_DIR` and `STORAGE_DIR` are fixed by the compose file and image.

## 3. Deploy
1. In Dokploy create a **Compose** service from the GitHub repository; Build type: Docker Compose, compose file
   `./docker-compose.yml`. *(verify on your server: field names)*
2. Add the environment variables above.
3. **Domains** tab > Add Domain: host = your subdomain, **container port `3000`**, HTTPS on (Let's Encrypt).
   Dokploy then adds its Traefik labels and network to the service itself, so the compose file has no labels and
   no host port (`expose: 3000` only). *(verify on your server)*
4. Deploy. First start takes a minute (image build).
5. Open `https://<your-domain>`. You will see **Create your account**. **Do this immediately**: until the owner
   exists, anyone who reaches the URL can create it. After that, setup is permanently closed.
6. Check **Logs**: you should see `Kaldrix listening`. The container reports `healthy` once `/health` answers.

`docker-compose.override.yml` (publishes `127.0.0.1:3000` for local testing) is for plain `docker compose up`
only and is not part of the production service.

## 4. Persistent data
Five **named volumes** (never bind mounts, so Dokploy Volume Backups can use them):

| Volume | Mounted at | Holds | Backed up? |
|---|---|---|---|
| `kaldrix_data` | `/app/data` | SQLite database, sessions | via snapshots (section 5) |
| `kaldrix_originals` | `/app/storage/originals` | uploaded files (immutable) | yes |
| `kaldrix_cache` | `/app/storage/cache` | optimized pages (regenerable) | no |
| `kaldrix_thumbnails` | `/app/storage/thumbnails` | covers (regenerable) | no |
| `kaldrix_backups` | `/app/backup` | output of the backup command | ship this off the server |

Redeploying (push, rebuild, recreate) keeps all of them. Tested: after `up --build --force-recreate` the library,
login and progress were intact. **Do not tick "delete volumes"** when deleting the service in Dokploy.

## 5. Backups
**What matters:** the database and the original uploads. Pages and covers are rebuilt from the originals.

The backup command (safe while the app runs; it uses SQLite's online backup, never copies the live file):
```text
node server/src/cli/backup.js --out /app/backup [--keep 14] [--db-only]
```
- Writes `db/kaldrix-<time>.sqlite` (verified with `PRAGMA integrity_check`), mirrors `originals/` incrementally
  (a file already present with the same size is skipped, and each copy is checked against its SHA-256), keeps the
  newest `--keep` snapshots, and writes `LATEST.json`.
- Exit code 0 = complete, 2 = finished with problems (for example an original missing from storage), 1 = failed.
- `--db-only` skips originals, for when you protect the `kaldrix_originals` volume another way.

### Scheduling it in Dokploy
- **Schedule Jobs** (Compose job) on service `kaldrix`, cron `0 3 * * *`, command:
  `node server/src/cli/backup.js --out /app/backup`. Dokploy runs it with `docker exec`, so the container must be
  running. *(verify on your server: field names)*
- **Volume Backups** (to S3): create an S3 destination, then back up the named volume `kaldrix_backups`
  (Dokploy names Compose volumes `{appName}_{volumeName}`). Schedule it a little after the job, e.g. `30 3 * * *`.
  Dokploy's own docs say Volume Backups work on named volumes only. *(verify on your server)*
- Disk note: originals then exist twice on the VPS (live + backup copy). To avoid that, use `--db-only` in the job
  and also create a Volume Backup for `kaldrix_originals` (its files never change once written).
- Run one manually and look at the output before trusting the schedule:
  ```text
  docker exec <container> node server/src/cli/backup.js --out /app/backup
  ```

### Restore (tested end to end)
Scenario tested: every app volume deleted, app redeployed empty, then restored.
1. If the backup volume is gone too, restore `kaldrix_backups` from S3 first (Dokploy Volume Backups > Restore;
   the target volume must not exist and its containers must be stopped).
2. **Stop** the service in Dokploy (the database must not be in use).
3. On the VPS, run the restore in a one-off container with the same volumes. Find the exact names with
   `docker volume ls | grep kaldrix` and the image with `docker images`:
   ```text
   docker run --rm \
     -v <app>_kaldrix_data:/app/data \
     -v <app>_kaldrix_originals:/app/storage/originals \
     -v <app>_kaldrix_cache:/app/storage/cache \
     -v <app>_kaldrix_thumbnails:/app/storage/thumbnails \
     -v <app>_kaldrix_backups:/app/backup \
     <image> node server/src/cli/restore.js --from /app/backup --force
   ```
   (`--snapshot <file>` picks an older snapshot; the default is the newest.)
4. **Start** the service. Comics reappear as *Queued* and become *Ready* again as pages and covers are rebuilt.

What restore does: verifies the snapshot, moves any existing database aside as `kaldrix.sqlite.pre-restore-<time>`
(nothing is deleted), copies originals that are missing and verifies **every original against the SHA-256 in the
database**, applies any newer migrations, **clears sessions** (everyone signs in again; the owner password is
unchanged), and queues comics whose pages or covers are missing. Exit code 2 means some originals were missing or
corrupt in the backup; they are listed.

**Test your restore** on a scratch deployment before you depend on it, and again after major upgrades.

## 6. HTTPS, proxy and rate limiting
- TLS ends at Traefik; the app speaks HTTP inside the Docker network. The app trusts `TRUST_PROXY` hops of
  `X-Forwarded-For/Proto/Host`, which is what makes three things work:
  1. the session cookie is **Secure** (the app must see `X-Forwarded-Proto: https`; Traefik sends it; without it no
     cookie is issued and login appears to do nothing),
  2. the CSRF origin check accepts only your public host,
  3. the login/setup rate limit (10 attempts / 15 min) follows the real client IP. A client cannot dodge it by
     sending its own `X-Forwarded-For` (tested).
- Wrong `TRUST_PROXY` is the usual cause of trouble: too low and every visitor shares the proxy's IP (so one
  person's failed logins lock everyone out); too high and clients can pick their own IP. After deploying, fail a
  login 11 times from one device and confirm a different device or network is not locked out. *(verify on your server)*
- Never publish port 3000, the SQLite file or the storage volumes to the internet.

## 7. Go-live checklist
- [ ] DNS A record resolves to the VPS.
- [ ] `SESSION_SECRET` is freshly generated and only stored in Dokploy.
- [ ] `https://<domain>` loads with a valid certificate; `/health` returns `{"status":"ok"}`.
- [ ] Owner account created right after the first deploy; opening the site in a private window shows **Sign in**.
- [ ] Upload a small CBZ and a PDF through the real domain; open both in the reader; progress survives a reload.
- [ ] Upload a large file (hundreds of MB) through the real domain *(verify on your server: proxy timeouts)*.
- [ ] Redeploy once and confirm the data is still there.
- [ ] A backup ran, its output was read, and a restore was rehearsed on a scratch deployment.
- [ ] Disk usage and container health are being watched.

## 8. Day-2 notes
- Updates: push to the branch Dokploy watches (or redeploy manually); users see an "update available" banner.
- Logs: Dokploy Logs tab (structured JSON; passwords and secrets are never logged).
- If an upload keeps failing: check disk space first, then `MAX_UPLOAD_SIZE_MB`, then proxy timeouts.
- Lost owner password: there is no reset in the MVP. Restore an older snapshot or delete the `owner` row (stop the
  app first) so the setup screen reappears.
