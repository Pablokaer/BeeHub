# syntax=docker/dockerfile:1
# Multi-stage build producing a small Next.js standalone image.

FROM node:22-bookworm-slim AS deps
WORKDIR /app
COPY package.json package-lock.json prisma.config.ts ./
COPY prisma ./prisma
RUN npm ci

FROM node:22-bookworm-slim AS build
WORKDIR /app
ENV DATABASE_URL=postgresql://build:build@localhost:5432/build \
    NEXT_TELEMETRY_DISABLED=1
COPY --from=deps /app/node_modules ./node_modules
COPY . .
# Optional build secret: a stable Server Actions key (needed when several instances serve the app). Next.js
# embeds it in the build; a secret mount keeps it out of the image metadata. See docs/PRODUCTION.md.
RUN --mount=type=secret,id=server_actions_key,env=NEXT_SERVER_ACTIONS_ENCRYPTION_KEY \
    npx prisma generate && npx next build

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
