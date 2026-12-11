import { describe, expect, it } from 'vitest'
import { splitStreamingMarkdown } from './markdown-stream'

const filler = (lines: number) => Array.from({ length: lines }, (_, index) => `paragraph ${index}`).join('\n')

describe('streaming markdown blocks', () => {
  it('splits at a blank line before a top-level heading without changing the text', () => {
    const text = `${filler(150)}\n\n## Next section\nbody`
    const blocks = splitStreamingMarkdown(text)
    expect(blocks).not.toBeNull()
    expect(blocks!.length).toBe(2)
    expect(blocks!.join('')).toBe(text)
    expect(blocks![1]!.startsWith('## Next section')).toBe(true)
  })

  it('never splits inside a fenced code block', () => {
    const code = `\`\`\`ts\n${'const x = 1\n'.repeat(120)}\`\`\``
    const text = `${filler(150)}\n\n${code}\n\n## After\nbody`
    const blocks = splitStreamingMarkdown(text)!
    expect(blocks.join('')).toBe(text)
    // The fence must be wholly inside one block.
    expect(blocks.some((block) => block.includes(code))).toBe(true)
  })

  it('does not split inside a list that continues after a blank line', () => {
    const list = `- first\n\n  continued paragraph\n\n- second`
    const text = `${filler(150)}\n\n${list}\n\n## Later\nbody`
    const blocks = splitStreamingMarkdown(text)!
    expect(blocks.join('')).toBe(text)
    expect(blocks.some((block) => block.includes(list))).toBe(true)
  })

  it('keeps document-wide syntax in one piece', () => {
    const reference = `${filler(150)}\n\n[ref]: https://example.com\n\n## Next`
    expect(splitStreamingMarkdown(reference)).toBeNull()
    const footnote = `${filler(150)}\n\n[^1]: note\n\n## Next`
    expect(splitStreamingMarkdown(footnote)).toBeNull()
  })

  it('leaves short text as one block', () => {
    expect(splitStreamingMarkdown('short **reply**')).toEqual(['short **reply**'])
  })
})
