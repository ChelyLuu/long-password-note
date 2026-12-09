import webview from '@ohos.web.webview';
import common from '@ohos.app.ability.common';
import window from '@ohos.window';
import hilog from '@ohos.hilog';
import userAuth from '@ohos.userIAM.userAuth';
import notificationManager from '@ohos.notificationManager';
import dataPreferences from '@ohos.data.preferences';
import { reminderAgentManager } from '@kit.BackgroundTasksKit';
import { ConfigurationConstant } from '@kit.AbilityKit';

// 本地前端资源通过自定义源提供：
// ArkWeb 直接用 resource://rawfile/ 加载时，页面 origin 为 null，<script type="module">
// 会被 CORS 拦截，导致 HTML/CSS 显示但 Vue 不挂载（一直停在启动动画）。
// 这里让页面运行在 http://appassets.local 下，并用 onInterceptRequest 把请求映射到 rawfile。
// 注意：必须使用 localhost（浏览器视为安全上下文），否则 crypto.subtle 不可用，
// 生物解锁的设备密钥生成/签名与笔记加密等功能都会失效。
const APP_ORIGIN: string = 'http://localhost';
const TAG: string = 'LPN';
const BIO_TAG: string = 'LPN-BIO';
const BIO_BRIDGE: string = 'LpnHarmonyBio';

// 宿主桥：生物验证 + 安全区。ArkWeb 的 javaScriptProxy 同一 Web 组件只生效一个对象
// （重复写会覆盖前一个，之前另开 LpnHarmonyUi 导致生物桥整个消失），因此合并成一个。
// 约定：只用同步方法 + 字符串返回值，前端轮询取值（asyncMethodList 在真机上不可靠）。
class LpnHostBridge {
  // idle | pending | ok | fail
  private state: string = 'idle';
  private authInstance: userAuth.UserAuthInstance | null = null;
  // 沉浸式全屏：WebView 铺满整屏（画到状态栏和手势条后面），系统栏浮在其上。
  // 因此顶部 --sat（状态栏）与底部 --sab（手势条）都要真实下发，让顶栏与胶囊避开系统栏；
  // 背景继续铺满，避免底部露出窗口纯色造成的空白带。
  // 格式 "top,bottom,left,right"，单位 vp。
  private insetsValue: string = '0,0,0,0';

  insets(): string {
    return this.insetsValue;
  }

  setInsets(topVp: number, bottomVp: number): void {
    const t: number = topVp > 0 ? Math.round(topVp) : 0;
    const b: number = bottomVp > 0 ? Math.round(bottomVp) : 0;
    const next: string = `${t},${b},0,0`;
    if (next !== this.insetsValue) this.insetsValue = next;
  }

  // ---- 主题同步：网页里的深浅色是「应用内设置」，写入偏好并同步状态栏图标色 ----
  // 应用级 colorMode 恒为 NOT_SET（不调用 setColorMode）；沉浸式下状态栏背景透明、透出应用内容，
  // 因此图标色必须跟随应用背景明暗，应用切深色时要立刻把状态栏图标改成白色，否则文字看不清。
  private ctx: common.UIAbilityContext | null = null;

  attach(ctx: common.UIAbilityContext): void {
    this.ctx = ctx;
  }

  private syncStatusBarIcon(theme: string): void {
    if (this.ctx === null) return;
    const sysDark: boolean = this.ctx.config.colorMode === ConfigurationConstant.ColorMode.COLOR_MODE_DARK;
    const dark: boolean = theme === 'dark' || (theme === 'system' && sysDark);
    window.getLastWindow(this.ctx).then((win: window.Window) => {
      win.setWindowSystemBarProperties({
        statusBarContentColor: dark ? '#FFFFFF' : '#000000'
      }).catch((e: Error) => {
        hilog.warn(0x0000, TAG, 'sync status bar failed: %{public}s', String(e));
      });
    }).catch((e: Error) => {
      hilog.warn(0x0000, TAG, 'get window failed: %{public}s', String(e));
    });
  }

  // ---- 系统通知：把网页里的推送中心转成本地通知 ----
  // 网页端只有浏览器 Notification API，ArkWeb 里既不弹授权也不显示通知，
  // 所以「应用内能收到、系统通知栏收不到」——必须由宿主用 notificationManager 发布。
  private notifySeq: number = 1000;
  private notifyAsked: boolean = false;

  /** 返回 '1' 表示已受理（可能还在等用户授权），'0' 表示宿主不可用 */
  notify(title: string, body: string): string {
    if (this.ctx === null) {
      hilog.warn(0x0000, TAG, 'notify: no ability context');
      return '0';
    }
    const text: string = title && title.length > 0 ? title : '龙密记';
    this.ensureNotifyEnabled().then((enabled: boolean) => {
      if (!enabled) {
        hilog.warn(0x0000, TAG, 'notify skipped: permission denied');
        return;
      }
      this.publish(text, body);
    }).catch((e: Error) => {
      hilog.error(0x0000, TAG, 'notify failed: %{public}s', String(e));
    });
    return '1';
  }

  /** 当前是否已允许通知（同步，供界面决定是否显示「启用提醒」） */
  notifyEnabled(): string {
    try {
      return notificationManager.isNotificationEnabledSync() ? '1' : '0';
    } catch (_e) {
      return '0';
    }
  }

  /** 首次发通知时确保「允许通知」已开启（系统会弹一次授权框，拒绝后不再打扰） */
  private ensureNotifyEnabled(): Promise<boolean> {
    if (this.ctx === null) return Promise.resolve(false);
    let enabled: boolean = false;
    try {
      enabled = notificationManager.isNotificationEnabledSync();
    } catch (_e) {
      enabled = false;
    }
    if (enabled) return Promise.resolve(true);
    if (this.notifyAsked) return Promise.resolve(false);
    this.notifyAsked = true;
    const ctx: common.UIAbilityContext = this.ctx;
    return notificationManager.requestEnableNotification(ctx)
      .then(() => true)
      .catch((e: Error) => {
        hilog.warn(0x0000, TAG, 'requestEnableNotification rejected: %{public}s', String(e));
        return false;
      });
  }

  private publish(title: string, body: string): void {
    this.notifySeq += 1;
    const request: notificationManager.NotificationRequest = {
      id: this.notifySeq,
      // 不指定槽位时系统归到 UNKNOWN_TYPE / OTHER（LEVEL_MIN：只亮屏，静音无振动），
      // 表现为「通知栏能看到但完全没声音」。社交通信 = LEVEL_HIGH：提示音 + 振动 + 横幅，
      // 用户仍可在 设置 → 通知 → 龙密记 里单独关掉声音或横幅。
      notificationSlotType: notificationManager.SlotType.SOCIAL_COMMUNICATION,
      content: {
        notificationContentType: notificationManager.ContentType.NOTIFICATION_CONTENT_BASIC_TEXT,
        normal: {
          title: title,
          text: body
        }
      }
    };
    notificationManager.publish(request).then(() => {
      hilog.info(0x0000, TAG, 'notification published: %{public}s', title);
    }).catch((e: Error) => {
      hilog.error(0x0000, TAG, 'publish notification failed: %{public}s', String(e));
    });
  }

  // ---- 本机定时提醒：用系统后台代理提醒（reminderAgent）在指定时间弹系统通知 ----
  // 应用关闭 / 被杀进程时 SSE 长连接断开、服务端无处推送，到点不会响；
  // 这里在设置提醒时把「何时响」交给系统级代理，由系统到点直接发通知，不依赖应用存活。
  // noteId -> 系统返回的 reminderId，持久化到偏好，便于取消与跨会话对账。
  private reminderMap: Map<string, number> = new Map();
  private reminderLoaded: boolean = false;
  private static readonly RM_PREFS: string = 'lpn_reminders';
  private static readonly RM_KEY: string = 'map';

  private loadReminderMap(): void {
    if (this.reminderLoaded || this.ctx === null) return;
    this.reminderLoaded = true;
    try {
      const store: dataPreferences.Preferences =
        dataPreferences.getPreferencesSync(this.ctx, { name: LpnHostBridge.RM_PREFS });
      const raw: string = String(store.getSync(LpnHostBridge.RM_KEY, ''));
      if (raw.length > 0) {
        const obj = JSON.parse(raw) as Record<string, number>;
        for (const k of Object.keys(obj)) {
          const v: number = Number(obj[k]);
          if (!Number.isNaN(v)) this.reminderMap.set(k, v);
        }
      }
    } catch (e) {
      hilog.warn(0x0000, TAG, 'load reminder map failed: %{public}s', String(e));
    }
  }

  private persistReminderMap(): void {
    if (this.ctx === null) return;
    try {
      const store: dataPreferences.Preferences =
        dataPreferences.getPreferencesSync(this.ctx, { name: LpnHostBridge.RM_PREFS });
      const obj: Record<string, number> = {};
      this.reminderMap.forEach((v: number, k: string): void => { obj[k] = v; });
      store.putSync(LpnHostBridge.RM_KEY, JSON.stringify(obj));
      store.flush();
    } catch (e) {
      hilog.warn(0x0000, TAG, 'persist reminder map failed: %{public}s', String(e));
    }
  }

  // 鸿蒙 daysOfWeek：周一=1 … 周日=7；JS getDay() 周日=0
  private harmonyDayOfWeek(jsDay: number): number {
    return jsDay === 0 ? 7 : jsDay;
  }

  /**
   * 调度/更新一条本机定时提醒。payloadJson 字段：
   *   id, title, preview, reminderAt(ISO), repeat(none/daily/weekly/weekday), leadMin
   * 返回 '1' 表示已受理（发布异步，结果写日志），'0' 表示宿主不可用。
   */
  scheduleReminder(payloadJson: string): string {
    if (this.ctx === null) {
      hilog.warn(0x0000, TAG, 'scheduleReminder: no ability context');
      return '0';
    }
    this.loadReminderMap();
    interface SchedulePayload {
      id: string; title: string; preview: string;
      reminderAt: string; repeat: string; leadMin: number;
    }
    let p: SchedulePayload;
    try {
      p = JSON.parse(payloadJson) as SchedulePayload;
    } catch (e) {
      hilog.warn(0x0000, TAG, 'scheduleReminder bad payload: %{public}s', String(e));
      return '0';
    }
    let id: string = String(p.id ?? '');
    let title: string = String(p.title ?? '');
    let preview: string = String(p.preview ?? '');
    let reminderAt: string = String(p.reminderAt ?? '');
    let repeat: string = String(p.repeat ?? 'none');
    let leadMin: number = Number(p.leadMin ?? 0);
    if (Number.isNaN(leadMin)) leadMin = 0;
    if (id.length === 0 || reminderAt.length === 0) return '0';
    const base: number = new Date(reminderAt).getTime();
    if (Number.isNaN(base)) return '0';
    // 已逾期的交给 SSE 重连后补推，这里只调度未来时刻
    const targetMs: number = base - leadMin * 60000;
    if (targetMs <= Date.now()) {
      this.cancelReminder(id);
      return '1';
    }
    const target: Date = new Date(targetMs);
    const days: number[] = [];
    if (repeat === 'daily') { for (let i = 1; i <= 7; i++) days.push(i); }
    else if (repeat === 'weekday') { for (let i = 1; i <= 5; i++) days.push(i); }
    else if (repeat === 'weekly') { days.push(this.harmonyDayOfWeek(target.getDay())); }

    const req: reminderAgentManager.ReminderRequestCalendar = {
      reminderType: reminderAgentManager.ReminderType.REMINDER_TYPE_CALENDAR,
      dateTime: {
        year: target.getFullYear(),
        month: target.getMonth() + 1,
        day: target.getDate(),
        hour: target.getHours(),
        minute: target.getMinutes(),
        second: target.getSeconds()
      },
      title: title.length > 0 ? title : '龙密记备忘',
      content: preview.length > 0 ? preview : (title.length > 0 ? title : '龙密记备忘提醒'),
      expiredContent: title.length > 0 ? title : '龙密记备忘',
      ringDuration: 3,
      snoozeTimes: 0,
      timeInterval: 0
    };
    if (days.length > 0) {
      req.daysOfWeek = days;
    }
    // 先取消旧的，避免同一笔记重复调度产生多条系统提醒
    this.cancelReminder(id);
    this.ensureNotifyEnabled().then((enabled: boolean) => {
      if (!enabled) {
        hilog.warn(0x0000, TAG, 'scheduleReminder skipped: notification disabled');
        return;
      }
      reminderAgentManager.publishReminder(req).then((rid: number) => {
        this.reminderMap.set(id, rid);
        this.persistReminderMap();
        hilog.info(0x0000, TAG, 'reminder published: note=%{public}s id=%{public}d', id, rid);
      }).catch((e: Error) => {
        hilog.error(0x0000, TAG, 'publishReminder failed: %{public}s', String(e));
      });
    }).catch((e: Error) => {
      hilog.error(0x0000, TAG, 'scheduleReminder ensureNotify failed: %{public}s', String(e));
    });
    return '1';
  }

  cancelReminder(id: string): string {
    this.loadReminderMap();
    const rid: number | undefined = this.reminderMap.get(id);
    if (rid === undefined) return '1';
    this.reminderMap.delete(id);
    this.persistReminderMap();
    reminderAgentManager.cancelReminder(rid).then(() => {
      hilog.info(0x0000, TAG, 'reminder canceled: note=%{public}s id=%{public}d', id, rid);
    }).catch((e: Error) => {
      hilog.warn(0x0000, TAG, 'cancelReminder failed: %{public}s', String(e));
    });
    return '1';
  }

  cancelAllReminders(): string {
    this.loadReminderMap();
    const ids: number[] = [];
    this.reminderMap.forEach((v: number): void => { ids.push(v); });
    this.reminderMap.clear();
    this.persistReminderMap();
    for (const rid of ids) {
      reminderAgentManager.cancelReminder(rid).catch((e: Error) => {
        hilog.warn(0x0000, TAG, 'cancelAllReminders one failed: %{public}s', String(e));
      });
    }
    return '1';
  }

  /** 当前已调度的 noteId 列表（JSON 数组），供前端对账 */
  listReminderNoteIds(): string {
    this.loadReminderMap();
    const arr: string[] = [];
    this.reminderMap.forEach((_v: number, k: string): void => { arr.push(k); });
    return JSON.stringify(arr);
  }

  setTheme(theme: string): string {
    const t: string = (theme === 'dark' || theme === 'light') ? theme : 'system';
    if (this.ctx === null) return t;
    try {
      const store: dataPreferences.Preferences = dataPreferences.getPreferencesSync(this.ctx, { name: 'lpn_ui' });
      store.putSync('theme', t);
      store.flush();
    } catch (e) {
      hilog.warn(0x0000, TAG, 'setTheme failed: %{public}s', String(e));
    }
    this.syncStatusBarIcon(t);
    return t;
  }

  /** 本机真正可用的生物认证类型（指纹 / 人脸），两者都没有则返回空数组 */
  private availableTypes(): userAuth.UserAuthType[] {
    const types: userAuth.UserAuthType[] = [];
    try {
      userAuth.getAvailableStatus(userAuth.UserAuthType.FINGERPRINT, userAuth.AuthTrustLevel.ATL2);
      types.push(userAuth.UserAuthType.FINGERPRINT);
    } catch (_e) { /* 未录入指纹 */ }
    try {
      userAuth.getAvailableStatus(userAuth.UserAuthType.FACE, userAuth.AuthTrustLevel.ATL2);
      types.push(userAuth.UserAuthType.FACE);
    } catch (_e) { /* 未录入人脸 */ }
    return types;
  }

  private checkBioAvailable(): boolean {
    const ok: boolean = this.availableTypes().length > 0;
    if (!ok) {
      hilog.info(0x0000, BIO_TAG, 'unavailable: no fingerprint / face enrolled');
    }
    return ok;
  }

  // 桥接约定：只用同步方法 + 字符串返回值。
  // asyncMethodList（方法返回 Promise）在本机上不可靠：JS 侧拿到的是立即返回的假值，
  // 表现为「指纹弹窗还没出来前端就提示验证失败」。改为同步 startVerify + 轮询 verifyState。
  available(): string {
    const ok: boolean = this.checkBioAvailable();
    hilog.info(0x0000, BIO_TAG, 'available: %{public}s', ok ? 'true' : 'false');
    return ok ? '1' : '0';
  }

  verifyState(): string {
    return this.state;
  }

  private releaseAuth(): void {
    if (this.authInstance !== null) {
      try { this.authInstance.off('result'); } catch (_e) { /* noop */ }
      this.authInstance = null;
    }
  }

  // 挑战值只需非全零，用于避免系统侧认为参数非法；真正参与签名的挑战来自服务端
  private challengeBytes(): Uint8Array {
    const buf: Uint8Array = new Uint8Array(32);
    for (let i = 0; i < buf.length; i++) {
      buf[i] = Math.floor(Math.random() * 256);
    }
    return buf;
  }

  startVerify(message: string): string {
    if (this.state === 'pending') return 'pending';
    this.state = 'idle';
    // 之前只传 FINGERPRINT：只有人脸（或未录入指纹）的设备上 getUserAuthInstance 会直接抛错，
    // 表现为「按钮点了立刻提示未通过」，系统弹窗根本不出现。这里按实际可用的类型发起。
    const types: userAuth.UserAuthType[] = this.availableTypes();
    if (types.length === 0) {
      this.state = 'fail';
      hilog.error(0x0000, BIO_TAG, 'verify failed: no auth type available');
      return 'fail';
    }
    try {
      const param: userAuth.AuthParam = {
        challenge: this.challengeBytes(),
        authType: types,
        authTrustLevel: userAuth.AuthTrustLevel.ATL2
      };
      const widget: userAuth.WidgetParam = { title: message.length > 0 ? message : '龙密记生物验证' };
      const instance: userAuth.UserAuthInstance = userAuth.getUserAuthInstance(param, widget);
      this.authInstance = instance;
      instance.on('result', {
        onResult: (result: userAuth.UserAuthResult): void => {
          hilog.info(0x0000, BIO_TAG, 'verify result: %{public}d', result.result);
          this.state = result.result === userAuth.UserAuthResultCode.SUCCESS ? 'ok' : 'fail';
          this.releaseAuth();
        }
      });
      this.state = 'pending';
      instance.start();
      // 系统认证无回调时兜底，避免前端一直等待
      setTimeout((): void => {
        if (this.state === 'pending') {
          this.state = 'fail';
          hilog.error(0x0000, BIO_TAG, 'verify timeout, no result callback');
          this.releaseAuth();
        }
      }, 60000);
      return 'pending';
    } catch (e) {
      this.state = 'fail';
      hilog.error(0x0000, BIO_TAG, 'verify failed: %{public}s', String(e));
      return 'fail';
    }
  }
}

@Entry
@Component
struct Index {
  private controller: webview.WebviewController = new webview.WebviewController();
  private ctx: common.UIAbilityContext = getContext(this) as common.UIAbilityContext;
  private bioBridge: LpnHostBridge = new LpnHostBridge();
  private mainWindow: window.Window | null = null;

  // 桥只能注册一次：ArkWeb 重复写 javaScriptProxy 会覆盖/注销原生对象，而 @State(loading)
  // 变化会让 build() 重跑，声明式 .javaScriptProxy() 每次重建都会重新注册一次，
  // 结果 JS 里的 LpnHarmonyBio 壳还在、原生对象已经没了 —— 日志里表现为每 1.2 秒一条
  // 「native proxy object not found, name:LpnHarmonyBio」，生物解锁/安全区全部失效。
  private proxyBound: boolean = false;
  private probeAttempts: number = 0;
  private bridgeRefreshes: number = 0;
  private bridgeOk: boolean = false;

  /**
   * 桥的页面白名单。API 20 起 registerJavaScriptProxy 必须带这个参数，且**对象级 + 方法级**
   * 都要声明，否则 ArkWeb 直接拒绝调用：
   *   CheckIsInJsPermission: permission map is empty or no object_id key      （完全没传）
   *   CheckIsInJsPermission: method level, permission map no method name(x)   （只传了对象级）
   * 上层表现就是 native proxy object not found / 桥方法返回 undefined，
   * 生物解锁、安全区、系统通知会一起失效。
   */
  private proxyPermission(methods: string[]): string {
    const url: string = '{"scheme":"http","host":"localhost","port":"","path":""}';
    let list: string = '';
    methods.forEach((m: string, i: number) => {
      if (i > 0) list += ',';
      list += '{"methodName":"' + m + '","urlPermissionList":[' + url + ']}';
    });
    return '{"javascriptProxyPermission":{"urlPermissionList":[' + url + '],"methodList":[' + list + ']}}';
  }

  private registerBridge(): void {
    try {
      const methods: string[] = ['available', 'startVerify', 'verifyState', 'insets', 'setTheme', 'notify', 'notifyEnabled',
        'scheduleReminder', 'cancelReminder', 'cancelAllReminders', 'listReminderNoteIds'];
      this.controller.registerJavaScriptProxy(this.bioBridge, BIO_BRIDGE,
        methods, [], this.proxyPermission(methods));
      this.proxyBound = true;
      hilog.info(0x0000, TAG, 'bio bridge registered');
    } catch (e) {
      hilog.error(0x0000, TAG, 'register bio bridge failed: %{public}s', String(e));
    }
  }

  // 每次页面加载后探活：桥调用返回字符串才算真正可用（注册未生效时返回 undefined / "missing"）。
  // 命令式注册只对「下一次文档加载」生效，所以首帧通常是不可用的，需要注册后刷新一次；
  // 自愈刷新最多 2 次，避免异常情况下无限重载。
  private probeBridge(): void {
    this.probeAttempts += 1;
    const js: string = '(function(){try{'
      + 'if(!window.LpnHarmonyBio){return "missing";}'
      + 'return typeof window.LpnHarmonyBio.available();'
      + '}catch(e){return "error";}})()';
    this.controller.runJavaScript(js).then((r: string) => {
      const ok: boolean = r.indexOf('string') >= 0;
      hilog.info(0x0000, TAG, 'bridge probe %{public}d: %{public}s ok=%{public}s',
        this.probeAttempts, r, ok ? 'true' : 'false');
      if (ok) {
        this.bridgeOk = true;
        this.loading = false;
        return;
      }
      if (this.bridgeRefreshes < 2) {
        this.bridgeRefreshes += 1;
        this.registerBridge();
        this.controller.refresh();
        return;
      }
      this.loading = false;
    }).catch((e: Error) => {
      hilog.error(0x0000, TAG, 'bridge probe failed: %{public}s', String(e));
      this.loading = false;
    });
  }

  @State private loading: boolean = true;
  // 启动遮罩底色按应用内主题显式设置，不依赖跟随系统的 colorMode 资源，避免深色主题闪浅色
  @State private bootBg: string = '#F4F6FB';

  aboutToAppear(): void {
    this.bioBridge.attach(this.ctx);
    try {
      const store: dataPreferences.Preferences = dataPreferences.getPreferencesSync(this.ctx, { name: 'lpn_ui' });
      const theme: string = String(store.getSync('theme', 'system'));
      // 应用主题为「跟随系统」时，启动遮罩也必须按系统深浅色取色，
      // 否则系统深色下首帧仍是一块白底，表现为启动闪白。
      const sysDark: boolean = this.ctx.config.colorMode === ConfigurationConstant.ColorMode.COLOR_MODE_DARK;
      this.bootBg = theme === 'dark' || (theme === 'system' && sysDark) ? '#0C0E15' : '#F4F6FB';
    } catch (_e) {
      const sysDark: boolean = this.ctx.config.colorMode === ConfigurationConstant.ColorMode.COLOR_MODE_DARK;
      this.bootBg = sysDark ? '#0C0E15' : '#F4F6FB';
    }
    // 非全屏：顶部状态栏由系统占位；底部手势条覆盖窗口，读取其高度下发为 --sab，
    // 让胶囊与内容上移避让，WebView 背景仍铺满到屏幕底部（不留空白）。
    void this.bindInsets();
  }

  private async bindInsets(): Promise<void> {
    try {
      this.mainWindow = await window.getLastWindow(this.ctx);
      this.refreshInsets();
      this.mainWindow.on('avoidAreaChange', (data: window.AvoidAreaOptions): void => {
        hilog.info(0x0000, TAG, 'avoid area changed: %{public}d', data.type);
        this.refreshInsets();
      });
    } catch (e) {
      hilog.warn(0x0000, TAG, 'bind window failed: %{public}s', String(e));
    }
  }

  private refreshInsets(): void {
    if (this.mainWindow === null) return;
    try {
      // 当前 SDK 的 AvoidAreaType 仅有 TYPE_SYSTEM / TYPE_CUTOUT / TYPE_SYSTEM_GESTURE。
      // 顶部状态栏取 TYPE_SYSTEM 的 topRect，底部手势条取 TYPE_SYSTEM_GESTURE 的 bottomRect，
      // 并用 TYPE_SYSTEM 的 bottomRect 兜底。
      const gesture = this.mainWindow.getWindowAvoidArea(window.AvoidAreaType.TYPE_SYSTEM_GESTURE);
      const system = this.mainWindow.getWindowAvoidArea(window.AvoidAreaType.TYPE_SYSTEM);
      const topPx: number = system.topRect.height;
      const bottomPx: number = Math.max(gesture.bottomRect.height, system.bottomRect.height);
      this.bioBridge.setInsets(px2vp(topPx), px2vp(bottomPx));
    } catch (e) {
      hilog.warn(0x0000, TAG, 'read avoid area failed: %{public}s', String(e));
    }
  }

  private mimeOf(path: string): string {
    const p: string = path.toLowerCase();
    if (p.endsWith('.html') || p.endsWith('.htm')) return 'text/html';
    if (p.endsWith('.js') || p.endsWith('.mjs')) return 'text/javascript';
    if (p.endsWith('.css')) return 'text/css';
    if (p.endsWith('.json')) return 'application/json';
    if (p.endsWith('.webmanifest')) return 'application/manifest+json';
    if (p.endsWith('.svg')) return 'image/svg+xml';
    if (p.endsWith('.png')) return 'image/png';
    if (p.endsWith('.jpg') || p.endsWith('.jpeg')) return 'image/jpeg';
    if (p.endsWith('.webp')) return 'image/webp';
    if (p.endsWith('.gif')) return 'image/gif';
    if (p.endsWith('.ico')) return 'image/x-icon';
    if (p.endsWith('.woff')) return 'font/woff';
    if (p.endsWith('.woff2')) return 'font/woff2';
    if (p.endsWith('.ttf')) return 'font/ttf';
    return 'application/octet-stream';
  }

  // 把 http://appassets.local/* 映射到 rawfile/web/*，返回本地文件内容。
  private resolveResponse(url: string): WebResourceResponse | null {
    // 精确匹配本应用 origin，避免把用户填写的 http://localhost:端口 服务器地址也拦下来
    if (url !== APP_ORIGIN && !url.startsWith(`${APP_ORIGIN}/`)) return null;
    let path: string = url.substring(APP_ORIGIN.length);
    const qi: number = path.indexOf('?');
    if (qi >= 0) path = path.substring(0, qi);
    const hi: number = path.indexOf('#');
    if (hi >= 0) path = path.substring(0, hi);
    if (path === '' || path === '/') path = '/index.html';
    const rawPath: string = `web${path.startsWith('/') ? path : `/${path}`}`;
    try {
      const data: Uint8Array = this.ctx.resourceManager.getRawFileContentSync(rawPath);
      const buf: ArrayBuffer = data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer;
      const resp: WebResourceResponse = new WebResourceResponse();
      resp.setResponseMimeType(this.mimeOf(path));
      resp.setResponseEncoding('UTF-8');
      resp.setResponseData(buf);
      resp.setResponseCode(200);
      const headers: Array<Header> = [
        { headerKey: 'Access-Control-Allow-Origin', headerValue: APP_ORIGIN }
      ];
      resp.setResponseHeader(headers);
      return resp;
    } catch (e) {
      hilog.error(0x0000, TAG, 'rawfile miss: %{public}s', rawPath);
      return null;
    }
  }

  onBackPress(): boolean {
    if (this.controller.accessBackward()) {
      this.controller.backward();
      return true;
    }
    return false;
  }

  build() {
    Stack({ alignContent: Alignment.Center }) {
      Web({ src: `${APP_ORIGIN}/index.html`, controller: this.controller })
        .javaScriptAccess(true)
        // 用命令式注册代替声明式 .javaScriptProxy()：后者会在每次 build() 重建时重复注册
        .onControllerAttached(() => {
          if (!this.proxyBound) this.registerBridge();
        })
        .domStorageAccess(true)
        .databaseAccess(true)
        .fileAccess(true)
        .zoomAccess(false)
        // 让 WebView 内的 prefers-color-scheme 跟随系统。网页自身已实现深色样式，
        // 因此不开启 forceDarkAccess，避免算法反色与页面主题叠加。
        .darkMode(WebDarkMode.Auto)
        .onInterceptRequest((event) => {
          if (event) {
            const resp: WebResourceResponse | null = this.resolveResponse(event.request.getRequestUrl());
            if (resp !== null) return resp;
          }
          return null;
        })
        .onConsole((event): boolean => {
          if (event) {
            hilog.info(0x0000, 'LPN-CONSOLE', '%{public}s', event.message.getMessage());
          }
          return false;
        })
        .onPageEnd(() => {
          this.probeBridge();
          if (this.bridgeOk) this.loading = false;
        })
        .onErrorReceive((event) => {
          if (event) {
            hilog.error(0x0000, TAG, 'web error: %{public}s url=%{public}s',
              event.error.getErrorInfo(), event.request.getRequestUrl());
          }
          this.loading = false;
        })
        .width('100%')
        .height('100%')

      if (this.loading) {
        // 加载遮罩必须有底色：ArkWeb 首帧前是白底，遮罩透明就会闪白
        Column() {
          LoadingProgress()
            .width(56)
            .height(56)
            .color($r('app.color.loading_accent_color'))
          Text('正在加载…')
            .fontSize(13)
            .fontColor($r('app.color.loading_text_color'))
            .margin({ top: 14 })
        }
        .width('100%')
        .height('100%')
        .justifyContent(FlexAlign.Center)
        .backgroundColor(this.bootBg)
      }
    }
    .width('100%')
    .height('100%')
    .backgroundColor(this.bootBg)
    // 沉浸式全屏（EntryAbility 已调用 setWindowLayoutFullScreen）：页面铺满整屏，
    // 系统状态栏与手势条浮在内容之上。顶栏与胶囊由 --sat / --sab 让位，背景连续到屏幕最底。
  }
}
