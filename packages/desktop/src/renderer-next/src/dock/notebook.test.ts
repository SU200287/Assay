import { describe, expect, it } from 'vitest'
import { parseNotebook } from './notebook'

describe('notebook preview', () => {
  it('reads markdown and code cells with common outputs', () => {
    const cells = parseNotebook(
      JSON.stringify({
        cells: [
          { cell_type: 'markdown', source: ['# Title\n', 'text'] },
          {
            cell_type: 'code',
            source: 'print(1)',
            outputs: [
              { output_type: 'stream', text: ['1\n'] },
              { output_type: 'display_data', data: { 'image/png': 'aGVsbG8=' } },
              { output_type: 'error', ename: 'ValueError', evalue: 'bad', traceback: ['line 1'] }
            ]
          }
        ]
      })
    )
    expect(cells).toHaveLength(2)
    expect(cells?.[0]).toMatchObject({ kind: 'markdown', source: '# Title\ntext' })
    expect(cells?.[1]?.outputs).toEqual([
      { kind: 'text', text: '1\n' },
      { kind: 'image', mime: 'image/png', data: 'aGVsbG8=' },
      { kind: 'text', text: 'ValueError\nbad\nline 1' }
    ])
  })

  it('returns null for invalid JSON or a missing cells list', () => {
    expect(parseNotebook('not json')).toBeNull()
    expect(parseNotebook('{"metadata":{}}')).toBeNull()
  })
})
