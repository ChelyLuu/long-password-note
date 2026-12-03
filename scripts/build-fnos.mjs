// 飞牛 fnOS 原生服务端应用打包（官方 fnpack 1.2.3）
// 把零依赖 Node 后端、前端静态资源与 Linux x64 Node 运行时注入 app/，
// 由 cmd/main start 直接拉起后端进程；数据写入 TRIM_PKGVAR，不依赖 Docker。
// 用法: node scripts/build-fnos.mjs
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { ensureNodeRuntime } from './prepare-node-linux.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const PKG_REL = 'deploy/fnos/long-password-note';
const PKG_DIR = path.join(ROOT, PKG_REL);
const APP = path.join(PKG_DIR, 'app');
const FNPACK = path.join(ROOT, 'tools', 'fnpack.exe');
const DIST = path.join(ROOT, 'dist');

if (!fs.existsSync(FNPACK)) {
  console.error(`[fpk] 缺少官方打包工具：${FNPACK}`);
  process.exit(1);
}

// fnOS 在 Linux 上执行生命周期脚本，CRLF 会导致 bad interpreter / 命令参数带 \r。
// 打包前把工程内的文本配置与全部 cmd 脚本统一为 LF（二进制与图片不处理）。
const TEXT_FILES = ['manifest', 'config/privilege', 'config/resource', 'wizard/install', 'app/ui/config'];
function normalizeTextFiles() {
  const files = TEXT_FILES.map((f) => path.join(PKG_DIR, f));
  for (const f of fs.readdirSync(path.join(PKG_DIR, 'cmd'))) files.push(path.join(PKG_DIR, 'cmd', f));
  for (const f of files) {
    if (!fs.existsSync(f)) continue;
    const buf = fs.readFileSync(f);
    if (buf.includes(13)) fs.writeFileSync(f, buf.toString('utf8').replace(/\r\n/g, '\n'));
  }
}

function stagePayload() {
  const webDist = path.join(ROOT, 'web', 'dist');
  const serverDir = path.join(ROOT, 'server');
  if (!fs.existsSync(path.join(webDist, 'index.html'))) {
    throw new Error('缺少 web/dist/index.html，请先执行 npm run build');
  }
  for (const f of ['index.js', 'api.js', 'core.js', 'backup-paths.js']) {
    if (!fs.existsSync(path.join(serverDir, 'src', f))) {
      throw new Error(`缺少后端源码 server/src/${f}`);
    }
  }

  const staged = [
    path.join(APP, 'server'),
    path.join(APP, 'web'),
    path.join(APP, 'runtime')
  ];
  for (const p of staged) fs.rmSync(p, { recursive: true, force: true });

  fs.mkdirSync(path.join(APP, 'server', 'src'), { recursive: true });
  fs.copyFileSync(path.join(serverDir, 'package.json'), path.join(APP, 'server', 'package.json'));
  for (const f of fs.readdirSync(path.join(serverDir, 'src'))) {
    if (f.endsWith('.js')) fs.copyFileSync(path.join(serverDir, 'src', f), path.join(APP, 'server', 'src', f));
  }

  fs.mkdirSync(path.join(APP, 'web'), { recursive: true });
  fs.cpSync(webDist, path.join(APP, 'web', 'dist'), { recursive: true });

  fs.mkdirSync(path.join(APP, 'runtime'), { recursive: true });
  return staged;
}

async function main() {
  const staged = stagePayload();
  const nodeBin = await ensureNodeRuntime();
  fs.copyFileSync(nodeBin, path.join(APP, 'runtime', 'node'));

  const manifest = fs.readFileSync(path.join(PKG_DIR, 'manifest'), 'utf8');
  const version = /^version\s*=\s*(.+)$/m.exec(manifest)?.[1]?.trim() || '1.2.24';
  const produced = path.join(ROOT, 'long-password-note.fpk');

  try {
    normalizeTextFiles();
    fs.rmSync(produced, { force: true });
    console.log(`\n[fpk] fnpack build -d ${PKG_REL}`);
    const out = execFileSync(FNPACK, ['build', '-d', PKG_REL], { cwd: ROOT, encoding: 'utf8' });
    process.stdout.write(out);
    if (!/Packing successfully/.test(out) || !fs.existsSync(produced)) {
      throw new Error('fnpack 未成功生成 .fpk');
    }
    fs.mkdirSync(DIST, { recursive: true });
    const dest = path.join(DIST, `long-password-note-${version}.fpk`);
    fs.rmSync(dest, { force: true });
    fs.renameSync(produced, dest);
    console.log(`[fpk] 产物 dist/${path.basename(dest)} (${(fs.statSync(dest).size / 1024 / 1024).toFixed(1)} MB)`);
  } finally {
    for (const p of staged) fs.rmSync(p, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(`[fpk] ${err.message}`);
  process.exit(1);
});
