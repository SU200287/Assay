import { describe, expect, it } from 'vitest'
import type { BrowserTab } from '@antumi/protocol'
import { browserTabLabel, browserTabOwner, pickBrowserTab } from './browser-tabs'

function tab(id: string, overrides: Partial<BrowserTab> = {}): BrowserTab {
  return {
    id,
    conversationId: null,
    url: 'https://example.com',
    title: '',
    loading: false,
    active: false,
    userDriving: false,
    agentActing: false,
    viewport: null,
    createdAt: 0,
    ...overrides
  }
}

describe('browser tabs', () => {
  it('prefers a requested tab, then the current one, then the active tab', () => {
    const tabs = [tab('a'), tab('b', { active: true }), tab('c')]
    expect(pickBrowserTab(tabs, 'a', 'c')).toBe('c')
    expect(pickBrowserTab(tabs, 'a', 'missing')).toBe('a')
    expect(pickBrowserTab(tabs, null)).toBe('b')
    expect(pickBrowserTab([], null)).toBeNull()
  })

  it('labels a page and tells user, shared and agent tabs apart', () => {
    expect(browserTabLabel(tab('a', { title: ' Dashboard ' }))).toBe('Dashboard')
    expect(browserTabLabel(tab('a', { url: 'https://example.com/path' }))).toBe('example.com')
    expect(browserTabOwner(tab('a'), [])).toEqual({ short: '我的', title: '你自己的标签页，Agent 看不到' })
    expect(
      browserTabOwner(tab('a', { conversationId: 'c1' }), [{ id: 'c1', title: '登录修复' }])
    ).toEqual({ short: 'Agent', title: '会话的标签页：登录修复' })
    expect(
      browserTabOwner(tab('a', { conversationId: 'c1', userOwned: true }), [{ id: 'c1', title: '登录修复' }])
    ).toEqual({ short: '共享', title: '共享给你的会话：登录修复' })
  })
})
