# Kaldrix

Private, self-hosted comic library for one owner (CBR/CBZ/PDF) with a responsive PWA reader.
Specifications live in `docs/` and are the source of truth.

**Status:** Phase 1 (authentication and database) done. Library, upload, reader and PWA come in later phases.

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

## Notes
- Debian-based Node image chosen over Alpine: Sharp and RAR extraction (Phase 3) target glibc.
