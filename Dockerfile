# syntax=docker/dockerfile:1
# Debian-based (glibc) image: Sharp ships prebuilt glibc binaries and CBR
# extraction (Phase 3) is most predictable here. Alpine/musl is avoided.
FROM node:24-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts
COPY client ./client
RUN npm run build

FROM node:24-bookworm-slim AS deps
WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json ./
# better-sqlite3 ships prebuilt binaries; skip the implicit node-gyp rebuild (no compiler in the image).
RUN npm ci --omit=dev --ignore-scripts && node -e "require('better-sqlite3')(':memory:').close(); import('@node-rs/argon2').then(()=>console.log('native deps OK'))"

FROM node:24-bookworm-slim
ENV NODE_ENV=production PORT=3000 HOST=0.0.0.0 DATA_DIR=/app/data STORAGE_DIR=/app/storage
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY --from=build /app/client/dist ./client/dist
COPY package.json ./
COPY server ./server
RUN mkdir -p /app/data /app/storage/originals /app/storage/cache /app/storage/thumbnails /app/backup \
 && chown -R node:node /app
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "server/src/index.js"]
