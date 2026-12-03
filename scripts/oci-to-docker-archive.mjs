// 将 Docker Desktop / containerd 导出的 OCI(含 manifest.json) 镜像 tar，
// 转换为旧版 docker load 也能识别的经典 docker-archive（层解压为未压缩 tar）。
import fs from 'node:fs';
import zlib from 'node:zlib';

const [, , input, output] = process.argv;
if (!input || !output) {
  console.error('用法: node scripts/oci-to-docker-archive.mjs <输入.tar> <输出.tar>');
  process.exit(1);
}

function parseTar(buf) {
  const entries = new Map();
  let off = 0;
  while (off + 512 <= buf.length) {
    const header = buf.subarray(off, off + 512);
    let zero = true;
    for (let i = 0; i < 512; i++) { if (header[i] !== 0) { zero = false; break; } }
    if (zero) { off += 512; continue; }
    const rawName = header.subarray(0, 100).toString('utf8').replace(/\0.*$/, '');
    if (!rawName) break;
    const sizeStr = header.subarray(124, 136).toString('utf8').replace(/\0.*$/, '').trim();
    const size = parseInt(sizeStr, 8) || 0;
    const type = header[156];
    off += 512;
    if ((type === 0x30 || type === 0x00) && off + size <= buf.length) {
      entries.set(rawName, buf.subarray(off, off + size));
    }
    off += Math.ceil(size / 512) * 512;
  }
  return entries;
}

function octal(value, len) {
  return value.toString(8).padStart(len - 1, '0') + '\0';
}
function tarHeader(name, size, mode) {
  const h = Buffer.alloc(512, 0);
  const write = (offset, data, len) => Buffer.from(String(data), 'utf8').copy(h, offset, 0, Math.min(len, Buffer.byteLength(String(data))));
  write(0, name, 100);
  write(100, octal(mode, 8), 8);
  write(108, octal(0, 8), 8);
  write(116, octal(0, 8), 8);
  write(124, octal(size, 12), 12);
  write(136, octal(Math.floor(Date.now() / 1000), 12), 12);
  h.fill(0x20, 148, 156);
  h[156] = 0x30;
  write(257, 'ustar\0', 6);
  write(263, '00', 2);
  write(265, 'lpn', 32);
  write(297, 'lpn', 32);
  let sum = 0;
  for (const b of h) sum += b;
  write(148, sum.toString(8).padStart(6, '0') + '\0 ', 8);
  return h;
}
function padded(buf) {
  const rem = buf.length % 512;
  return rem ? Buffer.concat([buf, Buffer.alloc(512 - rem)]) : buf;
}

const entries = parseTar(fs.readFileSync(input));

let manifestRaw = entries.get('manifest.json');
if (!manifestRaw) {
  // 没有 manifest.json 时从 OCI index 推导
  const index = JSON.parse(entries.get('index.json').toString('utf8'));
  const mDigest = index.manifests[0].digest.replace('sha256:', '');
  const mManifest = JSON.parse(entries.get(`blobs/sha256/${mDigest}`).toString('utf8'));
  const repoTag = index.manifests[0].annotations?.['org.opencontainers.image.ref.name'] || 'long-password-note:1.2.24';
  const name = index.manifests[0].annotations?.['io.containerd.image.name'] || 'docker.io/library/long-password-note:1.2.24';
  const tagged = name.replace('docker.io/library/', '').replace(/:[^/:]+$/, `:${repoTag}`);
  manifestRaw = Buffer.from(JSON.stringify([{
    Config: `blobs/sha256/${mManifest.config.digest.replace('sha256:', '')}`,
    RepoTags: [tagged.includes(':') ? tagged : `${tagged}:latest`],
    Layers: mManifest.layers.map((l) => `blobs/sha256/${l.digest.replace('sha256:', '')}`)
  }]));
}

const manifest = JSON.parse(manifestRaw.toString('utf8'));
const m = manifest[0];
const repoTag = m.RepoTags?.[0] || 'long-password-note:1.2.24';
const [repoName, repoTagName] = repoTag.includes(':') ? [repoTag.slice(0, repoTag.lastIndexOf(':')), repoTag.slice(repoTag.lastIndexOf(':') + 1)] : [repoTag, 'latest'];

const configPath = m.Config;
const configBuf = entries.get(configPath);
if (!configBuf) throw new Error(`找不到 config: ${configPath}`);
const configId = configPath.replace(/^.*\//, '');

const files = [];
files.push({ name: 'manifest.json', data: Buffer.from(JSON.stringify([{
  Config: 'config.json',
  RepoTags: [repoTag],
  Layers: m.Layers.map((_, i) => `layer-${i}.tar`)
}])) });
files.push({ name: 'repositories', data: Buffer.from(JSON.stringify({ [repoName]: { [repoTagName]: configId } })) });
files.push({ name: 'config.json', data: configBuf });

m.Layers.forEach((p, i) => {
  let raw = entries.get(p);
  if (!raw) throw new Error(`找不到层: ${p}`);
  if (raw[0] === 0x1f && raw[1] === 0x8b) raw = zlib.gunzipSync(raw);
  files.push({ name: `layer-${i}.tar`, data: raw });
});

const chunks = [];
for (const f of files) {
  if (f.name.length > 99) throw new Error(`路径过长: ${f.name}`);
  chunks.push(tarHeader(f.name, f.data.length, 0o644));
  chunks.push(padded(f.data));
  console.log(`  + ${f.name} (${(f.data.length / 1024 / 1024).toFixed(1)} MB)`);
}
chunks.push(Buffer.alloc(1024));
fs.writeFileSync(output, Buffer.concat(chunks));
console.log(`\n[converter] 已生成经典 docker-archive: ${output} (${(fs.statSync(output).size / 1024 / 1024).toFixed(1)} MB)`);
