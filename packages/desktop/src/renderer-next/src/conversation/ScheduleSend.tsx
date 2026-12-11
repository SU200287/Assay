import { useEffect, useRef, useState } from 'react'
import { Icon } from '../ui/Icon'
import { fromLocalInput, nextNight, toLocalInput } from './send-schedule'

type When = 'quota' | 'time'

/**
 * 输入框上方的定时发送面板。
 *
 * 两种时机：等 Agent 配额恢复，或指定本地时间。到期后 core 以无人值守模式运行，
 * 因此这里只负责选择时间，真正的发送和权限切换仍由 core 处理。
 */
export function ScheduleSendPopover({
  open,
  disabledReason,
  onClose,
  onSchedule
}: {
  open: boolean
  /** 不能定时时的原因；非空时提交按钮禁用。 */
  disabledReason: string | null
  onClose: () => void
  /** 返回 true 表示 core 已收下定时；面板会关闭。 */
  onSchedule: (notBefore: number | null) => Promise<boolean>
}) {
  const panel = useRef<HTMLDivElement>(null)
  const [when, setWhen] = useState<When>('quota')
  const [time, setTime] = useState(() => toLocalInput(nextNight(Date.now())))
  const [busy, setBusy] = useState(false)
  const notBefore = when === 'time' ? fromLocalInput(time) : null
  const invalid = disabledReason !== null || (when === 'time' && notBefore === null)

  // 每次重新打开都从“配额恢复 + 下一个凌晨”开始，避免沿用上次的时间。
  useEffect(() => {
    if (!open) return
    setWhen('quota')
    setTime(toLocalInput(nextNight(Date.now())))
    setBusy(false)
    const frame = requestAnimationFrame(() => {
      panel.current?.querySelector<HTMLButtonElement>('[data-schedule-mode]')?.focus()
    })
    return () => cancelAnimationFrame(frame)
  }, [open])

  // 点击面板外关闭；输入法候选框不会触发 pointerdown，因此不会误关。
  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: PointerEvent) => {
      if (event.target instanceof Node && panel.current?.contains(event.target)) return
      onClose()
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        onClose()
      }
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [open, onClose])

  if (!open) return null

  const submit = async () => {
    if (busy || invalid) return
    setBusy(true)
    try {
      if (await onSchedule(notBefore)) onClose()
    } finally {
      setBusy(false)
    }
  }

  return (
    <div
      ref={panel}
      className="schedule-send"
      role="dialog"
      aria-label="定时发送"
      aria-modal="false"
    >
      <div className="schedule-send-head">
        <Icon name="clock" size={13} />
        <strong>定时发送</strong>
        <span className="grow" />
        <button
          type="button"
          className="schedule-send-close"
          aria-label="关闭定时发送"
          title="关闭"
          onClick={onClose}
        >
          ×
        </button>
      </div>
      <p className="schedule-send-note">
        到期后在无人值守模式下发送；遇到配额限制会等待恢复。
      </p>
      <div className="schedule-send-modes" role="group" aria-label="发送时机">
        <button
          type="button"
          data-schedule-mode
          className="schedule-send-mode"
          aria-pressed={when === 'quota'}
          onClick={() => setWhen('quota')}
        >
          配额恢复时
        </button>
        <button
          type="button"
          data-schedule-mode
          className="schedule-send-mode"
          aria-pressed={when === 'time'}
          onClick={() => setWhen('time')}
        >
          指定时间
        </button>
      </div>
      {when === 'time' ? (
        <input
          type="datetime-local"
          className="schedule-send-time"
          aria-label="发送时间"
          value={time}
          onChange={(event) => setTime(event.target.value)}
        />
      ) : null}
      {disabledReason ? <p className="schedule-send-blocked">{disabledReason}</p> : null}
      <div className="schedule-send-actions">
        <button type="button" className="btn ghost" onClick={onClose}>
          取消
        </button>
        <button
          type="button"
          className={`btn primary${disabledReason ? ' is-blocked' : ''}`}
          disabled={busy || invalid}
          title={disabledReason ?? undefined}
          onClick={() => void submit()}
        >
          {busy ? '正在添加…' : '定时发送'}
        </button>
      </div>
    </div>
  )
}
