import { describe, expect, it } from 'vitest'
import {
  AGENT_CURSOR_FADE_MS,
  canShowAgentCursor,
  clampCursorPoint,
  cursorPhaseForAction,
  isCursorVisible,
  pointFromBox
} from './agent-cursor'

describe('pointFromBox', () => {
  it('uses the element centre, which is where Playwright clicks', () => {
    expect(pointFromBox({ x: 10, y: 20, width: 100, height: 40 })).toEqual({ x: 60, y: 40 })
    expect(pointFromBox({ x: 0, y: 0, width: 1, height: 1 })).toEqual({ x: 0.5, y: 0.5 })
  })

  it('does not invent a point for a hidden or missing element', () => {
    expect(pointFromBox(null)).toBeNull()
    expect(pointFromBox({ x: 10, y: 20, width: 0, height: 40 })).toBeNull()
    expect(pointFromBox({ x: 10, y: 20, width: Number.NaN, height: 40 })).toBeNull()
  })
})

describe('clampCursorPoint', () => {
  const viewport = { width: 800, height: 600 }

  it('keeps a real point on screen', () => {
    expect(clampCursorPoint({ x: 120, y: 80 }, viewport)).toEqual({ x: 120, y: 80 })
    expect(clampCursorPoint({ x: -20, y: 700 }, viewport)).toEqual({ x: 0, y: 600 })
    expect(clampCursorPoint({ x: Number.NaN, y: 10 }, viewport)).toBeNull()
    expect(clampCursorPoint({ x: 10, y: 10 }, { width: 0, height: 600 })).toBeNull()
  })
})

describe('isCursorVisible', () => {
  it('fades on its own once the action is over', () => {
    expect(isCursorVisible(1_000, 1_000)).toBe(true)
    expect(isCursorVisible(1_000, 1_000 + AGENT_CURSOR_FADE_MS - 1)).toBe(true)
    expect(isCursorVisible(1_000, 1_000 + AGENT_CURSOR_FADE_MS)).toBe(false)
    expect(isCursorVisible(1_000, 999)).toBe(false)
    expect(isCursorVisible(Number.NaN, 1_000)).toBe(false)
  })
})

describe('cursorPhaseForAction', () => {
  it('distinguishes a click, typing and a plain move', () => {
    expect(cursorPhaseForAction('click')).toBe('click')
    expect(cursorPhaseForAction('select')).toBe('click')
    expect(cursorPhaseForAction('upload')).toBe('click')
    expect(cursorPhaseForAction('type')).toBe('type')
    expect(cursorPhaseForAction('hover')).toBe('move')
    expect(cursorPhaseForAction('scroll')).toBe('move')
    expect(cursorPhaseForAction('drag')).toBe('move')
  })
})

describe('canShowAgentCursor', () => {
  it('is off without a tab, in DevTools, or on a closed page', () => {
    expect(canShowAgentCursor(null, false)).toBe(false)
    expect(canShowAgentCursor(undefined, false)).toBe(false)
    expect(canShowAgentCursor({ debugging: true }, false)).toBe(false)
    expect(canShowAgentCursor({}, true)).toBe(false)
    expect(canShowAgentCursor({}, false)).toBe(true)
    expect(canShowAgentCursor({ debugging: false }, false)).toBe(true)
  })
})
