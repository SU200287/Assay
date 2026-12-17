import { expect, it } from 'vitest'
import { reviewIssues, offlineSummary } from './evidence-review'

it('未检查、失败、过期和未完成都不能通过本轮预检', () => {
  const good = { state: 'completed' as const, staleReason: null, checks: [{ status: 'passed' as const, exitCode: 0 }] }
  expect(reviewIssues(good)).toEqual([])
  expect(reviewIssues({ ...good, checks: [] })).toHaveLength(1)
  expect(reviewIssues({ ...good, staleReason: '工作区已变化', state: 'interrupted' })).toHaveLength(2)
  expect(reviewIssues({ ...good, checks: [{ status: 'failed', exitCode: 1 }, ...good.checks] })).toHaveLength(1)
  expect(reviewIssues({ ...good, checks: [{ status: 'passed', exitCode: null }] })).toHaveLength(1)
})

it('可分享摘要不带原始命令、项目路径、截图或过期原因文本', () => {
  const summary = offlineSummary({
    state: 'completed',
    settledAt: 1000,
    staleReason: 'private',
    files: [{ path: 'private' }],
    screenshots: [{ id: 'private' }],
    checks: [{ status: 'failed', exitCode: 2, durationMs: 7, command: 'private' }]
  })
  expect(summary).not.toContain('private')
  expect(summary).toContain('退出码 2')
  expect(summary).toContain('过期')
})
