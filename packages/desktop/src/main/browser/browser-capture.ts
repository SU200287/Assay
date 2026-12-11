import { randomUUID } from 'node:crypto'
import type { Page } from 'playwright-core'
import { BrowserPageContext, type BrowserCaptureMode } from '@antumi/protocol'
import { HostError } from './host-error'
import { captureBrowserPage } from './browser-capture-page.js'
import { BrowserAnnotation } from './browser-annotation'

export class BrowserCapture {
  private key: string | null = null
  // 区域模式已升级为真实页面标注：浮动调色板收集元素/区域/画笔标记与备注，再截取标记范围。
  private readonly annotation: BrowserAnnotation
  get active(): boolean { return this.key !== null || this.annotation.active }

  constructor(private readonly page: () => Page) {
    this.annotation = new BrowserAnnotation(page)
  }

  async cancel(): Promise<void> {
    await this.annotation.cancel()
    const key = this.key
    if (!key) return
    await this.page().locator(':root').evaluate((_root, key) => { const cancel: unknown = Reflect.get(globalThis, key); if (typeof cancel === 'function') cancel() }, key).catch(() => {})
  }

  async capture(mode: BrowserCaptureMode, accent = 'Highlight') {
    if (mode === 'region') return this.annotation.capture(accent)
    if (this.active) throw new HostError('browser-capture-active', '请先完成或取消当前选取')
    const page = this.page()
    const key = '__antumi_capture_' + randomUUID().replaceAll('-', '')
    this.key = key
    try {
      // The isolated world remains usable when DevTools replaces the page’s main context.
      const picked = await page.locator(':root').evaluate(captureBrowserPage, { mode, key, accent }).catch((error: unknown) => {
        if (error instanceof Error && /navigat|destroyed|closed/i.test(error.message)) return null
        throw error
      })
      if (!picked) return null
      const context = BrowserPageContext.omit({ image: true }).parse(picked.context)
      if (mode === 'selection') return context
      const jpeg = await page.screenshot({ type: 'jpeg', quality: 80, scale: 'css', ...(picked.clip ? { clip: picked.clip } : {}) })
      return { ...context, jpeg: jpeg.toString('base64') }
    } finally { this.key = null }
  }
}
