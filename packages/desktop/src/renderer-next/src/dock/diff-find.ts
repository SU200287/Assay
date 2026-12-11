import type { ReviewLine } from './diff-review'

// 在已加载的 diff 行里查找：返回命中的 diff 行下标，按出现顺序排列。
// 只比较代码内容（去掉 +/- 前缀），大小写不敏感；hunk/文件头不参与命中，
// 避免搜索 “@@” 之类把分隔行也算进去。
export function findDiffMatches(lines: readonly ReviewLine[], query: string): number[] {
  const needle = query.trim().toLowerCase()
  if (!needle) return []
  const matches: number[] = []
  lines.forEach((line, index) => {
    if (line.tone === 'hunk' || line.tone === 'meta') return
    if (line.content.toLowerCase().includes(needle)) matches.push(index)
  })
  return matches
}

// 查找条里的上一个/下一个：到头后回绕，空结果返回 -1。
export function stepDiffMatch(current: number, total: number, delta: 1 | -1): number {
  if (total <= 0) return -1
  if (current < 0 || current >= total) return delta > 0 ? 0 : total - 1
  return (current + delta + total) % total
}
