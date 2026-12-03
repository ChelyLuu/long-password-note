import { deflateSync } from 'node:zlib';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}
function clamped(v) { return Math.max(0, Math.min(255, Math.round(v))); }

/* 最终 Logo：方案 A「龙鳞盾」，与 web/public/brand/logo-a.svg 逐像素对应 */
const S = 128;
const C0 = [67, 56, 202], C1 = [139, 92, 246], C2 = [219, 39, 119];
const WHITE = [255, 255, 255];
const clamp01 = (v) => Math.max(0, Math.min(1, v));
const blend = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
function shieldHalf(y) {
  if (y < 21 || y > 107) return -1;
  if (y < 33) return 34 * (y - 21) / 12;
  if (y <= 65) return 34;
  return 34 * (1 - ((y - 65) / 42) ** 1.55);
}
function shade(u, v) {
  const x = u * S, y = v * S;
  const r = 30;
  const qx = Math.min(Math.max(x, r), S - r), qy = Math.min(Math.max(y, r), S - r);
  if ((x - qx) ** 2 + (y - qy) ** 2 > r * r) return null;

  const t = clamp01(((x - 8) * 112 + (y - 4) * 120) / (112 * 112 + 120 * 120));
  let col = t < 0.48 ? blend(C0, C1, t / 0.48) : blend(C1, C2, (t - 0.48) / 0.52);
  const hd = Math.hypot(x - 28, y - 15) / 109;
  if (hd < 1) col = blend(col, WHITE, 0.28 * (1 - hd) ** 2);

  const half = shieldHalf(y);
  if (half > 0) {
    const dx = Math.abs(x - 64);
    if (dx <= half) col = blend(col, WHITE, (half - dx < 4 || y < 25 || y > 103) ? 0.72 : 0.16);
  }

  const lw = 5.5;
  for (const base of [53, 69]) {
    let cy = null;
    if (x >= 43 && x <= 64) cy = base - 5 * Math.sin(Math.PI * (x - 43) / 21);
    else if (x > 64 && x <= 85) cy = base + 5 * Math.sin(Math.PI * (x - 64) / 21);
    if (cy !== null && Math.abs(y - cy) <= lw / 2) col = WHITE;
    if (Math.hypot(x - 43, y - base) <= lw / 2 || Math.hypot(x - 85, y - base) <= lw / 2) col = WHITE;
  }

  if (Math.hypot(x - 64, y - 90) <= 5.5) col = WHITE;
  if (y >= 91.5 && y <= 100) {
    const p = (y - 91.5) / 8.5;
    if (x >= 61.4 - 1.3 * p && x <= 66.6 + 1.3 * p) col = WHITE;
  }
  return col;
}

const iconCache = new Map();
function makeIcon(size) {
  if (iconCache.has(size)) return iconCache.get(size);
  const data = Buffer.alloc(size * size * 4);
  const SS = 2;
  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      let r = 0, g = 0, b = 0, cnt = 0;
      for (let sy = 0; sy < SS; sy++) {
        for (let sx = 0; sx < SS; sx++) {
          const c = shade((px + (sx + 0.5) / SS) / size, (py + (sy + 0.5) / SS) / size);
          if (c) { r += c[0]; g += c[1]; b += c[2]; cnt++; }
        }
      }
      const i = (py * size + px) * 4;
      data[i] = cnt ? clamped(r / cnt) : 0;
      data[i + 1] = cnt ? clamped(g / cnt) : 0;
      data[i + 2] = cnt ? clamped(b / cnt) : 0;
      data[i + 3] = Math.round(cnt / (SS * SS) * 255);
    }
  }
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0;
    data.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  const png = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))
  ]);
  iconCache.set(size, png);
  return png;
}

function makeIco(sizes) {
  const images = sizes.map((s) => ({ s, png: makeIcon(s) }));
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); header.writeUInt16LE(1, 2); header.writeUInt16LE(images.length, 4);
  const dir = Buffer.alloc(16 * images.length);
  let offset = 6 + dir.length;
  images.forEach((img, i) => {
    const p = i * 16;
    dir[p] = img.s >= 256 ? 0 : img.s;
    dir[p + 1] = img.s >= 256 ? 0 : img.s;
    dir[p + 2] = 0; dir[p + 3] = 0;
    dir.writeUInt16LE(1, p + 4); dir.writeUInt16LE(32, p + 6);
    dir.writeUInt32LE(img.png.length, p + 8);
    dir.writeUInt32LE(offset, p + 12);
    offset += img.png.length;
  });
  return Buffer.concat([header, dir, ...images.map((i) => i.png)]);
}
function makeIcns(sizes) {
  const types = { 32: 'icp4', 64: 'icp5', 128: 'ic07', 256: 'ic08', 512: 'ic09' };
  const entries = sizes.filter((s) => types[s]).map((s) => {
    const png = makeIcon(s);
    const head = Buffer.alloc(8);
    head.write(types[s], 0, 4, 'ascii');
    head.writeUInt32BE(8 + png.length, 4);
    return Buffer.concat([head, png]);
  });
  const body = Buffer.concat(entries);
  const head = Buffer.alloc(8);
  head.write('icns', 0, 4, 'ascii');
  head.writeUInt32BE(8 + body.length, 4);
  return Buffer.concat([head, body]);
}

const outputs = [];
function write(file, size) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, makeIcon(size));
  outputs.push(`${path.relative(ROOT, file)} (${size}x${size})`);
}
function writeRaw(file, buf, label) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, buf);
  outputs.push(`${path.relative(ROOT, file)} (${label})`);
}
for (const s of [64, 192, 256, 512]) write(path.join(ROOT, 'web/public/icons', `icon-${s}.png`), s);
// 应用市场（AGC）要求 216x216 或 1024x1024，单独输出大图供上架使用
write(path.join(ROOT, 'dist/icon-1024.png'), 1024);
write(path.join(ROOT, 'deploy/fnos/long-password-note/ICON.PNG'), 64);
write(path.join(ROOT, 'deploy/fnos/long-password-note/ICON_256.PNG'), 256);
write(path.join(ROOT, 'deploy/fnos/long-password-note/app/ui/images/icon-64.png'), 64);
write(path.join(ROOT, 'deploy/fnos/long-password-note/app/ui/images/icon-256.png'), 256);
write(path.join(ROOT, 'desktop/icons/icon.png'), 512);
write(path.join(ROOT, 'desktop/icons/32x32.png'), 32);
write(path.join(ROOT, 'desktop/icons/128x128.png'), 128);
write(path.join(ROOT, 'desktop/icons/icon@2x.png'), 512);
writeRaw(path.join(ROOT, 'desktop/icons/icon.ico'), makeIco([32, 64, 128, 256]), 'ICO');
writeRaw(path.join(ROOT, 'desktop/icons/icon.icns'), makeIcns([32, 64, 128, 256, 512]), 'ICNS');
write(path.join(ROOT, 'mobile/capacitor/android/app/src/main/res/mipmap-xxxhdpi/ic_launcher.png'), 192);
write(path.join(ROOT, 'mobile/harmony/AppScope/resources/base/media/app_icon.png'), 192);
write(path.join(ROOT, 'mobile/harmony/entry/src/main/resources/base/media/icon.png'), 192);
console.log('[icons] 已生成:\n' + outputs.join('\n'));
