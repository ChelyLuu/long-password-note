## 龙密记 v1.3.6

### 新增
- **备忘提醒随笔记分享**：所有者设好备忘提醒并分享后，**所有者和所有已接受的接收方**都会在到点收到提醒；接收方设备即使关闭 App，系统级定时提醒也会准时响起
- **分享接收方待确认机制**：分享不再直接生效，接收方会收到「邀请」通知，需到共享中心点**同意**后才真正获得访问权限；也可以点**拒绝**，发起人会收到拒绝通知
- 拒绝分享后该分享记录被移除，发起人不会看到「被取消的邀请」，保持列表干净
- 待确认的分享条目会显示「待确认」徽章，incoming 列表提供同意 / 拒绝按钮，outgoing 列表隐藏「打开」按钮（对方还没访问权）
- 接收方**同意后立刻**在设备上注册系统级原生提醒（HarmonyOS reminderAgent / Tauri notification），无需打开笔记页

### 修复
- **严重 bug：服务端提醒扫描链路自 v1.3.5 起完全失效**。`processDueReminders` 中使用了 `isOnline` / `publishMany`，但顶部从未导入这两个函数，导致到点扫描始终抛 `ReferenceError`，被外层 try/catch 静默吞掉，SSE 提醒不发、重复周期不推进。修复后新导入并添加运行时测试覆盖所有者 + 共享接收方双路径
- `shareRecipients`（资源变更通知接收方收集）未过滤 pending 状态，导致笔记删除 / 账簿变更 / 撤销分享等操作会给**尚未接受分享**的用户发送无意义通知。现统一只通知 `status === 'accepted'` 的接收者
- 撤销 pending 分享不再给接收者发 `share.revoked` 通知（对方还不知道有这条分享）
- `DELETE /shares/:id/leave`（主动放弃访问）加 `status === 'accepted'` 守卫，pending 状态改用拒绝流程
- `accessLevel` / `reminderRecipients` / `sharedTo` 三处统一只认 `accepted`，确保 pending 笔记不出现在接收者列表、不参与提醒扫描
- `normalizeData` 新增 v6 迁移：历史分享记录全部回填 `status: 'accepted'`，向后兼容；删除的 `normalizeData` 会再次清掉无效 share
- 版本号**权威源**统一为 `deploy/fnos/long-password-note/manifest` 的 `version=` 字段，`npm run pack:fpk`（及直接调用 `scripts/sync-version.mjs`）会把其余 20+ 处版本号自动同步，避免手工漏改；此前直接修改 package.json 等散点文件会在下次打包时被重置
- 部署脚本（Dockerfile / docker-compose / fnOS offline manifest / OCI 归档脚本）版本号同步升级到 1.3.6

### 下载
| 平台 | 文件 |
| --- | --- |
| 飞牛 NAS | `long-password-note-1.3.6.fpk` |
| Windows 安装版 | `LongPasswordNote_1.3.6_x64-setup.exe` |
| Windows MSI | `LongPasswordNote_1.3.6_x64.msi` |
| Windows 便携版 | `long-password-note.exe` |
| 鸿蒙 | `long-password-note-1.3.6-harmony.zip`（内含已签名 Release 版 `.hap`） |

### 说明
- 从 1.3.5 升级无需迁移数据，直接覆盖安装 / 替换 fpk 即可
- 首次部署默认管理员账号 `admin` / `Admin@123456`，**登录后请立即修改密码**
- 分享提醒的完整触达链路：所有者设 reminderAt → 分享（自动 pending）→ 好友登录 → 好友到共享中心点同意 → 好友设备立刻注册系统级定时提醒 → 到点（App 关闭也响）
