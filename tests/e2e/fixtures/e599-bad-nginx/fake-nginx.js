// E-635 E2E 用的假 nginx：只支援 -t -c <file>。主檔或 conf.d/ 的一般檔案含 BAD（分大小寫）就回報失敗，否則回報成功
const fs = require('fs');
const path = require('path');

const args = process.argv.slice(2);
const conf = args[args.indexOf('-c') + 1];
const files = [conf];
const confd = path.join(path.dirname(conf), 'conf.d');
if (fs.existsSync(confd)) {
  for (const name of fs.readdirSync(confd).sort()) {
    const file = path.join(confd, name);
    if (fs.statSync(file).isFile()) files.push(file);
  }
}
if (files.some((file) => fs.readFileSync(file, 'utf8').includes('BAD'))) {
  console.log('nginx: [emerg] <b>bad</b>');
  console.log(`nginx: configuration file ${conf} test failed`);
  process.exit(1);
}
console.log(`nginx: the configuration file ${conf} syntax is ok`);
console.log(`nginx: configuration file ${conf} test is successful`);
