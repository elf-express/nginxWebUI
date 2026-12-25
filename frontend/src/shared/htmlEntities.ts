// 後端用 hutool HtmlUtil.escape 跳脫指令與 nginx 輸出，只會產生這六種實體。
// 不用 innerHTML／DOMParser：輸出不可被當成標籤解析；&amp; 最後取代，確保只還原一層。
export function decodeEntities(text: string): string {
  return text
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#039;/g, "'")
    .replace(/&nbsp;/g, '\u00a0')
    .replace(/&amp;/g, '&')
}
