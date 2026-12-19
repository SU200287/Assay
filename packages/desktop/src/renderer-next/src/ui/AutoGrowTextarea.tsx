import { forwardRef, useCallback, useLayoutEffect, useRef, type TextareaHTMLAttributes } from 'react'

/** 由内容高度与上限算出文本框高度和溢出方式；border 为上下边框总高度。 */
export function autoGrowMetrics(
  contentHeight: number,
  maxHeight: number,
  border = 0
): { height: number; overflowY: 'auto' | 'hidden' } {
  const total = contentHeight + border
  return {
    height: Math.min(total, maxHeight),
    overflowY: total > maxHeight ? 'auto' : 'hidden'
  }
}

/**
 * 随内容自动撑高的多行文本框：按 scrollHeight 调整高度，超过 maxHeight 后在框内滚动。
 * 用于所有可能输入较长文本的输入区，避免固定 rows 把多行内容藏进滚动条里。
 */
export const AutoGrowTextarea = forwardRef<
  HTMLTextAreaElement,
  TextareaHTMLAttributes<HTMLTextAreaElement> & { maxHeight?: number }
>(function AutoGrowTextarea({ maxHeight = 240, ...props }, forwardedRef) {
  const innerRef = useRef<HTMLTextAreaElement | null>(null)

  const setRef = useCallback(
    (node: HTMLTextAreaElement | null) => {
      innerRef.current = node
      if (typeof forwardedRef === 'function') forwardedRef(node)
      else if (forwardedRef) forwardedRef.current = node
    },
    [forwardedRef]
  )

  const resize = useCallback(() => {
    const element = innerRef.current
    if (!element) return
    // 先恢复 auto 才能读到真实内容高度；CSS 里的 min-height 仍会兜底最短高度。
    element.style.height = 'auto'
    const style = getComputedStyle(element)
    // 全局 border-box 下高度包含边框，scrollHeight 不含，需补上避免最后一行被裁掉。
    const border =
      style.boxSizing === 'border-box'
        ? (Number.parseFloat(style.borderTopWidth) || 0) + (Number.parseFloat(style.borderBottomWidth) || 0)
        : 0
    const metrics = autoGrowMetrics(element.scrollHeight, maxHeight, border)
    element.style.height = `${metrics.height}px`
    element.style.overflowY = metrics.overflowY
  }, [maxHeight])

  // 值变化时重新计算；首次挂载也在绘制前完成，避免先按 rows 显示再跳动。
  useLayoutEffect(() => {
    resize()
  }, [props.value, resize])

  // 面板/窗口宽度变化会改变换行行数；只在宽度变化时重算，避免高度变化触发自身循环。
  useLayoutEffect(() => {
    const element = innerRef.current
    if (!element || typeof ResizeObserver === 'undefined') return
    let width = element.clientWidth
    const observer = new ResizeObserver(() => {
      if (element.clientWidth === width) return
      width = element.clientWidth
      resize()
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [resize])

  return <textarea ref={setRef} {...props} />
})
