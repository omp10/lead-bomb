# syntax=docker/dockerfile:1.7
#
# One Dockerfile, four targets (build from the repository root):
#   docker build -f infrastructure/docker/Dockerfile --target api .
#   targets: api · worker · dashboard · tools (migrations and seed)
# docker-compose.yml builds all of them.

ARG NODE_IMAGE=node:24-bookworm-slim

# ── base: Node + pnpm (version pinned by package.json "packageManager") ──────
FROM ${NODE_IMAGE} AS base
ENV PNPM_HOME=/pnpm \
    COREPACK_HOME=/corepack \
    PATH=/pnpm:$PATH \
    CI=true \
    NEXT_TELEMETRY_DISABLED=1
RUN corepack enable
WORKDIR /repo

# ── build: full install, Prisma client, compile every package ────────────────
FROM base AS build
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/api/package.json apps/api/
COPY apps/worker/package.json apps/worker/
COPY apps/dashboard/package.json apps/dashboard/
COPY packages/shared/package.json packages/shared/
COPY packages/database/package.json packages/database/
COPY packages/ai/package.json packages/ai/
COPY packages/integrations/package.json packages/integrations/
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm install --frozen-lockfile
COPY . .
# prisma.config.ts reads DATABASE_URL; generating the client never connects.
RUN DATABASE_URL=postgresql://build:build@localhost:5432/build pnpm generate \
 && pnpm -r --workspace-concurrency=1 run build

# ── tools: one-off jobs (prisma migrate deploy, seed). Has dev dependencies. ─
FROM build AS tools
ENV NODE_ENV=production
# pnpm was downloaded during the build: migrations and restores must not need the npm registry.
RUN chmod -R a+rX /corepack
USER node
CMD ["pnpm", "db:deploy"]

# ── prod-deps: the same tree without dev dependencies ────────────────────────
FROM build AS prod-deps
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm install --frozen-lockfile --prod --offline

# Shared runtime layout: workspace packages (compiled) plus their dependencies.
FROM ${NODE_IMAGE} AS runtime
ENV NODE_ENV=production \
    STORAGE_DIR=/data/storage
WORKDIR /repo
RUN mkdir -p /data/storage && chown -R node:node /data
COPY --from=prod-deps /repo/package.json ./
COPY --from=prod-deps /repo/node_modules ./node_modules
COPY --from=prod-deps /repo/packages/shared/package.json packages/shared/
COPY --from=prod-deps /repo/packages/shared/dist packages/shared/dist
COPY --from=prod-deps /repo/packages/shared/node_modules packages/shared/node_modules
COPY --from=prod-deps /repo/packages/database/package.json packages/database/
COPY --from=prod-deps /repo/packages/database/dist packages/database/dist
COPY --from=prod-deps /repo/packages/database/node_modules packages/database/node_modules
COPY --from=prod-deps /repo/packages/ai/package.json packages/ai/
COPY --from=prod-deps /repo/packages/ai/dist packages/ai/dist
COPY --from=prod-deps /repo/packages/ai/node_modules packages/ai/node_modules
COPY --from=prod-deps /repo/packages/integrations/package.json packages/integrations/
COPY --from=prod-deps /repo/packages/integrations/dist packages/integrations/dist
COPY --from=prod-deps /repo/packages/integrations/node_modules packages/integrations/node_modules

# ── api ───────────────────────────────────────────────────────────────────────
FROM runtime AS api
COPY --from=prod-deps /repo/apps/api/package.json apps/api/
COPY --from=prod-deps /repo/apps/api/dist apps/api/dist
COPY --from=prod-deps /repo/apps/api/node_modules apps/api/node_modules
USER node
EXPOSE 4000
HEALTHCHECK --interval=30s --timeout=5s --start-period=120s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:4000/health/ready').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
CMD ["node", "apps/api/dist/main.js"]

# ── worker: adds Chromium and its system libraries for Playwright ─────────────
FROM runtime AS worker
ENV PLAYWRIGHT_BROWSERS_PATH=/ms-playwright
COPY --from=prod-deps /repo/apps/worker/package.json apps/worker/
COPY --from=prod-deps /repo/apps/worker/dist apps/worker/dist
COPY --from=prod-deps /repo/apps/worker/node_modules apps/worker/node_modules
# Uses the worker's own Playwright package, so the browser always matches its version.
RUN cd apps/worker \
 && node node_modules/playwright/cli.js install --with-deps chromium \
 && rm -rf /var/lib/apt/lists/* \
 && chmod -R a+rX /ms-playwright
USER node
CMD ["node", "apps/worker/dist/main.js"]

# ── dashboard: Next.js standalone server ──────────────────────────────────────
FROM ${NODE_IMAGE} AS dashboard
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    PORT=3000 \
    HOSTNAME=0.0.0.0
WORKDIR /app
COPY --from=build --chown=node:node /repo/apps/dashboard/.next/standalone ./
COPY --from=build --chown=node:node /repo/apps/dashboard/.next/static ./apps/dashboard/.next/static
COPY --from=build --chown=node:node /repo/apps/dashboard/public ./apps/dashboard/public
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:3000/login').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
CMD ["node", "apps/dashboard/server.js"]
