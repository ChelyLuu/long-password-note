// 自建升级通道：从 GitHub Raw 读取 release.json → 版本比较 → 下载 → 调 shell.open 打开安装器
// 仅在 Tauri (desktop) 环境下工作；Web/Harmony/H5 静默跳过（各自有 App Store / 手动下载路径）。

import { clientVersion } from './state';

// release.json 的发布路径：仓库根目录，每次 tag 后 commit 更新。
const RELEASE_JSON_URL =
  'https://raw.githubusercontent.com/ChelyLuu/long-password-note/main/release.json';

// 版本比较：返回 a - b 的语义（负数 a 旧，正数 a 新，0 相同）
export function compareSemver(a: string, b: string): number {
  const pa = a.replace(/^v/, '').split('.').map(x => parseInt(x, 10) || 0);
  const pb = b.replace(/^v/, '').split('.').map(x => parseInt(x, 10) || 0);
  for (let i = 0; i < 3; i++) {
    const da = pa[i] ?? 0, db = pb[i] ?? 0;
    if (da !== db) return da - db;
  }
  const sa = a.split('-')[1] ?? '', sb = b.split('-')[1] ?? '';
  if (sa && !sb) return -1;
  if (!sa && sb) return 1;
  return 0;
}

// release.json 的结构（与根目录模板一致）
export interface ReleaseManifest {
  version: string;
  notes: string;
  pub_date: string;
  min_app_version?: string;
  downloads: {
    'windows-x64-setup'?: string;
    'windows-x64-msi'?: string;
    'portable'?: string;
    'harmony-app'?: string;
    'fnos-fpk'?: string;
  };
}

export interface UpdateInfo {
  manifest: ReleaseManifest;
  latest: string;
  current: string;
  isNewer: boolean;
  isForced: boolean;
  downloadUrl?: string;
  downloadKey?: keyof ReleaseManifest['downloads'];
}

// 取当前客户端是否 Tauri 环境
export function isTauri(): boolean {
  return typeof window !== 'undefined' && '__TAURI__' in window;
}

// 拉 manifest，选好目标下载地址
export async function checkUpdate(): Promise<UpdateInfo> {
  const resp = await fetch(RELEASE_JSON_URL, { cache: 'no-store' });
  if (!resp.ok) throw new Error(`拉取 release.json 失败 (HTTP ${resp.status})`);
  const manifest = (await resp.json()) as ReleaseManifest;
  const current = clientVersion.replace(/^v/, '');
  const latest = manifest.version.replace(/^v/, '');
  const isNewer = compareSemver(latest, current) > 0;
  const min = manifest.min_app_version?.replace(/^v/, '');
  const isForced = !!(min && compareSemver(current, min) < 0);

  let downloadKey: keyof ReleaseManifest['downloads'] | undefined;
  let downloadUrl: string | undefined;
  for (const k of ['windows-x64-setup', 'windows-x64-msi', 'portable'] as const) {
    const u = manifest.downloads[k];
    if (u) { downloadKey = k; downloadUrl = u; break; }
  }

  return { manifest, latest, current, isNewer, isForced, downloadUrl, downloadKey };
}

// 下载到临时目录并调起安装器
// 用 Tauri 的 fs 插件（writeFile）+ shell 插件（open），权限已在 capabilities 里声明。
export async function downloadAndInstall(
  info: UpdateInfo,
  onProgress?: (pct: number, bytes: number, total: number) => void,
): Promise<void> {
  if (!info.downloadUrl) throw new Error('没有可用的 Windows 下载地址');
  if (!isTauri()) throw new Error('仅桌面端支持自动升级');

  const [{ writeFile, BaseDirectory, getTempDir, join }, { open }] = await Promise.all([
    import('@tauri-apps/plugin-fs'),
    import('@tauri-apps/plugin-shell'),
  ]);

  const resp = await fetch(info.downloadUrl);
  if (!resp.ok) throw new Error(`下载失败 (HTTP ${resp.status})`);
  const total = Number(resp.headers.get('content-length') ?? 0);
  const reader = resp.body!.getReader();
  const chunks: Uint8Array[] = [];
  let received = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    received += value!.byteLength;
    chunks.push(value!);
    onProgress?.(total ? Math.round((received / total) * 100) : 0, received, total);
  }
  const blob = new Blob(chunks);
  const arr = new Uint8Array(await blob.arrayBuffer());

  // 算好完整绝对路径：Temp 目录 + 文件名
  const ext = info.downloadKey === 'windows-x64-msi' ? 'msi' : 'exe';
  const fileName = `lpn-update-${info.latest}.${ext}`;
  const tempDir = await getTempDir();
  const fullPath = await join(tempDir, fileName);

  // fs plugin 的 writeFile 接收完整路径 + 二进制
  await writeFile(fullPath, arr);

  // shell.open 打开完整路径（交互模式，用户确认安装；后续可加静默参数）
  await open(fullPath);
}
