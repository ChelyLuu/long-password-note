param(
  [string]$Image = "long-password-note:1.2.24",
  [string]$NodeImage = $env:NODE_IMAGE,
  [switch]$SaveTar
)
$ErrorActionPreference = 'Stop'
$root = (Resolve-Path (Join-Path $PSScriptRoot '../..')).Path
Set-Location $root
Write-Host "==> 构建镜像 $Image"
if ($NodeImage) {
  docker build --build-arg "NODE_IMAGE=$NodeImage" -f deploy/docker/Dockerfile -t $Image .
} else {
  docker build -f deploy/docker/Dockerfile -t $Image .
}
if ($SaveTar) {
  $out = Join-Path $root 'dist/long-password-note-1.2.24-image.tar'
  New-Item -ItemType Directory -Force (Split-Path $out) | Out-Null
  Write-Host "==> 导出离线镜像到 $out"
  docker save -o $out $Image
  Write-Host "    目标主机上执行：docker load -i long-password-note-1.2.24-image.tar（飞牛请用 npm run pack:fpk 生成原生应用包）"
}
Write-Host "==> 完成"
