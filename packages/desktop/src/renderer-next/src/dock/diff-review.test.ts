import { describe, expect, it } from 'vitest'
import { lineHash } from '@antumi/protocol'
import {
  anchorForLine,
  buildReviewLines,
  formatReviewQuote,
  formatReviewRequest,
  locateAnchor,
  pendingNotes,
  preferredSide,
  resolvedNotes,
  reviewNoteContext,
  type ReviewNote
} from './diff-review'

const diff = [
  'diff --git a/src/app.ts b/src/app.ts',
  'index 111..222 100644',
  '--- a/src/app.ts',
  '+++ b/src/app.ts',
  '@@ -10,3 +10,4 @@ function main() {',
  ' context',
  '-removed',
  '+added',
  '+extra',
  ' end'
].join('\n')

function note(id: string, line: number, text: string, body: string, resolved = false): ReviewNote {
  return { id, anchor: { side: 'new', line, text }, text: body, resolved }
}

describe('buildReviewLines', () => {
  it('numbers added and removed lines from the hunk header', () => {
    const lines = buildReviewLines(diff)
    expect(lines[4]).toMatchObject({ tone: 'hunk', oldNo: null, newNo: null })
    expect(lines[5]).toMatchObject({ tone: '', oldNo: 10, newNo: 10, content: 'context' })
    expect(lines[6]).toMatchObject({ tone: 'del', oldNo: 11, newNo: null, content: 'removed' })
    expect(lines[7]).toMatchObject({ tone: 'add', oldNo: null, newNo: 11, content: 'added' })
    expect(lines[8]).toMatchObject({ tone: 'add', oldNo: null, newNo: 12, content: 'extra' })
    expect(lines[9]).toMatchObject({ tone: '', oldNo: 12, newNo: 13, content: 'end' })
  })

  it('keeps file headers and the no-newline marker out of the line numbering', () => {
    const lines = buildReviewLines([...diff.split('\n'), '\\ No newline at end of file'].join('\n'))
    expect(lines[0]).toMatchObject({ tone: 'meta', oldNo: null, newNo: null })
    expect(lines[3]).toMatchObject({ tone: 'meta', oldNo: null, newNo: null })
    expect(lines[10]).toMatchObject({ tone: 'meta', oldNo: null, newNo: null })
  })

  it('does not count lines past the counts the hunk header declares', () => {
    const lines = buildReviewLines(
      ['@@ -1,1 +1,1 @@', '-old', '+new', 'diff --git a/x b/x', '@@ -5,1 +5,1 @@', ' tail'].join('\n')
    )
    expect(lines[3]).toMatchObject({ tone: 'meta', content: 'diff --git a/x b/x' })
    expect(lines[5]).toMatchObject({ tone: '', oldNo: 5, newNo: 5, content: 'tail' })
  })

  it('hashes only added lines, by their content without the diff prefix', () => {
    const lines = buildReviewLines(diff)
    expect(lines[7]?.hash).toBe(lineHash('added'))
    expect(lines[8]?.hash).toBe(lineHash('extra'))
    expect(lines[6]?.hash).toBe('')
    expect(lines[5]?.hash).toBe('')
  })
})

describe('review anchors', () => {
  it('anchors a line by the side that owns its number', () => {
    const lines = buildReviewLines(diff)
    expect(anchorForLine(lines[7]!)).toEqual({ side: 'new', line: 11, text: 'added' })
    expect(anchorForLine(lines[6]!)).toEqual({ side: 'old', line: 11, text: 'removed' })
    // 上下文行两侧都有行号，统一视图默认锚到新文件一侧。
    expect(anchorForLine(lines[5]!)).toEqual({ side: 'new', line: 10, text: 'context' })
    expect(anchorForLine(lines[5]!, 'old')).toEqual({ side: 'old', line: 10, text: 'context' })
    expect(anchorForLine(lines[4]!)).toBeNull()
    expect(anchorForLine(lines[0]!)).toBeNull()
    expect(preferredSide(lines[5]!)).toBe('new')
    expect(preferredSide(lines[6]!)).toBe('old')
  })

  it('locates an unchanged line by side, number and text', () => {
    const lines = buildReviewLines(diff)
    expect(locateAnchor(lines, { side: 'new', line: 11, text: 'added' })).toBe(7)
    expect(locateAnchor(lines, { side: 'old', line: 11, text: 'removed' })).toBe(6)
  })

  it('re-anchors by unique text after the line numbers shift', () => {
    const shifted = buildReviewLines(
      [
        'diff --git a/src/app.ts b/src/app.ts',
        '--- a/src/app.ts',
        '+++ b/src/app.ts',
        '@@ -10,3 +10,5 @@ function main() {',
        ' context',
        '-removed',
        '+first',
        '+added',
        '+extra',
        ' end'
      ].join('\n')
    )
    // 原来的第 11 行现在是第 12 行；行号对不上，但文本唯一，仍能定位。
    expect(locateAnchor(shifted, { side: 'new', line: 11, text: 'added' })).toBe(7)
  })

  it('refuses to guess when the anchor text is gone or appears more than once', () => {
    const lines = buildReviewLines(diff)
    expect(locateAnchor(lines, { side: 'new', line: 99, text: 'removed' })).toBe(-1)
    const duplicated = buildReviewLines(
      ['@@ -1,2 +1,3 @@', ' same', '+same', ' same'].join('\n')
    )
    expect(locateAnchor(duplicated, { side: 'new', line: 99, text: 'same' })).toBe(-1)
  })
})

describe('review notes', () => {
  const added = note('a', 11, 'added', '边界值没处理')
  const removed = { ...note('b', 11, 'removed', '不要删除这个分支', true), anchor: { side: 'old' as const, line: 11, text: 'removed' } }
  const extra = note('c', 12, 'extra', '补一条测试')
  const notes = [added, removed, extra]

  it('keeps resolved notes out of the pending list', () => {
    expect(pendingNotes(notes).map((entry) => entry.id)).toEqual(['a', 'c'])
    expect(resolvedNotes(notes).map((entry) => entry.id)).toEqual(['b'])
  })

  it('reports the current line number and code, or the saved anchor when stale', () => {
    const lines = buildReviewLines(diff)
    expect(reviewNoteContext(lines, added)).toMatchObject({ lineNumber: 11, code: 'added', lineIndex: 7 })
    expect(reviewNoteContext(lines, removed)).toMatchObject({ lineNumber: 11, code: 'removed', lineIndex: 6 })
    expect(
      reviewNoteContext(lines, note('missing', 999, 'gone', '越界'))
    ).toMatchObject({ lineNumber: 999, code: 'gone', lineIndex: -1 })
  })

  it('quotes file, line, code and opinion for the composer', () => {
    expect(formatReviewQuote('src/app.ts', buildReviewLines(diff), pendingNotes(notes))).toBe(
      'src/app.ts:11\nadded\n意见：边界值没处理\n\nsrc/app.ts:12\nextra\n意见：补一条测试'
    )
  })

  it('sends the same context in one request to the agent', () => {
    expect(formatReviewRequest('src/app.ts', buildReviewLines(diff), pendingNotes(notes))).toBe(
      [
        '请处理以下 diff 评审意见，逐条修改并说明结果：',
        '文件：src/app.ts',
        '\n第 11 行（added）\n意见：边界值没处理',
        '\n第 12 行（extra）\n意见：补一条测试'
      ].join('\n')
    )
  })
})
