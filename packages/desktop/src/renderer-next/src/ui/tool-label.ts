import type { IconName } from './Icon'

const labels: Record<string, string> = {
  read: '读取',
  bash: '命令',
  shell: '命令',
  grep: '搜索',
  glob: '查找',
  edit: '编辑',
  write: '写入',
  multiedit: '编辑',
  apply_patch: '修改',
  task: '子任务',
  agent: '子任务',
  webfetch: '网页',
  websearch: '搜索网页',
  todo: '待办',
  ls: '列目录',
  exitplanmode: '规划',
  notebookedit: '笔记本'
}

const icons: Record<string, IconName> = {
  read: 'file',
  bash: 'terminal',
  shell: 'terminal',
  grep: 'search',
  glob: 'search',
  edit: 'file',
  write: 'file',
  multiedit: 'file',
  apply_patch: 'file',
  task: 'users',
  agent: 'users',
  webfetch: 'globe',
  websearch: 'globe',
  ls: 'folder',
  exitplanmode: 'spark',
  notebookedit: 'file'
}

function baseName(name: string): string {
  return name.replace(/^mcp__[^_]+__/, '').replace(/^antumi[._]/, '')
}

export function toolLabel(name: string): string {
  const base = baseName(name)
  if (/^browser[._]/.test(base)) return '浏览器'
  if (/^env[._]/.test(base)) return '项目'
  const key = base.split(/[._]/)[0]?.toLowerCase() ?? base
  return labels[key] ?? base.replaceAll('_', ' ')
}

export function toolIcon(name: string): IconName {
  const base = baseName(name)
  if (/^browser[._]/.test(base)) return 'globe'
  if (/^env[._]/.test(base)) return 'folder'
  const key = base.split(/[._]/)[0]?.toLowerCase() ?? base
  return icons[key] ?? 'spark'
}

export function toolStatusLabel(status: string): string {
  if (status === 'running') return '运行中'
  if (status === 'failed') return '失败'
  if (status === 'denied') return '拒绝'
  if (status === 'interrupted') return '中断'
  return '完成'
}
