// E-383 E2E 用的假 nginx：只支援 -t -c <file>。主檔或 conf.d/* 出現 ai_e2e_broken 就照 nginx 格式回報 unknown directive，否則回報成功
const fs = require('fs');
const path = require('path');

const args = process.argv.slice(2);
const conf = args[args.indexOf('-c') + 1];
const files = [conf];
const confd = path.join(path.dirname(conf), 'conf.d');
if (fs.existsSync(confd)) {
  for (const name of fs.readdirSync(confd).sort()) {
    const file = path.join(confd, name);
    if (fs.statSync(file).isFile()) files.push(file.replace(/[\\]/g, '/'));
  }
}
for (const file of files) {
  const lines = fs.readFileSync(file, 'utf8').split('\n');
  const index = lines.findIndex((line) => /^\s*ai_e2e_broken\b/.test(line));
  if (index >= 0) {
    console.log(`nginx: [emerg] unknown directive "ai_e2e_broken" in ${file}:${index + 1}`);
    console.log(`nginx: configuration file ${conf} test failed`);
    process.exit(1);
  }
}
console.log(`nginx: the configuration file ${conf} syntax is ok`);
console.log(`nginx: configuration file ${conf} test is successful`);
