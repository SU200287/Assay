import { describe, expect, it } from 'vitest'
import { findLinks, isLocalPreview, trimTrailing, type LinkLine } from './terminal-links'

it('只把无凭据的本地网页作为会话预览，登录回调仍走外部浏览器', () => {
  expect(isLocalPreview('http://localhost:5173/home')).toBe(true)
  expect(isLocalPreview('https://[::1]:9000')).toBe(true)
  expect(isLocalPreview('http://localhost.example.com')).toBe(false)
  expect(isLocalPreview('http://user@localhost:3000')).toBe(false)
  expect(isLocalPreview('http://127.0.0.1:3000/callback?code=example')).toBe(false)
  expect(isLocalPreview('file:///localhost')).toBe(false)
})

const lines = (...parts: Array<string | [string, boolean]>): LinkLine[] => parts.map((part) => typeof part === 'string' ? { text: part, wrapped: false } : { text: part[0], wrapped: part[1] })

describe('trimTrailing', () => {
  it('drops what ends a sentence, and a closing bracket nothing opened', () => {
    expect(trimTrailing('https://a.test/x.')).toBe('https://a.test/x')
    expect(trimTrailing('https://a.test/x),')).toBe('https://a.test/x')
    expect(trimTrailing('https://a.test/x?y=1&z=2;')).toBe('https://a.test/x?y=1&z=2')
    // A bracket the address opened is its own.
    expect(trimTrailing('https://a.test/wiki/Foo_(bar)')).toBe('https://a.test/wiki/Foo_(bar)')
    expect(trimTrailing('https://a.test/wiki/Foo_(bar).')).toBe('https://a.test/wiki/Foo_(bar)')
  })
})

describe('findLinks', () => {
  it('finds an address in one line, with its columns', () => {
    expect(findLinks(lines('visit https://www.trae.ai/authorization now'))).toEqual([
      { url: 'https://www.trae.ai/authorization', startLine: 0, startCol: 6, endLine: 0, endCol: 39 }
    ])
  })

  it('puts back together an address the terminal wrapped over several lines', () => {
    const url = 'https://www.trae.ai/authorization?login_version=1&auth_from=trae&client_id=abc&state=xyz'
    const width = 30
    const parts = Array.from({ length: Math.ceil(url.length / width) }, (_, i) => url.slice(i * width, (i + 1) * width))
    const found = findLinks(lines(...parts.map((part, i): [string, boolean] => [part, i > 0])))
    expect(found).toHaveLength(1)
    expect(found[0]!.url).toBe(url)
    expect(found[0]).toMatchObject({ startLine: 0, startCol: 0, endLine: parts.length - 1, endCol: parts.at(-1)!.length })
  })

  it('finds an address that starts partway down a paragraph and ends before its last line does', () => {
    const found = findLinks(lines('open', ['  https://a.test/very/long/pa', true], ['th/end and more text', true]))
    expect(found.map((link) => link.url)).toEqual(['https://a.test/very/long/path/end'])
    expect(found[0]).toMatchObject({ startLine: 1, startCol: 2, endLine: 2, endCol: 6 })
  })

  it('finds several addresses, and none in plain text', () => {
    expect(findLinks(lines('a http://x.test/1 b https://y.test/2.')).map((link) => link.url)).toEqual(['http://x.test/1', 'https://y.test/2'])
    expect(findLinks(lines('no address here', 'http:// is not one', 'ftp://x.test is not web'))).toEqual([])
    expect(findLinks([])).toEqual([])
  })

  it('does not take a quote, an angle bracket or a backtick into the address', () => {
    expect(findLinks(lines('<https://a.test/x> "https://b.test/y" `https://c.test/z`')).map((link) => link.url))
      .toEqual(['https://a.test/x', 'https://b.test/y', 'https://c.test/z'])
  })
})
