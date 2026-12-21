import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { CopyButton } from './CopyButton'

describe('CopyButton markup', () => {
  it('shows the label and respects the disabled state', () => {
    expect(renderToStaticMarkup(createElement(CopyButton, { text: 'abc', label: '复制' }))).toContain('>复制<')
    const disabled = renderToStaticMarkup(createElement(CopyButton, { text: 'abc', label: '复制', disabled: true }))
    expect(disabled).toContain('disabled=""')
  })
})
