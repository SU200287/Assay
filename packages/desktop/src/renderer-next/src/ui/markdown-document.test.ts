import { describe, expect, it } from 'vitest'
import { documentImageSource, documentReference, previewUrl, urlPath } from './markdown-document'

describe('markdown document references', () => {
  it('resolves relative and parent links against the document folder', () => {
    expect(documentReference('next.md', '/project/docs/guide.md')).toEqual({ path: '/project/docs/next.md', line: null })
    expect(documentReference('../README.md#L12', '/project/docs/guide.md')).toEqual({ path: '/project/README.md', line: 12 })
    expect(documentReference('images/a%20b.png', '/project/docs/guide.md')).toEqual({ path: '/project/docs/images/a b.png', line: null })
  })

  it('keeps Windows separators when the document is a Windows path', () => {
    expect(documentReference('..\\README.md', 'C:\\project\\docs\\guide.md')).toEqual({ path: 'C:\\project\\README.md', line: null })
    expect(documentReference('C:/project/a.md', 'C:\\project\\docs\\guide.md')).toEqual({ path: 'C:\\project\\a.md', line: null })
    expect(documentReference('file:///C:/project/a.md#L3', 'C:\\project\\docs\\guide.md')).toEqual({ path: 'C:\\project\\a.md', line: 3 })
  })

  it('ignores external links, anchors and other schemes', () => {
    expect(documentReference('https://example.com/a', '/project/docs/guide.md')).toBeNull()
    expect(documentReference('mailto:a@b.c', '/project/docs/guide.md')).toBeNull()
    expect(documentReference('#section', '/project/docs/guide.md')).toBeNull()
    expect(documentReference('', '/project/docs/guide.md')).toBeNull()
  })

  it('builds preview URLs with escaped path parts', () => {
    expect(urlPath('C:\\Users\\me\\My Shots\\#1.png')).toBe('/C:/Users/me/My%20Shots/%231.png')
    expect(previewUrl('/Users/me/My Shots/#1.png')).toBe('antumi-preview://file/Users/me/My%20Shots/%231.png')
  })

  it('turns relative images into preview URLs and remote images into links', () => {
    expect(documentImageSource('images/diagram.png', '/project/docs/guide.md')).toEqual({
      kind: 'local',
      src: 'antumi-preview://file/project/docs/images/diagram.png'
    })
    expect(documentImageSource('https://example.com/badge.png', '/project/docs/guide.md')).toEqual({
      kind: 'remote',
      href: 'https://example.com/badge.png'
    })
  })
})
