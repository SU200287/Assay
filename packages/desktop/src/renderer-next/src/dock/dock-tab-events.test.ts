import { describe, expect, it } from 'vitest'
import { requestedDockTab, resolveDockTab } from './dock-tab-events'

const isTab = (value: string): value is 'turn' | 'files' | 'git' | 'accept' | 'terminal' =>
  ['turn', 'files', 'git', 'accept', 'terminal'].some((tab) => tab === value)

describe('dock tab events', () => {
  it('accepts a bare tab name and a { tab } detail', () => {
    expect(requestedDockTab('git')).toBe('git')
    expect(requestedDockTab({ tab: 'files' })).toBe('files')
    expect(requestedDockTab({ tab: 1 })).toBeNull()
    expect(requestedDockTab(null)).toBeNull()
  })

  it('resolves aliases before validating the target tab', () => {
    expect(resolveDockTab({ tab: 'explorer' }, isTab)).toBe('files')
    expect(resolveDockTab('worktrees', isTab)).toBe('git')
    expect(resolveDockTab({ tab: 'check' }, isTab)).toBe('accept')
    expect(resolveDockTab({ tab: 'files' }, isTab)).toBe('files')
  })

  it('refuses tabs the dock does not have', () => {
    expect(resolveDockTab({ tab: 'not-a-tab' }, isTab)).toBeNull()
    expect(resolveDockTab({}, isTab)).toBeNull()
    expect(resolveDockTab(undefined, isTab)).toBeNull()
  })
})
