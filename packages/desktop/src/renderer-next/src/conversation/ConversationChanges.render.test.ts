import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { ChatItem } from '@antumi/protocol'
import { ConversationChanges } from './ConversationChanges'

const turn = {
  id: 'turn:1',
  stageId: 'stage-1',
  revision: 1,
  at: 20,
  kind: 'turn',
  state: 'completed',
  error: null,
  durationMs: 12_300,
  usage: { input: 1200, output: 340 }
} satisfies ChatItem

const edit = {
  id: 'tool:edit',
  stageId: 'stage-1',
  revision: 1,
  at: 10,
  kind: 'tool',
  name: 'Edit',
  title: 'a.ts',
  input: null,
  status: 'done',
  output: null,
  diffs: [{ path: 'src/a.ts', change: 'update', patch: '@@\n+one\n-old' }]
} satisfies ChatItem

const shot = {
  id: 'tool:shot',
  stageId: 'stage-1',
  revision: 1,
  at: 11,
  kind: 'tool',
  name: 'antumi.browser_screenshot',
  title: 'Screenshot',
  input: null,
  status: 'done',
  output: null,
  diffs: [],
  images: [{ id: 'image-a', width: 800, height: 600 }]
} satisfies ChatItem

const nextMessage = {
  id: 'u:2',
  stageId: 'stage-1',
  revision: 1,
  at: 30,
  kind: 'user',
  text: '下一个问题',
  images: []
} satisfies ChatItem

function render(items: readonly ChatItem[]): string {
  return renderToStaticMarkup(createElement(ConversationChanges, { items, projectPath: '/repo' }))
}

describe('ConversationChanges', () => {
  it('summarises files, usage and actions for the latest turn', () => {
    const html = render([edit, turn])
    expect(html).toContain('本轮交付')
    expect(html).toContain('1 个已更改的文件')
    expect(html).toContain('src/a.ts')
    expect(html).toContain('12s · ↑1.2k ↓340')
    expect(html).toContain('查看 Diff')
    expect(html).toContain('Git')
    // 自由聊天没有任务检查，检查入口不应出现。
    expect(html).not.toContain('检查')
  })

  it('shows a Windows file by name and relative folder, not its drive path', () => {
    const windowsEdit = {
      ...edit,
      id: 'tool:edit-win',
      diffs: [
        {
          path: 'E:\\代码\\星际荣耀\\LeanMES_8_5_7_XJRY\\Script\\a.sql',
          change: 'update' as const,
          patch: '@@\n+one\n-old'
        }
      ]
    } satisfies ChatItem
    const html = renderToStaticMarkup(
      createElement(ConversationChanges, {
        items: [windowsEdit, turn],
        projectPath: 'E:\\代码\\星际荣耀\\LeanMES_8_5_7_XJRY'
      })
    )
    expect(html).toContain('class="conversation-change-name">a.sql<')
    expect(html).toContain('class="conversation-change-path">Script/<')
    expect(html).toContain('· SQL')
  })

  it('opens a changed file in the file panel and keeps the diff behind its own action', () => {
    const html = render([edit, turn])
    // 文件行现在是“打开文件”，diff 只由下方的“查看 Diff”触发。
    expect(html).toContain('src/a.ts（打开文件）')
    expect(html).toContain('查看 Diff')
  })

  it('leaves a file deleted by this turn without an open target', () => {
    const deleted = {
      ...edit,
      id: 'tool:delete',
      diffs: [{ path: 'src/old.ts', change: 'delete' as const, patch: '@@\n-old' }]
    } satisfies ChatItem
    expect(render([deleted, turn])).toContain('src/old.ts（本轮已删除）')
  })

  it('shows browser evidence and its count without a file list', () => {
    const html = render([shot, turn])
    expect(html).toContain('1 张浏览器截图')
    expect(html).toContain('浏览器证据')
    expect(html).toContain('浏览器')
    expect(html).not.toContain('查看 Diff')
  })

  it('renders nothing without a turn or without files and evidence', () => {
    expect(render([])).toBe('')
    expect(render([turn])).toBe('')
  })

  it('hides the previous turn’s delivery once the user has sent the next message', () => {
    // 新回合还没结束时，上一轮的文件不能继续挂在用户刚发的消息下面。
    expect(render([edit, turn, nextMessage])).toBe('')
    expect(render([shot, turn, nextMessage])).toBe('')
  })
})
