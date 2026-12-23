# The private chain of the rehearsal environment. It never holds anything of value.
# Build from the root of the repository: docker build -f services/chain/Dockerfile .
FROM debian:trixie-slim AS foundry
ARG FOUNDRY_VERSION=v1.11.0
ARG FOUNDRY_SHA256=efd0d8fedb6d8d07c33a66ce3743fe146b63d5f7f673f3e5b77538a0e9088b99
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl \
  && curl -fsSL -o /tmp/foundry.tar.gz \
    "https://github.com/foundry-rs/foundry/releases/download/${FOUNDRY_VERSION}/foundry_${FOUNDRY_VERSION}_linux_amd64.tar.gz" \
  && echo "${FOUNDRY_SHA256}  /tmp/foundry.tar.gz" | sha256sum --check \
  && mkdir -p /opt/foundry && tar -xzf /tmp/foundry.tar.gz -C /opt/foundry anvil

FROM node:24.24.0-trixie-slim
COPY --from=foundry /opt/foundry/anvil /usr/local/bin/anvil
COPY services/_shared/entrypoint.sh services/chain/serve.mjs /opt/
ENV NODE_ENV=production
ENTRYPOINT ["sh", "/opt/entrypoint.sh"]
CMD ["node", "/opt/serve.mjs"]
