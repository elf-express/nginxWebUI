import { fileURLToPath, URL } from 'node:url'
import { defineConfig, type Plugin } from 'vite'
import vue from '@vitejs/plugin-vue'

/**
 * 非入口 chunk 不可 import 入口檔：頁面以 <入口>.js?v=版本 載入，chunk 內的 ../<入口>.js 不帶 query，
 * 瀏覽器會當成另一個模組再下載、再執行一次。違反時讓 build 失敗。
 */
function noEntryImports(): Plugin {
  return {
    name: 'no-entry-imports',
    apply: 'build',
    generateBundle(_options, bundle) {
      const chunks = Object.values(bundle).filter((item) => item.type === 'chunk')
      const entries = new Set(chunks.filter((chunk) => chunk.isEntry).map((chunk) => chunk.fileName))
      for (const chunk of chunks) {
        if (chunk.isEntry) continue
        const bad = [...chunk.imports, ...chunk.dynamicImports].filter((file) => entries.has(file))
        if (bad.length) {
          this.error(`${chunk.fileName} imports entry ${bad.join(', ')}`)
        }
      }
    },
  }
}

// 產物直接寫進 Maven 的 target/classes，jar 以 /js/spa/* 提供。
// 入口與 CSS 檔名固定（Freemarker 以 ?v=版本 做快取失效），共用 chunk 與其他資產帶 hash。
export default defineConfig({
  plugins: [vue(), noEntryImports()],
  base: './',
  build: {
    outDir: fileURLToPath(new URL('../target/classes/static/js/spa', import.meta.url)),
    emptyOutDir: true,
    rollupOptions: {
      input: {
        export: fileURLToPath(new URL('./src/pages/export/main.ts', import.meta.url)),
        operateLog: fileURLToPath(new URL('./src/pages/operateLog/main.ts', import.meta.url)),
        conf: fileURLToPath(new URL('./src/pages/conf/main.ts', import.meta.url)),
        log: fileURLToPath(new URL('./src/pages/log/main.ts', import.meta.url)),
        sso: fileURLToPath(new URL('./src/pages/sso/main.ts', import.meta.url)),
        admin: fileURLToPath(new URL('./src/pages/admin/main.ts', import.meta.url)),
        remote: fileURLToPath(new URL('./src/pages/remote/main.ts', import.meta.url)),
        basic: fileURLToPath(new URL('./src/pages/basic/main.ts', import.meta.url)),
        crowdsecGuard: fileURLToPath(new URL('./src/pages/crowdsecGuard/main.ts', import.meta.url)),
        dashboard: fileURLToPath(new URL('./src/pages/dashboard/main.ts', import.meta.url)),
        monitor: fileURLToPath(new URL('./src/pages/monitor/main.ts', import.meta.url)),
        logTail: fileURLToPath(new URL('./src/pages/logTail/main.ts', import.meta.url)),
        template: fileURLToPath(new URL('./src/pages/template/main.ts', import.meta.url)),
        siteResource: fileURLToPath(new URL('./src/pages/siteResource/main.ts', import.meta.url)),
        server: fileURLToPath(new URL('./src/pages/server/main.ts', import.meta.url)),
        upstream: fileURLToPath(new URL('./src/pages/upstream/main.ts', import.meta.url)),
        stream: fileURLToPath(new URL('./src/pages/stream/main.ts', import.meta.url)),
        http: fileURLToPath(new URL('./src/pages/http/main.ts', import.meta.url)),
        protectionCert: fileURLToPath(new URL('./src/pages/protectionCert/main.ts', import.meta.url)),
        adminShell: fileURLToPath(new URL('./src/shell/main.ts', import.meta.url)),
      },
      output: {
        entryFileNames: '[name].js',
        chunkFileNames: 'chunks/[name]-[hash].js',
        assetFileNames: (asset) => {
          if (asset.names.includes('LogTailPage.css')) return 'logTail[extname]'
          if (asset.names.includes('DashboardPage.css')) return 'dashboard[extname]'
          return asset.names.some((name) => name.endsWith('.css')) ? '[name][extname]' : '[name]-[hash][extname]'
        },
        // echarts／zrender 拆成獨立 chunk：各頁共用圖表函式庫，避免 chunk 回頭 import 入口
        manualChunks: (id) => (/[\\/]node_modules[\\/](echarts|zrender)[\\/]/.test(id) ? 'echarts' : undefined),
      },
    },
  },
})
