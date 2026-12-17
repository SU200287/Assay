import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { SplitFollowUpRoute } from '@antumi/protocol'
import { SplitFollowUpPrompt, type SplitFollowUpPromptProps } from './SplitFollowUpPrompt'

function render(props: Partial<SplitFollowUpPromptProps>): string {
  const noop = () => {}
  return renderToStaticMarkup(
    createElement(SplitFollowUpPrompt, {
      route: null,
      onConfirm: noop,
      onSendToMain: noop,
      onCancel: noop,
      ...props
    })
  )
}

const route = SplitFollowUpRoute.parse({
  batchId: crypto.randomUUID(),
  version: 3,
  childId: crypto.randomUUID(),
  conversationId: crypto.randomUUID(),
  title: '缓存排查',
  confidence: 'high',
  reason: '同一个缓存问题'
})

describe('SplitFollowUpPrompt', () => {
  it('shows a loading dialog while routing is checked', () => {
    const html = render({ route: null, loading: true })
    expect(html).toContain('正在判断这条消息是否属于已有子会话')
    expect(html).toContain('取消')
    expect(html).not.toContain('发送到子会话')
  })

  it('shows the matched child session and lets the user keep sending to main', () => {
    const html = render({ route })
    expect(html).toContain('发送到已有子会话')
    expect(html).toContain('缓存排查')
    expect(html).toContain('同一个缓存问题')
    expect(html).toContain('仍发到主会话')
    expect(html).toContain('发送到子会话「缓存排查」')
  })

  it('marks low-confidence matches and exposes errors', () => {
    const html = render({ route: { ...route, confidence: 'low' }, error: '发送失败：网络错误' })
    expect(html).toContain('匹配把握不高')
    expect(html).toContain('发送失败：网络错误')
  })
})
