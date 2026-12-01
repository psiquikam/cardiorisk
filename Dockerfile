# ============================================================================
# CardioRisk - Imagen de produccion (multi-stage, sin root, healthcheck)
# Build:  docker build -t cardiorisk:1.2.0 .
# Run:    docker run -p 3000:3000 --env-file .env cardiorisk:1.2.0
# Nota:   el healthcheck usa $PORT (Render inyecta PORT=10000; compose 3000)
# ============================================================================
FROM node:22-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json* ./
RUN npm ci --omit=dev --no-audit --no-fund 2>/dev/null || npm install --omit=dev --no-audit --no-fund

FROM node:22-alpine AS runtime
ENV NODE_ENV=production
WORKDIR /app
# usuario sin privilegios
RUN addgroup -S cardiorisk && adduser -S cardiorisk -G cardiorisk
COPY --from=deps /app/node_modules ./node_modules
COPY package.json ./
COPY server ./server
COPY web ./web
USER cardiorisk
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "server/index.js"]
