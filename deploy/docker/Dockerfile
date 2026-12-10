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
      org.opencontainers.image.version="1.3.7"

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

# 以 root 运行。/app/data 常以命名卷或宿主机 bind mount 方式挂载，
# 其属主由挂载方决定（命名卷默认为 root，bind mount 则是宿主机目录所有者）。
# 以非 root 用户（如 aegis:1000:1000）运行时，若挂载方属主不是 1000:1000，
# 容器内会立即报 EACCES on /app/data/secret.key。
# 在 1Panel / NAS 场景下几乎无法控制宿主机目录的属主，故默认以 root 运行。
# 若在纯 Docker 场景下仍想降权，可在 compose 里显式写 user: "1000:1000"，
# 并提前把挂载目录 chown 为 1000:1000。

EXPOSE 8787
VOLUME ["/app/data"]
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8787)+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "server/src/index.js"]
