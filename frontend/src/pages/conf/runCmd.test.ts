import { describe, expect, it } from 'vitest';
import { cmdOptions, pickDefault } from './runCmd';

const paths = { nginxExe: '/bin/nginx', nginxDir: '/srv', nginxPath: '/etc/nginx.conf' };
describe('run commands', () => {
  it('stop options order', () => {
    expect(cmdOptions('cmdStop', paths).map(option => option.cmd)).toEqual([
      'stopNormal', 'pkill nginx', 'taskkill /f /im nginx.exe', 'systemctl stop nginx',
      'service nginx stop', 'net stop nginx',
    ]);
  });
  it('start options order', () => {
    expect(cmdOptions('cmdStart', paths).map(option => option.cmd)).toEqual([
      'startNormal', 'systemctl start nginx', 'service nginx start', 'net start nginx',
    ]);
  });
  it('normal labels from paths', () => {
    for (const nginxDir of ['', '/srv']) {
      const p = { ...paths, nginxDir };
      const suffix = nginxDir ? ' -p /srv' : '';
      expect(cmdOptions('cmdStart', p)[0].label).toBe('/bin/nginx -c /etc/nginx.conf' + suffix);
      expect(cmdOptions('cmdStop', p)[0].label).toBe('/bin/nginx -s stop' + suffix);
    }
  });
  it('pick last option text', () => {
    expect(pickDefault(cmdOptions('cmdStop', paths), 'systemctl stop nginx')).toBe('systemctl stop nginx');
  });
  it('pick normal id', () => {
    expect(pickDefault(cmdOptions('cmdStart', paths), 'startNormal')).toBe('startNormal');
  });
  it('unknown last picks normal', () => {
    expect(pickDefault(cmdOptions('cmdStop', paths), 'unrecognized')).toBe('stopNormal');
  });
});
