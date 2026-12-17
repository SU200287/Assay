import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { codexVisualizations } from '@antumi/protocol'
import { Markdown } from '../ui/Markdown'
import { ChatVisualization } from './ChatVisualization'
import {
  TRANSCRIPT_WINDOW_OVERSCAN_PX,
  deferredHeightOf,
  estimateDeferredHeight,
  rememberDeferredHeight
} from './transcript-window'

/**
 * 视口附近才解析 Markdown 的包装。
 *
 * 长会话的回复是主要的解析与高亮成本；行窗口已经让远处的轮次不进 DOM，这里再让窗口内
 * 尚未滚到的行保留占位。占位高度优先用上次测得的高度，其次按文本长度估算，避免滚动条
 * 在内容真正渲染时大幅跳动。
 */
export const DeferredMarkdown = memo(function DeferredMarkdown({
  id,
  text,
  force = false,
  streaming = false,
  conversationId,
  stageId,
  onRunCommand
}: {
  /** ChatItem id；高度缓存的键。 */
  id: string
  text: string
  /** 聊天查找跳到这一行时立即渲染，命中文本才能被高亮。 */
  force?: boolean
  /** 正在追加的回复；只重渲染尾块，且不做代码高亮。 */
  streaming?: boolean
  /** Codex 内联可视化所在的会话；非 Codex 回复不传。 */
  conversationId?: string | null
  stageId?: string
  /** 聊天视图的终端运行入口；流式回复不传。 */
  onRunCommand?: (command: string, run: boolean) => void
}) {
  const host = useRef<HTMLDivElement>(null)
  const [near, setNear] = useState(force)

  useEffect(() => {
    if (force) setNear(true)
  }, [force])

  // 首屏可见的行在第一次布局就渲染，避免打开会话时先看到占位再闪出正文。
  useLayoutEffect(() => {
    if (near) return
    const element = host.current
    if (!element || typeof window === 'undefined') return
    const rect = element.getBoundingClientRect()
    if (rect.bottom >= -TRANSCRIPT_WINDOW_OVERSCAN_PX && rect.top <= window.innerHeight + TRANSCRIPT_WINDOW_OVERSCAN_PX) {
      setNear(true)
    }
  }, [near])

  useEffect(() => {
    if (near) return
    if (typeof IntersectionObserver === 'undefined') {
      setNear(true)
      return
    }
    const element = host.current
    if (!element) return
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setNear(true)
          observer.disconnect()
        }
      },
      { rootMargin: `${TRANSCRIPT_WINDOW_OVERSCAN_PX}px 0px` }
    )
    observer.observe(element)
    return () => observer.disconnect()
  }, [near])

  // 渲染后记住真实高度；滚动出窗口再回来时占位可以直接还原。
  useLayoutEffect(() => {
    if (!near) return
    const element = host.current
    if (!element) return
    // 流式追加时复用监听器，直接读取布局完成后的外框高度，避免逐字同步测量。
    if (typeof ResizeObserver === 'undefined') {
      rememberDeferredHeight(id, element.getBoundingClientRect().height)
      return
    }
    const observer = new ResizeObserver(([entry]) => {
      if (!entry) return
      const height = entry.borderBoxSize?.[0]?.blockSize ?? element.getBoundingClientRect().height
      rememberDeferredHeight(id, height)
    })
    observer.observe(element, { box: 'border-box' })
    return () => observer.disconnect()
  }, [near, id])

  const reserved = near ? 0 : deferredHeightOf(id) || estimateDeferredHeight(text)
  const visualizationScope = useMemo(
    () => (conversationId && stageId ? { conversationId, stageId } : null),
    [conversationId, stageId]
  )
  const parts = useMemo(
    () =>
      visualizationScope
        ? codexVisualizations(text, streaming)
        : [{ kind: 'markdown' as const, text }],
    [visualizationScope, text, streaming]
  )
  return (
    <div
      ref={host}
      className={`markdown thread-lazy-markdown${near ? '' : ' is-deferred'}`}
      style={reserved > 0 ? { minHeight: reserved } : undefined}
      data-deferred={near ? undefined : 'true'}
      aria-hidden={near ? undefined : true}
    >
      {near
        ? parts.map((part, index) => {
            if (part.kind === 'visualization' && visualizationScope) {
              return (
                <ChatVisualization
                  key={`${index}:${part.reference.path}`}
                  scope={visualizationScope}
                  reference={part.reference}
                />
              )
            }
            if (part.kind !== 'markdown') return null
            const last = index === parts.length - 1
            return (
              <Markdown
                key={index}
                text={part.text}
                streaming={streaming && last}
                fold={parts.length === 1}
                {...(onRunCommand ? { onRunCommand } : {})}
              />
            )
          })
        : null}
    </div>
  )
})
