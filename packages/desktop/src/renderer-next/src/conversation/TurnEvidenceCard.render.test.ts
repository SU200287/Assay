import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { TurnEvidence } from '@antumi/protocol'
import { TurnEvidenceCard } from './TurnEvidenceCard'

function evidence(overrides: Partial<TurnEvidence> = {}): TurnEvidence {
  return {
    id: 'conv-1:turn:1',
    taskId: 'task-1',
    conversationId: 'conv-1',
    stageId: 'stage-1',
    turnId: 'turn:1',
    state: 'completed',
    startedAt: 100,
    settledAt: 200,
    repos: [
      {
        path: '/repo/app',
        worktreePath: '/wt/app',
        beforeHead: 'aaaaaaa1',
        beforeDiffHash: 'before',
        afterHead: 'bbbbbbb2',
        afterDiffHash: 'after'
      }
    ],
    files: [
      { path: '/wt/app/src/a.ts', project: '/repo/app', change: 'update', additions: 3, deletions: 1 }
    ],
    checks: [
      {
        id: 'check-1',
        command: 'pnpm test',
        cwd: '/wt/app',
        exitCode: 0,
        durationMs: 500,
        head: 'bbbbbbb2',
        diffHash: 'after',
        status: 'passed'
      }
    ],
    screenshots: [{ id: 'image-a', width: 800, height: 600 }],
    staleReason: null,
    ...overrides
  }
}

function render(value: TurnEvidence): string {
  return renderToStaticMarkup(createElement(TurnEvidenceCard, { evidence: value }))
}

describe('TurnEvidenceCard', () => {
  it('shows the real revisions, changed files, screenshots and checks of a turn', () => {
    const html = render(evidence())
    expect(html).toContain('本轮证据')
    expect(html).toContain('完成')
    expect(html).toContain('HEAD aaaaaaa1 → bbbbbbb2')
    expect(html).toContain('src/a.ts')
    expect(html).toContain('+3')
    expect(html).toContain('浏览器截图')
    expect(html).toContain('pnpm test')
    expect(html).toContain('通过')
    expect(html).toContain('查看 Diff')
    expect(html).toContain('检查')
    expect(html).toContain('浏览器')
    // 没有记录“复现/修复”步骤时不能贴这两个标签。
    expect(html).not.toContain('复现')
    expect(html).not.toContain('修复')
  })

  it('marks stale evidence and stale checks without hiding what was recorded', () => {
    const html = render(
      evidence({
        staleReason: '回合结束后工作区已变化（HEAD 或工作区 diff 与记录时不同）：/repo/app',
        checks: [{ ...evidence().checks[0]!, status: 'stale' }]
      })
    )
    expect(html).toContain('已过期')
    expect(html).toContain('回合结束后工作区已变化')
    expect(html).toContain('pnpm test')
    expect(html).toContain('src/a.ts')
  })

  it('shows an empty state when the turn left no files, screenshots or checks', () => {
    const html = render(evidence({ files: [], screenshots: [], checks: [] }))
    expect(html).toContain('这一回合没有文件改动、截图或检查。')
    expect(html).not.toContain('浏览器截图')
    expect(html).not.toContain('查看 Diff')
  })

  it('keeps revisions visible for a turn that changed nothing', () => {
    const html = render(
      evidence({
        repos: [
          {
            path: '/repo/app',
            worktreePath: '/wt/app',
            beforeHead: 'aaaaaaa1',
            beforeDiffHash: 'same',
            afterHead: 'aaaaaaa1',
            afterDiffHash: 'same'
          }
        ],
        files: [],
        screenshots: [],
        checks: []
      })
    )
    expect(html).toContain('无变化')
    expect(html).toContain('这一回合没有文件改动、截图或检查。')
  })

  it('marks changed files with their change kind before opening the diff', () => {
    const html = render(evidence())
    expect(html).toContain('data-change="update"')
    expect(html).toContain('class="turn-evidence-file-kind"')
    expect(html).toContain('>M<')
    expect(html).toContain('· 修改')
  })

  it('hides test files from the recorded file list', () => {
    const html = render(
      evidence({
        files: [
          { path: '/wt/app/Scripts/delivery.sql', project: '/repo/app', change: 'add', additions: 2, deletions: 0 },
          { path: '/wt/app/Code/Tests/Regression/seed.sql', project: '/repo/app', change: 'add', additions: 4, deletions: 0 }
        ]
      })
    )
    expect(html).toContain('delivery.sql')
    expect(html).not.toContain('seed.sql')
  })

  it('shows failed and interrupted turns as they ended', () => {
    expect(render(evidence({ state: 'failed' }))).toContain('失败')
    expect(render(evidence({ state: 'interrupted' }))).toContain('中断')
  })
})
