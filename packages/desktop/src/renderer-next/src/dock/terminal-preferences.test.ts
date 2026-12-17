import { describe, expect, it } from 'vitest'
import { DEFAULT_TERMINAL_PREFERENCES, normalizeTerminalPreferences } from './terminal-preferences'

describe('terminal preferences', () => {
  it('clamps sizes and rejects unknown cursor styles', () => {
    expect(
      normalizeTerminalPreferences({
        fontSize: 99,
        lineHeight: 0.2,
        scrollback: 999_999,
        cursorStyle: 'laser'
      })
    ).toEqual({
      ...DEFAULT_TERMINAL_PREFERENCES,
      fontSize: 24,
      lineHeight: 1,
      scrollback: 50_000
    })
  })

  it('keeps valid booleans and ignores non-booleans', () => {
    expect(
      normalizeTerminalPreferences({
        copyOnSelect: true,
        rightClickPaste: 'yes',
        confirmMultiLinePaste: false
      })
    ).toMatchObject({
      copyOnSelect: true,
      rightClickPaste: false,
      confirmMultiLinePaste: false
    })
  })
})
