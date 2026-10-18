# syntax=docker/dockerfile:1.7
# WebVensim — single image serving the REST API, the collaboration WebSocket and the SPA.

ARG NODE_VERSION=22

FROM node:${NODE_VERSION}-slim AS build
WORKDIR /repo
RUN npm install -g pnpm@9.4.0 && pnpm config set store-dir /pnpm-store

# Install dependencies first (better layer caching)
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json tsconfig.base.json ./
COPY packages/model/package.json packages/model/
COPY packages/engine/package.json packages/engine/
COPY packages/mdl/package.json packages/mdl/
COPY packages/edit/package.json packages/edit/
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
RUN --mount=type=cache,id=pnpm-store,target=/pnpm-store pnpm install --frozen-lockfile

COPY . .
# VENDOR_PYTHON=1: serve the notebooks' Python (Pyodide, PySD) from this image instead of the CDNs
ARG VENDOR_PYTHON=0
RUN if [ "$VENDOR_PYTHON" = "1" ]; then pnpm --filter @webvensim/web vendor:python; fi
RUN pnpm --filter @webvensim/web build \
 && pnpm --filter @webvensim/server build

# Self-contained server folder with production node_modules only
RUN --mount=type=cache,id=pnpm-store,target=/pnpm-store \
    pnpm --filter @webvensim/server deploy --prod /out/server \
 && rm -rf /out/server/dist /out/server/drizzle \
 && cp -r apps/server/dist /out/server/dist \
 && cp -r apps/server/drizzle /out/server/drizzle \
 && cp -r apps/web/dist /out/web

FROM node:${NODE_VERSION}-slim AS runtime
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=4000 \
    WEB_DIST=/app/web \
    PGLITE_DIR=/data/pglite
WORKDIR /app/server
RUN mkdir -p /data && chown node:node /data
COPY --from=build --chown=node:node /out/server /app/server
COPY --from=build --chown=node:node /out/web /app/web
USER node
VOLUME ["/data"]
EXPOSE 4000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||4000)+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "dist/main.js"]
