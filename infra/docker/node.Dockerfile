# syntax=docker/dockerfile:1.7
# Multi-stage build for the Node services (api | worker). Build arg APP selects the workspace.
FROM node:22-alpine AS deps
WORKDIR /repo
COPY package.json package-lock.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/api/package.json apps/api/
COPY apps/worker/package.json apps/worker/
COPY apps/web/package.json apps/web/
RUN npm ci --no-audit --no-fund

FROM deps AS build
COPY tsconfig.base.json ./
COPY packages/shared packages/shared
COPY apps/api apps/api
COPY apps/worker apps/worker
RUN npm run build -w @marketsphere/shared && npm run build -w @marketsphere/api && npm run build -w @marketsphere/worker

FROM node:22-alpine AS runtime
ARG APP=api
ENV NODE_ENV=production APP=${APP}
WORKDIR /repo
RUN apk add --no-cache tini wget
# Production dependencies only, for the workspaces this image runs (no Next.js, no test tooling).
COPY package.json package-lock.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/api/package.json apps/api/
COPY apps/worker/package.json apps/worker/
COPY apps/web/package.json apps/web/
RUN npm ci --omit=dev --no-audit --no-fund -w @marketsphere/api -w @marketsphere/worker -w @marketsphere/shared && npm cache clean --force
COPY --from=build --chown=node:node /repo/packages/shared/dist /repo/packages/shared/dist
COPY --from=build --chown=node:node /repo/apps/api/dist /repo/apps/api/dist
COPY --from=build --chown=node:node /repo/apps/api/openapi /repo/apps/api/openapi
COPY --from=build --chown=node:node /repo/apps/api/db/migrations /repo/apps/api/db/migrations
COPY --from=build --chown=node:node /repo/apps/api/db/baseline /repo/apps/api/db/baseline
COPY --from=build --chown=node:node /repo/apps/worker/dist /repo/apps/worker/dist
USER node
# tini forwards SIGTERM so the graceful-shutdown handlers run
ENTRYPOINT ["/sbin/tini", "--"]
CMD ["sh", "-c", "node apps/$APP/dist/src/$( [ \"$APP\" = api ] && echo server || echo main ).js"]
