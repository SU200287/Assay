import { useEffect, useRef, useState } from 'react'
import { Icon } from './Icon'
import type { PermissionChoiceLike } from './permission-modes'

/**
 * 输入框下方的权限模式选择：只读 / 每次确认 / 自动接受编辑 / 全部放行。
 *
 * 菜单向上展开；当前 Agent 不支持的档位保留但禁用并说明原因。
 */
export function PermissionPicker({
  value,
  label,
  options,
  onChange,
  busy = false,
  disabled = false,
  ariaLabel = '权限模式',
  title = '切换本次会话权限；新会话默认也使用它'
}: {
  value: string | null
  label: string
  options: readonly PermissionChoiceLike[]
  onChange: (value: string) => void
  busy?: boolean
  disabled?: boolean
  ariaLabel?: string
  title?: string
}) {
  const [open, setOpen] = useState(false)
  const wrap = useRef<HTMLSpanElement>(null)

  useEffect(() => {
    if (!open) return
    const outside = (event: MouseEvent) => {
      if (!(event.target instanceof Node) || !wrap.current?.contains(event.target)) setOpen(false)
    }
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false)
    }
    document.addEventListener('mousedown', outside)
    document.addEventListener('keydown', escape)
    return () => {
      document.removeEventListener('mousedown', outside)
      document.removeEventListener('keydown', escape)
    }
  }, [open])

  return (
    <span className="permission-picker-wrap" ref={wrap}>
      <button
        type="button"
        className="permission-picker-trigger"
        title={title}
        aria-label={`${ariaLabel}：${label}`}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-busy={busy || undefined}
        data-mode={value ?? undefined}
        disabled={disabled || busy}
        onClick={() => setOpen((current) => !current)}
      >
        {busy ? (
          <span className="btn-spinner permission-picker-spinner" aria-hidden="true" />
        ) : (
          <Icon name="shield" size={13} />
        )}
        <span className="permission-picker-label">{label}</span>
        <Icon name="chevron" size={10} className="permission-picker-chevron" />
      </button>
      {open ? (
        <div className="permission-picker-menu" role="listbox" aria-label={ariaLabel}>
          {options.map((option) => {
            const selected = option.value === value
            return (
              <button
                key={option.value}
                type="button"
                role="option"
                aria-selected={selected}
                aria-disabled={option.disabled || undefined}
                disabled={option.disabled}
                className={`permission-picker-option${selected ? ' is-selected' : ''}`}
                title={option.reason ?? option.description}
                onClick={() => {
                  setOpen(false)
                  if (!selected) onChange(option.value)
                }}
              >
                <span className="permission-option-main">
                  <strong>{option.label}</strong>
                  <span>{option.reason ?? option.description}</span>
                </span>
                {selected ? <Icon name="check" size={12} className="permission-option-check" /> : null}
              </button>
            )
          })}
        </div>
      ) : null}
    </span>
  )
}
