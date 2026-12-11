// 页面内 Agent 指针。坐标与 Playwright 动作一致（CSS 像素、相对可视区域）。
export function paintAgentCursor(root: unknown, options: {
  phase: 'move' | 'click' | 'type'
  x: number
  y: number
  fadeMs?: number
  accent?: string
}): void

export function clearAgentCursorPage(root: unknown, options: { key: string }): void
