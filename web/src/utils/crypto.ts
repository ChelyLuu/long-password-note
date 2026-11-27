// 客户端加密工具：PBKDF2 派生密钥 + AES-GCM。密码与明文均不离开浏览器。
function toBin(str: string): Uint8Array {
  const enc = new TextEncoder();
  return enc.encode(str);
}
function toB64(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
  return btoa(s);
}
function fromB64(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

// v2 信封（v2.<迭代次数>.<base64(salt|iv|ct)>）显式携带 PBKDF2 迭代次数，
// 未来可平滑上调；OWASP 2023 建议 PBKDF2-SHA256 ≥ 60 万次。
// 旧数据（纯 base64 信封）按 10 万次解密，无需迁移。
const PBKDF2_ITERATIONS = 600_000;
const LEGACY_PBKDF2_ITERATIONS = 100_000;

async function deriveKey(password: string, salt: Uint8Array, iterations: number): Promise<CryptoKey> {
  const base = await crypto.subtle.importKey('raw', toBin(password), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt, iterations, hash: 'SHA-256' },
    base,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
}

export async function encryptText(password: string, plaintext: string): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveKey(password, salt, PBKDF2_ITERATIONS);
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, toBin(plaintext));
  const buf = new Uint8Array(16 + 12 + ct.byteLength);
  buf.set(salt, 0);
  buf.set(iv, 16);
  buf.set(new Uint8Array(ct), 28);
  return `v2.${PBKDF2_ITERATIONS}.${toB64(buf)}`;
}

export async function decryptText(password: string, envelope: string): Promise<string> {
  let iterations = LEGACY_PBKDF2_ITERATIONS;
  let b64 = envelope;
  if (typeof envelope === 'string' && envelope.startsWith('v2.')) {
    const parts = envelope.split('.');
    iterations = Math.min(Math.max(parseInt(parts[1], 10) || LEGACY_PBKDF2_ITERATIONS, LEGACY_PBKDF2_ITERATIONS), 5_000_000);
    b64 = parts[2];
  }
  const bytes = fromB64(b64);
  const salt = bytes.slice(0, 16);
  const iv = bytes.slice(16, 28);
  const ct = bytes.slice(28);
  const key = await deriveKey(password, salt, iterations);
  const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, ct);
  return new TextDecoder().decode(pt);
}
