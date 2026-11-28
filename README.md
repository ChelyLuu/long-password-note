# Long Password Note · 龙密记

> 项目名：**Long Password Note** ｜ 应用名：**龙密记**（英文 / 日文：Long Password Note ｜ 繁中：龍密記）

跨平台、私有部署的 **密码 · 笔记 · 记账** 一体化管理软件。一套统一界面，同时提供「个人工作台」与「服务器管理」两套功能视图，覆盖 Windows / macOS / Linux / Android / HarmonyOS / Web / 飞牛 NAS。

> 需求中的「支付打包成飞牛应用」按「**支持打包成飞牛应用**」实现；如确需接入支付能力，可基于现有设置模块扩展。

---

## 一、功能

### 用户端（个人工作台）
| 模块 | 能力 |
| --- | --- |
| 概览 | 数据量统计、近 14 天支出趋势、快捷操作、常用密码与最近笔记 |
| 密码 | 分组/标签/收藏/搜索、卡片与列表视图、密码显隐与一键复制、自动清除剪贴板、强度评估、密码生成器、CSV 导出与 JSON 导入、增删改 |
| 记账 | 月份切换、收入/支出/结余统计、分类环图、每日趋势、按日分组流水、分类与账户、CSV 导出、增删改 |
| 笔记 | 彩色卡片、置顶、标签筛选、Markdown 编辑与实时预览、全文搜索、增删改 |
| 用户 | 资料与头像色编辑、修改密码、我的数据统计、登录会话注销、最近活动 |
| 设置 | 主题 / 主题色 / 语言 / 界面密度、自动锁定、剪贴板清除、服务器地址、个人数据导入导出、关于与开源参考 |

### 服务器端（管理后台）
| 模块 | 能力 |
| --- | --- |
| 概览 | 用户/凭据/账目/笔记/操作等指标、近 14 天活动趋势、系统健康（运行时长、内存、平台、数据大小）、快捷操作、最近审计、数据分布 |
| 用户管理 | 列表筛选、创建/编辑、角色与状态、重置密码、启用/禁用、删除（连带清理数据）、在线状态 |
| 操作审计 | 关键词 / 操作类型 / 结果 / 时间范围筛选、详情查看、CSV 导出、按保留天数清理 |
| 备份与恢复 | 手动备份、加密快照下载、一键恢复、备份导入、自动备份配置展示 |
| 系统设置 | 站点名称与副标题、默认语言/主题/主题色、自助注册、会话有效期、密码策略、审计保留、每日备份计划与保留份数、维护模式、危险操作 |

### 全局
- 主题：**浅色 / 深色 / 跟随系统**（跟随系统实时响应 `prefers-color-scheme`）
- 语言：**简体中文 / English / 繁體中文 / 日本語**
- 主题色：8 种预设 + 自定义取色，同时作用于两套界面
- 界面密度、响应式布局（桌面侧栏 / 移动抽屉 + 底部导航 + 悬浮新建）、全局命令搜索（Ctrl/⌘ + K）
- 偏好同时保存在本地与服务器，登录后在多设备间同步

---

## 二、技术架构

```
┌──────────────────────────────────────────────────────────────┐
│  统一前端  Vue 3 + TypeScript + Vite（PWA，零 UI 框架依赖）      │
│  AppShell / 设计令牌 / i18n / 主题引擎 / 自绘 SVG 图表          │
└───────────────┬──────────────────────────────────────────────┘
                │ HTTPS + Bearer Token（同源或配置服务器地址）
┌───────────────▼──────────────────────────────────────────────┐
│  后端  Node.js 原生 http（零第三方运行时依赖）                  │
│  REST API / 会话与 RBAC / 审计 / 备份调度 / 静态资源托管         │
│  加密 JSON 存储：AES-256-GCM 全库 + 每用户独立数据密钥           │
└───────────────┬──────────────────────────────────────────────┘
                │
   Docker 单容器 ──► 任意 NAS / 云主机 / 本地
   飞牛 .fpk ─────► 原生服务端（内置 Node，自动启动，数据落在 NAS）
                │
   Tauri 2（桌面）· Capacitor（Android）· ArkWeb（HarmonyOS）· PWA
```

**为什么选择 Web-first**：同一份前端代码经 PWA / Tauri / Capacitor / ArkWeb / fnOS 桌面入口复用，是同时覆盖 5 类操作系统并保持界面完全统一的最现实方案；桌面与移动客户端通过「设置 → 服务器连接」指向自建服务，数据始终留在自己的机器上。

### 安全设计
- 全库文件 `data/store.aegis` 使用 **AES-256-GCM** 加密，主密钥来自 `AEGIS_SECRET` 或首次运行自动生成的 `data/secret.key`。
- 每个用户拥有随机 **dataKey**；密码条目的密码与笔记正文用该密钥单独加密。dataKey 分别用「用户口令派生密钥」和服务主密钥包裹：用户登录时解封，管理员重置密码可通过服务侧托管密钥重新封装，用户数据不会丢失。
- 口令使用 **scrypt + 每用户随机盐** 哈希；会话 Token 仅存内存，服务重启后需重新登录；登录失败有 IP 限流。
- 备份文件使用同一主密钥加密，**迁移或恢复时必须保留 `AEGIS_SECRET` / `secret.key`**。
- 声明：这不是严格意义的零知识端到端加密（服务端在会话期持有数据密钥）。如需达到 Bitwarden 级别的 E2EE，可将密钥派生与加解密迁移到客户端 Web Crypto，服务端只存密文。

---

## 三、快速开始

环境：Node.js ≥ 20（推荐 22）、npm ≥ 10。

```bash
npm install          # 安装前端依赖（后端零依赖）
npm run dev          # 同时启动 API(8787) 与 Vite(5173)
# 浏览器打开 http://localhost:5173
```

生产模式（单进程同时提供 API 与前端静态资源）：

```bash
npm run build        # 产出 web/dist
npm start            # http://localhost:8787
```

| 演示账号 | 密码 | 说明 |
| --- | --- | --- |
| `admin` | `Admin@123456` | 初始管理员，可进入服务器管理后台；首次登录后立即修改密码 |

> 首次启动仅创建空的初始管理员账号，**不写入任何演示数据**。部署到公网 / 局域网前请立即修改默认密码，并妥善保管数据目录下的 `secret.key`（恢复备份需要同一密钥）。

**登录策略**：登录令牌只存在于当前页面实例的内存中，不写入 `localStorage`/`sessionStorage`。每次打开、刷新页面或新开标签页都会回到登录页，必须重新输入密码；关闭页面即失效。公开的 `GET /api/meta` 与登录页均不再下发演示账号密码，登录框也关闭了浏览器自动填充。桌面端与移动端共用同一前端，因此同样会在应用重启后要求重新登录。

### 环境变量
| 变量 | 默认 | 说明 |
| --- | --- | --- |
| `PORT` / `AEGIS_PORT` | `8787` | 监听端口 |
| `HOST` | `0.0.0.0` | 监听地址 |
| `AEGIS_DATA_DIR` | `<项目>/data` | 数据目录（含密钥）；飞牛包指向 `${TRIM_PKGVAR}/data` |
| `AEGIS_BACKUP_DIR` | 平台默认值 | 默认备份目录；飞牛包优先指向 data-share「应用文件/long-password-note/backup」（`TRIM_DATA_SHARE_PATHS`），未声明时回退 `${TRIM_PKGVAR}/backups`；Docker 为 `/app/data/backups` |
| `AEGIS_AUTHORIZED_PATHS` | 空 | 飞牛「授权目录」候选（由 `TRIM_DATA_ACCESSIBLE_PATHS` 注入）；非空时只允许把这些目录或其子目录加为备份目标 |
| `AEGIS_DATA_SHARE_PATHS` | 空 | `data-share` 共享目录候选（由 `TRIM_DATA_SHARE_PATHS` 注入） |
| `AEGIS_BACKUP_CANDIDATES` | 空 | 显式指定的额外候选目录，Linux 用 `:`、Windows 用 `;` 分隔；Docker 下用于列出额外挂载卷 |
| `AEGIS_SECRET` | 自动生成 | 32 字节 base64 主密钥；也可用任意字符串（SHA-256 派生） |
| `AEGIS_CORS` | 回显 Origin | 允许的跨域来源；设为具体 Origin 可限制，`*` 按「回显 Origin」处理（通配符不兼容带凭据请求） |
| `VITE_DEFAULT_SERVER` | 空 | **构建期**注入默认服务地址，供桌面/移动客户端使用 |

### 常用脚本
```bash
npm run typecheck       # vue-tsc 类型检查
npm run icons           # 重新生成全部平台图标
npm run prepare:node    # 单独准备内置 Linux x64 Node 运行时（可选，pack:fpk 会自动执行）
npm run pack:fpk        # 官方 fnpack 打包飞牛原生服务端 .fpk
```

> **兼容说明**：`AEGIS_*` 环境变量、`store.aegis` 数据文件、`.aegis` 备份扩展名与浏览器本地缓存键属于内部技术契约，为兼容已生成的数据和既有部署配置而保留，不随品牌名变化。旧版本导出的 JSON 与备份仍可正常导入 / 恢复；已有部署的站点名称会自动迁移为「龙密记」（用户自定义名称不会被覆盖）。

### Logo 方案选型

启动服务后打开 **http://localhost:8787/brand/logos.html** 查看 5 套原创矢量方案，支持 16–48px 尺寸样机、深色背景与单色场景预览；点击「设为当前预览」即可在应用与浏览器标签图标上实时切换。

| 编号 | 名称 | 概念 |
| --- | --- | --- |
| **A ✅ 最终** | 龙鳞盾 | 盾形 + 龙鳞弧线 + 锁孔，三色对角渐变 + 柔和高光，安全守护 |
| B | 朱印龙字 | 朱红方印 + 几何「龙」字，东方印记，中文语境识别度最高 |
| C | 密卷 | 折角纸页 + 锁，直观表达「笔记 / 密码 / 账本」三合一 |
| D | 双 L 互锁 | 两个 L 相扣成方印，极简几何，favicon 与单色印刷最优 |
| E | 双龙环 | ∞ 双环戏珠，呼应多端同步与加密，暖金色调 |

**最终方案：A 龙鳞盾**。底色为跨色系三色对角渐变（默认「靛紫霞光」`#4338CA → #8B5CF6 → #DB2777`）+ 柔和高光；另有 5 套渐变可在 **http://localhost:8787/brand/gradient.html** 实时切换对比（`web/public/brand/gradient/*.svg`，选择存于 `localStorage: lpn.grad`，仅作用于方案 A）。

代码默认值见 `web/src/brand.ts` 的 `BRAND_VARIANT` / `GRADIENTS`；预览页的临时方案选择存于 `localStorage: lpn.logo`。执行 `npm run icons` 会用纯代码把当前默认渐变光栅化为 PNG，同步生成 PWA 图标、飞牛 `.fpk` 图标、Tauri `.ico/.icns`、Android `ic_launcher` 与 HarmonyOS 应用图标。**更换最终渐变时，需同步修改 `scripts/gen-icons.mjs` 的 `C0/C1/C2` 色值并重跑该命令。**

---

## 四、各平台打包

### 1. Docker / 通用 NAS
```bash
cd deploy/docker
docker compose up -d --build
# 访问 http://<host>:8787
```
数据卷 `lpn-data` 挂载到 `/app/data`，默认备份写在 `/app/data/backups`。容器内的 `/proc/self/mountinfo` 会被自动解析，额外挂载的数据盘/卷（及其一级子目录）会直接出现在管理后台的备份目标候选列表里：

```yaml
# docker-compose.yml 中取消注释，并把路径列入候选
#   volumes:
#     - /mnt/disk2/lpn-backups:/app/backup2
#   environment:
#     AEGIS_BACKUP_CANDIDATES: /app/backup2
```

未挂载额外卷时也可用 `AEGIS_BACKUP_CANDIDATES` 显式指定，或在「手动输入」里填服务器绝对路径（Docker 下不做授权白名单限制）。

### 2. 飞牛 fnOS 应用（.fpk，原生服务端）

飞牛端是**服务端应用**：`.fpk` 内置 Linux x64 Node 运行时、零依赖后端与前端静态资源；安装后由 `cmd/main start` 直接拉起进程，不依赖 Docker、不需要联网拉镜像。账号、密钥与备份全部落在 NAS 的 `TRIM_PKGVAR`。工程位于 `deploy/fnos/long-password-note/`，按官方 `fnpack create <app> -t native` 的模板组织。

```
long-password-note/
├── manifest                   # platform=x86, service_port=8787, checkport=true
├── ICON.PNG / ICON_256.PNG    # 64 / 256 PNG
├── config/privilege           # run-as=package（无需 Docker 权限）
├── config/resource            # data-share：long-password-note 与 long-password-note/backup
├── cmd/                       # 9 个生命周期脚本，fnpack 会逐个校验
│   ├── main                   # start / stop / restart / status(0|3)，直接启动 Node 进程
│   ├── install_callback / upgrade_callback  # 给内置运行时赋权、预建数据目录
│   ├── config_callback        # 授权目录写入 backup-targets.env 后重启后端
│   └── 其余钩子
├── wizard/install             # 可选主密钥、时区（严格 JSON 数组，不能带 rules）
└── app/                       # 构建时由 scripts/build-fnos.mjs 注入，打包后清理
    ├── runtime/node           # 官方 node-v22.14.0-linux-x64/bin/node（glibc）
    ├── server/                # package.json + src/{index,api,core,backup-paths}.js
    ├── web/dist/              # 前端静态资源
    └── ui/config + ui/images/ # 桌面 iframe 入口
```

**构建（仓库根目录）**

```bash
npm install                 # 首次：安装前端构建依赖
npm run build               # 产出 web/dist
npm run pack:fpk            # → dist/long-password-note-1.0.7.fpk
```

`pack:fpk` 依次完成：检查 `web/dist` 与后端源码 → 用 `scripts/prepare-node-linux.mjs` 下载并 SHA256 校验官方 Node 22.14.0 Linux x64 发行包（缓存到 `dist/runtime/`）→ 把运行时 / 后端 / 前端注入 `app/` → 把配置与全部 `cmd/` 脚本统一为 LF → 调用官方 `fnpack build` → 清理注入目录。内网环境可用 `LPN_NODE_BIN=/path/to/node` 指定本地 Linux x64 可执行文件以跳过下载。

**必须用官方 `fnpack build`**：它会生成 `app.tgz`、校验 9 个 `cmd` 脚本并注入 `manifest` 的 `checksum`；用普通 `tar.gz` 自行打包会得到「应用包不符合系统要求」。`fnpack` 是飞牛官方命令行工具（[开发者平台](https://developer.fnnas.com/docs/cli/fnpack)），本仓库不内置该二进制——请从飞牛官方渠道获取后放入 `tools/`（Windows 为 `tools/fnpack.exe`，Linux/macOS 替换同名可执行文件并调整 `scripts/build-fnos.mjs` 中的 `FNPACK` 路径）。

**深色模式与「跟随系统」**：飞牛桌面端把应用装进 `iframe`，飞牛手机 App 则是**顶层 Flutter WebView**（UA 带 `FNAppVer`、`window.flutter_inappwebview`）。两者的深浅色都是平台设置，不会写进浏览器的 `prefers-color-scheme`——手机与飞牛都为深色时，WebView 里的媒体查询仍可能报 `light`。因此前端：桌面用官方 `@trimjs/web-app` SDK 的 `getPlatformConfig()` + `os/theme` 事件；手机端额外直连 WebView 桥 `getPlatformConfig` / `getAppMessage` 读取 `nightMode`（绕过 SDK 在 `flutterInAppWebViewPlatformReady` 事件竞态下可能永久挂起的初始化），并以 5 秒轮询兼容不派发主题变更事件的 App。宿主主题会缓存到 `localStorage: aegis.hostTheme`，避免下次启动闪白。平台主题 API 需 fnOS 1.2.0401 / App 1.34.0 及以上；旧宿主依次回退到同源父窗口主题、宿主注入全局变量、`postMessage` 广播、浏览器 `prefers-color-scheme`。排障时可给应用地址加 `?theme=dark` / `?theme=light` 强制指定；「外观设置」会显示当前检测到的系统主题，页面 `<html data-system-theme>` 也可用于核对。

**运行期**

| 项 | 位置 / 值 |
| --- | --- |
| 后端进程 | `${TRIM_APPDEST}/runtime/node ${TRIM_APPDEST}/server/src/index.js` |
| 数据与密钥 | `${TRIM_PKGVAR}/data/store.aegis`、`secret.key` |
| 备份 | `应用文件/long-password-note/backup`（`TRIM_DATA_SHARE_PATHS`，经 `AEGIS_BACKUP_DIR` 传入；未声明时回退 `${TRIM_PKGVAR}/backups`） |
| 端口 | 8787（`service_port`，桌面 iframe 入口同源） |
| 日志 / PID | `${TRIM_PKGVAR}/info.log`、`app.pid` |
| 首次账号 | `admin / Admin@123456`（初始管理员，仅安装向导与本文档提供，应用页面不展示） |

- 直接访问 `http://<NAS-IP>:8787` 一律先显示登录页；登录态不跨页面加载保留，每次都要输入密码，URL 中的 `#/admin/*` 也会被归一到用户首页。
- Windows 打包不保留可执行位：`install_callback` 会赋权；若仍不可执行，`cmd/main` 会自动把运行时复制到 `${TRIM_PKGVAR}/runtime/` 后赋权再启动。
- 从旧 Docker 版升级时 `${TRIM_PKGVAR}/data` 路径不变，加密库与主密钥可直接沿用；旧数据里指向 `/data/backups` 或 `${TRIM_PKGVAR}/backups` 的默认备份路径会自动迁移到 data-share 的 `long-password-note/backup`。
- 卸载应用不会自动删除 `TRIM_PKGVAR`；迁移或恢复备份必须同时保留 `secret.key`（或向导中填写的 `AEGIS_SECRET`）。
- ARM 机型：把 `manifest` 的 `platform` 改为 `arm`，并提供 arm64 版 Node 运行时（设置 `LPN_NODE_BIN`）后重新打包。

### 2a. 冗余备份路径（从列表选取）

管理后台 → **服务器管理 → 系统设置 → 冗余备份路径**，点「从列表选取」即可把目录加为备份目标；同一份加密归档会写入所有启用目标。候选由 `server/src/backup-paths.js` 生成：

| 来源 | 部署形态 | 产生方式 |
| --- | --- | --- |
| 授权目录 | 飞牛 fnOS | 「应用中心 → 龙密记 → 设置 → 授权目录」勾选另一个存储空间，系统注入 `TRIM_DATA_ACCESSIBLE_PATHS`；`cmd/config_callback` 同时写入 `${TRIM_PKGVAR}/data/backup-targets.env` 并重启后端 |
| 共享目录 | 飞牛 fnOS | `config/resource` 的 `data-share`（`long-password-note/backup`）经 `TRIM_DATA_SHARE_PATHS` 注入 |
| 挂载目录 | Linux / Docker | 解析 `/proc/self/mountinfo`，过滤伪文件系统、overlay 与系统挂载，保留数据盘 / 卷及其一级子目录；Docker 里额外挂载的卷会自动出现 |
| 配置指定 | 全部 | `AEGIS_BACKUP_CANDIDATES`，Linux 用 `:`、Windows 用 `;` 分隔 |

- 候选只是「可添加列表」，**不会自动成为备份目标**；默认目标由 `AEGIS_BACKUP_DIR` 决定，飞牛包将其指向 data-share 的 `long-password-note/backup`（即「应用文件/long-password-note/backup」）。`manifest` 刻意不设置 `disable_authorization_path`，否则飞牛设置页不显示「授权目录」入口。
- 飞牛下存在授权目录时启用白名单：候选列表会自动过滤掉未授权的挂载点，只能添加授权目录或其子目录，手工输入同样受限；本地 / Docker 无授权目录时不限制。
- 每项显示来源、设备号 `major:minor`、剩余空间与可写状态；不可写或已添加的项不可点击，「重新检测」会刷新挂载点缓存。
- 顶部冗余状态按 `major:minor` 判定：`redundant`（≥2 个可写目标且分属不同设备）、`same-device`、`single`、`unavailable`。同一存储池的两个卷仍属同设备，需选另一块物理硬盘。
- 删除目标只影响后续写入，**不会删除已有归档**；`PUT /api/admin/settings` 不再能整体替换 `backupPaths`，路径只能通过 `/api/admin/backup-paths` 增删改。
- 仍保留「手动输入」作为 Docker / 本地部署的兜底；桌面端「浏览」选择的是本机目录，仅在后端也运行于本机时有效（列表中的路径属于服务器）。

相关接口（均需管理员 Bearer Token）：`GET /api/admin/backup-candidates?refresh=1`（候选 + 冗余状态）、`GET/POST /api/admin/backup-paths`、`PUT/DELETE /api/admin/backup-paths/:id`。

### 2b. 历史 Docker 方案（已停用）

`deploy/fnos/long-password-note-offline/` 是早期的「内置镜像 + `docker load`」离线方案，需要 root 或 docker 组访问 `/var/run/docker.sock`，容易因 `permission denied ... /var/run/docker.sock` 导致「无法启用应用」。该目录已不再由 `pack:fpk` 构建，仅保留作参考；当前 `.fpk` 完全不使用 Docker。

### 3. Windows / macOS / Linux（Tauri 2）
```bash
# 需要 Rust 工具链与各平台系统依赖，见 https://v2.tauri.app/start/prerequisites/
cd desktop
npm install
VITE_DEFAULT_SERVER=http://<nas>:8787 npm run build      # 注入服务地址
npx tauri build                                          # 产出 msi / dmg / AppImage / deb
```
前端复用 `web/dist`，窗口与图标配置见 `desktop/src-tauri/tauri.conf.json`。

### 4. Android（Capacitor / PWA）
```bash
cd mobile/capacitor
npm install
npx cap add android
VITE_DEFAULT_SERVER=https://<nas>:8787 npm run sync
npx cap open android     # Android Studio 中签名打包 APK / AAB
```
也可不安装原生 App：用 Chrome / Edge 打开站点 → 「添加到主屏幕」，即获得完整 PWA（离线外壳、独立窗口、快捷方式）。

### 5. HarmonyOS
- **方式 A（推荐，零编译）**：鸿蒙浏览器打开站点 → 「添加到桌面」，使用 PWA。
- **方式 B（原生外壳）**：`mobile/harmony/` 为 DevEco Studio 可直接打开的 ArkTS 工程，使用 `ArkWeb` 承载统一前端。修改 `entry/src/main/ets/pages/Index.ets` 顶部的 `SERVER_URL`，配置签名后构建 HAP。

---

## 五、API 概览

所有接口前缀 `/api`，除 `/meta`、`/health`、`/auth/login`、`/auth/register` 外均需 `Authorization: Bearer <token>`；`/api/admin/*` 需管理员角色。

| 分组 | 主要端点 |
| --- | --- |
| 认证 | `POST /auth/login`、`/auth/logout`、`/auth/register`、`/auth/change-password`、`GET /auth/me`、`PUT /prefs` |
| 用户数据 | `GET/POST/PUT/DELETE /vault`、`/ledger`、`/notes`；`/ledger/summary`、`/vault/generate`、`/vault/import` |
| 个人中心 | `GET/PUT /profile`、`DELETE /profile/sessions/:id`、`GET /export`、`POST /import` |
| 管理端 | `GET /admin/overview`、`/admin/users`、`/admin/audit`、`/admin/backups`、`/admin/settings` 及对应增删改 |
| 备份 | `POST /admin/backups`、`GET /admin/backups/:id/download`、`POST /admin/backups/:id/restore`、`POST /admin/backups/import` |
| 备份路径 | `GET /admin/backup-candidates`（候选目录 + 冗余状态）、`GET/POST /admin/backup-paths`、`PUT/DELETE /admin/backup-paths/:id` |
| 系统 | `GET /health`、`GET /meta` |

---

## 六、目录结构

```
├── server/                # 零依赖 Node 服务
│   └── src/{index,api,core,backup-paths}.js
├── web/                   # Vue 3 + Vite 统一前端
│   ├── src/{state,locales,api,types}.ts
│   ├── src/components/    # 设计系统组件（AppShell/Modal/Charts/Icon…）
│   ├── src/views/user/    # 用户端 6 个页面
│   ├── src/views/admin/   # 服务器端 5 个页面
│   └── public/            # PWA manifest 与离线 Service Worker
├── deploy/docker/         # Dockerfile、Compose、镜像构建脚本（通用 NAS / 云主机）
├── deploy/fnos/long-password-note/     # 飞牛 .fpk 原生服务端工程
├── deploy/fnos/long-password-note-offline/  # 早期 Docker 离线方案（停用）
├── desktop/               # Tauri 2 桌面工程
├── mobile/capacitor/      # Android 工程
├── mobile/harmony/        # HarmonyOS ArkWeb 工程
└── scripts/               # 开发、图标、fpk 打包脚本
```

---

## 七、开源参考

架构与交互参考了以下项目（未复制其代码，仅借鉴设计思路）：

| 项目 | 参考点 |
| --- | --- |
| [Vaultwarden](https://github.com/dani-garcia/vaultwarden) | 轻量自托管密码服务、单容器 / SQLite 思路 |
| [Bitwarden Clients](https://github.com/bitwarden/clients) | 密码库、主密钥派生与生成器交互模型 |
| [AppFlowy](https://github.com/AppFlowy-IO/AppFlowy) | 跨平台笔记与工作区界面 |
| [Firefly III](https://github.com/firefly-iii/firefly-iii) | 自托管记账的分类与汇总体系 |
| [fnOS 开发者文档](https://developer.fnnas.com/docs/guide/) | `.fpk` 结构、manifest、Docker 应用案例、桌面入口配置 |
| [fnos-apps](https://github.com/tnnevol/fn-os-apps) | 飞牛第三方应用工程组织方式 |

---

## 八、已知边界

- 数据存储为加密 JSON 全量读写，适合个人 / 小团队规模；更大数据量建议将 `server/src/core.js` 的 Store 替换为 SQLite / PostgreSQL。
- 服务重启会清空内存会话，需要重新登录（安全设计取舍）。
- `fnpack` 打包、Tauri 各平台签名、HarmonyOS 签名与真机调试均需在对应目标环境完成，本仓库提供的是可直接使用的工程配置。
- 首次启动仅创建空的初始管理员账号，不写入演示数据；正式使用前请修改默认口令并妥善保管 `secret.key`。
