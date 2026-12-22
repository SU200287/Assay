import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { TranslateButton, type Translated } from './TranslationButton'

function translated(overrides: Partial<Translated> = {}): Translated {
  return {
    foreign: true,
    result: undefined,
    original: false,
    shown: 'Next, I will inspect the exported stored procedure definitions.',
    translate: vi.fn(),
    toggle: vi.fn(),
    ...overrides
  }
}

function render(state: Translated): string {
  return renderToStaticMarkup(createElement(TranslateButton, { translated: state, what: '这条回复' }))
}

describe('TranslateButton', () => {
  it('offers translation when the reply is in another language', () => {
    const html = render(translated())
    expect(html).toContain('翻译')
    expect(html).toContain('把这条回复翻译成所选语言')
  })

  it('shows progress, allows switching back to the original, and retries failures', () => {
    expect(render(translated({ result: { state: 'pending' } }))).toContain('翻译中…')
    expect(render(translated({ result: { state: 'done', text: '译文', model: 'haiku' } }))).toContain('原文')
    expect(
      render(translated({ result: { state: 'done', text: '译文', model: 'haiku' }, original: true }))
    ).toContain('翻译')
    const failed = render(translated({ result: { state: 'failed', error: '额度不足' } }))
    expect(failed).toContain('翻译失败，重试')
    expect(failed).toContain('额度不足')
  })
})
