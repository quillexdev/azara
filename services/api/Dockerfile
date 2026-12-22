# Build from the root of the repository: docker build -f services/api/Dockerfile .
FROM node:24.24.0-trixie-slim AS build
RUN npm install --global pnpm@12.30.1
WORKDIR /repo
COPY . .
RUN pnpm install --frozen-lockfile --filter azara --filter "@azara/api..." \
  && pnpm --filter @azara/api run build

FROM node:24.24.0-trixie-slim
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build /repo/services/api/dist ./dist
# Railway runs dist/migrate.js before every deployment.
COPY --from=build /repo/packages/db/migrations ./migrations
USER node
CMD ["node", "--enable-source-maps", "dist/main.js"]
