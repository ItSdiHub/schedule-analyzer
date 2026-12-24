FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production
ENV PORT=8080
COPY package*.json ./
RUN npm ci --omit=dev && npm cache clean --force
# .dockerignore excludes data/, tests/, .env*, backups/ and dev tooling,
# so no runtime state or secrets are baked into the image.
COPY . .
# Runtime state dir must be writable by the non-root user (data/ is
# dockerignored, so it does not exist in the image yet).
RUN mkdir -p /app/data && chown -R node:node /app/data
USER node
EXPOSE 8080
# Liveness only: /healthz answers 503 when Neon is unreachable, which must
# not restart-loop the container (busybox wget prints nothing on HTTP 503,
# so a body grep would mark a live-but-degraded server unhealthy and kill
# it before its background Neon reconnect can succeed). Any HTTP response
# proves the process is alive; readiness/alerting belongs to the external
# monitor checking the /healthz body (see README "Monitoring").
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
    CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8080)+'/healthz').then(()=>process.exit(0)).catch(()=>process.exit(1))"
CMD ["node", "server.js"]
