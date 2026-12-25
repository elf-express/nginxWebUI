// E-633 E2E 用的假 nginx：不看參數，固定輸出一行含標籤的錯誤後以 1 結束
console.log('nginx: [emerg] unknown directive "foo" <img src=x onerror=window.__x=1>');
process.exit(1);
