FROM node:22-alpine AS builder
WORKDIR /app

COPY package.json package-lock.json tsconfig.base.json ./
COPY services/telemetry-worker/package.json services/telemetry-worker/tsconfig.json ./services/telemetry-worker/
COPY services/gateway-api/package.json ./services/gateway-api/

RUN npm ci --workspace=@quotapulse/telemetry-worker --include-workspace-root

COPY services/telemetry-worker/src ./services/telemetry-worker/src
RUN npm run build --workspace=@quotapulse/telemetry-worker

FROM node:22-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production

COPY package.json package-lock.json ./
COPY services/telemetry-worker/package.json ./services/telemetry-worker/
COPY services/gateway-api/package.json ./services/gateway-api/

RUN npm ci --omit=dev --workspace=@quotapulse/telemetry-worker --include-workspace-root

COPY --from=builder /app/services/telemetry-worker/dist ./services/telemetry-worker/dist

USER node
EXPOSE 8081

HEALTHCHECK --interval=15s --timeout=3s --start-period=10s --retries=3 \
  CMD wget -qO- http://127.0.0.1:8081/health/live || exit 1

CMD ["node", "services/telemetry-worker/dist/index.js"]
