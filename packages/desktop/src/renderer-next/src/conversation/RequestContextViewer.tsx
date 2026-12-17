import { useEffect, useId, useRef } from 'react'
import { Markdown } from '../ui/Markdown'
import { contextTitle, type RequestContext } from './request-context'

// 标题已经放在窗口抬头里，正文里不再重复同一个一级标题。
function bodyWithoutTitle(markdown: string, title: string | null): string {
  if (!title) return markdown
  const lines = markdown.split('\n')
  const at = lines.findIndex((line) => contextTitle(line) === title)
  if (at < 0) return markdown
  return [...lines.slice(0, at), ...lines.slice(at + 1)].join('\n').trimStart()
}

/**
 * Agent 提问前的上文阅读窗口：确认类问题常引用“上述设计”，把完整正文放在独立滚动区里，
 * 避免问题卡片出现后正文被挤出视口。Esc、点遮罩或“去回答”都会关闭并把焦点交还问题卡片。
 */
export function RequestContextViewer({
  context,
  question,
  onClose
}: {
  context: RequestContext
  /** 当前等待回答的问题，放在底部提醒用户读完要回到哪里。 */
  question?: string
  onClose: () => void
}) {
  const dialog = useRef<HTMLDivElement>(null)
  const baseId = useId()
  const titleId = `${baseId}-title`

  useEffect(() => {
    dialog.current?.focus()
  }, [])

  // 捕获阶段拦截 Esc：避免请求停靠栏把它当成“跳过问题”或“停止回合”。
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.isComposing) return
      event.preventDefault()
      event.stopPropagation()
      onClose()
    }
    document.addEventListener('keydown', onKeyDown, true)
    return () => document.removeEventListener('keydown', onKeyDown, true)
  }, [onClose])

  return (
    <div
      className="request-context-backdrop"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <div
        ref={dialog}
        className="request-context-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
      >
        <header className="request-context-head">
          <div className="request-context-heading">
            <span className="request-context-kind">Agent 上文</span>
            <h2 id={titleId}>{context.title ?? '确认前先读 Agent 的说明'}</h2>
          </div>
          <button type="button" className="icon-btn tiny" aria-label="关闭上文" title="关闭（Esc）" onClick={onClose}>
            ×
          </button>
        </header>
        <div className="request-context-body">
          <Markdown text={bodyWithoutTitle(context.markdown, context.title)} fold={false} />
        </div>
        <footer className="request-context-foot">
          {question ? <p className="request-context-question">{question}</p> : <span className="request-context-spacer" />}
          <button type="button" className="btn primary" onClick={onClose}>
            去回答问题
          </button>
        </footer>
      </div>
    </div>
  )
}
