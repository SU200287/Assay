import type { ReviewLine } from './diff-review'

// 并排 diff 的一个格子：diff 行本身，以及它在统一视图里的下标。
// 下标保持和统一视图一致，点击批注、查找定位都走同一个行标识。
export type SplitCell = { index: number; line: ReviewLine }

// 并排视图的一行：占满两栏的分隔行（文件头、hunk 头），或者左右两个格子。
// 上下文行左右共用同一个格子；删行只在左、增行只在右，另一侧留空。
export type SplitRow =
  | { kind: 'full'; cell: SplitCell }
  | { kind: 'pair'; left: SplitCell | null; right: SplitCell | null }

/**
 * 按旧版 split-diff 的配对规则把统一 diff 折成并排行：
 * 连续的删行和增行按位置一一相对，多出的一侧对空白；只有删或只有增的
 * 段落同样并排显示，不会把整段硬塞回统一布局。
 *
 * 文件头和 hunk 头（tone 为 meta/hunk）横跨两栏；hunk 内的上下文行
 * 左右共用同一格，删除行在左、增行在右。
 */
export function splitReviewRows(lines: readonly ReviewLine[]): SplitRow[] {
  const result: SplitRow[] = []
  let removed: SplitCell[] = []
  let added: SplitCell[] = []

  const flush = () => {
    const height = Math.max(removed.length, added.length)
    for (let at = 0; at < height; at++) {
      result.push({ kind: 'pair', left: removed[at] ?? null, right: added[at] ?? null })
    }
    removed = []
    added = []
  }

  lines.forEach((line, index) => {
    const cell: SplitCell = { index, line }
    if (line.tone === 'del') {
      // 增行之后又出现删行，说明是新的改动段，先结算上一段。
      if (added.length > 0) flush()
      removed.push(cell)
      return
    }
    if (line.tone === 'add') {
      added.push(cell)
      return
    }
    flush()
    result.push(line.tone === '' ? { kind: 'pair', left: cell, right: cell } : { kind: 'full', cell })
  })
  flush()
  return result
}
