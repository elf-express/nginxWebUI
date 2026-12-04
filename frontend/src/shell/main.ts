import { startAdminShell } from './bootstrap'

// 外框入口只管自己的載入鏈：失敗時回退成舊版 header／選單，不碰頁面本身的 Vue 入口與 window.__spaBooted
void startAdminShell()
