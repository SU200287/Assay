import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useCodeWrap } from './code-wrap'

// 复制结果提示的停留时间：够看清结果，又不会一直占着“已复制”。
const FEEDBACK_MS = 1500

type CopyState = 'idle' | 'copied' | 'failed'

/**
 * 消息里的围栏代码块。
 *
 * 语言标签和复制按钮放在标题行，复制成功/失败在按钮上就地反馈；
 * 行号是可选开关，只影响左侧 gutter，不参与复制内容。
 * 代码本体仍由 react-markdown 渲染好的 children 提供（已由 rehype-highlight 着色），
 * 这样流式追加时组件类型和位置不变，复制反馈与行号开关不会闪断。
 */
export function CodeBlock({
  language,
  text,
  children,
  onRun,
  onPaste
}: {
  /** 围栏语言，例如 ts、bash；没有语言时为空字符串。 */
  language: string
  /** 代码原文，用于复制和计算行号；末尾换行会去掉。 */
  text: string
  /** 高亮后的代码节点。 */
  children?: ReactNode
  /** 可运行的单行 shell 命令；没有时不显示运行按钮。 */
  onRun?: () => void
  /** 多行 shell 命令：只粘贴到终端，不自动执行。 */
  onPaste?: () => void
}) {
  const [copied, setCopied] = useState<CopyState>('idle')
  const [showLines, setShowLines] = useState(false)
  const [wrap, setWrap] = useCodeWrap()
  // 长代码块默认折叠到可读高度，复制仍然复制完整内容。
  const [expanded, setExpanded] = useState(false)
  const timer = useRef<number | undefined>(undefined)

  useEffect(() => () => window.clearTimeout(timer.current), [])

  // 去掉末尾换行：复制时不带多余空行，行号也不把最后那个空行算进去。
  const body = text.replace(/\n$/, '')
  const lineCount = body.split('\n').length
  const collapsible = lineCount > 24
  const collapsed = collapsible && !expanded
  const label = language || '纯文本'

  const copy = async () => {
    window.clearTimeout(timer.current)
    try {
      await navigator.clipboard.writeText(body)
      setCopied('copied')
    } catch {
      // 剪贴板可能被拒绝；代码仍可手动选中复制。
      setCopied('failed')
    }
    timer.current = window.setTimeout(() => setCopied('idle'), FEEDBACK_MS)
  }

  return (
    <div className="md-code" data-wrap={wrap || undefined} data-collapsed={collapsed || undefined}>
      <div className="md-code-head">
        <span className="md-code-lang" title={label}>
          {label}
        </span>
        <span className="md-code-actions">
          {onRun ? (
            <button type="button" className="md-code-action md-code-run" title="在终端中运行" onClick={onRun}>
              运行
            </button>
          ) : null}
          {onPaste ? (
            <button
              type="button"
              className="md-code-action md-code-paste"
              title="粘贴到终端，不自动执行"
              onClick={onPaste}
            >
              粘贴
            </button>
          ) : null}
          {collapsible ? (
            <button
              type="button"
              className="md-code-action md-code-expand"
              aria-expanded={expanded}
              title={expanded ? '收起代码' : `展开全部 ${lineCount} 行`}
              onClick={() => setExpanded((value) => !value)}
            >
              {expanded ? '收起' : `展开 ${lineCount} 行`}
            </button>
          ) : null}
          <button
            type="button"
            className="md-code-action"
            aria-pressed={wrap}
            title={wrap ? '关闭自动换行' : '自动换行'}
            onClick={() => setWrap(!wrap)}
          >
            换行
          </button>
          {!wrap && lineCount > 1 ? (
            <button
              type="button"
              className="md-code-action"
              aria-pressed={showLines}
              title={showLines ? '隐藏行号' : '显示行号'}
              onClick={() => setShowLines((shown) => !shown)}
            >
              行号
            </button>
          ) : null}
          <button
            type="button"
            className="md-code-action"
            aria-live="polite"
            title="复制代码"
            data-copied={copied === 'copied' ? 'true' : undefined}
            data-failed={copied === 'failed' ? 'true' : undefined}
            onClick={() => void copy()}
          >
            {copied === 'copied' ? '已复制' : copied === 'failed' ? '复制失败' : '复制'}
          </button>
        </span>
      </div>
      <div className="md-code-body">
        {showLines && !wrap ? (
          <div className="md-code-gutter" aria-hidden="true">
            {Array.from({ length: lineCount }, (_, index) => (
              <span key={index}>{index + 1}</span>
            ))}
          </div>
        ) : null}
        <pre tabIndex={0}>{children}</pre>
      </div>
    </div>
  )
}
