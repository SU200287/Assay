// 会话里可点击的文件引用：一个路径，以及打开后要定位到的 1-based 行、列。
// path 总是屏幕/磁盘上的真实路径，line/col 只是跳转提示，不参与 RPC 参数。
export type FileTarget = { path: string; line?: number; col?: number }

// 只把绝对路径当作文件：Windows 盘符或 POSIX 根目录，且带扩展名。
// 与旧实现的 isFilePath 保持一致，额外接受末尾的 `:line[:col]`。
export function isFilePath(text: string): boolean {
  const value = text.trim()
  if (!value || /\s/.test(value)) return false
  if (!/^(?:[A-Za-z]:[\\/]|\/(?:[\w.-]+\/)+)/.test(value)) return false
  return /\.[A-Za-z0-9]{1,8}$/.test(value)
}

function positiveInteger(value: string | undefined): number | undefined {
  if (value === undefined) return undefined
  const number = Number(value)
  return Number.isInteger(number) && number > 0 ? number : undefined
}

/**
 * 解析 Markdown/FileLink 里的 `path:line[:col]`。
 *
 * 先按末尾的行列后缀切分，再校验剩下的部分确实是绝对文件路径；这样
 * `C:\repo\a.ts` 的盘符冒号不会被误当成行号，`a.ts:12` 这种相对路径也
 * 不会被当成文件。返回 null 表示这段文本不该变成文件链接。
 */
export function parseFileTarget(text: string): FileTarget | null {
  const value = text.trim()
  if (!value) return null
  const located = /^(.*?):(\d+)(?::(\d+))?$/.exec(value)
  if (located?.[1] !== undefined) {
    const path = located[1]
    if (!isFilePath(path)) return null
    const line = positiveInteger(located[2])
    if (line === undefined) return null
    const col = positiveInteger(located[3])
    return located[3] !== undefined && col === undefined
      ? null
      : { path, line, ...(col !== undefined ? { col } : {}) }
  }
  return isFilePath(value) ? { path: value } : null
}

export function isFileTarget(text: string): boolean {
  return parseFileTarget(text) !== null
}

// 文件文本里第 line 行（1-based）的起始字符偏移；越界时截到文本末尾。
// 供 textarea 精确设置光标，也供预览里用 Range 找到该行的位置。
export function lineStartOffset(text: string, line: number): number {
  const target = Math.max(1, Math.floor(line))
  let offset = 0
  for (let current = 1; current < target; current++) {
    const next = text.indexOf('\n', offset)
    if (next < 0) return text.length
    offset = next + 1
  }
  return Math.min(offset, text.length)
}

// 在已渲染的文本节点里定位字符偏移。代码高亮会把一行拆成多个 span，
// TreeWalker 仍能按文本顺序还原偏移；找不到时返回 null，由调用方降级。
export function rangeAtTextOffset(root: Node, offset: number): Range | null {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  let remaining = Math.max(0, offset)
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const value = node.nodeValue ?? ''
    if (remaining <= value.length) {
      const range = document.createRange()
      range.setStart(node, remaining)
      range.collapse(true)
      return range
    }
    remaining -= value.length
  }
  return null
}

// 把预览滚动到目标行：优先用 Range 命中真实行高，Markdown 渲染后行号与源码
// 不再一一对应时退回按行数比例估算。两种方式都只滚动，不修改文本。
export function scrollToLineInElement(
  container: HTMLElement,
  text: string,
  line: number,
  col = 1
): void {
  const offset = lineStartOffset(text, line) + Math.max(0, col - 1)
  const range = rangeAtTextOffset(container, offset)
  const rect = range?.getBoundingClientRect()
  if (rect && (rect.height > 0 || rect.top > 0)) {
    const box = container.getBoundingClientRect()
    const top = container.scrollTop + rect.top - box.top
    container.scrollTop = Math.max(0, top - container.clientHeight / 2)
    return
  }
  const total = Math.max(1, text.split('\n').length)
  const ratio = Math.min(1, Math.max(0, (line - 1) / total))
  container.scrollTop = Math.max(0, ratio * (container.scrollHeight - container.clientHeight))
}

// textarea 里按行定位：把光标放到目标行并聚焦，浏览器会同步把插入点滚进视野。
export function focusTextareaLine(
  textarea: HTMLTextAreaElement,
  text: string,
  line: number,
  col = 1
): void {
  const start = lineStartOffset(text, line) + Math.max(0, col - 1)
  const end = Math.min(text.length, start + 1)
  textarea.focus()
  textarea.setSelectionRange(start, end)
}
