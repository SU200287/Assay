import { parseFileTarget } from './file-target'
import type { ReviewFocus } from './ReviewGuide'

// `assay:open-diff` 的目标：仓库、文件，以及可选的行列定位。
// side 决定定位到 Diff 的新增侧还是删除侧；文件级打开没有 line，保持原有行为。
export type OpenDiffTarget = {
  file: string
  project?: string
  line?: number
  col?: number
  side: 'new' | 'old'
}

function positiveInteger(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : undefined
}

function nonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0
}

// 事件里的 file 既可能是纯路径，也可能直接带 `:line[:col]`。
// 绝对路径先交给 parseFileTarget（它会避开 Windows 盘符冒号）；相对路径再按末尾数字后缀切分。
function splitFileLocation(raw: string): { file: string; line?: number; col?: number } {
  const absolute = parseFileTarget(raw)
  if (absolute) {
    return {
      file: absolute.path,
      ...(absolute.line !== undefined ? { line: absolute.line } : {}),
      ...(absolute.col !== undefined ? { col: absolute.col } : {})
    }
  }
  const located = /^(.*?):(\d+)(?::(\d+))?$/.exec(raw)
  if (located?.[1]) {
    const line = positiveInteger(Number(located[2]))
    const col = positiveInteger(Number(located[3]))
    if (line !== undefined && (located[3] === undefined || col !== undefined)) {
      return { file: located[1], line, ...(col !== undefined ? { col } : {}) }
    }
  }
  return { file: raw }
}

// 解析 `assay:open-diff` 的 detail。project 可选：调用方没给时由 RealDock 按当前会话推断。
export function parseOpenDiffDetail(detail: unknown): OpenDiffTarget | null {
  if (typeof detail !== 'object' || detail === null || !('file' in detail)) return null
  const rawFile = detail.file
  if (!nonEmptyString(rawFile)) return null
  const located = splitFileLocation(rawFile)
  const line = positiveInteger('line' in detail ? detail.line : undefined) ?? located.line
  const col = positiveInteger('col' in detail ? detail.col : undefined) ?? located.col
  const side = 'side' in detail && detail.side === 'old' ? 'old' : 'new'
  const project = 'project' in detail && nonEmptyString(detail.project) ? detail.project : undefined
  return {
    file: located.file,
    ...(project !== undefined ? { project } : {}),
    ...(line !== undefined ? { line } : {}),
    ...(col !== undefined ? { col } : {}),
    side
  }
}

// 事件目标转成 DiffView 的定位。没有行号时返回 null，表示只打开文件。
export function focusForOpenDiff(target: OpenDiffTarget): ReviewFocus | null {
  if (target.line === undefined) return null
  return target.side === 'old'
    ? { newNo: null, oldNo: target.line }
    : { newNo: target.line, oldNo: null }
}
