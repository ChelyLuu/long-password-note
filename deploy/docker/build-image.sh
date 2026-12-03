#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
IMAGE="${AEGIS_IMAGE:-long-password-note:1.2.24}"
cd "$ROOT"
echo "==> 构建镜像 $IMAGE"
BUILD_ARGS=()
if [[ -n "${NODE_IMAGE:-}" ]]; then BUILD_ARGS+=(--build-arg "NODE_IMAGE=$NODE_IMAGE"); fi
docker build -f deploy/docker/Dockerfile "${BUILD_ARGS[@]}" -t "$IMAGE" .
if [[ "${SAVE_TAR:-0}" == "1" ]]; then
  OUT="${ROOT}/dist/long-password-note-1.2.24-image.tar.gz"
  mkdir -p "$(dirname "$OUT")"
  echo "==> 导出离线镜像到 $OUT"
  docker save "$IMAGE" | gzip > "$OUT"
  echo "    目标主机上执行：docker load < long-password-note-1.2.24-image.tar.gz（飞牛请用 npm run pack:fpk 生成原生应用包）"
fi
echo "==> 完成"
