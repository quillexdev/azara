# Builds the Rattle toolchain and, with it, the second engine. It needs a machine
# with 32 GB of memory and about 12 cores for several hours, and a volume at /forge.
# It holds no keys and no secret variables.
FROM rust:1.100.1-trixie
ARG BAZELISK_VERSION=v1.31.0
ARG BAZELISK_SHA256=37c6c243a5a0d2cb6a16a74012c108c47ae9eb5c0455251881e66e7f393a4ce1
RUN curl -fsSL -o /usr/local/bin/bazel \
    "https://github.com/bazelbuild/bazelisk/releases/download/${BAZELISK_VERSION}/bazelisk-linux-amd64" \
  && echo "${BAZELISK_SHA256}  /usr/local/bin/bazel" | sha256sum --check \
  && chmod +x /usr/local/bin/bazel
COPY services/rattle-forge/forge.sh /opt/forge.sh
COPY engine /opt/azara/engine
CMD ["bash", "/opt/forge.sh"]
