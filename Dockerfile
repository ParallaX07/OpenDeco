# syntax=docker/dockerfile:1

# Build stage: the official Vite+ image (Debian bookworm, `vp` preinstalled).
# It resolves its own Node from `engines`; the runtime stage below uses Node 22,
# so nothing native is carried over from here: only built JS and static files.
# Pinned by digest (vp v1.9.0) for reproducible builds; bump deliberately.
FROM ghcr.io/voidzero-dev/vite-plus@sha256:31298f327abbf5956873e1be92ae9f3d94847c1f1c8d9232b5cee713f91fd519 AS build
WORKDIR /app
COPY --chown=vp:vp package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN vp install --frozen-lockfile
COPY --chown=vp:vp . .
RUN vp build && vp run build:server

# Production dependencies, installed on the runtime's own Node and arch so the
# native better-sqlite3 binary matches (prebuilt if available, else compiled).
FROM node:22-bookworm-slim AS prod-deps
RUN apt-get update \
  && apt-get install -y --no-install-recommends python3 make g++ \
  && rm -rf /var/lib/apt/lists/* \
  && npm install -g pnpm@12.26.0
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile --prod

# Runtime: plain Node, non-root, no build tools.
FROM node:22-bookworm-slim AS runtime
ENV NODE_ENV=production \
  DATA_DIR=/data \
  MIGRATIONS_DIR=/app/drizzle \
  CLIENT_DIR=/app/dist/client
WORKDIR /app
# ping and tracepath for the connectivity check and Network Diagnostics. ping needs
# NET_RAW (Docker's default; see compose.yaml); tracepath needs no privilege. iproute2 gives the
# ONU on-link guard its `ip route get` (a local lookup).
RUN apt-get update \
  && apt-get install -y --no-install-recommends iputils-ping iputils-tracepath iproute2 \
  && rm -rf /var/lib/apt/lists/*
COPY --from=prod-deps /app/node_modules ./node_modules
COPY --from=build /app/dist/server ./dist/server
# The fake Deco (default DECO_MODE) reads these next to the bundle.
COPY --from=build /app/dist/fixtures ./dist/fixtures
COPY --from=build /app/dist/client ./dist/client
COPY --from=build /app/drizzle ./drizzle
COPY package.json ./
RUN mkdir /data && chown node:node /data
USER node
VOLUME /data
EXPOSE 47780

# Probe the address the server is bound to (HOST may be the LAN IP).
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD ["node", "-e", "const h=process.env.HOST;fetch('http://'+(!h||h==='0.0.0.0'?'127.0.0.1':h)+':'+(process.env.PORT||47780)+'/api/health',{signal:AbortSignal.timeout(4000)}).then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]

CMD ["node", "dist/server/index.mjs"]
