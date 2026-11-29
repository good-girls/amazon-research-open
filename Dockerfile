# Official Node.js 24 image; Alpine supplies a musl-compatible runtime on each
# supported image architecture. Pull periodically for security fixes.
FROM node:24-alpine

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=8787 \
    AMAZON_RESEARCH_DATA_DIR=/app/data \
    AMAZON_RESEARCH_REPORT_DIR=/app/reports \
    AMAZON_RESEARCH_IMPORT_DIR=/app/incoming
WORKDIR /app
COPY --chown=node:node package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund \
    && npm cache clean --force
COPY --chown=node:node . .
RUN mkdir -p /app/data /app/reports /app/incoming \
    && chown node:node /app/data /app/reports /app/incoming
USER node
VOLUME ["/app/data", "/app/reports", "/app/incoming"]
EXPOSE 8787
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
    CMD node --input-type=module -e "const r=await fetch('http://127.0.0.1:8787/api/health',{signal:AbortSignal.timeout(4000)});if(!r.ok)process.exit(1)"
# --init logs the generated first password only when credentials do not exist.
# Remove the optional override after initialization so normal restarts do not
# reset it again. exec gives Node SIGTERM for a graceful database shutdown.
CMD ["sh", "-c", "node src/web-server.js --init && unset AMAZON_RESEARCH_WEB_PASSWORD && exec node src/web-server.js"]
