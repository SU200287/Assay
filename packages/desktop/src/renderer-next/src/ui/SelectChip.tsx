import { useEffect, useRef, useState } from 'react'
import { Icon, type IconName } from './Icon'

export type SelectOption = { value: string; label: string; description?: string }

export function SelectChip({
  value,
  options,
  onChange,
  ariaLabel,
  icon,
  disabled = false
}: {
  value: string
  options: SelectOption[]
  onChange: (value: string) => void
  ariaLabel: string
  icon?: IconName
  disabled?: boolean
}) {
  const [open, setOpen] = useState(false)
  const wrap = useRef<HTMLSpanElement>(null)
  const current = options.find((option) => option.value === value) ?? options[0]

  useEffect(() => {
    if (!open) return
    const outside = (event: MouseEvent) => {
      if (!wrap.current?.contains(event.target as Node)) setOpen(false)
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
        {icon ? <Icon name={icon} size={11} /> : null}
        <span className="composer-chip-label">{current?.label ?? '—'}</span>
        <Icon name="chevron" size={10} />
      </button>
      {open ? (
        <div className="select-menu" role="listbox" aria-label={ariaLabel}>
          {options.map((option) => (
            <button
              key={option.value}
              type="button"
              role="option"
              aria-selected={option.value === value}
              className="select-menu-option"
              onClick={() => {
                setOpen(false)
                onChange(option.value)
              }}
            >
              <span>
                <strong>{option.label}</strong>
                {option.description ? <small>{option.description}</small> : null}
              </span>
              {option.value === value ? <Icon name="check" size={12} /> : null}
            </button>
          ))}
        </div>
      ) : null}
    </span>
  )
}
