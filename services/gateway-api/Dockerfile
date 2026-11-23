FROM node:22-alpine AS builder
WORKDIR /app

COPY package.json package-lock.json tsconfig.base.json ./
COPY services/gateway-api/package.json services/gateway-api/tsconfig.json ./services/gateway-api/
COPY services/telemetry-worker/package.json ./services/telemetry-worker/

RUN npm ci --workspace=@quotapulse/gateway-api --include-workspace-root

COPY services/gateway-api/src ./services/gateway-api/src
RUN npm run build --workspace=@quotapulse/gateway-api

FROM node:22-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production

COPY package.json package-lock.json ./
COPY services/gateway-api/package.json ./services/gateway-api/
COPY services/telemetry-worker/package.json ./services/telemetry-worker/

RUN npm ci --omit=dev --workspace=@quotapulse/gateway-api --include-workspace-root

COPY --from=builder /app/services/gateway-api/dist ./services/gateway-api/dist

USER node
EXPOSE 8080

HEALTHCHECK --interval=15s --timeout=3s --start-period=10s --retries=3 \
  CMD wget -qO- http://127.0.0.1:8080/health/live || exit 1

CMD ["node", "services/gateway-api/dist/index.js"]
