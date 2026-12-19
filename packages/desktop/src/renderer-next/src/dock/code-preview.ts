import { delimitedKind } from './delimited'

// 只读代码预览用 CodeMirror 承载的文本上限；超过后退回普通 <pre>，避免一次塞进过大文档。
export const CODE_VIEWER_MAX_CHARS = 2_000_000

// .NET/ASP 与单文件组件没有独立的 CodeMirror 语言包时，按 HTML 或 CSS 着色，
// 避免 Vue/JS/TS 等有语言包的文件之外的前端文件退化成纯文本。
const HTML_LIKE_EXTENSIONS = new Set([
  'asp',
  'aspx',
  'ascx',
  'asmx',
  'ashx',
  'asax',
  'master',
  'cshtml',
  'vbhtml',
  'svelte',
  'astro'
])

const CSS_LIKE_EXTENSIONS = new Set(['pcss', 'postcss', 'wxss'])

export function isMarkdownPath(path: string): boolean {
  return /\.(md|markdown|mdx)$/i.test(path)
}

/** 路径没有专门语言包时退回的语言描述名；Vue/JS/TS/CSS 等有独立语言包的返回 null。 */
export function fallbackLanguageName(path: string): 'HTML' | 'CSS' | null {
  const extension = path.split('.').at(-1)?.toLowerCase() ?? ''
  if (HTML_LIKE_EXTENSIONS.has(extension)) return 'HTML'
  if (CSS_LIKE_EXTENSIONS.has(extension)) return 'CSS'
  return null
}

type PreviewTabShape = {
  path: string
  text: string
  editing: boolean
  binary: unknown | null
  source: boolean
}

/**
 * 判断当前标签是否走只读代码预览。
 *
 * Markdown、CSV/TSV、Notebook 默认展示各自的渲染视图，切到“原文”时才用代码预览；
 * 编辑态、二进制文件以及超长文本仍走原有分支。
 */
export function showsCodeViewer(tab: PreviewTabShape): boolean {
  if (tab.binary || tab.editing) return false
  if (isMarkdownPath(tab.path) && !tab.source) return false
  if (delimitedKind(tab.path) && !tab.source) return false
  if (/\.ipynb$/i.test(tab.path) && !tab.source) return false
  return tab.text.length < CODE_VIEWER_MAX_CHARS
}
