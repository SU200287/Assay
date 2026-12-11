import { createElement, createRef } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { UserChatItem } from './message-rail'
import { MessageNavigator } from './MessageNavigator'

const now = Date.now()

const first = {
  id: 'u:1',
  stageId: 'stage-1',
  revision: 1,
  at: now - 60_000,
  kind: 'user',
  text: '先读一下项目结构',
  images: []
} satisfies UserChatItem

const second = {
  id: 'u:2',
  stageId: 'stage-1',
  revision: 1,
  at: now - 30_000,
  kind: 'user',
  text: '再运行类型检查',
  images: []
} satisfies UserChatItem

function render(items: readonly UserChatItem[], activeId: string | null): string {
  return renderToStaticMarkup(
    createElement(MessageNavigator, {
      panelRef: createRef<HTMLDivElement>(),
      right: null,
      items,
      activeId,
      loading: false,
      focusOnOpen: false,
      onPick: () => {},
      onEscape: () => {},
      onPointerEnter: () => {},
      onPointerLeave: () => {}
    })
  )
}

describe('MessageNavigator', () => {
  it('lists every sent message with its number and marks the current one', () => {
    const html = render([first, second], second.id)

    expect(html).toContain('筛选你的消息')
    expect(html).toContain('先读一下项目结构')
    expect(html).toContain('再运行类型检查')
    expect(html).toContain('message-nav-row is-current')
  })

  it('says so when there are no messages', () => {
    expect(render([], null)).toContain('还没有发送过消息')
  })
})
