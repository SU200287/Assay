import { findLinks, type LinkLine } from './terminal-links'

export type FoundFile = {
  path: string
  line?: number
  col?: number
  startLine: number
  startCol: number
  endLine: number
  endCol: number
}

// A path that already has a directory part (`src/a.ts`, `/repo/a.ts`, `C:\repo\a.ts`)……
const PATH_WITH_SEPARATOR = /(?:[A-Za-z]:[\\/]|\/|\.{1,2}[\\/]|[\w.@+~$-]+[\\/])[^\s"'<>|`]+/g
// ……or a bare filename that carries an explicit `:line[:col]`, which is unambiguous enough.
const BARE_WITH_LOCATION = /[\w.@+~$-]+\.[A-Za-z0-9]{1,8}:\d+(?::\d+)?/g

const TRAILING = new Set(['.', ',', ';', '!', '?', ')', ']', '}'])

function trimPath(value: string): string {
  let end = value.length
  while (end > 0 && TRAILING.has(value[end - 1]!)) end--
  return value.slice(0, end)
}

/** 绝对路径原样返回；相对路径按终端启动目录拼成绝对路径，并折叠 . 和 ..。 */
export function resolveTerminalPath(cwd: string, value: string): string {
  if (/^(?:[A-Za-z]:[\\/]|\\\\|\/)/.test(value) || !cwd) return value
  const separator = cwd.includes('\\') ? '\\' : '/'
  const base = cwd.replace(/[\\/]+$/, '')
  const joined = `${base}${separator}${value}`
  const prefix = /^([A-Za-z]:)[\\/]/.exec(joined)?.[1]
  const parts = joined.split(/[\\/]+/)
  const output: string[] = []
  for (const part of parts) {
    if (!part || part === '.') continue
    if (part === '..') {
      if (output.length && output[output.length - 1] !== '..') output.pop()
      else output.push(part)
      continue
    }
    output.push(part)
  }
  if (joined.startsWith('\\\\')) return `\\\\${output.join(separator)}`
  return prefix ? `${prefix}${separator}${output.slice(1).join(separator)}` : `${separator}${output.join(separator)}`
}

function where(index: number, starts: number[]): { line: number; col: number } {
  let line = starts.length - 1
  while (line > 0 && starts[line]! > index) line--
  return { line, col: index - starts[line]! }
}

/**
 * 终端文本里的文件路径。`lines` 是终端标成同一段（换行续行）的若干行；
 * 和 URL 一样先拼起来再找，长路径跨行也能整段点击。
 */
export function findFileLinks(lines: readonly LinkLine[]): FoundFile[] {
  if (!lines.length) return []
  const joined = lines.map((line) => line.text).join('')
  const starts: number[] = []
  let offset = 0
  for (const line of lines) {
    starts.push(offset)
    offset += line.text.length
  }

  const urlRanges = findLinks(lines).map((link) => ({
    start: starts[link.startLine]! + link.startCol,
    end: starts[link.endLine]! + link.endCol
  }))
  const found: FoundFile[] = []
  const used: { start: number; end: number }[] = []
  const push = (raw: string, index: number) => {
    // 链接范围只到路径/行号为止；句末标点不划进链接。
    const clean = trimPath(raw)
    let value = clean
    let line: number | undefined
    let col: number | undefined
    const location = /:(\d+)(?::(\d+))?$/.exec(value)
    if (location) {
      line = Number(location[1])
      col = location[2] !== undefined ? Number(location[2]) : undefined
      value = trimPath(value.slice(0, location.index))
    }
    if (value.length < 2) return
    const absolute = /^(?:[A-Za-z]:[\\/]|\\\\|\/)/.test(value)
    // 相对路径只在像文件（带扩展名）时加链接，避免把 and/or、路径参数之类都标成文件。
    if (!absolute && !/\.[A-Za-z0-9]{1,8}$/.test(value)) return
    if (urlRanges.some((range) => index < range.end && index + clean.length > range.start)) return
    if (used.some((range) => index < range.end && index + clean.length > range.start)) return
    used.push({ start: index, end: index + clean.length })
    const start = where(index, starts)
    const end = where(index + clean.length - 1, starts)
    found.push({
      path: value,
      ...(line !== undefined ? { line } : {}),
      ...(col !== undefined ? { col } : {}),
      startLine: start.line,
      startCol: start.col,
      endLine: end.line,
      endCol: end.col + 1
    })
  }

  for (const match of joined.matchAll(PATH_WITH_SEPARATOR)) {
    push(match[0], match.index)
  }
  for (const match of joined.matchAll(BARE_WITH_LOCATION)) {
    push(match[0], match.index)
  }
  return found
}
