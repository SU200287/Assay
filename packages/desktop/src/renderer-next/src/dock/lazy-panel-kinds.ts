// 哪些面板分块会随页签按需加载。抽成纯映射，测试可以保证每个可见页签都有对应入口，
// 同时让 RealDock 只在指针悬停/键盘聚焦时预取，而不是首屏加载全部代码。
import type { DeliveryView } from './delivery-events'

export type DockPanelKind =
  | 'agent'
  | 'browser'
  | 'terminal'
  | 'ports'
  | 'pull-requests'
  | 'review-guide'
  | 'task-chain'
  | 'worktrees'

// 交付页内层视图对应的分块；accept/check 只读已有数据，不需要额外分块。
export function deliveryPanelKinds(delivery: DeliveryView): readonly DockPanelKind[] {
  switch (delivery) {
    case 'guide':
      return ['review-guide']
    case 'chain':
      return ['task-chain']
    case 'pr':
      return ['pull-requests']
    default:
      return []
  }
}

// 右栏页签可能在打开前预取哪些分块：
// - 本轮：子执行折叠区里是 AgentPanel；折叠时仍可先取模块，打开即用。
// - 终端：xterm 与端口列表。
// - 浏览器：浏览器面板。
// - Git：工作树折叠区（只在分支视图出现，预取失败也由边界兜底）。
// - 交付：按当前内层视图取对应证据面板。
export function panelKindsForTab(tab: string, delivery: DeliveryView = 'accept'): readonly DockPanelKind[] {
  switch (tab) {
    case 'turn':
      return ['agent']
    case 'terminal':
      return ['terminal', 'ports']
    case 'browser':
      return ['browser']
    case 'git':
      return ['worktrees']
    case 'accept':
      return deliveryPanelKinds(delivery)
    default:
      return []
  }
}
