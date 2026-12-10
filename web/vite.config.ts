import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';
import { fileURLToPath, URL } from 'node:url';
import fs from 'node:fs';
import path from 'node:path';

const root = path.dirname(fileURLToPath(import.meta.url));
const manifestPath = path.resolve(root, '../deploy/fnos/long-password-note/manifest');

// 构建期从飞牛包 manifest 提取发行元数据，注入前端全局常量：
// - 当前版本的版本号 / 更新内容（仅当前版本段）。
// - 更新时间取「构建时间戳」（vite 构建当刻），自动生成，无需手工维护。
// 这样 Web / 桌面端 / 移动端同一份产物一致显示本次发布说明。
function readReleaseMeta() {
  let version = '';
  let changelog = '';
  try {
    const text = fs.readFileSync(manifestPath, 'utf8');
    version = (text.match(/^version\s*=\s*(\S+)/m) || [])[1] || '';
    const all = (text.match(/^changelog\s*=(.*)/ms) || [])[1] || '';
    const esc = version.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    // 版本之间以「；」或「;」+ 版本号分隔；同一版本内部也用「；」断句，但后面不接版本号，故用前瞻精确截断
    const m = all.match(new RegExp(`(?:^|[；;]\\s*)${esc}\\s+([\\s\\S]*?)(?=\\s*[；;]\\s*\\d+\\.\\d+\\.\\d+\\s|$)`));
    changelog = m ? m[1].trim() : '';
  } catch { /* 解析失败时回退为空，前端用兜底文案 */ }
  return { version, changelog };
}

const release = readReleaseMeta();
// 构建时间戳：作为「更新时间」展示（UTC ISO，前端按本地时区格式化）
const buildTime = new Date().toISOString();

export default defineConfig({
  // 相对路径基址：同一份产物可挂在飞牛网关前缀（/app/long-password-note/）、
  // 独立端口（/）与 Tauri 桌面端下运行
  base: './',
  plugins: [vue()],
  define: {
    __LPN_VERSION__: JSON.stringify(release.version),
    __LPN_UPDATED_AT__: JSON.stringify(buildTime),
    __LPN_CHANGELOG__: JSON.stringify(release.changelog)
  },
  resolve: {
    alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) }
  },
  server: {
    port: 5173,
    host: true,
    proxy: {
      '/api': { target: process.env.AEGIS_API || 'http://127.0.0.1:8787', changeOrigin: true }
    }
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    target: 'es2020',
    chunkSizeWarningLimit: 1200,
    rollupOptions: {
      // Tauri 插件由 Rust 运行时注入，Web/Harmony/H5 包不需要打包它们
      external: [
        '@tauri-apps/plugin-fs',
        '@tauri-apps/plugin-shell',
        '@tauri-apps/plugin-dialog'
      ],
      output: {
        manualChunks: { vendor: ['vue'] }
      }
    }
  }
});
