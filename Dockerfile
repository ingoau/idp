# syntax=docker/dockerfile:1
# idp: one container, one SQLite file. Multi-arch (amd64 + arm64): docker buildx build --platform linux/amd64,linux/arm64 .
FROM node:26-trixie-slim AS build
WORKDIR /app
# pnpm at the exact version in package.json's "packageManager" field. Node 25+ no longer ships corepack.
RUN npm install -g corepack@0.37.0 && corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc ./
RUN pnpm install --frozen-lockfile
COPY . .
RUN pnpm build && pnpm prune --prod --config.ignore-scripts=true \
 && find src/lib/server src/cli -name '*.test.ts' -delete \
 && rm -rf src/lib/server/importers/fixtures

FROM node:26-trixie-slim
# Empty: the version comes from package.json. Release builds pass the tag's version.
ARG VERSION=
ENV NODE_ENV=production \
    IDP_VERSION=${VERSION} \
    IDP_CONFIG_DIR=/config/config.d \
    IDP_DATA_DIR=/data \
    PORT=8080
WORKDIR /app
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/build ./build
COPY --from=build /app/server ./server
COPY --from=build /app/src/lib/server ./src/lib/server
COPY --from=build /app/src/cli ./src/cli
COPY --from=build /app/package.json ./package.json
COPY --from=build /app/static/schema ./static/schema
# The image runs as `node` (uid 1000, gid 1000): bind-mounted data dirs must be writable by it.
RUN printf '#!/bin/sh\nexec node --import tsx /app/src/cli/idp.ts "$@"\n' > /usr/local/bin/idp && chmod +x /usr/local/bin/idp \
 && mkdir -p /config/config.d /data && chown -R node:node /data /config
USER node
VOLUME ["/data"]
EXPOSE 8080 3890 6360
# Probes http://127.0.0.1:$PORT/health, so HOST (default 0.0.0.0) must include loopback.
HEALTHCHECK --interval=30s --timeout=3s --start-period=20s CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8080)+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "server/index.js"]
