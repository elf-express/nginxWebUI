import { fileURLToPath, URL } from 'node:url'
import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'

// 產物直接寫進 Maven 的 target/classes，jar 以 /js/spa/* 提供。
// 入口檔名固定（Freemarker 以 ?v=版本 做快取失效），共用 chunk 帶 hash。
export default defineConfig({
  plugins: [vue()],
  base: './',
  build: {
    outDir: fileURLToPath(new URL('../target/classes/static/js/spa', import.meta.url)),
    emptyOutDir: true,
    rollupOptions: {
      input: {
        basic: fileURLToPath(new URL('./src/pages/basic/main.ts', import.meta.url)),
        crowdsecGuard: fileURLToPath(new URL('./src/pages/crowdsecGuard/main.ts', import.meta.url)),
        dashboard: fileURLToPath(new URL('./src/pages/dashboard/main.ts', import.meta.url)),
        logTail: fileURLToPath(new URL('./src/pages/logTail/main.ts', import.meta.url)),
      },
      output: {
        entryFileNames: '[name].js',
        chunkFileNames: 'chunks/[name]-[hash].js',
        assetFileNames: (asset) => asset.names.includes('LogTailPage.css') ? 'logTail[extname]' : '[name][extname]',
      },
    },
  },
})
