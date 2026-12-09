import {
  randomBytes, scryptSync, createCipheriv, createDecipheriv,
  createHash, timingSafeEqual, createHmac
} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = fileURLToPath(new URL('../../', import.meta.url));
export const DATA_DIR = process.env.AEGIS_DATA_DIR
  ? path.resolve(process.env.AEGIS_DATA_DIR)
  : path.join(ROOT, 'data');
export const WEB_DIST = path.join(ROOT, 'web', 'dist');

function parseEnvPathList(value) {
  const s = String(value ?? '').trim();
  if (!s) return [];
  // Linux 绝对路径用 : 分隔；Windows 用 ;（避免把盘符切开）
  const parts = s.includes(';') ? s.split(';') : (s.startsWith('/') ? s.split(':') : [s]);
  return parts.map((x) => x.trim()).filter(Boolean);
}

// 飞牛 fnOS 的 data-share「应用文件/long-password-note/backup」由 TRIM_DATA_SHARE_PATHS
// 注入真实绝对路径。默认备份目录优先落到这里，避免写进私有的 @appdata 目录。
export function fnosShareBackupPath() {
  const list = parseEnvPathList(process.env.TRIM_DATA_SHARE_PATHS || process.env.AEGIS_DATA_SHARE_PATHS || '');
  if (!list.length) return '';
  const norm = (p) => p.replace(/\\/g, '/').replace(/\/+$/, '');
  const exact = list.find((p) => /\/long-password-note\/backup$/i.test(norm(p)))
    || list.find((p) => /\/backup$/i.test(norm(p)));
  if (exact) return path.resolve(norm(exact));
  return path.resolve(path.join(norm(list[0]), 'backup'));
}

export function defaultBackupBasePath() {
  const fromEnv = process.env.AEGIS_BACKUP_DIR;
  if (fromEnv && fromEnv.trim()) return path.resolve(fromEnv);
  const share = fnosShareBackupPath();
  if (share) return share;
  if (process.platform === 'win32') {
    const base = process.env.ProgramData || 'C:\\ProgramData';
    return path.join(base, 'LongPasswordNote', 'backups');
  }
  return '/data/backups';
}
export function checkPathWritable(p) {
  try {
    fs.mkdirSync(p, { recursive: true });
    const probe = path.join(p, '.lpn-write-test');
    fs.writeFileSync(probe, 'ok');
    fs.unlinkSync(probe);
    return { ok: true };
  } catch (e) { return { ok: false, error: e.message }; }
}
const DB_FILE = path.join(DATA_DIR, 'store.aegis');
const KEY_FILE = path.join(DATA_DIR, 'secret.key');

export const now = () => new Date().toISOString();
export const uid = (prefix = '') => prefix + Date.now().toString(36) + randomBytes(5).toString('hex');
export const token = () => randomBytes(32).toString('hex');

// 由主密钥字符串派生 32 字节密钥：若内容恰为「解码后 32 字节的 base64」则视为原始密钥，
// 否则对其做 sha256。注意：该派生公式必须保持向后兼容，不得随意更改，否则已加密数据无法解密。
function deriveSecretFromEnv(env) {
  const raw = Buffer.from(env.trim(), 'base64');
  return raw.length === 32 ? raw : createHash('sha256').update(env.trim()).digest();
}
function loadSecret() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const env = process.env.AEGIS_SECRET;
  const envKey = env && env.trim() ? deriveSecretFromEnv(env) : null;

  // 已持久化的密钥优先：保证即使环境变量缺失 / 被改，也能启动并用它解密既有数据。
  if (fs.existsSync(KEY_FILE)) {
    const k = Buffer.from(fs.readFileSync(KEY_FILE, 'utf8').trim(), 'base64');
    if (k.length === 32) return k;
  }
  // 无 secret.key：若环境变量提供了主密钥，则派生并持久化为 secret.key，
  // 从此密钥不再依赖环境变量每次都到场（避免重启后 AEGIS_SECRET 未注入导致无法启动）。
  if (envKey) {
    fs.writeFileSync(KEY_FILE, envKey.toString('base64'), { mode: 0o600 });
    return envKey;
  }
  // 既无 secret.key 也无环境变量：已有数据则报错（禁止静默重建，否则旧数据永久无法解密），否则自动生成。
  if (fs.existsSync(DB_FILE)) {
    throw new Error('检测到数据文件 data/store.aegis 但缺少 data/secret.key。请恢复该密钥文件（或从备份一并还原 secret.key 与 store.aegis），否则数据将无法解密。');
  }
  const k = randomBytes(32);
  fs.writeFileSync(KEY_FILE, k.toString('base64'), { mode: 0o600 });
  return k;
}
export let SECRET = loadSecret();

// ---- 密钥管理（备份与恢复页）：导出 / 导入恢复密钥 ----
// 采用方案 A：SECRET 改为模块级可变绑定，导入密钥时就地重载，
// 使内存中的加密密钥与刚写入的 secret.key 立即一致，无需重启进程。
export function readSecretKeyFile() {
  try { return fs.readFileSync(KEY_FILE, 'utf8').trim(); }
  catch { throw new Error('尚未生成密钥文件，请先启动服务以生成'); }
}
export function dataFileExists() { return fs.existsSync(DB_FILE); }
// 用给定 base64 密钥能否解密现有 store.aegis（用于导入时判断是否与当前数据配套）
export function dataDecryptsWith(b64Key) {
  let k;
  try { k = Buffer.from(String(b64Key).trim(), 'base64'); } catch { return false; }
  if (k.length !== 32) return false;
  try {
    const parsed = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
    JSON.parse(aesDec(k, parsed).toString('utf8'));
    return true;
  } catch { return false; }
}
export function deleteDataFile() { try { fs.unlinkSync(DB_FILE); } catch { /* 文件不存在 */ } }
export function writeSecretKey(b64) {
  const k = Buffer.from(String(b64).trim(), 'base64');
  if (k.length !== 32) throw new Error('无效的密钥：解码后长度必须为 32 字节');
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(KEY_FILE, k.toString('base64'), { mode: 0o600 });
  SECRET = k;
  return k;
}

function aesEnc(key, buf) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const data = Buffer.concat([cipher.update(buf), cipher.final()]);
  return {
    iv: iv.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
    data: data.toString('base64')
  };
}
function aesDec(key, obj) {
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(obj.iv, 'base64'));
  decipher.setAuthTag(Buffer.from(obj.tag, 'base64'));
  return Buffer.concat([decipher.update(Buffer.from(obj.data, 'base64')), decipher.final()]);
}

export const seal = (key, text) => aesEnc(key, Buffer.from(String(text ?? ''), 'utf8'));
export const open = (key, obj) => {
  if (!obj) return '';
  try { return aesDec(key, obj).toString('utf8'); } catch { return ''; }
};
export const sealJSON = (key, value) => seal(key, JSON.stringify(value));
export const openJSON = (key, obj) => {
  const s = open(key, obj);
  if (!s) return null;
  try { return JSON.parse(s); } catch { return null; }
};

// 密钥派生成本：旧账号沿用 LEGACY_KDF（与 Node 默认一致），新账号/改密使用更强的 KDF
export const LEGACY_KDF = { N: 16384, r: 8, p: 1 };
export const KDF = { N: 32768, r: 8, p: 1 };
const kdfOpts = (kdf) => ({
  N: kdf?.N || LEGACY_KDF.N,
  r: kdf?.r || LEGACY_KDF.r,
  p: kdf?.p || LEGACY_KDF.p,
  maxmem: 256 * 1024 * 1024
});
export function hashPassword(password, kdf = KDF) {
  const salt = randomBytes(16);
  const hash = scryptSync(password, Buffer.concat([salt, Buffer.from(':auth')]), 64, kdfOpts(kdf));
  return { salt: salt.toString('base64'), hash: hash.toString('base64'), kdf };
}
export function verifyPassword(password, saltB64, hashB64, kdf) {
  try {
    const h = scryptSync(password, Buffer.concat([Buffer.from(saltB64, 'base64'), Buffer.from(':auth')]), 64, kdfOpts(kdf));
    return timingSafeEqual(h, Buffer.from(hashB64, 'base64'));
  } catch { return false; }
}
// 密码历史复用检测需要“同一密码始终得到同一值”的确定性指纹；
// 普通登录哈希带随机盐，无法用于历史比较，因此单独计算指纹。
// v2 用 HMAC-SHA256（密钥 = 运行时 SECRET）：store.aegis 泄漏而 secret.key 未泄漏时，
// 无法离线彩虹表反推历史密码。旧实现（固定 pepper + 无盐 sha256）的存量条目
// 按旧算法比对，保证升级后历史密码仍可检出复用；新条目一律写 hmac1: 前缀。
export function passwordFingerprint(password) {
  return 'hmac1:' + createHmac('sha256', SECRET).update(String(password)).digest('base64');
}
function legacyPasswordFingerprint(password) {
  return createHash('sha256').update('lpn:pwd-history-v1' + ':' + String(password)).digest('base64');
}
function fingerprintEquals(a, b) {
  const ba = Buffer.from(String(a));
  const bb = Buffer.from(String(b));
  if (ba.length !== bb.length) return false;
  try { return timingSafeEqual(ba, bb); } catch { return false; }
}
export function passwordFingerprintMatch(stored, password) {
  if (typeof stored !== 'string' || !stored) return false;
  return fingerprintEquals(stored, passwordFingerprint(password))
    || fingerprintEquals(stored, legacyPasswordFingerprint(password));
}
export function deriveVaultKey(password, saltB64, kdf) {
  return scryptSync(password, Buffer.concat([Buffer.from(saltB64, 'base64'), Buffer.from(':vault')]), 32, kdfOpts(kdf));
}

export const DEFAULT_PREFS = {
  theme: 'system',
  accent: '#6366f1',
  lang: 'zh-CN',
  density: 'comfortable',
  autoLock: 15,
  clipboardClear: 30,
  maskPassword: true,
  startPage: 'home',
  folders: [],
  accounts: [
    { value: '微信支付', icon: 'wallet' },
    { value: '支付宝', icon: 'wallet' },
    { value: '现金', icon: 'coins' },
    { value: '银行卡', icon: 'creditCard' },
    { value: '信用卡', icon: 'creditCard' }
  ],
  categories: {
    expense: [
      { value: '餐饮', icon: 'coffee' },
      { value: '购物', icon: 'cart' },
      { value: '交通', icon: 'car' },
      { value: '居住', icon: 'home' },
      { value: '娱乐', icon: 'film' },
      { value: '医疗', icon: 'heart' },
      { value: '订阅', icon: 'refresh' },
      { value: '通讯', icon: 'smartphone' },
      { value: '贷款', icon: 'loan' },
      { value: '花呗', icon: 'huabei' },
      { value: '利息', icon: 'interest' },
      { value: '其他', icon: 'receipt' }
    ],
    income: [
      { value: '工资', icon: 'briefcase' },
      { value: '兼职', icon: 'coins' },
      { value: '理财', icon: 'trendingUp' },
      { value: '礼金', icon: 'sparkles' },
      { value: '其他', icon: 'receipt' }
    ]
  },
  vaultCards: true,
  ledgerCards: true
};

// 新增默认分类的迁移清单：只补到老用户缺失的分类，不重新加回用户主动删除的旧分类。
const ADDED_CATEGORY_DEFAULTS = {
  expense: [
    { value: '贷款', icon: 'loan' },
    { value: '花呗', icon: 'huabei' },
    { value: '利息', icon: 'interest' }
  ],
  income: []
};

function cloneCategoryList(list, fallback) {
  const src = Array.isArray(list) ? list : fallback;
  return src.map((item) => typeof item === 'string'
    ? { value: item, icon: 'receipt' }
    : { value: String(item?.value ?? ''), icon: String(item?.icon ?? 'receipt') });
}
function cloneCategories(categories) {
  return {
    expense: cloneCategoryList(categories?.expense, DEFAULT_PREFS.categories.expense),
    income: cloneCategoryList(categories?.income, DEFAULT_PREFS.categories.income)
  };
}

export const NOTE_TYPES = ['sticky', 'memo', 'script', 'novel', 'code', 'meeting', 'diary', 'rich'];
export const BOOK_ICONS = ['book', 'wallet', 'briefcase', 'heart', 'home', 'users', 'coins', 'receipt'];
export const BOOK_COLORS = ['#6366f1', '#0ea5e9', '#10b981', '#f59e0b', '#ec4899', '#8b5cf6'];
export const PRESET_BOOKS = [
  ['公司账簿', 'briefcase', '#0ea5e9'],
  ['人情账簿', 'heart', '#ec4899'],
  ['家庭账簿', 'home', '#10b981']
];

export function makeBook(userId, name = '默认账簿', icon = 'book', color = '#6366f1', isDefault = false) {
  return {
    id: uid('b_'), userId, name: str(name, 60) || '默认账簿',
    icon: BOOK_ICONS.includes(icon) ? icon : 'book',
    color: /^#[0-9a-fA-F]{6}$/.test(color) ? color : '#6366f1',
    isDefault: !!isDefault,
    // 账簿级账户 / 分类实体（v5）：账目通过 id 引用，名称仅作快照
    accounts: [],
    categories: { expense: [], income: [] },
    createdAt: now(), updatedAt: now()
  };
}

// 新账簿的初始账户 / 分类：取创建者的个人偏好作为模板，账户默认归为「共用」
export function bookEntitiesFromPrefs(prefs) {
  const srcAccounts = Array.isArray(prefs?.accounts) && prefs.accounts.length ? prefs.accounts : DEFAULT_PREFS.accounts;
  const srcCategories = prefs?.categories || DEFAULT_PREFS.categories;
  const toAccount = (item) => ({
    id: uid('a_'),
    name: String(item?.value ?? item ?? '').trim().slice(0, 60),
    icon: String(item?.icon ?? 'wallet').slice(0, 30) || 'wallet',
    ownerId: 'shared'
  });
  const toCategory = (item, fallbackIcon) => ({
    id: uid('c_'),
    name: String(item?.value ?? item ?? '').trim().slice(0, 40),
    icon: String(item?.icon ?? fallbackIcon).slice(0, 30) || fallbackIcon
  });
  return {
    accounts: srcAccounts.map(toAccount).filter((a) => a.name),
    categories: {
      expense: (srcCategories.expense || []).map((c) => toCategory(c, 'receipt')).filter((c) => c.name),
      income: (srcCategories.income || []).map((c) => toCategory(c, 'briefcase')).filter((c) => c.name)
    }
  };
}
function str(v, max = 200) { return String(v ?? '').slice(0, max); }

const AVATAR_COLORS = ['#6366f1', '#0ea5e9', '#10b981', '#f59e0b', '#ec4899', '#8b5cf6', '#ef4444', '#14b8a6'];
function pickColor(name) {
  let n = 0;
  for (const ch of name) n = (n * 31 + ch.charCodeAt(0)) >>> 0;
  return AVATAR_COLORS[n % AVATAR_COLORS.length];
}

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
function base32Encode(buf) {
  let bits = 0, value = 0, out = '';
  for (const b of buf) { value = (value << 8) | b; bits += 8; while (bits >= 5) { out += BASE32_ALPHABET[(value >>> (bits - 5)) & 31]; bits -= 5; } }
  if (bits > 0) out += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  return out;
}
function base32Decode(str) {
  const map = {}; for (let i = 0; i < BASE32_ALPHABET.length; i++) map[BASE32_ALPHABET[i]] = i;
  let bits = 0, value = 0; const out = [];
  for (const ch of str.toUpperCase().replace(/=+$/, '')) {
    if (map[ch] === undefined) continue;
    value = (value << 5) | map[ch]; bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 0xff); bits -= 8; }
  }
  return Buffer.from(out);
}
export function totpSecret() { return base32Encode(randomBytes(20)); }
function totpCodeAt(secret, counter, digits = 6) {
  const key = base32Decode(secret);
  const buf = Buffer.alloc(8); buf.writeBigUInt64BE(BigInt(counter));
  const hmac = createHmac('sha1', key).update(buf).digest();
  const offset = hmac[hmac.length - 1] & 0xf;
  return ((hmac.readUInt32BE(offset) & 0x7fffffff) % (10 ** digits)).toString().padStart(digits, '0');
}
export function totpToken(secret) { return totpCodeAt(secret, Math.floor(Date.now() / 1000 / 30)); }
export function verifyTotp(secret, code) {
  const c = Math.floor(Date.now() / 1000 / 30);
  const s = String(code).trim();
  for (let w = -1; w <= 1; w++) if (totpCodeAt(secret, c + w) === s) return true;
  return false;
}
export function totpUri(secret, account, issuer = 'LongPasswordNote') {
  return `otpauth://totp/${encodeURIComponent(issuer)}:${encodeURIComponent(account)}?secret=${secret}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=30`;
}

export function createUser({ username, password, displayName, email = '', role = 'user', escrowEnabled = true }) {
  const p = hashPassword(password);
  const dataKey = randomBytes(32);
  const b64 = dataKey.toString('base64');
  return {
    id: uid('u_'),
    username: username.toLowerCase().trim(),
    displayName: displayName || username,
    email,
    role,
    status: 'active',
    salt: p.salt,
    kdf: p.kdf,
    passwordHash: p.hash,
    keyWrapped: seal(deriveVaultKey(password, p.salt, p.kdf), b64),
    keyEscrow: escrowEnabled ? seal(SECRET, b64) : null,
    avatarColor: pickColor(username),
    prefs: { ...DEFAULT_PREFS, categories: cloneCategories() },
    createdAt: now(),
    lastLoginAt: null,
    lastLoginIp: '',
    failedAttempts: 0,
    lockedUntil: 0,
    passwordChangedAt: now(),
    passwordHistory: [passwordFingerprint(password)],
    mfaSecret: null,
    mfaEnabled: false
  };
}
export const dataKeyFromEscrow = (user) => {
  if (!user.keyEscrow) return null;
  const s = open(SECRET, user.keyEscrow);
  return s ? Buffer.from(s, 'base64') : null;
};
export function dataKeyFromPassword(user, password) {
  const b64 = open(deriveVaultKey(password, user.salt, user.kdf), user.keyWrapped);
  return b64 ? Buffer.from(b64, 'base64') : null;
}
export function setPassword(user, password, opts = {}) {
  const b64 = opts.vaultKeyB64 || open(SECRET, user.keyEscrow);
  if (!b64) throw new Error('无法获取密钥材料：该用户未启用密钥托管且未提供当前密钥，请由其本人登录后自行修改密码');
  const p = hashPassword(password);
  const fp = passwordFingerprint(password);
  const histCount = Number(opts.historyCount);
  if (histCount > 0 && Array.isArray(user.passwordHistory) && user.passwordHistory.some((s) => passwordFingerprintMatch(s, password))) {
    throw new Error('不能复用最近使用过的密码');
  }
  user.salt = p.salt;
  user.kdf = p.kdf;
  user.passwordHash = p.hash;
  user.keyWrapped = seal(deriveVaultKey(password, p.salt, p.kdf), b64);
  if (histCount > 0) {
    user.passwordHistory = user.passwordHistory || [];
    user.passwordHistory.unshift(fp);
    if (user.passwordHistory.length > histCount) user.passwordHistory.length = histCount;
  }
  user.passwordChangedAt = now();
  // 改密会使所有生物解锁凭证失效，清空配额，避免旧条目占满导致无法在新服务器启用
  user.deviceCredentials = [];
  user.failedAttempts = 0;
  user.lockedUntil = 0;
}
export function safeUser(user) {
  return {
    id: user.id, username: user.username, displayName: user.displayName,
    email: user.email, role: user.role, status: user.status, keyEscrowed: !!user.keyEscrow,
    avatarColor: user.avatarColor, avatar: user.avatar || '', prefs: { ...DEFAULT_PREFS, ...(user.prefs || {}), categories: cloneCategories(user.prefs?.categories) },
    createdAt: user.createdAt, lastLoginAt: user.lastLoginAt, lastLoginIp: user.lastLoginIp
  };
}

export const NOTIFICATION_TYPES = [
  'friend.request', 'friend.accepted', 'friend.declined', 'friend.withdrawn', 'friend.removed',
  'share.created', 'share.permission', 'share.revoked', 'share.left', 'share.resourceDeleted',
  'book.deleting', 'book.deleteCanceled',
  'record.created', 'record.updated', 'record.deleted',
  'security.alert'
];

export const DEFAULT_SETTINGS = {
  siteName: '龙密记',
  siteHeadline: '密码 · 笔记 · 记账，一处安心收纳',
  siteSubtitle: '龙密记是一套开源的私有化个人信息管理方案，一套界面覆盖 Windows、macOS、Linux、Android、HarmonyOS 与飞牛 NAS。',
  defaultLang: 'zh-CN',
  defaultTheme: 'system',
  defaultAccent: '#6366f1',
  allowRegistration: false,
  sessionMinutes: 720,
  minPasswordLength: 8,
  requireStrongPassword: true,
  auditRetentionDays: 180,
  notificationMaxItems: 0,
  backupEnabled: true,
  backupTime: '03:00',
  backupKeep: 10,
  backupPaths: [],
  lastAutoBackupDate: '',
  passwordExpireDays: 0,
  passwordHistoryCount: 0,
  ipAllowlist: '',
  loginFailCaptchaThreshold: 5,
  maxConcurrentSessions: 0,
  mfaRequired: false,
  loginAlertThreshold: 10,
  escrowEnabled: true,
  maintenance: false,
  version: '1.3.6',
  installedAt: now()
};

function daysAgo(n) {
  const d = new Date();
  d.setDate(d.getDate() - n);
  return d.toISOString();
}
function monthDay(offset) {
  const d = new Date();
  d.setDate(d.getDate() - offset);
  return d.toISOString().slice(0, 10);
}
function hoursFromNow(hours) {
  return new Date(Date.now() + hours * 3600_000).toISOString();
}

export function seedData() {
  // 生产化：仅创建初始管理员账号，不写入任何演示 / 示例数据（无 demo 用户、无示例密码/账簿/笔记/分享/审计）。
  // 首次安装后用 admin / Admin@123456 登录，请立即修改密码。
  const admin = createUser({ username: 'admin', password: 'Admin@123456', displayName: '系统管理员', email: 'admin@lpn.local', role: 'admin', escrowEnabled: true });
  const adminDefault = makeBook(admin.id, '默认账簿', 'book', '#6366f1', true);
  Object.assign(adminDefault, bookEntitiesFromPrefs(admin.prefs));

  return {
    version: 5,
    settings: { ...DEFAULT_SETTINGS },
    users: [admin],
    vault: [],
    books: [adminDefault],
    ledger: [],
    notes: [],
    shares: [],
    friends: [],
    notifications: [],
    audits: [],
    backups: []
  };
}

// 统一数据规范化 / 旧版本迁移：返回是否发生了变更（需要落盘）
export function normalizeData(data) {
  let changed = false;
  const touch = () => { changed = true; };
  data.settings = { ...DEFAULT_SETTINGS, ...(data.settings || {}) };
  // 版本号属于代码属性（API 不允许修改），升级后同步为当前代码版本，
  // 避免「关于」页一直显示首次安装时的旧版本
  if (data.settings.version !== DEFAULT_SETTINGS.version) {
    data.settings.version = DEFAULT_SETTINGS.version;
    touch();
  }
  if (!Array.isArray(data.settings.backupPaths) || data.settings.backupPaths.length === 0) {
    data.settings.backupPaths = [{ id: 'default', path: defaultBackupBasePath(), type: 'default', enabled: true, removable: false }];
    touch();
  }
  // 默认备份目录迁移（只影响 type=default，自定义目标不动）：
  //   1. Docker -> 飞牛原生：容器内的 /data/backups 在 NAS 上不可写；
  //   2. 飞牛旧版本：默认写在私有 @appdata 目录（${TRIM_PKGVAR}/backups），
  //      现改为 data-share「应用文件/long-password-note/backup」。
  const envTarget = process.env.AEGIS_BACKUP_DIR && process.env.AEGIS_BACKUP_DIR.trim()
    ? path.resolve(process.env.AEGIS_BACKUP_DIR) : '';
  const target = envTarget || fnosShareBackupPath();
  if (target) {
    const legacy = [
      '/data/backups',
      path.join(ROOT, 'backups'),
      path.join(path.dirname(DATA_DIR), 'backups'),
      path.join(DATA_DIR, 'backups')
    ].map((p) => path.resolve(p));
    for (const p of data.settings.backupPaths) {
      if (p?.type !== 'default' || typeof p.path !== 'string') continue;
      const current = path.resolve(p.path);
      if (legacy.includes(current) && current !== target) {
        p.path = target;
        touch();
      }
    }
  }
  if (['Aegis 安匣', 'Aegis Vault', 'Aegis', 'aegis'].includes(data.settings.siteName)) {
    data.settings.siteName = DEFAULT_SETTINGS.siteName;
    touch();
  }
  // 站点展示文案拆分为「主标题 + 副标题」：旧版副标题存的是宣传语，升级后迁移为主标题
  if (!String(data.settings.siteHeadline || '').trim()) {
    data.settings.siteHeadline = DEFAULT_SETTINGS.siteHeadline;
    touch();
  }
  const legacySubtitle = String(data.settings.siteSubtitle || '').trim();
  if (!legacySubtitle || legacySubtitle === DEFAULT_SETTINGS.siteHeadline) {
    data.settings.siteSubtitle = DEFAULT_SETTINGS.siteSubtitle;
    touch();
  }
  const fromV1 = Number(data.version) < 2;
  const fromV2 = Number(data.version) < 3;
  const fromV3 = Number(data.version) < 4;
  const fromV4 = Number(data.version) < 5;
  const fromV5 = Number(data.version) < 6;
  if (fromV1) { data.version = 2; touch(); }
  if (fromV2) { data.version = 3; touch(); }
  if (fromV3) { data.version = 4; touch(); }
  if (fromV4) { data.version = 5; touch(); }
  if (fromV5) { data.version = 6; touch(); }
  for (const key of ['users', 'vault', 'books', 'ledger', 'notes', 'shares', 'friends', 'notifications', 'audits', 'backups']) {
    if (!Array.isArray(data[key])) { data[key] = []; touch(); }
  }
  // v6：分享请求引入待确认机制。老数据全部视为已接受（向后兼容）。
  for (const s of data.shares) {
    if (s && !s.status) { s.status = 'accepted'; touch(); }
    // rejected 的分享不会被持久化（拒绝时直接删记录），此处无需处理
  }
  // 旧版把顶部统计卡拆成 4 个独立开关，现合并为整体开关：只要有任一项开启即视为开启
  const collapseCards = (v) => {
    if (typeof v === 'boolean') return v;
    if (v && typeof v === 'object') {
      const vals = Object.values(v);
      return !vals.length || vals.some((x) => x !== false);
    }
    return true;
  };
  for (const u of data.users) {
    const originalCategories = u.prefs?.categories;
    u.prefs = { ...DEFAULT_PREFS, ...(u.prefs || {}) };
    // 旧版默认起始页是密码页，升级后统一迁移到概览（当前无界面可单独设置该项）
    if (u.prefs.startPage === 'vault') { u.prefs.startPage = 'home'; touch(); }
    const nextCategories = cloneCategories(originalCategories);
    if (JSON.stringify(u.prefs.categories) !== JSON.stringify(nextCategories)) touch();
    u.prefs.categories = nextCategories;
    if (!Array.isArray(u.deviceCredentials)) { u.deviceCredentials = []; touch(); }
    if (!u.passwordChangedAt) { u.passwordChangedAt = u.createdAt || now(); touch(); }
    if (!Array.isArray(u.passwordHistory)) { u.passwordHistory = []; touch(); }
    if (typeof u.mfaEnabled !== 'boolean') { u.mfaEnabled = false; touch(); }
    if (u.mfaSecret === undefined) { u.mfaSecret = null; touch(); }
    // 兼容旧版：分组 / 账户曾以字符串数组存储
    if (Array.isArray(u.prefs.folders) && u.prefs.folders.length && typeof u.prefs.folders[0] === 'string') {
      u.prefs.folders = u.prefs.folders.map((v) => ({ value: v, icon: 'folder' }));
    }
    if (Array.isArray(u.prefs.accounts) && u.prefs.accounts.length && typeof u.prefs.accounts[0] === 'string') {
      const iconOf = { '现金': 'coins', '银行卡': 'creditCard', '信用卡': 'creditCard' };
      u.prefs.accounts = u.prefs.accounts.map((v) => ({ value: v, icon: iconOf[v] || 'wallet' }));
    }
    // 升级时补齐新增分类；不做全量回填，避免重新加回用户主动删除的旧分类
    for (const type of ['expense', 'income']) {
      if (!Array.isArray(u.prefs.categories[type])) { u.prefs.categories[type] = []; touch(); }
      for (const def of ADDED_CATEGORY_DEFAULTS[type]) {
        if (!u.prefs.categories[type].some((c) => c?.value === def.value)) {
          u.prefs.categories[type].push({ ...def });
          touch();
        }
      }
    }
    // 为分组 / 账户 / 分类补齐稳定 id：改名级联按 id 识别，老数据首次启动需补 id，
    // 否则升级后第一次改名不会级联（且仍可能触发旧的按位置误判）。
    const ensureIds = (list) => {
      if (!Array.isArray(list)) return;
      for (const it of list) {
        if (it && typeof it === 'object' && !it.id) { it.id = uid('l_'); touch(); }
      }
    };
    ensureIds(u.prefs.folders);
    ensureIds(u.prefs.accounts);
    ensureIds(u.prefs.categories?.expense);
    ensureIds(u.prefs.categories?.income);
    // 兼容旧版：4 个独立开关合并为整体开关（默认开）
    if (typeof u.prefs.vaultCards !== 'boolean') {
      u.prefs.vaultCards = collapseCards(u.prefs.vaultCards);
      touch();
    }
    if (typeof u.prefs.ledgerCards !== 'boolean') {
      u.prefs.ledgerCards = collapseCards(u.prefs.ledgerCards);
      touch();
    }
  }

  // 兼容旧版：密码记录里已使用的分组自动回填为用户分组标签，保证设置页与新增密码下拉一致
  for (const u of data.users) {
    if (!Array.isArray(u.prefs.folders)) { u.prefs.folders = []; touch(); }
    if (!u.kdf) { u.kdf = LEGACY_KDF; touch(); }
    if (typeof u.failedAttempts !== 'number') { u.failedAttempts = 0; touch(); }
    if (typeof u.lockedUntil !== 'number') { u.lockedUntil = 0; touch(); }
    const names = new Set(u.prefs.folders.map((f) => (typeof f === 'string' ? f : f?.value)).filter(Boolean));
    for (const v of data.vault) {
      if (v.userId !== u.id) continue;
      const name = typeof v.folder === 'string' ? v.folder.trim() : '';
      if (!name || name === '未分类' || names.has(name)) continue;
      u.prefs.folders.push({ value: name, icon: 'folder' });
      names.add(name);
      touch();
    }
  }

  // 账目日期统一为「YYYY-MM-DD HH:mm:ss」，旧数据补零到秒
  for (const l of data.ledger) {
    if (typeof l.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(l.date)) {
      l.date = `${l.date} 00:00:00`;
      touch();
    }
    if (typeof l.toAccount !== 'string') { l.toAccount = ''; touch(); }
    if (l.type === 'transfer' && !l.category) { l.category = '转账'; touch(); }
  }

  // 每个用户至少有一个默认账簿，旧账目自动归入默认账簿
  const defaults = new Map();
  for (const u of data.users) {
    let def = data.books.find((b) => b.userId === u.id && b.isDefault);
    if (!def) {
      def = data.books.find((b) => b.userId === u.id) || makeBook(u.id, '默认账簿', 'book', '#6366f1', true);
      if (!data.books.includes(def)) data.books.push(def);
      def.isDefault = true;
      touch();
    }
    defaults.set(u.id, def.id);
    for (const b of data.books.filter((x) => x.userId === u.id)) {
      if (!b.name) { b.name = '默认账簿'; touch(); }
      if (!BOOK_ICONS.includes(b.icon)) { b.icon = 'book'; touch(); }
      if (!/^#[0-9a-fA-F]{6}$/.test(b.color || '')) { b.color = '#6366f1'; touch(); }
      if (b.isDefault !== (b.id === def.id)) { b.isDefault = b.id === def.id; touch(); }
      if (!b.createdAt) { b.createdAt = now(); touch(); }
      b.updatedAt = b.updatedAt || b.createdAt;
    }
  }
  if (fromV1) {
    for (const u of data.users) {
      for (const [name, icon, color] of PRESET_BOOKS) {
        if (!data.books.some((b) => b.userId === u.id && b.name === name)) {
          data.books.push(makeBook(u.id, name, icon, color));
          touch();
        }
      }
    }
  }
  const bookCountBefore = data.books.length;
  data.books = data.books.filter((b) => data.users.some((u) => u.id === b.userId));
  if (data.books.length !== bookCountBefore) touch();
  const bookById = (id) => data.books.find((b) => b.id === id);
  for (const l of data.ledger) {
    // 账目归属账簿所有者；createdBy 记录实际记账人。共享账簿允许多个记账人共存。
    if (!l.createdBy) { l.createdBy = l.userId || ''; touch(); }
    let book = bookById(l.bookId);
    if (!l.bookId || !book) {
      l.bookId = defaults.get(l.createdBy) || defaults.get(l.userId) || '';
      book = bookById(l.bookId);
      touch();
    }
    if (book && l.userId !== book.userId) { l.userId = book.userId; touch(); }
  }
  // v5：账簿级账户 / 分类实体；账目通过 id 引用，名称保留为快照
  const usersById = new Map(data.users.map((u) => [u.id, u]));
  const booksWithRecords = new Set(data.ledger.map((l) => l.bookId).filter(Boolean));
  const normName = (v, max) => String(v ?? '').trim().slice(0, max);
  for (const b of data.books) {
    const owner = usersById.get(b.userId);
    if (!Array.isArray(b.accounts)) { b.accounts = []; touch(); }
    const seenAccounts = new Set();
    b.accounts = b.accounts.filter((a) => {
      if (!a || typeof a !== 'object') return false;
      const name = normName(a.name, 60);
      if (!name) return false;
      const ownerId = a.ownerId === 'shared' || usersById.has(a.ownerId) ? a.ownerId : 'shared';
      if (a.name !== name || a.ownerId !== ownerId) { a.name = name; a.ownerId = ownerId; touch(); }
      if (!a.icon) { a.icon = 'wallet'; touch(); }
      if (!a.id) { a.id = uid('a_'); touch(); }
      const key = `${a.ownerId}::${a.name}`;
      if (seenAccounts.has(key)) return false;
      seenAccounts.add(key);
      return true;
    });
    // 升级或新建的空账簿：用所有者的个人账户作为初始模板
    if (!b.accounts.length && (fromV4 || !booksWithRecords.has(b.id))) {
      b.accounts = bookEntitiesFromPrefs(owner?.prefs).accounts;
      touch();
    }
    if (!b.categories || typeof b.categories !== 'object') { b.categories = { expense: [], income: [] }; touch(); }
    for (const type of ['expense', 'income']) {
      if (!Array.isArray(b.categories[type])) { b.categories[type] = []; touch(); }
      const seenCats = new Set();
      b.categories[type] = b.categories[type].filter((c) => {
        if (!c || typeof c !== 'object') return false;
        const name = normName(c.name, 40);
        if (!name) return false;
        if (c.name !== name) { c.name = name; touch(); }
        if (!c.icon) { c.icon = type === 'income' ? 'briefcase' : 'receipt'; touch(); }
        if (!c.id) { c.id = uid('c_'); touch(); }
        if (seenCats.has(c.name)) return false;
        seenCats.add(c.name);
        return true;
      });
      if (!b.categories[type].length && (fromV4 || !booksWithRecords.has(b.id))) {
        b.categories[type] = bookEntitiesFromPrefs(owner?.prefs).categories[type];
        touch();
      }
    }
  }
  for (const l of data.ledger) {
    const book = bookById(l.bookId);
    if (!book) continue;
    const ensureAccount = (name) => {
      const n = normName(name, 60) || '默认账户';
      let a = book.accounts.find((x) => x.name === n);
      if (!a) {
        a = { id: uid('a_'), name: n, icon: 'wallet', ownerId: 'shared' };
        book.accounts.push(a);
        touch();
      }
      return a;
    };
    if (l.account || l.accountId) {
      const acc = book.accounts.find((a) => a.id === l.accountId) || ensureAccount(l.account);
      if (l.accountId !== acc.id) { l.accountId = acc.id; touch(); }
      if (l.account !== acc.name) { l.account = acc.name; touch(); }
    }
    if (l.type === 'transfer' && (l.toAccount || l.toAccountId)) {
      const acc = book.accounts.find((a) => a.id === l.toAccountId) || ensureAccount(l.toAccount);
      if (l.toAccountId !== acc.id) { l.toAccountId = acc.id; touch(); }
      if (l.toAccount !== acc.name) { l.toAccount = acc.name; touch(); }
    }
    if (l.type === 'income' || l.type === 'expense') {
      const list = book.categories[l.type];
      let cat = list.find((c) => c.id === l.categoryId) || list.find((c) => c.name === normName(l.category, 40));
      if (!cat) {
        cat = { id: uid('c_'), name: normName(l.category, 40) || '其他', icon: 'receipt' };
        list.push(cat);
        touch();
      }
      if (l.categoryId !== cat.id) { l.categoryId = cat.id; touch(); }
      if (l.category !== cat.name) { l.category = cat.name; touch(); }
    } else if (l.categoryId) {
      l.categoryId = '';
      touch();
    }
  }
  for (const n of data.notes) {
    if (!NOTE_TYPES.includes(n.noteType)) { n.noteType = 'sticky'; touch(); }
    if (n.reminderAt === undefined) { n.reminderAt = null; touch(); }
    if (n.reminderAt && Number.isNaN(new Date(n.reminderAt).getTime())) { n.reminderAt = null; touch(); }
    if (n.reminderDone === undefined) { n.reminderDone = false; touch(); }
  }
  const resourceById = {
    book: new Map(data.books.map((b) => [b.id, b])),
    note: new Map(data.notes.map((n) => [n.id, n]))
  };
  const seen = new Set();
  const shareCountBefore = data.shares.length;
  data.shares = data.shares.filter((s) => {
    if (!s || !['book', 'note'].includes(s.resourceType) || !['read', 'edit'].includes(s.permission)) return false;
    const res = resourceById[s.resourceType].get(s.resourceId);
    if (!res) return false;
    // 分享的 ownerId 以资源真实所有者为准，修复备份导入 / 损坏数据
    if (s.ownerId !== res.userId) { s.ownerId = res.userId; touch(); }
    if (!data.users.some((u) => u.id === s.ownerId) || !data.users.some((u) => u.id === s.sharedWith)) return false;
    const key = `${s.resourceType}:${s.resourceId}:${s.sharedWith}`;
    if (s.ownerId === s.sharedWith || seen.has(key)) return false;
    seen.add(key);
    if (!s.id) { s.id = uid('sh_'); touch(); }
    if (!s.createdAt) { s.createdAt = now(); touch(); }
    s.updatedAt = s.updatedAt || s.createdAt;
    return true;
  });
  if (data.shares.length !== shareCountBefore) touch();

  // 好友关系：一个无序用户对只保留一条记录，accepted 优先于 pending
  const friendCountBefore = data.friends.length;
  data.friends.sort((a, b) => Number(b?.status === 'accepted') - Number(a?.status === 'accepted'));
  const friendSeen = new Set();
  data.friends = data.friends.filter((f) => {
    if (!f || !['pending', 'accepted'].includes(f.status)) return false;
    if (!data.users.some((u) => u.id === f.requesterId) || !data.users.some((u) => u.id === f.addresseeId)) return false;
    const key = [f.requesterId, f.addresseeId].sort().join('|');
    if (f.requesterId === f.addresseeId || friendSeen.has(key)) return false;
    friendSeen.add(key);
    if (!f.id) { f.id = uid('fr_'); touch(); }
    if (!f.createdAt) { f.createdAt = now(); touch(); }
    f.updatedAt = f.updatedAt || f.createdAt;
    return true;
  });
  if (data.friends.length !== friendCountBefore) touch();
  // 仅首次升级时把历史分享双方回填为好友；用户主动解除后不会被再次回填
  if (fromV2) {
    for (const s of data.shares) {
      const key = [s.ownerId, s.sharedWith].sort().join('|');
      if (friendSeen.has(key)) continue;
      friendSeen.add(key);
      data.friends.push({
        id: uid('fr_'), requesterId: s.ownerId, addresseeId: s.sharedWith,
        status: 'accepted', createdAt: s.createdAt || now(), updatedAt: s.createdAt || now()
      });
      touch();
    }
  }
  // 通知长期保存：只清洗无效记录，不做自动过期或裁剪；已读与消除完全由用户手动控制
  const notifCountBefore = data.notifications.length;
  data.notifications = data.notifications.filter((n) => {
    if (!n || !NOTIFICATION_TYPES.includes(n.type)) return false;
    if (!data.users.some((u) => u.id === n.recipientId)) return false;
    if (!n.id) { n.id = uid('nt_'); touch(); }
    if (!n.createdAt) { n.createdAt = now(); touch(); }
    n.updatedAt = n.updatedAt || n.createdAt;
    n.readAt = n.readAt || null;
    n.count = Number(n.count) || 1;
    n.payload = n.payload && typeof n.payload === 'object' ? n.payload : {};
    n.actorName = n.actorName || '';
    n.resourceName = n.resourceName || '';
    return true;
  });
  if (data.notifications.length !== notifCountBefore) touch();
  return changed;
}

export class Store {
  constructor() { this.data = null; this.sessions = new Map(); }
  load() {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    if (fs.existsSync(DB_FILE)) {
      let parsed;
      try { parsed = JSON.parse(fs.readFileSync(DB_FILE, 'utf8')); }
      catch { throw new Error('数据文件损坏：store.aegis 不是合法的 JSON'); }
      try { this.data = JSON.parse(aesDec(SECRET, parsed).toString('utf8')); }
      catch { throw new Error('数据文件无法解密：请确认 AEGIS_SECRET 或 data/secret.key 与创建时一致'); }
    } else {
      this.data = seedData();
      this.save();
      console.log('[lpn] 已初始化空数据：登录账号 admin / Admin@123456（请首次登录后立即修改密码）');
    }
    if (normalizeData(this.data)) this.save();
    this.ensureBackupDirs();
    return this;
  }
  save() {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const cipher = aesEnc(SECRET, Buffer.from(JSON.stringify(this.data), 'utf8'));
    const tmp = DB_FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(cipher));
    fs.renameSync(tmp, DB_FILE);
  }
  // 防抖合并落盘：高频低危变更（登录失败审计等）用 saveSoon 合并到一次写入，
  // 避免每次操作都整库 AES 加密 + 同步重写阻塞事件循环。
  // 关键变更（改密 / 密钥 / 备份 / 数据导入）仍直接 save() 保证即时持久化；
  // 退出时 shutdown 会再 save 一次，300ms 窗口内的延迟数据不会丢失。
  saveSoon() {
    if (this._saveTimer) return;
    this._saveTimer = setTimeout(() => {
      this._saveTimer = null;
      try { this.save(); }
      catch (e) { console.error('[lpn] 延迟落盘失败', e); }
    }, 300);
    this._saveTimer.unref?.();
  }
  user(id) { return this.data.users.find((u) => u.id === id); }
  audit(entry) {
    this.data.audits.unshift({
      id: uid('a_'), createdAt: now(), result: 'success', ...entry
    });
    const days = Number(this.data.settings.auditRetentionDays) || 0;
    if (days > 0) {
      const cutoff = new Date(Date.now() - days * 86400000).toISOString();
      while (this.data.audits.length && this.data.audits[this.data.audits.length - 1].createdAt < cutoff) {
        this.data.audits.pop();
      }
    }
    if (this.data.audits.length > 5000) this.data.audits.length = 5000;
  }
  session(tokenValue) {
    const s = this.sessions.get(tokenValue);
    if (!s) return null;
    if (Date.now() > s.expiresAt) { this.sessions.delete(tokenValue); return null; }
    return s;
  }
  createSession(user, dataKey, ip, ua) {
    const tokenValue = token();
    const minutes = Number(this.data.settings.sessionMinutes) || 720;
    // 历史未托管账号在成功登录后自动补建；全局开关关闭时不新增托管。
    if (this.data.settings.escrowEnabled !== false && !user.keyEscrow && dataKey) {
      user.keyEscrow = seal(SECRET, dataKey.toString('base64'));
    }
    const s = {
      id: uid('s_'), token: tokenValue, userId: user.id, dataKey,
      ip, ua, createdAt: now(), expiresAt: Date.now() + minutes * 60_000
    };
    this.sessions.set(tokenValue, s);
    const max = Number(this.data.settings.maxConcurrentSessions) || 0;
    if (max > 0) {
      const list = [...this.sessions.values()].filter((x) => x.userId === user.id).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
      while (list.length > max) { const old = list.shift(); this.sessions.delete(old.token); }
    }
    return s;
  }
  listUserSessions(userId) {
    return [...this.sessions.values()].filter((x) => x.userId === userId).map((s) => ({ id: s.id, ip: s.ip, ua: s.ua, createdAt: s.createdAt, expiresAt: new Date(s.expiresAt).toISOString() }));
  }
  revokeSession(userId, tokenValue) { const s = this.sessions.get(tokenValue); if (s && s.userId === userId) this.sessions.delete(tokenValue); }
  revokeOtherSessions(userId, keepToken) {
    for (const [k, s] of this.sessions) if (s.userId === userId && k !== keepToken) this.sessions.delete(k);
  }
  primaryBackupPath() {
    const paths = this.data.settings.backupPaths || [];
    const def = paths.find((p) => p.type === 'default' && p.enabled) || paths.find((p) => p.enabled);
    return (def || { path: defaultBackupBasePath() }).path;
  }
  enabledBackupPaths() {
    return (this.data.settings.backupPaths || []).filter((p) => p.enabled && p.path).map((p) => p.path);
  }
  ensureBackupDirs() {
    for (const p of this.enabledBackupPaths()) {
      try { fs.mkdirSync(p, { recursive: true }); } catch (e) { console.error('[lpn] 备份路径不可写:', p, e.message); }
    }
  }
  backupFilePath(id) { return path.join(this.primaryBackupPath(), `${id}.aegis`); }
  snapshotPayload() {
    return { app: 'long-password-note', version: this.data.version, createdAt: now(), cipher: aesEnc(SECRET, Buffer.from(JSON.stringify(this.data), 'utf8')) };
  }
  writeBackupToAllPaths(id, payload) {
    const str = JSON.stringify(payload);
    for (const dir of this.enabledBackupPaths()) {
      try { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, `${id}.aegis`), str); }
      catch (e) { console.error('[lpn] 写入备份路径失败:', dir, e.message); }
    }
  }
  createBackup(type = 'manual', filename) {
    const id = uid('b_');
    const payload = this.snapshotPayload();
    this.writeBackupToAllPaths(id, payload);
    const fp = this.backupFilePath(id);
    const size = fs.existsSync(fp) ? fs.statSync(fp).size : Buffer.byteLength(JSON.stringify(payload));
    const meta = {
      id, name: filename || `backup-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.aegis`,
      type, size, createdAt: payload.createdAt,
      users: this.data.users.length,
      counts: { vault: this.data.vault.length, books: this.data.books.length, ledger: this.data.ledger.length, notes: this.data.notes.length, shares: this.data.shares.length, notifications: this.data.notifications?.length || 0 }
    };
    this.data.backups.unshift(meta);
    this.pruneBackups();
    this.save();
    return meta;
  }
  // 按 backupKeep 保留最近若干份（默认 10），超出则在所有已启用路径删除最旧
  pruneBackups() {
    const keep = Number(this.data.settings.backupKeep) || 10;
    if (this.data.backups.length <= keep) return;
    const sorted = [...this.data.backups].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    const keepIds = new Set(sorted.slice(0, keep).map((b) => b.id));
    for (const dir of this.enabledBackupPaths()) {
      for (const b of this.data.backups) {
        if (!keepIds.has(b.id)) { try { fs.unlinkSync(path.join(dir, `${b.id}.aegis`)); } catch { /* noop */ } }
      }
    }
    this.data.backups = this.data.backups.filter((b) => keepIds.has(b.id));
  }
  deleteBackup(id) {
    for (const dir of this.enabledBackupPaths()) {
      try { fs.unlinkSync(path.join(dir, `${id}.aegis`)); } catch { /* noop */ }
    }
    this.data.backups = this.data.backups.filter((b) => b.id !== id);
  }
  importBackup(payload, filename) {
    this.restoreFromPayload(payload);
    return this.createBackup('import', filename);
  }
  restoreFromPayload(payload) {
    if (!payload || !['long-password-note', 'aegis'].includes(payload.app) || !payload.cipher) throw new Error('不是有效的龙密记备份文件');
    const json = aesDec(SECRET, payload.cipher).toString('utf8');
    const parsed = JSON.parse(json);
    if (!parsed || !Array.isArray(parsed.users)) throw new Error('备份内容不完整');
    this.data = parsed;
    normalizeData(this.data);
    this.save();
    this.sessions.clear();
  }
}

export function passwordScore(pwd) {
  if (!pwd) return 0;
  let score = 0;
  if (pwd.length >= 8) score++;
  if (pwd.length >= 12) score++;
  if (pwd.length >= 16) score++;
  if (/[a-z]/.test(pwd) && /[A-Z]/.test(pwd)) score++;
  if (/\d/.test(pwd)) score++;
  if (/[^A-Za-z0-9]/.test(pwd)) score++;
  return Math.min(4, Math.max(1, Math.round(score / 1.5)));
}

const CHARSETS = {
  lower: 'abcdefghijkmnopqrstuvwxyz',
  upper: 'ABCDEFGHJKLMNPQRSTUVWXYZ',
  digit: '23456789',
  symbol: '!@#$%^&*()-_=+[]{}?'
};
export function generatePassword(options = {}) {
  const { length = 16, lower = true, upper = true, digit = true, symbol = true } = options;
  const pools = Object.entries({ lower, upper, digit, symbol }).filter(([, on]) => on).map(([k]) => CHARSETS[k]);
  if (!pools.length) return '';
  const size = Math.max(4, Math.min(64, Number(length) || 16));
  const chars = [];
  for (const pool of pools) chars.push(pool[randomBytes(1)[0] % pool.length]);
  const all = pools.join('');
  while (chars.length < size) chars.push(all[randomBytes(1)[0] % all.length]);
  for (let i = chars.length - 1; i > 0; i--) {
    const j = randomBytes(1)[0] % (i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  return chars.join('');
}
