# Build from the root of the repository: docker build -f services/publisher/Dockerfile .
FROM node:24.24.0-trixie-slim AS build
RUN npm install --global pnpm@12.30.1
WORKDIR /repo
COPY . .
RUN pnpm install --frozen-lockfile --filter azara --filter "@azara/publisher..." \
  && pnpm --filter @azara/publisher run build

FROM node:24.24.0-trixie-slim
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build /repo/services/publisher/dist ./dist
USER node
CMD ["node", "--enable-source-maps", "dist/main.js"]
