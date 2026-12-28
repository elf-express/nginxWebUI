import { post } from '../../shared/http'

/** 送出當下才讀，token 可能在頁面開啟後換過；與 shared/http.ts 同一個 cookie */
function csrfField(): { _csrf: string } {
  const match = document.cookie.match(/(?:^|;\s*)NWUI_CSRF=([^;]*)/)
  return { _csrf: match ? decodeURIComponent(match[1]) : '' }
}

/** session 回到本機模式；這個路徑由主控端處理，不轉發給節點 */
export function backToLocal(): Promise<unknown> {
  return post('/adminPage/remote/change', { id: 'local', ...csrfField() })
}

/** 登出；請求失敗也照樣離開到登入頁 */
export async function logout(navigate: (url: string) => void = url => { window.location.href = url }): Promise<void> {
  // 先清掉記住我，否則登入頁會再自動登入
  localStorage.removeItem('autoKey')
  localStorage.removeItem('time')
  try {
    await post('/adminPage/login/loginOut', csrfField())
  } catch { /* 成功時回應是登入頁的 HTML，post 一定會丟錯；連線失敗也不擋使用者離開 */ }
  navigate('/adminPage/login')
}
