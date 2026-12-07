import { describe, expect, it } from 'vitest'
import { openUtilityPanel, updateUtilityPanelOrder, visibleUtilityPanelOrder, type UtilityPanelsOpen } from './utility-panel-order'

const none: UtilityPanelsOpen = { browser: false, terminal: false, ports: false, files: false, git: false, checks: false, delegation: false }

describe('utility panel order', () => {
  it('puts a newly opened panel below one already open', () => {
    const browserFirst = updateUtilityPanelOrder([], 'browser', true)
    expect(updateUtilityPanelOrder(browserFirst, 'terminal', true)).toEqual(['browser', 'terminal'])

    const terminalFirst = updateUtilityPanelOrder([], 'terminal', true)
    expect(updateUtilityPanelOrder(terminalFirst, 'browser', true)).toEqual(['terminal', 'browser'])
  })

  it('moves a closed and reopened panel to the bottom', () => {
    const closed = updateUtilityPanelOrder(['browser', 'terminal'], 'browser', false)
    expect(updateUtilityPanelOrder(closed, 'browser', true)).toEqual(['terminal', 'browser'])
  })

  it('repairs a missing order into the fixed tab order', () => {
    expect(visibleUtilityPanelOrder([], { ...none, browser: true })).toEqual(['browser'])
    expect(visibleUtilityPanelOrder(['terminal'], { ...none, browser: true, terminal: true })).toEqual(['browser', 'terminal'])
    expect(visibleUtilityPanelOrder(['browser', 'terminal'], { ...none, terminal: true })).toEqual(['terminal'])
  })
})

describe('openUtilityPanel', () => {
  it('keeps every open panel in the order they were opened', () => {
    expect(openUtilityPanel(['ports'], { ...none, ports: true }, 'terminal')).toEqual(['ports', 'terminal'])
    expect(openUtilityPanel(['browser'], { ...none, browser: true }, 'ports')).toEqual(['browser', 'ports'])
    expect(openUtilityPanel(['browser', 'terminal'], { ...none, browser: true, terminal: true }, 'ports')).toEqual(['browser', 'terminal', 'ports'])
  })

  it('leaves a panel already open where it is', () => {
    expect(openUtilityPanel(['browser', 'terminal'], { ...none, browser: true, terminal: true }, 'browser')).toEqual(['browser', 'terminal'])
  })
})
