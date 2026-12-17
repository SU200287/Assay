import { describe, expect, it } from 'vitest'
import { delimitedKind, parseDelimited } from './delimited'

describe('delimited preview', () => {
  it('detects csv and tsv by extension', () => {
    expect(delimitedKind('/repo/data.csv')).toMatchObject({ delimiter: ',' })
    expect(delimitedKind('/repo/data.TSV')).toMatchObject({ delimiter: '\t' })
    expect(delimitedKind('/repo/data.txt')).toBeNull()
  })

  it('parses quoted commas, escaped quotes and newlines', () => {
    expect(
      parseDelimited('name,note\n"Ada, A.","said ""hi""\nnext"\nBob,ok', ',').rows
    ).toEqual([
      ['name', 'note'],
      ['Ada, A.', 'said "hi"\nnext'],
      ['Bob', 'ok']
    ])
  })

  it('honours tabs and ignores CR in CRLF', () => {
    expect(parseDelimited('a\tb\r\n1\t2\r\n', '\t').rows).toEqual([
      ['a', 'b'],
      ['1', '2']
    ])
  })

  it('caps rows and columns and says so', () => {
    const wide = Array.from({ length: 120 }, (_, index) => `c${index}`).join(',')
    expect(parseDelimited(wide, ',')).toMatchObject({ truncated: true })
    const tall = Array.from({ length: 700 }, (_, index) => `${index}`).join('\n')
    const parsed = parseDelimited(tall, ',')
    expect(parsed.rows.length).toBe(500)
    expect(parsed.truncated).toBe(true)
  })
})
