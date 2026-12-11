import type { BrowserPageContext } from '@antumi/protocol'

// 页面内的标注调色板。返回标记区域（CSS 像素、相对可视区域）与用户备注；
// 截图由宿主按标记范围完成，页面脚本不生成图片。
export function annotateBrowserPage(root: unknown, options: { key: string; accent: string; timeoutMs?: number }): Promise<{
  context: Omit<BrowserPageContext, 'image'>
  marks: { x: number; y: number; width: number; height: number }[]
  viewport: { width: number; height: number }
} | null>
