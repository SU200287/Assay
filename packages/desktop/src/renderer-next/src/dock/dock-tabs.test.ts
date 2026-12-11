import { describe, expect, it } from 'vitest'
import {
  deliveryTabDomId,
  dockPanelDomId,
  dockTabDomId,
  nextDockTabIndex,
  rovingTabIndex
} from './dock-tabs'

describe('dock tab semantics', () => {
  it('wraps arrow navigation and honours Home/End', () => {
    expect(nextDockTabIndex(0, 5, 'ArrowRight')).toBe(1)
    expect(nextDockTabIndex(4, 5, 'ArrowRight')).toBe(0)
    expect(nextDockTabIndex(0, 5, 'ArrowLeft')).toBe(4)
    expect(nextDockTabIndex(2, 5, 'Home')).toBe(0)
    expect(nextDockTabIndex(2, 5, 'End')).toBe(4)
  })

  it('leaves other keys to the browser and handles an empty tablist', () => {
    expect(nextDockTabIndex(2, 5, 'Enter')).toBeNull()
    expect(nextDockTabIndex(2, 5, 'ArrowUp')).toBeNull()
    expect(nextDockTabIndex(0, 0, 'ArrowRight')).toBeNull()
  })

  it('falls back to the first tab when the active tab is no longer visible', () => {
    expect(nextDockTabIndex(-1, 5, 'ArrowRight')).toBe(1)
    expect(nextDockTabIndex(-1, 5, 'ArrowLeft')).toBe(4)
    expect(nextDockTabIndex(9, 5, 'End')).toBe(4)
  })

  it('keeps exactly one dock tab in the Tab order', () => {
    expect(rovingTabIndex('git', 'git')).toBe(0)
    expect(rovingTabIndex('git', 'files')).toBe(-1)
  })

  it('gives tabs, panels and delivery views stable distinct ids', () => {
    expect(dockTabDomId('git')).toBe('dock-tab-git')
    expect(dockPanelDomId('git')).toBe('dock-panel-git')
    expect(deliveryTabDomId('guide')).toBe('dock-delivery-tab-guide')
    expect(dockTabDomId('git')).not.toBe(dockPanelDomId('git'))
  })
})
