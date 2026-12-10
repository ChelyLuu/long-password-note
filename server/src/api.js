import fs from 'node:fs';
import { randomBytes, createPublicKey, verify as cryptoVerify } from 'node:crypto';
import {
  DATA_DIR, DEFAULT_PREFS, DEFAULT_SETTINGS, now, open, seal, uid, checkPathWritable, SECRET,
  createUser, dataKeyFromEscrow, dataKeyFromPassword, setPassword, safeUser,
  verifyPassword, generatePassword, passwordScore,
  totpSecret, totpUri, verifyTotp,
  NOTE_TYPES, BOOK_ICONS, makeBook, NOTIFICATION_TYPES, bookEntitiesFromPrefs,
  seedData, normalizeData, writeSecretKey, readSecretKeyFile, dataFileExists, dataDecryptsWith, deleteDataFile
} from './core.js';
import {
  candidateBases, discoverCandidates, redundancyStatus,
  probePath, deviceOf, validateAddPath
} from './backup-paths.js';
import { publish, publishMany, isOnline } from './push.js';

export class ApiError extends Error {
  constructor(status, message, code = 'error') {
    super(message);
    this.status = status;
    this.code = code;
  }
}
const fail = (status, message, code) => { throw new ApiError(status, message, code); };
// 已分享账簿的删除缓冲期：24 小时内只读，好友可备份，到期后自动永久删除
const BOOK_DELETE_DELAY_MS = 24 * 60 * 60 * 1000;
const pick = (obj, keys) => Object.fromEntries(keys.filter((k) => obj?.[k] !== undefined).map((k) => [k, obj[k]]));
const str = (v, max = 500) => String(v ?? '').slice(0, max);
const num = (v, d = 0) => { const n = Number(v); return Number.isFinite(n) ? n : d; };
function sanitizeBackupPaths(list) {
  if (!Array.isArray(list)) return [];
  return list
    .filter((x) => x && x.id && x.path)
    .map((x) => ({ id: String(x.id), path: String(x.path), type: x.type === 'default' ? 'default' : 'custom', enabled: !!x.enabled, removable: x.removable !== false }));
}

function corsHeaders(req) {
  const configured = String(process.env.AEGIS_CORS || '').trim();
  const origin = String(req.headers.origin || '');
  // 凭据授权只给两类来源：AEGIS_CORS 显式白名单（逗号分隔），或 Origin 主机与请求
  // Host 一致的同源请求（飞牛网关场景）。任意第三方网站的 Origin 一律不授凭据，
  // 防止「回显任意 Origin + allow-credentials」放大跨站凭据读取面。
  let allowed = origin || '*';
  let allowCreds = false;
  if (configured && configured !== '*') {
    const list = configured.split(',').map((s) => s.trim()).filter(Boolean);
    allowCreds = list.includes(origin);
    allowed = allowCreds ? origin : (list[0] || '*');
  } else if (origin) {
    try { allowCreds = new URL(origin).host === String(req.headers.host || ''); }
    catch { allowCreds = false; }
  }
  const headers = {
    'access-control-allow-origin': allowed,
    'access-control-allow-methods': 'GET,POST,PUT,PATCH,DELETE,OPTIONS',
    'access-control-allow-headers': 'Content-Type,Authorization,X-LPN-Client',
    'access-control-max-age': '86400',
    'vary': 'Origin, Access-Control-Request-Private-Network'
  };
  if (allowCreds && allowed !== '*') headers['access-control-allow-credentials'] = 'true';
  // Chromium/WebView2 从本地页面访问私网地址会发送 PNA 预检，需显式放行
  if (req.headers['access-control-request-private-network'] === 'true') {
    headers['access-control-allow-private-network'] = 'true';
  }
  return headers;
}
export function send(res, req, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    ...corsHeaders(req)
  });
  res.end(body);
}
export function sendRaw(res, req, status, buffer, filename, mime = 'application/octet-stream') {
  const safe = String(filename).replace(/[^\w.\-]/g, '_');
  res.writeHead(status, {
    'content-type': mime,
    'content-length': buffer.length,
    'content-disposition': `attachment; filename="${safe}"`,
    'cache-control': 'no-store',
    ...corsHeaders(req)
  });
  res.end(buffer);
}

function matchRoute(route, segs) {
  if (route.seg.length !== segs.length) return null;
  const params = {};
  for (let i = 0; i < segs.length; i++) {
    const r = route.seg[i];
    const s = segs[i];
    if (r.startsWith(':')) params[r.slice(1)] = decodeURIComponent(s);
    else if (r !== s) return null;
  }
  return params;
}

function vaultOut(v, key) {
  return {
    id: v.id, title: v.title, username: v.username, url: v.url, folder: v.folder,
    tags: v.tags || [], favorite: !!v.favorite,
    password: open(key, v.secret), notes: open(key, v.notes),
    createdAt: v.createdAt, updatedAt: v.updatedAt
  };
}
function vaultFields(body, key) {
  return {
    title: str(body.title, 120), username: str(body.username, 200), url: str(body.url, 500),
    folder: str(body.folder, 60) || '未分类',
    tags: Array.isArray(body.tags) ? body.tags.slice(0, 12).map((t) => str(t, 30)) : [],
    favorite: !!body.favorite,
    secret: seal(key, str(body.password, 2000)),
    notes: seal(key, str(body.notes, 10000))
  };
}
const folderName = (f) => (typeof f === 'string' ? f : (f && f.value) || '');
// 新增 / 修改密码时自动把用到的分组登记到用户分组标签，保证两处列表一致
function registerFolder(user, name) {
  const v = String(name || '').trim();
  if (!v || v === '未分类') return;
  if (!user.prefs) return;
  if (!Array.isArray(user.prefs.folders)) user.prefs.folders = [];
  if (user.prefs.folders.some((f) => folderName(f).toLowerCase() === v.toLowerCase())) return;
  user.prefs.folders.push({ value: v, icon: 'folder' });
}
function labelName(it) { return typeof it === 'string' ? it : str(it?.value, 40); }
// 按稳定 id 识别改名：仅当新旧项 id 相同且名称变化时才级联。
// 没有 id 的项（新增项、或首次升级前的旧数据）不参与级联，
// 从根本上避免「删除一个再新增一个」被误判成改名、从而批量错改历史。
function labelRenameMap(oldItems, newItems) {
  const map = new Map();
  const oldById = new Map();
  for (const it of (Array.isArray(oldItems) ? oldItems : [])) {
    const id = str(it?.id, 64);
    if (id) oldById.set(id, it);
  }
  for (const it of (Array.isArray(newItems) ? newItems : [])) {
    const id = str(it?.id, 64);
    if (!id) continue;
    const old = oldById.get(id);
    if (!old) continue;
    const ov = labelName(old), nv = labelName(it);
    if (ov && nv && ov !== nv) map.set(ov, nv);
  }
  return map;
}
// 客户端新建的标签可能还没有 id，落库前补齐，保证下次改名能被正确识别
function assignLabelIds(items) {
  if (!Array.isArray(items)) return items;
  let changed = false;
  const out = items.map((it) => {
    if (it && typeof it === 'object' && !str(it.id, 64)) { changed = true; return { ...it, id: uid('l_') }; }
    return it;
  });
  return changed ? out : items;
}
// 分组改名或删除时，同步迁移该用户名下的密码记录
function syncFolders(store, user, oldFolders, newFolders) {
  const renames = labelRenameMap(oldFolders, newFolders);
  const newNames = new Set((newFolders || []).map(folderName).filter(Boolean));
  const removed = (oldFolders || []).map(folderName).filter((n) => n && !newNames.has(n) && !renames.has(n));
  if (!renames.size && !removed.length) return;
  for (const v of store.data.vault) {
    if (v.userId !== user.id) continue;
    if (renames.has(v.folder)) v.folder = renames.get(v.folder);
    else if (removed.includes(v.folder)) v.folder = '';
  }
}
// 解析并校验记账日期：必须是真实存在的日期（如 2026-02-31 视为非法），
// 否则非法日期会变成「任何月份都查不到、又影响累计结余」的黑洞账目。
function parseLedgerDate(v) {
  const s = String(v ?? '');
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?$/.exec(s);
  if (!m) return null;
  const y = +m[1], mo = +m[2], d = +m[3], hh = +(m[4] || 0), mi = +(m[5] || 0), ss = +(m[6] || 0);
  if (y < 1900 || y > 2100 || mo < 1 || mo > 12 || d < 1 || hh > 23 || mi > 59 || ss > 59) return null;
  if (d > new Date(y, mo, 0).getDate()) return null;
  return `${m[1]}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')} `
    + `${String(hh).padStart(2, '0')}:${String(mi).padStart(2, '0')}:${String(ss).padStart(2, '0')}`;
}
// 校验月份参数，非法值回退到当前月，避免 '2026-1' 这类输入同时匹配 1/10/11/12 月
function parseLedgerMonth(month) {
  const m = /^(\d{4})-(\d{2})$/.exec(String(month || ''));
  if (m && +m[2] >= 1 && +m[2] <= 12) return `${m[1]}-${m[2]}`;
  return null;
}
// 个人设置里账户 / 分类改名：级联更新本人「未共享」账簿的实体与历史账目。
// renames 由调用方用 labelRenameMap 按稳定 id 算出，避免删除+新增被误判为改名。
function syncLedgerLabels(store, user, renames, kind, type) {
  if (!renames.size) return;
  for (const b of store.data.books || []) {
    if (b.userId !== user.id) continue;
    // 共享账簿的账户 / 分类在「分享 → 账户与分类」单独维护，不受个人设置影响
    if ((store.data.shares || []).some((s) => s.resourceType === 'book' && s.resourceId === b.id)) continue;
    const entities = kind === 'account' ? (b.accounts || []) : (b.categories?.[type] || []);
    for (const e of entities) if (renames.has(e.name)) e.name = renames.get(e.name);
    for (const l of store.data.ledger || []) {
      if (l.bookId !== b.id) continue;
      if (kind === 'account') {
        if (renames.has(l.account)) l.account = renames.get(l.account);
        if (renames.has(l.toAccount)) l.toAccount = renames.get(l.toAccount);
      } else if (l.type === type && renames.has(l.category)) l.category = renames.get(l.category);
    }
  }
}
function validReminder(v) {  if (!v) return null;
  const d = new Date(String(v).slice(0, 40));
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}
function sanitizeNoteMeta(meta) {
  if (!meta || typeof meta !== 'object' || Array.isArray(meta)) return null;
  const out = {};
  let i = 0;
  for (const k of Object.keys(meta)) {
    if (i++ >= 16) break;
    const v = meta[k];
    if (typeof v === 'string') out[k] = v.slice(0, 200);
    else if (typeof v === 'number' || typeof v === 'boolean') out[k] = v;
  }
  return Object.keys(out).length ? out : null;
}
function noteFields(body, key, existing = {}) {
  return {
    title: str(body.title, 160), color: str(body.color, 20) || '#6366f1',
    pinned: !!body.pinned,
    tags: Array.isArray(body.tags) ? body.tags.slice(0, 12).map((t) => str(t, 30)) : [],
    noteType: body.noteType !== undefined
      ? (NOTE_TYPES.includes(body.noteType) ? body.noteType : (existing.noteType || 'sticky'))
      : (existing.noteType || 'sticky'),
    reminderAt: body.reminderAt !== undefined ? validReminder(body.reminderAt) : (existing.reminderAt || null),
    reminderDone: body.reminderDone !== undefined ? !!body.reminderDone : !!existing.reminderDone,
    meta: body.meta !== undefined ? sanitizeNoteMeta(body.meta) : (existing.meta || null),
    body: seal(key, str(body.body, 200000))
  };
}
function pad2(n) { return String(n).padStart(2, '0'); }
function localDateTime(d = new Date()) {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}
function normalizeLedgerDate(v) {
  // 仅做解析，非法日期返回 null：新增/编辑时拒绝，导入时跳过该行
  return parseLedgerDate(v);
}
function ledgerFields(body) {
  const type = ['income', 'expense', 'transfer', 'adjust'].includes(body.type) ? body.type : 'expense';
  const account = str(body.account, 60) || '默认账户';
  const toAccount = type === 'transfer' ? str(body.toAccount, 60) : '';
  const rawAmount = Math.round(num(body.amount) * 100) / 100;
  if (type === 'adjust' && !rawAmount) fail(400, '校准金额不能为 0');
  const hasDate = body.date !== undefined && body.date !== null && body.date !== '';
  const parsedDate = hasDate ? parseLedgerDate(body.date) : localDateTime();
  if (hasDate && parsedDate === null) fail(400, '日期无效，请使用 YYYY-MM-DD 格式');
  return {
    type,
    // 校准记录保存带符号的差额（正为增加、负为减少），其余类型恒为正数
    amount: type === 'adjust' ? rawAmount : Math.max(0, rawAmount),
    category: type === 'transfer' ? '转账' : type === 'adjust' ? '余额校准' : (str(body.category, 40) || '其他'),
    account,
    toAccount,
    note: str(body.note, 500),
    date: parsedDate
  };
}
const LEDGER_CATEGORIES = {
  expense: ['餐饮', '购物', '交通', '居住', '娱乐', '医疗', '通讯', '订阅', '教育', '贷款', '花呗', '利息', '其他'],
  income: ['工资', '奖金', '兼职', '理财', '报销', '其他']
};

export function createApi(store) {
  const routes = [];
  const add = (method, routePath, handler, opts = {}) => {
    routes.push({ method, path: routePath, seg: routePath.split('/').filter(Boolean), handler, ...opts });
  };
  const PUBLIC = new Set(['GET /meta', 'GET /health', 'POST /auth/login', 'POST /auth/register', 'GET /auth/captcha', 'POST /auth/mfa/verify', 'POST /auth/device/challenge', 'POST /auth/device/verify']);

  // ---------------- 账簿 / 分享：公共权限助手 ----------------
  const ownerKey = (userId) => {
    const u = store.user(userId);
    if (!u) return null;
    try { return dataKeyFromEscrow(u); } catch { return null; }
  };
  const keyOf = (item, ctx) => ownerKey(item.userId) || ctx.session.dataKey;
  const escrowOverview = () => {
    const users = store.data.users || [];
    const online = new Set();
    for (const s of store.sessions.values()) {
      if (s.expiresAt > Date.now() && s.dataKey) online.add(s.userId);
    }
    const unmanaged = users.filter((u) => !u.keyEscrow);
    return {
      total: users.length,
      managed: users.length - unmanaged.length,
      unmanaged: unmanaged.length,
      onlineRecoverable: unmanaged.filter((u) => online.has(u.id)).length
    };
  };
  const accessLevel = (userId, resourceType, res) => {
    if (!res) return null;
    // 标记删除的账簿对所有人都只读（包括所有者），但分享关系仍保留，好友可进入备份
    if (resourceType === 'book' && res.deletingAt) return 'read';
    if (res.userId === userId) return 'owner';
    const s = store.data.shares.find((x) => x.resourceType === resourceType && x.resourceId === res.id && x.sharedWith === userId
      && x.status === 'accepted'); // 仅已接受的分享才授予访问权限
    // 分享记录的 ownerId 必须与资源真实所有者一致，损坏/导入的脏记录不得授予权限
    if (!s || s.ownerId !== res.userId) return null;
    return s.permission;
  };
  // 一条备忘提醒的所有接收者：所有者 + 所有已接受分享对象（pending 的不算）。
  const reminderRecipients = (n) => {
    const ids = [n.userId];
    for (const s of store.data.shares) {
      if (s.status === 'accepted' && s.resourceType === 'note' && s.resourceId === n.id && s.ownerId === n.userId
        && !ids.includes(s.sharedWith)) ids.push(s.sharedWith);
    }
    return ids;
  };
  // 笔记是否已接受分享给指定用户（用于重连补推时覆盖「共享给我的」逾期提醒）
  const sharedTo = (n, userId) => store.data.shares.some(
    (s) => s.status === 'accepted' && s.resourceType === 'note' && s.resourceId === n.id && s.ownerId === n.userId && s.sharedWith === userId
  );
  const defaultBookOf = (userId) => store.data.books.find((b) => b.userId === userId && b.isDefault)
    || store.data.books.find((b) => b.userId === userId) || null;
  const bookById = (id) => store.data.books.find((b) => b.id === id) || null;
  const bookIdOf = (l) => l.bookId || defaultBookOf(l.userId)?.id || '';
  // 永久删除账簿：连带删除其账目与分享；所有者至少保留一本账簿
  const purgeBook = (bookId) => {
    const book = bookById(bookId);
    if (!book) return;
    store.data.ledger = store.data.ledger.filter((l) => bookIdOf(l) !== bookId);
    store.data.books = store.data.books.filter((b) => b.id !== bookId);
    store.data.shares = store.data.shares.filter((s) => !(s.resourceType === 'book' && s.resourceId === bookId));
    if (!store.data.books.some((b) => b.userId === book.userId)) {
      store.data.books.push(makeBook(book.userId, '默认账簿', 'book', '#6366f1', true));
    }
  };
  const visibleBooks = (ctx) => store.data.books.filter((b) => accessLevel(ctx.user.id, 'book', b));
  const writableBook = (ctx, id, fallback = false) => {
    const book = bookById(id) || (fallback ? defaultBookOf(ctx.user.id) : null);
    if (!book) fail(404, '账簿不存在');
    if (book.deletingAt) fail(403, '账簿已标记删除，不可修改');
    const level = accessLevel(ctx.user.id, 'book', book);
    if (!level) fail(404, '账簿不存在');
    if (level === 'read') fail(403, '该账簿为只读分享，无法修改账目');
    return book;
  };
  // 账目级写权限：改与删遵循同一规则 —— 只能操作自己创建的，账簿所有者可操作全部。
  // 收敛到单点调用，避免出现「能改不能删」的权限割裂；前端按钮展示也必须与此对齐。
  const recordWritable = (ctx, item, book) => {
    const creatorId = item.createdBy || item.userId;
    return creatorId === ctx.user.id || book.userId === ctx.user.id;
  };
  const noteOut = (n, ctx) => {
    const level = accessLevel(ctx.user.id, 'note', n) || 'read';
    const owner = store.user(n.userId);
    return {
      id: n.id, title: n.title, color: n.color, pinned: !!n.pinned,
      tags: n.tags || [], body: open(keyOf(n, ctx), n.body),
      noteType: NOTE_TYPES.includes(n.noteType) ? n.noteType : 'sticky',
      reminderAt: n.reminderAt || null, reminderDone: !!n.reminderDone, meta: n.meta || null,
      permission: level, ownerId: n.userId, ownerName: owner?.displayName || owner?.username || '',
      shared: level !== 'owner', createdAt: n.createdAt, updatedAt: n.updatedAt
    };
  };
  const accountOwnerName = (ownerId) => {
    if (!ownerId || ownerId === 'shared') return '';
    const u = store.user(ownerId);
    return u?.displayName || u?.username || '';
  };
  const bookAccounts = (b) => (Array.isArray(b?.accounts) ? b.accounts : []);
  const bookCategories = (b) => (b?.categories && typeof b.categories === 'object'
    ? b.categories : { expense: [], income: [] });
  const accountOut = (a) => ({ ...a, ownerName: accountOwnerName(a.ownerId) });
  // 成员离开共享账簿后，其名下账户转为账簿共用，避免出现悬空归属
  const detachMemberAccounts = (bookId, userId) => {
    const book = bookById(bookId);
    if (!book) return;
    for (const a of bookAccounts(book)) if (a.ownerId === userId) a.ownerId = 'shared';
  };
  const bookOut = (b, ctx) => {
    const level = accessLevel(ctx.user.id, 'book', b);
    const owner = store.user(b.userId);
    return {
      id: b.id, userId: b.userId, name: b.name, icon: b.icon, color: b.color,
      isDefault: !!b.isDefault, permission: level, shared: b.userId !== ctx.user.id,
      ownerName: owner?.displayName || owner?.username || '',
      accounts: bookAccounts(b).map(accountOut),
      categories: bookCategories(b),
      recordCount: store.data.ledger.filter((l) => bookIdOf(l) === b.id).length,
      shareCount: store.data.shares.filter((s) => s.resourceType === 'book' && s.resourceId === b.id).length,
      deletingAt: b.deletingAt || null,
      createdAt: b.createdAt, updatedAt: b.updatedAt
    };
  };
  const resourceName = (type, id) => {
    if (type === 'book') return bookById(id)?.name || '已删除的账簿';
    return store.data.notes.find((n) => n.id === id)?.title || '已删除的笔记';
  };
  // 好友关系：一个无序用户对只对应一条记录，pending 需对方确认后成为 accepted
  const friendPairKey = (a, b) => [a, b].sort().join('|');
  const findRelation = (a, b) => store.data.friends.find(
    (f) => friendPairKey(f.requesterId, f.addresseeId) === friendPairKey(a, b)
  ) || null;
  const isFriend = (a, b) => findRelation(a, b)?.status === 'accepted';
  const relationOf = (me, other) => {
    const f = findRelation(me, other);
    if (!f) return 'none';
    if (f.status === 'accepted') return 'accepted';
    return f.addresseeId === me ? 'pending-in' : 'pending-out';
  };
  const friendUserOut = (u, me) => ({
    id: u.id, username: u.username, displayName: u.displayName || u.username,
    avatarColor: u.avatarColor || '#6366f1', avatar: u.avatar || '', status: u.status,
    relation: relationOf(me, u.id)
  });
  const friendRelationOut = (f, me) => {
    const otherId = f.requesterId === me ? f.addresseeId : f.requesterId;
    const u = store.user(otherId);
    return {
      id: f.id, status: f.status, direction: f.addresseeId === me ? 'incoming' : 'outgoing',
      requesterId: f.requesterId, addresseeId: f.addresseeId,
      user: u ? friendUserOut(u, me) : null,
      createdAt: f.createdAt, updatedAt: f.updatedAt
    };
  };
  const shareResourceOwner = (type, id) => type === 'book'
    ? bookById(id)?.userId : store.data.notes.find((n) => n.id === id)?.userId;
  const shareOut = (s) => {
    const realOwnerId = shareResourceOwner(s.resourceType, s.resourceId) || s.ownerId;
    const owner = store.user(realOwnerId);
    const friend = store.user(s.sharedWith);
    return {
      id: s.id, resourceType: s.resourceType, resourceId: s.resourceId,
      resourceName: resourceName(s.resourceType, s.resourceId),
      ownerId: realOwnerId, ownerName: owner?.displayName || owner?.username || '',
      sharedWith: s.sharedWith, username: friend?.username || '',
      displayName: friend?.displayName || friend?.username || '',
      avatarColor: friend?.avatarColor || '#6366f1',
      avatar: friend?.avatar || '',
      permission: s.permission, isFriend: isFriend(s.ownerId, s.sharedWith),
      status: s.status || 'accepted', // 老数据无 status 时默认 accepted
      createdAt: s.createdAt, updatedAt: s.updatedAt
    };
  };
  // ---------------- 通知助手 ----------------
  const NOTIF_WINDOW_MS = 60 * 60 * 1000;
  const notify = (ctx, recipients, type, info = {}) => {
    if (!NOTIFICATION_TYPES.includes(type)) return;
    const actor = ctx.user;
    const stamp = now();
    const stampMs = Date.now();
    const resourceType = info.resourceType || '';
    const resourceId = info.resourceId || '';
    const nameSnapshot = info.resourceName ?? '';
    const payload = { ...(info.payload || {}) };
    const sent = [];
    for (const rid of [...new Set(recipients)]) {
      if (!rid || rid === actor.id) continue;
      if (!store.data.users.some((u) => u.id === rid && u.status === 'active')) continue;
      // 1 小时窗口内同接收者 + 同类型 + 同资源的未读通知聚合，避免高频编辑刷屏
      const existing = store.data.notifications.find((n) => n.recipientId === rid && n.type === type
        && n.resourceType === resourceType && n.resourceId === resourceId
        && !n.readAt && stampMs - new Date(n.createdAt).getTime() < NOTIF_WINDOW_MS);
      if (existing) {
        existing.count = (existing.count || 1) + 1;
        existing.updatedAt = stamp;
        existing.actorId = actor.id;
        existing.actorName = actor.displayName || actor.username;
        if (nameSnapshot) existing.resourceName = nameSnapshot;
        const prevCount = Number(existing.payload?.count) || 0;
        Object.assign(existing.payload, payload);
        if (payload.count) existing.payload.count = prevCount + Number(payload.count);
        sent.push(existing);
      } else {
        const nt = {
          id: uid('nt_'), recipientId: rid, actorId: actor.id,
          actorName: actor.displayName || actor.username, type,
          resourceType, resourceId, resourceName: nameSnapshot,
          payload, count: 1, createdAt: stamp, updatedAt: stamp, readAt: null
        };
        store.data.notifications.push(nt);
        sent.push(nt);
      }
    }
    // 实时推送给在线接收者（SSE）；离线用户下次打开应用会因 45s 轮询兜底而看到。
    for (const nt of sent) publish(nt.recipientId, 'notification', nt);
    const max = Number(store.data.settings?.notificationMaxItems || 0);
    if (max > 0 && store.data.notifications.length > max) {
      store.data.notifications.sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
      store.data.notifications.splice(0, store.data.notifications.length - max);
    }
  };
  const shareRecipients = (type, id, actorId) => {
    const ids = new Set();
    for (const s of store.data.shares) {
      if (s.resourceType !== type || s.resourceId !== id) continue;
      // 仅已接受的分享才接收资源变更通知；pending 的接收者还未获得访问权限，不需要知道内容变更
      if (s.status !== 'accepted') continue;
      if (!isFriend(s.ownerId, s.sharedWith)) continue;
      ids.add(s.sharedWith);
    }
    const ownerId = shareResourceOwner(type, id);
    if (ownerId && ownerId !== actorId) ids.add(ownerId);
    ids.delete(actorId);
    return [...ids];
  };
  const notifyResource = (ctx, event, type, id, payload = {}) => {
    notify(ctx, shareRecipients(type, id, ctx.user.id), event, {
      resourceType: type, resourceId: id, resourceName: resourceName(type, id), payload
    });
  };
  const notifyShare = (ctx, share, type, payload = {}) => {
    if (!isFriend(share.ownerId, share.sharedWith)) return;
    const recipient = share.ownerId === ctx.user.id ? share.sharedWith : share.ownerId;
    notify(ctx, [recipient], type, {
      resourceType: share.resourceType, resourceId: share.resourceId,
      resourceName: resourceName(share.resourceType, share.resourceId), payload
    });
  };
  const notifyFriend = (ctx, recipientId, type, payload = {}) => {
    notify(ctx, [recipientId], type, { payload });
  };
  const bookFields = (body, existing = {}) => ({
    name: str(body.name, 60) || existing.name || '默认账簿',
    icon: BOOK_ICONS.includes(body.icon) ? body.icon : (existing.icon || 'book'),
    color: /^#[0-9a-fA-F]{6}$/.test(body.color || '') ? body.color : (existing.color || '#6366f1')
  });

  // ---------------- 元数据 / 认证 ----------------
  add('GET', '/meta', () => {
    const s = store.data.settings;
    // version: 服务器自身版本（来自 core.js DEFAULT_SETTINGS，启动时同步）；
    // serverVersion: 同值、显式命名，供前端区分为「服务器版本」，
    // 前端 session.meta.version 会在收到 meta 后覆盖为客户端真实版本（__LPN_VERSION__），
    // 以区分客户端版本（各端可能不同）与服务器版本（全局唯一）。
    return {
      app: 'LongPasswordNote', version: s.version, serverVersion: s.version, siteName: s.siteName,
      siteHeadline: s.siteHeadline, siteSubtitle: s.siteSubtitle,
      defaultLang: s.defaultLang, defaultTheme: s.defaultTheme, defaultAccent: s.defaultAccent,
      allowRegistration: !!s.allowRegistration, maintenance: !!s.maintenance,
      sessionMinutes: s.sessionMinutes, minPasswordLength: s.minPasswordLength,
      // /meta 是公开接口，不能下发初始账号密码，否则「每次都要输入密码」形同虚设。
      // 初始凭据只出现在安装向导 / 服务端安装日志中，首次登录后应立即修改。
      demo: {}
    };
  });
  add('GET', '/health', () => ({
    status: 'ok', version: store.data.settings.version, uptime: Math.round(process.uptime()),
    node: process.version, platform: process.platform, time: now()
  }));

  // ---------------- 安全增强：验证码 / MFA / 告警 ----------------
  const captchaStore = new Map();
  const mfaTokens = new Map();
  function parseAllowlist(s) {
    return String(s || '').split(/[,\n\s]+/).map((x) => x.trim()).filter(Boolean);
  }
  function captchaSvg(text) {
    const w = 120, h = 40; const colors = ['#6366f1', '#0ea5e9', '#10b981', '#f59e0b', '#ef4444'];
    let lines = '';
    for (let i = 0; i < 4; i++) { const c = colors[i % colors.length]; const y1 = 5 + Math.floor(Math.random() * (h - 10)); const y2 = 5 + Math.floor(Math.random() * (h - 10)); lines += `<line x1="0" y1="${y1}" x2="${w}" y2="${y2}" stroke="${c}" stroke-width="1" opacity="0.4"/>`; }
    let tspans = '';
    for (let i = 0; i < text.length; i++) { const c = colors[i % colors.length]; const x = 14 + i * 20; const y = 28 + Math.floor(Math.random() * 6); const rot = -20 + Math.floor(Math.random() * 40); tspans += `<text x="${x}" y="${y}" font-size="24" font-family="monospace" font-weight="bold" fill="${c}" transform="rotate(${rot} ${x} ${y})">${text[i]}</text>`; }
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><rect width="${w}" height="${h}" fill="#f1f5f9"/><circle cx="${20 + Math.random() * 80}" cy="${Math.random() * h}" r="${8 + Math.random() * 10}" fill="#e2e8f0" opacity="0.5"/>${lines}${tspans}</svg>`;
  }
  function genCaptcha() {
    const code = String(Math.floor(100000 + Math.random() * 900000));
    const id = uid('cap_');
    captchaStore.set(id, { code, expires: Date.now() + 5 * 60_000 });
    return { id, svg: captchaSvg(code) };
  }
  function verifyCaptcha(id, code) {
    if (!id || code === undefined) return false;
    const e = captchaStore.get(id);
    if (!e || e.expires < Date.now()) { captchaStore.delete(id); return false; }
    const ok = e.code === String(code).trim();
    if (ok) captchaStore.delete(id);
    return ok;
  }
  function issueMfaToken(userId, dataKey) { const t = uid('mfa_'); mfaTokens.set(t, { userId, dataKey, expires: Date.now() + 5 * 60_000 }); return t; }
  function alertAdmins(detail) {
    const stamp = now();
    for (const a of store.data.users.filter((u) => u.role === 'admin' && u.status === 'active')) {
      const nt = { id: uid('nt_'), recipientId: a.id, actorId: null, actorName: '系统', type: 'security.alert', resourceType: '', resourceId: '', resourceName: '', payload: { detail }, count: 1, createdAt: stamp, updatedAt: stamp, readAt: null };
      store.data.notifications.push(nt);
      publish(a.id, 'notification', nt);
    }
  }

  add('POST', '/auth/login', (ctx) => {
    const username = str(ctx.body.username, 80).toLowerCase().trim();
    const password = str(ctx.body.password, 500);
    ctx.skipAudit = true;
    const ip = ctx.ip;
    const settings = store.data.settings;
    const allowlist = parseAllowlist(settings.ipAllowlist);
    if (allowlist.length && !allowlist.includes(ip)) {
      store.audit({ userId: null, username, action: 'auth.login', resource: '认证', ip, ua: ctx.ua, result: 'failed', detail: 'IP 不在允许列表' });
      store.saveSoon();
      fail(403, '当前网络地址不在允许登录的列表中', 'ip_blocked');
    }
    const threshold = Number(settings.loginFailCaptchaThreshold) || 5;
    const attempts = loginAttempts.get(ip);
    if (attempts && attempts.count >= threshold && !verifyCaptcha(ctx.body.captchaId, ctx.body.captcha)) {
      fail(400, '请输入正确的验证码', 'captcha_required');
    }
    const bucket = loginAttempts.get(ip) || { count: 0, until: 0 };
    if (bucket.until > Date.now()) fail(429, '尝试次数过多，请稍后再试', 'rate_limited');
    const user = store.data.users.find((u) => u.username === username);
    const base = { userId: user?.id || null, username, action: 'auth.login', resource: '认证', ip, ua: ctx.ua };
    if (user && user.lockedUntil && user.lockedUntil > Date.now()) {
      store.audit({ ...base, result: 'failed', detail: '账号已被临时锁定' });
      store.saveSoon();
      fail(423, '账号已被临时锁定，请稍后再试或联系管理员', 'locked');
    }
    if (!user || !verifyPassword(password, user.salt, user.passwordHash, user.kdf)) {
      if (user) {
        user.failedAttempts = (user.failedAttempts || 0) + 1;
        if (user.failedAttempts >= 5) user.lockedUntil = Date.now() + 15 * 60_000;
      }
      bucket.count++;
      if (bucket.count >= 8) { bucket.until = Date.now() + 5 * 60_000; bucket.count = 0; }
      loginAttempts.set(ip, bucket);
      if (bucket.count >= (Number(settings.loginAlertThreshold) || 10)) alertAdmins(`登录失败次数过多（IP ${ip}，账号 ${username}）`);
      store.audit({ ...base, result: 'failed', detail: `登录失败：${username}` });
      store.saveSoon();
      fail(401, '用户名或密码错误', 'bad_credentials');
    }
    if (user.status !== 'active') {
      store.audit({ ...base, result: 'failed', detail: '账号已被禁用' });
      store.saveSoon();
      fail(403, '账号已被禁用，请联系管理员', 'disabled');
    }
    if (settings.maintenance && user.role !== 'admin') {
      fail(503, '系统维护中，仅管理员可登录', 'maintenance');
    }
    if (user.mfaEnabled) {
      const dataKey = dataKeyFromPassword(user, password) || dataKeyFromEscrow(user);
      const mfaToken = issueMfaToken(user.id, dataKey);
      store.audit({ ...base, result: 'pending', detail: '等待 MFA 验证' });
      store.save();
      return { mfaRequired: true, mfaToken };
    }
    loginAttempts.delete(ip);
    const dataKey = dataKeyFromPassword(user, password) || dataKeyFromEscrow(user);
    user.lastLoginAt = now(); user.lastLoginIp = ip; user.failedAttempts = 0;
    const expDays = Number(settings.passwordExpireDays) || 0;
    const expired = expDays > 0 && user.passwordChangedAt && (Date.now() - new Date(user.passwordChangedAt).getTime() > expDays * 86400000);
    const session = store.createSession(user, dataKey, ip, ctx.ua);
    store.audit({ ...base, result: 'success', detail: `${user.displayName} 登录成功` });
    store.save();
    return { token: session.token, expiresAt: new Date(session.expiresAt).toISOString(), user: safeUser(user), settings: publicSettings(settings), passwordExpired: expired };
  });

  add('GET', '/auth/captcha', (ctx) => genCaptcha());

  add('GET', '/auth/mfa/setup', (ctx) => {
    if (ctx.user.mfaEnabled) return { enabled: true };
    const secret = totpSecret();
    ctx.user.mfaSecret = seal(SECRET, secret);
    store.save();
    return { enabled: false, secret, uri: totpUri(secret, ctx.user.username) };
  });

  add('POST', '/auth/mfa/enable', (ctx) => {
    const code = str(ctx.body.code, 10);
    if (!ctx.user.mfaSecret) fail(400, '请先获取 MFA 设置');
    const secret = open(SECRET, ctx.user.mfaSecret);
    if (!secret || !verifyTotp(secret, code)) fail(400, '动态验证码不正确');
    ctx.user.mfaEnabled = true;
    store.save();
    return { ok: true, enabled: true };
  });

  add('POST', '/auth/mfa/disable', (ctx) => {
    const code = str(ctx.body.code, 10);
    if (!ctx.user.mfaEnabled || !ctx.user.mfaSecret) fail(400, 'MFA 未启用');
    const secret = open(SECRET, ctx.user.mfaSecret);
    if (!secret || !verifyTotp(secret, code)) fail(400, '动态验证码不正确');
    ctx.user.mfaEnabled = false;
    store.save();
    return { ok: true, enabled: false };
  });

  add('POST', '/auth/mfa/verify', (ctx) => {
    const mfaToken = str(ctx.body.mfaToken, 60);
    const code = str(ctx.body.code, 10);
    const entry = mfaTokens.get(mfaToken);
    if (!entry || entry.expires < Date.now()) { mfaTokens.delete(mfaToken); fail(401, '验证已过期，请重新登录', 'mfa_expired'); }
    const user = store.data.users.find((u) => u.id === entry.userId);
    if (!user || !user.mfaEnabled || !user.mfaSecret) fail(400, 'MFA 未启用', 'mfa_off');
    const secret = open(SECRET, user.mfaSecret);
    if (!secret || !verifyTotp(secret, code)) fail(400, '动态验证码不正确', 'mfa_invalid');
    mfaTokens.delete(mfaToken);
    loginAttempts.delete(ctx.ip);
    const expDays = Number(store.data.settings.passwordExpireDays) || 0;
    const expired = expDays > 0 && user.passwordChangedAt && (Date.now() - new Date(user.passwordChangedAt).getTime() > expDays * 86400000);
    const session = store.createSession(user, entry.dataKey, ctx.ip, ctx.ua);
    store.audit({ userId: user.id, username: user.username, action: 'auth.login', resource: '认证', ip: ctx.ip, ua: ctx.ua, result: 'success', detail: `${user.displayName} 登录成功(MFA)` });
    store.save();
    return { token: session.token, expiresAt: new Date(session.expiresAt).toISOString(), user: safeUser(user), settings: publicSettings(store.data.settings), passwordExpired: expired };
  });

  add('GET', '/auth/sessions', (ctx) => {
    const list = store.listUserSessions(ctx.user.id).map((s) => ({ ...s, isCurrent: s.id === ctx.session.token }));
    return { sessions: list };
  });

  add('DELETE', '/auth/sessions', (ctx) => {
    store.revokeOtherSessions(ctx.user.id, ctx.session.token);
    store.save();
    return { ok: true };
  });

  add('DELETE', '/auth/sessions/:id', (ctx) => {
    store.revokeSession(ctx.user.id, ctx.params.id);
    store.save();
    return { ok: true };
  });

  // ---------------- SSE 一次性票据 ----------------
  // EventSource 无法携带 Authorization 头，原先把会话令牌放在 URL query，
  // 会落入反向代理/网关访问日志。改为：POST /stream/ticket 用授权头换取
  // 30 秒一次性票据，SSE 连接凭票据鉴权、用后即焚（票据与用户绑定）。
  const streamTickets = new Map();
  add('POST', '/stream/ticket', (ctx) => {
    const t = randomBytes(24).toString('hex');
    streamTickets.set(t, { userId: ctx.user.id, expires: Date.now() + 30_000 });
    return { ticket: t };
  });

  add('POST', '/auth/register', (ctx) => {
    if (!store.data.settings.allowRegistration) fail(403, '管理员已关闭自助注册');
    const username = str(ctx.body.username, 40).trim();
    const password = str(ctx.body.password, 500);
    if (!/^[a-zA-Z0-9_.-]{3,40}$/.test(username)) fail(400, '用户名需为 3-40 位字母、数字、_ . -');
    if (store.data.users.some((u) => u.username === username.toLowerCase())) fail(409, '用户名已存在');
    validatePassword(password, store.data.settings);
    const user = createUser({
      username, password,
      displayName: str(ctx.body.displayName, 60) || username,
      email: str(ctx.body.email, 120), role: 'user',
      escrowEnabled: store.data.settings.escrowEnabled !== false
    });
    user.prefs = { ...DEFAULT_PREFS, lang: store.data.settings.defaultLang, theme: store.data.settings.defaultTheme, accent: store.data.settings.defaultAccent };
    store.data.users.push(user);
    const regBook = makeBook(user.id, '默认账簿', 'book', '#6366f1', true);
    Object.assign(regBook, bookEntitiesFromPrefs(user.prefs));
    store.data.books.push(regBook);
    return { user: safeUser(user) };
  }, { audit: 'user.register' });

  // ---------------- 设备凭证（Windows Hello / 生物解锁） ----------------
  // 私钥仅存于客户端并由系统生物识别门控；服务端只保存公钥，用一次性挑战验签。
  // dataKey 用服务端主密钥加密后交给客户端保管，验签通过才解封，客户端无法伪造。
  const deviceChallenges = new Map();
  const deviceFailures = new Map();

  add('POST', '/auth/device/challenge', (ctx) => {
    ctx.skipAudit = true;
    const username = str(ctx.body.username, 80).toLowerCase().trim();
    const deviceId = str(ctx.body.deviceId, 80);
    if (!username || !deviceId) fail(400, '缺少设备信息');
    const bucket = deviceFailures.get(ctx.ip);
    if (bucket?.until > Date.now()) fail(429, '尝试次数过多，请稍后再试', 'rate_limited');
    for (const [k, v] of deviceChallenges) if (v.expires < Date.now()) deviceChallenges.delete(k);
    const challenge = randomBytes(32).toString('base64');
    deviceChallenges.set(challenge, { username, deviceId, expires: Date.now() + 60_000 });
    return { challenge, expiresIn: 60 };
  });

  add('POST', '/auth/device/verify', (ctx) => {
    ctx.skipAudit = true;
    const username = str(ctx.body.username, 80).toLowerCase().trim();
    const deviceId = str(ctx.body.deviceId, 80);
    const challenge = str(ctx.body.challenge, 200);
    const signature = str(ctx.body.signature, 2000);
    const credential = str(ctx.body.credential, 8000);
    const base = { userId: null, username, action: 'auth.biounlock', resource: '认证', ip: ctx.ip, ua: ctx.ua };
    const reject = (detail) => {
      const bucket = deviceFailures.get(ctx.ip) || { count: 0, until: 0 };
      bucket.count++;
      if (bucket.count >= 8) { bucket.until = Date.now() + 5 * 60_000; bucket.count = 0; }
      deviceFailures.set(ctx.ip, bucket);
      store.audit({ ...base, result: 'failed', detail });
      store.save();
      fail(401, '生物解锁失败，请改用密码登录', 'bad_credentials');
    };
    const entry = deviceChallenges.get(challenge);
    deviceChallenges.delete(challenge); // 挑战一次性使用，防重放
    if (!entry || entry.expires < Date.now() || entry.username !== username || entry.deviceId !== deviceId) reject('挑战无效或已过期');
    const user = store.data.users.find((u) => u.username === username);
    const cred = (user?.deviceCredentials || []).find((c) => c.id === deviceId);
    if (!user || user.status !== 'active' || !cred) reject('设备凭证不存在或已撤销');
    base.userId = user.id;
    let signed = false;
    try {
      const key = createPublicKey({ key: Buffer.from(cred.publicKey, 'base64'), format: 'der', type: 'spki' });
      signed = cryptoVerify('sha256', Buffer.from(challenge, 'base64'), { key, dsaEncoding: 'ieee-p1363' }, Buffer.from(signature, 'base64'));
    } catch { /* 签名格式非法 */ }
    if (!signed) reject('设备签名校验失败');
    let dataKey = null;
    try {
      const payload = JSON.parse(open(SECRET, JSON.parse(credential)));
      // 绑定改密时间：用户改密后旧的生物凭证立即失效，必须重新启用
      if (payload.uid === user.id && payload.did === deviceId && (payload.pwdAt || null) === (user.passwordChangedAt || null)) {
        dataKey = Buffer.from(payload.key, 'base64');
      }
      if (!dataKey || dataKey.length !== 32) dataKey = null;
    } catch { dataKey = null; }
    if (!dataKey) reject('设备凭证已失效，请重新启用生物解锁');
    const settings = store.data.settings;
    if (settings.maintenance && user.role !== 'admin') fail(503, '系统维护中，仅管理员可登录', 'maintenance');
    deviceFailures.delete(ctx.ip);
    cred.lastUsedAt = now();
    user.lastLoginAt = now(); user.lastLoginIp = ctx.ip;
    const expDays = Number(settings.passwordExpireDays) || 0;
    const expired = expDays > 0 && user.passwordChangedAt && (Date.now() - new Date(user.passwordChangedAt).getTime() > expDays * 86400000);
    const session = store.createSession(user, dataKey, ctx.ip, ctx.ua);
    store.audit({ ...base, result: 'success', detail: `${user.displayName} 生物解锁成功` });
    store.save();
    return { token: session.token, expiresAt: new Date(session.expiresAt).toISOString(), user: safeUser(user), settings: publicSettings(settings), passwordExpired: expired };
  });

  add('GET', '/auth/device', (ctx) => ({
    devices: (ctx.user.deviceCredentials || []).map((c) => ({ id: c.id, name: c.name, createdAt: c.createdAt, lastUsedAt: c.lastUsedAt || null }))
  }));

  add('POST', '/auth/device/enroll', (ctx) => {
    const deviceId = str(ctx.body.deviceId, 80);
    const publicKey = str(ctx.body.publicKey, 2000);
    const name = str(ctx.body.name, 80) || 'Windows Hello';
    const password = str(ctx.body.password, 500);
    if (!deviceId || !publicKey) fail(400, '设备信息不完整');
    if (!verifyPassword(password, ctx.user.salt, ctx.user.passwordHash, ctx.user.kdf)) fail(401, '密码不正确', 'bad_credentials');
    try {
      const key = createPublicKey({ key: Buffer.from(publicKey, 'base64'), format: 'der', type: 'spki' });
      if (key.asymmetricKeyType !== 'ec' || key.asymmetricKeyDetails?.namedCurve !== 'prime256v1') fail(400, '仅支持 P-256 设备公钥');
    } catch (e) { if (e instanceof ApiError) throw e; fail(400, '设备公钥无效'); }
    const dataKey = dataKeyFromPassword(ctx.user, password) || dataKeyFromEscrow(ctx.user);
    if (!dataKey) fail(409, '当前账号无法解封数据密钥，请检查服务端托管设置');
    const list = ctx.user.deviceCredentials || (ctx.user.deviceCredentials = []);
    const existing = list.find((c) => c.id === deviceId);
    // 同一台设备为不同服务器注册时生成不同 deviceId，旧条目会占满配额。
    // 达上限时优先淘汰同类设备（Windows Hello 等）中最久未使用的一条，而不是直接拒绝新服务器。
    if (!existing && list.length >= 8) {
      const age = (c) => c.lastUsedAt || c.createdAt || '';
      const sameName = list.filter((c) => c.name === name).sort((a, b) => age(a).localeCompare(age(b)));
      const oldest = sameName[0] || [...list].sort((a, b) => age(a).localeCompare(age(b)))[0];
      if (oldest) {
        list.splice(list.indexOf(oldest), 1);
        store.audit({ userId: ctx.user.id, username: ctx.user.username, action: 'auth.biorevoke', resource: '认证', ip: ctx.ip, ua: ctx.ua, result: 'success', detail: `设备数量达上限，自动撤销旧设备：${oldest.name}` });
      }
    }
    if (existing) Object.assign(existing, { publicKey, name });
    else list.push({ id: deviceId, name, publicKey, createdAt: now(), lastUsedAt: null });
    const credential = JSON.stringify(seal(SECRET, JSON.stringify({ uid: ctx.user.id, did: deviceId, key: dataKey.toString('base64'), pwdAt: ctx.user.passwordChangedAt || null })));
    store.audit({ userId: ctx.user.id, username: ctx.user.username, action: 'auth.bioenroll', resource: '认证', ip: ctx.ip, ua: ctx.ua, result: 'success', detail: `注册生物解锁设备：${name}` });
    store.save();
    return { ok: true, credential };
  });

  add('POST', '/auth/device/revoke', (ctx) => {
    const id = str(ctx.body.deviceId, 80);
    const before = (ctx.user.deviceCredentials || []).length;
    ctx.user.deviceCredentials = (ctx.user.deviceCredentials || []).filter((c) => c.id !== id);
    if (ctx.user.deviceCredentials.length !== before) {
      store.audit({ userId: ctx.user.id, username: ctx.user.username, action: 'auth.biorevoke', resource: '认证', ip: ctx.ip, ua: ctx.ua, result: 'success', detail: `撤销生物解锁设备：${id}` });
      store.save();
    }
    return { ok: true };
  });

  add('POST', '/auth/logout', (ctx) => {
    store.sessions.delete(ctx.session.token);
    ctx.skipAudit = true;
    return { ok: true };
  });
  add('GET', '/auth/me', (ctx) => ({
    user: safeUser(ctx.user), settings: publicSettings(store.data.settings),
    server: { version: store.data.settings.version, time: now() }
  }));
  add('POST', '/auth/change-password', (ctx) => {
    const oldPwd = str(ctx.body.oldPassword, 500);
    const newPwd = str(ctx.body.newPassword, 500);
    if (!verifyPassword(oldPwd, ctx.user.salt, ctx.user.passwordHash, ctx.user.kdf)) fail(400, '当前密码不正确');
    validatePassword(newPwd, store.data.settings);
    const vaultKeyB64 = dataKeyFromPassword(ctx.user, oldPwd) || dataKeyFromEscrow(ctx.user);
    if (!vaultKeyB64) fail(400, '无法获取当前密钥材料，请重新登录后再试');
    try {
      setPassword(ctx.user, newPwd, { vaultKeyB64, historyCount: store.data.settings.passwordHistoryCount });
    } catch (e) { fail(400, e.message || '修改失败'); }
    store.revokeOtherSessions(ctx.user.id, ctx.session.token);
    store.sessions.delete(ctx.session.token);
    ctx.skipAudit = true;
    store.audit({ userId: ctx.user.id, username: ctx.user.username, action: 'auth.password', resource: '认证', detail: '修改了自己的登录密码', ip: ctx.ip, ua: ctx.ua });
    store.save();
    return { ok: true, relogin: true };
  });
  add('PUT', '/prefs', (ctx) => {
    const allowed = ['theme', 'accent', 'lang', 'density', 'autoLock', 'clipboardClear', 'maskPassword', 'startPage', 'folders', 'accounts', 'categories', 'vaultCards', 'ledgerCards'];
    const patch = pick(ctx.body, allowed);
    if (patch.theme && !['light', 'dark', 'system'].includes(patch.theme)) delete patch.theme;
    // 客户端新增的标签没有 id，落库前补齐，确保改名时能按 id 识别
    if (Array.isArray(patch.folders)) patch.folders = assignLabelIds(patch.folders);
    if (Array.isArray(patch.accounts)) patch.accounts = assignLabelIds(patch.accounts);
    if (patch.categories) {
      patch.categories = { ...patch.categories };
      if (Array.isArray(patch.categories.expense)) patch.categories.expense = assignLabelIds(patch.categories.expense);
      if (Array.isArray(patch.categories.income)) patch.categories.income = assignLabelIds(patch.categories.income);
    }
    const oldFolders = Array.isArray(ctx.user.prefs?.folders) ? ctx.user.prefs.folders.slice() : [];
    const oldAccounts = ctx.user.prefs?.accounts;
    const oldCategories = ctx.user.prefs?.categories;
    ctx.user.prefs = { ...ctx.user.prefs, ...patch };
    // 分组改名 / 删除时同步更新密码记录，避免下拉里残留旧分组
    if (Array.isArray(patch.folders)) syncFolders(store, ctx.user, oldFolders, patch.folders);
    // 账户 / 分类改名时同步个人未共享账簿的历史账目，写错名称无需删记录重录。
    // 用稳定 id 算改名映射：只有「同一项被改名」才级联，删除+新增不会错改历史。
    if (Array.isArray(patch.accounts)) syncLedgerLabels(store, ctx.user, labelRenameMap(oldAccounts, patch.accounts), 'account');
    if (Array.isArray(patch.categories?.expense)) syncLedgerLabels(store, ctx.user, labelRenameMap(oldCategories?.expense, patch.categories.expense), 'category', 'expense');
    if (Array.isArray(patch.categories?.income)) syncLedgerLabels(store, ctx.user, labelRenameMap(oldCategories?.income, patch.categories.income), 'category', 'income');
    ctx.skipAudit = true;
    store.save();
    return { prefs: ctx.user.prefs };
  });

  // ---------------- 密码库 ----------------
  add('GET', '/vault', (ctx) => {
    const q = str(ctx.query.q).toLowerCase();
    const folder = str(ctx.query.folder);
    const tag = str(ctx.query.tag);
    return store.data.vault
      .filter((v) => v.userId === ctx.user.id)
      .map((v) => vaultOut(v, ctx.session.dataKey))
      .filter((v) => (!q || [v.title, v.username, v.url, v.password, ...v.tags].join(' ').toLowerCase().includes(q))
        && (!folder || v.folder === folder) && (!tag || v.tags.includes(tag)))
      .sort((a, b) => Number(b.favorite) - Number(a.favorite) || b.updatedAt.localeCompare(a.updatedAt));
  });
  add('POST', '/vault', (ctx) => {
    if (!str(ctx.body.title)) fail(400, '名称不能为空');
    const item = { id: uid('v_'), userId: ctx.user.id, ...vaultFields(ctx.body, ctx.session.dataKey), createdAt: now(), updatedAt: now() };
    store.data.vault.push(item);
    registerFolder(ctx.user, item.folder);
    return vaultOut(item, ctx.session.dataKey);
  }, { audit: 'vault.create' });
  add('PUT', '/vault/:id', (ctx) => {
    const item = store.data.vault.find((v) => v.id === ctx.params.id && v.userId === ctx.user.id);
    if (!item) fail(404, '记录不存在');
    Object.assign(item, vaultFields(ctx.body, ctx.session.dataKey), { updatedAt: now() });
    registerFolder(ctx.user, item.folder);
    return vaultOut(item, ctx.session.dataKey);
  }, { audit: 'vault.update' });
  add('DELETE', '/vault/:id', (ctx) => {
    const i = store.data.vault.findIndex((v) => v.id === ctx.params.id && v.userId === ctx.user.id);
    if (i < 0) fail(404, '记录不存在');
    store.data.vault.splice(i, 1);
    return { ok: true };
  }, { audit: 'vault.delete' });
  add('POST', '/vault/generate', (ctx) => {
    ctx.skipAudit = true;
    const pwd = generatePassword(ctx.body || {});
    return { password: pwd, score: passwordScore(pwd) };
  });
  add('POST', '/vault/import', (ctx) => {
    const items = Array.isArray(ctx.body.items) ? ctx.body.items.slice(0, 2000) : [];
    let count = 0;
    for (const raw of items) {
      if (!raw || !str(raw.title)) continue;
      const item = { id: uid('v_'), userId: ctx.user.id, ...vaultFields(raw, ctx.session.dataKey), createdAt: now(), updatedAt: now() };
      store.data.vault.push(item);
      registerFolder(ctx.user, item.folder);
      count++;
    }
    return { imported: count };
  }, { audit: 'vault.import' });

  // ---------------- 账簿 ----------------
  add('GET', '/books', (ctx) => visibleBooks(ctx).map((b) => bookOut(b, ctx))
    .sort((a, b) => Number(b.isDefault) - Number(a.isDefault) || Number(a.shared) - Number(b.shared) || a.createdAt.localeCompare(b.createdAt)));
  add('POST', '/books', (ctx) => {
    const name = str(ctx.body.name, 60);
    if (!name) fail(400, '账簿名称不能为空');
    if (store.data.books.some((b) => b.userId === ctx.user.id && b.name === name)) fail(409, '同名账簿已存在');
    const book = makeBook(ctx.user.id, name, ctx.body.icon, ctx.body.color);
    // 用创建者的个人账户 / 分类偏好初始化账簿实体
    Object.assign(book, bookEntitiesFromPrefs(ctx.user.prefs));
    store.data.books.push(book);
    return bookOut(book, ctx);
  }, { audit: 'book.create' });
  add('PUT', '/books/:id', (ctx) => {
    const book = bookById(ctx.params.id);
    if (!book || book.userId !== ctx.user.id) fail(404, '账簿不存在');
    if (book.deletingAt) fail(403, '账簿已标记删除，不可修改');
    Object.assign(book, bookFields(ctx.body, book), { updatedAt: now() });
    if (ctx.body.isDefault === true) {
      for (const b of store.data.books.filter((x) => x.userId === ctx.user.id)) b.isDefault = b.id === book.id;
    }
    notifyResource(ctx, 'record.updated', 'book', book.id, { targetName: book.name });
    return bookOut(book, ctx);
  }, { audit: 'book.update' });
  add('DELETE', '/books/:id', (ctx) => {
    const book = bookById(ctx.params.id);
    if (!book || book.userId !== ctx.user.id) fail(404, '账簿不存在');
    const own = store.data.books.filter((b) => b.userId === ctx.user.id);
    if (own.length <= 1) fail(400, '至少需要保留一个账簿');
    const shared = store.data.shares.some((s) => s.resourceType === 'book' && s.resourceId === book.id);
    if (!shared) {
      // 未分享：账簿与里面的账目一起永久删除，不可恢复
      const deletedRecords = store.data.ledger.filter((l) => bookIdOf(l) === book.id).length;
      purgeBook(book.id);
      ctx.auditExtra = { bookName: book.name, mode: 'purge', deletedRecords };
      return { ok: true, pending: false, deletedRecords };
    }
    // 已分享：进入 24 小时删除缓冲期，权限全部降为只读，分享保留供好友备份
    if (!book.deletingAt) {
      const deleteAt = new Date(Date.now() + BOOK_DELETE_DELAY_MS).toISOString();
      book.deletingAt = deleteAt;
      book.deleteRequestedAt = now();
      book.updatedAt = now();
      notify(ctx, shareRecipients('book', book.id, ctx.user.id), 'book.deleting', {
        resourceType: 'book', resourceId: book.id, resourceName: book.name,
        payload: { deleteAt }
      });
    }
    ctx.auditExtra = { bookName: book.name, mode: 'pending', deleteAt: book.deletingAt };
    return { ok: true, pending: true, deleteAt: book.deletingAt };
  }, { audit: 'book.delete' });
  add('POST', '/books/:id/restore', (ctx) => {
    const book = bookById(ctx.params.id);
    if (!book || book.userId !== ctx.user.id) fail(404, '账簿不存在');
    if (!book.deletingAt) fail(400, '账簿未处于删除中状态');
    const previousDeleteAt = book.deletingAt;
    book.deletingAt = null;
    book.deleteRequestedAt = null;
    book.updatedAt = now();
    notify(ctx, shareRecipients('book', book.id, ctx.user.id), 'book.deleteCanceled', {
      resourceType: 'book', resourceId: book.id, resourceName: book.name,
      payload: { deleteAt: previousDeleteAt }
    });
    ctx.auditExtra = { bookName: book.name, previousDeleteAt };
    return bookOut(book, ctx);
  }, { audit: 'book.restore' });
  add('GET', '/books/:id/backup', (ctx) => {
    const book = bookById(ctx.params.id);
    if (!book) fail(404, '账簿不存在');
    if (!accessLevel(ctx.user.id, 'book', book)) fail(404, '账簿不存在');
    const records = store.data.ledger.filter((l) => bookIdOf(l) === book.id).map((l) => ({ ...l }));
    ctx.auditExtra = { bookName: book.name, recordCount: records.length };
    return { book: bookOut(book, ctx), exportedAt: now(), records };
  }, { audit: 'book.backup' });

  // 账簿级账户 / 分类实体
  const findAccount = (book, idOrName, creatorId = '') => {
    const val = str(idOrName, 60);
    if (!val) return null;
    const list = bookAccounts(book);
    const byId = list.find((a) => a.id === val);
    if (byId) return byId;
    const same = list.filter((a) => a.name === val);
    if (!same.length) return null;
    return same.find((a) => a.ownerId === creatorId) || same.find((a) => a.ownerId === 'shared') || same[0];
  };
  const ensureAccount = (book, name, icon = 'wallet') => {
    const n = str(name, 60).trim() || '默认账户';
    let a = bookAccounts(book).find((x) => x.name === n && x.ownerId === 'shared')
      || bookAccounts(book).find((x) => x.name === n);
    if (!a) {
      if (!Array.isArray(book.accounts)) book.accounts = [];
      a = { id: uid('a_'), name: n, icon: str(icon, 30) || 'wallet', ownerId: 'shared' };
      book.accounts.push(a);
    }
    return a;
  };
  // 账目写入时解析账户 / 分类：优先 id，其次名称，名称不存在则自动创建共用账户
  const applyLedgerRefs = (book, body, patch, creatorId) => {
    const rawAccount = str(body.accountId, 60) || str(patch.account, 60);
    if (!rawAccount) fail(400, '请选择账户');
    const acc = findAccount(book, body.accountId)
      || findAccount(book, patch.account, creatorId)
      || ensureAccount(book, patch.account);
    patch.accountId = acc.id;
    patch.account = acc.name;
    if (patch.type === 'transfer') {
      const rawTo = str(body.toAccountId, 60) || str(patch.toAccount, 60);
      if (!rawTo) fail(400, '请选择转入账户');
      const to = findAccount(book, body.toAccountId)
        || findAccount(book, patch.toAccount, creatorId)
        || ensureAccount(book, patch.toAccount);
      patch.toAccountId = to.id;
      patch.toAccount = to.name;
      if (to.id === acc.id) fail(400, '转出账户与转入账户不能相同');
    } else {
      patch.toAccountId = '';
      patch.toAccount = '';
    }
    if (patch.type === 'income' || patch.type === 'expense') {
      const list = book.categories[patch.type] || (book.categories[patch.type] = []);
      const name = str(patch.category, 40).trim() || '其他';
      let cat = list.find((c) => c.id === str(body.categoryId, 60)) || list.find((c) => c.name === name);
      if (!cat) {
        cat = { id: uid('c_'), name, icon: 'receipt' };
        list.push(cat);
      }
      patch.categoryId = cat.id;
      patch.category = cat.name;
    } else {
      patch.categoryId = '';
    }
    return patch;
  };
  const mustBookOwner = (ctx, book) => {
    if (book.userId !== ctx.user.id) fail(403, '仅账簿所有者可以执行该操作');
  };

  add('POST', '/books/:id/accounts', (ctx) => {
    const book = writableBook(ctx, ctx.params.id);
    const name = str(ctx.body.name, 60).trim();
    if (!name) fail(400, '账户名称不能为空');
    const ownerId = str(ctx.body.ownerId, 40) || 'shared';
    if (ownerId !== 'shared' && ownerId !== ctx.user.id) fail(400, '账户归属无效');
    if (bookAccounts(book).some((a) => a.ownerId === ownerId && a.name === name)) fail(409, '同名账户已存在');
    if (!Array.isArray(book.accounts)) book.accounts = [];
    const acc = { id: uid('a_'), name, icon: str(ctx.body.icon, 30) || 'wallet', ownerId };
    book.accounts.push(acc);
    notifyResource(ctx, 'record.updated', 'book', book.id, { targetName: book.name });
    return accountOut(acc);
  }, { audit: 'ledger.account.create' });

  add('PUT', '/books/:id/accounts/:accountId', (ctx) => {
    const book = writableBook(ctx, ctx.params.id);
    const acc = bookAccounts(book).find((a) => a.id === ctx.params.accountId);
    if (!acc) fail(404, '账户不存在');
    if (book.userId !== ctx.user.id && acc.ownerId !== ctx.user.id) fail(403, '无权修改该账户');
    const name = str(ctx.body.name, 60).trim();
    if (!name) fail(400, '账户名称不能为空');
    if (bookAccounts(book).some((a) => a.id !== acc.id && a.ownerId === acc.ownerId && a.name === name)) fail(409, '同名账户已存在');
    const icon = str(ctx.body.icon, 30);
    if (icon) acc.icon = icon;
    if (acc.name !== name) {
      const oldName = acc.name;
      acc.name = name;
      // 级联更新该账簿账目的名称快照
      for (const l of store.data.ledger) {
        if (bookIdOf(l) !== book.id) continue;
        if (l.accountId === acc.id) l.account = name;
        if (l.toAccountId === acc.id) l.toAccount = name;
      }
      ctx.auditExtra = { from: oldName, to: name };
    }
    notifyResource(ctx, 'record.updated', 'book', book.id, { targetName: book.name });
    return accountOut(acc);
  }, { audit: 'ledger.account.update' });

  add('DELETE', '/books/:id/accounts/:accountId', (ctx) => {
    const book = writableBook(ctx, ctx.params.id);
    const acc = bookAccounts(book).find((a) => a.id === ctx.params.accountId);
    if (!acc) fail(404, '账户不存在');
    if (book.userId !== ctx.user.id && acc.ownerId !== ctx.user.id) fail(403, '无权删除该账户');
    // 被账目引用时不直接拦截：允许「合并到其他账户」后删除，解决写错/重复账户永远残留的问题
    const refs = store.data.ledger.filter((l) => bookIdOf(l) === book.id
      && (l.accountId === acc.id || l.toAccountId === acc.id));
    const mergeToId = str(ctx.body?.mergeToId, 64);
    if (refs.length) {
      if (!mergeToId) fail(409, `该账户已被 ${refs.length} 条账目使用，删除前请合并到其他账户`);
      const target = bookAccounts(book).find((a) => a.id === mergeToId);
      if (!target || target.id === acc.id) fail(400, '合并目标账户无效');
      // 只能合并到自己可管理的账户，避免把记录转给无权操作的账户
      if (book.userId !== ctx.user.id && target.ownerId !== ctx.user.id) fail(403, '无权合并到该账户');
      for (const l of refs) {
        if (l.accountId === acc.id) { l.accountId = target.id; l.account = target.name; }
        if (l.toAccountId === acc.id) { l.toAccountId = target.id; l.toAccount = target.name; }
      }
      ctx.auditExtra = { mergeFrom: acc.name, mergeTo: target.name, count: refs.length };
    }
    book.accounts = bookAccounts(book).filter((a) => a.id !== acc.id);
    notifyResource(ctx, 'record.updated', 'book', book.id, { targetName: book.name });
    return { ok: true, merged: refs.length };
  }, { audit: 'ledger.account.delete' });

  add('POST', '/books/:id/categories', (ctx) => {
    const book = writableBook(ctx, ctx.params.id);
    const type = ctx.body.type === 'income' ? 'income' : ctx.body.type === 'expense' ? 'expense' : '';
    if (!type) fail(400, '分类类型无效');
    const name = str(ctx.body.name, 40).trim();
    if (!name) fail(400, '分类名称不能为空');
    if (!book.categories || typeof book.categories !== 'object') book.categories = { expense: [], income: [] };
    if (!Array.isArray(book.categories[type])) book.categories[type] = [];
    if (book.categories[type].some((c) => c.name === name)) fail(409, '同名分类已存在');
    const cat = { id: uid('c_'), name, icon: str(ctx.body.icon, 30) || (type === 'income' ? 'briefcase' : 'receipt') };
    book.categories[type].push(cat);
    notifyResource(ctx, 'record.updated', 'book', book.id, { targetName: book.name });
    return cat;
  }, { audit: 'ledger.category.create' });

  add('PUT', '/books/:id/categories/:categoryId', (ctx) => {
    const book = writableBook(ctx, ctx.params.id);
    mustBookOwner(ctx, book);
    let type = '';
    let cat = null;
    for (const t of ['expense', 'income']) {
      cat = (book.categories?.[t] || []).find((c) => c.id === ctx.params.categoryId);
      if (cat) { type = t; break; }
    }
    if (!cat) fail(404, '分类不存在');
    const name = str(ctx.body.name, 40).trim();
    if (!name) fail(400, '分类名称不能为空');
    if (book.categories[type].some((c) => c.id !== cat.id && c.name === name)) fail(409, '同名分类已存在');
    const icon = str(ctx.body.icon, 30);
    if (icon) cat.icon = icon;
    if (cat.name !== name) {
      const oldName = cat.name;
      cat.name = name;
      for (const l of store.data.ledger) {
        if (bookIdOf(l) === book.id && l.categoryId === cat.id) l.category = name;
      }
      ctx.auditExtra = { from: oldName, to: name };
    }
    notifyResource(ctx, 'record.updated', 'book', book.id, { targetName: book.name });
    return cat;
  }, { audit: 'ledger.category.update' });

  add('DELETE', '/books/:id/categories/:categoryId', (ctx) => {
    const book = writableBook(ctx, ctx.params.id);
    mustBookOwner(ctx, book);
    let type = '';
    let cat = null;
    for (const t of ['expense', 'income']) {
      cat = (book.categories?.[t] || []).find((c) => c.id === ctx.params.categoryId);
      if (cat) { type = t; break; }
    }
    if (!cat) fail(404, '分类不存在');
    // 被账目引用时允许「合并到其他分类」后删除，而非永久拦截
    const refs = store.data.ledger.filter((l) => bookIdOf(l) === book.id && l.categoryId === cat.id);
    const mergeToId = str(ctx.body?.mergeToId, 64);
    if (refs.length) {
      if (!mergeToId) fail(409, `该分类已被 ${refs.length} 条账目使用，删除前请合并到其他分类`);
      const target = (book.categories?.[type] || []).find((c) => c.id === mergeToId);
      if (!target || target.id === cat.id) fail(400, '合并目标分类无效');
      for (const l of refs) { l.categoryId = target.id; l.category = target.name; }
      ctx.auditExtra = { mergeFrom: cat.name, mergeTo: target.name, count: refs.length };
    }
    book.categories[type] = book.categories[type].filter((c) => c.id !== cat.id);
    notifyResource(ctx, 'record.updated', 'book', book.id, { targetName: book.name });
    return { ok: true, merged: refs.length };
  }, { audit: 'ledger.category.delete' });

  // ---------------- 记账 ----------------
  const ledgerScope = (ctx) => {
    const ids = new Set(visibleBooks(ctx).map((b) => b.id));
    const bookId = str(ctx.query.bookId);
    return (l) => ids.has(bookIdOf(l)) && (!bookId || bookIdOf(l) === bookId);
  };
  add('GET', '/ledger', (ctx) => {
    const q = str(ctx.query.q).toLowerCase();
    // 月份参数必须是合法的 YYYY-MM；非法值（如 '2026-1' 会同时匹配 1/10/11/12 月）忽略，退化为不过滤
    const month = parseLedgerMonth(ctx.query.month);
    const type = str(ctx.query.type);
    const scope = ledgerScope(ctx);
    return store.data.ledger
      .filter(scope)
      .filter((l) => (!month || l.date.startsWith(month)) && (!type || l.type === type))
      .filter((l) => !q || [l.note, l.category, l.account, l.toAccount].join(' ').toLowerCase().includes(q))
      .map((l) => {
        const creatorId = l.createdBy || l.userId;
        const u = store.user(creatorId);
        // 修改人优先取当前用户资料；用户已删除时退回写入记录时的名字快照
        const up = l.updatedBy ? store.user(l.updatedBy) : null;
        return {
          ...l, bookId: bookIdOf(l), creatorId,
          creatorName: u?.displayName || u?.username || '', creatorUsername: u?.username || '',
          updaterName: up?.displayName || up?.username || l.updaterName || '',
          updaterUsername: up?.username || l.updaterUsername || ''
        };
      })
      .sort((a, b) => b.date.localeCompare(a.date) || b.createdAt.localeCompare(a.createdAt));
  });
  add('GET', '/ledger/summary', (ctx) => {
    const todayKey = localDateTime().slice(0, 10);
    // 月份参数必须合法（YYYY-MM），否则回退到当前月，避免非法月份把结余算错
    const month = parseLedgerMonth(ctx.query.month) || todayKey.slice(0, 7);
    const account = str(ctx.query.account);
    const scope = ledgerScope(ctx);
    const all = store.data.ledger.filter(scope);
    // 账户参数兼容实体 id 与旧版名称
    const hitAccount = (id, name) => !!account && (id === account || name === account);
    const accountAll = account
      ? all.filter((l) => hitAccount(l.accountId, l.account) || hitAccount(l.toAccountId, l.toAccount))
      : all;
    const list = accountAll.filter((l) => l.date.startsWith(month));
    const incomeBase = list.filter((l) => l.type === 'income').reduce((s, l) => s + l.amount, 0);
    const expenseBase = list.filter((l) => l.type === 'expense').reduce((s, l) => s + l.amount, 0);
    const transferIn = account
      ? list.filter((l) => l.type === 'transfer' && hitAccount(l.toAccountId, l.toAccount)).reduce((s, l) => s + l.amount, 0)
      : 0;
    const transferOut = account
      ? list.filter((l) => l.type === 'transfer' && hitAccount(l.accountId, l.account)).reduce((s, l) => s + l.amount, 0)
      : 0;
    // 按账户筛选时，转账计入该账户的收入/支出；整体统计时转账不影响收入/支出
    const income = incomeBase + transferIn;
    const expense = expenseBase + transferOut;
    // 当月校准净额：收支统计不含校准，但累计结余（balance）含校准，
    // 故 期末 = 期初 + (收入−支出) + 本月校准；单独返回以便界面披露差额
    const adjustSum = list.filter((l) => l.type === 'adjust').reduce((s, l) => s + (Number(l.amount) || 0), 0);
    // 累计结余：把所选月份之前的记录一并计入，避免跨月后从零重算；
    // 整体统计时转账属于账簿内部流动不计入，按账户统计时计入该账户
    let opening = 0;
    let cumulative = 0;
    for (const l of accountAll) {
      const key = String(l.date || '').slice(0, 7);
      if (!key || key > month) continue;
      let delta = 0;
      if (l.type === 'income') delta = l.amount;
      else if (l.type === 'expense') delta = -l.amount;
      else if (l.type === 'adjust') delta = Number(l.amount) || 0;
      else if (l.type === 'transfer' && account) {
        if (hitAccount(l.toAccountId, l.toAccount)) delta = l.amount;
        else if (hitAccount(l.accountId, l.account)) delta = -l.amount;
      }
      cumulative += delta;
      if (key < month) opening += delta;
    }
    // 各账户累计余额（截至所选月份）：供首页账户分布图使用，转账在账户间对冲
    // 按「归属 + 名称」聚合，避免同名账户在不同账簿被拆成多行；成员账户单独成行
    const accById = new Map();
    const accByName = new Map();
    for (const b of store.data.books) {
      for (const a of bookAccounts(b)) {
        if (!accById.has(a.id)) accById.set(a.id, a);
        if (!accByName.has(a.name)) accByName.set(a.name, a);
      }
    }
    const accountTotals = new Map();
    const accountMeta = new Map();
    const accountKeyOf = (id, name) => {
      const a = accById.get(id) || accByName.get(name);
      const key = a ? `${a.ownerId}::${a.name}` : `shared::${name || ''}`;
      if (!accountMeta.has(key)) {
        accountMeta.set(key, {
          name: a?.name || name || '', ownerId: a?.ownerId || 'shared',
          ownerName: a ? accountOwnerName(a.ownerId) : '', icon: a?.icon || 'wallet'
        });
      }
      return key;
    };
    const addTotal = (id, name, delta) => {
      const key = accountKeyOf(id, name);
      accountTotals.set(key, (accountTotals.get(key) || 0) + delta);
    };
    for (const l of all) {
      const key = String(l.date || '').slice(0, 7);
      if (!key || key > month) continue;
      const amt = Number(l.amount) || 0;
      if (l.type === 'transfer') {
        addTotal(l.accountId, l.account, -amt);
        addTotal(l.toAccountId, l.toAccount, amt);
        continue;
      }
      if (l.type === 'adjust') {
        addTotal(l.accountId, l.account, amt);
        continue;
      }
      addTotal(l.accountId, l.account, l.type === 'income' ? amt : -amt);
    }
    const accountBalances = [...accountTotals.entries()]
      .map(([key, amount]) => ({ key, ...accountMeta.get(key), amount: round(amount) }))
      .sort((a, b) => Math.abs(b.amount) - Math.abs(a.amount));
    const byCategory = {};
    for (const l of list.filter((x) => x.type === 'expense')) byCategory[l.category] = (byCategory[l.category] || 0) + l.amount;
    const dayExpense = new Map();
    for (const l of accountAll) {
      const isExpense = l.type === 'expense' || (account && l.type === 'transfer' && hitAccount(l.accountId, l.account));
      if (!isExpense) continue;
      const key = String(l.date || '').slice(0, 10);
      if (!key) continue;
      dayExpense.set(key, (dayExpense.get(key) || 0) + l.amount);
    }
    const trend = [];
    for (let d = 13; d >= 0; d--) {
      const date = new Date(); date.setDate(date.getDate() - d);
      const key = localDateTime(date).slice(0, 10);
      trend.push({ date: key, value: round(dayExpense.get(key) || 0) });
    }
    const [trendYear, trendMonth] = month.split('-').map(Number);
    const daysInMonth = new Date(trendYear, trendMonth, 0).getDate();
    // 上一个完整月：用于环比（本月与上月均为完整自然月时最有意义）
    const prevDate = new Date(trendYear, trendMonth - 1, 1);
    const prevMonth = `${prevDate.getFullYear()}-${String(prevDate.getMonth() + 1).padStart(2, '0')}`;
    const prevDays = new Date(trendYear, trendMonth - 1, 0).getDate();
    const prevList = accountAll.filter((l) => String(l.date || '').startsWith(prevMonth));
    const prevIncomeBase = prevList.filter((l) => l.type === 'income').reduce((s, l) => s + l.amount, 0);
    const prevExpenseBase = prevList.filter((l) => l.type === 'expense').reduce((s, l) => s + l.amount, 0);
    const prevTransferIn = account
      ? prevList.filter((l) => l.type === 'transfer' && hitAccount(l.toAccountId, l.toAccount)).reduce((s, l) => s + l.amount, 0)
      : 0;
    const prevTransferOut = account
      ? prevList.filter((l) => l.type === 'transfer' && hitAccount(l.accountId, l.account)).reduce((s, l) => s + l.amount, 0)
      : 0;
    const prevIncome = prevIncomeBase + prevTransferIn;
    const prevExpense = prevExpenseBase + prevTransferOut;
    const prevAvgDailyExpense = prevExpense / Math.max(prevDays, 1);
    const prevBalance = round(opening); // 本月期初 = 上月期末累计结余
    const prevAvgDailyIncome = prevIncome / Math.max(prevDays, 1);
    // 当月只画到今天（如今天 12/8，则只画 12/1–12/8）；历史月份画满整月；
    // 未来月份只画到已有记录的日期。X 轴刻度与数值标签的间隔由前端按点数与宽度动态抽稀。
    const currentMonth = todayKey.slice(0, 7);
    let lastDay = daysInMonth;
    if (month === currentMonth) {
      lastDay = Math.min(Math.max(Number(todayKey.slice(8, 10)) || 1, 1), daysInMonth);
    } else if (month > currentMonth) {
      const days = accountAll
        .filter((l) => String(l.date || '').startsWith(month))
        .map((l) => Number(String(l.date).slice(8, 10)))
        .filter((d) => Number.isInteger(d) && d >= 1 && d <= daysInMonth);
      lastDay = days.length ? Math.max(...days) : 0;
    }
    const monthTrend = [];
    for (let d = 1; d <= lastDay; d++) {
      const key = `${month}-${String(d).padStart(2, '0')}`;
      monthTrend.push({ date: key, value: round(dayExpense.get(key) || 0) });
    }
    return {
      month, income: round(income), expense: round(expense),
      opening: round(opening),
      net: round(income - expense),
      adjustSum: round(adjustSum),
      balance: round(cumulative),
      accountBalances,
      transferIn: round(transferIn), transferOut: round(transferOut),
      count: list.length,
      byCategory: Object.entries(byCategory).map(([name, value]) => ({ name, value: round(value) })).sort((a, b) => b.value - a.value),
      categories: LEDGER_CATEGORIES, trend, monthTrend,
      // 上月对比（环比）：用于前端统计卡右上角标签
      prevMonth, prevDays,
      prevIncome: round(prevIncome), prevExpense: round(prevExpense),
      prevBalance, prevAvgDailyExpense: round(prevAvgDailyExpense),
      prevAvgDailyIncome: round(prevAvgDailyIncome)
    };
  });
  // 月度报表：在 summary 口径上补收入分类、账户收支、Top 记录、环比与极值
  add('GET', '/ledger/report', (ctx) => {
    const todayKey = localDateTime().slice(0, 10);
    const month = parseLedgerMonth(ctx.query.month) || todayKey.slice(0, 7);
    const account = str(ctx.query.account);
    const scope = ledgerScope(ctx);
    const all = store.data.ledger.filter(scope);
    const hitAccount = (id, name) => !!account && (id === account || name === account);
    const accountAll = account
      ? all.filter((l) => hitAccount(l.accountId, l.account) || hitAccount(l.toAccountId, l.toAccount))
      : all;
    const list = accountAll.filter((l) => String(l.date || '').startsWith(month));

    const sum = (rows, fn) => round(rows.reduce((s, l) => s + fn(l), 0));
    const incomeOf = (rows) => sum(rows.filter((l) => l.type === 'income'), (l) => l.amount)
      + (account ? sum(rows.filter((l) => l.type === 'transfer' && hitAccount(l.toAccountId, l.toAccount)), (l) => l.amount) : 0);
    const expenseOf = (rows) => sum(rows.filter((l) => l.type === 'expense'), (l) => l.amount)
      + (account ? sum(rows.filter((l) => l.type === 'transfer' && hitAccount(l.accountId, l.account)), (l) => l.amount) : 0);
    const income = incomeOf(list);
    const expense = expenseOf(list);
    const transferIn = account ? sum(list.filter((l) => l.type === 'transfer' && hitAccount(l.toAccountId, l.toAccount)), (l) => l.amount) : 0;
    const transferOut = account ? sum(list.filter((l) => l.type === 'transfer' && hitAccount(l.accountId, l.account)), (l) => l.amount) : 0;
    const adjust = sum(list.filter((l) => l.type === 'adjust'), (l) => Number(l.amount) || 0);

    const [year, mon] = month.split('-').map(Number);
    const daysInMonth = new Date(year, mon, 0).getDate();
    const currentMonth = todayKey.slice(0, 7);
    let lastDay = daysInMonth;
    if (month === currentMonth) lastDay = Math.min(Math.max(Number(todayKey.slice(8, 10)) || 1, 1), daysInMonth);
    else if (month > currentMonth) {
      const days = list
        .map((l) => Number(String(l.date || '').slice(8, 10)))
        .filter((d) => Number.isInteger(d) && d >= 1 && d <= daysInMonth);
      lastDay = days.length ? Math.max(...days) : 0;
    }

    // 期初/期末：与 summary 一致，跨月累计
    let opening = 0;
    let cumulative = 0;
    for (const l of accountAll) {
      const key = String(l.date || '').slice(0, 7);
      if (!key || key > month) continue;
      let delta = 0;
      if (l.type === 'income') delta = l.amount;
      else if (l.type === 'expense') delta = -l.amount;
      else if (l.type === 'adjust') delta = Number(l.amount) || 0;
      else if (l.type === 'transfer' && account) {
        if (hitAccount(l.toAccountId, l.toAccount)) delta = l.amount;
        else if (hitAccount(l.accountId, l.account)) delta = -l.amount;
      }
      cumulative += delta;
      if (key < month) opening += delta;
    }

    const prevDate = new Date(year, mon - 2, 1);
    const prevMonth = `${prevDate.getFullYear()}-${String(prevDate.getMonth() + 1).padStart(2, '0')}`;
    const prevList = accountAll.filter((l) => String(l.date || '').startsWith(prevMonth));
    const prevIncome = incomeOf(prevList);
    const prevExpense = expenseOf(prevList);
    const cmp = (cur, prev) => ({
      prev: round(prev),
      delta: round(cur - prev),
      pct: prev > 0 ? Math.round(((cur - prev) / prev) * 1000) / 10 : null
    });

    const dayIncome = new Map();
    const dayExpense = new Map();
    for (const l of list) {
      const key = String(l.date || '').slice(0, 10);
      if (!key) continue;
      if (l.type === 'income' || (account && l.type === 'transfer' && hitAccount(l.toAccountId, l.toAccount))) {
        dayIncome.set(key, (dayIncome.get(key) || 0) + l.amount);
      }
      if (l.type === 'expense' || (account && l.type === 'transfer' && hitAccount(l.accountId, l.account))) {
        dayExpense.set(key, (dayExpense.get(key) || 0) + l.amount);
      }
    }
    const daily = [];
    for (let d = 1; d <= lastDay; d++) {
      const key = `${month}-${String(d).padStart(2, '0')}`;
      daily.push({ date: key, income: round(dayIncome.get(key) || 0), expense: round(dayExpense.get(key) || 0) });
    }

    const catMap = (type) => {
      const m = {};
      for (const l of list) if (l.type === type) m[l.category || '其他'] = (m[l.category || '其他'] || 0) + l.amount;
      const total = Object.values(m).reduce((s, v) => s + v, 0);
      return Object.entries(m)
        .map(([name, value]) => ({ name, value: round(value), pct: total > 0 ? Math.round((value / total) * 1000) / 10 : 0 }))
        .sort((a, b) => b.value - a.value);
    };

    // 账户维度：转入计收入、转出计支出（与按账户筛选口径一致）
    const accById = new Map();
    const accByName = new Map();
    for (const b of store.data.books) {
      for (const a of bookAccounts(b)) {
        if (!accById.has(a.id)) accById.set(a.id, a);
        if (!accByName.has(a.name)) accByName.set(a.name, a);
      }
    }
    const flows = new Map();
    const accountKeyOf = (id, name) => {
      const a = accById.get(id) || accByName.get(name);
      return a ? `${a.ownerId}::${a.name}` : `shared::${name || ''}`;
    };
    const flowFor = (id, name) => {
      const key = accountKeyOf(id, name);
      if (!flows.has(key)) {
        const a = accById.get(id) || accByName.get(name);
        flows.set(key, {
          key, name: a?.name || name || '', ownerId: a?.ownerId || 'shared',
          ownerName: a ? accountOwnerName(a.ownerId) : '', icon: a?.icon || 'wallet',
          matched: hitAccount(id, name),
          opening: 0, income: 0, expense: 0, transfer: 0, adjust: 0
        });
      }
      return flows.get(key);
    };
    for (const l of list) {
      const amt = Number(l.amount) || 0;
      if (l.type === 'transfer') {
        flowFor(l.accountId, l.account).transfer -= amt;
        flowFor(l.toAccountId, l.toAccount).transfer += amt;
      } else if (l.type === 'adjust') {
        flowFor(l.accountId, l.account).adjust += amt;
      } else if (l.type === 'income') {
        flowFor(l.accountId, l.account).income += amt;
      } else {
        flowFor(l.accountId, l.account).expense += amt;
      }
    }
    // 上月结余：累计所选月份之前（不含当月）各账户的全部变动，转账在账户间对冲、校准计入
    const openingMap = new Map();
    for (const l of all) {
      const key = String(l.date || '').slice(0, 7);
      if (!key || key >= month) continue;
      const amt = Number(l.amount) || 0;
      if (l.type === 'transfer') {
        const kFrom = accountKeyOf(l.accountId, l.account);
        const kTo = accountKeyOf(l.toAccountId, l.toAccount);
        openingMap.set(kFrom, (openingMap.get(kFrom) || 0) - amt);
        openingMap.set(kTo, (openingMap.get(kTo) || 0) + amt);
      } else if (l.type === 'adjust') {
        const k = accountKeyOf(l.accountId, l.account);
        openingMap.set(k, (openingMap.get(k) || 0) + amt);
      } else {
        const k = accountKeyOf(l.accountId, l.account);
        openingMap.set(k, (openingMap.get(k) || 0) + (l.type === 'income' ? amt : -amt));
      }
    }
    const accounts = [...flows.values()]
      .filter((f) => !account || f.matched)
      .map(({ matched, ...f }) => {
        const opening = openingMap.get(f.key) || 0;
        return {
          ...f,
          opening: round(opening),
          income: round(f.income), expense: round(f.expense),
          transfer: round(f.transfer), adjust: round(f.adjust),
          net: round(opening + f.income - f.expense + f.transfer + f.adjust)
        };
      })
      .sort((a, b) => (b.income + b.expense + Math.abs(b.transfer)) - (a.income + a.expense + Math.abs(a.transfer)));

    const topExpenses = list
      .filter((l) => l.type === 'expense')
      .sort((a, b) => b.amount - a.amount)
      .slice(0, 10)
      .map((l) => ({
        id: l.id, date: String(l.date || ''), category: l.category || '',
        account: l.account || '', note: l.note || '', amount: round(l.amount)
      }));

    const expenseDays = new Set();
    for (const l of list) {
      const isExpense = l.type === 'expense' || (account && l.type === 'transfer' && hitAccount(l.accountId, l.account));
      if (isExpense) expenseDays.add(String(l.date || '').slice(0, 10));
    }
    let maxExpenseDay = null;
    for (const d of daily) if (d.expense > 0 && (!maxExpenseDay || d.expense > maxExpenseDay.value)) maxExpenseDay = { date: d.date, value: d.expense };

    return {
      month,
      range: { month, startDate: `${month}-01`, endDate: lastDay ? `${month}-${String(lastDay).padStart(2, '0')}` : '', days: lastDay },
      totals: {
        income: round(income), expense: round(expense), net: round(income - expense), count: list.length,
        transferIn: round(transferIn), transferOut: round(transferOut), adjust: round(adjust)
      },
      balance: { opening: round(opening), closing: round(cumulative) },
      compare: { income: cmp(income, prevIncome), expense: cmp(expense, prevExpense), net: cmp(income - expense, prevIncome - prevExpense) },
      categories: { expense: catMap('expense'), income: catMap('income') },
      daily,
      accounts,
      topExpenses,
      extremes: {
        maxExpenseDay,
        avgDailyExpense: round(expense / Math.max(1, expenseDays.size)),
        activeDays: new Set(list.map((l) => String(l.date || '').slice(0, 10))).size
      }
    };
  });

  add('POST', '/ledger', (ctx) => {
    const book = writableBook(ctx, ctx.body.bookId, true);
    const patch = applyLedgerRefs(book, ctx.body, ledgerFields(ctx.body), ctx.user.id);
    const item = { id: uid('l_'), userId: book.userId, createdBy: ctx.user.id, bookId: book.id, ...patch, createdAt: now(), updatedAt: now() };
    store.data.ledger.push(item);
    notifyResource(ctx, 'record.created', 'book', book.id, { count: 1 });
    return item;
  }, { audit: 'ledger.create' });
  add('PUT', '/ledger/:id', (ctx) => {
    const item = store.data.ledger.find((l) => l.id === ctx.params.id);
    if (!item) fail(404, '记录不存在');
    const source = writableBook(ctx, bookIdOf(item));
    // 与删除一致：只能改自己创建的，账簿所有者可改全部；协作者不能改他人记录
    if (!recordWritable(ctx, item, source)) fail(403, '只能修改自己创建的账目；他人创建的账目需由账簿所有者修改');
    const target = ctx.body.bookId && ctx.body.bookId !== bookIdOf(item)
      ? writableBook(ctx, ctx.body.bookId) : null;
    if (target && target.userId !== source.userId) fail(403, '不能把账目移动到其他用户拥有的账簿');
    // 跨账簿移动时按目标账簿解析账户 / 分类，避免残留其他账簿的 id
    const book = target || source;
    const patch = applyLedgerRefs(book, ctx.body, ledgerFields(ctx.body), ctx.user.id);
    // 只有内容真的变了才记「修改人 / 修改时间」；原样保存不应把记录标成已修改
    const changed = ['type', 'amount', 'category', 'categoryId', 'account', 'accountId', 'toAccount', 'toAccountId', 'note', 'date']
      .some((k) => item[k] !== patch[k]) || !!target;
    Object.assign(item, patch);
    if (target) { item.bookId = target.id; item.userId = target.userId; }
    if (changed) {
      item.updatedAt = now();
      item.updatedBy = ctx.user.id;
      item.updaterName = ctx.user.displayName || ctx.user.username;
      item.updaterUsername = ctx.user.username;
    }
    notifyResource(ctx, 'record.updated', 'book', item.bookId);
    return item;
  }, { audit: 'ledger.update' });
  add('DELETE', '/ledger/:id', (ctx) => {
    const i = store.data.ledger.findIndex((l) => l.id === ctx.params.id);
    if (i < 0) fail(404, '记录不存在');
    const item = store.data.ledger[i];
    const book = writableBook(ctx, bookIdOf(item));
    const creatorId = item.createdBy || item.userId;
    if (!recordWritable(ctx, item, book)) {
      fail(403, '只能删除自己创建的账目；他人创建的账目需由账簿所有者删除');
    }
    notifyResource(ctx, 'record.deleted', 'book', book.id);
    store.data.ledger.splice(i, 1);
    ctx.auditExtra = { bookId: book.id, bookOwnerId: book.userId, creatorId, level: book.userId === ctx.user.id ? 'owner' : 'shared' };
    return { ok: true };
  }, { audit: 'ledger.delete' });
  add('POST', '/ledger/import', (ctx) => {
    const book = writableBook(ctx, ctx.body.bookId, true);
    const items = Array.isArray(ctx.body.items) ? ctx.body.items.slice(0, 5000) : [];
    let count = 0, skipped = 0;
    for (const raw of items) {
      if (!raw || !num(raw.amount)) { skipped++; continue; }
      // 单行字段非法（如日期 2026-02-31）时跳过该行并计数，而不是回退成今天、把脏数据混进去
      let fields;
      try { fields = ledgerFields(raw); } catch (e) { skipped++; continue; }
      const patch = applyLedgerRefs(book, raw, fields, ctx.user.id);
      store.data.ledger.push({ id: uid('l_'), userId: book.userId, createdBy: ctx.user.id, bookId: book.id, ...patch, createdAt: now(), updatedAt: now() });
      count++;
    }
    if (count) notifyResource(ctx, 'record.created', 'book', book.id, { count });
    return { imported: count, skipped };
  }, { audit: 'ledger.import' });

  // ---------------- 通知 ----------------
  const myNotifications = (ctx) => store.data.notifications
    .filter((n) => n.recipientId === ctx.user.id)
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  add('GET', '/notifications', (ctx) => {
    const limit = Math.min(200, Math.max(1, num(ctx.query.limit, 50)));
    const offset = Math.max(0, num(ctx.query.offset, 0));
    const unreadOnly = ['1', 'true'].includes(str(ctx.query.unread));
    const all = myNotifications(ctx);
    const unread = all.filter((n) => !n.readAt).length;
    const filtered = unreadOnly ? all.filter((n) => !n.readAt) : all;
    // total 始终是不受筛选影响的「全部」数量（前端「全部」标签用）；filtered 仅用于当前标签的分页
    return { items: filtered.slice(offset, offset + limit).map((n) => ({ ...n })), unread, total: all.length, filtered: filtered.length };
  });
  add('GET', '/notifications/unread-count', (ctx) => ({ unread: myNotifications(ctx).filter((n) => !n.readAt).length }));
  add('POST', '/notifications/read', (ctx) => {
    const ids = Array.isArray(ctx.body?.ids) ? ctx.body.ids.map(String) : [];
    const stamp = now();
    for (const n of myNotifications(ctx)) if (ids.includes(n.id) && !n.readAt) n.readAt = stamp;
    ctx.skipAudit = true;
    return { ok: true };
  });
  add('POST', '/notifications/read-all', (ctx) => {
    const stamp = now();
    for (const n of myNotifications(ctx)) if (!n.readAt) n.readAt = stamp;
    ctx.skipAudit = true;
    return { ok: true };
  });
  add('DELETE', '/notifications/:id', (ctx) => {
    const i = store.data.notifications.findIndex((n) => n.id === ctx.params.id && n.recipientId === ctx.user.id);
    if (i < 0) fail(404, '通知不存在');
    store.data.notifications.splice(i, 1);
    ctx.skipAudit = true;
    return { ok: true };
  });
  add('POST', '/notifications/clear', (ctx) => {
    const scope = str(ctx.body?.scope, 20) === 'all' ? 'all' : 'read';
    const keep = new Set(myNotifications(ctx).filter((n) => scope === 'read' && !n.readAt).map((n) => n.id));
    store.data.notifications = store.data.notifications.filter((n) => n.recipientId !== ctx.user.id || keep.has(n.id));
    ctx.skipAudit = true;
    return { ok: true };
  });

  // ---------------- 好友 / 分享 ----------------
  add('GET', '/users', (ctx) => {
    const q = str(ctx.query.q).toLowerCase();
    return store.data.users
      .filter((u) => u.id !== ctx.user.id && u.status === 'active')
      .filter((u) => !q || [u.username, u.displayName].join(' ').toLowerCase().includes(q))
      .slice(0, 50)
      .map((u) => ({ ...friendUserOut(u, ctx.user.id), relationId: findRelation(ctx.user.id, u.id)?.id || '' }));
  });
  add('GET', '/friends', (ctx) => {
    const me = ctx.user.id;
    const rels = store.data.friends.filter((f) => f.requesterId === me || f.addresseeId === me);
    const byTime = (a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || ''));
    const friends = rels.filter((f) => f.status === 'accepted').map((f) => {
      const otherId = f.requesterId === me ? f.addresseeId : f.requesterId;
      const u = store.user(otherId);
      return u ? { ...friendUserOut(u, me), relationId: f.id, createdAt: f.createdAt } : null;
    }).filter(Boolean).sort(byTime);
    return {
      friends,
      incoming: rels.filter((f) => f.status === 'pending' && f.addresseeId === me)
        .map((f) => friendRelationOut(f, me)).sort(byTime),
      outgoing: rels.filter((f) => f.status === 'pending' && f.requesterId === me)
        .map((f) => friendRelationOut(f, me)).sort(byTime)
    };
  });
  add('POST', '/friends/requests', (ctx) => {
    const username = str(ctx.body.username, 60).toLowerCase().trim();
    const target = store.data.users.find((u) => u.username === username && u.status === 'active');
    if (!target) fail(404, '未找到该用户，请确认用户名');
    if (target.id === ctx.user.id) fail(400, '不能添加自己为好友');
    const existing = findRelation(ctx.user.id, target.id);
    if (existing?.status === 'accepted') fail(409, '你们已经是好友');
    if (existing) {
      if (existing.requesterId === ctx.user.id) fail(409, '好友申请已发出，请等待对方确认');
      // 对方已向自己发出申请，直接互加为好友
      existing.status = 'accepted';
      existing.updatedAt = now();
      notifyFriend(ctx, target.id, 'friend.accepted');
      return friendRelationOut(existing, ctx.user.id);
    }
    const f = {
      id: uid('fr_'), requesterId: ctx.user.id, addresseeId: target.id,
      status: 'pending', createdAt: now(), updatedAt: now()
    };
    store.data.friends.push(f);
    notifyFriend(ctx, target.id, 'friend.request');
    return friendRelationOut(f, ctx.user.id);
  }, { audit: 'friend.request' });
  add('POST', '/friends/:id/accept', (ctx) => {
    const f = store.data.friends.find((x) => x.id === ctx.params.id);
    if (!f || f.addresseeId !== ctx.user.id || f.status !== 'pending') fail(404, '好友申请不存在或已处理');
    f.status = 'accepted';
    f.updatedAt = now();
    notifyFriend(ctx, f.requesterId, 'friend.accepted');
    return friendRelationOut(f, ctx.user.id);
  }, { audit: 'friend.accept' });
  // 撤回 / 拒绝待处理申请，或解除已建立的好友关系（历史分享保留，但写权限回收）
  add('DELETE', '/friends/:id', (ctx) => {
    const i = store.data.friends.findIndex((f) => f.id === ctx.params.id
      && (f.requesterId === ctx.user.id || f.addresseeId === ctx.user.id));
    if (i < 0) fail(404, '好友关系不存在');
    const f = store.data.friends[i];
    let downgraded = 0;
    if (f.status === 'accepted') {
      const pair = friendPairKey(f.requesterId, f.addresseeId);
      for (const s of store.data.shares) {
        if (s.permission === 'edit' && friendPairKey(s.ownerId, s.sharedWith) === pair) {
          s.permission = 'read';
          s.updatedAt = now();
          downgraded++;
        }
      }
    }
    const otherId = f.requesterId === ctx.user.id ? f.addresseeId : f.requesterId;
    if (f.status === 'accepted') notifyFriend(ctx, otherId, 'friend.removed', { downgraded });
    else if (f.requesterId === ctx.user.id) notifyFriend(ctx, otherId, 'friend.withdrawn');
    else notifyFriend(ctx, otherId, 'friend.declined');
    store.data.friends.splice(i, 1);
    ctx.auditExtra = { pair: friendPairKey(f.requesterId, f.addresseeId), downgraded };
    return { ok: true, downgraded };
  }, { audit: 'friend.remove' });
  add('GET', '/shares', (ctx) => ({
    outgoing: store.data.shares.filter((s) => s.ownerId === ctx.user.id).map(shareOut),
    incoming: store.data.shares.filter((s) => s.sharedWith === ctx.user.id).map(shareOut)
  }));
  add('POST', '/shares', (ctx) => {
    const type = str(ctx.body.resourceType, 20);
    const id = str(ctx.body.resourceId, 80);
    if (!['book', 'note'].includes(type)) fail(400, '不支持的分享类型');
    const resource = type === 'book' ? bookById(id) : store.data.notes.find((n) => n.id === id);
    if (!resource) fail(404, '分享对象不存在');
    if (type === 'book' && resource.deletingAt) fail(403, '账簿已标记删除，不可修改');
    if (resource.userId !== ctx.user.id) fail(403, '只有所有者可以分享');
    const username = str(ctx.body.username, 60).toLowerCase().trim();
    const friend = store.data.users.find((u) => u.username === username && u.status === 'active');
    if (!friend) fail(404, '未找到该用户，请确认用户名');
    if (friend.id === ctx.user.id) fail(400, '不能分享给自己');
    if (!isFriend(ctx.user.id, friend.id)) fail(403, '只能分享给已互为好友的用户，请先在好友管理中添加');
    const permission = ctx.body.permission === 'edit' ? 'edit' : 'read';
    let share = store.data.shares.find((s) => s.resourceType === type && s.resourceId === id && s.sharedWith === friend.id);
    const existed = !!share;
    if (share) {
      // 已 pending：发起人重发不改变状态（保持 pending），只更新权限。已 accepted 的改权限发 share.permission 通知。
      const wasPending = share.status === 'pending';
      share.permission = permission; share.updatedAt = now();
      if (wasPending) notifyShare(ctx, share, 'share.pending', { permission });
      else notifyShare(ctx, share, 'share.permission', { permission });
    } else {
      // 新创建一律走待确认：被分享者需要主动点同意才获得访问权限
      share = { id: uid('sh_'), resourceType: type, resourceId: id, ownerId: ctx.user.id, sharedWith: friend.id, permission, status: 'pending', createdAt: now(), updatedAt: now() };
      store.data.shares.push(share);
      notifyShare(ctx, share, 'share.pending', { permission });
    }
    ctx.auditExtra = { resourceType: type, resourceId: id, sharedWith: friend.id, permission, ownerId: ctx.user.id };
    return shareOut(share);
  }, { audit: 'share.create' });
  const ownedShare = (ctx) => {
    const share = store.data.shares.find((s) => s.id === ctx.params.id);
    const realOwnerId = share && shareResourceOwner(share.resourceType, share.resourceId);
    if (!share || !realOwnerId || realOwnerId !== ctx.user.id) fail(404, '分享不存在或没有管理权限');
    if (share.ownerId !== realOwnerId) share.ownerId = realOwnerId;
    return share;
  };
  add('PUT', '/shares/:id', (ctx) => {
    const share = ownedShare(ctx);
    if (!isFriend(share.ownerId, share.sharedWith)) fail(403, '对方已不是好友，历史分享可继续查看但不能修改权限');
    const from = share.permission;
    share.permission = ctx.body.permission === 'edit' ? 'edit' : 'read';
    share.updatedAt = now();
    notifyShare(ctx, share, 'share.permission', { from, to: share.permission });
    return shareOut(share);
  }, { audit: 'share.update' });
  // 撤销分享：仅资源所有者
  add('DELETE', '/shares/:id', (ctx) => {
    const share = ownedShare(ctx);
    // pending 状态的接收者还不知道有这条分享，撤销无需通知；只有 accepted 的才需要告知
    if (share.status === 'accepted') notifyShare(ctx, share, 'share.revoked');
    if (share.resourceType === 'book') detachMemberAccounts(share.resourceId, share.sharedWith);
    store.data.shares.splice(store.data.shares.indexOf(share), 1);
    return { ok: true };
  }, { audit: 'share.delete' });
  // 退出共享：被分享者主动放弃访问，与「撤销」分开，便于文案与审计区分
  add('POST', '/shares/:id/leave', (ctx) => {
    const i = store.data.shares.findIndex((s) => s.id === ctx.params.id && s.sharedWith === ctx.user.id && s.status === 'accepted');
    if (i < 0) fail(404, '分享不存在或已退出');
    const share = store.data.shares[i];
    notifyShare(ctx, share, 'share.left');
    if (share.resourceType === 'book') detachMemberAccounts(share.resourceId, ctx.user.id);
    store.data.shares.splice(i, 1);
    return { ok: true };
  }, { audit: 'share.leave' });
  // 同意分享：被分享者把 pending 记录转为 accepted，从此获得资源访问权限
  add('POST', '/shares/:id/accept', (ctx) => {
    const share = store.data.shares.find((s) => s.id === ctx.params.id && s.sharedWith === ctx.user.id && s.status === 'pending');
    if (!share) fail(404, '待确认的分享请求不存在');
    share.status = 'accepted';
    share.updatedAt = now();
    notifyShare(ctx, share, 'share.accepted'); // 通知发起者「对方同意了」
    return shareOut(share);
  }, { audit: 'share.accept' });
  // 拒绝分享：被分享者删掉 pending 记录并通知发起者
  add('POST', '/shares/:id/reject', (ctx) => {
    const i = store.data.shares.findIndex((s) => s.id === ctx.params.id && s.sharedWith === ctx.user.id && s.status === 'pending');
    if (i < 0) fail(404, '待确认的分享请求不存在');
    const share = store.data.shares[i];
    store.data.shares.splice(i, 1);
    notifyShare(ctx, share, 'share.rejected'); // 通知发起者「对方拒绝了」
    return { ok: true };
  }, { audit: 'share.reject' });

  // ---------------- 笔记 ----------------
  add('GET', '/notes', (ctx) => {
    const q = str(ctx.query.q).toLowerCase();
    const tag = str(ctx.query.tag);
    const noteType = str(ctx.query.noteType);
    return store.data.notes
      .filter((n) => accessLevel(ctx.user.id, 'note', n))
      .map((n) => noteOut(n, ctx))
      .filter((n) => (!q || (n.title + ' ' + n.body + ' ' + n.tags.join(' ')).toLowerCase().includes(q))
        && (!tag || n.tags.includes(tag)) && (!noteType || n.noteType === noteType))
      .sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.updatedAt.localeCompare(a.updatedAt));
  });
  add('POST', '/notes', (ctx) => {
    if (!str(ctx.body.title)) fail(400, '标题不能为空');
    const item = { id: uid('n_'), userId: ctx.user.id, ...noteFields(ctx.body, ctx.session.dataKey), createdAt: now(), updatedAt: now() };
    store.data.notes.push(item);
    return noteOut(item, ctx);
  }, { audit: 'note.create' });
  add('PUT', '/notes/:id', (ctx) => {
    const item = store.data.notes.find((n) => n.id === ctx.params.id);
    const level = item && accessLevel(ctx.user.id, 'note', item);
    if (!item || !level) fail(404, '笔记不存在');
    if (level === 'read') fail(403, '该笔记为只读分享，无法编辑');
    const prevBody = open(keyOf(item, ctx), item.body);
    // edit 权限不能把共享笔记正文清空（等同于不可逆删除），破坏性删除只归所有者
    if (level !== 'owner' && prevBody.trim() && !str(ctx.body.body, 200000).trim()) {
      fail(403, '共享笔记不允许清空正文，如需删除请联系所有者');
    }
    const before = { title: item.title, body: prevBody, tags: JSON.stringify(item.tags || []), noteType: item.noteType, color: item.color };
    Object.assign(item, noteFields(ctx.body, keyOf(item, ctx), item), { updatedAt: now() });
    // 仅内容类变更通知；置顶、提醒完成等元数据调整不打扰好友
    const meaningful = before.title !== item.title || before.body !== open(keyOf(item, ctx), item.body)
      || before.tags !== JSON.stringify(item.tags || []) || before.noteType !== item.noteType || before.color !== item.color;
    if (meaningful) notifyResource(ctx, 'record.updated', 'note', item.id);
    return noteOut(item, ctx);
  }, { audit: 'note.update' });
  add('DELETE', '/notes/:id', (ctx) => {
    const i = store.data.notes.findIndex((n) => n.id === ctx.params.id && n.userId === ctx.user.id);
    if (i < 0) fail(404, '笔记不存在或没有删除权限');
    notifyResource(ctx, 'share.resourceDeleted', 'note', ctx.params.id);
    store.data.notes.splice(i, 1);
    store.data.shares = store.data.shares.filter((s) => !(s.resourceType === 'note' && s.resourceId === ctx.params.id));
    return { ok: true };
  }, { audit: 'note.delete' });

  // ---------------- 个人中心 / 数据导出 ----------------
  add('GET', '/profile', (ctx) => {
    const u = ctx.user;
    const own = (list) => list.filter((x) => x.userId === u.id).length;
    return {
      user: safeUser(u),
      stats: {
        vault: own(store.data.vault), books: own(store.data.books), ledger: own(store.data.ledger),
        notes: own(store.data.notes),
        sharedWithMe: store.data.shares.filter((s) => s.sharedWith === u.id).length,
        audits: store.data.audits.filter((a) => a.userId === u.id).length
      },
      sessions: store.listUserSessions(u.id).map((s) => ({ ...s, isCurrent: s.id === ctx.session.token })),
      activity: store.data.audits.filter((a) => a.userId === u.id).slice(0, 100)
    };
  });
  add('PUT', '/profile', (ctx) => {
    const displayName = str(ctx.body.displayName, 60);
    if (displayName) ctx.user.displayName = displayName;
    if (ctx.body.email !== undefined) ctx.user.email = str(ctx.body.email, 120);
    if (ctx.body.avatarColor !== undefined) {
      const color = str(ctx.body.avatarColor, 20);
      if (color && !/^#[0-9a-fA-F]{6}$/.test(color)) fail(400, '头像颜色格式不正确');
      ctx.user.avatarColor = color || ctx.user.avatarColor;
    }
    if (ctx.body.avatar !== undefined) {
      const avatar = String(ctx.body.avatar || '');
      if (avatar && (!/^data:image\/(png|jpeg|webp|gif);base64,[A-Za-z0-9+/=]+$/.test(avatar) || avatar.length > 280000)) {
        fail(400, '头像仅支持 PNG/JPEG/WebP/GIF 图片，且压缩后不超过 200 KB');
      }
      ctx.user.avatar = avatar;
    }
    return { user: safeUser(ctx.user) };
  }, { audit: 'profile.update' });
  add('DELETE', '/profile/sessions/:id', (ctx) => {
    for (const [k, s] of store.sessions) if (s.id === ctx.params.id && s.userId === ctx.user.id) store.sessions.delete(k);
    return { ok: true };
  }, { audit: 'session.revoke' });
  add('DELETE', '/profile/sessions', (ctx) => {
    store.revokeOtherSessions(ctx.user.id, ctx.session.token);
    store.save();
    return { ok: true };
  }, { audit: 'session.revoke_others' });
  add('GET', '/export', (ctx) => {
    return {
      app: 'LongPasswordNote', type: 'user-data', version: 2, exportedAt: now(),
      user: { username: ctx.user.username, displayName: ctx.user.displayName, prefs: ctx.user.prefs },
      books: store.data.books.filter((b) => b.userId === ctx.user.id)
        .map((b) => ({
          id: b.id, name: b.name, icon: b.icon, color: b.color, isDefault: b.isDefault,
          accounts: bookAccounts(b).map((a) => ({ id: a.id, name: a.name, icon: a.icon })),
          categories: bookCategories(b)
        })),
      vault: store.data.vault.filter((v) => v.userId === ctx.user.id).map((v) => vaultOut(v, ctx.session.dataKey)),
      ledger: store.data.ledger.filter((l) => l.userId === ctx.user.id),
      notes: store.data.notes.filter((n) => n.userId === ctx.user.id).map((n) => noteOut(n, ctx)),
      // 共享资源单独列出：可见范围与页面一致，但不混入「自己的数据」，导入时会被忽略
      shared: {
        books: visibleBooks(ctx).filter((b) => b.userId !== ctx.user.id).map((b) => {
          const o = bookOut(b, ctx);
          return { id: o.id, name: o.name, ownerName: o.ownerName, permission: o.permission };
        }),
        notes: store.data.notes.filter((n) => n.userId !== ctx.user.id && accessLevel(ctx.user.id, 'note', n))
          .map((n) => noteOut(n, ctx))
      }
    };
  });
  add('POST', '/import', (ctx) => {
    const data = ctx.body.data || {};
    const counts = { books: 0, vault: 0, ledger: 0, notes: 0 };
    const bookMap = new Map();
    if (Array.isArray(data.books)) for (const raw of data.books.slice(0, 200)) {
      if (!raw?.name) continue;
      const book = makeBook(ctx.user.id, str(raw.name, 60), raw.icon, raw.color);
      // 导入时保留账户/分类实体 id，便于账目按旧 id 直接对应；归属统一转为共用
      if (Array.isArray(raw.accounts)) {
        book.accounts = raw.accounts
          .filter((a) => a?.name)
          .map((a) => ({ id: str(a.id, 60) || uid('a_'), name: str(a.name, 60).trim(), icon: str(a.icon, 30) || 'wallet', ownerId: 'shared' }));
      }
      if (raw.categories && typeof raw.categories === 'object') {
        for (const type of ['expense', 'income']) {
          const src = Array.isArray(raw.categories[type]) ? raw.categories[type] : [];
          book.categories[type] = src.filter((c) => c?.name)
            .map((c) => ({ id: str(c.id, 60) || uid('c_'), name: str(c.name, 40).trim(), icon: str(c.icon, 30) || (type === 'income' ? 'briefcase' : 'receipt') }));
        }
      }
      store.data.books.push(book);
      if (raw.id) bookMap.set(raw.id, book.id);
      counts.books++;
    }
    if (Array.isArray(data.vault)) for (const raw of data.vault.slice(0, 2000)) {
      if (!raw?.title) continue;
      store.data.vault.push({ id: uid('v_'), userId: ctx.user.id, ...vaultFields(raw, ctx.session.dataKey), createdAt: now(), updatedAt: now() });
      counts.vault++;
    }
    if (Array.isArray(data.ledger)) for (const raw of data.ledger.slice(0, 5000)) {
      if (!raw || !num(raw.amount)) continue;
      const own = bookById(raw.bookId);
      const bookId = bookMap.get(raw.bookId) || (own?.userId === ctx.user.id ? own.id : defaultBookOf(ctx.user.id)?.id);
      if (!bookId) continue;
      const target = bookById(bookId);
      const patch = applyLedgerRefs(target, raw, ledgerFields(raw), ctx.user.id);
      store.data.ledger.push({ id: uid('l_'), userId: ctx.user.id, bookId, ...patch, createdAt: now(), updatedAt: now() });
      counts.ledger++;
    }
    if (Array.isArray(data.notes)) for (const raw of data.notes.slice(0, 2000)) {
      if (!raw?.title) continue;
      store.data.notes.push({ id: uid('n_'), userId: ctx.user.id, ...noteFields(raw, ctx.session.dataKey), createdAt: now(), updatedAt: now() });
      counts.notes++;
    }
    return { imported: counts };
  }, { audit: 'data.import' });

  // ---------------- 服务器端：概览 ----------------
  add('GET', '/admin/overview', (ctx) => {
    const d = store.data;
    const today = now().slice(0, 10);
    const chart = [];
    for (let i = 13; i >= 0; i--) {
      const dt = new Date(); dt.setDate(dt.getDate() - i);
      const key = dt.toISOString().slice(0, 10);
      chart.push({ date: key, value: d.audits.filter((a) => a.createdAt.startsWith(key)).length });
    }
    let dbSize = 0;
    try { dbSize = fs.statSync(path.join(DATA_DIR, 'store.aegis')).size; } catch { /* noop */ }
    return {
      stats: {
        users: d.users.length, activeUsers: d.users.filter((u) => u.status === 'active').length,
        vaults: d.vault.length, books: d.books.length, ledger: d.ledger.length, notes: d.notes.length,
        shares: d.shares.length,
        auditsToday: d.audits.filter((a) => a.createdAt.startsWith(today)).length,
        backups: d.backups.length, onlineSessions: store.sessions.size, dbSize
      },
      chart,
      recentAudits: d.audits.slice(0, 8),
      userGrowth: d.users.slice(-8).map((u) => ({ name: u.displayName, createdAt: u.createdAt })),
      health: {
        status: 'healthy', uptime: Math.round(process.uptime()), node: process.version,
        platform: process.platform, arch: process.arch, memory: Math.round(process.memoryUsage().rss / 1048576),
        dataDir: DATA_DIR
      }
    };
  }, { admin: true });

  add('GET', '/admin/users', (ctx) => {
    const q = str(ctx.query.q).toLowerCase();
    return store.data.users.map((u) => {
      const s = safeUser(u);
      return {
        ...s,
        counts: {
          vault: store.data.vault.filter((v) => v.userId === u.id).length,
          books: store.data.books.filter((b) => b.userId === u.id).length,
          ledger: store.data.ledger.filter((l) => l.userId === u.id).length,
          notes: store.data.notes.filter((n) => n.userId === u.id).length
        },
        online: [...store.sessions.values()].some((x) => x.userId === u.id)
      };
    }).filter((u) => !q || [u.username, u.displayName, u.email].join(' ').toLowerCase().includes(q))
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }, { admin: true });
  add('POST', '/admin/users', (ctx) => {
    const username = str(ctx.body.username, 40).trim();
    const password = str(ctx.body.password, 500);
    if (!/^[a-zA-Z0-9_.-]{3,40}$/.test(username)) fail(400, '用户名需为 3-40 位字母、数字、_ . -');
    if (store.data.users.some((u) => u.username === username.toLowerCase())) fail(409, '用户名已存在');
    validatePassword(password, store.data.settings);
    const user = createUser({ username, password, displayName: str(ctx.body.displayName, 60) || username, email: str(ctx.body.email, 120), role: ctx.body.role === 'admin' ? 'admin' : 'user', escrowEnabled: store.data.settings.escrowEnabled !== false });
    user.prefs = { ...DEFAULT_PREFS, lang: store.data.settings.defaultLang, theme: store.data.settings.defaultTheme, accent: store.data.settings.defaultAccent };
    store.data.users.push(user);
    const newBook = makeBook(user.id, '默认账簿', 'book', '#6366f1', true);
    Object.assign(newBook, bookEntitiesFromPrefs(user.prefs));
    store.data.books.push(newBook);
    return safeUser(user);
  }, { admin: true, audit: 'user.create' });
  add('PUT', '/admin/users/:id', (ctx) => {
    const u = store.user(ctx.params.id);
    if (!u) fail(404, '用户不存在');
    if (ctx.body.displayName !== undefined) u.displayName = str(ctx.body.displayName, 60);
    if (ctx.body.email !== undefined) u.email = str(ctx.body.email, 120);
    if (ctx.body.role !== undefined) {
      if (u.id === ctx.user.id && ctx.body.role !== 'admin') fail(400, '不能取消自己的管理员角色');
      u.role = ctx.body.role === 'admin' ? 'admin' : 'user';
    }
    return safeUser(u);
  }, { admin: true, audit: 'user.update' });
  add('POST', '/admin/users/:id/reset-password', (ctx) => {
    const u = store.user(ctx.params.id);
    if (!u) fail(404, '用户不存在');
    if (!u.keyEscrow) fail(400, '该账号未托管数据密钥，管理员无法重置并保留数据。请开启全局密钥托管，并由本人成功登录补建后再试');
    const pwd = str(ctx.body.password, 500);
    validatePassword(pwd, store.data.settings);
    try {
      setPassword(u, pwd, { historyCount: store.data.settings.passwordHistoryCount });
    } catch (e) { fail(400, e.message || '重置失败'); }
    for (const [k, s] of store.sessions) if (s.userId === u.id && k !== ctx.session.token) store.sessions.delete(k);
    return { ok: true };
  }, { admin: true, audit: 'user.reset_password' });
  add('POST', '/admin/users/:id/toggle', (ctx) => {
    const u = store.user(ctx.params.id);
    if (!u) fail(404, '用户不存在');
    if (u.id === ctx.user.id) fail(400, '不能禁用当前登录账号');
    u.status = u.status === 'active' ? 'disabled' : 'active';
    if (u.status === 'disabled') for (const [k, s] of store.sessions) if (s.userId === u.id) store.sessions.delete(k);
    return { status: u.status };
  }, { admin: true, audit: 'user.toggle' });
  add('DELETE', '/admin/users/:id', (ctx) => {
    const i = store.data.users.findIndex((u) => u.id === ctx.params.id);
    if (i < 0) fail(404, '用户不存在');
    if (store.data.users[i].id === ctx.user.id) fail(400, '不能删除当前登录账号');
    const id = store.data.users[i].id;
    const bookIds = new Set(store.data.books.filter((b) => b.userId === id).map((b) => b.id));
    const noteIds = new Set(store.data.notes.filter((n) => n.userId === id).map((n) => n.id));
    for (const key of ['vault', 'notes']) store.data[key] = store.data[key].filter((x) => x.userId !== id);
    // 账目归账簿所有者：删除用户时只清掉其名下账簿的账目，他在别人账簿里记的账保留
    for (const l of store.data.ledger) if (l.createdBy === id) l.createdBy = l.userId;
    store.data.ledger = store.data.ledger.filter((l) => !bookIds.has(bookIdOf(l)) && l.userId !== id);
    // 他人在共享账簿中的账户转为其账簿共用，避免归属指向已删除用户
    for (const b of store.data.books) {
      if (b.userId === id) continue;
      for (const a of bookAccounts(b)) if (a.ownerId === id) a.ownerId = 'shared';
    }
    store.data.books = store.data.books.filter((b) => b.userId !== id);
    store.data.shares = store.data.shares.filter((s) => s.ownerId !== id && s.sharedWith !== id
      && !(s.resourceType === 'book' && bookIds.has(s.resourceId))
      && !(s.resourceType === 'note' && noteIds.has(s.resourceId)));
    store.data.friends = store.data.friends.filter((f) => f.requesterId !== id && f.addresseeId !== id);
    store.data.notifications = store.data.notifications.filter((n) => n.recipientId !== id);
    for (const [k, s] of store.sessions) if (s.userId === id) store.sessions.delete(k);
    store.data.users.splice(i, 1);
    return { ok: true };
  }, { admin: true, audit: 'user.delete' });

  add('GET', '/admin/audit', (ctx) => {
    const q = str(ctx.query.q).toLowerCase();
    const result = str(ctx.query.result);
    const action = str(ctx.query.action);
    const from = str(ctx.query.from);
    const to = str(ctx.query.to);
    const limit = Math.min(1000, Math.max(1, num(ctx.query.limit, 200)));
    return store.data.audits
      .filter((a) => (!q || [a.username, a.action, a.resource, a.detail, a.ip].join(' ').toLowerCase().includes(q))
        && (!result || a.result === result) && (!action || a.action === action)
        && (!from || a.createdAt >= from) && (!to || a.createdAt <= to + 'T99:99:99'))
      .slice(0, limit);
  }, { admin: true });
  add('POST', '/admin/audit/clear', (ctx) => {
    const days = num(ctx.body.days, 0);
    if (days > 0) {
      const cutoff = new Date(Date.now() - days * 86400000).toISOString();
      store.data.audits = store.data.audits.filter((a) => a.createdAt > cutoff);
    } else store.data.audits = [];
    return { remaining: store.data.audits.length };
  }, { admin: true, audit: 'audit.clear' });

  add('GET', '/admin/backups', (ctx) => store.data.backups.map((b) => ({
    ...b, exists: fs.existsSync(store.backupFilePath(b.id))
  })).sort((a, b) => b.createdAt.localeCompare(a.createdAt)), { admin: true });
  add('POST', '/admin/backups', (ctx) => store.createBackup('manual'), { admin: true, audit: 'backup.create' });
  add('GET', '/admin/backups/:id/download', (ctx) => {
    const b = store.data.backups.find((x) => x.id === ctx.params.id);
    const file = store.backupFilePath(ctx.params.id);
    if (!b || !fs.existsSync(file)) fail(404, '备份文件不存在');
    ctx.raw = { buffer: fs.readFileSync(file), filename: b.name, mime: 'application/octet-stream' };
    return null;
  }, { admin: true });
  add('POST', '/admin/backups/:id/restore', (ctx) => {
    const file = store.backupFilePath(ctx.params.id);
    if (!fs.existsSync(file)) fail(404, '备份文件不存在');
    store.restoreFromPayload(JSON.parse(fs.readFileSync(file, 'utf8')));
    ctx.forceLogout = true;
    return { ok: true, relogin: true };
  }, { admin: true, audit: 'backup.restore' });
  add('DELETE', '/admin/backups/:id', (ctx) => {
    if (!store.data.backups.some((b) => b.id === ctx.params.id)) fail(404, '备份不存在');
    store.deleteBackup(ctx.params.id);
    return { ok: true };
  }, { admin: true, audit: 'backup.delete' });
  add('POST', '/admin/backups/import', (ctx) => {
    const filename = str(ctx.body.name, 120) || 'imported.aegis';
    const content = str(ctx.body.content, 100_000_000);
    let payload;
    const buf = Buffer.from(content, 'base64');
    try { payload = JSON.parse(buf.toString('utf8')); }
    catch { try { payload = JSON.parse(content); } catch { fail(400, '备份文件内容无法解析'); } }
    const meta = store.importBackup(payload, filename);
    ctx.forceLogout = true;
    return { ok: true, relogin: true, id: meta.id };
  }, { admin: true, audit: 'backup.import' });

  // 导出恢复密钥：返回 secret.key 内容与其服务器路径（管理员专属）
  add('GET', '/admin/secret-key', (ctx) => {
    const key = readSecretKeyFile();
    return { key, path: DATA_DIR };
  }, { admin: true, audit: 'backup.key_export' });

  // 导入恢复密钥：采用该密钥；与现有数据不匹配时拒绝（除非显式丢弃当前数据）
  add('POST', '/admin/secret-key/import', (ctx) => {
    const key = str(ctx.body.key, 64);
    let k;
    try { k = Buffer.from(key.trim(), 'base64'); } catch { fail(400, '密钥格式无效'); }
    if (k.length !== 32) fail(400, '无效的密钥：解码后长度必须为 32 字节');
    if (!dataFileExists()) {
      writeSecretKey(key);
      store.sessions.clear();
      store.save();
      return { ok: true, changed: true, relogin: true };
    }
    if (dataDecryptsWith(key)) {
      writeSecretKey(key); // 幂等：与现有密钥一致，仅确保文件落盘
      ctx.skipAudit = true;
      return { ok: true, changed: false };
    }
    if (!ctx.body.discard) {
      fail(409, '导入的密钥与当前数据不匹配：请先导入此密钥，再到上方「备份列表」恢复对应备份；若确认丢弃当前数据，请勾选“丢弃当前数据”后重试。');
    }
    deleteDataFile();
    store.data = seedData();
    normalizeData(store.data);
    writeSecretKey(key);
    store.sessions.clear();
    store.save();
    return { ok: true, changed: true, relogin: true };
  }, { admin: true, audit: 'backup.key_import' });

  add('GET', '/admin/backup-paths', (ctx) => store.data.settings.backupPaths.map((p) => {
    const info = probePath(p.path);
    return {
      ...p, writable: info.writable, readable: info.readable,
      device: deviceOf(p.path), freeBytes: info.freeBytes, error: info.error
    };
  }), { admin: true });
  // 候选目录 + 跨设备冗余状态：飞牛授权目录 / data-share / Linux 与 Docker 挂载点 / 环境变量
  add('GET', '/admin/backup-candidates', (ctx) => {
    const refresh = ctx.query.refresh === '1';
    const paths = store.data.settings.backupPaths;
    return {
      ...discoverCandidates({ dataDir: DATA_DIR, existing: paths, refresh }),
      status: redundancyStatus(paths, { refresh }),
      defaultPath: store.primaryBackupPath()
    };
  }, { admin: true });
  add('POST', '/admin/backup-paths', (ctx) => {
    const raw = str(ctx.body.path, 400).trim();
    const paths = store.data.settings.backupPaths;
    const { bases } = candidateBases(process.env, DATA_DIR);
    const valid = validateAddPath(raw, { dataDir: DATA_DIR, existing: paths, bases });
    if (!valid.ok) fail(400, valid.error);
    const p = valid.path;
    const chk = checkPathWritable(p);
    if (!chk.ok) fail(400, '路径不可写：' + chk.error);
    const item = { id: uid('bp_'), path: p, type: 'custom', enabled: true, removable: true };
    store.data.settings.backupPaths.push(item);
    store.ensureBackupDirs();
    store.save();
    return { ok: true, path: item };
  }, { admin: true, audit: 'backup.add_path' });
  add('PUT', '/admin/backup-paths/:id', (ctx) => {
    const item = store.data.settings.backupPaths.find((x) => x.id === ctx.params.id);
    if (!item) fail(404, '路径不存在');
    if (item.type === 'default') fail(400, '默认路径不可修改或删除');
    const np = ctx.body.path !== undefined ? str(ctx.body.path, 400).trim() : item.path;
    const en = ctx.body.enabled !== undefined ? !!ctx.body.enabled : item.enabled;
    if (np !== item.path) {
      const { bases } = candidateBases(process.env, DATA_DIR);
      const others = store.data.settings.backupPaths.filter((x) => x.id !== item.id);
      const valid = validateAddPath(np, { dataDir: DATA_DIR, existing: others, bases });
      if (!valid.ok) fail(400, valid.error);
      const chk = checkPathWritable(valid.path);
      if (!chk.ok) fail(400, '新路径不可写：' + chk.error);
      item.path = valid.path;
    }
    item.enabled = en;
    store.ensureBackupDirs();
    store.save();
    return { ok: true, path: item };
  }, { admin: true, audit: 'backup.update_path' });
  add('DELETE', '/admin/backup-paths/:id', (ctx) => {
    const i = store.data.settings.backupPaths.findIndex((x) => x.id === ctx.params.id);
    if (i < 0) fail(404, '路径不存在');
    const item = store.data.settings.backupPaths[i];
    if (item.type === 'default' || !item.removable) fail(400, '默认路径不可删除');
    // 只影响后续写入，保留已有归档，避免误删 NAS 共享目录中的其它备份
    store.data.settings.backupPaths.splice(i, 1);
    store.save();
    return { ok: true };
  }, { admin: true, audit: 'backup.remove_path' });

  add('GET', '/admin/settings', (ctx) => ({ ...DEFAULT_SETTINGS, ...store.data.settings }), { admin: true });
  add('GET', '/admin/escrow', () => escrowOverview(), { admin: true });
  add('POST', '/admin/escrow/repair', () => {
    if (store.data.settings.escrowEnabled === false) fail(400, '请先开启密钥托管，再补建现有账号');
    const repairedIds = new Set();
    for (const s of store.sessions.values()) {
      if (s.expiresAt <= Date.now() || !s.dataKey || repairedIds.has(s.userId)) continue;
      const u = store.user(s.userId);
      if (!u || u.keyEscrow) continue;
      // 只能使用在线会话中已解锁的数据密钥，离线账号需本人下次成功登录后补建。
      u.keyEscrow = seal(SECRET, s.dataKey.toString('base64'));
      repairedIds.add(u.id);
    }
    if (repairedIds.size) store.save();
    return { repaired: repairedIds.size, status: escrowOverview() };
  }, { admin: true, audit: 'settings.escrow_repair' });
  add('PUT', '/admin/settings', (ctx) => {
    // backupPaths 只能经 /admin/backup-paths 维护，避免绕过授权目录与可写性校验
    const allowed = Object.keys(DEFAULT_SETTINGS).filter((k) => !['version', 'installedAt', 'backupPaths'].includes(k));
    for (const key of allowed) {
      if (ctx.body[key] === undefined) continue;
      const cur = DEFAULT_SETTINGS[key];
      store.data.settings[key] = Array.isArray(cur)
        ? (Array.isArray(ctx.body[key]) ? sanitizeBackupPaths(ctx.body[key]) : cur)
        : typeof cur === 'boolean' ? !!ctx.body[key]
          : typeof cur === 'number' ? Math.max(0, num(ctx.body[key], cur))
            : str(ctx.body[key], 200);
    }
    return { ...store.data.settings };
  }, { admin: true, audit: 'settings.update' });

  add('POST', '/admin/maintenance/reset-demo', (ctx) => {
    for (const key of ['vault', 'ledger', 'notes', 'shares', 'friends', 'notifications']) store.data[key] = [];
    store.data.audits = [];
    for (const u of store.data.users) {
      if (!store.data.books.some((b) => b.userId === u.id)) {
        const b = makeBook(u.id, '默认账簿', 'book', '#6366f1', true);
        Object.assign(b, bookEntitiesFromPrefs(u.prefs));
        store.data.books.push(b);
      }
    }
    return { ok: true };
  }, { admin: true, audit: 'system.reset_demo' });

  const loginAttempts = new Map();
  // 定期清扫过期条目，避免长期运行内存缓慢增长：
  // captchaStore / mfaTokens 按到期时间删除；loginAttempts 只清「未触发限速」的空桶，
  // 保留 count>0 的桶以维持验证码要求，直到该 IP 登录成功或再次失败。
  setInterval(() => {
    const t = Date.now();
    for (const [k, v] of captchaStore) if (v.expires < t) captchaStore.delete(k);
    for (const [k, v] of mfaTokens) if (v.expires < t) mfaTokens.delete(k);
    for (const [k, v] of loginAttempts) if ((v.until || 0) < t && (v.count || 0) === 0) loginAttempts.delete(k);
  }, 30 * 60_000).unref();

  async function handle(req, res, url) {
    const pathname = url.pathname;
    if (!pathname.startsWith('/api/')) return false;
    if (req.method === 'OPTIONS') { res.writeHead(204, corsHeaders(req)); res.end(); return true; }
    const segs = pathname.slice(5).split('/').filter(Boolean);
    const key = `${req.method} /${segs.join('/')}`;
    let matched = null;
    let params = null;
    for (const r of routes) {
      if (r.method !== req.method) continue;
      const p = matchRoute(r, segs);
      if (p) { matched = r; params = p; break; }
    }
    if (!matched) { send(res, req, 404, { error: '接口不存在', code: 'not_found', path: pathname }); return true; }

    let body = {};
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
      try { body = await readBody(req); }
      catch (e) { send(res, req, 400, { error: e.message, code: 'bad_json' }); return true; }
    }
    const query = Object.fromEntries(url.searchParams.entries());
    const ip = (req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').toString().split(',')[0].trim().replace('::ffff:', '');
    const ua = str(req.headers['user-agent'], 200);
    const ctx = {
      req, res, url, params, query, body, ip, ua,
      user: null, session: null, raw: null, skipAudit: false, forceLogout: false,
      auditExtra: null, store
    };

    try {
      const routeKey = `${req.method} ${matched.path}`;
      if (!PUBLIC.has(routeKey)) {
        const auth = str(req.headers.authorization, 200);
        const tokenValue = auth.toLowerCase().startsWith('bearer ') ? auth.slice(7).trim() : '';
        const session = store.session(tokenValue);
        if (!session) fail(401, '登录状态已失效，请重新登录', 'unauthorized');
        const user = store.user(session.userId);
        if (!user || user.status !== 'active') fail(401, '账号不可用', 'unauthorized');
        ctx.user = user;
        ctx.session = session;
        if (matched.admin && user.role !== 'admin') fail(403, '需要管理员权限', 'forbidden');
      }
      const result = await matched.handler(ctx);
      if (req.method !== 'GET') {
        if (!ctx.skipAudit && !ctx.forceLogout) {
          const action = matched.audit || `${segs[0] || 'system'}.${req.method.toLowerCase()}`;
          store.audit({
            userId: ctx.user?.id || null, username: ctx.user?.username || 'anonymous',
            action, resource: auditResource(action), detail: auditDetail(ctx, segs, req.method),
            ip, ua, result: 'success'
          });
        }
        if (!ctx.forceLogout) store.save();
      }
      if (ctx.raw) sendRaw(res, req, 200, ctx.raw.buffer, ctx.raw.filename, ctx.raw.mime);
      else send(res, req, 200, result === undefined ? { ok: true } : result);
      if (ctx.forceLogout) store.sessions.clear();
    } catch (err) {
      const status = err instanceof ApiError ? err.status : 500;
      const code = err instanceof ApiError ? err.code : 'internal';
      if (status === 500) console.error('[api]', err);
      if (!PUBLIC.has(key) && req.method !== 'GET') {
        try {
          store.audit({
            userId: ctx.user?.id || null, username: ctx.user?.username || 'anonymous',
            action: `${segs[0] || 'system'}.error`, resource: '系统',
            detail: `${req.method} /${segs.join('/')} → ${status}`, ip, ua, result: 'failed'
          });
          store.save();
        } catch { /* noop */ }
      }
      send(res, req, status, { error: err.message || '服务器内部错误', code });
    }
    return true;
  }

  // ---------------- 备忘提醒：服务端定时推送 ----------------
  // 提醒时间（reminderAt）、完成标记（reminderDone）与重复规则（meta.repeat / leadMin）
  // 均为笔记对象顶层明文字段，服务端无需解密即可调度；到点后通过已建立的 SSE
  // 实时推送给笔记所有者，与前端是否停留在「笔记」页解耦——关掉笔记页甚至不打开
  // 笔记页也能收到提醒（配合前端 push.ts 全局监听）。
  //
  // 离线容错：仅当「本次确实送达」时才标记完成 / 推进下一次——全局周期扫描只对当前
  // 在线（有 SSE 连接）的用户标记；用户离线期间到期的提醒不会被消费，待其重新连上
  // SSE（flushReminders）时由服务端主动补推，实现「上线后补推未达提醒」。
  function nextReminder(iso, repeat) {
    const base = new Date(iso).getTime();
    if (Number.isNaN(base)) return null;
    if (repeat === 'daily') { let d = base; do { d += 86400000; } while (d < Date.now()); return new Date(d).toISOString(); }
    if (repeat === 'weekly') { let d = base; do { d += 7 * 86400000; } while (d < Date.now()); return new Date(d).toISOString(); }
    if (repeat === 'weekday') {
      let d = base;
      for (let i = 0; i < 400; i++) { d += 86400000; const w = new Date(d).getDay(); if (w !== 0 && w !== 6) return new Date(d).toISOString(); }
      return null;
    }
    return iso; // none：保持原值，下方标记完成即可
  }
  // userId 为空 = 全局周期扫描（仅对在线用户标记完成）；否则 = 某用户刚连上 SSE，
  // 把其名下逾期未达的提醒补推一次（一律视为已送达）。
  function processDueReminders(userId) {
    try {
      const nowMs = Date.now();
      let changed = false;
      for (const n of store.data.notes) {
        if (n.noteType !== 'memo' || !n.reminderAt || n.reminderDone) continue;
        // userId 非空 = 某用户刚连上 SSE 的补推：覆盖其 own 的 + 共享给其的逾期提醒
        if (userId && n.userId !== userId && !sharedTo(n, userId)) continue;
        const lead = Number((n.meta && n.meta.leadMin) || 0) * 60000;
        const due = new Date(n.reminderAt).getTime() - lead;
        if (Number.isNaN(due) || nowMs < due) continue;
        const owner = store.user(n.userId);
        if (!owner || owner.status !== 'active') continue;
        // 提醒接收者：所有者 + 所有已分享对象；任一在线即视为本次已送达，推进完成 / 重复
        const recipients = reminderRecipients(n);
        const delivered = userId ? true : recipients.some(isOnline);
        // 解密正文前若干字符作为预览（escrow 不可用时退化为空字符串）
        let preview = '';
        try { const k = ownerKey(n.userId); if (k) preview = (open(k, n.body) || '').replace(/\s+/g, ' ').slice(0, 120); } catch { /* noop */ }
        publishMany(recipients, 'reminder', {
          id: n.id, title: n.title, preview,
          reminderAt: n.reminderAt, repeat: (n.meta && n.meta.repeat) || 'none'
        });
        if (delivered) {
          const repeat = (n.meta && n.meta.repeat) || 'none';
          if (repeat !== 'none') {
            const next = nextReminder(n.reminderAt, repeat);
            if (next) { n.reminderAt = next; n.reminderDone = false; }
            else n.reminderDone = true;
          } else {
            n.reminderDone = true;
          }
          changed = true;
        }
      }
      if (changed) store.save();
    } catch (e) { /* 调度异常绝不应中断主服务 */ }
  }
  processDueReminders(null); // 启动先扫一遍（仅对在线用户标记完成）
  setInterval(() => processDueReminders(null), 30_000);

  // 已分享账簿的删除缓冲到期后永久删除；服务重启时也会立即补做逾期项
  function processDeletingBooks() {
    try {
      const due = store.data.books.filter((b) => b.deletingAt && new Date(b.deletingAt).getTime() <= Date.now());
      if (!due.length) return;
      for (const b of due) purgeBook(b.id);
      store.save();
    } catch (e) { /* 调度异常绝不应中断主服务 */ }
  }
  processDeletingBooks();
  setInterval(processDeletingBooks, 60_000);

  return {
    handle,
    routes,
    corsHeaders,
    flushReminders: (userId) => processDueReminders(userId),
    consumeStreamTicket(ticket) {
      const e = streamTickets.get(String(ticket || ''));
      if (!e) return null;
      streamTickets.delete(String(ticket));
      if (e.expires < Date.now()) return null;
      return e.userId;
    }
  };
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > 120 * 1024 * 1024) { reject(new Error('请求体过大')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      const text = Buffer.concat(chunks).toString('utf8');
      try { resolve(JSON.parse(text)); } catch { reject(new Error('请求体不是合法的 JSON')); }
    });
    req.on('error', reject);
  });
}
function validatePassword(pwd, settings) {
  const min = Number(settings.minPasswordLength) || 8;
  if (!pwd || pwd.length < min) fail(400, `密码长度至少 ${min} 位`);
  if (settings.requireStrongPassword && !(/[a-zA-Z]/.test(pwd) && /\d/.test(pwd))) fail(400, '密码需同时包含字母与数字');
}
function publicSettings(s) {
  return {
    siteName: s.siteName, siteHeadline: s.siteHeadline, siteSubtitle: s.siteSubtitle, version: s.version,
    defaultLang: s.defaultLang, defaultTheme: s.defaultTheme, defaultAccent: s.defaultAccent,
    allowRegistration: s.allowRegistration, maintenance: s.maintenance,
    minPasswordLength: s.minPasswordLength, requireStrongPassword: s.requireStrongPassword,
    mfaRequired: !!s.mfaRequired, autoLock: s.autoLock, clipboardClear: s.clipboardClear, escrowEnabled: !!s.escrowEnabled
  };
}
function sessionOut(s) {
  return { id: s.id, ip: s.ip, ua: s.ua, createdAt: s.createdAt, expiresAt: new Date(s.expiresAt).toISOString() };
}
// 共享资源的写操作附带资源 id、操作者与路由补充信息，便于协作场景追责
function auditDetail(ctx, segs, method) {
  const base = `${method} /${segs.join('/')}`;
  const shared = ['shares', 'friends', 'ledger', 'notes'].includes(segs[0]);
  if (!shared && !ctx.auditExtra) return base;
  return `${base} ${JSON.stringify({
    ...(ctx.params?.id ? { id: ctx.params.id } : {}),
    actor: ctx.user?.username || 'anonymous',
    ...(ctx.auditExtra || {})
  })}`;
}
function auditResource(action) {
  if (action.startsWith('auth')) return '认证';
  if (action.startsWith('user')) return '用户';
  if (action.startsWith('vault')) return '密码';
  if (action.startsWith('ledger')) return '记账';
  if (action.startsWith('book')) return '账簿';
  if (action.startsWith('share')) return '分享';
  if (action.startsWith('friend')) return '好友';
  if (action.startsWith('note')) return '笔记';
  if (action.startsWith('backup')) return '备份';
  if (action.startsWith('settings')) return '设置';
  if (action.startsWith('audit')) return '审计';
  return '系统';
}
const round = (n) => Math.round(n * 100) / 100;
