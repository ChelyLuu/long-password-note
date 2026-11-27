// 一键同步 Web 前端到鸿蒙工程：构建 web/dist → 复制到两处 rawfile/web。
// 目标一（仓库内）：mobile/harmony/entry/src/main/resources/rawfile/web
// 目标二（可选本地编译副本）：通过环境变量 LPN_HARMONY_DIR 指定，未设置则跳过。
// 用法: npm run sync:harmony
//   LPN_HARMONY_DIR=D:\work\LPNHarmony npm run sync:harmony
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const DIST = path.join(ROOT, 'web', 'dist');
const RAWFILE_REL = path.join('entry', 'src', 'main', 'resources', 'rawfile', 'web');
const IN_REPO = path.join(ROOT, 'mobile', 'harmony', RAWFILE_REL);
const EXTRA = process.env.LPN_HARMONY_DIR || '';
const EXTRA_TARGET = path.join(EXTRA, RAWFILE_REL);

function countFiles(dir) {
  let n = 0;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.isDirectory()) n += countFiles(path.join(dir, e.name));
    else n++;
  }
  return n;
}

function syncTo(dest) {
  fs.rmSync(dest, { recursive: true, force: true });
  fs.mkdirSync(dest, { recursive: true });
  fs.cpSync(DIST, dest, { recursive: true });
  console.log(`[sync] ${dest}  (${countFiles(dest)} 个文件)`);
}

async function main() {
  // 1. 构建 web（走根 package.json 的 build 脚本，与桌面/飞牛端一致）
  console.log('[sync] 构建 web ...');
  execFileSync('npm', ['run', 'build', '-w', 'web'], {
    cwd: ROOT,
    stdio: 'inherit',
    shell: process.platform === 'win32'
  });
  if (!fs.existsSync(path.join(DIST, 'index.html'))) {
    throw new Error('构建后缺少 web/dist/index.html');
  }

  // 2. 同步到两处 rawfile
  console.log('[sync] 同步到鸿蒙工程 ...');
  syncTo(IN_REPO);
  if (fs.existsSync(EXTRA)) {
    syncTo(EXTRA_TARGET);
  } else {
    console.warn(`[sync] 跳过可选编译副本（目录不存在）：${EXTRA_TARGET}`);
    console.warn('       如需同步，请设置环境变量 LPN_HARMONY_DIR=<鸿蒙工程根目录>');
  }
  console.log('[sync] 完成。重新在 DevEco 构建 HAP 即可生效。');
}

main().catch((err) => {
  console.error(`[sync] ${err.message}`);
  process.exit(1);
});
