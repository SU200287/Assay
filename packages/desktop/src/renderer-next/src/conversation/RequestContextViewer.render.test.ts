import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { RequestContextViewer } from './RequestContextViewer'

describe('RequestContextViewer', () => {
  it('shows the heading, the full markdown and the pending question', () => {
    const html = renderToStaticMarkup(
      createElement(RequestContextViewer, {
        context: {
          title: '设计检验（先确认，确认后再动手）',
          markdown: '## 设计检验（先确认，确认后再动手）\n\n1. 审核拒绝后支持直接重新提交',
          substantial: true
        },
        question: '是否确认按上述设计开始实施？',
        onClose: () => {}
      })
    )
    expect(html).toContain('Agent 上文')
    expect(html).toContain('设计检验（先确认，确认后再动手）')
    expect(html).toContain('审核拒绝后支持直接重新提交')
    expect(html).toContain('是否确认按上述设计开始实施？')
    expect(html).toContain('去回答问题')
    expect(html).toContain('role="dialog"')
  })
})
