// 为飞牛 fnOS 原生服务端应用准备内置的 Linux x64 Node 运行时。
// 后端只依赖 Node 标准库，因此官方发行包里只需要 bin/node 这一个可执行文件。
// 运行时缓存在 dist/runtime/（已被 .gitignore 忽略），也可用 LPN_NODE_BIN 指定本地文件。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const VERSION = '22.14.0';
const MEMBER = `node-v${VERSION}-linux-x64`;
const ARCHIVE = `${MEMBER}.tar.xz`;
const DOWNLOAD_URL = `https://nodejs.org/dist/v${VERSION}/${ARCHIVE}`;
const SHA256 = '69b09dba5c8dcb05c4e4273a4340db1005abeafe3927efda2bc5b249e80437ec';

const CACHE = path.join(ROOT, 'dist', 'runtime');
const ARCHIVE_PATH = path.join(CACHE, ARCHIVE);
const EXTRACT_DIR = path.join(CACHE, MEMBER);
const TARGET = path.join(CACHE, 'node');

export async function ensureNodeRuntime() {
  fs.mkdirSync(CACHE, { recursive: true });

  if (process.env.LPN_NODE_BIN) {
    const src = path.resolve(process.env.LPN_NODE_BIN);
    if (!fs.existsSync(src)) throw new Error(`LPN_NODE_BIN 指向的文件不存在：${src}`);
    fs.copyFileSync(src, TARGET);
    console.log(`[node] 使用本地运行时 ${src}`);
    return TARGET;
  }

  if (fs.existsSync(TARGET) && fs.statSync(TARGET).size > 10 * 1024 * 1024) {
    return TARGET;
  }

  if (!fs.existsSync(ARCHIVE_PATH)) {
    console.log(`[node] 下载 ${DOWNLOAD_URL}`);
    const res = await fetch(DOWNLOAD_URL);
    if (!res.ok) throw new Error(`下载失败：HTTP ${res.status}`);
    const buf = Buffer.from(await res.arrayBuffer());
    const hash = crypto.createHash('sha256').update(buf).digest('hex');
    if (hash !== SHA256) throw new Error(`SHA256 校验失败：${hash}，期望 ${SHA256}`);
    fs.writeFileSync(ARCHIVE_PATH, buf);
    console.log(`[node] 校验通过 (${(buf.length / 1024 / 1024).toFixed(1)} MB)`);
  }

  fs.rmSync(EXTRACT_DIR, { recursive: true, force: true });
  execFileSync('tar', ['-xf', ARCHIVE_PATH, '-C', CACHE, `${MEMBER}/bin/node`], { stdio: 'inherit' });
  const extracted = path.join(EXTRACT_DIR, 'bin', 'node');
  if (!fs.existsSync(extracted)) throw new Error(`解压结果中缺少 ${MEMBER}/bin/node`);
  fs.copyFileSync(extracted, TARGET);
  fs.rmSync(EXTRACT_DIR, { recursive: true, force: true });
  console.log(`[node] 内置运行时就绪 (${(fs.statSync(TARGET).size / 1024 / 1024).toFixed(1)} MB)`);
  return TARGET;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  ensureNodeRuntime().catch((err) => {
    console.error(`[node] ${err.message}`);
    process.exit(1);
  });
}
