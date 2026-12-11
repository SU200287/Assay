import { lineHash } from '@antumi/protocol'

// 统一 diff 的一行。tone 为空表示 hunk 内的上下文行，add/del 是改动行，
// hunk 是 @@ 分段头，meta 是文件头、diff 元信息或 “\ No newline” 等不可批注的行。
export type ReviewTone = '' | 'add' | 'del' | 'hunk' | 'meta'
export type ReviewLine = {
  text: string
  content: string
  hash: string
  oldNo: number | null
  newNo: number | null
  tone: ReviewTone
}

// 批注属于 diff 的哪一侧：旧文件（删除行）或新文件（增行/上下文行）。
export type ReviewSide = 'old' | 'new'

// 批注锚点：侧别、行号和创建时的代码文本。
// 不存数组下标，diff 刷新、行号平移后仍能按内容重新定位；找不到时宁可显示为
// 未定位，也不把意见挂到另一行上。
export type ReviewAnchor = { side: ReviewSide; line: number; text: string }

// 行级评审意见。text 是用户写的意见；resolved 只影响列表折叠。
export type ReviewNote = { id: string; anchor: ReviewAnchor; text: string; resolved: boolean }

type HunkHeader = {
  oldStart: number
  oldCount: number
  newStart: number
  newCount: number
}

function hunkHeaderOf(line: string): HunkHeader | null {
  const match = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line)
  if (!match?.[1] || !match[3]) return null
  return {
    oldStart: Number(match[1]),
    oldCount: match[2] === undefined ? 1 : Number(match[2]),
    newStart: Number(match[3]),
    newCount: match[4] === undefined ? 1 : Number(match[4])
  }
}

/**
 * 解析统一 diff：hunk 头重置新旧行号，增行只有新行号、删行只有旧行号。
 * 用 hunk 头里的行数判断段落何时结束，而不是见到下一行就猜，避免把
 * 文件头（diff --git / index / --- / +++）或 “\ No newline” 算成代码行，
 * 把后面的行号整体推偏。
 */
export function buildReviewLines(text: string): ReviewLine[] {
  let oldNo = 0
  let newNo = 0
  let oldLeft = 0
  let newLeft = 0
  let inHunk = false
  return text.split('\n').map((line) => {
    const header = hunkHeaderOf(line)
    if (header) {
      oldNo = header.oldStart - 1
      newNo = header.newStart - 1
      oldLeft = header.oldCount
      newLeft = header.newCount
      inHunk = true
      return { text: line, content: '', hash: '', oldNo: null, newNo: null, tone: 'hunk' }
    }
    if (line === '@@') {
      // 组合 diff 的裸 hunk 头：没有行号信息，后面的行只作为普通文本展示。
      inHunk = false
      oldLeft = 0
      newLeft = 0
      return { text: line, content: '', hash: '', oldNo: null, newNo: null, tone: 'hunk' }
    }
    if (inHunk) {
      if (line.startsWith('+') && newLeft > 0) {
        const content = line.slice(1)
        newLeft--
        if (newLeft === 0 && oldLeft === 0) inHunk = false
        return {
          text: line,
          content,
          // 只对可能显示的增行算哈希，供持久归属匹配；其他行不需要。
          hash: lineHash(content),
          oldNo: null,
          newNo: ++newNo,
          tone: 'add'
        }
      }
      if (line.startsWith('-') && oldLeft > 0) {
        oldLeft--
        if (newLeft === 0 && oldLeft === 0) inHunk = false
        return { text: line, content: line.slice(1), hash: '', oldNo: ++oldNo, newNo: null, tone: 'del' }
      }
      if ((line.startsWith(' ') || line === '') && oldLeft > 0 && newLeft > 0) {
        oldLeft--
        newLeft--
        if (newLeft === 0 && oldLeft === 0) inHunk = false
        return { text: line, content: line.slice(1), hash: '', oldNo: ++oldNo, newNo: ++newNo, tone: '' }
      }
      // hunk 内不占行数的标记行：换行提示、畸形行；不推进行号。
      return { text: line, content: line.slice(1), hash: '', oldNo: null, newNo: null, tone: 'meta' }
    }
    return { text: line, content: line, hash: '', oldNo: null, newNo: null, tone: 'meta' }
  })
}

export function lineNumberOnSide(line: ReviewLine, side: ReviewSide): number | null {
  return side === 'old' ? line.oldNo : line.newNo
}

// 点击某一行时默认锚到哪一侧：增行/上下文行用新行号，删除行用旧行号。
// 并排视图会明确传入左右侧，统一视图走这个默认值。
export function preferredSide(line: ReviewLine): ReviewSide {
  return line.newNo !== null ? 'new' : 'old'
}

// 行是否可批注：hunk 头和文件头没有代码，不接收意见。
export function anchorForLine(line: ReviewLine, side = preferredSide(line)): ReviewAnchor | null {
  if (line.tone === 'hunk' || line.tone === 'meta') return null
  const number = lineNumberOnSide(line, side)
  if (number === null) return null
  return { side, line: number, text: line.content }
}

export function sameAnchor(left: ReviewAnchor, right: ReviewAnchor): boolean {
  return left.side === right.side && left.line === right.line && left.text === right.text
}

/**
 * 把锚点重新定位到当前 diff 行：
 * 1. 侧别、行号、文本三者都一致时直接命中；
 * 2. 行号因刷新平移时，同一侧只有唯一一行文本相同才重新锚定；
 * 3. 文本出现多次或已不存在时返回 -1，调用方把它显示为未定位。
 * 任何情况下都不退回数组下标，避免把意见挂到错误的行。
 */
export function locateAnchor(lines: readonly ReviewLine[], anchor: ReviewAnchor): number {
  const exact = lines.findIndex(
    (line) =>
      line.tone !== 'hunk' &&
      line.tone !== 'meta' &&
      lineNumberOnSide(line, anchor.side) === anchor.line &&
      line.content === anchor.text
  )
  if (exact >= 0) return exact
  let found = -1
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]
    if (!line || line.tone === 'hunk' || line.tone === 'meta') continue
    if (line.content !== anchor.text) continue
    if (lineNumberOnSide(line, anchor.side) === null) continue
    // 文本相同但出现多次：无法判断用户说的是哪一处，保持未定位。
    if (found >= 0) return -1
    found = index
  }
  return found
}

// 已解决的意见折叠起来；引用和发送都只带上还没处理的意见。
export function pendingNotes(notes: readonly ReviewNote[]): ReviewNote[] {
  return notes.filter((note) => !note.resolved)
}

export function resolvedNotes(notes: readonly ReviewNote[]): ReviewNote[] {
  return notes.filter((note) => note.resolved)
}

/**
 * 一条意见在当前 diff 里的位置和代码。
 * 能重新定位时用当前行的行号，刷新后引用/发送仍指向正确位置；
 * 定位不到时退回创建锚点时的行号和文本，至少保留用户当时的上下文。
 */
export function reviewNoteContext(
  lines: readonly ReviewLine[],
  note: ReviewNote
): { lineNumber: number; code: string; lineIndex: number } {
  const lineIndex = locateAnchor(lines, note.anchor)
  const line = lineIndex >= 0 ? lines[lineIndex] : undefined
  return {
    lineNumber: line ? (lineNumberOnSide(line, note.anchor.side) ?? note.anchor.line) : note.anchor.line,
    code: line?.content.trim() || note.anchor.text.trim() || '空行',
    lineIndex
  }
}

// 引用到输入框：文件、行号、代码和意见在一段文本里，用户可继续补充后再发送。
export function formatReviewQuote(path: string, lines: readonly ReviewLine[], notes: readonly ReviewNote[]): string {
  return notes
    .map((note) => {
      const { lineNumber, code } = reviewNoteContext(lines, note)
      return `${path}:${lineNumber}\n${code}\n意见：${note.text}`
    })
    .join('\n\n')
}

// 直接发回 Agent：一次请求里带齐文件、行号、代码上下文和每条意见，Agent 不必再回看 diff。
export function formatReviewRequest(path: string, lines: readonly ReviewLine[], notes: readonly ReviewNote[]): string {
  return [
    '请处理以下 diff 评审意见，逐条修改并说明结果：',
    `文件：${path}`,
    ...notes.map((note) => {
      const { lineNumber, code } = reviewNoteContext(lines, note)
      return `\n第 ${lineNumber} 行（${code}）\n意见：${note.text}`
    })
  ].join('\n')
}
