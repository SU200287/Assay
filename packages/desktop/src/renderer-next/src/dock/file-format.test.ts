import { describe, expect, it } from 'vitest'
import { diskTextOf, readFileFormat } from './file-format'

describe('file line endings and BOM', () => {
  it('edits CRLF text as LF and restores CRLF plus BOM on save', () => {
    const formatted = readFileFormat('﻿a\r\nb\r\n', {
      bom: true,
      lineEnding: 'crlf',
      mixedLineEndings: false
    })
    expect(formatted).toEqual({
      text: 'a\nb\n',
      bom: true,
      lineEnding: 'crlf',
      mixedLineEndings: false
    })
    expect(diskTextOf({ draft: formatted.text, ...formatted })).toBe('﻿a\r\nb\r\n')
  })

  it('detects the format when an older core sends no metadata', () => {
    expect(readFileFormat('a\r\nb')).toMatchObject({
      text: 'a\nb',
      bom: false,
      lineEnding: 'crlf',
      mixedLineEndings: false
    })
    expect(readFileFormat('﻿a\nb')).toMatchObject({
      bom: true,
      lineEnding: 'lf'
    })
  })

  it('flags mixed line endings instead of silently choosing one', () => {
    expect(readFileFormat('a\r\nb\nc')).toMatchObject({
      text: 'a\nb\nc',
      lineEnding: 'lf',
      mixedLineEndings: true
    })
  })

  it('leaves a file without newlines unchanged', () => {
    expect(readFileFormat('hello')).toMatchObject({
      text: 'hello',
      lineEnding: 'lf',
      mixedLineEndings: false
    })
    expect(diskTextOf({ draft: 'hello', lineEnding: 'crlf', bom: false })).toBe('hello')
  })
})
