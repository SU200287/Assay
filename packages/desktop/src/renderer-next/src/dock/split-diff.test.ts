import { describe, expect, it } from 'vitest'
import { buildReviewLines, type ReviewLine } from './diff-review'
import { splitReviewRows, type SplitRow } from './split-diff'

const diff = [
  'diff --git a/src/app.ts b/src/app.ts',
  '--- a/src/app.ts',
  '+++ b/src/app.ts',
  '@@ -1,4 +1,5 @@',
  ' keep',
  '-old one',
  '-old two',
  '+new one',
  '+new two',
  '+new three',
  ' tail'
].join('\n')

function rowOf(line: ReviewLine): string {
  return `${line.tone}:${line.content}`
}

describe('splitReviewRows', () => {
  it('faces removed and added lines run by line, the longer run against blanks', () => {
    const lines = buildReviewLines(diff)
    const rows = splitReviewRows(lines)
    // 文件头和 hunk 头横跨两栏。
    expect(rows.slice(0, 4).every((row) => row.kind === 'full')).toBe(true)
    // 上下文行左右共用同一格。
    const context = rows.find((row) => row.kind === 'pair' && row.left?.line.content === 'keep')
    expect(context?.kind).toBe('pair')
    if (context?.kind !== 'pair') throw new Error('expected a pair')
    expect(context.left && rowOf(context.left.line)).toBe(':keep')
    expect(context.right && rowOf(context.right.line)).toBe(':keep')
    // 两删三增：前两行相对，第三个增行对空白。
    const changes = rows.filter(
      (row): row is Extract<SplitRow, { kind: 'pair' }> =>
        row.kind === 'pair' && (row.left?.line.tone === 'del' || row.right?.line.tone === 'add')
    )
    expect(changes.map((row) => [row.left && rowOf(row.left.line), row.right && rowOf(row.right.line)])).toEqual([
      ['del:old one', 'add:new one'],
      ['del:old two', 'add:new two'],
      [null, 'add:new three']
    ])
    // 上下文行之后仍按配对继续。
    const tail = rows.at(-1)
    expect(tail?.kind === 'pair' && tail.right && rowOf(tail.right.line)).toBe(':tail')
  })

  it('keeps a run of only additions or only removals against blanks', () => {
    const lines = buildReviewLines(['@@ -1,2 +1,1 @@', '-gone', ' same'].join('\n'))
    const rows = splitReviewRows(lines)
    expect(rows[0]).toMatchObject({ kind: 'full' })
    expect(rows[1]).toMatchObject({ kind: 'pair', right: null })
    expect(rows[2]).toMatchObject({ kind: 'pair' })
  })

  it('preserves the unified line index in every cell', () => {
    const lines = buildReviewLines(diff)
    const rows = splitReviewRows(lines)
    const indexes = rows.flatMap((row) =>
      row.kind === 'full'
        ? [row.cell.index]
        : [row.left?.index, row.right?.index].filter((index): index is number => index !== undefined)
    )
    // 每个 diff 行至少出现一次，且格子带的是统一视图下标。
    expect(new Set(indexes)).toEqual(new Set(lines.map((_line, index) => index)))
  })
})
