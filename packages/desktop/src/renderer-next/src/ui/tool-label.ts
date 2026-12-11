import type { IconName } from './Icon'

const labels: Record<string, string> = {
  bash: '命令',
  commandexecution: '命令',
  monitor: '监控',
  read: '读取',
  imageview: '查看图片',
  write: '写入',
  edit: '编辑',
  multiedit: '编辑',
  notebookedit: '编辑笔记本',
  filechange: '修改文件',
  apply_patch: '修改',
  mcptoolcall: 'MCP 工具',
  grep: '搜索',
  glob: '查找文件',
  webfetch: '读取网页',
  websearch: '搜索网页',
  task: '子 Agent',
  agent: '子 Agent',
  spawnagent: '子 Agent',
  todowrite: '待办',
  exitplanmode: '规划',
  ls: '列目录',
  fetch: '读取网页',
  delete: '删除文件',
  move: '移动文件',
  think: '思考'
}

const icons: Record<string, IconName> = {
  read: 'file',
  imageview: 'image',
  bash: 'terminal',
  commandexecution: 'terminal',
  monitor: 'terminal',
  shell: 'terminal',
  grep: 'search',
  glob: 'search',
  webfetch: 'globe',
  websearch: 'globe',
  fetch: 'globe',
  edit: 'pencil',
  write: 'pencil',
  multiedit: 'pencil',
  notebookedit: 'pencil',
  filechange: 'pencil',
  apply_patch: 'pencil',
  delete: 'pencil',
  move: 'pencil',
  task: 'users',
  agent: 'users',
  spawnagent: 'users',
  todowrite: 'list',
  exitplanmode: 'list',
  ls: 'folder',
  think: 'spark'
}

function baseName(name: string): string {
  return name.replace(/^mcp__[^_]+__/, '').replace(/^antumi[._]/, '')
}

type ToolDisplay = { name: string; server: string | null }

function displayLabel(display?: ToolDisplay | null): string | null {
  if (!display?.name) return null
  return display.server ? `${display.server} · ${display.name}` : display.name
}

export function toolLabel(name: string, display?: ToolDisplay | null): string {
  const base = baseName(name)
  if (/^browser[._]/.test(base)) return '浏览器'
  if (/^env[._]/.test(base)) return '项目'
  const key = base.split(/[._]/)[0]?.toLowerCase() ?? base
  return labels[key] ?? displayLabel(display) ?? base.replaceAll('_', ' ')
}

export function toolIcon(name: string, display?: ToolDisplay | null): IconName {
  const base = baseName(name)
  if (/^browser[._]/.test(base)) return 'globe'
  if (/^env[._]/.test(base)) return 'folder'
  if (display?.server) return 'gear'
  const key = base.split(/[._]/)[0]?.toLowerCase() ?? base
  return icons[key] ?? 'spark'
}

export function toolStatusLabel(status: string): string {
  if (status === 'running') return '运行中'
  if (status === 'failed') return '失败'
  if (status === 'denied') return '拒绝'
  if (status === 'interrupted') return '中断'
  return ''
}
