import { describe, expect, it } from 'vitest'
import { canonicalArguments, createRepeatReminder } from './mcp-repeat-reminder'

const result = () => ({ content: [{ type: 'text' as const, text: 'ok' }], isError: false })
const texts = (value: { content: Array<{ type: string; text?: string }> }): string =>
  value.content.filter((block) => block.type === 'text').map((block) => block.text ?? '').join('\n')

describe('repeat tool reminder', () => {
  it('canonicalizes arguments independent of key order and nesting', () => {
    expect(canonicalArguments({ b: 1, a: { d: 2, c: [1, { y: 1, x: 2 }] } })).toBe('{"a":{"c":[1,{"x":2,"y":1}],"d":2},"b":1}')
    expect(canonicalArguments(undefined)).toBe('{}')
  })

  it('reminds at 3, 5 and 8 consecutive identical calls only, escalating after the first threshold', () => {
    const remind = createRepeatReminder()
    const counts: number[] = []
    for (let call = 1; call <= 9; call++) {
      const value = remind('computer_snapshot', { app: 'notepad', b: 2, a: 1 }, result())
      const extra = value.content.length - 1
      if (extra > 0) counts.push(call)
      if (call === 3) {
        expect(texts(value)).toContain('注意：你正在用完全相同的参数连续调用同一个工具')
        expect(texts(value)).toContain('注意：你正在用完全相同的参数连续调用同一个工具')
        expect(texts(value)).not.toContain('重复工具调用提醒：')
      }
      if (call === 5) {
        expect(texts(value)).toContain('重复工具调用提醒：')
        expect(texts(value)).toContain('- 工具：computer_snapshot')
        expect(texts(value)).toContain('- 连续相同调用：5 次')
        expect(texts(value)).toContain('{"a":1,"app":"notepad","b":2}')
      }
      if (call === 8) expect(texts(value)).toContain('- 连续相同调用：8 次')
    }
    expect(counts).toEqual([3, 5, 8])
  })

  it('resets the chain when the tool or its arguments change', () => {
    const remind = createRepeatReminder()
    remind('tool_a', { x: 1 }, result())
    remind('tool_a', { x: 1 }, result())
    remind('tool_b', { x: 1 }, result())
    expect(remind('tool_a', { x: 1 }, result()).content).toHaveLength(1)
    remind('tool_a', { x: 1 }, result())
    expect(texts(remind('tool_a', { x: 1 }, result())).length).toBeGreaterThan(0)
    expect(remind('tool_a', { x: 2 }, result()).content).toHaveLength(1)
    expect(remind('tool_a', { x: 1 }, result()).content).toHaveLength(1)
    // Property order does not break the chain.
    const reordered = createRepeatReminder()
    reordered('t', { a: 1, b: 2 }, result())
    reordered('t', { b: 2, a: 1 }, result())
    expect(reordered('t', { b: 2, a: 1 }, result()).content).toHaveLength(2)
  })

  it('caps the quoted arguments preview', () => {
    const remind = createRepeatReminder([2, 3])
    const long = 'x'.repeat(900)
    remind('t', { body: long }, result())
    remind('t', { body: long }, result())
    const value = remind('t', { body: long }, result())
    const reminder = value.content[1]?.type === 'text' ? value.content[1].text : ''
    expect(reminder).toContain('还有')
    expect(reminder.length).toBeLessThan(900)
  })
})
