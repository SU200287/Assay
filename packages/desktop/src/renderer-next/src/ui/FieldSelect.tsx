import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent
} from 'react'
import { createPortal } from 'react-dom'
import { Icon } from './Icon'
import { placeFieldSelectMenu, type FieldSelectPlacement } from './field-select-position'
import './field-select.css'

export type FieldSelectOption = {
  readonly value: string
  readonly label: string
  readonly description?: string
  readonly disabled?: boolean
}

// 设置页的字段级单选：触发器与设置页输入框同高，菜单通过 portal 固定在视口上，
// 避免被 sr-card 的 overflow:hidden 或 sr-content 的滚动容器裁切。
export function FieldSelect({
  value,
  options,
  onChange,
  ariaLabel,
  disabled = false,
  busy = false,
  className
}: {
  value: string
  options: readonly FieldSelectOption[]
  onChange: (value: string) => void
  ariaLabel: string
  disabled?: boolean
  busy?: boolean
  className?: string
}) {
  const [open, setOpen] = useState(false)
  const [activeIndex, setActiveIndex] = useState(0)
  const [placement, setPlacement] = useState<FieldSelectPlacement | null>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const focusPending = useRef(false)
  const baseId = useId()
  const menuId = `field-select-menu-${baseId}`
  const optionId = (index: number) => `${menuId}-option-${index}`
  const current = options.find((option) => option.value === value) ?? options[0]

  const measure = useCallback(() => {
    const trigger = triggerRef.current
    if (!trigger) return
    const rect = trigger.getBoundingClientRect()
    // 触发器已经滚出视口时收起菜单，避免浮层停在看不见的位置。
    if (rect.bottom <= 0 || rect.top >= window.innerHeight) {
      setOpen(false)
      setPlacement(null)
      return
    }
    setPlacement(
      placeFieldSelectMenu(
        { top: rect.top, bottom: rect.bottom, left: rect.left, width: rect.width },
        { width: window.innerWidth, height: window.innerHeight }
      )
    )
  }, [])

  const closeMenu = useCallback((returnFocus: boolean) => {
    setOpen(false)
    setPlacement(null)
    if (!returnFocus) return
    // 等浮层从 DOM 移除后再回焦，避免焦点停在已被 React 删除的节点上。
    window.requestAnimationFrame(() => triggerRef.current?.focus({ preventScroll: true }))
  }, [])

  const openMenu = useCallback(
    (edge: 'first' | 'last') => {
      if (disabled || busy) return
      const usable = options
        .map((option, index) => (option.disabled ? -1 : index))
        .filter((index) => index >= 0)
      const selected = options.findIndex((option) => option.value === value && !option.disabled)
      const fallback = edge === 'last' ? (usable[usable.length - 1] ?? 0) : (usable[0] ?? 0)
      setActiveIndex(selected >= 0 && edge === 'first' ? selected : fallback)
      focusPending.current = true
      setOpen(true)
    },
    [busy, disabled, options, value]
  )

  useLayoutEffect(() => {
    if (!open) return
    measure()
    const onScroll = (event: Event) => {
      // 菜单自身的滚动不需要重定位，否则会抖动。
      if (event.target instanceof Node && menuRef.current?.contains(event.target)) return
      measure()
    }
    window.addEventListener('scroll', onScroll, true)
    window.addEventListener('resize', measure)
    return () => {
      window.removeEventListener('scroll', onScroll, true)
      window.removeEventListener('resize', measure)
    }
  }, [open, measure])

  useLayoutEffect(() => {
    if (!open || !placement || !focusPending.current) return
    focusPending.current = false
    menuRef.current?.focus({ preventScroll: true })
  }, [open, placement])

  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target
      if (!(target instanceof Node)) return
      if (triggerRef.current?.contains(target) || menuRef.current?.contains(target)) return
      closeMenu(false)
    }
    document.addEventListener('mousedown', onPointerDown)
    return () => document.removeEventListener('mousedown', onPointerDown)
  }, [open, closeMenu])

  const onTriggerKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (disabled || busy) return
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
    event.preventDefault()
    openMenu(event.key === 'ArrowUp' ? 'last' : 'first')
  }

  const onMenuKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault()
      // 设置页也用 Escape 关闭；停在这里，一次按键只收起菜单。
      event.stopPropagation()
      closeMenu(true)
      return
    }
    if (event.key === 'Tab') {
      event.preventDefault()
      closeMenu(true)
      return
    }
    const enabled = options
      .map((option, index) => (option.disabled ? -1 : index))
      .filter((index) => index >= 0)
    if (enabled.length === 0) return
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      setActiveIndex(stepEnabled(options, activeIndex, event.key === 'ArrowDown' ? 1 : -1))
      return
    }
    if (event.key === 'Home' || event.key === 'End') {
      event.preventDefault()
      const target = event.key === 'Home' ? enabled[0] : enabled[enabled.length - 1]
      if (target !== undefined) setActiveIndex(target)
      return
    }
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault()
      const option = options[activeIndex]
      if (option && !option.disabled) {
        onChange(option.value)
        closeMenu(true)
      }
    }
  }

  const menuStyle: CSSProperties | undefined = placement
    ? {
        position: 'fixed',
        left: placement.left,
        width: placement.width,
        maxHeight: placement.maxHeight,
        top: placement.top ?? 'auto',
        bottom: placement.bottom ?? 'auto',
        right: 'auto'
      }
    : undefined

  return (
    <span className={`field-select${className ? ` ${className}` : ''}`}>
      <button
        ref={triggerRef}
        type="button"
        className="field-select-trigger"
        aria-label={`${ariaLabel}：${current?.label ?? '—'}`}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        aria-busy={busy || undefined}
        aria-disabled={disabled || busy || undefined}
        disabled={disabled}
        onClick={() => (open ? closeMenu(false) : openMenu('first'))}
        onKeyDown={onTriggerKeyDown}
      >
        <span className="field-select-label">{current?.label ?? '—'}</span>
        <Icon name="chevron" size={12} className="field-select-chevron" />
      </button>
      {open && placement
        ? createPortal(
            <div
              ref={menuRef}
              id={menuId}
              role="listbox"
              tabIndex={-1}
              aria-label={ariaLabel}
              aria-activedescendant={options[activeIndex] ? optionId(activeIndex) : undefined}
              className="select-menu field-select-menu"
              style={menuStyle}
              onKeyDown={onMenuKeyDown}
            >
              {options.map((option, index) => (
                <button
                  key={option.value}
                  id={optionId(index)}
                  type="button"
                  role="option"
                  tabIndex={-1}
                  aria-selected={option.value === value}
                  aria-disabled={option.disabled || undefined}
                  disabled={option.disabled}
                  className={`select-menu-option${index === activeIndex ? ' is-active' : ''}`}
                  onMouseEnter={() => {
                    if (!option.disabled) setActiveIndex(index)
                  }}
                  onClick={() => {
                    if (!option.disabled) {
                      onChange(option.value)
                      closeMenu(true)
                    }
                  }}
                >
                  <span className="select-menu-option-main">
                    <strong>{option.label}</strong>
                    {option.description ? <small>{option.description}</small> : null}
                  </span>
                  {option.value === value ? <Icon name="check" size={12} /> : null}
                </button>
              ))}
            </div>,
            document.body
          )
        : null}
    </span>
  )
}

// 方向键只在可选中的选项之间移动，跳过被禁用的项。
function stepEnabled(
  options: readonly FieldSelectOption[],
  from: number,
  direction: 1 | -1
): number {
  const total = options.length
  if (total === 0) return 0
  let index = from
  for (let attempts = 0; attempts < total; attempts += 1) {
    index = (index + direction + total) % total
    if (!options[index]?.disabled) return index
  }
  return from
}
