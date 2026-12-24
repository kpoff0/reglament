FROM node:24-alpine AS frontend
WORKDIR /build
RUN npm install -g pnpm@11.25.0
COPY frontend/package.json frontend/pnpm-lock.yaml frontend/pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile
COPY frontend/ .
RUN pnpm build

FROM python:3.12-slim
ARG TARGETARCH
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl xz-utils libstdc++6 \
    && case "$TARGETARCH" in amd64) arch=x64 ;; arm64) arch=arm64 ;; *) exit 1 ;; esac \
    && curl -fsSL "https://github.com/ip7z/7zip/releases/download/26.06/7z2606-linux-${arch}.tar.xz" -o /tmp/7zip.tar.xz \
    && tar -xJf /tmp/7zip.tar.xz -C /usr/local/bin 7zz \
    && rm -f /tmp/7zip.tar.xz \
    && rm -rf /var/lib/apt/lists/* \
    && useradd --system --uid 10001 reglament
COPY backend/requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY backend/ ./backend/
COPY --from=frontend /build/dist ./frontend/dist
USER reglament
EXPOSE 8000
CMD ["uvicorn", "backend.main:app", "--host", "0.0.0.0", "--port", "8000"]
