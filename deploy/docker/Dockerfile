# 龙密记 —— 单容器前后端一体镜像（多架构：amd64 / arm64）
# 国内网络可用镜像源覆盖，例如：
#   docker build --build-arg NODE_IMAGE=swr.cn-north-4.myhuaweicloud.com/ddn-k8s/docker.io/library/node:22-alpine ...
ARG NODE_IMAGE=node:22-alpine

FROM ${NODE_IMAGE} AS build
WORKDIR /build
COPY package.json package-lock.json ./
COPY web/package.json ./web/package.json
COPY server/package.json ./server/package.json
RUN npm ci --no-audit --no-fund
COPY web ./web
ARG VITE_DEFAULT_SERVER=""
ENV VITE_DEFAULT_SERVER=$VITE_DEFAULT_SERVER
RUN npm run build -w web

FROM ${NODE_IMAGE}
LABEL org.opencontainers.image.title="Long Password Note" \
      org.opencontainers.image.description="Self-hosted passwords, notes and ledger in one unified interface" \
      org.opencontainers.image.source="https://github.com/" \
      org.opencontainers.image.version="1.2.24"

WORKDIR /app
ENV NODE_ENV=production \
    PORT=8787 \
    HOST=0.0.0.0 \
    AEGIS_DATA_DIR=/app/data \
    AEGIS_BACKUP_DIR=/app/data/backups \
    AEGIS_BACKUP_CANDIDATES= \
    TZ=Asia/Shanghai

COPY server ./server
COPY --from=build /build/web/dist ./web/dist

RUN addgroup -S aegis && adduser -S aegis -G aegis \
    && mkdir -p /app/data && chown -R aegis:aegis /app/data

USER aegis
EXPOSE 8787
VOLUME ["/app/data"]
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8787)+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "server/src/index.js"]
