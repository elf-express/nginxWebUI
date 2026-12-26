// E-743 E2E 用的假 nginx：把這次的參數附加一行到 tests/e2e/test-data/e599-nginx-calls.log，再固定回報校驗成功。
// 用來證明「nginx 有沒有被執行」；不看參數內容，所以 -V、-t、-s 都一樣回成功
const fs = require('fs');
const path = require('path');

const args = process.argv.slice(2);
fs.appendFileSync(path.join(__dirname, '..', '..', 'test-data', 'e599-nginx-calls.log'), args.join(' ') + '\n');

const conf = args[args.indexOf('-c') + 1];
console.log(`nginx: the configuration file ${conf} syntax is ok`);
console.log(`nginx: configuration file ${conf} test is successful`);
