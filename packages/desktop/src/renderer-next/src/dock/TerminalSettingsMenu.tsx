import { useEffect, useRef } from 'react'
import { createPortal } from 'react-dom'
import { useTerminalPreferences, type TerminalCursorStyle } from './terminal-preferences'

const CURSORS: readonly { value: TerminalCursorStyle; label: string }[] = [
  { value: 'block', label: '方块' },
  { value: 'bar', label: '竖线' },
  { value: 'underline', label: '下划线' }
]

/** 终端工具栏的快速设置：字号、行高、光标、回滚、复制/粘贴偏好。修改立即生效并持久化。 */
export function TerminalSettingsMenu({
  x,
  y,
  anchor,
  onClose
}: {
  x: number
  y: number
  anchor?: HTMLElement | null
  onClose: () => void
}) {
  const menu = useRef<HTMLDivElement>(null)
  const preferences = useTerminalPreferences((state) => state.preferences)
  const update = useTerminalPreferences((state) => state.update)
  const reset = useTerminalPreferences((state) => state.reset)

  useEffect(() => {
    const pointer = (event: PointerEvent) => {
      if (!(event.target instanceof Node)) return
      if (menu.current?.contains(event.target)) return
      if (anchor?.contains(event.target)) return
      onClose()
    }
    const key = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      onClose()
    }
    document.addEventListener('pointerdown', pointer, true)
    document.addEventListener('keydown', key, true)
    return () => {
      document.removeEventListener('pointerdown', pointer, true)
      document.removeEventListener('keydown', key, true)
    }
  }, [onClose, anchor])

  const left = Math.max(4, Math.min(x, window.innerWidth - 312))
  const top = Math.max(4, Math.min(y, window.innerHeight - 380))

  return createPortal(
    <div
      ref={menu}
      className="terminal-settings-menu"
      role="dialog"
      aria-label="终端设置"
      style={{ left, top }}
    >
      <div className="terminal-commands-head">
        <span>终端设置</span>
        <button type="button" className="terminal-commands-close" title="关闭" aria-label="关闭" onClick={onClose}>
          ×
        </button>
      </div>
      <label className="terminal-setting-row">
        <span>字号</span>
        <input
          type="number"
          min={10}
          max={24}
          step={1}
          value={preferences.fontSize}
          onChange={(event) => update({ fontSize: Number(event.target.value) })}
        />
        <small>px</small>
      </label>
      <label className="terminal-setting-row">
        <span>行高</span>
        <input
          type="range"
          min={1}
          max={2}
          step={0.05}
          value={preferences.lineHeight}
          onChange={(event) => update({ lineHeight: Number(event.target.value) })}
        />
        <small>{preferences.lineHeight.toFixed(2)}</small>
      </label>
      <div className="terminal-setting-row">
        <span>光标</span>
        <div className="terminal-setting-segment" role="group" aria-label="光标样式">
          {CURSORS.map((cursor) => (
            <button
              key={cursor.value}
              type="button"
              aria-pressed={preferences.cursorStyle === cursor.value}
              onClick={() => update({ cursorStyle: cursor.value })}
            >
              {cursor.label}
            </button>
          ))}
        </div>
      </div>
      <label className="terminal-setting-row">
        <span>回滚</span>
        <input
          type="number"
          min={1000}
          max={50000}
          step={1000}
          value={preferences.scrollback}
          onChange={(event) => update({ scrollback: Number(event.target.value) })}
        />
        <small>行</small>
      </label>
      <label className="terminal-setting-check">
        <input
          type="checkbox"
          checked={preferences.copyOnSelect}
          onChange={(event) => update({ copyOnSelect: event.target.checked })}
        />
        <span>选中即复制</span>
      </label>
      <label className="terminal-setting-check">
        <input
          type="checkbox"
          checked={preferences.rightClickPaste}
          onChange={(event) => update({ rightClickPaste: event.target.checked })}
        />
        <span>右键直接粘贴</span>
      </label>
      <label className="terminal-setting-check">
        <input
          type="checkbox"
          checked={preferences.confirmMultiLinePaste}
          onChange={(event) => update({ confirmMultiLinePaste: event.target.checked })}
        />
        <span>多行粘贴前确认</span>
      </label>
      <div className="terminal-command-buttons">
        <button type="button" className="btn small ghost" onClick={reset}>
          恢复默认
        </button>
      </div>
    </div>,
    document.body
  )
}
