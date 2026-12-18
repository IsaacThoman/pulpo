# syntax=docker/dockerfile:1.18
# LibreOffice behind a small HTTP API, for converting untrusted office documents.
# See README.md for the security model and how to run it.

FROM node:24.22.1-trixie-slim AS build
WORKDIR /app
# Installed from the repository lockfile, for this one workspace only.
COPY package.json package-lock.json ./
COPY scripts/security/vendor/braces scripts/security/vendor/braces
COPY packages/office-converter/package.json packages/office-converter/package.json
RUN npm ci --include=dev --ignore-scripts --no-audit --no-fund \
      --workspace @pulpo/office-converter --include-workspace-root=false
COPY packages/office-converter/tsconfig.json packages/office-converter/vitest.config.ts packages/office-converter/
COPY packages/office-converter/src packages/office-converter/src
COPY packages/office-converter/fixtures packages/office-converter/fixtures
RUN npm run build -w @pulpo/office-converter

FROM node:24.22.1-trixie-slim AS runtime

LABEL org.opencontainers.image.title="Pulpo Office Converter" \
      org.opencontainers.image.description="Locked-down LibreOffice conversion service for Pulpo Files" \
      org.opencontainers.image.source="https://github.com/IsaacThoman/pulpo" \
      org.opencontainers.image.licenses="MIT AND MPL-2.0"

# The -nogui packages leave out the desktop UI; Draw reads the Windows metafiles. Metric-compatible
# fonts keep Office layouts in place: Carlito for Calibri, Caladea for Cambria, Liberation for
# Arial/Times New Roman/Courier New; DejaVu and Noto (with CJK and colour emoji) cover the rest.
# Debian does not package Gelasio (Georgia); Georgia falls back to Liberation Serif.
RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        libreoffice-writer-nogui \
        libreoffice-calc-nogui \
        libreoffice-impress-nogui \
        libreoffice-draw-nogui \
        fonts-crosextra-carlito \
        fonts-crosextra-caladea \
        fonts-liberation \
        fonts-dejavu-core \
        fonts-noto-core \
        fonts-noto-cjk \
        fonts-noto-color-emoji \
        fontconfig \
        tini \
    && fc-cache --force \
    && apt-get clean \
    && rm -rf /var/lib/apt/lists/* \
    && version="$(HOME=/tmp soffice --version | sed -n 's/^LibreOffice \([0-9]*\)\..*/\1/p')" \
    && test "${version:-0}" -ge 25 \
    && groupadd --gid 10001 converter \
    && useradd --uid 10001 --gid 10001 --no-create-home --home-dir /tmp --shell /usr/sbin/nologin converter

WORKDIR /app
ENV NODE_ENV=production \
    HOME=/tmp \
    PORT=8790 \
    OFFICE_CONVERTER_SOFFICE=/usr/bin/soffice \
    OFFICE_CONVERTER_WORK_DIR=/tmp/office-converter \
    OFFICE_CONVERTER_MEMORY_LIMIT_MB=4096

# Runs the unit tests, including the hostile documents, against this LibreOffice; CI builds it
# with `--target test`.
FROM runtime AS test
COPY --from=build --chown=10001:10001 /app /app
WORKDIR /app/packages/office-converter
USER 10001:10001
ENV NODE_ENV=test \
    OFFICE_CONVERTER_REQUIRE_SOFFICE=1
RUN npx vitest run --exclude "**/dist/**"

FROM runtime
# The service has no runtime dependencies beyond Node itself.
COPY --from=build /app/packages/office-converter/package.json ./package.json
COPY --from=build /app/packages/office-converter/dist ./dist
COPY packages/office-converter/fixtures /opt/office-converter/fixtures
COPY --chmod=0755 infra/office-converter/smoke-test.mjs /usr/local/bin/office-converter-smoke-test
USER 10001:10001
EXPOSE 8790
HEALTHCHECK --interval=15s --timeout=5s --start-period=60s --retries=3 \
    CMD ["node", "-e", "fetch('http://127.0.0.1:' + (process.env.PORT || 8790) + '/healthz').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
# LibreOffice processes orphaned by a killed job are re-parented to PID 1; tini reaps them.
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "dist/index.js"]
