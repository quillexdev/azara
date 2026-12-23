# Operations: the autopilot, and every command that runs once. OPS_COMMAND says which.
# Build from the root of the repository: docker build -f services/ops/Dockerfile .
FROM debian:trixie-slim AS foundry
ARG FOUNDRY_VERSION=v1.11.0
ARG FOUNDRY_SHA256=efd0d8fedb6d8d07c33a66ce3743fe146b63d5f7f673f3e5b77538a0e9088b99
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl \
  && curl -fsSL -o /tmp/foundry.tar.gz \
    "https://github.com/foundry-rs/foundry/releases/download/${FOUNDRY_VERSION}/foundry_${FOUNDRY_VERSION}_linux_amd64.tar.gz" \
  && echo "${FOUNDRY_SHA256}  /tmp/foundry.tar.gz" | sha256sum --check \
  && mkdir -p /opt/foundry && tar -xzf /tmp/foundry.tar.gz -C /opt/foundry forge anvil cast

FROM node:24.24.0-trixie-slim
# pg_dump must not be older than the servers, which run version 18.
ARG PGDG_KEY_SHA256=0144068502a1eddd2a0280ede10ef607d1ec592ce819940991203941564e8e76
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl tini \
  && curl -fsSL -o /usr/share/keyrings/pgdg.asc https://www.postgresql.org/media/keys/ACCC4CF8.asc \
  && echo "${PGDG_KEY_SHA256}  /usr/share/keyrings/pgdg.asc" | sha256sum --check \
  && echo "deb [signed-by=/usr/share/keyrings/pgdg.asc] https://apt.postgresql.org/pub/repos/apt trixie-pgdg main" \
    > /etc/apt/sources.list.d/pgdg.list \
  && apt-get update && apt-get install -y --no-install-recommends postgresql-client-18 \
  && rm -rf /var/lib/apt/lists/*
RUN npm install --global pnpm@12.30.1
ENV PLAYWRIGHT_BROWSERS_PATH=/opt/playwright
RUN npx --yes playwright@1.66.1 install --with-deps chromium && rm -rf /var/lib/apt/lists/* /root/.npm
COPY --from=foundry /opt/foundry/ /usr/local/bin/
# Foundry keeps the compiler here, but only when the folder exists. Every user finds it here.
ENV XDG_DATA_HOME=/opt/share
RUN mkdir /opt/share

WORKDIR /repo
COPY . .
# The code runs as it is written, because Node ignores the types and a browser can't be bundled.
RUN pnpm install --frozen-lockfile --prod --filter "@azara/ops..." --filter "@azara/contracts..." \
  && node services/ops/src/main.ts contracts-build \
  && node services/attester/fetch-engine.mjs
ENV NODE_ENV=production
# Railway has a process of its own above this one, so tini has to say that it collects ended ones.
ENTRYPOINT ["tini", "-s", "--", "sh", "services/_shared/entrypoint.sh"]
CMD ["node", "services/ops/src/main.ts"]
