import { randomUUID } from 'node:crypto'
import type { Page } from 'playwright-core'
import { BrowserPageContext } from '@antumi/protocol'
import { HostError } from './host-error'
import { annotateBrowserPage } from './browser-annotation-page.js'

// 页面内标注返回的标记区域，单位是 CSS 像素、相对可视区域左上角。
export type AnnotationRect = { x: number; y: number; width: number; height: number }
export type AnnotationViewport = { width: number; height: number }

// 屏幕截图的最小可裁剪尺寸：小于 3px 的框多半是误触，不值得发给 Agent。
const MIN_MARK_SIZE = 3
// 标注截图在标记四周多留一点空间，框线不会被裁掉一半。
export const ANNOTATION_CLIP_PADDING = 8
// 与交互选择器一致的超时：用户迟迟不发送时，页面不应永远被标注层盖住。
const ANNOTATION_TIMEOUT_MINUTES = 5

const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)

// 反向拖拽（从右下往左上）也要得到正的宽高。
export function normalizeRect(startX: number, startY: number, endX: number, endY: number): AnnotationRect {
  return {
    x: Math.min(startX, endX),
    y: Math.min(startY, endY),
    width: Math.abs(endX - startX),
    height: Math.abs(endY - startY)
  }
}

export function isUsableRect(rect: AnnotationRect): boolean {
  return rect.width >= MIN_MARK_SIZE && rect.height >= MIN_MARK_SIZE
}

// 把页面坐标裁剪到可视区域内：选区或元素可能有一半在屏幕外。
export function clampRect(rect: AnnotationRect, viewport: AnnotationViewport): AnnotationRect {
  const left = Math.max(0, Math.min(rect.x, viewport.width))
  const top = Math.max(0, Math.min(rect.y, viewport.height))
  const right = Math.max(left, Math.min(rect.x + rect.width, viewport.width))
  const bottom = Math.max(top, Math.min(rect.y + rect.height, viewport.height))
  return { x: left, y: top, width: right - left, height: bottom - top }
}

export function unionRects(rects: readonly AnnotationRect[]): AnnotationRect | null {
  if (!rects.length) return null
  let left = Number.POSITIVE_INFINITY
  let top = Number.POSITIVE_INFINITY
  let right = Number.NEGATIVE_INFINITY
  let bottom = Number.NEGATIVE_INFINITY
  for (const rect of rects) {
    left = Math.min(left, rect.x)
    top = Math.min(top, rect.y)
    right = Math.max(right, rect.x + rect.width)
    bottom = Math.max(bottom, rect.y + rect.height)
  }
  return { x: left, y: top, width: right - left, height: bottom - top }
}

// 截图裁剪区域：先去掉屏幕外的残缺标记，再合并并留白。没有任何可用标记时返回 null，
// 调用方据此拒绝发送，而不是拿一张没有标注的截图冒充结果。
export function annotationClip(
  marks: readonly AnnotationRect[],
  viewport: AnnotationViewport,
  padding = ANNOTATION_CLIP_PADDING
): AnnotationRect | null {
  if (!finite(viewport.width) || !finite(viewport.height) || viewport.width <= 0 || viewport.height <= 0) return null
  const visible = marks.filter((rect) => isRect(rect)).map((rect) => clampRect(rect, viewport)).filter(isUsableRect)
  const union = unionRects(visible)
  if (!union) return null
  const left = Math.floor(Math.max(0, union.x - padding))
  const top = Math.floor(Math.max(0, union.y - padding))
  const right = Math.ceil(Math.min(viewport.width, union.x + union.width + padding))
  const bottom = Math.ceil(Math.min(viewport.height, union.y + union.height + padding))
  const clip = { x: left, y: top, width: right - left, height: bottom - top }
  return isUsableRect(clip) ? clip : null
}

function isRect(value: unknown): value is AnnotationRect {
  if (typeof value !== 'object' || value === null) return false
  return finite(Reflect.get(value, 'x')) && finite(Reflect.get(value, 'y')) &&
    finite(Reflect.get(value, 'width')) && finite(Reflect.get(value, 'height'))
}

// 页面脚本的返回值全部来自被检查页面，逐字段校验后才用于裁剪与截图。
export type AnnotationPick = { context: unknown; marks: AnnotationRect[]; viewport: AnnotationViewport }

export function annotationPick(value: unknown): AnnotationPick | null {
  if (typeof value !== 'object' || value === null) return null
  const context = Reflect.get(value, 'context')
  const marks = Reflect.get(value, 'marks')
  const viewport = Reflect.get(value, 'viewport')
  if (typeof context !== 'object' || context === null || !Array.isArray(marks)) return null
  if (typeof viewport !== 'object' || viewport === null) return null
  const width = Reflect.get(viewport, 'width')
  const height = Reflect.get(viewport, 'height')
  if (!finite(width) || !finite(height) || width <= 0 || height <= 0) return null
  return { context, marks: marks.filter(isRect), viewport: { width, height } }
}

// 真实页面上的标注：先由页面内的浮动调色板收集元素/区域/画笔标记与备注，再按标记范围
// 截取一张带标记的页面图。备注随上下文一起交给上层的浏览器面板。
export class BrowserAnnotation {
  private key: string | null = null
  get active(): boolean { return this.key !== null }

  constructor(private readonly page: () => Page) {}

  async cancel(): Promise<void> {
    const key = this.key
    if (!key) return
    await this.callHook(key, '')
  }

  // 发送或取消后页面里的标注层都会被移除：标注只在本次操作期间存在，不写回页面。
  private async callHook(key: string, suffix: '' | '_cleanup'): Promise<void> {
    const name = key + suffix
    await this.page()
      .locator(':root')
      .evaluate((_root, hook) => {
        const run: unknown = Reflect.get(globalThis, hook)
        if (typeof run === 'function') run()
        Reflect.deleteProperty(globalThis, hook)
      }, name)
      .catch(() => {})
  }

  async capture(accent = 'Highlight'): Promise<(Omit<BrowserPageContext, 'image'> & { jpeg: string }) | null> {
    if (this.active) throw new HostError('browser-capture-active', '请先完成或取消当前标注')
    const page = this.page()
    const key = '__antumi_annotation_' + randomUUID().replaceAll('-', '')
    this.key = key
    try {
      const picked = await page.locator(':root')
        .evaluate(annotateBrowserPage, { key, accent, timeoutMs: ANNOTATION_TIMEOUT_MINUTES * 60_000 })
        .catch((error: unknown) => {
          if (error instanceof Error && /navigat|destroyed|closed/i.test(error.message)) return null
          throw error
        })
      const result = annotationPick(picked)
      if (!result) return null
      const clip = annotationClip(result.marks, result.viewport)
      if (!clip) return null
      const context = BrowserPageContext.omit({ image: true }).parse(result.context)
      // 截图失败就抛错：面板会明确提示失败，不会补一张看似成功的图或留下标注。
      const jpeg = await page.screenshot({ type: 'jpeg', quality: 80, scale: 'css', clip })
      return { ...context, jpeg: jpeg.toString('base64') }
    } finally {
      this.key = null
      // 页面脚本在 resolve 时保留标记等宿主截图；截图完成或失败后都必须清理。
      await this.callHook(key, '_cleanup')
    }
  }
}
