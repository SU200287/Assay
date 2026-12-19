import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'
import { Icon } from '../ui/Icon'
import './turn-outline.css'

type OutlineEntry = {
  id: string
  level: number
  text: string
}

/**
 * 长回答的「本回合大纲」。
 *
 * 不额外解析 Markdown，直接观察已渲染的会话 DOM：标题至少两个、且滚动高度超过约 1.6 屏时，
 * 在会话右上角出现一枚细小的「大纲」按钮，悬停或点击展开章节索引并跳转。
 */
export function TurnOutline({
  conversationId,
  scrollRef
}: {
  conversationId: string
  scrollRef: RefObject<HTMLDivElement | null>
}) {
  const [entries, setEntries] = useState<OutlineEntry[]>([])
  const [activeId, setActiveId] = useState<string | null>(null)
  const [visible, setVisible] = useState(false)
  const [open, setOpen] = useState(false)
  const wrapRef = useRef<HTMLDivElement>(null)
  const entriesRef = useRef<OutlineEntry[]>([])
  const frameRef = useRef(0)

  const collect = useCallback(() => {
    frameRef.current = 0
    const scroll = scrollRef.current
    if (!scroll) return
    const headings = [...scroll.querySelectorAll<HTMLElement>('.assistant-block .markdown :is(h1, h2, h3)')]
    const next: OutlineEntry[] = []
    let index = 0
    for (const heading of headings) {
      const text = heading.textContent?.replace(/\s+/g, ' ').trim() ?? ''
      if (!text) continue
      const id = `turn-outline-${index++}`
      heading.dataset.outlineId = id
      next.push({ id, level: Number(heading.tagName.slice(1)), text })
    }
    entriesRef.current = next
    setEntries(next)
    setVisible(next.length >= 2 && scroll.scrollHeight > scroll.clientHeight * 1.6)
  }, [scrollRef])

  const scheduleCollect = useCallback(() => {
    if (frameRef.current) return
    frameRef.current = window.requestAnimationFrame(collect)
  }, [collect])

  const updateActive = useCallback(() => {
    const scroll = scrollRef.current
    if (!scroll) return
    const top = scroll.getBoundingClientRect().top + 96
    let current: OutlineEntry | null = null
    for (const entry of entriesRef.current) {
      const heading = scroll.querySelector<HTMLElement>(`[data-outline-id="${entry.id}"]`)
      if (!heading) continue
      if (heading.getBoundingClientRect().top <= top) current = entry
      else break
    }
    setActiveId(current?.id ?? entriesRef.current[0]?.id ?? null)
  }, [scrollRef])

  useEffect(() => {
    setEntries([])
    entriesRef.current = []
    setActiveId(null)
    setOpen(false)
    collect()
    const scroll = scrollRef.current
    if (!scroll) return
    const observer = new MutationObserver(scheduleCollect)
    observer.observe(scroll, { childList: true, subtree: true, characterData: true })
    const resize = new ResizeObserver(scheduleCollect)
    resize.observe(scroll)
    let scrollFrame = 0
    const onScroll = () => {
      if (scrollFrame) return
      scrollFrame = window.requestAnimationFrame(() => {
        scrollFrame = 0
        updateActive()
      })
    }
    scroll.addEventListener('scroll', onScroll, { passive: true })
    updateActive()
    return () => {
      observer.disconnect()
      resize.disconnect()
      scroll.removeEventListener('scroll', onScroll)
      if (scrollFrame) window.cancelAnimationFrame(scrollFrame)
      if (frameRef.current) window.cancelAnimationFrame(frameRef.current)
      frameRef.current = 0
    }
  }, [conversationId, scrollRef, collect, scheduleCollect, updateActive])

  // 点击按钮打开后，点外部或按 Esc 收起；悬停展开由 CSS 负责。
  useEffect(() => {
    if (!open) return
    const onDown = (event: MouseEvent) => {
      if (event.target instanceof Node && wrapRef.current?.contains(event.target)) return
      setOpen(false)
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  if (!visible || entries.length < 2) return null

  const jumpTo = (entry: OutlineEntry) => {
    const scroll = scrollRef.current
    const heading = scroll?.querySelector<HTMLElement>(`[data-outline-id="${entry.id}"]`)
    if (!scroll || !heading) return
    const top =
      scroll.scrollTop + heading.getBoundingClientRect().top - scroll.getBoundingClientRect().top - 18
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    scroll.scrollTo({ top: Math.max(0, top), behavior: reduced ? 'auto' : 'smooth' })
    setActiveId(entry.id)
    setOpen(false)
  }

  return (
    <div className={`turn-outline${open ? ' is-open' : ''}`} ref={wrapRef}>
      <button
        type="button"
        className="turn-outline-toggle"
        aria-expanded={open}
        aria-controls="turn-outline-panel"
        title="本回合大纲"
        onClick={() => setOpen((value) => !value)}
      >
        <Icon name="list" size={12} />
        大纲
      </button>
      <nav className="turn-outline-panel" id="turn-outline-panel" aria-label="本回合大纲">
        <div className="turn-outline-head">
          本回合大纲
          <span>{entries.length}</span>
        </div>
        {entries.map((entry) => (
          <button
            key={entry.id}
            type="button"
            className={`turn-outline-item${entry.id === activeId ? ' is-active' : ''}`}
            data-level={entry.level}
            title={entry.text}
            onClick={() => jumpTo(entry)}
          >
            {entry.text}
          </button>
        ))}
      </nav>
    </div>
  )
}
