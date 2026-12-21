import { useEffect, useRef, useState } from 'react'
import { Icon, type IconName } from './Icon'

/** 复制结果在按钮上停留多久：够看清结果，又不会长期占住按钮文字。 */
export const COPY_FEEDBACK_MS = 1600

type CopyFeedback = 'idle' | 'copied' | 'failed'

/**
 * 就地反馈的复制按钮。
 *
 * 成功/失败都只改按钮文字，不弹 toast，避免盖住用户正在对照的输出；
 * 剪贴板被拒绝时正文仍然可以手动选中复制，所以失败只作提示，不阻断操作。
 */
export function CopyButton({
  text,
  label,
  className = 'message-action',
  title,
  copiedLabel = '已复制',
  failedLabel = '复制失败',
  icon,
  disabled,
  feedbackMs = COPY_FEEDBACK_MS
}: {
  /** 要写入剪贴板的内容；延迟计算可避免流式输出时每次都转换整段回复。 */
  text: string | (() => string)
  /** 默认按钮文字；图标按钮传空字符串，只留图标和提示。 */
  label: string
  className?: string
  title?: string
  copiedLabel?: string
  failedLabel?: string
  /** 可选前缀图标，用于工具栏里一眼认出复制动作。 */
  icon?: IconName
  disabled?: boolean
  feedbackMs?: number
}) {
  const [state, setState] = useState<CopyFeedback>('idle')
  const timer = useRef<number | undefined>(undefined)

  useEffect(() => () => window.clearTimeout(timer.current), [])

  const copy = async () => {
    window.clearTimeout(timer.current)
    try {
      await navigator.clipboard.writeText(typeof text === 'function' ? text() : text)
      setState('copied')
    } catch {
      // 剪贴板可能被权限拒绝；保留失败提示，正文仍可手动复制。
      setState('failed')
    }
    timer.current = window.setTimeout(() => setState('idle'), feedbackMs)
  }

  return (
    <button
      type="button"
      className={className}
      title={title ?? label}
      aria-live="polite"
      data-copied={state === 'copied' ? 'true' : undefined}
      data-failed={state === 'failed' ? 'true' : undefined}
      disabled={disabled}
      onClick={() => void copy()}
    >
      {icon ? <Icon name={icon} size={11} /> : null}
      {state === 'copied' ? copiedLabel : state === 'failed' ? failedLabel : label}
    </button>
  )
}
