FROM node:26-trixie-slim AS dependencies
WORKDIR /app
ENV npm_config_fetch_retries=5 \
    npm_config_fetch_retry_mintimeout=20000 \
    npm_config_fetch_retry_maxtimeout=120000
COPY package.json package-lock.json ./
RUN npm ci

FROM node:26-trixie-slim AS builder
WORKDIR /app
ARG NEXT_DEPLOYMENT_ID
ENV NEXT_TELEMETRY_DISABLED=1
ENV NEXT_DEPLOYMENT_ID=$NEXT_DEPLOYMENT_ID
COPY --from=dependencies /app/node_modules ./node_modules
COPY package.json package-lock.json next-env.d.ts next.config.ts postcss.config.mjs tsconfig.json ./
COPY config ./config
COPY deploy/charts/benchly/data-jobs.generated.json ./deploy/charts/benchly/data-jobs.generated.json
COPY scripts/generate-data-jobs.ts ./scripts/generate-data-jobs.ts
COPY scripts/migrate.ts ./scripts/migrate.ts
COPY scripts/prepare-map-worker.mjs ./scripts/prepare-map-worker.mjs
COPY scripts/panorama-art/scenarios.ts ./scripts/panorama-art/scenarios.ts
COPY scripts/panorama-review/core.ts scripts/panorama-review/report.ts ./scripts/panorama-review/
COPY public ./public
COPY src ./src
RUN npm run build:container

FROM node:26-trixie-slim AS runner
WORKDIR /app
ARG NEXT_DEPLOYMENT_ID
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    NEXT_DEPLOYMENT_ID=$NEXT_DEPLOYMENT_ID \
    DATABASE_PATH=/data/benchly.sqlite \
    PORT=3000 \
    HOSTNAME=0.0.0.0
# npm is only needed to build. Its own packages are the largest source of reported holes, and an intruder
# could install tools with it.
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/bin/npm /usr/local/bin/npx
RUN groupadd --system --gid 1001 benchly && useradd --system --uid 1001 --gid benchly benchly && mkdir -p /data && chown benchly:benchly /data
COPY --from=builder --chown=benchly:benchly /app/public ./public
COPY --from=builder --chown=benchly:benchly /app/.next/standalone ./
COPY --from=builder --chown=benchly:benchly /app/.next/static ./.next/static
USER benchly
EXPOSE 3000
VOLUME ["/data"]
CMD ["node", "server.js"]
