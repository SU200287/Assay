import { describe, expect, it } from 'vitest'
import { fitDockWidth } from './dock-width'

describe('right panel width', () => {
  it('matches the grid limits on each desktop breakpoint', () => {
    expect(fitDockWidth(600, 1400)).toBe(568)
    expect(fitDockWidth(600, 1181)).toBe(420)
    expect(fitDockWidth(600, 1180)).toBe(480)
    expect(fitDockWidth(600, 1000)).toBe(360)
    expect(fitDockWidth(600, 900)).toBe(360)
  })

  it('keeps the width inside the rendered range', () => {
    expect(fitDockWidth(200, 1400)).toBe(420)
    expect(fitDockWidth(1200, 1400)).toBe(568)
    expect(fitDockWidth(1200, 1920)).toBe(900)
    expect(fitDockWidth(200, 1000)).toBe(360)
    expect(fitDockWidth(1200, 1000)).toBe(360)
  })
})
