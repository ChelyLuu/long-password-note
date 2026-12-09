import { invoke } from '@tauri-apps/api/core';
import { api, getServerUrl, normalizeServerUrl } from './api';
import { isDesktop } from './desktopWindow';
import { t } from './locales';

declare global {
  interface Window {
    /**
     * 鸿蒙 ArkTS WebView 注入的生物认证桥。
     * 全部为同步方法：ArkWeb 的 asyncMethodList（Promise 返回值）在真机上会立即
     * 返回假值，指纹识别还没结束前端就先判定失败，因此改成
     * startVerify + 轮询 verifyState 的方式。
     */
    LpnHarmonyBio?: {
      available: () => string;
      startVerify: (message: string) => string;
      verifyState: () => string;
      /** 状态栏/手势条等避让区，'top,bottom,left,right'（vp） */
      insets: () => string;
      /** 发布系统通知（宿主用 notificationManager 发送），'1' 表示已受理 */
      notify?: (title: string, body: string) => string;
      /** 当前是否已允许通知，'1' / '0' */
      notifyEnabled?: () => string;
      /**
       * 本机定时提醒（鸿蒙 reminderAgent）：应用关闭后由系统到点弹通知。
       * scheduleReminder 入参为 JSON：{id,title,preview,reminderAt,repeat,leadMin}；
       * 返回 '1' 已受理 / '0' 不可用。取消/列表同理。
       */
      scheduleReminder?: (payloadJson: string) => string;
      cancelReminder?: (id: string) => string;
      cancelAllReminders?: () => string;
      listReminderNoteIds?: () => string;
    };
  }
}

/** 当前页面是否由鸿蒙宿主提供生物认证桥 */
export function isHarmonyBio(): boolean {
  return typeof window !== 'undefined' && !!window.LpnHarmonyBio;
}

/** 当前客户端是否具备生物解锁能力（Windows Tauri 或鸿蒙宿主） */
export function isBioSupported(): boolean {
  return isDesktop() || isHarmonyBio();
}

function bioDeviceName(): string {
  return isHarmonyBio() ? '鸿蒙生物识别' : 'Windows Hello';
}

/**
 * 生物解锁（Windows Hello / 鸿蒙系统生物识别）：
 * - 设备私钥由 WebView 生成且 extractable=false，只能用于签名、无法导出，存于 IndexedDB；
 * - 每次签名前必须经所在平台的生物验证层确认本人：Windows 走 Tauri Hello，
 *   HarmonyOS 走 ArkTS 注入的 LpnHarmonyBio 桥；
 * - 服务端保存公钥与一次性挑战，验签通过才用加密的设备凭证换发会话。
 * 密钥与挑战逻辑不依赖具体平台生物 API，接入新平台只需替换验证层。
 *
 * 绑定按「服务器地址」维护成一张表（lpn.bio.devices）：每台服务器各自一对设备密钥、
 * 各自的设备凭证，互不影响。本机在一台服务器上启用过后，登录其他服务器时会自动注册，
 * 用户不需要再手动启用一次（见 LoginView 的 autoEnrollBio）。
 */
const LS_MAP = 'lpn.bio.devices';
/** 旧版本只存一条不含服务器维度的绑定，读取时迁移进表 */
const LS_LEGACY = 'lpn.bio.device';
const DB_NAME = 'lpn-bio';
const STORE = 'keys';

export interface BioDevice {
  deviceId: string;
  username: string;
  credential: string;
  name: string;
  /** 绑定生效的服务器地址 */
  server: string;
}

/** 设置页展示用的绑定摘要（不含凭证与密钥） */
export interface BioBindingSummary {
  server: string;
  username: string;
  name: string;
}

/** 生物解锁的可判别错误：界面据此给出准确提示，而不是笼统的「未通过」 */
export type BioErrorCode = 'bridge' | 'helloFailed' | 'cancelled' | 'timeout' | 'noDevice' | 'keyMissing' | 'serverMismatch';

/** 解锁阶段：供登录页显示「连接服务器 / 等待系统验证 / 正在登录」 */
export type BioStage = 'connect' | 'verify' | 'finish';

export class BioError extends Error {
  code: BioErrorCode;
  constructor(code: BioErrorCode, message: string) {
    super(message);
    this.name = 'BioError';
    this.code = code;
  }
}

const BIO_ERROR_KEYS: Record<BioErrorCode, string> = {
  bridge: 'bio.bridgeUnavailable',
  helloFailed: 'bio.helloFailed',
  cancelled: 'bio.cancelled',
  timeout: 'bio.timeout',
  noDevice: 'bio.notEnrolled',
  keyMissing: 'bio.keyMissing',
  serverMismatch: 'bio.serverMismatch'
};

/** 把生物解锁失败转成可读文案：已知原因走词典，其它原样返回 */
export function bioErrorText(e: any): string {
  if (e instanceof BioError) return t(BIO_ERROR_KEYS[e.code]);
  return e?.message || '';
}

function b64(buf: ArrayBuffer | Uint8Array): string {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}
function fromB64(s: string): Uint8Array {
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function readBindings(): Record<string, BioDevice> {
  const map: Record<string, BioDevice> = {};
  try {
    const raw = JSON.parse(localStorage.getItem(LS_MAP) || '{}');
    if (!raw || typeof raw !== 'object') return map;
    for (const [k, v] of Object.entries(raw)) {
      const key = normalizeServerUrl(k);
      const d = v as BioDevice;
      if (!key || !d || !d.deviceId || !d.credential) continue;
      map[key] = { ...d, server: key };
    }
  } catch { /* 数据损坏时按空表处理 */ }
  return map;
}

function writeBindings(map: Record<string, BioDevice>): void {
  try {
    if (Object.keys(map).length) localStorage.setItem(LS_MAP, JSON.stringify(map));
    else localStorage.removeItem(LS_MAP);
  } catch { /* 隐私模式可能不可用 */ }
}

/** 读取全部绑定，并顺带把旧版单条记录迁移进表 */
function loadBindings(): Record<string, BioDevice> {
  const map = readBindings();
  try {
    const raw = localStorage.getItem(LS_LEGACY);
    if (raw) {
      const legacy = JSON.parse(raw) as Partial<BioDevice> | null;
      if (legacy && legacy.deviceId && legacy.credential) {
        const server = normalizeServerUrl(legacy.server || getServerUrl());
        if (server && !map[server]) {
          map[server] = { ...(legacy as BioDevice), server };
          writeBindings(map);
        }
      }
      localStorage.removeItem(LS_LEGACY);
    }
  } catch { /* 旧数据损坏时忽略 */ }
  return map;
}

function putBinding(device: BioDevice): void {
  const map = loadBindings();
  map[device.server] = device;
  writeBindings(map);
}

function removeBinding(server: string): void {
  const map = loadBindings();
  const key = normalizeServerUrl(server);
  if (!map[key]) return;
  delete map[key];
  writeBindings(map);
}

/** 当前服务器上的绑定（没有则 null） */
export function loadBioDevice(): BioDevice | null {
  return loadBindings()[getServerUrl()] || null;
}

/** 本机在所有服务器上的绑定摘要（设置页展示 / 清理用） */
export function listBioBindings(): BioBindingSummary[] {
  return Object.entries(loadBindings())
    .map(([server, d]) => ({ server, username: d.username, name: d.name }))
    .sort((a, b) => a.server.localeCompare(b.server));
}

/** 本机是否在任意服务器上启用过生物解锁（决定登录后是否为新服务器自动注册） */
export function hasAnyBioBinding(): boolean {
  return Object.keys(loadBindings()).length > 0;
}

/* ---------- 自动注册的“别再问了”标记 ---------- */
const LS_SKIP = 'lpn.bio.skip';

function readSkip(): Record<string, boolean> {
  try {
    const raw = JSON.parse(localStorage.getItem(LS_SKIP) || '{}');
    return raw && typeof raw === 'object' ? raw as Record<string, boolean> : {};
  } catch { return {}; }
}
function writeSkip(map: Record<string, boolean>): void {
  try {
    if (Object.keys(map).length) localStorage.setItem(LS_SKIP, JSON.stringify(map));
    else localStorage.removeItem(LS_SKIP);
  } catch { /* noop */ }
}
/** 用户在该服务器上取消过自动注册：登录时不再反复弹系统验证 */
export function bioAutoEnrollSkipped(server = getServerUrl()): boolean {
  return !!readSkip()[normalizeServerUrl(server)];
}
export function skipBioAutoEnroll(server = getServerUrl()): void {
  const map = readSkip();
  map[normalizeServerUrl(server)] = true;
  writeSkip(map);
}
function clearBioAutoEnrollSkip(server: string): void {
  const map = readSkip();
  const key = normalizeServerUrl(server);
  if (!map[key]) return;
  delete map[key];
  writeSkip(map);
}

/** 只删本机绑定，不访问该服务器（服务端记录需到对应服务器上撤销） */
export async function forgetBioBinding(server: string): Promise<void> {
  const device = loadBindings()[normalizeServerUrl(server)];
  if (!device) return;
  removeBinding(server);
  try { const db = await openDb(); await keyDel(db, device.deviceId); } catch { /* noop */ }
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
function keyGet(db: IDBDatabase, id: string): Promise<CryptoKeyPair | null> {
  return new Promise((resolve, reject) => {
    const req = db.transaction(STORE, 'readonly').objectStore(STORE).get(id);
    req.onsuccess = () => resolve((req.result as CryptoKeyPair) || null);
    req.onerror = () => reject(req.error);
  });
}
function keySet(db: IDBDatabase, id: string, kp: CryptoKeyPair): Promise<void> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).put(kp, id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}
function keyDel(db: IDBDatabase, id: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

/**
 * 鸿蒙桥是否真的可用：
 * JS 侧的 window.LpnHarmonyBio 只是个壳，原生 proxy 对象丢失时（ArkWeb 重复注册会覆盖）
 * 调用会返回 undefined 而不抛错，必须用 available() 的返回值探活。
 */
export function bioBridgeAlive(): boolean {
  if (!isHarmonyBio()) return true;
  try {
    const v = window.LpnHarmonyBio!.available();
    return v === '1' || v === '0';
  } catch { return false; }
}

export async function helloAvailable(): Promise<boolean> {
  if (isHarmonyBio()) {
    try { return window.LpnHarmonyBio!.available() === '1'; } catch { return false; }
  }
  if (!isDesktop()) return false;
  try { return await invoke<boolean>('hello_available'); } catch { return false; }
}

/** 轮询宿主认证状态：pending → ok/fail/timeout（宿主桥只有同步方法） */
function waitHarmonyVerify(timeoutMs = 60000, signal?: AbortSignal): Promise<'ok' | 'fail' | 'timeout' | 'cancelled'> {
  const bridge = window.LpnHarmonyBio!;
  const started = Date.now();
  return new Promise((resolve) => {
    let done = false;
    const finish = (v: 'ok' | 'fail' | 'timeout' | 'cancelled') => {
      if (done) return;
      done = true;
      signal?.removeEventListener('abort', onAbort);
      resolve(v);
    };
    const onAbort = () => finish('cancelled');
    if (signal?.aborted) return finish('cancelled');
    signal?.addEventListener('abort', onAbort, { once: true });
    const tick = () => {
      if (done) return;
      let st = '';
      try { st = String(bridge.verifyState() ?? ''); } catch { st = ''; }
      if (st === 'ok') return finish('ok');
      if (st === 'fail') return finish('fail');
      // 桥失效时 verifyState() 恒为空串，按超时处理，避免一直等到 90 秒
      if (Date.now() - started > timeoutMs) return finish('timeout');
      setTimeout(tick, 250);
    };
    setTimeout(tick, 250);
  });
}

/** 系统弹窗无法被代码关闭；取消只终止前端等待，让用户立刻拿回界面控制权 */
function withAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new BioError('cancelled', '已取消生物验证'));
    if (signal.aborted) return onAbort();
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (v) => { signal.removeEventListener('abort', onAbort); resolve(v); },
      (e) => { signal.removeEventListener('abort', onAbort); reject(e); }
    );
  });
}

async function helloVerify(message: string, signal?: AbortSignal): Promise<boolean> {
  if (isHarmonyBio()) {
    let st = '';
    try { st = String(window.LpnHarmonyBio!.startVerify(message) ?? ''); }
    catch { throw new BioError('bridge', '生物识别组件不可用'); }
    if (st === 'ok') return true;
    // 原生 proxy 丢失时 startVerify 返回 undefined / '' / 'fail'，系统弹窗根本不会出现
    if (st !== 'pending') throw new BioError('bridge', '生物识别组件不可用');
    const result = await waitHarmonyVerify(60000, signal);
    if (result === 'ok') return true;
    if (result === 'cancelled') throw new BioError('cancelled', '已取消生物验证');
    throw new BioError(result === 'fail' ? 'cancelled' : 'timeout', result === 'fail' ? '生物验证未通过或已取消' : '生物验证超时');
  }
  if (!isDesktop()) throw new BioError('bridge', '当前设备不支持生物识别');
  let ok = false;
  try { ok = await withAbort(invoke<boolean>('hello_verify', { message }), signal); }
  catch (e) {
    if (e instanceof BioError) throw e;
    console.error('[desktopBio] hello_verify failed:', e);
    throw new BioError('helloFailed', 'Windows Hello 调用失败');
  }
  if (!ok) throw new BioError('cancelled', '生物验证未通过或已取消');
  return true;
}

/** 当前设备在当前服务器上的凭证是否仍然有效；null 表示无法查询（如未登录/离线）。 */
export async function bioCredentialOnServer(): Promise<boolean | null> {
  const device = loadBioDevice();
  if (!device) return false;
  try {
    const res = await api<{ devices: { id: string }[] }>('/api/auth/device');
    return (res.devices || []).some((d) => d.id === device.deviceId);
  } catch { return null; }
}

export async function bioStatus(verifyRemote = false): Promise<{
  available: boolean;
  /** 当前服务器是否已绑定（决定登录页是否显示解锁入口） */
  enrolled: boolean;
  /** 服务端凭证是否有效：false 表示本地绑定已失效，需要重新启用；null 表示未登录/离线未校验 */
  remoteValid: boolean | null;
  username: string;
  /** 本机在其他服务器上已有绑定（当前服务器登录后会自动注册） */
  otherServer: boolean;
  /** 本机绑定过的服务器数量（0 表示从未启用过） */
  otherCount: number;
  /** 桥本身是否可用（鸿蒙原生对象丢失时为 false） */
  bridgeAlive: boolean;
}> {
  const device = loadBioDevice();
  const server = getServerUrl();
  const others = listBioBindings().filter((b) => b.server !== server);
  const bridgeAlive = bioBridgeAlive();
  const available = bridgeAlive && await helloAvailable();
  const remoteValid = verifyRemote && device ? await bioCredentialOnServer() : (device ? null : false);
  return {
    available,
    enrolled: !!device && remoteValid !== false,
    remoteValid,
    username: device?.username || '',
    otherServer: !device && others.length > 0,
    otherCount: others.length,
    bridgeAlive
  };
}

export async function listBioDevices(): Promise<{ id: string; name: string; createdAt: string; lastUsedAt: string | null }[]> {
  try {
    const res = await api<{ devices: any[] }>('/api/auth/device');
    return res.devices || [];
  } catch { return []; }
}

/** 已登录状态下启用：验证本人 -> 生成不可导出设备密钥 -> 服务端注册公钥与凭证。 */
export async function enrollBio(username: string, password: string): Promise<void> {
  // 不依赖可用性预检：直接由系统认证判定，避免 getAvailableStatus 偶发误报阻断启用
  await helloVerify('验证以启用龙密记生物解锁');
  const deviceId = crypto.randomUUID();
  const kp = await crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign', 'verify']
  ) as CryptoKeyPair;
  const spki = await crypto.subtle.exportKey('spki', kp.publicKey);
  const res = await api<{ credential: string }>('/api/auth/device/enroll', {
    method: 'POST',
    body: { deviceId, publicKey: b64(spki), name: bioDeviceName(), password }
  });
  const db = await openDb();
  await keySet(db, deviceId, kp);
  const server = getServerUrl();
  putBinding({
    deviceId, username: username.toLowerCase().trim(), credential: res.credential,
    name: bioDeviceName(), server
  });
  // 手动或自动注册成功后，清掉该服务器的「不再自动注册」标记
  clearBioAutoEnrollSkip(server);
}

/** 未登录时解锁：Hello 验证 -> 用设备私钥签一次挑战 -> 服务端验签换发会话。 */
export async function unlockWithBio(opts: { signal?: AbortSignal; onStage?: (stage: BioStage) => void } = {}): Promise<any> {
  // loadBioDevice 只返回当前服务器的绑定；其他服务器的绑定不会参与本次解锁
  const device = loadBioDevice();
  if (!device) throw new BioError('noDevice', '尚未启用生物解锁');
  opts.onStage?.('connect');
  const { challenge } = await api<{ challenge: string }>('/api/auth/device/challenge', {
    method: 'POST', body: { username: device.username, deviceId: device.deviceId },
    signal: opts.signal, timeoutMs: 15000
  });
  opts.onStage?.('verify');
  await helloVerify('验证以解锁龙密记', opts.signal);
  const db = await openDb();
  const kp = await keyGet(db, device.deviceId);
  if (!kp?.privateKey) throw new BioError('keyMissing', '设备密钥已丢失，请重新启用生物解锁');
  const sig = await crypto.subtle.sign(
    { name: 'ECDSA', hash: 'SHA-256' }, kp.privateKey, fromB64(challenge).buffer as ArrayBuffer
  );
  opts.onStage?.('finish');
  try {
    return await api('/api/auth/device/verify', {
      method: 'POST',
      body: {
        username: device.username, deviceId: device.deviceId, challenge,
        signature: b64(sig), credential: device.credential
      },
      signal: opts.signal, timeoutMs: 15000
    });
  } catch (e: any) {
    // 凭证被撤销、改密失效或公钥不匹配时只清理当前服务器的绑定，其他服务器不受影响
    if (e?.code === 'bad_credentials') removeBinding(getServerUrl());
    throw e;
  }
}

/** 停用：撤销服务端凭证并清除本地密钥。 */
export async function revokeBio(): Promise<void> {
  const device = loadBioDevice();
  if (!device) return;
  try {
    await api('/api/auth/device/revoke', { method: 'POST', body: { deviceId: device.deviceId } });
  } catch { /* 服务端已不可达时仍清理本地 */ }
  try { const db = await openDb(); await keyDel(db, device.deviceId); } catch { /* noop */ }
  const server = getServerUrl();
  removeBinding(server);
  // 主动停用后不要再在下次登录时自动注册回来
  skipBioAutoEnroll(server);
}
