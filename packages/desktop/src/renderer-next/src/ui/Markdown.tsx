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
  type ReactNode
} from 'react'
import { createPortal } from 'react-dom'
import ReactMarkdown, { type Components, type ExtraProps } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import remarkBreaks from 'remark-breaks'
import remarkCjkFriendly from 'remark-cjk-friendly'
import rehypeHighlight from 'rehype-highlight'
import { CodeBlock } from './CodeBlock'
import { blockCommand, runsAtOnce } from './code-commands'
import { FileLink, isFileTarget } from './FileLink'
import { MermaidDiagram } from './MermaidDiagram'
import { remarkAlerts } from './markdown-alerts'
import { splitStreamingMarkdown } from './markdown-stream'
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

/**
 * 回复里的图片：限宽展示，点击后在 Portal 里放大。
 *
 * 用 Portal 是为了不被长消息的折叠容器（overflow: hidden）裁掉，也避免把浮层塞进段落。
 * 图片常被 Markdown 包在链接里，所以点击时阻止默认跳转并停止冒泡。
 */
function MarkdownImage({ src, alt }: { src?: string; alt: string }) {
  const [open, setOpen] = useState(false)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    setFailed(false)
  }, [src])

  useEffect(() => {
    if (!open) return
    const close = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false)
    }
    window.addEventListener('keydown', close)
    return () => window.removeEventListener('keydown', close)
  }, [open])

  if (!src) return alt ? <span className="md-image-missing">{alt}</span> : null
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
          src={src}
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
              <img className="md-image-full" src={src} alt={alt} />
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

// Absolute paths written as prose should be usable too, not only inline code.
function linkifyPaths(children: ReactNode): ReactNode {
  return Children.map(children, (child) => {
    if (typeof child !== 'string') return child
    const parts = child.split(/([A-Za-z]:[\/][^s"'，。；、）)]}<>]+)/g)
    if (parts.length === 1) return child
    return parts.map((part, index) => (isFileTarget(part) ? <FileLink key={index} path={part} /> : part))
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
  td: ({ children }) => <td>{linkifyPaths(children)}</td>,
  th: ({ children }) => <th>{linkifyPaths(children)}</th>,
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
  a: ({ node: _node, href, children, ...props }) => (
    <a {...props} href={href} target="_blank" rel="noreferrer">
      {children}
    </a>
  ),
  code: ({ children }) => {
    const text = String(children)
    return isFileTarget(text) ? <FileLink path={text} /> : <code>{children}</code>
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

// 已经闭合的 Markdown 块只在文本变化时重渲染；最后一块才是随 delta 增长的活块。
// 流式期间活块不做语法高亮，避免每来一个字都把整段代码重新着色。
const MarkdownBlock = memo(function MarkdownBlock({
  text,
  highlight,
  streaming,
  onRunCommand
}: {
  text: string
  highlight: boolean
  streaming: boolean
  onRunCommand?: (command: string, run: boolean) => void
}) {
  return (
    <MarkdownRun.Provider value={onRunCommand ?? null}>
      <MarkdownStreaming.Provider value={streaming}>
        <ReactMarkdown
          remarkPlugins={[remarkGfm, remarkAlerts, remarkBreaks, remarkCjkFriendly]}
          rehypePlugins={highlight ? [[rehypeHighlight, { ignoreMissing: true }]] : []}
          components={COMPONENTS}
        >
          {text}
        </ReactMarkdown>
      </MarkdownStreaming.Provider>
    </MarkdownRun.Provider>
  )
})

const MarkdownBody = memo(function MarkdownBody({
  text,
  streaming,
  onRunCommand
}: {
  text: string
  streaming: boolean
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
  onRunCommand
}: {
  text: string
  segmented?: boolean
  /** 正在追加的回复：最后一块不高亮，避免每个 delta 重排整段代码。 */
  streaming?: boolean
  /** 消息被可视化拆成多段时不各自折叠，避免一条回复出现多个“展开全文”。 */
  fold?: boolean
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
      setFoldable(false)
      return
    }
    const measure = () => {
      const over = content.offsetHeight > FOLD_HEIGHT + 8
      setFoldable(over)
      if (!over) setExpanded(false)
    }
    measure()
    // 图片加载、字体切换和流式追加都会改变内容高度，用 ResizeObserver 跟上。
    const observer = new ResizeObserver(measure)
    observer.observe(content)
    return () => observer.disconnect()
  }, [inReply, fold])

  const clipped = foldable && !expanded

  return (
    <div ref={root} className="markdown">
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
          onClick={() => setExpanded((open) => !open)}
        >
          {expanded ? '收起' : '展开全文'}
        </button>
      ) : null}
    </div>
  )
}
