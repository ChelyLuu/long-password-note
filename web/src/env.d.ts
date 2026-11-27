/// <reference types="vite/client" />

// 由 web/vite.config.ts 在构建期从飞牛包 manifest 注入的发行元数据
declare const __LPN_VERSION__: string;
declare const __LPN_UPDATED_AT__: string;
declare const __LPN_CHANGELOG__: string;

declare module '*.vue' {
  import type { DefineComponent } from 'vue';
  const component: DefineComponent<Record<string, unknown>, Record<string, unknown>, any>;
  export default component;
}
