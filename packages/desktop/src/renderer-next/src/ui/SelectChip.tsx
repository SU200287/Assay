import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { EffortEnergySlider } from './EffortEnergySlider'
import { energyColorVar } from './energy-effort'
import { Icon, type IconName } from './Icon'
import { effortLabel } from './effort-label'

export type SelectOption = {
  value: string
  label: string
  description?: string
  efforts?: readonly string[]
  /** Shown but never selectable, as an agent whose CLI is missing. */
  disabled?: boolean
}

export function SelectChip({
  value,
  options,
  onChange,
  ariaLabel,
  icon,
  leading,
  renderOption,
  effort = null,
  onEffort,
  footer,
  disabled = false
}: {
  value: string
  options: SelectOption[]
  onChange: (value: string) => void
  ariaLabel: string
  icon?: IconName
  leading?: ReactNode
  renderOption?: (option: SelectOption) => ReactNode
  /** The effort this model currently runs with, when its catalog advertises any. */
  effort?: string | null
  onEffort?: (effort: string) => void
  /** 次要设置（例如 Provider / 账号）收进模型菜单底部，避免底部工具行堆满选择器。 */
  footer?: ReactNode
  disabled?: boolean
}) {
  const [open, setOpen] = useState(false)
  const wrap = useRef<HTMLSpanElement>(null)
  const current = options.find((option) => option.value === value) ?? options[0]
  const efforts = current?.efforts ?? []
  const effortIndex = effort ? efforts.indexOf(effort) : -1
  const effortStyle = { '--effort-color': energyColorVar(efforts, effortIndex) } as CSSProperties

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
    <span className="select-menu-wrap" ref={wrap}>
      <button
        type="button"
        className="composer-chip"
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        disabled={disabled}
        onClick={() => setOpen((value) => !value)}
      >
        {leading ?? (icon ? <Icon name={icon} size={11} /> : null)}
        <span className="composer-chip-label">{current?.label ?? '—'}</span>
        {effort ? (
          <span className="composer-effort-badge" style={effortStyle}>
            <i className="composer-effort-dot" aria-hidden="true" />
            {effortLabel(effort)}
          </span>
        ) : null}
      </button>
      {open ? (
        <div
          className={`select-menu${efforts.length && onEffort ? ' has-effort' : ''}`}
          role="listbox"
          aria-label={ariaLabel}
        >
          {options.map((option) => (
            <button
              key={option.value}
              type="button"
              role="option"
              aria-selected={option.value === value}
              aria-disabled={option.disabled}
              disabled={option.disabled}
              className="select-menu-option"
              onClick={() => {
                if (option.disabled) return
                // A model with efforts keeps the menu open so the strength sits beside it, like
                // Antumi's picker; a plain choice still closes.
                if (!option.efforts?.length) setOpen(false)
                onChange(option.value)
              }}
            >
              <span className="select-menu-option-main">
                {renderOption ? renderOption(option) : (
                  <>
                    <strong>{option.label}</strong>
                    {option.description ? <small>{option.description}</small> : null}
                  </>
                )}
              </span>
              {option.value === value ? <Icon name="check" size={12} /> : null}
            </button>
          ))}
          {efforts.length && onEffort ? (
            <div className="select-menu-efforts">
              <EffortEnergySlider
                efforts={efforts}
                value={effort ?? ''}
                onChange={onEffort}
                ariaLabel="推理强度"
              />
            </div>
          ) : null}
          {footer ? <div className="select-menu-footer">{footer}</div> : null}
        </div>
      ) : null}
    </span>
  )
}
