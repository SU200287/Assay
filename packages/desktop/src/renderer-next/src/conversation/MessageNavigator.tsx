import { useEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { Icon } from '../ui/Icon'
import { messageRailPreview, messageRailTime, type UserChatItem } from './message-rail'
import './message-nav.css'

function MatchText({ text, needle }: { text: string; needle: string }) {
  if (!needle) return <>{text}</>
  const at = text.toLowerCase().indexOf(needle)
  if (at < 0) return <>{text}</>
  return (
    <>
      {text.slice(0, at)}
      <mark className="message-nav-mark">{text.slice(at, at + needle.length)}</mark>
      {text.slice(at + needle.length)}
    </>
  )
}

/**
 * 刻度旁的全部消息列表（Orca 的 rail message panel）。
 *
 * 悬停刻度打开的列表不抢焦点，只有从顶部按钮或 Alt+↓ 打开时才把焦点放进筛选框；
 * 点任意一行会交给刻度组件去展开旧分页并滚回原消息。
 */
export function MessageNavigator({
  panelRef,
  right,
  items,
  activeId,
  loading,
  focusOnOpen,
  onPick,
  onEscape,
  onPointerEnter,
  onPointerLeave
}: {
  panelRef: RefObject<HTMLDivElement | null>
  /** 面板右边距；随刻度列的滚动条避让值变化，null 时用样式表兜底值。 */
  right: number | null
  /** 发过的消息，按时间从早到晚。 */
  items: readonly UserChatItem[]
  activeId: string | null
  /** 更早的分页还在读取。 */
  loading: boolean
  focusOnOpen: boolean
  onPick: (id: string) => void
  onEscape: () => void
  onPointerEnter: () => void
  onPointerLeave: () => void
}) {
  const input = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const [query, setQuery] = useState('')
  const needle = query.trim().toLowerCase()

  const numbers = useMemo(() => new Map(items.map((item, index) => [item.id, index + 1])), [items])
  // 和列表展示保持同一段文字：命中出现在被截断的预览里才能高亮，避免“搜到了却看不见”。
  const shown = useMemo(() => {
    if (!needle) return items
    return items.filter((item) => messageRailPreview(item, 200).toLowerCase().includes(needle))
  }, [items, needle])

  useEffect(() => {
    if (!focusOnOpen) return
    input.current?.focus()
    input.current?.select()
  }, [focusOnOpen])

  // 打开时把当前读到的消息滚进列表；筛选变化后回到顶部，避免停在空白的尾部。
  useEffect(() => {
    const element = list.current
    if (!element) return
    if (query.trim()) {
      element.scrollTop = 0
      return
    }
    const current = element.querySelector<HTMLElement>('.message-nav-row.is-current')
    if (current) current.scrollIntoView({ block: 'nearest' })
  }, [query])

  return (
    <div
      ref={panelRef}
      className="message-nav"
      style={right === null ? undefined : { right }}
      role={focusOnOpen ? 'dialog' : undefined}
      aria-modal={focusOnOpen ? false : undefined}
      aria-label="你的消息"
      data-rail-list
      onPointerEnter={onPointerEnter}
      onPointerLeave={onPointerLeave}
      onKeyDown={(event) => {
        if (event.key !== 'Escape') return
        event.preventDefault()
        event.stopPropagation()
        if (query.length > 0) {
          setQuery('')
          return
        }
        onEscape()
      }}
    >
      <div className="message-nav-head">
        <Icon name="search" size={13} />
        <input
          ref={input}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'ArrowDown' && shown.length > 0) {
              event.preventDefault()
              list.current?.querySelector<HTMLElement>('.message-nav-row')?.focus()
            } else if (event.key === 'Enter' && shown.length > 0) {
              event.preventDefault()
              const first = shown[0]
              if (first) onPick(first.id)
            }
          }}
          placeholder="筛选你的消息"
          aria-label="筛选你的消息"
          autoComplete="off"
        />
        <span className="message-nav-count" aria-hidden="true">
          {shown.length}
        </span>
      </div>
      {loading ? <div className="message-nav-loading">正在读取更早的消息…</div> : null}
      <div ref={list} className="message-nav-list" role="listbox" aria-label="你的消息">
        {shown.length === 0 ? (
          <div className="message-nav-empty">
            {query.trim() ? '没有匹配的消息' : '还没有发送过消息'}
          </div>
        ) : null}
        {shown.map((item) => {
          const current = item.id === activeId
          return (
            <button
              key={item.id}
              type="button"
              role="option"
              aria-selected={current}
              className={`message-nav-row${current ? ' is-current' : ''}`}
              onClick={() => onPick(item.id)}
            >
              <span className="message-nav-number mono">{numbers.get(item.id) ?? 0}</span>
              <span className="message-nav-text">
                <MatchText text={messageRailPreview(item)} needle={needle} />
              </span>
              <span className="message-nav-time mono">{messageRailTime(item.at)}</span>
            </button>
          )
        })}
      </div>
    </div>
  )
}
