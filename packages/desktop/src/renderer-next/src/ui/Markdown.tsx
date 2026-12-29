import {
  Children,
  createContext,
  memo,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ComponentProps,
  type ReactNode
} from 'react'
import { createPortal } from 'react-dom'
import ReactMarkdown, { defaultUrlTransform, type Components, type ExtraProps } from 'react-markdown'
import rehypeRaw from 'rehype-raw'
import rehypeSanitize, { defaultSchema } from 'rehype-sanitize'
import remarkGfm from 'remark-gfm'
import remarkBreaks from 'remark-breaks'
import remarkCjkFriendly from 'remark-cjk-friendly'
import { fileUrlToPath, findFileReferences } from '../dock/file-target'
import { CodeBlock } from './CodeBlock'
import { blockCommand, runsAtOnce } from './code-commands'
import { FileLink, isFileTarget, openFileInFilesTab } from './FileLink'
import { MermaidDiagram } from './MermaidDiagram'
import { remarkAlerts } from './markdown-alerts'
import { remarkTableLabels } from './markdown-tables'
import { PathText } from './PathText'
import { splitStreamingMarkdown } from './markdown-stream'
import { documentImageSource, documentReference } from './markdown-document'
import './markdown.css'

// 长回复的折叠高度（px）。内容超过它才出现「展开全文」；只用于会话回复，不折叠检视器里的文件。
const FOLD_HEIGHT = 560

// 超长回复单段字符数。折叠状态下只解析第一段，展开后再解析其余段落；
// 分段只落在围栏外的空行，且下一段以标题、围栏或分隔线开始，避免拆散列表和代码块。
const SEGMENT_CHARS = 12_000

function splitLongMarkdown(text: string): string[] {
  if (text.length <= SEGMENT_CHARS) return [text]
  const lines = text.split('\n')
  const segments: string[] = []
  let current: string[] = []
  let length = 0
  let inFence = false
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index] ?? ''
    // 围栏内的空行不是块边界，切开会让代码块被截成两半。
    if (/^\s*(```|~~~)/.test(line)) inFence = !inFence
    if (!inFence && line.trim() === '' && length >= SEGMENT_CHARS) {
      const next = lines.slice(index + 1).find((candidate) => candidate.trim() !== '') ?? ''
      if (/^(#{1,6}\s|```|~~~|---+\s*$)/.test(next)) {
        segments.push(current.join('\n'))
        current = []
        length = 0
      }
    }
    current.push(line)
    length += line.length + 1
  }
  if (current.length) segments.push(current.join('\n'))
  // 找不到安全的块边界时保持单段，宁可不拆也不改变 Markdown 语义。
  return segments.length > 1 ? segments : [text]
}

type HastElement = NonNullable<ExtraProps['node']>
type HastChild = HastElement['children'][number]

// hast 里的纯文本：高亮会把代码拆成多层 span，复制和行号都要从这些节点还原原文。
function textOf(node: HastElement | HastChild): string {
  if (node.type === 'text') return node.value
  return 'children' in node ? node.children.map(textOf).join('') : ''
}

function codeElementOf(node: HastElement | undefined): HastElement | undefined {
  if (!node) return undefined
  for (const child of node.children) {
    if (child.type === 'element' && child.tagName === 'code') return child
  }
  return undefined
}

// 围栏语言来自 rehype-highlight 保留的 language-* class；没有围栏时为空。
function languageOf(code: HastElement | undefined): string {
  const classes = code?.properties.className
  if (!Array.isArray(classes)) return ''
  for (const name of classes) {
    const text = String(name)
    if (text.startsWith('language-')) return text.slice('language-'.length)
  }
  return ''
}

// 本地 Markdown 文件预览的文档路径；聊天回复为 null。
// 文档里写相对路径的链接和图片时，按这个文件所在目录解析。
const MarkdownDocumentPath = createContext<string | null>(null)

// README 常见的居中布局、详情折叠和提示块要有自己的属性；其余仍按 GitHub 规则白名单过滤。
const DOCUMENT_SANITIZE = {
  ...defaultSchema,
  attributes: {
    ...defaultSchema.attributes,
    blockquote: [...(defaultSchema.attributes?.blockquote ?? []), 'className', 'dataAlert'],
    div: [...(defaultSchema.attributes?.div ?? []), 'align', 'className'],
    p: [...(defaultSchema.attributes?.p ?? []), 'align'],
    span: [...(defaultSchema.attributes?.span ?? []), 'className'],
    td: [...(defaultSchema.attributes?.td ?? []), 'align'],
    th: [...(defaultSchema.attributes?.th ?? []), 'align']
  }
}

/**
 * 回复和文件预览里的图片：限宽展示，点击后在 Portal 里放大。
 *
 * 用 Portal 是为了不被长消息的折叠容器（overflow: hidden）裁掉，也避免把浮层塞进段落。
 * 图片常被 Markdown 包在链接里，所以点击时阻止默认跳转并停止冒泡。
 * 文件预览里的相对图片改走 antumi-preview 协议，网络图片只显示为链接。
 */
function MarkdownImage({ src, alt }: { src?: string; alt: string }) {
  const documentPath = useContext(MarkdownDocumentPath)
  const [open, setOpen] = useState(false)
  const [failed, setFailed] = useState(false)
  const source = documentPath && src ? documentImageSource(src, documentPath) : null
  const resolved = source?.kind === 'local' ? source.src : src

  useEffect(() => {
    setFailed(false)
  }, [resolved])

  useEffect(() => {
    if (!open) return
    const close = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false)
    }
    window.addEventListener('keydown', close)
    return () => window.removeEventListener('keydown', close)
  }, [open])

  if (source?.kind === 'remote') {
    return (
      <a href={source.href} target="_blank" rel="noreferrer">
        {alt || source.href}
      </a>
    )
  }
  if (!resolved) return alt ? <span className="md-image-missing">{alt}</span> : null
  if (failed) return <span className="md-image-missing">{alt || '图片加载失败'}</span>

  return (
    <>
      <button
        type="button"
        className="md-image-open"
        aria-label={`查看大图：${alt || '图片'}`}
        onClick={(event) => {
          event.preventDefault()
          event.stopPropagation()
          setOpen(true)
        }}
      >
        <img
          className="md-image"
          src={resolved}
          alt={alt}
          loading="lazy"
          onError={() => setFailed(true)}
        />
      </button>
      {open
        ? createPortal(
            <div
              className="md-image-overlay"
              role="dialog"
              aria-modal="true"
              aria-label={alt || '图片'}
              onClick={() => setOpen(false)}
            >
              <img className="md-image-full" src={resolved} alt={alt} />
              <button type="button" className="md-image-close" autoFocus aria-label="关闭大图">
                Esc
              </button>
            </div>,
            document.body
          )
        : null}
    </>
  )
}

/** Markdown 链接：文件预览里指向本机文件的链接在右栏打开对应文件，其余按外链处理。 */
function MarkdownLink({ node: _node, href, title, children, ...props }: ComponentProps<'a'> & ExtraProps) {
  const documentPath = useContext(MarkdownDocumentPath)
  const label = <PathText>{children}</PathText>
  if (documentPath && href) {
    // 文档内锚点不改变应用地址栏的 hash。
    if (href.startsWith('#')) {
      return (
        <a {...props} href={href} title={title} onClick={(event) => event.preventDefault()}>
          {label}
        </a>
      )
    }
    const reference = documentReference(href, documentPath)
    if (reference) {
      return (
        <button
          type="button"
          className="md-file-link"
          title={reference.path}
          onClick={() => openFileInFilesTab(reference.path, reference.line ?? undefined)}
        >
          {label}
        </button>
      )
    }
  }
  // 聊天回复里的本地文件链接（相对路径、绝对路径或 file://）也走文件面板，
  // 不再当成外链在新窗口打开；其余链接仍按外链处理。
  if (href) {
    const local = /^file:\/\//i.test(href) ? fileUrlToPath(href) : documentPath ? null : href
    if (local && isFileTarget(local)) {
      return <FileLink path={local} label={children} />
    }
  }
  return (
    <a {...props} href={href} title={title} target="_blank" rel="noreferrer">
      {label}
    </a>
  )
}

// Absolute paths written as prose should be usable too, not only inline code.
function linkifyPaths(children: ReactNode): ReactNode {
  return Children.map(children, (child) => {
    if (typeof child !== 'string') return child
    const references = findFileReferences(child)
    if (!references.length) return child
    const parts: ReactNode[] = []
    let cursor = 0
    for (const reference of references) {
      if (reference.start > cursor) parts.push(child.slice(cursor, reference.start))
      parts.push(<FileLink key={`${reference.start}:${reference.text}`} path={reference.text} />)
      cursor = reference.end
    }
    if (cursor < child.length) parts.push(child.slice(cursor))
    return parts
  })
}

// mermaid 只在消息稳定后画图；流式过程中代码块渲染器只输出源码。
const MarkdownStreaming = createContext(false)
// 只有聊天视图提供运行终端；文件预览没有这个回调，就不会出现运行按钮。
const MarkdownRun = createContext<((command: string, run: boolean) => void) | null>(null)

// 组件表放在模块级：流式追加时元素类型不变，代码块的复制反馈和折叠状态才不会被重建。
const COMPONENTS: Components = {
  p: ({ children }) => <p>{linkifyPaths(children)}</p>,
  li: ({ children }) => <li>{linkifyPaths(children)}</li>,
  // 标题和行内强调里的绝对路径同样可以点开，避免只认段落和单元格。
  h1: ({ children }) => <h1>{linkifyPaths(children)}</h1>,
  h2: ({ children }) => <h2>{linkifyPaths(children)}</h2>,
  h3: ({ children }) => <h3>{linkifyPaths(children)}</h3>,
  h4: ({ children }) => <h4>{linkifyPaths(children)}</h4>,
  h5: ({ children }) => <h5>{linkifyPaths(children)}</h5>,
  h6: ({ children }) => <h6>{linkifyPaths(children)}</h6>,
  strong: ({ children }) => <strong>{linkifyPaths(children)}</strong>,
  em: ({ children }) => <em>{linkifyPaths(children)}</em>,
  del: ({ children }) => <del>{linkifyPaths(children)}</del>,
  // 表格单元格保留 align 等属性，GFM 的列对齐才能落到 CSS 上。
  td: ({ node: _node, children, ...props }) => <td {...props}>{linkifyPaths(children)}</td>,
  th: ({ node: _node, children, ...props }) => <th {...props}>{linkifyPaths(children)}</th>,
  pre: ({ node, children }) => {
    const code = codeElementOf(node)
    const language = languageOf(code)
    const text = code ? textOf(code) : ''
    const streaming = useContext(MarkdownStreaming)
    const run = useContext(MarkdownRun)
    const command = blockCommand(language, text)
    // 单行命令直接运行；多行只粘贴到终端，让用户检查后再按 Enter。
    const action =
      run && !streaming && command
        ? runsAtOnce(command)
          ? { onRun: () => run(command, true) }
          : { onPaste: () => run(command, false) }
        : {}
    const block = (
      <CodeBlock language={language} text={text} {...action}>
        {children}
      </CodeBlock>
    )
    return language === 'mermaid' ? (
      <MermaidDiagram source={text} streaming={streaming} code={block} />
    ) : block
  },
  a: MarkdownLink,
  code: ({ children }) => {
    const text = String(children)
    return isFileTarget(text) ? <FileLink path={text} /> : <code><PathText>{children}</PathText></code>
  },
  img: ({ node: _node, src, alt }) => (
    <MarkdownImage src={typeof src === 'string' ? src : undefined} alt={alt ?? ''} />
  ),
  table: ({ children }) => (
    <div className="md-table">
      <table>{children}</table>
    </div>
  )
}

type RehypePlugins = NonNullable<ComponentProps<typeof ReactMarkdown>['rehypePlugins']>
type HighlightPlugin = typeof import('rehype-highlight').default

// rehype-highlight 带着 highlight.js 及常用语言，按需加载：Markdown 先以纯文本代码块渲染，
// 插件到达后订阅中的块自动重新着色；从没渲染过 Markdown 的启动过程不会拉入这个 chunk。
let highlightPlugin: HighlightPlugin | null = null
let highlightLoad: Promise<void> | null = null
const highlightListeners = new Set<() => void>()

// Starts the one-time import of the highlight plugin and resolves once it is usable. Rendering
// triggers it on the first block that wants highlighting; tests call it before a server render.
export function preloadMarkdownHighlight(): Promise<void> {
  if (highlightPlugin) return Promise.resolve()
  if (!highlightLoad) {
    highlightLoad = import('rehype-highlight')
      .then(({ default: plugin }) => {
        highlightPlugin = plugin
        for (const listener of highlightListeners) listener()
      })
      .catch(() => {
        highlightLoad = null
      })
  }
  return highlightLoad
}
function loadHighlight(): void {
  void preloadMarkdownHighlight()
}
function subscribeHighlight(listener: () => void): () => void {
  highlightListeners.add(listener)
  return () => {
    highlightListeners.delete(listener)
  }
}
function useHighlightPlugin(): HighlightPlugin | null {
  return useSyncExternalStore(subscribeHighlight, () => highlightPlugin, () => highlightPlugin)
}

// 文件预览启用原始 HTML（README 的 details、居中容器等）并按白名单过滤；
// 聊天回复保持原样，不解析 HTML。
function rehypePluginsFor(document: boolean, highlight: boolean, plugin: HighlightPlugin | null): RehypePlugins {
  const plugins: RehypePlugins = document ? [rehypeRaw, [rehypeSanitize, DOCUMENT_SANITIZE]] : []
  if (highlight && plugin) plugins.push([plugin, { ignoreMissing: true }])
  return plugins
}

// 默认 URL 过滤会清空 file:// 链接；本地文件链接由 MarkdownLink 接管，不需要导航，
// 因此只放行 file://，其它协议规则保持不变。
function allowLocalFileUrl(url: string): string {
  return /^file:\/\//i.test(url) ? url : defaultUrlTransform(url)
}

// 流式期间活跃块的 Markdown 解析按约 20fps 合批：整段解析（ReactMarkdown + remark）
// 每帧执行一次太贵，降低到 50ms 一次既保持连续观感，也给输入和滚动留出主线程。
const STREAM_MARKDOWN_INTERVAL_MS = 50

function useThrottledText(text: string, streaming: boolean): string {
  const [shown, setShown] = useState(text)
  const latest = useRef(text)
  const last = useRef(Date.now())
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => {
    latest.current = text
    if (!streaming) {
      if (timer.current !== null) {
        clearTimeout(timer.current)
        timer.current = null
      }
      setShown(text)
      return
    }
    const elapsed = Date.now() - last.current
    if (elapsed >= STREAM_MARKDOWN_INTERVAL_MS) {
      last.current = Date.now()
      setShown(text)
      return
    }
    if (timer.current === null) {
      timer.current = setTimeout(() => {
        timer.current = null
        last.current = Date.now()
        setShown(latest.current)
      }, STREAM_MARKDOWN_INTERVAL_MS - elapsed)
    }
  }, [text, streaming])
  useEffect(() => () => {
    if (timer.current !== null) clearTimeout(timer.current)
  }, [])
  return streaming ? shown : text
}

// 已经闭合的 Markdown 块只在文本变化时重渲染；最后一块才是随 delta 增长的活块。
// 流式期间活块不做语法高亮，避免每来一个字都把整段代码重新着色。
const MarkdownBlock = memo(function MarkdownBlock({
  text,
  highlight,
  streaming,
  document,
  onRunCommand
}: {
  text: string
  highlight: boolean
  streaming: boolean
  document: boolean
  onRunCommand?: (command: string, run: boolean) => void
}) {
  const highlightPlugin = useHighlightPlugin()
  useEffect(() => {
    if (highlight) loadHighlight()
  }, [highlight])
  const displayText = useThrottledText(text, streaming)
  const plugins = useMemo(() => rehypePluginsFor(document, highlight, highlightPlugin), [document, highlight, highlightPlugin])
  // 合批后的文本没变时复用同一个 ReactMarkdown 元素，React 可以整棵跳过解析结果的重建。
  const rendered = useMemo(() => (
    <ReactMarkdown
      remarkPlugins={[remarkGfm, remarkTableLabels, remarkAlerts, remarkBreaks, remarkCjkFriendly]}
      rehypePlugins={plugins}
      urlTransform={allowLocalFileUrl}
      components={COMPONENTS}
    >
      {displayText}
    </ReactMarkdown>
  ), [displayText, plugins])
  return (
    <MarkdownRun.Provider value={onRunCommand ?? null}>
      <MarkdownStreaming.Provider value={streaming}>
        {rendered}
      </MarkdownStreaming.Provider>
    </MarkdownRun.Provider>
  )
})

const MarkdownBody = memo(function MarkdownBody({
  text,
  streaming,
  document,
  onRunCommand
}: {
  text: string
  streaming: boolean
  document: boolean
  onRunCommand?: (command: string, run: boolean) => void
}) {
  const blocks = useMemo(() => splitStreamingMarkdown(text) ?? [text], [text])
  return (
    <>
      {blocks.map((block, index) => {
        const last = index === blocks.length - 1
        return (
          <MarkdownBlock
            key={index}
            text={block}
            highlight={!streaming || !last}
            streaming={streaming && last}
            document={document}
            {...(onRunCommand ? { onRunCommand } : {})}
          />
        )
      })}
    </>
  )
})

/**
 * 消息 Markdown 渲染入口。
 *
 * 长回复折叠只加在外层裁剪容器上，内容始终留在 DOM 里，所以浏览器查找、选中复制和
 * 消息级复制都不受影响；流式追加时只重渲染最后一块，稳定块由 memo 保留。
 */
export function Markdown({
  text,
  segmented = false,
  streaming = false,
  fold = true,
  filePath,
  onRunCommand
}: {
  text: string
  segmented?: boolean
  /** 正在追加的回复：最后一块不高亮，避免每个 delta 重排整段代码。 */
  streaming?: boolean
  /** 消息被可视化拆成多段时不各自折叠，避免一条回复出现多个“展开全文”。 */
  fold?: boolean
  /** 本地 Markdown 文件的路径：启用文档模式，相对链接和图片按文件所在目录解析。 */
  filePath?: string
  /** 聊天视图提供的终端运行入口；文件预览不传。 */
  onRunCommand?: (command: string, run: boolean) => void
}) {
  const root = useRef<HTMLDivElement>(null)
  const body = useRef<HTMLDivElement>(null)
  const [inReply, setInReply] = useState(false)
  const [foldable, setFoldable] = useState(false)
  // Long replies start open: a finished answer or a reopened conversation should not hide its
  // content behind a fold until the reader asks for one.
  const [expanded, setExpanded] = useState(true)
  // 拖动右栏宽度时 ResizeObserver 会每帧触发；状态没变就不要重新渲染整段 Markdown。
  const foldableRef = useRef(false)
  const expandedRef = useRef(true)
  const updateFoldable = (next: boolean) => {
    if (foldableRef.current === next) return
    foldableRef.current = next
    setFoldable(next)
  }
  const updateExpanded = (next: boolean) => {
    if (expandedRef.current === next) return
    expandedRef.current = next
    setExpanded(next)
  }
  const segments = useMemo(() => (segmented ? splitLongMarkdown(text) : [text]), [text, segmented])
  const visibleSegments = expanded ? segments : segments.slice(0, 1)

  // 只折叠会话里的回复；文件预览（检视器）保持整篇展示。
  useLayoutEffect(() => {
    const element = root.current
    setInReply(element !== null && element.closest('.real-reply') !== null)
  }, [])

  useLayoutEffect(() => {
    const content = body.current
    if (!content || !inReply || !fold) {
      updateFoldable(false)
      return
    }
    // 流式期间不逐帧量折叠高度，避免每帧都触发布局读取；结束后在这里补量一次。
    if (streaming) return
    const measure = () => {
      const over = content.offsetHeight > FOLD_HEIGHT + 8
      updateFoldable(over)
      if (!over) updateExpanded(false)
    }
    measure()
    // 图片加载、字体切换和流式追加都会改变内容高度，用 ResizeObserver 跟上。
    const observer = new ResizeObserver(measure)
    observer.observe(content)
    return () => observer.disconnect()
  }, [inReply, fold, streaming])

  const clipped = foldable && !expanded
  const document = filePath !== undefined

  return (
    <MarkdownDocumentPath.Provider value={filePath ?? null}>
      <div ref={root} className={document ? 'markdown markdown-document' : 'markdown'}>
        <div
          className={clipped ? 'md-fold md-fold-clipped' : 'md-fold'}
          style={clipped ? { maxHeight: FOLD_HEIGHT } : undefined}
        >
          <div ref={body} className="md-fold-body">
            {visibleSegments.map((segment, index) => (
              <MarkdownBody
                key={index}
                text={segment}
                streaming={streaming && index === segments.length - 1}
                document={document}
                {...(onRunCommand ? { onRunCommand } : {})}
              />
            ))}
          </div>
        </div>
        {fold && (foldable || segments.length > 1) ? (
          <button
            type="button"
            className="md-fold-toggle"
            aria-expanded={expanded}
            onClick={() => updateExpanded(!expandedRef.current)}
          >
            {expanded ? '收起' : '展开全文'}
          </button>
        ) : null}
      </div>
    </MarkdownDocumentPath.Provider>
  )
}
