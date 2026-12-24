FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production
ENV PORT=8080
COPY package*.json ./
RUN npm ci --omit=dev && npm cache clean --force
# .dockerignore excludes data/, tests/, .env*, backups/ and dev tooling,
# so no runtime state or secrets are baked into the image.
COPY . .
USER node
EXPOSE 8080
# Liveness only: /healthz answers 503 when Neon is unreachable, which must
# not restart-loop the container. Readiness/alerting belongs to the
# external monitor checking the /healthz body (see README "Monitoring").
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
    CMD wget -q -O - "http://127.0.0.1:${PORT}/healthz" | grep -q '"ok"'
CMD ["node", "server.js"]
