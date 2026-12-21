# Kaldrix - Development Documentation

This package contains the product and engineering specifications for building Kaldrix from scratch.

## Product summary
Kaldrix is a private, self-hosted comic library for one owner. The owner can log in from a phone, tablet, or desktop, upload comic archives through the UI, and read them remotely through a responsive PWA.

## Documents
1. `01-product-requirements.md` - MVP scope, user stories, acceptance criteria.
2. `02-technical-architecture.md` - stack, architecture, storage, image processing.
3. `03-data-model-and-api.md` - SQLite schema proposal and API contracts.
4. `04-ui-ux-specification.md` - screens, responsive behavior, reader interactions.
5. `05-deployment-and-operations.md` - Docker, Dokploy, persistent storage, backups.
6. `06-development-plan-and-agent-instructions.md` - phased implementation and instructions for Antigravity.

## Important product decisions
- Single-owner application. No public registration and no multi-user management in MVP.
- One private library shared across the owner's authenticated devices.
- Supported uploads: `.cbr`, `.cbz`, and PDF.
- Preserve uploaded originals. Never destructively recompress or replace them.
- Extracted/optimized pages and thumbnails are regenerable cache.
- Keep original image dimensions by default. Optimize with WebP at quality 88 as the initial default, then validate visual quality and output size using representative pages.
- Reader must load pages progressively and avoid loading an entire book into browser memory.
- Deploy as a Docker container through Dokploy, behind HTTPS/reverse proxy.
- All application data must survive container recreation and redeployment.

## Build principle
Implement in small phases. Keep the application runnable after every phase. Do not implement features outside the MVP without updating these specifications first.
