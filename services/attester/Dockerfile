# Build from the root of the repository: docker build -f services/attester/Dockerfile .
FROM node:24.24.0-trixie-slim AS build
RUN npm install --global pnpm@12.30.1
WORKDIR /repo
COPY . .
RUN pnpm install --frozen-lockfile --filter azara --filter "@azara/attester..." \
  && pnpm --filter @azara/attester run build
# The published engine, checked against the hash in engine/release.json.
RUN node services/attester/fetch-engine.mjs

FROM node:24.24.0-trixie-slim
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build /repo/services/attester/dist ./dist
COPY --from=build /repo/engine/azara_engine /repo/engine/release.json /repo/engine/verdict.json ./engine/
COPY --from=build /repo/engine/vectors ./engine/vectors
USER node
CMD ["node", "--enable-source-maps", "dist/main.js"]
