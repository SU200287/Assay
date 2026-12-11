import { describe, expect, it } from 'vitest'
import { placeFieldSelectMenu } from './field-select-position'

describe('field select menu placement', () => {
  it('opens downward when there is room below', () => {
    const placement = placeFieldSelectMenu(
      { top: 100, bottom: 130, left: 40, width: 220 },
      { width: 1280, height: 800 }
    )
    expect(placement).toEqual({ top: 134, bottom: null, left: 40, width: 240, maxHeight: 280 })
  })

  it('flips upward near the bottom and limits the height to the space above', () => {
    const placement = placeFieldSelectMenu(
      { top: 200, bottom: 230, left: 40, width: 220 },
      { width: 1280, height: 260 }
    )
    expect(placement.top).toBeNull()
    expect(placement.bottom).toBe(64)
    expect(placement.maxHeight).toBe(188)
  })

  it('prefers the roomier side when neither fits a full menu', () => {
    const placement = placeFieldSelectMenu(
      { top: 500, bottom: 530, left: 40, width: 220 },
      { width: 1280, height: 700 }
    )
    expect(placement.top).toBeNull()
    expect(placement.bottom).toBe(204)
    expect(placement.maxHeight).toBe(280)
  })

  it('keeps the menu inside a narrow viewport', () => {
    const placement = placeFieldSelectMenu(
      { top: 20, bottom: 50, left: 60, width: 260 },
      { width: 300, height: 400 }
    )
    expect(placement.width).toBe(260)
    expect(placement.left).toBe(32)
    expect(placement.maxHeight).toBe(280)
  })

  it('never returns a negative height when neither side fits', () => {
    const placement = placeFieldSelectMenu(
      { top: 2, bottom: 6, left: 10, width: 100 },
      { width: 120, height: 10 }
    )
    expect(placement.maxHeight).toBe(0)
    expect(placement.width).toBeGreaterThanOrEqual(0)
  })
})
