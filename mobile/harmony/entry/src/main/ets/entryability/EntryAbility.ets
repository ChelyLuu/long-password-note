import UIAbility from '@ohos.app.ability.UIAbility';
import window from '@ohos.window';
import hilog from '@ohos.hilog';
import dataPreferences from '@ohos.data.preferences';
import backgroundTaskManager from '@ohos.resourceschedule.backgroundTaskManager';
import wantAgent from '@ohos.app.ability.wantAgent';
import { Configuration, ConfigurationConstant, Want } from '@kit.AbilityKit';
import { BusinessError } from '@kit.BasicServicesKit';

const TAG: string = 'LPN';
// 网页里的主题设置（dark/light/system）由宿主桥写入这里，启动时先读出来再决定 colorMode
const PREFS_NAME: string = 'lpn_ui';
const PREFS_THEME_KEY: string = 'theme';

export default class EntryAbility extends UIAbility {
  private mainWindow: window.Window | null = null;
  // 长时任务同一时刻只能有一个：重复 start 会返回 9800001/9800005，
  // 前台/后台来回切时用这两个标志位把「进行中」和「已启动」分开，避免并发起两次。
  private continuousRunning: boolean = false;
  private continuousPending: boolean = false;

  onCreate(): void {
    // 状态栏颜色必须跟随系统，不能被应用内主题改写：应用级 colorMode 固定 NOT_SET，
    // 系统栏（含可下拉的状态栏）随系统深浅色绘制。应用内主题只作用于 WebView 的 data-theme。
    // 启动页不闪浅色改由窗口背景色保证（见 onWindowStageCreate），不再依赖 colorMode 资源切换。
    this.context.getApplicationContext().setColorMode(ConfigurationConstant.ColorMode.COLOR_MODE_NOT_SET);
  }

  private savedTheme(): string {
    try {
      const store: dataPreferences.Preferences = dataPreferences.getPreferencesSync(this.context, { name: PREFS_NAME });
      return String(store.getSync(PREFS_THEME_KEY, 'system'));
    } catch (e) {
      hilog.warn(0x0000, TAG, 'read theme failed: %{public}s', String(e));
      return 'system';
    }
  }

  private windowBgOf(theme: string): string {
    if (theme === 'dark') return '#0C0E15';
    if (theme === 'light') return '#F4F6FB';
    // 「跟随系统」必须按系统当前深浅色取色：这里原先固定返回浅色，
    // 系统深色时启动窗口会被设成白色，出现短暂的白色加载页。
    return this.systemDark() ? '#0C0E15' : '#F4F6FB';
  }

  /** 系统当前是否为深色（应用级 colorMode 恒为 NOT_SET，因此这里反映的是系统深浅色） */
  private systemDark(): boolean {
    try {
      return this.context.config.colorMode === ConfigurationConstant.ColorMode.COLOR_MODE_DARK;
    } catch (e) {
      hilog.warn(0x0000, TAG, 'read color mode failed: %{public}s', String(e));
      return false;
    }
  }

  /**
   * 沉浸式下状态栏背景始终透明、透出应用内容，所以图标/文字颜色必须跟随「应用背景」明暗：
   * 应用深色 → 白色图标；应用浅色 → 黑色图标。
   * 否则应用深色 + 系统浅色时会出现「深色背景 + 深色图标」，文字看不清。
   * 应用主题为「跟随系统」时，按系统深浅色决定。
   */
  private applySystemBar(): void {
    if (this.mainWindow === null) return;
    const sysDark: boolean = this.systemDark();
    const theme: string = this.savedTheme();
    const appDark: boolean = theme === 'dark' || (theme === 'system' && sysDark);
    try {
      this.mainWindow.setWindowSystemBarProperties({
        statusBarContentColor: appDark ? '#FFFFFF' : '#000000'
      }).catch((e: Error) => {
        hilog.warn(0x0000, TAG, 'set system bar failed: %{public}s', String(e));
      });
    } catch (e) {
      hilog.warn(0x0000, TAG, 'set system bar failed: %{public}s', String(e));
    }
  }

  /**
   * 退到后台时申请长时任务（dataTransfer），让进程不被系统挂起：
   * WebView 里的 SSE 长连接一旦随进程挂起，服务端事件就收不到，系统通知自然发不出来。
   * 边界：用户从最近任务里划掉应用时进程仍会被杀、长时任务一并结束；
   * 「杀进程也能收」只能靠 Push Kit（服务端对接 HMS 推送）。
   */
  private async startContinuousTask(): Promise<void> {
    if (this.continuousRunning || this.continuousPending) return;
    this.continuousPending = true;
    try {
      const want: Want = {
        bundleName: this.context.abilityInfo.bundleName,
        abilityName: this.context.abilityInfo.name
      };
      // 长时任务的常驻通知点击后回到本应用，需要 WantAgent 描述目标
      const info: wantAgent.WantAgentInfo = {
        wants: [want],
        actionType: wantAgent.OperationType.START_ABILITY,
        requestCode: 0,
        actionFlags: [wantAgent.WantAgentFlags.UPDATE_PRESENT_FLAG]
      };
      const agent = await wantAgent.getWantAgent(info);
      await backgroundTaskManager.startBackgroundRunning(
        this.context, backgroundTaskManager.BackgroundMode.DATA_TRANSFER, agent);
      this.continuousRunning = true;
      hilog.info(0x0000, TAG, 'continuous task started');
    } catch (e) {
      // 9800005：module.json5 未声明 backgroundModes 或模式不匹配；
      // 9800006：应用通知被关闭，长时任务的常驻通知发不出来，启动也会失败。
      const err = e as BusinessError;
      const code: number = typeof err.code === 'number' ? err.code : -1;
      hilog.error(0x0000, TAG, 'start continuous task failed: code=%{public}d msg=%{public}s',
        code, String(err.message ?? e));
    } finally {
      this.continuousPending = false;
    }
  }

  private async stopContinuousTask(): Promise<void> {
    if (!this.continuousRunning) return;
    this.continuousRunning = false;
    try {
      await backgroundTaskManager.stopBackgroundRunning(this.context);
      hilog.info(0x0000, TAG, 'continuous task stopped');
    } catch (e) {
      hilog.warn(0x0000, TAG, 'stop continuous task failed: %{public}s', String(e));
    }
  }

  onForeground(): void {
    // 回到前台不需要长时任务，常驻通知也会跟着消失
    void this.stopContinuousTask();
  }

  onBackground(): void {
    void this.startContinuousTask();
  }

  onDestroy(): void {
    void this.stopContinuousTask();
  }

  onWindowStageCreate(windowStage: window.WindowStage): void {
    // 沉浸式全屏：窗口背景铺满整屏（含状态栏与手势条后），WebView 才能画到屏幕最底、底部不留窗口背景空白。
    // 状态栏与手势条仍由系统原生绘制并浮在应用之上——可见、可下拉、显示实时信息、可操作；
    // 内容由 Index 下发的 --sat / --sab 让位，不会被系统栏遮挡。
    // 启动窗口背景色按应用内主题显式设置，避免深色主题冷启动闪浅色。
    try {
      this.mainWindow = windowStage.getMainWindowSync();
      this.mainWindow.setWindowLayoutFullScreen(true).catch((e: Error) => {
        hilog.warn(0x0000, TAG, 'set full screen failed: %{public}s', String(e));
      });
      this.mainWindow.setWindowBackgroundColor(this.windowBgOf(this.savedTheme()));
      this.applySystemBar();
    } catch (e) {
      hilog.warn(0x0000, TAG, 'set window background failed: %{public}s', String(e));
    }
    windowStage.loadContent('pages/Index', (err) => {
      if (err.code) {
        hilog.error(0x0000, TAG, 'loadContent failed: %{public}s', JSON.stringify(err));
      }
    });
  }

  onConfigurationUpdate(_newConfig: Configuration): void {
    // 系统深浅色变化：同步状态栏图标色，并同步窗口底色
    // （应用主题为「跟随系统」时，窗口底色也必须跟着变，否则下方 WebView 会露出旧底色）
    this.applySystemBar();
    if (this.mainWindow !== null) {
      try {
        this.mainWindow.setWindowBackgroundColor(this.windowBgOf(this.savedTheme()));
      } catch (e) {
        hilog.warn(0x0000, TAG, 'update window background failed: %{public}s', String(e));
      }
    }
  }
}
