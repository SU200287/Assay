import { afterEach, describe, expect, it } from 'vitest'
import { useTerminalAttention } from './terminal-attention'

afterEach(() => {
  useTerminalAttention.setState({ unread: new Set() })
})

describe('terminal attention', () => {
  it('marks a terminal once until it is cleared', () => {
    const { mark, clear } = useTerminalAttention.getState()
    mark('a')
    mark('a')
    expect([...useTerminalAttention.getState().unread]).toEqual(['a'])
    clear('a')
    expect(useTerminalAttention.getState().unread.size).toBe(0)
  })

  it('keeps other terminals unread when one is cleared', () => {
    const { mark, clear } = useTerminalAttention.getState()
    mark('a')
    mark('b')
    clear('a')
    expect([...useTerminalAttention.getState().unread]).toEqual(['b'])
  })

  it('drops unread ids that no longer exist', () => {
    const { mark, retain } = useTerminalAttention.getState()
    mark('a')
    mark('b')
    retain(new Set(['b']))
    expect([...useTerminalAttention.getState().unread]).toEqual(['b'])
  })
})
