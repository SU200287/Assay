import { describe, expect, it } from 'vitest'
import type { BrowserStatus, BrowserTab } from '@antumi/protocol'
import { browserAnnotationGate, browserOwnership } from './browser-capabilities'

const ready: BrowserStatus = { state: 'ready', running: true }

function tab(overrides: Partial<BrowserTab> = {}): BrowserTab {
  return {
    id: '00000000-0000-4000-8000-000000000001',
    conversationId: null,
    url: 'https://example.com',
    title: 'Example',
    loading: false,
    active: true,
    userDriving: false,
    agentActing: false,
    viewport: null,
    handoff: null,
    createdAt: 0,
    ...overrides
  }
}

describe('browserAnnotationGate', () => {
  it('opens on a ready tab that nobody else is using', () => {
    expect(browserAnnotationGate(tab(), { status: ready, capturing: false, busy: false })).toEqual({ allowed: true })
  })

  it('is gated by the browser, DevTools and the Agent', () => {
    expect(browserAnnotationGate(null, { status: ready, capturing: false, busy: false })).toEqual({ allowed: false, reason: 'no-tab' })
    expect(browserAnnotationGate(tab(), { status: { state: 'app-closed', running: false }, capturing: false, busy: false })).toEqual({ allowed: false, reason: 'not-ready' })
    expect(browserAnnotationGate(tab({ debugging: true }), { status: ready, capturing: false, busy: false })).toEqual({ allowed: false, reason: 'debugging' })
    expect(browserAnnotationGate(tab({ agentActing: true }), { status: ready, capturing: false, busy: false })).toEqual({ allowed: false, reason: 'agent-busy' })
  })

  it('is gated while the panel is already busy or working a handoff', () => {
    expect(browserAnnotationGate(tab(), { status: ready, capturing: true, busy: false })).toEqual({ allowed: false, reason: 'busy' })
    expect(browserAnnotationGate(tab(), { status: ready, capturing: false, busy: true })).toEqual({ allowed: false, reason: 'busy' })
    expect(browserAnnotationGate(tab({ handoff: { id: 'h', tabId: tab().id, state: 'user-driving', reason: 'otp', message: null, target: null, requestedAt: 0, resumeWhen: null, resumedAt: null } }), { status: ready, capturing: false, busy: false }))
      .toEqual({ allowed: false, reason: 'handoff' })
  })

  it('stays open when the user is at the wheel of their own tab', () => {
    expect(browserAnnotationGate(tab({ userDriving: true, userOwned: true }), { status: ready, capturing: false, busy: false })).toEqual({ allowed: true })
  })
})

describe('browserOwnership', () => {
  it('names who is acting, with annotation taking precedence', () => {
    expect(browserOwnership(null, false)).toBe('idle')
    expect(browserOwnership(tab(), false)).toBe('idle')
    expect(browserOwnership(tab({ agentActing: true }), false)).toBe('agent')
    expect(browserOwnership(tab({ userDriving: true }), false)).toBe('user')
    expect(browserOwnership(tab({ userOwned: true }), false)).toBe('user')
    expect(browserOwnership(tab({ agentActing: true }), true)).toBe('annotation')
  })
})
