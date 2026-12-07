FROM node:22-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY src ./src
RUN npx esbuild src/bridge-main.ts --bundle --platform=node --target=node22 --format=esm --outfile=bridge.mjs

# Only the one bundled file: no packages, no source, no secret in the image.
FROM node:22-slim
WORKDIR /app
COPY --from=build /app/bridge.mjs ./
EXPOSE 8099
CMD ["node", "bridge.mjs"]
