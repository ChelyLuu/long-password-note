import type { CapacitorConfig } from '@capacitor/cli';

// 方案 A（默认）：把前端打包进 App，通过 VITE_DEFAULT_SERVER 指向自建服务地址。
// 构建示例： VITE_DEFAULT_SERVER=https://nas.example.com:8787 npm run sync
//
// 方案 B：不打包前端，直接加载 NAS 上的完整页面（改服务端即刻生效）：
//   server: { url: 'https://nas.example.com:8787', cleartext: true }
const config: CapacitorConfig = {
  appId: 'com.long.passwordnote',
  appName: '龙密记',
  webDir: '../../web/dist',
  server: {
    androidScheme: 'https'
  },
  plugins: {
    SplashScreen: { launchShowDuration: 0 }
  }
};

export default config;
