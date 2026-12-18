import type { ConfPaths } from './types'

export type CmdType = 'cmdStart' | 'cmdStop'
export interface CmdOption { id: string; cmd: string; label: string }

export function cmdOptions(type: CmdType, paths: ConfPaths): CmdOption[] {
  const stop = type === 'cmdStop'
  const id = stop ? 'stopNormal' : 'startNormal'
  const dir = paths.nginxDir ? ' -p ' + paths.nginxDir : ''
  const label = paths.nginxExe + (stop ? ' -s stop' : ' -c ' + paths.nginxPath) + dir
  const commands = stop
    ? ['pkill nginx', 'taskkill /f /im nginx.exe', 'systemctl stop nginx', 'service nginx stop', 'net stop nginx']
    : ['systemctl start nginx', 'service nginx start', 'net start nginx']
  return [{ id, cmd: id, label }, ...commands.map(cmd => ({ id: cmd, cmd, label: cmd }))]
}

export function pickDefault(options: CmdOption[], last?: string): string {
  return (options.find(option => option.id === last || option.label === last) ?? options[0]).id
}
