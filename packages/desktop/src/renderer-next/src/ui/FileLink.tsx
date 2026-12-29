import { useEffect, useRef, useState, type FocusEvent, type MouseEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useCore } from '../core/core'
import { Icon } from './Icon'
import { PathText } from './PathText'
import { isAbsoluteFilePath, isFileTarget, isFilePath, parseFileTarget, resolveFilePath } from '../dock/file-target'
import './file-link.css'

export { isFileTarget, isFilePath }

/** 切到文件页签并打开指定文件；面板可能还挂在别的页签上，等它挂载两帧后再投递定位事件。 */
export function openFileInFilesTab(file: string, line?: number, col?: number): void {
  window.dispatchEvent(new CustomEvent('assay:open-dock-tab', { detail: { tab: 'files' } }))
  const detail = {
    path: file,
    ...(line !== undefined ? { line } : {}),
    ...(col !== undefined ? { col } : {})
  }
  window.requestAnimationFrame(() => {
    window.requestAnimationFrame(() => {
      window.dispatchEvent(new CustomEvent('assay:open-file', { detail }))
    })
  })
}

// A file path the agent printed, absolute or relative to the conversation workspace, optionally
// with `:line[:col]`. Hovering or focusing it reveals the same actions the desktop shell offers
// for a file; clicking lands on the line. The menu is portaled so a table's overflow cannot clip it.
export function FileLink({ path, label }: { path: string; label?: ReactNode }) {
  const target = parseFileTarget(path)
  const raw = target?.path ?? path
  const workspacePath = useCore(
    (state) => state.conversations.find((each) => each.id === state.activeId)?.workspacePath ?? null
  )
  const file = resolveFilePath(raw, workspacePath)
  const line = target?.line
  const canResolve = isAbsoluteFilePath(raw) || Boolean(workspacePath)
  const [menu, setMenu] = useState<{ left: number; top: number } | null>(null)
  const anchor = useRef<HTMLSpanElement>(null)
  const menuRef = useRef<HTMLSpanElement>(null)
  const closeTimer = useRef<number | null>(null)

  const cancelClose = () => {
    if (closeTimer.current !== null) {
      window.clearTimeout(closeTimer.current)
      closeTimer.current = null
    }
  }
  const closeMenu = () => {
    cancelClose()
    setMenu(null)
  }
  const openMenu = () => {
    cancelClose()
    const rect = anchor.current?.getBoundingClientRect()
    if (!rect) return
    setMenu({ left: rect.left, top: rect.bottom + 5 })
  }
  const closeSoon = () => {
    cancelClose()
    closeTimer.current = window.setTimeout(() => {
      closeTimer.current = null
      setMenu(null)
    }, 140)
  }
  const handleBlur = (event: FocusEvent<HTMLElement>) => {
    const next = event.relatedTarget
    if (next instanceof Node && (anchor.current?.contains(next) || menuRef.current?.contains(next))) return
    closeSoon()
  }

  useEffect(() => cancelClose, [])
  useEffect(() => {
    if (!menu) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') closeMenu()
    }
    const onScroll = () => closeMenu()
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('scroll', onScroll, true)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('scroll', onScroll, true)
    }
  }, [menu])

  // 文件名和菜单项共用同一条打开路径：只切一次页签、只投递一次定位事件，
  // 并阻止点击继续冒泡到消息层的其他入口。
  const openInPanel = (event?: MouseEvent) => {
    event?.stopPropagation()
    closeMenu()
    openFileInFilesTab(file, line, target?.col)
  }
  const openDefault = () => {
    closeMenu()
    void window.antumi?.openFile?.(file)
  }
  const reveal = () => {
    closeMenu()
    void window.antumi?.revealFile?.([file])
  }
  const copy = () => {
    closeMenu()
    void navigator.clipboard.writeText(file)
  }
  const openTitle = !canResolve
    ? `无法定位工作区：${raw}`
    : line !== undefined
      ? `打开 ${file} 第 ${line} 行`
      : file
  return (
    <span
      ref={anchor}
      className="file-link"
      onMouseEnter={openMenu}
      onMouseLeave={closeSoon}
      onFocus={openMenu}
      onBlur={handleBlur}
    >
      <button type="button" className="file-link-name" title={openTitle} onClick={openInPanel}>
        <PathText>{label ?? path}</PathText>
      </button>
      {menu
        ? createPortal(
            <span
              ref={menuRef}
              className="file-link-menu"
              role="menu"
              style={{ left: menu.left, top: menu.top }}
              onMouseEnter={cancelClose}
              onMouseLeave={closeSoon}
              onFocus={cancelClose}
              onBlur={handleBlur}
            >
              <button type="button" role="menuitem" onClick={openInPanel}>
                <Icon name="file" size={11} />
                {line !== undefined ? `打开第 ${line} 行` : '打开文件'}
              </button>
              <button type="button" role="menuitem" onClick={openDefault}>
                <Icon name="play" size={11} />
                用默认应用打开
              </button>
              <button type="button" role="menuitem" onClick={reveal}>
                <Icon name="folder" size={11} />
                在文件资源管理器中显示
              </button>
              <button type="button" role="menuitem" onClick={copy}>
                <Icon name="copy" size={11} />
                复制路径
              </button>
            </span>,
            document.body
          )
        : null}
    </span>
  )
}
