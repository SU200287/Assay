import { useEffect, useRef } from 'react'
import { createPortal } from 'react-dom'

type TerminalMenuProps = {
  x: number
  y: number
  hasSelection: boolean
  onCopy: () => void
  onPaste: () => void
  onQuote?: () => void
  onSelectAll: () => void
  onClear: () => void
  onClose: () => void
  onCloseTerminal: () => void
}

// 终端的右键菜单：只保留和当前终端有关的动作，位置按视口夹住。
export function TerminalMenu({
  x,
  y,
  hasSelection,
  onCopy,
  onPaste,
  onQuote,
  onSelectAll,
  onClear,
  onClose,
  onCloseTerminal
}: TerminalMenuProps) {
  const menu = useRef<HTMLDivElement>(null)
  const left = Math.max(4, Math.min(x, window.innerWidth - 180))
  const top = Math.max(4, Math.min(y, window.innerHeight - 230))

  useEffect(() => {
    const pointer = (event: PointerEvent) => {
      if (event.target instanceof Node && !menu.current?.contains(event.target)) onClose()
    }
    const key = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      onClose()
    }
    const scroll = () => onClose()
    document.addEventListener('pointerdown', pointer, true)
    document.addEventListener('keydown', key, true)
    document.addEventListener('scroll', scroll, true)
    return () => {
      document.removeEventListener('pointerdown', pointer, true)
      document.removeEventListener('keydown', key, true)
      document.removeEventListener('scroll', scroll, true)
    }
  }, [onClose])

  const run = (action: () => void) => () => {
    onClose()
    action()
  }

  return createPortal(
    <div
      ref={menu}
      className="real-terminal-menu"
      role="menu"
      aria-label="终端操作"
      style={{ left, top }}
    >
      <button type="button" role="menuitem" disabled={!hasSelection} onClick={run(onCopy)}>
        复制
      </button>
      <button type="button" role="menuitem" onClick={run(onPaste)}>
        粘贴
      </button>
      {onQuote ? (
        <button type="button" role="menuitem" onClick={run(onQuote)}>
          引用到对话
        </button>
      ) : null}
      <button type="button" role="menuitem" onClick={run(onSelectAll)}>
        全选
      </button>
      <button type="button" role="menuitem" onClick={run(onClear)}>
        清屏
      </button>
      <span className="real-terminal-menu-separator" role="separator" />
      <button type="button" role="menuitem" className="is-danger" onClick={run(onCloseTerminal)}>
        关闭终端
      </button>
    </div>,
    document.body
  )
}
