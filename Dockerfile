# syntax=docker/dockerfile:1
# Chordlark in one container, CPU only. The model weights are downloaded and checked against
# pinned sha256 sums here, at build time. The running container downloads nothing (the
# experimental YouTube import, off by default, is the one exception).

ARG PYTHON_IMAGE=python:3.12-slim-bookworm
ARG NODE_IMAGE=node:22-bookworm-slim

# ---- web: build the browser app -----------------------------------------------------------------
FROM ${NODE_IMAGE} AS web
WORKDIR /src/web
COPY web/package.json web/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY web/ ./
RUN npm run build

# ---- python: the app and its dependencies in /opt/venv ------------------------------------------
FROM ${PYTHON_IMAGE} AS python
RUN apt-get update \
    && apt-get install -y --no-install-recommends git ca-certificates \
    && rm -rf /var/lib/apt/lists/*
RUN pip install --no-cache-dir uv==0.11.32
ENV UV_PROJECT_ENVIRONMENT=/opt/venv \
    UV_COMPILE_BYTECODE=1 \
    UV_LINK_MODE=copy \
    UV_PYTHON_DOWNLOADS=never
WORKDIR /src
COPY pyproject.toml uv.lock ./
RUN uv sync --frozen --no-dev --extra youtube --no-install-project
COPY README.md LICENSE THIRD_PARTY_NOTICES.md ./
COPY src/ src/
RUN uv sync --frozen --no-dev --extra youtube --no-editable

# ---- models: download the weights and check their checksums -------------------------------------
FROM python AS models
RUN /opt/venv/bin/chordlark fetch-models --dir /opt/chordlark/models \
    && /opt/venv/bin/chordlark verify-models --dir /opt/chordlark/models \
    && chmod -R a+rX /opt/chordlark/models

# ---- runtime ------------------------------------------------------------------------------------
FROM ${PYTHON_IMAGE}
RUN apt-get update \
    && apt-get install -y --no-install-recommends ffmpeg tini libstdc++6 \
    && rm -rf /var/lib/apt/lists/*
# Node is the JavaScript runtime yt-dlp needs for the experimental YouTube import.
COPY --from=web /usr/local/bin/node /usr/local/bin/node
COPY --from=python /opt/venv /opt/venv
COPY --from=models /opt/chordlark/models /opt/chordlark/models
COPY --from=web /src/web/dist /opt/chordlark/static
COPY LICENSE THIRD_PARTY_NOTICES.md /usr/share/doc/chordlark/
RUN useradd --system --uid 10001 --user-group --home-dir /data --shell /usr/sbin/nologin chordlark \
    && mkdir -p /data \
    && chown chordlark:chordlark /data
ENV PATH=/opt/venv/bin:$PATH \
    PYTHONUNBUFFERED=1 \
    HOME=/data \
    HOST=0.0.0.0 \
    PORT=8080 \
    DATA_DIR=/data \
    MODELS_DIR=/opt/chordlark/models \
    STATIC_DIR=/opt/chordlark/static \
    NUMBA_CACHE_DIR=/tmp/numba \
    MPLCONFIGDIR=/tmp/matplotlib
# The release workflow passes the version from the git tag and its build number (1.2.3+42).
ARG VERSION=""
ENV CHORDLARK_VERSION=${VERSION}
LABEL org.opencontainers.image.title="Chordlark" \
      org.opencontainers.image.description="Find the chords of a song on your own computer (CPU only)" \
      org.opencontainers.image.licenses="MIT" \
      org.opencontainers.image.version="${VERSION}"
USER chordlark
VOLUME ["/data"]
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s \
    CMD ["python", "-c", "import os, urllib.request; urllib.request.urlopen('http://127.0.0.1:%s/api/health' % os.environ.get('PORT', '8080'), timeout=4)"]
ENTRYPOINT ["tini", "--"]
CMD ["chordlark", "serve"]
