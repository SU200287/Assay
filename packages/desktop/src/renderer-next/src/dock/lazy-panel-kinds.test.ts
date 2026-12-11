import { describe, expect, it } from 'vitest'
import { DELIVERY_VIEWS } from './delivery-events'
import { deliveryPanelKinds, panelKindsForTab } from './lazy-panel-kinds'

describe('dock lazy activation map', () => {
  it('gives every visible dock tab a preload target or an explicit empty list', () => {
    const visibleTabs = ['turn', 'files', 'git', 'tfs', 'terminal', 'browser', 'accept']
    for (const tab of visibleTabs) {
      expect(Array.isArray(panelKindsForTab(tab, 'accept'))).toBe(true)
    }
    expect(panelKindsForTab('turn', 'accept')).toEqual(['agent'])
    expect(panelKindsForTab('terminal', 'accept')).toEqual(['terminal', 'ports'])
    expect(panelKindsForTab('browser', 'accept')).toEqual(['browser'])
    expect(panelKindsForTab('git', 'accept')).toEqual(['worktrees'])
    // TFS 面板是直接导入的小组件，不另建分块。
    expect(panelKindsForTab('tfs', 'accept')).toEqual([])
    // 文件页与验收总览没有独立的分块，打开时不应发起额外请求。
    expect(panelKindsForTab('files', 'accept')).toEqual([])
    expect(panelKindsForTab('accept', 'accept')).toEqual([])
    expect(panelKindsForTab('accept', 'check')).toEqual([])
    expect(panelKindsForTab('unknown', 'accept')).toEqual([])
  })

  it('maps each delivery view to its own evidence panel', () => {
    expect(deliveryPanelKinds('guide')).toEqual(['review-guide'])
    expect(deliveryPanelKinds('chain')).toEqual(['task-chain'])
    expect(deliveryPanelKinds('pr')).toEqual(['pull-requests'])
    expect(deliveryPanelKinds('accept')).toEqual([])
    expect(deliveryPanelKinds('check')).toEqual([])
    for (const view of DELIVERY_VIEWS) {
      expect(panelKindsForTab('accept', view)).toEqual(deliveryPanelKinds(view))
    }
  })

  it('never asks for the same chunk twice in one activation', () => {
    for (const tab of ['turn', 'files', 'git', 'tfs', 'terminal', 'browser', 'accept']) {
      for (const view of DELIVERY_VIEWS) {
        const kinds = panelKindsForTab(tab, view)
        expect(new Set(kinds).size).toBe(kinds.length)
      }
    }
  })
})
