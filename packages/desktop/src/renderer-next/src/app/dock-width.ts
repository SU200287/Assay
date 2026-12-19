/** 三栏壳层的外框内边距、列间距与分隔条偏移。保持与 shell.css 的 .frame 数值一致。 */
export const FRAME_PAD = 10
export const FRAME_GAP = 10
/** 分隔条中线到视口右缘的额外距离：右内边距 + 半条列间距。 */
export const DOCK_RESIZER_INSET = FRAME_PAD + FRAME_GAP / 2

export const SIDEBAR_WIDTH = 280
export const SIDEBAR_WIDTH_COMPACT = 220
export const SIDEBAR_RAIL_WIDTH = 64

/** 侧栏当前占用的列宽：收起时是 64px 图标轨，窄窗仍沿用 220px 抽屉宽度计算。 */
export function sidebarWidthFor(windowWidth: number, collapsed: boolean): number {
  if (collapsed) return SIDEBAR_RAIL_WIDTH
  return windowWidth <= 1180 ? SIDEBAR_WIDTH_COMPACT : SIDEBAR_WIDTH
}

/** 保持拖动、启动恢复和 CSS 网格使用相同的右栏约束。 */
export function fitDockWidth(
  value: number,
  windowWidth: number,
  sidebarWidth = sidebarWidthFor(windowWidth, false)
): number {
  const compact = windowWidth <= 1180
  const minimum = compact ? 360 : 420
  const centerMinimum = compact ? 480 : 560
  const chrome = FRAME_PAD * 2 + FRAME_GAP * 2 + sidebarWidth + centerMinimum
  const maximum = Math.max(minimum, Math.min(900, windowWidth - chrome))
  return Math.min(maximum, Math.max(minimum, value))
}

/**
 * 拖动分隔条时直接写进 grid-template-columns 的列宽。
 *
 * 拖动过程不能逐帧改根节点的 CSS 变量：自定义属性继承到整棵树，每帧都会触发全页样式重算，
 * 大段会话输出时正是拖动卡顿的来源。改成内联网格列只重排网格子项，松手后再提交一次变量。
 */
export function dockDragColumns(
  width: number,
  windowWidth: number,
  sidebarWidth = sidebarWidthFor(windowWidth, false)
): string {
  return `${sidebarWidth}px minmax(0, 1fr) ${fitDockWidth(width, windowWidth, sidebarWidth)}px`
}

/** 分隔条相对视口右边的偏移，拖动时直接写到 resizer.style.right。 */
export function dockResizerRight(width: number): string {
  return `${width + DOCK_RESIZER_INSET}px`
}
