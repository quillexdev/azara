# Remote terminal for the build run, only in the rehearsal environment.
# It holds no keys and no secret variables. The toolchains are separate stages
# so that they build at the same time.
FROM node:24.24.0-trixie AS base
RUN apt-get update \
  && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
    jq musl-tools postgresql python3-venv ripgrep time tini \
  && rm -rf /var/lib/apt/lists/*

FROM node:24.24.0-trixie AS foundry
ARG FOUNDRY_VERSION=v1.11.0
ARG FOUNDRY_SHA256=efd0d8fedb6d8d07c33a66ce3743fe146b63d5f7f673f3e5b77538a0e9088b99
RUN curl -fsSL -o /tmp/foundry.tar.gz \
    "https://github.com/foundry-rs/foundry/releases/download/${FOUNDRY_VERSION}/foundry_${FOUNDRY_VERSION}_linux_amd64.tar.gz" \
  && echo "${FOUNDRY_SHA256}  /tmp/foundry.tar.gz" | sha256sum --check \
  && mkdir -p /opt/foundry \
  && tar -xzf /tmp/foundry.tar.gz -C /opt/foundry \
  && /opt/foundry/forge --version && /opt/foundry/anvil --version && /opt/foundry/cast --version

FROM node:24.24.0-trixie AS rust
ARG RUST_VERSION=1.100.1
ARG RUSTUP_VERSION=1.29.4
ARG RUSTUP_SHA256=dd881cd289f588cae10e098b675fe77e2dc66cba7246a2ef2381f33a0f363c13
ENV RUSTUP_HOME=/opt/rustup CARGO_HOME=/opt/cargo
RUN curl -fsSL -o /tmp/rustup-init \
    "https://static.rust-lang.org/rustup/archive/${RUSTUP_VERSION}/x86_64-unknown-linux-gnu/rustup-init" \
  && echo "${RUSTUP_SHA256}  /tmp/rustup-init" | sha256sum --check \
  && chmod +x /tmp/rustup-init \
  && /tmp/rustup-init -y --no-modify-path --profile minimal \
    --default-toolchain "${RUST_VERSION}" --component clippy,rustfmt --target x86_64-unknown-linux-musl

FROM base AS slither
ARG SLITHER_VERSION=0.11.6
RUN python3 -m venv /opt/slither \
  && /opt/slither/bin/pip install --no-cache-dir "slither-analyzer==${SLITHER_VERSION}"

FROM base
ARG PNPM_VERSION=12.30.1
ARG PLAYWRIGHT_VERSION=1.66.1
RUN npm install --global "pnpm@${PNPM_VERSION}"
ENV PLAYWRIGHT_BROWSERS_PATH=/opt/playwright
RUN npx --yes "playwright@${PLAYWRIGHT_VERSION}" install --with-deps chromium \
  && rm -rf /var/lib/apt/lists/* /root/.npm
COPY --from=foundry /opt/foundry/ /usr/local/bin/
COPY --from=rust /opt/rustup /opt/rustup
COPY --from=rust /opt/cargo /opt/cargo
COPY --from=slither /opt/slither /opt/slither
RUN ln -s /opt/slither/bin/slither /usr/local/bin/slither
ENV RUSTUP_HOME=/opt/rustup CARGO_HOME=/opt/cargo PATH=/opt/cargo/bin:$PATH \
  WORK_DIR=/work LOG_DIR=/data/logs CARGO_TARGET_DIR=/work/cargo-target \
  CI=1 NO_COLOR=1
WORKDIR /work
COPY services/workbench/run.mjs /opt/run.mjs
EXPOSE 8080
ENTRYPOINT ["tini", "--"]
CMD ["node", "/opt/run.mjs", "serve"]
