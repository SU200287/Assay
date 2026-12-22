import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type RefObject
} from 'react'
import type { ChatItem } from '@antumi/protocol'
import { useCore } from '../core/core'
import { MessageNavigator } from './MessageNavigator'
import {
  MESSAGE_RAIL_MAX_TICKS,
  isUserChatItem,
  messageRailPreview,
  messageRailTime,
  selectMessageRailTicks,
  type UserChatItem
} from './message-rail'
import './message-nav.css'

const WHEEL_DELTA_LINE = 1
const WHEEL_DELTA_PAGE = 2
/** 行模式的滚轮增量约为每个刻度 3 行，按 16px 一行折算成像素。 */
const WHEEL_LINE_PX = 16
/** 悬停整条刻度多久后打开全部消息列表。 */
const LIST_OPEN_MS = 200
const LIST_CLOSE_MS = 150
const PREVIEW_CLOSE_MS = 120
/** 滚动停下后再读当前消息，避免滚动中每帧查询 DOM。 */
const ACTIVE_IDLE_MS = 120
/** 和 Orca 一致：窗格太窄时预览会遮住正文，干脆不画刻度。 */
const MIN_RAIL_WIDTH_PX = 512
/** 刻度列与滚动条之间至少留出的间距。 */
const RAIL_SCROLLBAR_GAP = 10
/** 覆盖式滚动条不占布局宽度，也至少离右边缘这么远，避免压住它的拖动区。 */
const RAIL_MIN_RIGHT_PX = 16
const RAIL_WIDTH_PX = 24
/** 列表/预览与刻度列之间的间距。 */
const PANEL_GAP_PX = 10

function mergeUserItems(
  previous: UserChatItem[],
  incoming: Iterable<UserChatItem>
): UserChatItem[] {
  const merged = new Map(previous.map((item) => [item.id, item]))
  let changed = false
  for (const item of incoming) {
    if (merged.get(item.id) === item) continue
    merged.set(item.id, item)
    changed = true
  }
  if (!changed) return previous
  return [...merged.values()].sort((left, right) => left.at - right.at)
}

function itemElement(root: HTMLElement, id: string): HTMLElement | null {
  return root.querySelector<HTMLElement>(`[data-find-id="${CSS.escape(id)}"]`)
}

/**
 * 会话右侧的消息刻度（Orca 的 message rail）。
 *
 * 刻度按发送顺序排列，当前读到的消息更亮；短会话悬停某格直接预览该消息，长会话悬停刻度
 * 打开“你发过的消息”列表。点刻度或列表项都会把对应消息滚回视口中间。
 */
export function MessageRail({
  conversationId,
  items,
  scrollRef,
  onReveal
}: {
  conversationId: string
  items: readonly ChatItem[]
  scrollRef: RefObject<HTMLDivElement | null>
  onReveal: (id: string) => Promise<boolean>
}) {
  const rpc = useCore((state) => state.rpc)
  const pageToken = useCore((state) => state.pages[conversationId])
  // 乐观切会话时这个组件会先挂载、pages 后到；等首个页令牌出现再开始独立翻页。
  const historyStarted = useRef(false)
  // 轻量接口失败后不再重试；退回分页读取。
  const outlineFailed = useRef(false)
  const [users, setUsers] = useState<UserChatItem[]>([])
  const [loadingHistory, setLoadingHistory] = useState(false)
  const [activeId, setActiveId] = useState<string | null>(null)
  const [previewId, setPreviewId] = useState<string | null>(null)
  const [previewTop, setPreviewTop] = useState(0)
  const [listOpen, setListOpen] = useState(false)
  const [listFocus, setListFocus] = useState(false)
  const [hovering, setHovering] = useState(false)
  const [latched, setLatched] = useState(false)
  const [wideEnough, setWideEnough] = useState(true)
  const [railCenter, setRailCenter] = useState<number | null>(null)
  const [railRight, setRailRight] = useState<number | null>(null)
  // 拖动右栏时 ResizeObserver 每帧回调；数值没变就跳过 setState，省掉整条刻度的重渲染。
  const railMetricsRef = useRef<{ center: number | null; right: number | null; wide: boolean }>({
    center: null,
    right: null,
    wide: true
  })
  const [pendingId, setPendingId] = useState<string | null>(null)
  const [focusId, setFocusId] = useState<string | null>(null)

  const railRef = useRef<HTMLDivElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  const openTimer = useRef<number | null>(null)
  const closeTimer = useRef<number | null>(null)
  const previewTimer = useRef<number | null>(null)
  const activeTimer = useRef<number | null>(null)
  const jumpToken = useRef(0)
  // 点击跳转后，滚动过程还会触发当前消息重算；锁住被点的刻度，直到用户自己滚动或它离开视口。
  const jumpLatch = useRef<{ id: string; offset: number | null } | null>(null)
  const itemsRef = useRef(items)
  itemsRef.current = items
  const usersRef = useRef(users)
  usersRef.current = users

  // /clear 分界出现后，清空前的消息不再出现在当前对话里：丢掉旧刻度并重新读取清空后的用户消息。
  const clearMarker = useMemo(() => {
    for (let index = items.length - 1; index >= 0; index--) {
      const item = items[index]
      if (item?.kind === 'contextClear') return item
    }
    return null
  }, [items])
  const seenClearId = useRef<string | null>(null)
  useEffect(() => {
    const id = clearMarker?.id ?? null
    if (id === seenClearId.current) return
    seenClearId.current = id
    if (id === null) return
    historyStarted.current = false
    outlineFailed.current = false
    setUsers(items.filter(isUserChatItem))
    setActiveId(null)
  }, [clearMarker, items])

  // 读入发过的全部消息。新 core 有轻量的 userChatItems（只传用户消息）；旧 core 没有
  // 时才按游标翻 chatItems，把工具输出也读一遍。
  useEffect(() => {
    if (!rpc || historyStarted.current) return
    const outlined = rpc.features.includes('chat-user-outline') && !outlineFailed.current
    if (!outlined && !pageToken) return
    historyStarted.current = true
    let cancelled = false
    const collected = new Map<string, UserChatItem>()
    for (const item of itemsRef.current) {
      if (isUserChatItem(item)) collected.set(item.id, item)
    }
    setUsers((previous) => mergeUserItems(previous, collected.values()))
    setLoadingHistory(true)

    const finish = () => {
      if (cancelled) return
      setUsers((previous) => mergeUserItems(previous, collected.values()))
      setLoadingHistory(false)
    }
    const readPages = async (token: { before: string | null; cursor?: string | null }) => {
      // 新 core 用 item 游标，能从长 stage 中间精确续读；旧 core 没有 cursor 时才退回 stage 游标。
      const itemCursor = token.cursor !== undefined
      let cursor = token.cursor ?? null
      let before = token.before ?? null
      const seen = new Set<string>()
      while (!cancelled && (itemCursor ? cursor !== null : before !== null)) {
        const at = itemCursor ? cursor! : before!
        // 防御游标原地打转；正常情况下每页都会推进到更早的位置。
        if (seen.has(at)) break
        seen.add(at)
        const page = await rpc.call('conversations.chatItems', {
          id: conversationId,
          ...(itemCursor ? { cursor: at } : { before: at }),
          limit: 1000
        })
        for (const item of page.items) {
          if (isUserChatItem(item)) collected.set(item.id, item)
        }
        if (itemCursor) cursor = page.cursor ?? null
        else before = page.before
      }
    }

    void (async () => {
      if (outlined) {
        try {
          const outline = await rpc.call('conversations.userChatItems', { id: conversationId })
          for (const item of outline.items) {
            if (isUserChatItem(item)) collected.set(item.id, item)
          }
          finish()
          return
        } catch {
          // 轻量接口失败时退回分页；当前已加载的消息仍然可以出刻度和跳转。
          outlineFailed.current = true
        }
      }
      const token = pageToken ?? useCore.getState().pages[conversationId]
      if (!token) {
        // 分页令牌还没到：允许首屏成功后重新触发这个 effect。
        historyStarted.current = false
        finish()
        return
      }
      try {
        await readPages(token)
      } catch {
        // 更早的分页读不到时，当前已加载的消息仍然可以出刻度和跳转。
      }
      finish()
    })()

    return () => {
      cancelled = true
    }
  }, [conversationId, rpc, pageToken])

  // 新发出、编辑或重发的消息会带着新 revision 出现在 items 里；按 id 合并，不打断已翻到的历史。
  useEffect(() => {
    setUsers((previous) => mergeUserItems(previous, items.filter(isUserChatItem)))
  }, [items])

  // 刻度居中于正文滚动区，而不是整个 main：底部输入框长高时不会把刻度推下去。
  // 右边距按滚动条实际宽度计算；Windows 原生滚动条比主题的 8px 宽，固定 12px 会压住拖动区。
  useLayoutEffect(() => {
    const element = scrollRef.current
    if (!element) return
    const measure = () => {
      const metrics = railMetricsRef.current
      const center = element.offsetTop + element.offsetHeight / 2
      if (metrics.center !== center) {
        metrics.center = center
        setRailCenter(center)
      }
      const scrollbarWidth = Math.max(0, element.offsetWidth - element.clientWidth)
      const right = Math.max(RAIL_MIN_RIGHT_PX, scrollbarWidth + RAIL_SCROLLBAR_GAP)
      if (metrics.right !== right) {
        metrics.right = right
        setRailRight(right)
      }
    }
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [scrollRef])

  // 窗格太窄时只保留列表入口（顶部按钮），不画会压住正文的刻度。
  useLayoutEffect(() => {
    const element = scrollRef.current
    if (!element) return
    const measure = () => {
      const wide = element.clientWidth >= MIN_RAIL_WIDTH_PX
      if (railMetricsRef.current.wide === wide) return
      railMetricsRef.current.wide = wide
      setWideEnough(wide)
    }
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [scrollRef])

  const readActive = useCallback(() => {
    const element = scrollRef.current
    const known = usersRef.current
    if (!element || known.length === 0) return

    const latch = jumpLatch.current
    if (latch) {
      // 还在展开旧分页：先保持被点的刻度，等它滚到位再记录相对位置。
      if (latch.offset === null) {
        setActiveId(latch.id)
        return
      }
      const node = itemElement(element, latch.id)
      const box = element.getBoundingClientRect()
      if (node) {
        const rect = node.getBoundingClientRect()
        const offset = rect.top - box.top
        // 消息仍在视口内、且位置没被用户滚动改变时，保持它高亮（Orca 的 clicked tick）。
        if (rect.bottom > box.top && offset < box.height && Math.abs(offset - latch.offset) <= 2) {
          setActiveId(latch.id)
          return
        }
      }
      jumpLatch.current = null
    }

    if (element.scrollHeight - element.clientHeight - element.scrollTop <= 32) {
      setActiveId(known[known.length - 1]?.id ?? null)
      return
    }

    // 已挂载的行按顺序排列：找到最后一条顶边进入视口上沿的消息就是当前阅读位置。
    // 更早的轮次可能被窗口卸载（querySelector 返回 null），跳过它们继续往后找。
    const fold = element.getBoundingClientRect().top + 40
    let active: string | null = null
    let firstMounted: string | null = null
    for (const item of known) {
      const node = itemElement(element, item.id)
      if (!node) continue
      firstMounted ??= item.id
      if (node.getBoundingClientRect().top <= fold) {
        active = item.id
      } else {
        break
      }
    }
    setActiveId(active ?? firstMounted)
  }, [scrollRef])

  useEffect(() => {
    const element = scrollRef.current
    if (!element) return
    const schedule = () => {
      if (activeTimer.current !== null) window.clearTimeout(activeTimer.current)
      activeTimer.current = window.setTimeout(() => {
        activeTimer.current = null
        readActive()
      }, ACTIVE_IDLE_MS)
    }
    schedule()
    element.addEventListener('scroll', schedule, { passive: true })
    return () => {
      element.removeEventListener('scroll', schedule)
      if (activeTimer.current !== null) {
        window.clearTimeout(activeTimer.current)
        activeTimer.current = null
      }
    }
  }, [readActive, scrollRef])

  // 消息、历史或窗口变化后立即补一次，新消息不用等下一次滚动才有高亮。
  useEffect(() => {
    readActive()
  }, [readActive, users])

  const listMode = users.length > MESSAGE_RAIL_MAX_TICKS

  // 会话长到需要列表时，单条预览没有意义；收起它，避免刻度还停在预览态。
  useEffect(() => {
    if (listMode) setPreviewId(null)
  }, [listMode])

  const ticks = useMemo(
    () => selectMessageRailTicks(users, [activeId, previewId, focusId]),
    [users, activeId, previewId, focusId]
  )
  const positions = useMemo(
    () => new Map(users.map((item, index) => [item.id, index])),
    [users]
  )
  const previewed =
    previewId === null ? null : (users.find((item) => item.id === previewId) ?? null)
  // 列表和预览贴在刻度列左侧，跟随同一个滚动条宽度，窄滚动条/覆盖式滚动条下也不会错位。
  const panelRight = railRight === null ? null : railRight + RAIL_WIDTH_PX + PANEL_GAP_PX

  const tabStopId =
    (focusId !== null && ticks.some((item) => item.id === focusId) ? focusId : null) ??
    (activeId !== null && ticks.some((item) => item.id === activeId) ? activeId : null) ??
    ticks[0]?.id ??
    null

  const cancelListTimers = useCallback(() => {
    if (openTimer.current !== null) {
      window.clearTimeout(openTimer.current)
      openTimer.current = null
    }
    if (closeTimer.current !== null) {
      window.clearTimeout(closeTimer.current)
      closeTimer.current = null
    }
  }, [])

  const cancelPreviewTimer = useCallback(() => {
    if (previewTimer.current === null) return
    window.clearTimeout(previewTimer.current)
    previewTimer.current = null
  }, [])

  const closeList = useCallback(() => {
    cancelListTimers()
    setListOpen(false)
    setListFocus(false)
  }, [cancelListTimers])

  const openList = useCallback(
    (focus: boolean) => {
      if (usersRef.current.length === 0) return
      cancelListTimers()
      setLatched(false)
      setPreviewId(null)
      setListOpen(true)
      setListFocus(focus)
    },
    [cancelListTimers]
  )

  const scheduleClose = useCallback(() => {
    if (listFocus) return
    if (closeTimer.current !== null) return
    closeTimer.current = window.setTimeout(() => {
      closeTimer.current = null
      setListOpen(false)
    }, LIST_CLOSE_MS)
  }, [listFocus])

  const cancelClose = useCallback(() => {
    if (closeTimer.current === null) return
    window.clearTimeout(closeTimer.current)
    closeTimer.current = null
  }, [])

  // 刻度多到画不下时，悬停整条刻度后打开完整列表；短会话仍按格预览。
  useEffect(() => {
    if (!hovering || !listMode || listOpen || latched) return
    cancelClose()
    if (openTimer.current !== null) return
    openTimer.current = window.setTimeout(() => {
      openTimer.current = null
      setListOpen(true)
      setListFocus(false)
    }, LIST_OPEN_MS)
    return () => {
      if (openTimer.current !== null) {
        window.clearTimeout(openTimer.current)
        openTimer.current = null
      }
    }
  }, [cancelClose, hovering, latched, listMode, listOpen])

  // Escape 后指针还在刻度上时不立刻重开；移出刻度和列表后再恢复悬停行为。
  useEffect(() => {
    if (!latched) return
    const onMove = (event: PointerEvent) => {
      const target = event.target instanceof Node ? event.target : null
      if (railRef.current?.contains(target) || panelRef.current?.contains(target)) return
      setLatched(false)
    }
    document.addEventListener('pointermove', onMove, true)
    return () => document.removeEventListener('pointermove', onMove, true)
  }, [latched])

  // 键盘打开的列表是浮层，点到外面就关；悬停打开的列表沿用指针离开的延迟关闭。
  // 顶部“消息导航”按钮自己负责开合，不能被 pointerdown 先关掉再被 click 打开。
  useEffect(() => {
    if (!listOpen || !listFocus) return
    const onDown = (event: PointerEvent) => {
      const target = event.target instanceof Element ? event.target : null
      if (target?.closest('.thread-head')) return
      if (railRef.current?.contains(target) || panelRef.current?.contains(target)) return
      closeList()
    }
    window.addEventListener('pointerdown', onDown)
    return () => window.removeEventListener('pointerdown', onDown)
  }, [closeList, listFocus, listOpen])

  useEffect(() => {
    const toggle = () => {
      if (usersRef.current.length === 0) return
      if (listOpen) closeList()
      else openList(true)
    }
    window.addEventListener('assay:message-nav', toggle)
    return () => window.removeEventListener('assay:message-nav', toggle)
  }, [closeList, listOpen, openList])

  useEffect(
    () => () => {
      cancelListTimers()
      cancelPreviewTimer()
      if (activeTimer.current !== null) window.clearTimeout(activeTimer.current)
    },
    [cancelListTimers, cancelPreviewTimer]
  )

  // 保持键盘选中的刻度挂载；抽样后它可能才被加进来，等渲染提交再聚焦。
  useLayoutEffect(() => {
    if (focusId === null) return
    const button = railRef.current?.querySelector<HTMLButtonElement>(
      `[data-rail-tick="${CSS.escape(focusId)}"]`
    )
    button?.focus()
  }, [focusId, ticks])

  const showPreview = useCallback((item: UserChatItem, button: HTMLElement) => {
    cancelPreviewTimer()
    const parent = railRef.current?.offsetParent
    if (parent instanceof HTMLElement) {
      const parentRect = parent.getBoundingClientRect()
      const rect = button.getBoundingClientRect()
      const center = rect.top - parentRect.top + rect.height / 2
      // 预览高约 90px；贴边时向内收，避免浮层被窗格裁掉。
      setPreviewTop(Math.max(72, Math.min(center, parentRect.height - 72)))
    }
    setPreviewId(item.id)
  }, [cancelPreviewTimer])

  const schedulePreviewClose = useCallback(() => {
    cancelPreviewTimer()
    previewTimer.current = window.setTimeout(() => {
      previewTimer.current = null
      setPreviewId(null)
    }, PREVIEW_CLOSE_MS)
  }, [cancelPreviewTimer])

  const jump = useCallback(
    async (id: string) => {
      const token = ++jumpToken.current
      cancelListTimers()
      cancelPreviewTimer()
      setPreviewId(null)
      setHovering(false)
      setListOpen(false)
      setListFocus(false)
      setPendingId(id)
      setActiveId(id)
      jumpLatch.current = { id, offset: null }
      try {
        await onReveal(id)
        const root = scrollRef.current
        const node = root ? itemElement(root, id) : null
        if (root && node) {
          // 滚到位后记录它相对视口的位置；之后的滚动只要不改变这个位置就保持它高亮。
          jumpLatch.current = {
            id,
            offset: node.getBoundingClientRect().top - root.getBoundingClientRect().top
          }
          setActiveId(id)
        } else {
          jumpLatch.current = null
        }
      } finally {
        if (token === jumpToken.current) setPendingId(null)
      }
    },
    [cancelListTimers, cancelPreviewTimer, onReveal, scrollRef]
  )

  const onRailKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.defaultPrevented) return
    if (event.altKey && event.key === 'ArrowDown') {
      if (event.ctrlKey || event.metaKey || event.shiftKey) return
      event.preventDefault()
      openList(true)
      return
    }
    if (event.key === 'Escape') {
      if (!listOpen && previewId === null) return
      event.preventDefault()
      closeList()
      setPreviewId(null)
      setLatched(listOpen)
      return
    }
    const current = focusId ?? activeId
    const index = users.findIndex((item) => item.id === current)
    let next: number | null = null
    if (event.key === 'ArrowDown') next = Math.min(users.length - 1, index + 1)
    else if (event.key === 'ArrowUp') next = Math.max(0, index - 1)
    else if (event.key === 'Home') next = 0
    else if (event.key === 'End') next = users.length - 1
    if (next === null) return
    const item = users[next]
    if (!item) return
    event.preventDefault()
    setFocusId(item.id)
  }

  if (users.length === 0) return null

  return (
    <>
      {wideEnough ? (
        <div
          ref={railRef}
          className="message-rail"
          style={{
            ...(railCenter === null ? {} : { top: railCenter }),
            ...(railRight === null ? {} : { right: railRight })
          }}
          role="toolbar"
          aria-label="你的消息"
          aria-orientation="vertical"
          data-message-rail
          data-list-open={listOpen || undefined}
          onPointerEnter={(event) => {
            if (event.pointerType === 'touch') return
            // 从列表退回刻度时不能沿用面板离开时排好的关闭定时器。
            cancelClose()
            setHovering(true)
          }}
          onPointerLeave={(event) => {
            if (event.pointerType === 'touch') return
            setHovering(false)
            if (previewId !== null) schedulePreviewClose()
            if (listOpen) scheduleClose()
          }}
          onBlur={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget)) setFocusId(null)
          }}
          onKeyDown={onRailKeyDown}
          onWheel={(event) => {
            const element = scrollRef.current
            if (!element || event.ctrlKey) return
            const scale =
              event.deltaMode === WHEEL_DELTA_LINE
                ? WHEEL_LINE_PX
                : event.deltaMode === WHEEL_DELTA_PAGE
                  ? element.clientHeight
                  : 1
            element.scrollTop += event.deltaY * scale
          }}
        >
          {ticks.map((item) => {
            const position = (positions.get(item.id) ?? 0) + 1
            const classes = [
              'message-rail-tick',
              item.id === activeId ? 'is-active' : '',
              item.id === previewId ? 'is-preview' : '',
              item.id === pendingId ? 'is-pending' : ''
            ]
              .filter(Boolean)
              .join(' ')
            return (
              <button
                key={item.id}
                type="button"
                className={classes}
                data-rail-tick={item.id}
                tabIndex={item.id === tabStopId ? 0 : -1}
                aria-label={`第 ${position} 条，共 ${users.length} 条：${messageRailPreview(item)}`}
                aria-current={item.id === activeId ? 'true' : undefined}
                aria-busy={item.id === pendingId ? true : undefined}
                aria-keyshortcuts={listMode ? 'Alt+ArrowDown' : undefined}
                onPointerEnter={(event) => {
                  if (event.pointerType === 'touch' || listMode) return
                  showPreview(item, event.currentTarget)
                }}
                onPointerLeave={() => {
                  if (!listMode) schedulePreviewClose()
                }}
                onFocus={(event) => {
                  // 点击也会聚焦，但只有键盘聚焦才弹预览；点击本身就是跳转。
                  if (event.currentTarget.matches(':focus-visible') && !listMode) {
                    showPreview(item, event.currentTarget)
                  }
                }}
                onClick={() => void jump(item.id)}
              />
            )
          })}
        </div>
      ) : null}
      {previewed !== null && !listMode ? (
        <div
          className="message-rail-preview"
          style={{
            top: previewTop,
            ...(panelRight === null ? {} : { right: panelRight })
          }}
          data-rail-preview
          aria-hidden="true"
        >
          <div className="message-rail-preview-head">
            <span>第 {(positions.get(previewed.id) ?? 0) + 1} 条</span>
            <span className="mono">{messageRailTime(previewed.at)}</span>
          </div>
          <p className="message-rail-preview-text">{messageRailPreview(previewed, 240)}</p>
        </div>
      ) : null}
      {listOpen ? (
        <MessageNavigator
          panelRef={panelRef}
          right={panelRight}
          items={users}
          activeId={activeId}
          loading={loadingHistory}
          focusOnOpen={listFocus}
          onPick={(id) => void jump(id)}
          onEscape={() => {
            closeList()
            setLatched(true)
            // 列表拿走焦点后，Esc 关闭时把焦点还给刻度，键盘用户不用重新找入口。
            const id = focusId ?? activeId ?? ticks[0]?.id ?? null
            if (id === null || !wideEnough) return
            window.setTimeout(() => {
              railRef.current
                ?.querySelector<HTMLButtonElement>(`[data-rail-tick="${CSS.escape(id)}"]`)
                ?.focus()
            }, 0)
          }}
          onPointerEnter={cancelClose}
          onPointerLeave={scheduleClose}
        />
      ) : null}
    </>
  )
}
