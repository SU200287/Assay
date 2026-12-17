import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { SplitPlan } from '@antumi/protocol'
import { SplitPreview, type SplitPreviewProps } from './SplitPreview'

function plan(worktreeAvailable = true): SplitPlan {
  return SplitPlan.parse({
    questions: [
      { id: 'q1', text: '缓存为什么失效？' },
      { id: 'q2', text: '登录页为什么错位？' },
      { id: 'q3', text: '帮我修复登录页样式' }
    ],
    groups: [
      { id: 'g1', title: '缓存排查', questionIds: ['q1', 'q2'], destination: 'main', needsCodeChange: false, workspace: 'shared', projectPath: '/repo', doneMeans: '给出根因' },
      { id: 'g2', title: '登录页样式', questionIds: ['q3'], destination: 'new', needsCodeChange: true, workspace: worktreeAvailable ? 'worktree' : 'shared', projectPath: '/other', doneMeans: '修复样式' }
    ],
    sharedBrief: '同一仓库的问题',
    needsSplit: true,
    worktree: { available: worktreeAvailable, reason: worktreeAvailable ? null : '当前会话是只读模式' },
    projects: [
      { path: '/repo', name: 'repo', worktreeAvailable: true, worktreeReason: null },
      { path: '/other', name: 'other', worktreeAvailable, worktreeReason: worktreeAvailable ? null : '只读模式' }
    ],
    existingWork: [
      { id: 'task:1', kind: 'task', title: '已有任务', projectPath: '/other', workspacePath: '/worktree/a', branch: 'fix/a', state: 'running', conversationId: null }
    ],
    projectBrief: { projectPath: '/repo', text: '已有项目背景', version: 2, updatedAt: 1 },
    sourceRevision: 'rev-1'
  })
}

function render(props: Pick<SplitPreviewProps, 'plan'> & Partial<SplitPreviewProps>): string {
  const noop = () => {}
  return renderToStaticMarkup(
    createElement(SplitPreview, {
      onChange: noop,
      onConfirm: noop,
      onSendWithout: noop,
      onCancel: noop,
      ...props
    })
  )
}

describe('SplitPreview', () => {
  it('shows a loading dialog while the plan is being analyzed', () => {
    const html = render({ plan: null, loading: true })
    expect(html).toContain('正在分析问题分组')
    expect(html).toContain('取消')
    expect(html).not.toContain('确认拆分')
  })

  it('renders groups, brief and the source question text', () => {
    const html = render({ plan: plan() })
    expect(html).toContain('拆分问题')
    expect(html).toContain('同一仓库的问题')
    expect(html).toContain('缓存排查')
    expect(html).toContain('留在主会话')
    expect(html).toContain('独立 worktree')
    expect(html).toContain('改代码')
    expect(html).toContain('缓存为什么失效？')
    expect(html).toContain('合并到上一组')
    expect(html).toContain('删除')
    expect(html).toContain('不拆分，直接发送')
    expect(html).toContain('确认拆分（1 个新会话）')
  })

  it('disables worktree and shows the reason when the source cannot use one', () => {
    const html = render({ plan: plan(false) })
    expect(html).toContain('只读模式')
    expect(html).toContain('disabled=""')
    expect(html).toContain('aria-pressed="true"')
  })

  it('shows an apply error and disables actions while busy', () => {
    const html = render({ plan: plan(), busy: true, error: '拆分失败：网络错误' })
    expect(html).toContain('拆分失败：网络错误')
    expect(html).toContain('正在创建会话…')
    expect(html).toContain('disabled')
  })
  it('renders project/work selection, done criteria and project brief controls', () => {
    const html = render({
      plan: plan(),
      onSaveProjectBrief: async () => {
        const current = plan()
        if (!current.projectBrief) throw new Error('missing brief')
        return current.projectBrief
      }
    })
    expect(html).toContain('目标项目')
    expect(html).toContain('已有工作/会话')
    expect(html).toContain('已有任务')
    expect(html).toContain('完成标准')
    expect(html).toContain('给出根因')
    expect(html).toContain('项目长期背景')
    expect(html).toContain('已有项目背景')
    expect(html).toContain('保存项目背景')
  })

  it('shows a refresh action for stale errors when provided', () => {
    const html = render({
      plan: plan(),
      error: '拆分失败：会话或配置已变化，请重新生成分组预览',
      onRefresh: () => {}
    })
    expect(html).toContain('重新生成')
    expect(html).toContain('会话或配置已变化')
  })

})
