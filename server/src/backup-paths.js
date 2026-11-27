// 备份目标候选目录发现 + 跨设备冗余判定（零第三方依赖）
// 候选来源：
//   1. 飞牛 fnOS 注入的授权目录 / data-share 共享目录（TRIM_* / AEGIS_* / PN_*）
//   2. ${DATA_DIR}/backup-targets.env（config_callback 落盘，授权变更后无需重启也能刷新）
//   3. Linux / Docker：/proc/self/mountinfo 里的数据盘与容器挂载点（及一级子目录）
//   4. AEGIS_BACKUP_CANDIDATES 显式指定（多个路径用 : 或 ; 分隔）
// 候选只是「可添加列表」，真正写入的目标仍由 settings.backupPaths 决定。
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';

const SOURCE_PRIORITY = { authorized: 0, share: 1, env: 2, mount: 3 };
const ENV_KEYS = [
  ['AEGIS_AUTHORIZED_PATHS', 'authorized'],
  ['TRIM_DATA_ACCESSIBLE_PATHS', 'authorized'],
  ['PN_AUTHORIZED_PATHS', 'authorized'],
  ['AEGIS_DATA_SHARE_PATHS', 'share'],
  ['TRIM_DATA_SHARE_PATHS', 'share'],
  ['PN_DATA_SHARE_PATHS', 'share'],
  ['AEGIS_BACKUP_CANDIDATES', 'env'],
  ['BACKUP_TARGETS', 'env']
];
const PATH_KEY = /(BACKUP|ACCESSIBLE|SHARE|TARGET|CANDIDATE|PATH)/i;
const FORBIDDEN_PREFIXES = [
  '/etc', '/proc', '/sys', '/dev', '/boot', '/bin', '/sbin',
  '/usr', '/lib', '/lib64', '/root', '/var/lib/docker', '/var/lib/containerd'
];
const SKIP_FILESYSTEMS = new Set([
  'proc', 'sysfs', 'devtmpfs', 'devpts', 'tmpfs', 'cgroup', 'cgroup2',
  'overlay', 'overlayfs', 'squashfs', 'nsfs', 'securityfs', 'fusectl',
  'configfs', 'pstore', 'bpf', 'mqueue', 'hugetlbfs', 'debugfs',
  'tracefs', 'ramfs', 'autofs', 'binfmt_misc', 'fuse.lxcfs', 'fuse.overlayfs'
]);
const SKIP_MOUNT_PREFIXES = [
  '/proc', '/sys', '/dev', '/run', '/boot', '/etc', '/usr', '/bin',
  '/sbin', '/lib', '/lib64', '/var/lib/docker', '/var/lib/containerd', '/snap'
];
const DATA_MOUNT_RE = /^\/(vol\d+|volume\d+|mnt|media|srv|data|share|storage|backup|@appshare|app|home|Users)(\/|$)/i;
const DISK_FS_RE = /^(ext[234]|xfs|btrfs|zfs|f2fs|ntfs|exfat|vfat|nfs\d?|cifs|smb\d?|fuse\.)/i;
const MAX_CANDIDATES = 60;

export function parsePathList(value) {
  const s = String(value ?? '').trim();
  if (!s) return [];
  // Windows 多路径用 ;（避免把 D: 盘符切开）；Linux 绝对路径用 :；否则整串视为单路径
  const parts = s.includes(';') ? s.split(';') : (s.startsWith('/') ? s.split(':') : [s]);
  return parts.map((x) => String(x).trim()).filter(Boolean);
}

export function normalizePath(value) {
  const s = String(value ?? '').trim();
  if (!s || !path.isAbsolute(s)) return null;
  try { return path.resolve(s); } catch { return null; }
}

function readCandidatesEnv(file) {
  const out = [];
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch { return out; }
  for (const line of text.split(/\r?\n/)) {
    const s = line.trim();
    if (!s || s.startsWith('#')) continue;
    const i = s.indexOf('=');
    if (i < 1) continue;
    const key = s.slice(0, i).trim();
    const raw = s.slice(i + 1).trim();
    if (!PATH_KEY.test(key) || !raw) continue;
    const source = /AUTHORIZED|ACCESSIBLE/i.test(key) ? 'authorized'
      : /SHARE/i.test(key) ? 'share' : 'env';
    for (const p of parsePathList(raw)) out.push({ path: p, source });
  }
  return out;
}

// 返回候选原始列表与「授权白名单」。白名单为空表示本地/Docker 部署不限制手工路径。
export function candidateBases(env = process.env, dataDir = '') {
  const pairs = [];
  for (const [key, source] of ENV_KEYS) {
    for (const p of parsePathList(env[key])) pairs.push({ path: p, source });
  }
  if (dataDir) {
    for (const item of readCandidatesEnv(path.join(dataDir, 'backup-targets.env'))) pairs.push(item);
  }
  const bases = pairs
    .filter((x) => x.source === 'authorized' || x.source === 'share')
    .map((x) => normalizePath(x.path))
    .filter(Boolean);
  return { pairs, bases, restricted: bases.length > 0 };
}

function unescapeMount(s) {
  return s.replace(/\\040/g, ' ').replace(/\\011/g, '\t').replace(/\\012/g, '\n').replace(/\\134/g, '\\');
}

let mountCache = null;
export function mountInfo(refresh = false) {
  if (mountCache && !refresh) return mountCache;
  const list = [];
  try {
    const text = fs.readFileSync('/proc/self/mountinfo', 'utf8');
    for (const line of text.split('\n')) {
      const p = line.trim().split(' ');
      if (p.length < 6 || !p[2] || !p[4]) continue;
      const sep = p.indexOf('-');
      list.push({
        device: p[2],
        mountPoint: unescapeMount(p[4]),
        options: p[5] || '',
        fstype: sep >= 0 ? (p[sep + 1] || '') : '',
        source: sep >= 0 ? (p[sep + 2] || '') : ''
      });
    }
  } catch { list.length = 0; }
  mountCache = list;
  return list;
}

function isDataMount(m) {
  const p = m.mountPoint;
  if (!p || p === '/' || !p.startsWith('/')) return false;
  if (SKIP_FILESYSTEMS.has(m.fstype)) return false;
  if (SKIP_MOUNT_PREFIXES.some((x) => p === x || p.startsWith(x + '/'))) return false;
  if (DATA_MOUNT_RE.test(p)) return true;
  return DISK_FS_RE.test(m.fstype);
}

function mountCandidates(refresh) {
  const out = [];
  for (const m of mountInfo(refresh)) {
    if (!isDataMount(m)) continue;
    out.push({ path: m.mountPoint, source: 'mount' });
    try {
      const children = fs.readdirSync(m.mountPoint, { withFileTypes: true })
        .filter((d) => d.isDirectory() && !d.name.startsWith('.'))
        .slice(0, 12);
      for (const c of children) out.push({ path: path.join(m.mountPoint, c.name), source: 'mount' });
    } catch { /* 不可列举则只保留挂载点本身 */ }
  }
  return out;
}

// major:minor 取自 /proc/self/mountinfo 第 3 字段，按挂载点长度降序做最长前缀匹配
export function deviceOf(target, refresh = false) {
  const abs = normalizePath(target);
  if (!abs) return 'unknown';
  const mounts = [...mountInfo(refresh)].sort((a, b) => b.mountPoint.length - a.mountPoint.length);
  for (const m of mounts) {
    if (!m.mountPoint || m.mountPoint === '/') continue;
    if (abs === m.mountPoint || abs.startsWith(m.mountPoint.endsWith('/') ? m.mountPoint : m.mountPoint + '/')) {
      return m.device || `fs:${m.fstype || 'unknown'}`;
    }
  }
  // 容器 / 主机根挂载（overlay 或真实根分区）也要给出设备号，
  // 否则默认数据目录会被判为 unknown，导致永远无法得出「已跨设备冗余」。
  const root = mounts.find((m) => m.mountPoint === '/' && m.device);
  if (root) return root.device;
  if (process.platform === 'win32') return `root:${path.parse(abs).root.toLowerCase()}`;
  return 'unknown';
}

// 无副作用探测：不创建目录，只用 access/statfs 判断可写、可读与剩余空间
export function probePath(target) {
  const out = { exists: false, writable: false, readable: false, freeBytes: 0, error: '' };
  const p = normalizePath(target);
  if (!p) { out.error = '不是绝对路径'; return out; }
  try {
    if (!fs.existsSync(p)) { out.error = '目录不存在'; return out; }
    const st = fs.lstatSync(p);
    if (st.isSymbolicLink() || !st.isDirectory()) { out.error = '不是有效目录'; return out; }
    out.exists = true;
    try { fs.accessSync(p, fs.constants.R_OK); out.readable = true; } catch { /* noop */ }
    try { fs.accessSync(p, fs.constants.W_OK); out.writable = true; }
    catch (e) { out.error = e?.code === 'EROFS' ? '只读文件系统' : '没有写入权限'; }
    try {
      const s = fs.statfsSync(p);
      out.freeBytes = Math.max(0, Number(s.bavail) * Number(s.bsize));
    } catch { /* noop */ }
  } catch (e) { out.error = e.message || '目录探测失败'; }
  return out;
}

function isForbiddenPath(p, dataDir) {
  if (FORBIDDEN_PREFIXES.some((x) => p === x || p.startsWith(x + '/'))) return true;
  const d = normalizePath(dataDir);
  if (d && p === d) return true;
  return false;
}

function isAuthorized(p, bases) {
  if (!bases || bases.length === 0) return true;
  return bases.some((b) => p === b || p.startsWith(b.endsWith(path.sep) ? b : b + path.sep));
}

export function validateAddPath(raw, { dataDir, existing = [], bases = null } = {}) {
  const p = normalizePath(raw);
  if (!p) return { ok: false, error: '请填写服务器上的绝对路径' };
  if (p === path.parse(p).root) return { ok: false, error: '不能把磁盘根目录作为备份目录' };
  if (isForbiddenPath(p, dataDir)) return { ok: false, error: '该目录不允许作为备份目标' };
  if (!isAuthorized(p, bases)) {
    return { ok: false, error: '该目录未在飞牛「应用设置 → 授权目录」中授权，请先授权再从列表添加' };
  }
  if (existing.some((x) => normalizePath(x?.path ?? x) === p)) {
    return { ok: false, error: '该目录已在备份目标列表中' };
  }
  return { ok: true, path: p };
}

export function discoverCandidates({ dataDir, existing = [], env = process.env, refresh = false } = {}) {
  const { pairs, bases, restricted } = candidateBases(env, dataDir);
  const existingSet = new Set(existing.map((x) => normalizePath(x?.path ?? x)).filter(Boolean));
  const map = new Map();
  const put = (value, source) => {
    const abs = normalizePath(value);
    if (!abs || abs === path.parse(abs).root || isForbiddenPath(abs, dataDir)) return;
    // 飞牛已授权目录时，列表里只保留「点了就能添加成功」的目录
    if (restricted && !isAuthorized(abs, bases)) return;
    const prev = map.get(abs);
    if (!prev || SOURCE_PRIORITY[source] < SOURCE_PRIORITY[prev.source]) {
      map.set(abs, { path: abs, source });
    }
  };
  for (const item of pairs) put(item.path, item.source);
  if (process.platform !== 'win32') {
    for (const item of mountCandidates(refresh)) put(item.path, item.source);
  }
  const candidates = [...map.values()].slice(0, MAX_CANDIDATES).map((item) => {
    const info = probePath(item.path);
    return {
      id: 'bpc_' + createHash('sha1').update(item.path.toLowerCase()).digest('hex').slice(0, 10),
      path: item.path,
      source: item.source,
      device: deviceOf(item.path, refresh),
      exists: info.exists,
      writable: info.writable,
      readable: info.readable,
      freeBytes: info.freeBytes,
      error: info.error,
      added: existingSet.has(item.path)
    };
  });
  candidates.sort((a, b) =>
    Number(a.added) - Number(b.added)
    || Number(b.writable) - Number(a.writable)
    || SOURCE_PRIORITY[a.source] - SOURCE_PRIORITY[b.source]
    || a.path.localeCompare(b.path));
  return { candidates, restricted };
}

// 只统计启用且可写的目标；device 取 major:minor，unknown 不参与跨设备判定
export function redundancyStatus(paths, { refresh = false } = {}) {
  const targets = (paths || []).map((p) => {
    const info = probePath(p.path);
    return {
      id: p.id, path: p.path,
      kind: p.type === 'default' ? 'default' : 'custom',
      enabled: p.enabled !== false,
      writable: info.writable && p.enabled !== false,
      readable: info.readable,
      device: deviceOf(p.path, refresh),
      freeBytes: info.freeBytes,
      error: info.error
    };
  });
  const enabled = targets.filter((t) => t.enabled);
  const writable = enabled.filter((t) => t.writable);
  const devices = [...new Set(writable.map((t) => t.device).filter((d) => d && d !== 'unknown'))];
  let level;
  let message;
  if (!writable.length) {
    level = 'unavailable';
    message = '没有可写的备份目标，请检查目录权限或从候选列表添加目标。';
  } else if (writable.length >= 2 && devices.length >= 2 && !writable.some((t) => t.device === 'unknown')) {
    level = 'redundant';
    message = '已跨设备冗余：备份同时写入位于不同存储设备的目录。';
  } else if (writable.length >= 2) {
    level = 'same-device';
    message = '已配置多个备份目标，但它们位于同一存储设备或设备无法判定，单盘损坏时可能一起丢失。';
  } else {
    level = 'single';
    message = '当前仅备份到 1 个目录，建议从候选列表添加位于另一块硬盘的目标。';
  }
  return {
    level, message,
    devices: devices.length,
    writableTargets: writable.length,
    readOnlyTargets: enabled.filter((t) => !t.writable && t.readable).length,
    targets
  };
}
