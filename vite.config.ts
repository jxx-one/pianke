import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

// 前端在 web/，产物直接进 dist/ 交给 Workers Static Assets。
// 两个入口：index.html（应用）、share.html（公开分享页）。
export default defineConfig({
  root: 'web',
  build: {
    outDir: '../dist',
    emptyOutDir: true,
    target: 'es2022',
    rollupOptions: {
      input: {
        main: fileURLToPath(new URL('./web/index.html', import.meta.url)),
        share: fileURLToPath(new URL('./web/share.html', import.meta.url)),
      },
    },
  },
  server: {
    port: 5173,
    strictPort: true,
    // 开发时前端由 Vite 提供 HMR，/api 转发给本地 wrangler dev（端口 8787）。
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:8787',
        changeOrigin: true,
      },
    },
  },
});
