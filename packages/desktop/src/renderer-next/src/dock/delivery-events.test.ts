import { describe, expect, it } from 'vitest'
import { DELIVERY_VIEWS, requestedDeliveryView, submitErrorMessage } from './delivery-events'

describe('requestedDeliveryView', () => {
  it('reads the view a turn card asks for', () => {
    expect(requestedDeliveryView({ view: 'check' })).toBe('check')
    for (const view of DELIVERY_VIEWS) expect(requestedDeliveryView({ view })).toBe(view)
  })

  it('ignores an unknown view or an event without one', () => {
    expect(requestedDeliveryView({ view: 'missing' })).toBeNull()
    expect(requestedDeliveryView({ tab: 'check' })).toBeNull()
    expect(requestedDeliveryView('check')).toBeNull()
    expect(requestedDeliveryView(null)).toBeNull()
    expect(requestedDeliveryView(undefined)).toBeNull()
  })
})

describe('submitErrorMessage', () => {
  it('explains what a failed check did and what the user can do next', () => {
    expect(submitErrorMessage('check-failed')).toContain('失败的命令和输出已发给 Agent')
    expect(submitErrorMessage('check-running')).toContain('请等待')
    expect(submitErrorMessage('no-check')).toContain('没有配置检查命令')
    expect(submitErrorMessage('check-not-started')).toContain('worktree')
    expect(submitErrorMessage('check-nothing-chosen')).toContain('刷新')
    expect(submitErrorMessage('pull-request-rerun-unsupported')).toContain('托管平台')
    expect(submitErrorMessage('agent-working')).toContain('结束后')
    expect(submitErrorMessage('project-config-untrusted')).toContain('信任')
  })

  it('leaves unknown reasons to the raw error message', () => {
    expect(submitErrorMessage('not-a-reason')).toBeNull()
    expect(submitErrorMessage(null)).toBeNull()
  })
})
