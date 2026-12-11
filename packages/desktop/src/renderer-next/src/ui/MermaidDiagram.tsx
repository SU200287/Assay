import { useEffect, useState, type ReactNode } from 'react'

type Drawn = { svg: string } | { error: string }

let drawn = 0
// mermaid.initialize 是全局配置，一次只画一张，主题切换后重新画也不会互相覆盖。
let queue: Promise<unknown> = Promise.resolve()

// mermaid 先在一个临时元素里排版；留在 body 里会让长图短暂撑高页面，滚动条一闪，
// 整个界面横向跳一下。固定定位的 scratch 不参与页面滚动尺寸。
let scratch: HTMLElement | null = null
function scratchArea(): HTMLElement {
  if (!scratch?.isConnected) {
    scratch = document.createElement('div')
    scratch.className = 'md-mermaid-scratch'
    scratch.setAttribute('aria-hidden', 'true')
    document.body.append(scratch)
  }
  return scratch
}

function isDark(): boolean {
  const theme = document.documentElement.dataset.theme
  return theme ? theme === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches
}

// token 可能写成 light-dark()，原样读出来 mermaid 不认识；挂一个使用它的元素，读浏览器
// 解析后的颜色。
function token(name: string, fallback: string): string {
  const probe = document.createElement('span')
  probe.style.color = `var(${name})`
  probe.style.display = 'none'
  document.documentElement.append(probe)
  const value = getComputedStyle(probe).color.trim()
  probe.remove()
  return value || fallback
}

/** 用当前主题 token 配置 mermaid，避免图表在深浅主题下出现白底或低对比线。 */
function draw(source: string): Promise<Drawn> {
  const next = queue.then(async (): Promise<Drawn> => {
    try {
      const { default: mermaid } = await import('mermaid')
      const font = getComputedStyle(document.body).fontFamily
      mermaid.initialize({
        startOnLoad: false,
        // 失败时由回复自己说明；mermaid 自带错误图留在 body 里会撑乱布局。
        suppressErrorRendering: true,
        // 图上的文字来自 Agent：不执行脚本、不打开链接、不渲染原始 HTML。
        securityLevel: 'strict',
        theme: 'base',
        fontFamily: font,
        themeVariables: {
          darkMode: isDark(),
          fontFamily: font,
          background: token('--surface', '#fff'),
          primaryColor: token('--surface', '#fff'),
          primaryTextColor: token('--text', '#111'),
          primaryBorderColor: token('--text-3', '#888'),
          secondaryColor: token('--bg', '#f5f5f5'),
          tertiaryColor: token('--bg', '#f5f5f5'),
          lineColor: token('--text-3', '#888'),
          textColor: token('--text', '#111')
        }
      })
      await mermaid.parse(source)
      return { svg: (await mermaid.render(`md-mermaid-${++drawn}`, source, scratchArea())).svg }
    } catch (error) {
      return { error: error instanceof Error ? error.message : String(error) }
    }
  })
  queue = next.catch(() => {})
  return next
}

/** 主题变化时重画；data-theme 和系统偏好都算。 */
function useThemeRevision(): number {
  const [revision, setRevision] = useState(0)
  useEffect(() => {
    const bump = () => setRevision((value) => value + 1)
    const dark = window.matchMedia('(prefers-color-scheme: dark)')
    dark.addEventListener('change', bump)
    const observer = new MutationObserver(bump)
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
    return () => {
      dark.removeEventListener('change', bump)
      observer.disconnect()
    }
  }, [])
  return revision
}

/**
 * 回复里的 mermaid 围栏。
 *
 * 流式过程中只显示源码，稳定后才懒加载 mermaid 并画图；失败或用户切到源码时保留原始代码。
 * 图表优先，源码一键可达，复制的是源码而不是渲染后的 SVG。
 */
export function MermaidDiagram({
  source,
  streaming,
  code
}: {
  source: string
  /** 正在追加的消息不画图：半截语法既画不出来，也会让每次 delta 重新排版。 */
  streaming: boolean
  /** 源码视图；由 Markdown 的代码块渲染器提供。 */
  code: ReactNode
}) {
  const [result, setResult] = useState<Drawn | null>(null)
  const [showSource, setShowSource] = useState(false)
  const revision = useThemeRevision()

  useEffect(() => {
    if (streaming || showSource || !source.trim()) {
      setResult(null)
      return
    }
    let live = true
    void draw(source).then((next) => {
      if (live) setResult(next)
    })
    return () => {
      live = false
    }
  }, [source, streaming, showSource, revision])

  if (streaming || !source.trim() || !result) return <>{code}</>
  if (showSource) {
    return (
      <div className="md-mermaid">
        <div className="md-mermaid-source-actions">
          <button type="button" className="md-code-action" onClick={() => setShowSource(false)}>
            查看图表
          </button>
        </div>
        {code}
      </div>
    )
  }
  if ('error' in result) {
    return (
      <div className="md-mermaid">
        {code}
        <p className="md-mermaid-error">
          图表渲染失败：{result.error.split('\n')[0]}（已显示源码）
        </p>
      </div>
    )
  }
  return (
    <div className="md-mermaid">
      <div className="md-mermaid-head">
        <span className="md-code-lang">mermaid</span>
        <span className="md-mermaid-actions">
          <button type="button" className="md-code-action" onClick={() => setShowSource(true)}>
            查看源码
          </button>
          <button
            type="button"
            className="md-code-action"
            onClick={() => void navigator.clipboard.writeText(source.replace(/\n$/, '')).catch(() => {})}
          >
            复制源码
          </button>
        </span>
      </div>
      {/* mermaid 的 securityLevel: strict 已清理脚本和链接。 */}
      <div
        className="md-mermaid-figure"
        role="img"
        aria-label="mermaid 图表"
        dangerouslySetInnerHTML={{ __html: result.svg }}
      />
    </div>
  )
}
