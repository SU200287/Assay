import type { Page } from 'playwright-core'
import { clearAgentCursorPage, paintAgentCursor } from './agent-cursor-page.js'

// 指针动作的三种可见状态：移动、点击、输入。只在动作真实发生的位置显示，不猜测坐标。
export type AgentCursorPhase = 'move' | 'click' | 'type'
export type AgentCursorPoint = { phase: AgentCursorPhase; x: number; y: number }
export type AgentCursorBox = { x: number; y: number; width: number; height: number }
export type AgentCursorSink = (point: AgentCursorPoint) => void

// 一次动作的指针停留时间；下一动作会重置它，轮次结束后自然淡出。
export const AGENT_CURSOR_FADE_MS = 900
// 页面内只保留一个指针层，其键名供宿主清理时使用。
export const AGENT_CURSOR_KEY = '__antumi_agent_cursor'
// 页面内无法读取应用的 CSS token，指针使用一个与界面强调色接近的中性蓝。
const AGENT_CURSOR_ACCENT = '#2563eb'

// 元素的可点击中心：Playwright 的 boundingBox 是元素在页面中的 CSS 像素位置。
export function pointFromBox(box: AgentCursorBox | null | undefined): { x: number; y: number } | null {
  if (!box) return null
  if (!Number.isFinite(box.x) || !Number.isFinite(box.y) || !Number.isFinite(box.width) || !Number.isFinite(box.height)) return null
  if (box.width <= 0 || box.height <= 0) return null
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
}

export function clampCursorPoint(point: { x: number; y: number }, viewport: { width: number; height: number }): { x: number; y: number } | null {
  if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) return null
  if (!Number.isFinite(viewport.width) || !Number.isFinite(viewport.height) || viewport.width <= 0 || viewport.height <= 0) return null
  return {
    x: Math.min(Math.max(0, point.x), viewport.width),
    y: Math.min(Math.max(0, point.y), viewport.height)
  }
}

// 指针是否还应该显示：过了淡出时间就不再画，避免 Agent 停止后留下一个静止的假指针。
export function isCursorVisible(shownAt: number, now: number, fadeMs = AGENT_CURSOR_FADE_MS): boolean {
  return Number.isFinite(shownAt) && Number.isFinite(now) && now >= shownAt && now - shownAt < fadeMs
}

// 哪些浏览器动作有真实坐标可以显示；没有坐标的动作（按键、等待、求值）不画指针。
export function cursorPhaseForAction(action: 'click' | 'hover' | 'type' | 'select' | 'scroll' | 'drag' | 'upload'): AgentCursorPhase {
  if (action === 'click' || action === 'select' || action === 'upload') return 'click'
  if (action === 'type') return 'type'
  return 'move'
}

// 指针只画在真实存在、未被开发者工具接管的页面上。
export function canShowAgentCursor(tab: { debugging?: boolean } | null | undefined, pageClosed: boolean): boolean {
  if (!tab) return false
  return tab.debugging !== true && !pageClosed
}

// 指针画在被检查页面自己的 DOM 里，因此坐标就是页面坐标，不需要跨进程换算。
export function showAgentCursor(page: Page, point: AgentCursorPoint): void {
  void page
    .locator(':root')
    .evaluate(paintAgentCursor, { ...point, fadeMs: AGENT_CURSOR_FADE_MS, accent: AGENT_CURSOR_ACCENT })
    .catch(() => {})
}

export async function clearAgentCursor(page: Page): Promise<void> {
  await page
    .locator(':root')
    .evaluate(clearAgentCursorPage, { key: AGENT_CURSOR_KEY })
    .catch(() => {})
}
