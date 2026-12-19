FROM debian:trixie-slim AS build
ARG TARGETARCH
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl && rm -rf /var/lib/apt/lists/*
RUN set -eu; \
    case "$TARGETARCH" in \
      amd64) arch=x64; sha=dde10a3a9dc4b3a942ecd0aef322dd9ed3ad869eebe7988cfba8101efd6ea937;; \
      arm64) arch=arm64; sha=b6f6681e3560e4d61ffbcd6686e25640624276f4b6b28015647bbeee0fb9a5a8;; \
      *) echo "Flowline's Node mixin has no build for $TARGETARCH" >&2; exit 1;; \
    esac; \
    file="node-v24.24.0-linux-$arch.tar.gz"; \
    curl -fsSLO "https://nodejs.org/dist/v24.24.0/$file"; \
    echo "$sha  $file" | sha256sum -c -; \
    mkdir -p /out/usr/local; \
    tar -xzf "$file" -C /out/usr/local --strip-components=1
FROM scratch
COPY --from=build /out/ /
