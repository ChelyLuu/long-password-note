// 打包后扫描 dist/ 产物并更新 release.json
// 调用方式：node scripts/build-release-json.mjs [--dist=path] [--repo=owner/name] [--tag=vX.Y.Z]
// 默认值：dist=./dist, repo=ChelyLuu/long-password-note, tag=v{manifest.version}
import { readFileSync, writeFileSync, existsSync, mkdirSync, readdirSync, statSync } from 'node:fs';
import { join, dirname, relative, resolve, basename } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '..');

function parseArgs(argv) {
  const args = { dist: join(ROOT, 'dist'), repo: 'ChelyLuu/long-password-note', tag: null };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--dist=')) args.dist = a.slice(7);
    else if (a.startsWith('--repo=')) args.repo = a.slice(7);
    else if (a.startsWith('--tag=')) args.tag = a.slice(6);
  }
  return args;
}

// 读取 manifest（版本单一权威源）
function readManifest() {
  const manifestPath = join(ROOT, 'deploy/fnos/long-password-note/manifest');
  if (!existsSync(manifestPath)) return null;
  const text = readFileSync(manifestPath, 'utf8');
  const m = text.match(/^version\s*=\s*["']?([^"'\s]+)["']?/m);
  return m ? m[1] : null;
}

// 扫描目录（不递归）
function listFiles(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).map(f => join(dir, f)).filter(p => {
    try { return statSync(p).isFile(); } catch { return false; }
  });
}

// 匹配规则：返回 { key, url } 或 null
function classify(filename, version, repo, tag) {
  const url = `${tag ? `https://github.com/${repo}/releases/download/${tag}` : 'https://github.com/' + repo + '/releases/latest/download'}/${filename}`;
  const v = version.replace(/^v/, '');
  // Windows 安装包：优先 setup.exe → msi → portable
  if (/LongPasswordNote_.*setup\.exe$/i.test(filename)) return { key: 'windows-x64-setup', url };
  if (/LongPasswordNote_.*\.msi$/i.test(filename))        return { key: 'windows-x64-msi', url };
  if (filename.toLowerCase() === 'long-password-note.exe') return { key: 'portable', url };
  // 鸿蒙 .app / .zip / .hap
  if (/long-password-note-.*\.app$/i.test(filename))      return { key: 'harmony-app', url };
  if (/long-password-note-.*\.zip$/i.test(filename))      return { key: 'harmony-app', url }; // zip 内含 .app
  if (/long-password-note-.*\.hap$/i.test(filename))     return { key: 'harmony-app', url };
  // 飞牛 fpk
  if (/long-password-note-.*\.fpk$/i.test(filename))     return { key: 'fnos-fpk', url };
  return null;
}

function main() {
  const args = parseArgs(process.argv);
  const version = readManifest() || '0.0.0';
  const tag = args.tag || `v${version}`;
  console.log(`[release-json] version=${version} tag=${tag}`);

  // 读取 / 新建 release.json
  const releasePath = join(ROOT, 'release.json');
  let manifest = {};
  if (existsSync(releasePath)) {
    try { manifest = JSON.parse(readFileSync(releasePath, 'utf8')); } catch {}
  }
  // 保留旧值 / 填充默认
  const prevNotes = manifest.notes || '';
  const prevPub = manifest.pub_date || new Date().toISOString().slice(0, 10);
  manifest = {
    ...manifest,
    version,
    notes: prevNotes,
    pub_date: prevPub,
    downloads: { ...(manifest.downloads || {}) }
  };

  // 扫描 dist
  const files = listFiles(args.dist);
  console.log(`[release-json] scanning ${args.dist} (${files.length} files)`);
  const seenKeys = new Set();
  for (const f of files) {
    const c = classify(basename(f), version, args.repo, tag);
    if (!c) continue;
    // 同类型多个文件时，保留最匹配的（setup 优先于 msi 优先于 portable）
    // classify 里已经按优先级匹配，但 dist 里可能同时存在多个同名 key，保留最后一个即可
    manifest.downloads[c.key] = c.url;
    seenKeys.add(c.key);
    console.log(`  ✓ ${c.key} ← ${basename(f)}`);
  }

  // 清理已不存在的旧 downloads 条目
  const allowed = ['windows-x64-setup', 'windows-x64-msi', 'portable', 'harmony-app', 'fnos-fpk'];
  for (const k of Object.keys(manifest.downloads)) {
    if (!allowed.includes(k)) delete manifest.downloads[k];
  }

  writeFileSync(releasePath, JSON.stringify(manifest, null, 2) + '\n', 'utf8');
  console.log(`[release-json] written → ${relative(ROOT, releasePath)}`);
  console.log(`[release-json] downloads:`, Object.keys(manifest.downloads).join(', ') || '(empty)');
}

main();
