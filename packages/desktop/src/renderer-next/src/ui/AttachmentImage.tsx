import {
  useEffect,
  useRef,
  useState,
  type AnimationEvent as ReactAnimationEvent,
  type KeyboardEvent as ReactKeyboardEvent
} from 'react'
import { useAttachmentImageUrl } from './attachment-data'
import './attachment-image.css'

// 焦点限制在查看器内；与确认框、命令面板使用同一套规则。
const FOCUSABLE = 'button:not([disabled]), [tabindex="0"]'

// 关闭动画的时长与 CSS 保持一致；减少动态效果时直接结束，不等待事件。
const EXIT_FALLBACK_MS = 200

function prefersReducedMotion(): boolean {
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

export function AttachmentImage({ id, alt, className }: { id: string; alt: string; className?: string }) {
  // 共享的 LRU 缓存给出 object URL；组件卸载时释放，缩略图和大图使用同一个 URL。
  const { url: src, failed: error } = useAttachmentImageUrl(id)
  const [open, setOpen] = useState(false)
  // 退场期间保持挂载，动画结束（或兜底计时器到点）才真正关闭。
  const [closing, setClosing] = useState(false)
  const overlayRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const closingRef = useRef(false)
  const finalizedRef = useRef(false)

  // 关闭后把焦点还给缩略图按钮；若它已随消息消失则留在原处。
  const finishClose = () => {
    if (finalizedRef.current) return
    finalizedRef.current = true
    closingRef.current = false
    setOpen(false)
    setClosing(false)
    window.requestAnimationFrame(() => {
      const trigger = triggerRef.current
      if (trigger && trigger.isConnected) trigger.focus()
    })
  }

  const close = () => {
    if (closingRef.current || finalizedRef.current) return
    if (prefersReducedMotion()) {
      finishClose()
      return
    }
    closingRef.current = true
    setClosing(true)
  }

  const openViewer = () => {
    finalizedRef.current = false
    closingRef.current = false
    setOpen(true)
  }

  // 查看器打开后先聚焦遮罩本身，Tab 再进入关闭按钮。
  useEffect(() => {
    if (open && !closing) overlayRef.current?.focus()
  }, [open, closing])

  useEffect(() => {
    if (!open) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.isComposing) return
      // 焦点在别的弹层上时不关闭自己；焦点落到 body（例如点了图片）仍可关闭。
      const activeElement = document.activeElement
      if (activeElement instanceof HTMLElement && activeElement !== document.body) {
        const owner = activeElement.closest('[role="dialog"]')
        if (owner && owner !== overlayRef.current) return
      }
      event.preventDefault()
      close()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open])

  useEffect(() => {
    if (!closing) return
    // 动画事件在个别环境可能被吞掉，兜底保证查看器一定关闭。
    const timer = window.setTimeout(finishClose, EXIT_FALLBACK_MS)
    return () => window.clearTimeout(timer)
  }, [closing])

  const trapFocus = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'Tab') return
    const overlay = overlayRef.current
    if (!overlay) return
    const focusables = [...overlay.querySelectorAll<HTMLElement>(FOCUSABLE)]
    const first = focusables[0]
    const last = focusables[focusables.length - 1]
    if (!first || !last) {
      event.preventDefault()
      return
    }
    const activeElement = document.activeElement
    if (event.shiftKey) {
      if (activeElement === first || activeElement === overlay) {
        event.preventDefault()
        last.focus()
      }
    } else if (activeElement === last || activeElement === overlay) {
      event.preventDefault()
      first.focus()
    }
  }

  const onOverlayAnimationEnd = (event: ReactAnimationEvent<HTMLDivElement>) => {
    if (!closing || event.target !== event.currentTarget) return
    if (event.animationName !== 'popup-overlay-out') return
    finishClose()
  }

  if (error) return <div className="note">截图读取失败</div>
  if (!src) return <div className="note">正在读取截图…</div>
  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className="shot-open"
        onClick={openViewer}
        aria-label={`查看大图：${alt}`}
      >
        <img className={className ?? 'tool-shot'} src={src} alt={alt} loading="lazy" />
      </button>
      {open ? (
        <div
          ref={overlayRef}
          className={`shot-overlay popup-overlay${closing ? ' is-closing' : ''}`}
          role="dialog"
          aria-modal="true"
          aria-label={alt}
          tabIndex={-1}
          onMouseDown={(event) => {
            // 只在遮罩本身按下时关闭；点图片或关闭按钮不会误关。
            if (event.target === event.currentTarget) close()
          }}
          onKeyDown={trapFocus}
          onAnimationEnd={onOverlayAnimationEnd}
        >
          <img className={`popup-surface${closing ? ' is-closing' : ''}`} src={src} alt={alt} />
          <button type="button" className="shot-close" aria-label="关闭大图" onClick={close}>
            Esc
          </button>
        </div>
      ) : null}
    </>
  )
}
