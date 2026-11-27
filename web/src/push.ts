// 实时通知推送客户端：基于 SSE（EventSource）接收服务端即时事件，
// 用于「好友申请 / 分享变更 / 协作记录 / 安全提醒」等社交通知的实时触达。
// 不同运行环境的系统级通知能力不同，统一由 osNotify 做能力探测与优雅降级：
//   1) 桌面 Tauri（自建 os_notify 命令，显式携带本应用 AUMID）
//   2) 飞牛 / 移动端宿主桥（callHandler('sendNotification')）
//   3) 浏览器 Notification（PWA / 普通站点）
import { invoke } from '@tauri-apps/api/core';
import { api, apiUrl, getToken } from './api';
import { notifications, addReminder, toast } from './state';
import { t } from './locales';
import { notificationText } from './utils/notification';
import { isDesktop } from './desktopWindow';
import { isHarmonyBio } from './desktopBio';

let es: EventSource | null = null;
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;

// 飞牛 / 移动端宿主 Flutter WebView 桥
function fnBridge(): any {
  const w = window as any;
  const b = w.flutter_inappwebview || w.flutterInAppWebView || w.FlutterInAppWebView;
  return b && typeof b.callHandler === 'function' ? b : null;
}

// 统一系统级通知入口：按运行环境依次尝试，任何一环不可用都静默降级，不抛错。
export function osNotify(title: string, body: string) {
  try {
    // 桌面端走自建命令：通知插件的 JS 接口会按 exe 所在目录跳过 app_id，
    // 在 target/release 下直接运行时会被 Windows 归到「Windows PowerShell」名下。
    if (isDesktop()) {
      invoke('os_notify', { title, body }).catch(() => { /* 发送失败不影响业务 */ });
      return;
    }
    // 鸿蒙宿主：ArkWeb 里浏览器通知既没有授权入口也不会显示，必须交给宿主用
    // notificationManager 发布，否则只有应用内提醒、系统通知栏收不到。
    if (isHarmonyBio()) {
      window.LpnHarmonyBio?.notify?.(title, body);
      return;
    }
    const bridge = fnBridge();
    if (bridge) { bridge.callHandler('sendNotification', { title, body }); return; }
    if ('Notification' in window && (window as any).Notification?.permission === 'granted') {
      new Notification(title, { body });
    }
  } catch { /* 环境不支持，已有应用内提醒兜底 */ }
}

/** 当前环境是否能弹系统通知（用于决定是否显示「启用提醒」入口） */
export function osNotifySupported(): boolean {
  if (isDesktop()) return true;
  if (isHarmonyBio()) return !!window.LpnHarmonyBio?.notify;
  if (fnBridge()) return true;
  return 'Notification' in window;
}

/** 系统通知是否已获授权。桌面端与宿主桥由系统侧决定，这里按可用处理 */
export function osNotifyGranted(): boolean {
  if (isHarmonyBio()) {
    try { return window.LpnHarmonyBio?.notifyEnabled?.() === '1'; } catch { return false; }
  }
  if (isDesktop() || fnBridge()) return true;
  return 'Notification' in window && Notification.permission === 'granted';
}

/**
 * 申请通知权限。
 * 鸿蒙：宿主在首次发布通知时弹系统授权框，这里发一条提示通知即可触发；
 * 其它环境走浏览器 Notification.requestPermission。
 */
export function osRequestNotify(): Promise<boolean> {
  if (isHarmonyBio()) {
    try { window.LpnHarmonyBio?.notify(t('notes.reminder'), t('notes.reminder.enabled')); }
    catch { return Promise.resolve(false); }
    return Promise.resolve(true);
  }
  if (isDesktop()) return Promise.resolve(true);
  if (!('Notification' in window)) return Promise.resolve(false);
  return Notification.requestPermission().then((r) => r === 'granted').catch(() => false);
}

// 把一条通知事件转换成可读文案：模板占位符必须和通知中心列表用同一套变量，
// 否则 {resource} / {count} / {permission} 会以字面量原样出现在系统通知里
// （如「龙卷 在 {resource} 中新增了 1 条记录」）。t() 只替换传进来的变量，不做兜底。
function describe(nt: any): string {
  const key = 'nt.type.' + nt.type;
  try {
    const msg = notificationText(nt, t);
    if (msg && msg !== key) return msg;
  } catch { /* noop */ }
  return nt.resourceName || t('nt.title');
}

function onNotification(data: string) {
  try {
    const nt = JSON.parse(data);
    if (!notifications.latest.some((x) => x.id === nt.id)) {
      notifications.latest = [nt, ...notifications.latest].slice(0, 5);
      notifications.unread = (notifications.unread || 0) + 1;
      notifications.loaded = true;
    } else {
      // 已存在（聚合更新）也刷新未读时间戳占位，保证顶栏角标与列表同步
      const i = notifications.latest.findIndex((x) => x.id === nt.id);
      if (i >= 0) notifications.latest[i] = { ...notifications.latest[i], ...nt };
    }
    const msg = describe(nt);
    toast(msg, 'info');
    osNotify(t('nt.title') || '龙密记', msg);
  } catch { /* 脏数据忽略 */ }
}

// 备忘提醒：由服务端定时扫描后通过 SSE 推送，与前端停留在哪个页面无关
function onReminder(data: string) {
  try {
    const r = JSON.parse(data);
    const title = r.title || t('notes.reminder');
    toast(t('notes.reminder.due', { title }), 'info');
    osNotify(t('notes.reminder'), r.preview ? `${title} · ${r.preview}` : title);
    // 同时并入通知中心顶栏角标与弹层（客户端临时条目，不影响服务端通知）
    addReminder({
      id: `reminder:${r.id}:${Date.now()}`,
      recipientId: '', actorId: '', actorName: '',
      type: 'note.reminder', resourceType: 'note', resourceId: r.id,
      resourceName: title, payload: { preview: r.preview || '' },
      count: 1, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), readAt: null,
      clientOnly: true
    });
  } catch { /* 脏数据忽略 */ }
}

export async function initPush() {
  closePush();
  const token = getToken();
  if (!token) return;
  try {
    // 会话令牌不再放进 URL（避免落入反向代理/网关访问日志）：先用 Authorization
    // 头换 30 秒一次性 ticket，SSE 连接凭 ticket 鉴权。ticket 用后即焚，
    // EventSource 自带重连会复用已消费的 ticket，因此改为手动重连（重新取票）。
    const r: any = await api('/api/stream/ticket', { method: 'POST' });
    const ticket = r?.ticket;
    if (!ticket || getToken() !== token) return;
    es = new EventSource(`${apiUrl('/api/stream')}?ticket=${encodeURIComponent(ticket)}`);
    es.addEventListener('notification', (e) => onNotification((e as MessageEvent).data));
    es.addEventListener('reminder', (e) => onReminder((e as MessageEvent).data));
    es.onerror = () => {
      try { es?.close(); } catch { /* noop */ }
      es = null;
      // 断线静默重连：5 秒后重新取票建连；期间若已登出（token 清空）则不再重连
      if (!reconnectTimer && getToken()) {
        reconnectTimer = setTimeout(() => { reconnectTimer = null; initPush().catch(() => { /* noop */ }); }, 5000);
      }
    };
  } catch {
    // 取票失败（网络抖动 / 会话过期）：5 秒后重试；会话失效时 api() 已触发登出流程
    if (!reconnectTimer && getToken()) {
      reconnectTimer = setTimeout(() => { reconnectTimer = null; initPush().catch(() => { /* noop */ }); }, 5000);
    }
  }
}

export function closePush() {
  if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
  if (es) { try { es.close(); } catch { /* noop */ } es = null; }
}
