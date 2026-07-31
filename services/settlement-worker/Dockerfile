# Build context is the repo root — the service depends on the @paylane/platform workspace.
#   docker build -f services/settlement-worker/Dockerfile .

# ---- production dependencies ----
# Resolved in their own stage, scoped to *this* workspace. Without `-w`, npm installs the union of
# every workspace's production dependencies, so the settlement-worker image would ship Next.js, React and
# the AWS SDK it never loads. Scoping it is the difference between a ~200MB and a ~1.2GB image.
FROM node:20-slim AS deps
WORKDIR /app
COPY package.json package-lock.json tsconfig.base.json ./
COPY packages/platform/package.json ./packages/platform/
COPY services/ledger/package.json ./services/ledger/
COPY services/payment-api/package.json ./services/payment-api/
COPY services/settlement-worker/package.json ./services/settlement-worker/
COPY dashboard/package.json ./dashboard/
COPY e2e/package.json ./e2e/
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund \
      -w @paylane/settlement-worker --include-workspace-root

# ---- build ----
# A separate stage with the full dependency tree, so the compiler and its types never reach runtime.
FROM node:20-slim AS build
WORKDIR /app
COPY package.json package-lock.json tsconfig.base.json ./
COPY packages/platform/package.json ./packages/platform/
COPY services/ledger/package.json ./services/ledger/
COPY services/payment-api/package.json ./services/payment-api/
COPY services/settlement-worker/package.json ./services/settlement-worker/
COPY dashboard/package.json ./dashboard/
COPY e2e/package.json ./e2e/
RUN npm ci --ignore-scripts --no-audit --no-fund

COPY packages/platform ./packages/platform
COPY services/settlement-worker ./services/settlement-worker
RUN npm run build -w @paylane/platform && npm run build -w @paylane/settlement-worker

# ---- run ----
FROM node:20-slim AS run
WORKDIR /app
ENV NODE_ENV=production
RUN groupadd --system app && useradd --system --gid app app

COPY --from=deps --chown=app:app /app/node_modules ./node_modules
COPY --from=build --chown=app:app /app/package.json ./package.json
COPY --from=build --chown=app:app /app/packages/platform/package.json ./packages/platform/package.json
COPY --from=build --chown=app:app /app/packages/platform/dist ./packages/platform/dist
COPY --from=build --chown=app:app /app/services/settlement-worker/package.json ./services/settlement-worker/package.json
COPY --from=build --chown=app:app /app/services/settlement-worker/dist ./services/settlement-worker/dist
COPY --from=build --chown=app:app /app/services/settlement-worker/migrations ./services/settlement-worker/migrations

USER app
WORKDIR /app/services/settlement-worker
EXPOSE 8083

# `-r ./dist/tracing.js` loads OpenTelemetry before the application, so its instrumentation can patch
# modules as they are required — the Node counterpart of a JVM `-javaagent`. Inert unless
# OTEL_EXPORTER_OTLP_ENDPOINT is set, so tests and plain `node dist/main.js` are unaffected.
CMD ["node", "-r", "./dist/tracing.js", "dist/main.js"]
