import { describe, expect, it } from 'vitest'
import { dockDragColumns, dockResizerRight, fitDockWidth, sidebarWidthFor } from './dock-width'

describe('right panel width', () => {
  it('matches the grid limits on each desktop breakpoint', () => {
    expect(fitDockWidth(600, 1400)).toBe(520)
    expect(fitDockWidth(600, 1181)).toBe(420)
    expect(fitDockWidth(600, 1180)).toBe(440)
    expect(fitDockWidth(600, 1000)).toBe(360)
    expect(fitDockWidth(600, 900)).toBe(360)
  })

  it('keeps the width inside the rendered range', () => {
    expect(fitDockWidth(200, 1400)).toBe(420)
    expect(fitDockWidth(1200, 1400)).toBe(520)
    expect(fitDockWidth(1200, 1920)).toBe(900)
    expect(fitDockWidth(200, 1000)).toBe(360)
    expect(fitDockWidth(1200, 1000)).toBe(360)
  })

  it('builds inline grid columns matching the responsive frame layout', () => {
    expect(dockDragColumns(600, 1400)).toBe('280px minmax(0, 1fr) 520px')
    expect(dockDragColumns(500, 1181)).toBe('280px minmax(0, 1fr) 420px')
    expect(dockDragColumns(600, 1180)).toBe('220px minmax(0, 1fr) 440px')
    expect(dockDragColumns(200, 1000)).toBe('220px minmax(0, 1fr) 360px')
  })

  it('offsets the resizer by padding and half the column gap', () => {
    expect(dockResizerRight(600)).toBe('615px')
  })

  it('widens the dock when the sidebar collapses to an icon rail', () => {
    expect(sidebarWidthFor(1400, false)).toBe(280)
    expect(sidebarWidthFor(1000, false)).toBe(220)
    expect(sidebarWidthFor(1400, true)).toBe(64)
    expect(fitDockWidth(900, 1400, 64)).toBe(736)
    expect(dockDragColumns(600, 1400, 64)).toBe('64px minmax(0, 1fr) 600px')
  })
})
