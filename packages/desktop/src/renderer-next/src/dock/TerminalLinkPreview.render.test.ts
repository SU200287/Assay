import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { TerminalLinkPreviewCard } from './TerminalLinkPreview'

function render(state: Parameters<typeof TerminalLinkPreviewCard>[0]['state']) {
  Object.defineProperty(globalThis, 'window', { value: { innerWidth: 1200, innerHeight: 800 }, configurable: true })
  return renderToStaticMarkup(createElement(TerminalLinkPreviewCard, { state, onEnter: () => {}, onLeave: () => {}, onRetry: () => {} }))
}

describe('terminal link preview card', () => {
  it('shows a GitHub pull request title, state and checks', () => {
    const html = render({
      url: 'https://github.com/acme/app/pull/7',
      x: 100,
      y: 100,
      status: 'ready',
      data: {
        kind: 'github',
        url: 'https://github.com/acme/app/pull/7',
        title: 'Fix it',
        siteName: 'GitHub',
        description: null,
        github: { kind: 'pull', number: 7, state: 'open', checks: 'passing', additions: 9, deletions: 2 }
      }
    })
    expect(html).toContain('GitHub · PR #7')
    expect(html).toContain('Fix it')
    expect(html).toContain('检查通过')
    expect(html).toContain('+9')
  })

  it('shows loading and error states with retry', () => {
    expect(render({ url: 'https://example.com/', x: 0, y: 0, status: 'loading' })).toContain('正在获取链接预览')
    const error = render({ url: 'https://example.com/', x: 0, y: 0, status: 'error', error: '超时' })
    expect(error).toContain('超时')
    expect(error).toContain('重试')
  })
})
