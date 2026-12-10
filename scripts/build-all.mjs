#!/usr/bin/env node
/**
 * 一键打包龙密记全平台产物。
 *
 * 用法：
 *   node scripts/build-all.mjs              # 打包全部
 *   node scripts/build-all.mjs --targets=harmony,tauri   # 只打包鸿蒙 + 桌面
 *   node scripts/build-all.mjs --clean      # 构建后清理各端中间产物节约硬盘
 *   node scripts/build-all.mjs --no-collect # 只构建，不把产物复制到根 dist/
 *
 * 各 target：
 *   web      → web/dist/（前端静态资源，其他 target 依赖它）
 *   harmony  → .app 应用包（鸿蒙 NEXT，assembleApp；需要 DevEco Studio + LPN_HARMONY_DIR / DEVECO_SDK_HOME / JAVA_HOME）
 *   tauri    → MSI + NSIS 安装包 + portable exe（Windows 桌面，需要 Rust / Tauri）
 *   fpk      → .fpk（飞牛 fnOS，需要 tools/fnpack.exe）
 *   all      → 全部（依赖链自动先 build web）
 *
 * 版本号来源：deploy/fnos/long-password-note/manifest 的 version= 字段。
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const DIST = path.join(ROOT, 'dist');
const MANIFEST = path.join(ROOT, 'deploy', 'fnos', 'long-password-note', 'manifest');

// --- 参数解析 ---
const args = process.argv.slice(2).reduce((acc, a) => {
  const [k, v] = a.split('=');
  acc[k.replace(/^--/, '')] = v ?? true;
  return acc;
}, {});

const TARGETS_ALL = ['web', 'harmony', 'tauri', 'fpk'];

if (args.help || args.h) {
  console.log(`龙密记一键打包脚本

用法：node scripts/build-all.mjs [选项]

选项：
  --targets=<targets>  要构建的平台，逗号分隔。默认 all。
                       可选值：web, harmony, tauri, fpk, all
                       web 是其他平台的依赖，指定时会自动先 build。
  --clean              构建后清理各端中间产物节约硬盘空间。
                       保留 node_modules / Cargo 编译缓存，下次构建快。
  --no-collect         只构建，不把最终产物复制到根 dist/（调试用）。
  -h, --help           显示本帮助。

示例：
  node scripts/build-all.mjs                            # 全部平台
  node scripts/build-all.mjs --targets=harmony,tauri    # 鸿蒙 + 桌面
  node scripts/build-all.mjs --clean                    # 全部 + 清理中间产物
  npm run build:all                                     # 同上（快捷入口）
  npm run build:all:clean                               # 同上 + --clean

依赖：
  harmony → DevEco Studio（LPN_HARMONY_DIR / JAVA_HOME / DEVECO_SDK_HOME）
  tauri   → Rust toolchain（Windows）
  fpk     → tools/fnpack.exe（飞牛 fnOS 打包工具）

版本号来源：deploy/fnos/long-password-note/manifest 的 version= 字段。`);
  process.exit(0);
}

const targetArg = (args.targets || 'all').toLowerCase();
const selected = targetArg === 'all'
  ? new Set(TARGETS_ALL)
  : new Set(targetArg.split(',').map((s) => s.trim()).filter(Boolean));
const doCollect = args.collect !== false; // 默认 true
const doClean = !!args.clean;

// --- 版本号 ---
function readVersion() {
  if (!fs.existsSync(MANIFEST)) throw new Error(`找不到 manifest：${MANIFEST}`);
  const m = /^version\s*=\s*(\S+)\s*$/m.exec(fs.readFileSync(MANIFEST, 'utf8'));
  if (!m) throw new Error('manifest 中找不到 version=');
  if (!/^\d+\.\d+\.\d+$/.test(m[1])) throw new Error(`非法版本号：${m[1]}`);
  return m[1];
}
const VERSION = readVersion();
console.log(`\n===== 龙密记 v${VERSION} 一键打包 =====\n`);
console.log(`目标：${[...selected].join(', ') || '(无)'}`);
console.log(`收集到 dist/：${doCollect}`);
console.log(`构建后清理中间产物：${doClean}`);

// --- 工具 ---
function run(cmd, argsArr, opts = {}) {
  console.log(`\n> ${cmd} ${argsArr.join(' ')}${opts.cwd ? `  (cwd=${path.relative(ROOT, opts.cwd)})` : ''}`);
  execFileSync(cmd, argsArr, { stdio: 'inherit', shell: process.platform === 'win32', cwd: opts.cwd || ROOT, ...opts });
}
function runNpm(argsArr, opts) { run('npm', argsArr, opts); }
function fileMB(p) { return (fs.statSync(p).size / 1024 / 1024).toFixed(2); }
function ensureDir(p) { fs.mkdirSync(p, { recursive: true }); }

// --- 各端构建 ---
async function buildWeb() {
  console.log('\n--- [web] 构建前端 ---');
  runNpm(['run', 'build', '-w', 'web']);
  const idx = path.join(ROOT, 'web', 'dist', 'index.html');
  if (!fs.existsSync(idx)) throw new Error('web/dist/index.html 不存在');
  console.log(`[web] 完成（${fileMB(idx)} MB index.html，整体 dist/ ${fs.readdirSync(path.join(ROOT, 'web', 'dist')).length} 项）`);
}

function buildFpk() {
  console.log('\n--- [fpk] 飞牛 fnOS 原生包 ---');
  // sync-version 已经由 build-fnos.mjs 内部调用，web build 也会调
  run('node', ['scripts/build-fnos.mjs']);
  // build-fnos 已经把产物 mv 到 dist/long-password-note-{v}.fpk 了
  const f = path.join(DIST, `long-password-note-${VERSION}.fpk`);
  if (!fs.existsSync(f)) throw new Error(`dist/ 找不到 ${path.basename(f)}`);
  console.log(`[fpk] 完成 → ${path.basename(f)} (${fileMB(f)} MB)`);
}

function buildHarmony() {
  console.log('\n--- [harmony] 鸿蒙应用包 .app ---');
  const HARMONY_DIR = process.env.LPN_HARMONY_DIR || path.join(ROOT, 'mobile', 'harmony');
  if (!fs.existsSync(HARMONY_DIR)) {
    console.warn(`[harmony] 目标目录不存在：${HARMONY_DIR}，跳过`);
    return { skipped: true };
  }
  const JAVA_HOME = process.env.JAVA_HOME;
  const DEVECO_SDK_HOME = process.env.DEVECO_SDK_HOME;
  const hvigorw = process.platform === 'win32'
    ? path.join(DEVECO_SDK_HOME || '', '..', 'tools', 'hvigor', 'bin', 'hvigorw.js')
    : 'hvigorw';
  // sync web → rawfile（脚本内自带 web build + 版本号同步到编译副本）
  run('node', ['scripts/sync-harmony-web.mjs']);
  // 编 .app 应用包（assembleApp；assembleHap 只产出模块级 .hap）
  console.log(`\n> hvigorw assembleApp (cwd=${HARMONY_DIR})`);
  const env = { ...process.env };
  // hvigor 的 PackageHap 阶段 spawn java 子进程，必须能在 PATH 找到 java.exe
  const jdkBin = JAVA_HOME ? path.join(JAVA_HOME, 'bin') : '';
  const pathKey = Object.keys(process.env).find(k => k.toLowerCase() === 'path');
  const existingPath = pathKey ? env[pathKey] || '' : '';
  if (jdkBin) env[pathKey || 'PATH'] = `${jdkBin}${path.delimiter}${existingPath}`;
  execFileSync('node', [hvigorw, 'assembleApp', '--mode', 'project', '-p', 'product=default', '--no-daemon'], {
    cwd: HARMONY_DIR, stdio: 'inherit', env,
    shell: false
  });
  // 产物在项目根级 build/outputs/default/*-signed.app
  const outDir = path.join(HARMONY_DIR, 'build', 'outputs', 'default');
  const signed = fs.existsSync(outDir) ? fs.readdirSync(outDir).filter((f) => f.endsWith('-signed.app')) : [];
  if (!signed.length) throw new Error(`未找到已签名 .app 产物：${outDir}`);
  const app = path.join(outDir, signed[0]);
  console.log(`[harmony] 完成 → ${path.basename(app)} (${fileMB(app)} MB)`);
  return { app, harmonyDir: HARMONY_DIR };
}

function buildTauri() {
  console.log('\n--- [tauri] Windows 桌面 ---');
  runNpm(['run', 'build'], { cwd: path.join(ROOT, 'desktop') });
  const base = path.join(ROOT, 'desktop', 'src-tauri', 'target', 'release');
  const msi = fs.readdirSync(path.join(base, 'bundle', 'msi')).filter((f) => f.endsWith('.msi')).map((f) => path.join(base, 'bundle', 'msi', f))[0];
  const nsis = fs.readdirSync(path.join(base, 'bundle', 'nsis')).filter((f) => f.endsWith('.exe')).map((f) => path.join(base, 'bundle', 'nsis', f))[0];
  const exe = path.join(base, 'long-password-note.exe');
  if (!msi || !nsis || !fs.existsSync(exe)) throw new Error('Tauri 构建产物不全');
  console.log(`[tauri] 完成 → ${path.basename(msi)} / ${path.basename(nsis)} / ${path.basename(exe)}`);
  return { msi, nsis, exe, base };
}

// --- 收集 ---
function collect(name, from, to) {
  if (!fs.existsSync(from)) { console.warn(`[collect] 源不存在跳过：${from}`); return; }
  ensureDir(path.dirname(to));
  fs.rmSync(to, { force: true });
  fs.copyFileSync(from, to);
  console.log(`[collect] ${name}: ${path.basename(to)} (${fileMB(to)} MB)`);
}
function collectHarmonyZip(appSrc, destZip, innerName) {
  if (!fs.existsSync(appSrc)) return;
  ensureDir(path.dirname(destZip));
  if (fs.existsSync(destZip)) fs.rmSync(destZip);
  // 复制到临时目录，并按归档命名（long-password-note-x.y.z.app）
  const tmpDir = `${destZip}.tmp`;
  fs.rmSync(tmpDir, { recursive: true, force: true });
  fs.mkdirSync(tmpDir, { recursive: true });
  fs.copyFileSync(appSrc, path.join(tmpDir, innerName));
  if (process.platform === 'win32') {
    const ps = `Add-Type -AssemblyName System.IO.Compression.FileSystem; [System.IO.Compression.ZipFile]::CreateFromDirectory('${tmpDir.replace(/\\/g, '\\\\')}', '${destZip.replace(/\\/g, '\\\\')}')`;
    execFileSync('powershell.exe', ['-NoProfile', '-Command', ps], { stdio: 'inherit' });
  } else {
    run('zip', ['-r', destZip, '.'], { cwd: tmpDir });
  }
  fs.rmSync(tmpDir, { recursive: true, force: true });
  console.log(`[collect] harmony-zip: ${path.basename(destZip)} (含 ${innerName}, ${fileMB(destZip)} MB)`);
}

function collectAll(results) {
  console.log('\n===== 收集到根 dist/ =====');
  ensureDir(DIST);
  // fpk 已在 dist/（build-fnos.mjs 内部 mv 的）
  if (results.fpk) {
    const f = path.join(DIST, `long-password-note-${VERSION}.fpk`);
    if (fs.existsSync(f)) console.log(`[collect] fpk 已就位：${path.basename(f)}`);
  }
  if (results.tauri) {
    const { msi, nsis, exe } = results.tauri;
    // 中文文件名 → 统一英文前缀（和历史归档对齐）
    collect('tauri-msi', msi, path.join(DIST, `LongPasswordNote_${VERSION}_x64.msi`));
    collect('tauri-setup', nsis, path.join(DIST, `LongPasswordNote_${VERSION}_x64-setup.exe`));
    collect('tauri-exe', exe, path.join(DIST, 'long-password-note.exe'));
  }
  if (results.harmony?.app) {
    const app = results.harmony.app;
    collect('harmony-app', app, path.join(DIST, `long-password-note-${VERSION}.app`));
    collectHarmonyZip(app, path.join(DIST, `long-password-note-${VERSION}-harmony.zip`), `long-password-note-${VERSION}.app`);
  }
}

// --- 清理 ---
function rmIfExist(p) {
  if (fs.existsSync(p)) { fs.rmSync(p, { recursive: true, force: true }); return true; }
  return false;
}
function cleanup(results) {
  console.log('\n===== 清理中间产物 =====');
  if (selected.has('web')) {
    if (rmIfExist(path.join(ROOT, 'web', 'dist'))) console.log('[clean] web/dist');
    if (rmIfExist(path.join(ROOT, 'web', '.vite'))) console.log('[clean] web/.vite');
  }
  if (selected.has('harmony') && results.harmony?.harmonyDir) {
    const d = results.harmony.harmonyDir;
    // assembleApp 产物在项目根 build/，模块中间产物在 entry/build/；
    // 只清构建输出，不动 oh_modules / .hvigor 这些缓存（下次构建需要）
    if (rmIfExist(path.join(d, 'build'))) console.log('[clean] harmony/build (应用包产物)');
    if (rmIfExist(path.join(d, 'entry', 'build'))) console.log('[clean] harmony/entry/build (模块产物)');
  }
  if (selected.has('tauri') && results.tauri?.base) {
    const base = results.tauri.base;
    // 清 bundle 目录（MSI/NSIS 打包输出）和 portabe exe；保留 .dll / .pdb / build/obj 这些编译缓存
    if (rmIfExist(path.join(base, 'bundle'))) console.log('[clean] tauri/target/release/bundle (安装包)');
    if (fs.existsSync(path.join(base, 'long-password-note.exe'))) { fs.rmSync(path.join(base, 'long-password-note.exe'), { force: true }); console.log('[clean] tauri/target/release/*.exe (已收集)'); }
    // 可选：清 WIX 中间文件
    rmIfExist(path.join(base, 'wix'));
  }
  // fpk：产物在 dist/ 已经是最终的，deploy/fnos/*/app/ 在 build-fnos 内部 finally 已经清了
  console.log('[clean] 完成。编译缓存（node_modules / cargo target/build / .hvigor）保留，下次构建更快。');
}

// --- 主流程 ---
const results = {};
// 依赖链：harmony 和 fpk 内部都已经会 build web；tauri 也依赖 web dist
// 但如果用户只说 --targets=tauri，desktop prebuild.mjs 也会调 npm run build -w web
// 这里显式在最前面 build web 保证可用
if (selected.has('web') || selected.has('harmony') || selected.has('tauri') || selected.has('fpk')) {
  await buildWeb();
}
if (selected.has('harmony')) results.harmony = buildHarmony();
if (selected.has('tauri')) results.tauri = buildTauri();
if (selected.has('fpk')) results.fpk = buildFpk();

if (doCollect && Object.keys(results).length > 0) collectAll(results);
if (doClean) cleanup(results);

// 更新 release.json（扫 dist/ 产物生成 GitHub 下载地址）
if (doCollect) {
  console.log('\n===== 更新 release.json =====');
  run('node', ['scripts/build-release-json.mjs', `--tag=v${VERSION}`]);
}

// --- 最终产物清单 ---
console.log('\n===== 最终 dist/ 1.3.6 产物 =====');
if (fs.existsSync(DIST)) {
  const vFiles = fs.readdirSync(DIST).filter((f) => f.includes(VERSION) || f === 'long-password-note.exe');
  vFiles.sort().forEach((f) => {
    const p = path.join(DIST, f);
    console.log(`  ${f.padEnd(48)} ${fileMB(p)} MB`);
  });
  if (vFiles.length === 0) console.log('  (无 1.3.6 产物)');
}
console.log('\n完成 ✅\n');
