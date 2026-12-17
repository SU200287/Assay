/** 保持拖动、启动恢复和 CSS 网格使用相同的右栏约束。 */
export function fitDockWidth(value: number, windowWidth: number): number {
  const compact = windowWidth <= 1180
  const minimum = compact ? 360 : 420
  const centerMinimum = compact ? 480 : 560
  const maximum = Math.max(minimum, Math.min(900, windowWidth - (compact ? 220 : 272) - centerMinimum))
  return Math.min(maximum, Math.max(minimum, value))
}
