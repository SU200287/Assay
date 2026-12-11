// 右栏页签的 DOM 关联与键盘移动规则。放在纯函数里，UI 只负责套用，
// 避免 ARIA id、roving tabindex 和方向键各写一份而逐渐漂移。

// 页签和它控制的面板共用这两个 id；一个会话里同时只有一个面板在 DOM 中。
export function dockTabDomId(tab: string): string {
  return `dock-tab-${tab}`
}

export function dockPanelDomId(tab: string): string {
  return `dock-panel-${tab}`
}

// 交付页的内层视图也有自己的页签，id 与右栏主页签区分开。
export function deliveryTabDomId(view: string): string {
  return `dock-delivery-tab-${view}`
}

// 只有当前页签进入 Tab 键顺序，其余用 -1；左右方向键在组内移动焦点。
export function rovingTabIndex(active: string, tab: string): 0 | -1 {
  return active === tab ? 0 : -1
}

// 方向键/Home/End 的目标下标。未知键返回 null，让调用方保留浏览器默认行为；
// 当前下标不在列表里（例如任务消失后交付页签被移除）时按首项处理。
export function nextDockTabIndex(currentIndex: number, count: number, key: string): number | null {
  if (count <= 0) return null
  const base = currentIndex >= 0 && currentIndex < count ? currentIndex : 0
  switch (key) {
    case 'ArrowRight':
      return (base + 1) % count
    case 'ArrowLeft':
      return (base - 1 + count) % count
    case 'Home':
      return 0
    case 'End':
      return count - 1
    default:
      return null
  }
}
