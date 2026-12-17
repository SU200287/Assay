import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Terminal as Xterm } from '@xterm/xterm'
import {
  registerTerminal,
  terminalOf,
  terminalSelection,
  typeIntoTerminal,
  unregisterTerminal,
  waitForTerminal
} from './terminal-registry'

function fakeTerminal(bracketedPasteMode: boolean) {
  return {
    modes: { bracketedPasteMode },
    paste: vi.fn(),
    input: vi.fn(),
    focus: vi.fn(),
    getSelection: () => 'selected output'
  } as unknown as Xterm
}

afterEach(() => {
  // Each test registers its own session id; keep the module map empty between tests.
  for (const id of ['a', 'b', 'c']) {
    const term = terminalOf(id)
    if (term) unregisterTerminal(id, term)
  }
})

describe('terminal input registry', () => {
  it('pastes multi-line commands as one bracketed paste and runs only on demand', () => {
    const term = fakeTerminal(true)
    registerTerminal('a', term)
    expect(typeIntoTerminal('a', 'cd web\nnpm test', false)).toBe(true)
    expect(term.paste).toHaveBeenCalledWith('cd web\nnpm test')
    expect(term.input).not.toHaveBeenCalled()
    expect(term.focus).toHaveBeenCalled()
  })

  it('joins lines when the shell does not support bracketed paste', () => {
    const term = fakeTerminal(false)
    registerTerminal('b', term)
    typeIntoTerminal('b', 'cd web\r\n\n  npm test  ', true)
    expect(term.paste).toHaveBeenCalledWith('cd web; npm test')
    expect(term.input).toHaveBeenCalledWith('\r')
  })

  it('exposes selection and only types into a registered terminal', () => {
    const term = fakeTerminal(true)
    registerTerminal('c', term)
    expect(terminalSelection('c')).toBe('selected output')
    unregisterTerminal('c', term)
    expect(terminalOf('c')).toBeNull()
    expect(typeIntoTerminal('c', 'ls', true)).toBe(false)
  })

  it('resolves an already registered terminal without waiting', async () => {
    const term = fakeTerminal(true)
    registerTerminal('a', term)
    await expect(waitForTerminal('a')).resolves.toBe(term)
  })
})
