# syntax=docker/dockerfile:1.7
# Image pip-mcp (T-110). Build from the repo root: docker build -f apps/mcp/Dockerfile .
FROM node:22.21-alpine AS base
RUN corepack enable && corepack prepare pnpm@10.27.0 --activate
WORKDIR /repo

FROM base AS build
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc .pnpmfile.cjs ./
RUN pnpm fetch
COPY . .
RUN pnpm install --offline --frozen-lockfile \
 && pnpm --filter "@pip/mcp..." run build \
 && pnpm --filter "@pip/mcp" deploy --legacy --prod /out

# Runtime: the Node binary alone on Alpine, without npm, corepack or yarn (smaller, less to patch).
# Keep the Alpine release equal to the node image's: node:22.21-alpine is Alpine 3.23 (musl, libstdc++).
FROM node:22.21-alpine AS node

FROM alpine:3.23 AS runtime
RUN apk add --no-cache libstdc++ \
 && addgroup -g 1000 node && adduser -u 1000 -G node -s /bin/sh -D node
COPY --from=node /usr/local/bin/node /usr/local/bin/node
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build --chown=node:node /out ./
ARG RELEASE_VERSION=0.0.0-dev
ENV RELEASE_VERSION=$RELEASE_VERSION
USER node
EXPOSE 3002
HEALTHCHECK --interval=15s --timeout=3s --start-period=15s --retries=3 CMD wget -qO- http://127.0.0.1:3002/health >/dev/null || exit 1
CMD ["node", "dist/index.js"]
