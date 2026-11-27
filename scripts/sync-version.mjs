#!/usr/bin/env node
/**
 * 版本号单一来源同步器。
 *
 * 以飞牛原生包 deploy/fnos/long-password-note/manifest 的 `version=` 为唯一来源，
 * 把其余各端、各部署脚本中的版本号一并更新。由 `npm run pack:fpk` 自动调用，
 * 也可手动执行 `node scripts/sync-version.mjs`。
 *
 * 只递增 manifest 的版本号即可，无需再逐个文件手改；脚本是幂等的。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const SOURCE = path.join(ROOT, 'deploy', 'fnos', 'long-password-note', 'manifest');
const version = /^version\s*=\s*(\S+)\s*$/m.exec(fs.readFileSync(SOURCE, 'utf8'))?.[1]?.trim();

if (!/^\d+\.\d+\.\d+$/.test(version || '')) {
  throw new Error(`[sync-version] 无法从 ${SOURCE} 读取合法版本号（期望 x.y.z）`);
}

const [major, minor, patch] = version.split('.').map(Number);
const versionCode = major * 1000000 + minor * 10000 + patch;
const SEMVER = String.raw`\d+\.\d+\.\d+`;

// 全部规则都带上下文，避免误伤第三方依赖的版本号
const rules = [
  // package.json / oh-package.json5 / tauri.conf.json: "version": "x.y.z"
  [new RegExp(String.raw`("version"\s*:\s*")${SEMVER}(")`, 'g'), `$1${version}$2`],
  // Cargo.toml: version = "x.y.z"
  [new RegExp(String.raw`(^\s*version\s*=\s*")${SEMVER}(")`, 'gm'), `$1${version}$2`],
  // 飞牛离线包 manifest: version=x.y.z
  [new RegExp(String.raw`(^version\s*=)${SEMVER}`, 'gm'), `$1${version}`],
  // core.js / state.ts: version: 'x.y.z'
  [new RegExp(String.raw`(\bversion:\s*')${SEMVER}(')`, 'g'), `$1${version}$2`],
  // 鸿蒙 app.json5
  [new RegExp(String.raw`("versionName"\s*:\s*")${SEMVER}(")`, 'g'), `$1${version}$2`],
  [new RegExp(String.raw`("versionCode"\s*:\s*)\d+`, 'g'), `$1${versionCode}`],
  // OCI 镜像标签
  [new RegExp(String.raw`(org\.opencontainers\.image\.version=")${SEMVER}(")`, 'g'), `$1${version}$2`],
  // Docker 镜像标签与导出产物文件名
  [new RegExp(String.raw`(long-password-note:)${SEMVER}`, 'g'), `$1${version}`],
  [new RegExp(String.raw`(long-password-note-)${SEMVER}(-image)`, 'g'), `$1${version}$2`],
  // 前端与脚本里的兜底值: || 'x.y.z'
  [new RegExp(String.raw`(\|\|\s*')${SEMVER}(')`, 'g'), `$1${version}$2`]
];

const FILES = [
  'package.json',
  'server/package.json',
  'web/package.json',
  'desktop/package.json',
  'mobile/capacitor/package.json',
  'mobile/harmony/oh-package.json5',
  'mobile/harmony/entry/oh-package.json5',
  'mobile/harmony/AppScope/app.json5',
  'desktop/src-tauri/tauri.conf.json',
  'desktop/src-tauri/Cargo.toml',
  'server/src/core.js',
  'web/src/state.ts',
  'web/src/views/user/SettingsView.vue',
  'deploy/fnos/long-password-note-offline/manifest',
  'deploy/fnos/long-password-note-offline/cmd/main',
  'deploy/fnos/long-password-note-offline/app/docker/docker-compose.yaml',
  'deploy/docker/Dockerfile',
  'deploy/docker/docker-compose.yml',
  'deploy/docker/build-image.sh',
  'deploy/docker/build-image.ps1',
  'scripts/oci-to-docker-archive.mjs',
  'scripts/build-fnos.mjs'
];

let changed = 0;
for (const rel of FILES) {
  const file = path.join(ROOT, rel);
  if (!fs.existsSync(file)) {
    console.warn(`[sync-version] 跳过（文件不存在）: ${rel}`);
    continue;
  }
  const before = fs.readFileSync(file, 'utf8');
  let after = before;
  for (const [pattern, replacement] of rules) after = after.replace(pattern, replacement);
  if (after !== before) {
    fs.writeFileSync(file, after, 'utf8');
    changed += 1;
    console.log(`[sync-version] ${rel} -> ${version}`);
  }
}
console.log(`[sync-version] 版本 ${version}（versionCode ${versionCode}），更新 ${changed} 个文件`);
console.log('[sync-version] 提示：前端产物需执行 npm run build -w web 才会带上新版本号');
