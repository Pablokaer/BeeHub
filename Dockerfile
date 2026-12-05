# syntax=docker/dockerfile:1
# Multi-stage build. Every release ships three images from this file, all with production dependencies
# only and the unprivileged `app` user (uid 1001):
#   runner  (default target)  the Next.js standalone server            -> ghcr.io/<owner>/beehub
#   worker                    the background job worker and scheduler   -> ghcr.io/<owner>/beehub-worker
#   migrate                   one-off `prisma migrate deploy`           -> ghcr.io/<owner>/beehub-migrate
# Build one with `docker build --target worker .`; see docs/deploy.md.

FROM node:22-bookworm-slim AS deps
WORKDIR /app
COPY package.json package-lock.json prisma.config.ts ./
COPY prisma ./prisma
RUN npm ci

# Production dependencies for the worker and migrate images. The Prisma CLI is a production dependency
# because the migrate image runs it. openssl lets Prisma pick (and later run) the right schema engine build.
FROM node:22-bookworm-slim AS prod-deps
RUN apt-get update && apt-get install -y --no-install-recommends openssl && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package.json package-lock.json prisma.config.ts ./
COPY prisma ./prisma
# `postinstall` (prisma generate) writes the client into src/generated, which only the build stage uses.
RUN npm ci --omit=dev && rm -rf src && npm cache clean --force

FROM node:22-bookworm-slim AS build
WORKDIR /app
ENV DATABASE_URL=postgresql://build:build@localhost:5432/build \
    NEXT_TELEMETRY_DISABLED=1
COPY --from=deps /app/node_modules ./node_modules
COPY . .
# Optional build secret: a stable Server Actions key (needed when several instances serve the app). Next.js
# embeds it in the build; a secret mount keeps it out of the image metadata. See docs/PRODUCTION.md.
RUN --mount=type=secret,id=server_actions_key,env=NEXT_SERVER_ACTIONS_ENCRYPTION_KEY \
    npx prisma generate && npx next build && npm run build:worker

# Runs `prisma migrate deploy` and exits. Set MIGRATION_DATABASE_URL to the migration role (it falls back to
# DATABASE_URL; prisma.config.ts). Contains the CLI, the schema and the migrations, and no application code.
FROM node:22-bookworm-slim AS migrate
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates && rm -rf /var/lib/apt/lists/*
WORKDIR /app
# HOME: the system user has no home directory, and the CLI's config loader may cache there.
ENV NODE_ENV=production \
    HOME=/tmp \
    CHECKPOINT_DISABLE=1 \
    PRISMA_HIDE_UPDATE_MESSAGE=1
RUN useradd --system --uid 1001 app
COPY --from=prod-deps /app/node_modules ./node_modules
COPY package.json prisma.config.ts ./
COPY prisma ./prisma
USER app
CMD ["node_modules/.bin/prisma", "migrate", "deploy"]

# The background job worker (scripts/worker.ts, bundled by scripts/build-worker.mjs). Needs the same
# environment as the app; with local uploads (STORAGE_DRIVER=local) mount the same volume at /app/storage.
FROM node:22-bookworm-slim AS worker
WORKDIR /app
ENV NODE_ENV=production \
    UPLOAD_DIR=/app/storage/uploads \
    WORKER_HEARTBEAT_FILE=/tmp/worker-heartbeat
RUN useradd --system --uid 1001 app && mkdir -p /app/storage/uploads && chown -R app /app/storage
COPY --from=prod-deps /app/node_modules ./node_modules
COPY package.json ./
COPY --from=build /app/dist ./dist
USER app
# Healthy while the job loop runs: it touches the heartbeat file on every iteration (at least every few
# seconds when idle). 5 minutes leaves room for a long batch, like the stuck-job reclaim does.
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s CMD node -e "const fs=require('fs');try{process.exit(Date.now()-fs.statSync(process.env.WORKER_HEARTBEAT_FILE).mtimeMs<300000?0:1)}catch{process.exit(1)}"
# SIGTERM finishes the current batch (WORKER_SHUTDOWN_TIMEOUT_MS, default 25 s): allow a 30 s stop grace period.
CMD ["node", "--conditions=react-server", "--enable-source-maps", "dist/worker.cjs"]

# The web server. Last, so it stays the default target of `docker build .`.
FROM node:22-bookworm-slim AS runner
WORKDIR /app
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    PORT=3000 \
    HOSTNAME=0.0.0.0 \
    UPLOAD_DIR=/app/storage/uploads
RUN useradd --system --uid 1001 app && mkdir -p /app/storage/uploads && chown -R app /app/storage
COPY --from=build --chown=app /app/.next/standalone ./
COPY --from=build --chown=app /app/.next/static ./.next/static
COPY --from=build --chown=app /app/public ./public
# Build version (git sha) for /api/health/ready, so the deploy smoke check can tell the new build from the
# old one. Declared late in the runner stage so a new sha only rebuilds this layer. Not a secret.
ARG GIT_SHA=unknown
ENV APP_VERSION=$GIT_SHA
USER app
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s CMD node -e "fetch('http://localhost:3000/api/health/live').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "server.js"]
