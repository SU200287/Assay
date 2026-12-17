import type { BrowserViewport } from '@antumi/protocol'

export const BROWSER_VIEWPORTS = [
  { id: 'panel', label: '跟随面板', viewport: null },
  { id: 'phone', label: '手机 390×844', viewport: { width: 390, height: 844 } },
  { id: 'tablet', label: '平板 768×1024', viewport: { width: 768, height: 1024 } },
  { id: 'desktop', label: '桌面 1280×800', viewport: { width: 1280, height: 800 } }
] as const

export function viewportKey(viewport: BrowserViewport | null | undefined): string {
  return viewport ? `${viewport.width}x${viewport.height}` : ''
}

export function viewportFromKey(key: string): BrowserViewport | null | undefined {
  if (!key) return null
  const preset = BROWSER_VIEWPORTS.find((each) => each.id === key)
  if (preset) return preset.viewport
  const match = /^(\d{3,4})x(\d{3,4})$/.exec(key)
  if (!match) return undefined
  return { width: Number(match[1]), height: Number(match[2]) }
}
