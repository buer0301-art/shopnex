# ShopNex platform, admin, API, hosted checkout and storefront in one image, behind Caddy on a single port.
# Stage 1 compiles all JS/CSS/SSR bundles natively on $BUILDPLATFORM (avoids slow/OOM QEMU compilation).
FROM --platform=$BUILDPLATFORM node:24-slim AS build
RUN corepack enable
WORKDIR /app
COPY . .
RUN pnpm install --frozen-lockfile && pnpm build && pnpm build:platform && pnpm --dir templates/storefront build

# Stage 2 installs target-arch runtime dependencies (e.g. linux/arm64 sharp) and copies prebuilt artifacts.
FROM node:24-slim
RUN corepack enable
COPY --from=caddy:2 /usr/bin/caddy /usr/local/bin/caddy
WORKDIR /app
COPY . .
RUN pnpm install --frozen-lockfile
COPY --from=build /app/apps/admin-ui/dist /app/apps/admin-ui/dist
COPY --from=build /app/apps/platform-ui/dist /app/apps/platform-ui/dist
COPY --from=build /app/templates/storefront/dist /app/templates/storefront/dist
COPY --from=build /app/templates/storefront/built /app/templates/storefront/built
COPY --from=build /app/templates/storefront/themes /app/templates/storefront/themes
# Release tag, set by the release workflow; edge-<sha> for the rolling edge image. Empty for other builds (shown as "dev").
# Neither a branch build nor an edge build is a release tag, so they never show an update badge.
ARG APP_VERSION=
ENV NODE_ENV=production PORT=3000 APP_VERSION=$APP_VERSION
VOLUME /data
EXPOSE 3000 80 443
# Healthy once the admin app (ADMIN_PORT 3001 in deploy/start.sh, behind Caddy) answers its API: the migrations have run
# and it is serving. Proxies and orchestrators use this to hold traffic back while a new container boots, instead of
# returning 502. Node's own fetch: the slim image has no curl or wget.
HEALTHCHECK --interval=5s --timeout=3s --start-period=30s --retries=12 \
  CMD node -e "Promise.all(['3001/api/v1/health','3002/login'].map(p=>fetch('http://127.0.0.1:'+p))).then(rs=>process.exit(rs.every(r=>r.ok)?0:1),()=>process.exit(1))"
CMD ["deploy/start.sh"]
