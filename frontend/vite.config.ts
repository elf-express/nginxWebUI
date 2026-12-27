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

/**
 * 每頁只 <link> 自己的 <入口>.css，共用 chunk 的 CSS 另存成檔後沒有人載入。
 * 把列出的共用元件樣式併回用到它的入口 CSS；頁面自己沒有 CSS 時補一個 <入口>.css。
 * 找不到檔、或沒有入口用到它，代表共用方式變了：讓 build 失敗，不要默默少了樣式。
 */
function sharedComponentCss(files: string[]): Plugin {
  return {
    name: 'shared-component-css',
    apply: 'build',
    generateBundle(_options, bundle) {
      const uses = (name: string, file: string, seen = new Set<string>()): boolean => {
        const chunk = bundle[name]
        if (chunk?.type !== 'chunk' || seen.has(name)) return false
        seen.add(name)
        return !!chunk.viteMetadata?.importedCss.has(file) || chunk.imports.some((next) => uses(next, file, seen))
      }
      const entries = Object.values(bundle).filter((item) => item.type === 'chunk').filter((chunk) => chunk.isEntry)
      const extra = new Map<string, string>()
      for (const file of files) {
        const shared = bundle[file]
        if (shared?.type !== 'asset') this.error(`${file} not found: update the shared-component-css list`)
        const users = entries.filter((chunk) => uses(chunk.fileName, file))
        if (!users.length) this.error(`no entry uses ${file}: update the shared-component-css list`)
        for (const { name } of users) extra.set(name, `${extra.get(name) ?? ''}${shared.source}`)
      }
      for (const [name, css] of extra) {
        const own = bundle[`${name}.css`]
        if (own?.type === 'asset') own.source = `${css}${own.source}`
        else this.emitFile({ type: 'asset', fileName: `${name}.css`, source: css })
      }
    },
  }
}

// 產物直接寫進 Maven 的 target/classes，jar 以 /js/spa/* 提供。
// 入口與 CSS 檔名固定（Freemarker 以 ?v=版本 做快取失效），共用 chunk 與其他資產帶 hash。
export default defineConfig({
  plugins: [vue(), noEntryImports(), sharedComponentCss([
    'LanguageDialog.css', 'BlockEditorModal.css', 'PreviewModal.css', 'IconAction.css', 'DiffModal.css',
  ])],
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
        login: fileURLToPath(new URL('./src/pages/login/main.ts', import.meta.url)),
        noServer: fileURLToPath(new URL('./src/pages/noServer/main.ts', import.meta.url)),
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
