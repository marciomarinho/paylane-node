# Build context is the repo root, matching the services.
#   docker build -f dashboard/Dockerfile .

# ---- build ----
FROM node:24-slim AS build
WORKDIR /app

COPY package.json package-lock.json tsconfig.base.json ./
COPY packages/platform/package.json ./packages/platform/
COPY services/ledger/package.json ./services/ledger/
COPY services/payment-api/package.json ./services/payment-api/
COPY services/settlement-worker/package.json ./services/settlement-worker/
COPY dashboard/package.json ./dashboard/
COPY e2e/package.json ./e2e/
RUN npm ci --ignore-scripts --no-audit --no-fund

# The generated API clients are committed, so the image does not need the services to build.
COPY openapi ./openapi
COPY dashboard ./dashboard
RUN npm run build -w @paylane/dashboard

# ---- run ----
# Next's standalone output traces exactly the files the server needs, so the runtime image carries
# no build toolchain and no unused workspace.
FROM node:24-slim AS run
WORKDIR /app
ENV NODE_ENV=production
ENV HOSTNAME=0.0.0.0
ENV PORT=3000
RUN groupadd --system app && useradd --system --gid app app

COPY --from=build --chown=app:app /app/dashboard/.next/standalone ./
COPY --from=build --chown=app:app /app/dashboard/.next/static ./dashboard/.next/static
COPY --from=build --chown=app:app /app/dashboard/public ./dashboard/public

USER app
EXPOSE 3000
CMD ["node", "dashboard/server.js"]
