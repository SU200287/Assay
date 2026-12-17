import { describe, expect, it } from 'vitest'
import { mergeTerminalOrder, moveTerminal } from './terminal-order'

describe('terminal tab order', () => {
  it('moves a tab before or after another', () => {
    expect(moveTerminal(['a', 'b', 'c'], 'a', 'c')).toEqual(['b', 'c', 'a'])
    expect(moveTerminal(['a', 'b', 'c'], 'c', 'a')).toEqual(['c', 'a', 'b'])
    expect(moveTerminal(['a', 'b', 'c'], 'b', 'b')).toEqual(['a', 'b', 'c'])
  })

  it('keeps remembered ids and appends new ones in core order', () => {
    expect(mergeTerminalOrder(['a', 'b', 'c', 'd'], ['c', 'a', 'gone'])).toEqual([
      'c',
      'a',
      'b',
      'd'
    ])
    expect(mergeTerminalOrder(['a', 'b'], [])).toEqual(['a', 'b'])
  })
})
