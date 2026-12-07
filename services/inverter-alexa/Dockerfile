# Alexa skill backend for the solar inverter. Runs as its own container, on its
# own port, with nothing in common with the website but the machine it sits on.
FROM node:22-bookworm-slim

WORKDIR /app
ENV NODE_ENV=production HOST=0.0.0.0 PORT=8787

# Dependencies first so a source-only change reuses the cached layer.
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts

COPY src ./src

# The one writable place: the last days' history, kept on a named volume.
RUN mkdir -p /data && chown node:node /data

# The image's own unprivileged user; the container also runs read-only.
USER node
EXPOSE 8787

HEALTHCHECK --interval=60s --timeout=5s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:8787/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "src/main.js"]
