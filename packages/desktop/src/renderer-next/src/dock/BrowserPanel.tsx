import { useCallback, useEffect, useRef, useState } from 'react'
import { browserMockMatches, type BrowserCaptureMode, type BrowserConsole, type BrowserHandoff, type BrowserMockRule, type BrowserStatus, type BrowserTab, type BrowserViewport } from '@antumi/protocol'
import { useCore } from '../core/core'
import { updateReviewNotes } from '../conversation/review-notes'
import { useShell } from '../app/store'
import { Icon } from '../ui/Icon'
import { readAttachmentFile, useAttachmentImageUrl } from '../ui/attachment-data'
import { browserAddressUrl, displayBrowserAddress } from './browser-address'
import { browserAnnotationBlockText, browserAnnotationGate, browserOwnership, browserOwnershipText } from './browser-capabilities'
import { BrowserBookmarksPanel, useBrowserBookmarks } from './BrowserBookmarks'
import { activeDownloadCount } from './browser-downloads'
import { BrowserDownloadsPanel, useBrowserDownloads } from './BrowserDownloads'
import { subscribeBrowserTabFocus, takePendingBrowserTab } from './browser-focus'
import { BrowserHistoryPanel, useBrowserHistory } from './BrowserHistory'
import { browserTabLabel, browserTabOwner, pickBrowserTab } from './browser-tabs'
import { BROWSER_VIEWPORTS, viewportFromKey, viewportKey } from './browser-viewport'
import './browser-design.css'
import { AutoGrowTextarea } from '../ui/AutoGrowTextarea'

// 只有 Agent 声明了页面条件时才会自动继续；无论是否自动，用户仍可点「完成，继续」。
// 不含 urlIncludes：仅发生跳转并不等同于 Agent 在等的内容已经出现。
function handoffAutoResumes(handoff: BrowserHandoff): boolean {
  const when = handoff.resumeWhen
  return Boolean(
    when && (when.fieldFilled || when.selector || when.selectorGone || when.text || when.cookie)
  )
}

// What to do while the panel waits for a click or a text selection. Escape cancels in the page
// itself; the notice makes that reachable before the pick is made.
function captureHint(mode: BrowserCaptureMode): string | null {
  if (mode === 'element') return '在页面上点选元素；按 Esc 取消。'
  if (mode === 'selection') return '先在页面上选中文字；按 Esc 取消。'
  if (mode === 'region') return '在页面浮动面板里取元素、框选或画笔；可写备注后发送，按 Esc 取消。'
  return null
}

// A null result means nothing was picked: say which gesture was missing instead of a generic note.
function captureMissNote(mode: BrowserCaptureMode): string {
  if (mode === 'element') return '没有选中元素：可能点到了页面空白处，或已取消选择。'
  if (mode === 'selection') return '没有选中内容：先在页面上选中文字再试。'
  if (mode === 'region') return '已取消标注，没有插入任何内容。'
  return '没有取到页面内容。'
}

const reasonLabel: Record<string, string> = {
  credentials: '登录',
  otp: '验证码',
  captcha: '人机验证',
  input: '填写',
  confirmation: '确认',
  payment: '支付',
  consent: '同意',
  other: '需要你操作'
}

// 复用聊天输入框已有的粘贴处理：把截图包成一次 paste 事件，图片进入待发送图片区。
// 找不到输入框（例如被其他视图替换）时返回 false，由调用方明确提示，而不是假装成功。
function insertImageIntoComposer(file: File): boolean {
  const composer = document.querySelector<HTMLTextAreaElement>('textarea[aria-label="继续这个聊天"]')
  if (!composer) return false
  const transfer = new DataTransfer()
  transfer.items.add(file)
  const event = new ClipboardEvent('paste', { bubbles: true, cancelable: true })
  // 各运行环境对构造函数里的 clipboardData 支持不一，直接定义实例属性更稳妥。
  Object.defineProperty(event, 'clipboardData', { value: transfer })
  composer.focus()
  composer.dispatchEvent(event)
  return true
}

type BrowserAux = 'network' | 'downloads' | 'bookmarks' | 'history' | null

export function BrowserPanel() {
  const rpc = useCore((state) => state.rpc)
  const conversations = useCore((state) => state.conversations)
  const insertComposer = useShell((state) => state.insertComposer)
  const [tabs, setTabs] = useState<BrowserTab[]>([])
  const [currentId, setCurrentId] = useState<string | null>(null)
  const [address, setAddress] = useState('')
  const [editing, setEditing] = useState(false)
  const [status, setStatus] = useState<BrowserStatus | null>(null)
  const [imageId, setImageId] = useState<string | null>(null)
  // 截图和消息图片共用同一个 LRU：组件在时持有 URL，卸载或换图后按上限回收。
  const shotImage = useAttachmentImageUrl(imageId)
  const [note, setNote] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [closing, setClosing] = useState<string | null>(null)
  const [focusedTab, setFocusedTab] = useState<string | null>(null)
  const [capturing, setCapturing] = useState<BrowserCaptureMode | null>(null)
  // Design Mode / 批量批注：每次标注先收进列表，确认后一次插入输入框并写入复验清单。
  const [batchMode, setBatchMode] = useState(false)
  const [batchAnnotations, setBatchAnnotations] = useState<Array<{ id: string; file: File; note: string }>>([])
  const [batchSending, setBatchSending] = useState(false)
  // 一次只开一个辅助抽屉：网络、下载、收藏、历史。
  const [aux, setAux] = useState<BrowserAux>(null)
  const netOpen = aux === 'network'
  const [netView, setNetView] = useState<'traffic' | 'mock'>('traffic')
  const [suggestIndex, setSuggestIndex] = useState(-1)
  const [consoleData, setConsoleData] = useState<BrowserConsole | null>(null)
  const [rules, setRules] = useState<BrowserMockRule[]>([])
  const [netError, setNetError] = useState<string | null>(null)
  const [mockPattern, setMockPattern] = useState('')
  const [mockStatus, setMockStatus] = useState('200')
  const [mockType, setMockType] = useState('application/json')
  const [mockBody, setMockBody] = useState('{\n  "ok": true\n}')
  const [mockBusy, setMockBusy] = useState(false)
  const netFetching = useRef(false)
  const current = tabs.find((tab) => tab.id === currentId) ?? tabs.find((tab) => tab.active) ?? tabs[0] ?? null
  const currentTabId = current?.id ?? null
  const autoResumes = current?.handoff ? handoffAutoResumes(current.handoff) : false
  const downloads = useBrowserDownloads()
  const activeDownloads = activeDownloadCount(downloads.downloads)
  const bookmarks = useBrowserBookmarks()
  const bookmarkForCurrent = bookmarks.bookmarks.find((bookmark) => bookmark.url === current?.url) ?? null
  const canBookmark = bookmarks.supported && Boolean(current && /^https?:\/\//i.test(current.url))
  const collaborationSupported = rpc?.features.includes('browser-collaboration') ?? false
  const addressDiffers = address.trim() !== '' && address !== displayBrowserAddress(current?.url)
  const suggesting = editing && addressDiffers
  const historySuggestions = useBrowserHistory(address.trim(), { limit: 6, wanted: suggesting })
  const suggestionItems = suggesting ? historySuggestions ?? [] : []
  const shotSeq = useRef(0)
  const frame = useRef<HTMLDivElement>(null)
  const addressRef = useRef<HTMLInputElement>(null)
  const tabsRef = useRef<BrowserTab[]>([])
  const currentRef = useRef<string | null>(null)
  const pendingFocus = useRef<string | null>(null)
  // A list response that lost a race with a tab event must not put the old list back.
  const tabsRevision = useRef(0)
  // The pick belongs to the tab it started on, even if the user switches tabs meanwhile. The
  // sequence number drops a result that a cancel has already answered.
  const captureSeq = useRef(0)
  const captureTab = useRef<string | null>(null)

  const selectTab = useCallback((id: string | null) => {
    currentRef.current = id
    setCurrentId(id)
  }, [])

  const commitTabs = useCallback((next: BrowserTab[]) => {
    tabsRevision.current += 1
    const previous = currentRef.current
    tabsRef.current = next
    setTabs(next)
    const wanted = pendingFocus.current
    const selected = pickBrowserTab(next, previous, wanted)
    if (wanted && next.some((tab) => tab.id === wanted)) pendingFocus.current = null
    if (previous && !next.some((tab) => tab.id === previous)) setEditing(false)
    if (!selected) setImageId(null)
    selectTab(selected)
  }, [selectTab])

  const applyTab = useCallback((tab: BrowserTab) => {
    const next = tabsRef.current.some((each) => each.id === tab.id)
      ? tabsRef.current.map((each) => (each.id === tab.id ? tab : each))
      : [...tabsRef.current, tab]
    commitTabs(next)
  }, [commitTabs])

  useEffect(() => {
    tabsRef.current = tabs
  }, [tabs])

  useEffect(() => {
    currentRef.current = currentId
  }, [currentId])

  const shot = async (tab: BrowserTab) => {
    if (!rpc) return
    // While the user drives, a screenshot is both useless and risky; the live view is the page.
    if (tab.handoff && tab.handoff.state !== 'done') return
    // An Agent-owned page is changing under our feet; the native view already shows it.
    if (tab.agentActing) return
    const seq = ++shotSeq.current
    setBusy(true)
    try {
      const screenshot = await rpc.call('browser.userScreenshot', { tabId: tab.id })
      if (seq !== shotSeq.current || currentRef.current !== tab.id) return
      setImageId(screenshot.id)
      setNote(null)
    } catch (error) {
      if (seq === shotSeq.current) {
        setNote(`无法读取页面：${error instanceof Error ? error.message : String(error)}`)
      }
    } finally {
      if (seq === shotSeq.current) setBusy(false)
    }
  }

  const reloadTabs = useCallback(async () => {
    if (!rpc) return
    const revision = tabsRevision.current
    try {
      const next = await rpc.call('browser.watchAll', {})
      if (tabsRevision.current === revision) commitTabs(next)
    } catch {
      // The status note explains a browser that is not running; a failed list needs no second one.
    }
  }, [rpc, commitTabs])

  useEffect(() => {
    if (!rpc) return
    let disposed = false
    const offTabs = rpc.on('browser.tabsChanged', ({ tabs: next }) => {
      if (!disposed) commitTabs(next)
    })
    const offStatus = rpc.on('browser.changed', ({ status: next }) => {
      if (disposed) return
      setStatus(next)
      if (next.state === 'ready') setNote(null)
    })
    void (async () => {
      const now = await rpc.call('browser.status', {}).catch(() => null)
      if (disposed) return
      setStatus(now)
      if (now?.state !== 'ready') {
        setNote(now?.message ?? '浏览器还没启动；打开一次页面会重试。')
      }
      // Watch even before the host is ready: core allows tabs to be opened only while watched.
      await reloadTabs()
    })()
    return () => {
      disposed = true
      offTabs()
      offStatus()
      void rpc.call('browser.unwatchAll', {}).catch(() => {})
    }
  }, [rpc, commitTabs, reloadTabs])

  // The panel can open before the host is ready; the first ready status loads the tabs.
  useEffect(() => {
    if (status?.state === 'ready' && tabsRef.current.length === 0) void reloadTabs()
  }, [status?.state, reloadTabs])

  useEffect(() => {
    const pending = takePendingBrowserTab()
    if (pending) {
      pendingFocus.current = pending
      if (tabsRef.current.some((tab) => tab.id === pending)) {
        pendingFocus.current = null
        selectTab(pending)
      }
    }
    return subscribeBrowserTabFocus((id) => {
      pendingFocus.current = id
      if (tabsRef.current.some((tab) => tab.id === id)) {
        pendingFocus.current = null
        selectTab(id)
      }
    })
  }, [selectTab])

  useEffect(() => {
    const off = window.antumi?.onBrowserFocused?.((event) => {
      if (!event || typeof event !== 'object') return
      const tabId = Reflect.get(event, 'tabId')
      const focused = Reflect.get(event, 'focused') === true
      if (typeof tabId !== 'string') return
      setFocusedTab((current) => (focused ? tabId : current === tabId ? null : current))
    })
    return () => off?.()
  }, [])

  // The address shows the page unless the person is typing.
  useEffect(() => {
    if (!editing) setAddress(displayBrowserAddress(current?.url))
  }, [current?.id, current?.url, editing])

  useEffect(() => {
    setSuggestIndex(-1)
  }, [address])

  useEffect(() => {
    setSuggestIndex((current) => Math.min(current, suggestionItems.length - 1))
  }, [suggestionItems.length])

  useEffect(() => {
    const element = frame.current
    if (!current || !element) return
    const report = () => {
      const rect = element.getBoundingClientRect()
      window.antumi?.browserBounds?.({ x: rect.x, y: rect.y, width: rect.width, height: rect.height })
    }
    void window.antumi?.browserShow?.(current.id).catch(() => {})
    const raf = requestAnimationFrame(report)
    const observer = new ResizeObserver(report)
    observer.observe(element)
    window.addEventListener('resize', report)
    return () => {
      cancelAnimationFrame(raf)
      observer.disconnect()
      window.removeEventListener('resize', report)
      void window.antumi?.browserShow?.(null).catch(() => {})
    }
  }, [current?.id])

  useEffect(() => {
    if (current) void shot(current)
    // The tab's URL changes with navigation; the id is what should re-open a preview.
  }, [current?.id])

  // Leaving the panel must not leave the page waiting for a pick behind it.
  useEffect(() => () => {
    const tabId = captureTab.current
    captureSeq.current += 1
    captureTab.current = null
    if (tabId && rpc) void rpc.call('browser.cancelCapture', { tabId }).catch(() => {})
  }, [rpc])

  // 记录与规则只在抽屉打开时轮询；userConsole 同时给出网络列表、失败请求和控制台。
  const refreshDiagnostics = useCallback(async () => {
    if (!rpc || !currentTabId || netFetching.current) return
    netFetching.current = true
    try {
      const [nextConsole, nextRules] = await Promise.all([
        rpc.call('browser.userConsole', { tabId: currentTabId }),
        rpc.call('browser.mockRules', { tabId: currentTabId })
      ])
      setConsoleData(nextConsole)
      setRules(nextRules)
      setNetError(null)
    } catch (error) {
      setNetError(error instanceof Error ? error.message : String(error))
    } finally {
      netFetching.current = false
    }
  }, [rpc, currentTabId])

  useEffect(() => {
    if (!netOpen || !rpc || !currentTabId) return
    void refreshDiagnostics()
    const timer = setInterval(() => void refreshDiagnostics(), 2000)
    return () => clearInterval(timer)
  }, [netOpen, rpc, currentTabId, refreshDiagnostics])

  const closeTab = async (tab: BrowserTab) => {
    if (!rpc || closing || capturing) return
    setClosing(tab.id)
    try {
      await rpc.call('browser.closeTab', { tabId: tab.id })
      const index = tabsRef.current.findIndex((each) => each.id === tab.id)
      const remaining = tabsRef.current.filter((each) => each.id !== tab.id)
      if (currentRef.current === tab.id) {
        selectTab(remaining[Math.min(index, remaining.length - 1)]?.id ?? null)
        setEditing(false)
        setImageId(null)
      }
      tabsRef.current = remaining
      setTabs(remaining)
    } catch (error) {
      setNote(error instanceof Error ? error.message : String(error))
    } finally {
      setClosing(null)
    }
  }

  const newTab = async (target?: string) => {
    if (!rpc || busy || capturing) return
    setBusy(true)
    try {
      const tab = await rpc.call('browser.newTab', target ? { url: target } : {})
      commitTabs([...tabsRef.current.filter((each) => each.id !== tab.id), tab])
      selectTab(tab.id)
      setAddress(target ? displayBrowserAddress(target) : '')
      setEditing(!target)
      setNote(null)
      if (!target) {
        requestAnimationFrame(() => {
          addressRef.current?.focus()
          addressRef.current?.select()
        })
      }
    } catch (error) {
      setNote(`无法打开：${error instanceof Error ? error.message : String(error)}`)
    } finally {
      setBusy(false)
    }
  }

  const navigateTo = async (target: string) => {
    if (!rpc || busy || capturing) return
    const url = browserAddressUrl(target)
    if (!url) return
    if (!current) {
      await newTab(url)
      return
    }
    setEditing(false)
    setBusy(true)
    try {
      const tab = await rpc.call('browser.userNavigate', { tabId: current.id, to: { url } })
      applyTab(tab)
      setAddress(displayBrowserAddress(tab.url))
      await shot(tab)
    } catch (error) {
      setNote(`导航失败：${error instanceof Error ? error.message : String(error)}`)
    } finally {
      setBusy(false)
    }
  }

  const submitAddress = () => {
    if (capturing) return
    const url = browserAddressUrl(address)
    if (!url) return
    if (!current) {
      void newTab(url)
      return
    }
    if (url === current.url) void history('reload')
    else void navigateTo(url)
  }

  async function history(step: 'back' | 'forward' | 'reload'): Promise<void> {
    if (!rpc || !current || busy || capturing) return
    setEditing(false)
    setBusy(true)
    try {
      const tab = await rpc.call('browser.userNavigate', { tabId: current.id, to: { history: step } })
      applyTab(tab)
      setAddress(displayBrowserAddress(tab.url))
      await shot(tab)
    } catch (error) {
      setNote(`导航失败：${error instanceof Error ? error.message : String(error)}`)
    } finally {
      setBusy(false)
    }
  }

  const capture = async (mode: BrowserCaptureMode) => {
    if (!rpc || !current) return
    const gate = browserAnnotationGate(current, { status, capturing: capturing !== null, busy })
    if (!gate.allowed) {
      setNote(browserAnnotationBlockText[gate.reason])
      return
    }
    const tabId = current.id
    const seq = ++captureSeq.current
    captureTab.current = tabId
    setCapturing(mode)
    setNote(captureHint(mode))
    try {
      const accent = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim()
      const context = await rpc.call('browser.capture', { tabId, mode, accent })
      // A cancel already answered this pick; its note must not be overwritten by the late result.
      if (seq !== captureSeq.current) return
      if (!context) {
        setNote(captureMissNote(mode))
        return
      }
      const styles = Object.entries(context.styles).slice(0, 12).map(([key, value]) => `${key}: ${value}`).join('; ')
      insertComposer(
        [
          `浏览器上下文：${context.title || context.url}`,
          `URL：${context.url}`,
          context.selector ? `选择器：${context.selector}` : '',
          context.text ? `选中/页面文字：\n${context.text}` : '',
          context.html ? `HTML：\n${context.html}` : '',
          styles ? `样式：${styles}` : ''
        ]
          .filter(Boolean)
          .join('\n\n')
      )
      setNote('已把页面上下文插入输入框')
    } catch (error) {
      if (seq === captureSeq.current) {
        setNote(`获取上下文失败：${error instanceof Error ? error.message : String(error)}`)
      }
    } finally {
      if (seq === captureSeq.current) {
        captureTab.current = null
        setCapturing(null)
      }
    }
  }

  // 页面标注：页面内的浮动面板收集元素/框选/画笔标记和备注，宿主按标记范围截一张带标记的图。
  // 只有拿到图片才把图片和备注一起塞进聊天输入框；截图失败时明确报错，不插入假的标注内容。
  const annotate = async () => {
    if (!rpc || !current) return
    const gate = browserAnnotationGate(current, { status, capturing: capturing !== null, busy })
    if (!gate.allowed) {
      setNote(browserAnnotationBlockText[gate.reason])
      return
    }
    const tabId = current.id
    const owner = useCore.getState().activeId
    const seq = ++captureSeq.current
    captureTab.current = tabId
    setCapturing('region')
    setNote(captureHint('region'))
    try {
      const accent = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim()
      const context = await rpc.call('browser.capture', { tabId, mode: 'region', accent })
      if (seq !== captureSeq.current) return
      if (!context) {
        setNote(captureMissNote('region'))
        return
      }
      if (!context.image) {
        setNote('没有取到带标注的截图，未插入任何内容。')
        return
      }
      const file = await readAttachmentFile(rpc, context.image.id, '浏览器标注截图')
      if (seq !== captureSeq.current || owner !== useCore.getState().activeId) return
      if (batchMode) {
        const noteText = context.note?.trim() ?? ''
        setBatchAnnotations((current) => [...current, { id: crypto.randomUUID(), file, note: noteText }])
        setNote(`已加入批量批注（共 ${batchAnnotations.length + 1} 条），点「发送全部」统一发给 Agent`)
        return
      }
      if (!insertImageIntoComposer(file)) {
        setNote('没有找到聊天输入框，无法插入标注截图')
        return
      }
      // 备注单独追加在图片之后；空备注不留下多余空行。
      const noteText = context.note?.trim()
      if (noteText) insertComposer(noteText)
      const ownerChat = owner ? conversations.find((item) => item.id === owner) : undefined
      if (owner && ownerChat?.taskId) {
        const label = noteText?.slice(0, 160) || '检查本次标注截图'
        if (rpc.features.includes('task-review-notes')) {
          try {
            await rpc.call('tasks.addReviewNote', { id: ownerChat.taskId, conversationId: owner, label })
            setNote('已插入标注并加入任务复验清单')
          } catch (error) {
            setNote(`已插入标注，但复验清单保存失败：${error instanceof Error ? error.message : String(error)}`)
          }
          return
        }
        const saved = updateReviewNotes(owner, (notes) => [...notes, {
          id: crypto.randomUUID(),
          label,
          createdAt: Date.now(),
          verifiedBy: null
        }])
        setNote(saved ? '已插入标注并加入任务复验清单' : '已插入标注，复验清单保存失败')
        return
      }
      setNote(noteText ? '已把标注截图和备注插入输入框' : '已把标注截图插入输入框')
    } catch (error) {
      if (seq === captureSeq.current) {
        setNote(`获取标注截图失败：${error instanceof Error ? error.message : String(error)}`)
      }
    } finally {
      if (seq === captureSeq.current) {
        captureTab.current = null
        setCapturing(null)
      }
    }
  }

  const sendBatchAnnotations = async () => {
    if (!rpc || !batchAnnotations.length || batchSending) return
    if (!document.querySelector<HTMLTextAreaElement>('textarea[aria-label="继续这个聊天"]')) {
      setNote('没有找到聊天输入框，批量批注还未发送')
      return
    }
    setBatchSending(true)
    try {
      const entries = [...batchAnnotations]
      for (const entry of entries) {
        insertImageIntoComposer(entry.file)
        if (entry.note) insertComposer(entry.note)
      }
      const owner = useCore.getState().activeId
      const ownerChat = owner ? conversations.find((item) => item.id === owner) : undefined
      let reviewFailure: string | null = null
      if (owner && ownerChat?.taskId) {
        const labels = entries.map((entry) => entry.note.slice(0, 160) || '检查本次标注截图')
        if (rpc.features.includes('task-review-batch')) {
          try {
            await rpc.call('tasks.addReviewNotes', { id: ownerChat.taskId, conversationId: owner, labels })
          } catch (error) {
            reviewFailure = error instanceof Error ? error.message : String(error)
          }
        } else if (rpc.features.includes('task-review-notes')) {
          for (const label of labels) {
            try {
              await rpc.call('tasks.addReviewNote', { id: ownerChat.taskId, conversationId: owner, label })
            } catch (error) {
              reviewFailure = error instanceof Error ? error.message : String(error)
              break
            }
          }
        } else {
          const saved = updateReviewNotes(owner, (notes) => [...notes, ...labels.map((label) => ({
            id: crypto.randomUUID(), label, createdAt: Date.now(), verifiedBy: null
          }))])
          if (!saved) reviewFailure = '本地保存失败'
        }
      }
      setBatchAnnotations([])
      setNote(reviewFailure
        ? `已把 ${entries.length} 条批量批注插入输入框，但复验清单保存失败：${reviewFailure}`
        : `已把 ${entries.length} 条批量批注插入输入框${ownerChat?.taskId ? '并加入复验清单' : ''}`)
    } finally {
      setBatchSending(false)
    }
  }

  const addMockRule = async () => {
    if (!rpc || !currentTabId) return
    const pattern = mockPattern.trim()
    const statusCode = Number.parseInt(mockStatus, 10)
    if (!pattern) {
      setNetError('请填写要匹配的 URL 或通配符。')
      return
    }
    if (!Number.isInteger(statusCode) || statusCode < 100 || statusCode > 599) {
      setNetError('状态码需在 100–599 之间。')
      return
    }
    setMockBusy(true)
    try {
      const rule = await rpc.call('browser.mockRule.add', {
        tabId: currentTabId,
        pattern,
        status: statusCode,
        contentType: mockType.trim() || 'text/plain',
        body: mockBody
      })
      setRules((rules) => [...rules, rule])
      setMockPattern('')
      setNetError(null)
    } catch (error) {
      setNetError(error instanceof Error ? error.message : String(error))
    } finally {
      setMockBusy(false)
    }
  }

  const toggleMockRule = async (rule: BrowserMockRule) => {
    if (!rpc || !currentTabId) return
    try {
      const changed = await rpc.call('browser.mockRule.set', { tabId: currentTabId, ruleId: rule.id, enabled: !rule.enabled })
      setRules((rules) => rules.map((each) => (each.id === changed.id ? changed : each)))
    } catch (error) {
      setNetError(error instanceof Error ? error.message : String(error))
    }
  }

  const removeMockRules = async (ruleId?: string) => {
    if (!rpc || !currentTabId) return
    try {
      const next = await rpc.call('browser.mockRule.clear', { tabId: currentTabId, ...(ruleId ? { ruleId } : {}) })
      setRules(next)
    } catch (error) {
      setNetError(error instanceof Error ? error.message : String(error))
    }
  }

  // A visible way out while the page waits for a pick, for when the pointer is in the panel rather
  // than the page. Escape is handled by the page's own picker, which resolves the capture as null.
  const cancelCapture = useCallback(async () => {
    const tabId = captureTab.current
    if (!rpc || !tabId) return
    captureSeq.current += 1
    captureTab.current = null
    setCapturing(null)
    setNote('已取消选择')
    try {
      await rpc.call('browser.cancelCapture', { tabId })
    } catch (error) {
      setNote(`取消选择失败：${error instanceof Error ? error.message : String(error)}`)
    }
  }, [rpc])

  // Escape in the app window mirrors the page picker's own Escape, for when focus is not in it.
  useEffect(() => {
    if (!capturing) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      void cancelCapture()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [capturing, cancelCapture])

  const finishHandoff = async () => {
    if (!rpc || !current) return
    setBusy(true)
    try {
      await rpc.call('browser.finishHandoff', { tabId: current.id })
    } catch (error) {
      setNote(error instanceof Error ? error.message : String(error))
    } finally {
      setBusy(false)
    }
  }

  const toggleBookmark = async () => {
    if (!current || !canBookmark) return
    try {
      if (bookmarkForCurrent) await bookmarks.remove(bookmarkForCurrent.id)
      else await bookmarks.add(current.url, current.title.slice(0, 500))
    } catch (error) {
      setNote(`收藏失败：${error instanceof Error ? error.message : String(error)}`)
    }
  }

  const chooseViewport = async (key: string) => {
    if (!rpc || !current || busy) return
    const viewport = viewportFromKey(key)
    if (viewport === undefined) return
    try {
      applyTab(await rpc.call('browser.userViewport', { tabId: current.id, viewport }))
    } catch (error) {
      setNote(`设置页面尺寸失败：${error instanceof Error ? error.message : String(error)}`)
    }
  }

  const openDevtools = async () => {
    if (!rpc || !current) return
    try {
      await rpc.call('browser.devtools', { tabId: current.id })
    } catch (error) {
      setNote(`打开开发者工具失败：${error instanceof Error ? error.message : String(error)}`)
    }
  }

  const setUserControl = async (take: boolean) => {
    if (!rpc || !current || busy) return
    setBusy(true)
    try {
      await rpc.call(take ? 'browser.takeControl' : 'browser.handBack', { tabId: current.id })
      applyTab({ ...current, userDriving: take })
    } catch (error) {
      setNote(`${take ? '接管' : '交还'}失败：${error instanceof Error ? error.message : String(error)}`)
    } finally {
      setBusy(false)
    }
  }

  const shareCurrent = async (conversationId: string) => {
    if (!rpc || !current) return
    try {
      applyTab(
        await rpc.call('browser.shareTab', {
          tabId: current.id,
          conversationId: conversationId || null
        })
      )
    } catch (error) {
      setNote(`共享标签失败：${error instanceof Error ? error.message : String(error)}`)
    }
  }

  const openHistoryUrl = (url: string) => {
    void newTab(url)
    setAux(null)
  }

  const chooseSuggestion = (url: string) => {
    setSuggestIndex(-1)
    setEditing(false)
    void navigateTo(url)
  }

  const toggleAux = (next: Exclude<BrowserAux, null>) => {
    setAux((current) => (current === next ? null : next))
    if (next === 'network') setNetView('traffic')
  }

  const network = consoleData?.network ?? []
  const failedRequests = consoleData?.failedRequests ?? []
  const consoleErrors = consoleData?.errors ?? []
  const consoleMessages = consoleData?.messages ?? []
  // 命中标记只是展示：真正执行 mock 的仍是宿主；这里复用同一套匹配函数避免口径不一致。
  const mockHit = (target: string) => rules.some((rule) => rule.enabled && browserMockMatches(rule.pattern, target))
  const annotationGate = browserAnnotationGate(current, { status, capturing: capturing !== null, busy })
  const ownership = browserOwnership(current, capturing === 'region')
  const annotateHint = annotationGate.allowed ? '在页面上标注并写备注' : browserAnnotationBlockText[annotationGate.reason]

  return (
    <div className="real-browser">
      <div className="browser-bar">
        <button type="button" className="icon-btn tiny" title="后退" aria-label="后退" disabled={!current || busy || capturing !== null} onClick={() => void history('back')}>
          ‹
        </button>
        <button type="button" className="icon-btn tiny" title="前进" aria-label="前进" disabled={!current || busy || capturing !== null} onClick={() => void history('forward')}>
          ›
        </button>
        <button type="button" className="icon-btn tiny" title="刷新" aria-label="刷新" disabled={!current || busy || capturing !== null} onClick={() => void history('reload')}>
          <Icon name="refresh" size={12} />
        </button>
        <form
          className="browser-address"
          onSubmit={(event) => {
            event.preventDefault()
            submitAddress()
          }}
        >
          <input
            ref={addressRef}
            className="real-input"
            value={address}
            onChange={(event) => {
              setAddress(event.target.value)
              setSuggestIndex(-1)
            }}
            onFocus={(event) => {
              setEditing(true)
              setSuggestIndex(-1)
              event.currentTarget.select()
            }}
            onBlur={() =>
              requestAnimationFrame(() => {
                if (document.activeElement !== addressRef.current) setEditing(false)
              })
            }
            onKeyDown={(event) => {
              if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && suggestionItems.length) {
                event.preventDefault()
                setSuggestIndex((current) => {
                  const step = event.key === 'ArrowDown' ? 1 : -1
                  return Math.max(0, Math.min(suggestionItems.length - 1, current + step))
                })
                return
              }
              if (event.key === 'Enter' && suggestIndex >= 0) {
                const chosen = suggestionItems[suggestIndex]
                if (chosen) {
                  event.preventDefault()
                  chooseSuggestion(chosen.url)
                  return
                }
              }
              if (event.key !== 'Escape') return
              event.preventDefault()
              setEditing(false)
              setSuggestIndex(-1)
              setAddress(displayBrowserAddress(current?.url))
              event.currentTarget.blur()
            }}
            placeholder={current ? '输入网址，Enter 在当前标签打开' : '输入网址，Enter 打开你自己的标签'}
            aria-label="网址"
            autoComplete="off"
            spellCheck={false}
          />
          {bookmarks.supported ? (
            <button
              type="button"
              className="browser-star"
              aria-label={bookmarkForCurrent ? '取消收藏当前页' : '收藏当前页'}
              aria-pressed={bookmarkForCurrent !== null}
              title={bookmarkForCurrent ? '取消收藏' : '收藏当前页'}
              disabled={!canBookmark}
              onClick={() => void toggleBookmark()}
            >
              {bookmarkForCurrent ? '★' : '☆'}
            </button>
          ) : null}
          <button type="submit" className="btn small" disabled={busy || capturing !== null || !address.trim()}>
            打开
          </button>
        </form>
      </div>

      {suggestionItems.length ? (
        <div className="browser-suggestions" role="listbox" aria-label="历史建议">
          {suggestionItems.map((entry, index) => (
            <button
              key={`${entry.conversationId ?? ''}\u0000${entry.url}`}
              type="button"
              role="option"
              aria-selected={index === suggestIndex}
              className="browser-suggestion"
              title={entry.url}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => chooseSuggestion(entry.url)}
            >
              <span className="browser-suggestion-title">{entry.title || entry.url}</span>
              <span className="browser-suggestion-url">{entry.url}</span>
            </button>
          ))}
        </div>
      ) : null}

      {batchAnnotations.length > 0 ? (
        <div className="browser-batch" role="region" aria-label="批量批注">
          <span className="browser-batch-title">批量批注（{batchAnnotations.length}）</span>
          <div className="browser-batch-list">
            {batchAnnotations.map((entry, index) => (
              <span className="browser-batch-item" key={entry.id} title={entry.note || '标注截图'}>
                {index + 1}. {entry.note || '标注截图'}
                <button
                  type="button"
                  aria-label={`移除第 ${index + 1} 条批量批注`}
                  onClick={() => setBatchAnnotations((current) => current.filter((each) => each.id !== entry.id))}
                >
                  ×
                </button>
              </span>
            ))}
          </div>
          <button type="button" className="btn small primary" disabled={batchSending} onClick={() => void sendBatchAnnotations()}>
            {batchSending ? '发送中…' : `发送全部（${batchAnnotations.length}）`}
          </button>
          <button type="button" className="btn small ghost" disabled={batchSending} onClick={() => setBatchAnnotations([])}>
            清空
          </button>
        </div>
      ) : null}
      <div className="browser-actions">
        <button
          type="button"
          className="btn small"
          disabled={!annotationGate.allowed}
          title={annotationGate.allowed ? undefined : browserAnnotationBlockText[annotationGate.reason]}
          onClick={() => void capture('element')}
        >
          {capturing === 'element' ? '点选…' : '取元素'}
        </button>
        <button
          type="button"
          className="btn small"
          disabled={!annotationGate.allowed}
          title={annotationGate.allowed ? undefined : browserAnnotationBlockText[annotationGate.reason]}
          onClick={() => void capture('selection')}
        >
          取选区
        </button>
        <button
          type="button"
          className="btn small"
          disabled={!annotationGate.allowed}
          title={annotationGate.allowed ? undefined : browserAnnotationBlockText[annotationGate.reason]}
          onClick={() => void capture('page')}
        >
          取页面
        </button>
        <button
          type="button"
          className="btn small browser-annotate-toggle"
          disabled={!annotationGate.allowed}
          title={annotateHint}
          aria-pressed={capturing === 'region'}
          onClick={() => void annotate()}
        >
          {capturing === 'region' ? '标注中…' : '标注'}
        </button>
        <button
          type="button"
          className="btn small browser-annotate-toggle"
          disabled={batchMode ? false : !annotationGate.allowed}
          title="Design Mode：每次标注先收集到下方列表，最后一次性发送给 Agent"
          aria-pressed={batchMode}
          onClick={() => setBatchMode((current) => !current)}
        >
          {batchMode ? `批量批注 · 开${batchAnnotations.length ? ` (${batchAnnotations.length})` : ''}` : 'Design Mode'}
        </button>
        {capturing ? (
          <button type="button" className="btn small" onClick={() => void cancelCapture()}>
            取消选择
          </button>
        ) : null}
        <button
          type="button"
          className="btn small browser-aux-toggle browser-net-toggle"
          aria-pressed={netOpen}
          onClick={() => toggleAux('network')}
        >
          网络
        </button>
        {downloads.supported ? (
          <button
            type="button"
            className="btn small browser-aux-toggle"
            aria-pressed={aux === 'downloads'}
            onClick={() => toggleAux('downloads')}
          >
            下载{activeDownloads ? ` · ${activeDownloads}` : ''}
          </button>
        ) : null}
        {bookmarks.supported ? (
          <button
            type="button"
            className="btn small browser-aux-toggle"
            aria-pressed={aux === 'bookmarks'}
            onClick={() => toggleAux('bookmarks')}
          >
            收藏
          </button>
        ) : null}
        {rpc?.features.includes('browser-history') ? (
          <button
            type="button"
            className="btn small browser-aux-toggle"
            aria-pressed={aux === 'history'}
            onClick={() => toggleAux('history')}
          >
            历史
          </button>
        ) : null}
        {current ? (
          <select
            className="browser-viewport-select"
            aria-label="页面尺寸"
            value={viewportKey(current.viewport)}
            disabled={busy || capturing !== null}
            onChange={(event) => void chooseViewport(event.target.value)}
          >
            {BROWSER_VIEWPORTS.map((preset) => (
              <option key={preset.id} value={viewportKey(preset.viewport)}>
                {preset.label}
              </option>
            ))}
            {current.viewport &&
            !BROWSER_VIEWPORTS.some((preset) => viewportKey(preset.viewport) === viewportKey(current.viewport)) ? (
              <option value={viewportKey(current.viewport)}>
                自定义 {current.viewport.width}×{current.viewport.height}
              </option>
            ) : null}
          </select>
        ) : null}
        {collaborationSupported && current ? (
          <>
            <button
              type="button"
              className="btn small"
              aria-pressed={current.debugging === true}
              disabled={current.agentActing}
              title="打开或聚焦页面的开发者工具"
              onClick={() => void openDevtools()}
            >
              DevTools
            </button>
            <button
              type="button"
              className="btn small"
              disabled={busy}
              onClick={() => void setUserControl(!current.userDriving)}
            >
              {current.userDriving ? '交还 Agent' : '接管'}
            </button>
            {current.userOwned ? (
              <select
                className="browser-share-select"
                aria-label="共享标签给会话"
                value={current.conversationId ?? ''}
                disabled={busy}
                onChange={(event) => void shareCurrent(event.target.value)}
              >
                <option value="">自己使用</option>
                {conversations.map((conversation) => (
                  <option key={conversation.id} value={conversation.id}>
                    共享给 {conversation.title || '未命名会话'}
                  </option>
                ))}
              </select>
            ) : null}
          </>
        ) : null}
      </div>

      {ownership !== 'idle' ? (
        <div className="browser-ownership" data-owner={ownership} role="status">
          {browserOwnershipText[ownership]}
        </div>
      ) : null}

      <div className={`browser-tabs${tabs.length ? '' : ' is-empty'}`} role="tablist" aria-label="浏览器标签页">
        {tabs.map((tab) => {
          const owner = browserTabOwner(tab, conversations)
          return (
            <div
              key={tab.id}
              className="browser-tab-shell"
              data-active={tab.id === current?.id || undefined}
              data-loading={tab.loading || undefined}
            >
              <button
                type="button"
                role="tab"
                className="browser-tab"
                disabled={capturing !== null}
                aria-selected={tab.id === current?.id}
                title={`${owner.title} · ${tab.url}`}
                onClick={() => {
                  setEditing(false)
                  selectTab(tab.id)
                }}
              >
                {tab.loading ? <span className="browser-tab-loading" aria-hidden="true" /> : null}
                <span className="browser-tab-name">{browserTabLabel(tab)}</span>
                <span className="browser-tab-owner">{owner.short}</span>
                {focusedTab === tab.id ? <span className="browser-tab-focused" title="页面已获得焦点" /> : null}
              </button>
              <button
                type="button"
                className="browser-tab-close"
                aria-label={`关闭 ${browserTabLabel(tab)}`}
                title="关闭标签"
                disabled={closing !== null || capturing !== null}
                onClick={() => void closeTab(tab)}
              >
                ×
              </button>
            </div>
          )
        })}
        <button type="button" className="browser-tab-add" title="新标签页（我的）" aria-label="新标签页" disabled={busy || capturing !== null} onClick={() => void newTab()}>
          +
        </button>
      </div>

      {netOpen ? (
        <section className="browser-net" aria-label="网络调试">
          <div className="browser-net-head">
            <div className="browser-net-tabs" role="tablist" aria-label="网络调试视图">
              <button type="button" role="tab" className="browser-net-tab" aria-selected={netView === 'traffic'} onClick={() => setNetView('traffic')}>
                记录 · {network.length}
              </button>
              <button type="button" role="tab" className="browser-net-tab" aria-selected={netView === 'mock'} onClick={() => setNetView('mock')}>
                Mock{rules.length ? ` · ${rules.length}` : ''}
              </button>
            </div>
            <button type="button" className="icon-btn tiny" title="刷新记录" aria-label="刷新记录" onClick={() => void refreshDiagnostics()}>
              <Icon name="refresh" size={12} />
            </button>
            <button type="button" className="icon-btn tiny" title="收起网络调试" aria-label="收起网络调试" onClick={() => setAux(null)}>
              ×
            </button>
          </div>
          {netError ? <div className="browser-net-error" role="alert">{netError}</div> : null}
          {netView === 'traffic' ? (
            <div className="browser-net-body">
              <section className="browser-net-section">
                <div className="browser-net-title">最近请求 <span>{network.length}</span></div>
                <div className="browser-net-list">
                  {network.length ? (
                    [...network].reverse().map((item) => {
                      const bad = (item.status ?? 0) >= 400 || Boolean(item.failure)
                      const mocked = mockHit(item.url)
                      return (
                        <div key={item.id} className="browser-net-row" data-bad={bad || undefined} data-mock={mocked || undefined} title={item.url}>
                          <span className="browser-net-status">{item.status ?? (item.failure ? '×' : '…')}</span>
                          <span className="browser-net-method">{item.method}</span>
                          <span className="browser-net-url">{item.url}</span>
                          {mocked ? <span className="browser-net-badge">mock</span> : null}
                          <span className="browser-net-time">{item.durationMs === null ? '—' : `${item.durationMs} ms`}</span>
                        </div>
                      )
                    })
                  ) : (
                    <p className="browser-net-empty">还没有网络记录。</p>
                  )}
                </div>
              </section>
              <section className="browser-net-section">
                <div className="browser-net-title">失败请求 <span>{failedRequests.length}</span></div>
                <div className="browser-net-list">
                  {failedRequests.length ? (
                    [...failedRequests].reverse().map((entry, index) => (
                      <div key={`${entry.url}-${index}`} className="browser-net-row" data-bad="true" title={entry.url}>
                        <span className="browser-net-status">×</span>
                        <span className="browser-net-method">{entry.method}</span>
                        <span className="browser-net-url">{entry.url}</span>
                        <span className="browser-net-time">{entry.failure}</span>
                      </div>
                    ))
                  ) : (
                    <p className="browser-net-empty">没有失败的请求。</p>
                  )}
                </div>
              </section>
              <section className="browser-net-section">
                <div className="browser-net-title">控制台 <span>{consoleErrors.length + consoleMessages.length}</span></div>
                <div className="browser-net-console">
                  {consoleErrors.map((text, index) => (
                    <div key={`console-error-${index}`} className="browser-net-line" data-level="error">{text}</div>
                  ))}
                  {consoleMessages.slice(-40).map((entry, index) => (
                    <div key={`console-log-${index}`} className="browser-net-line" data-level={entry.level}>[{entry.level}] {entry.text}</div>
                  ))}
                  {!consoleErrors.length && !consoleMessages.length ? <p className="browser-net-empty">没有控制台输出。</p> : null}
                </div>
              </section>
            </div>
          ) : (
            <div className="browser-net-body">
              <section className="browser-net-section">
                <div className="browser-net-title">新增 mock 规则</div>
                <div className="browser-net-form">
                  <input
                    className="real-input"
                    value={mockPattern}
                    onChange={(event) => setMockPattern(event.target.value)}
                    placeholder="URL 或通配符：/api/users、**/api/*"
                    aria-label="URL 匹配"
                  />
                  <div className="browser-net-form-row">
                    <input
                      className="real-input browser-net-status-input"
                      value={mockStatus}
                      onChange={(event) => setMockStatus(event.target.value)}
                      inputMode="numeric"
                      aria-label="状态码"
                      placeholder="200"
                    />
                    <input
                      className="real-input"
                      value={mockType}
                      onChange={(event) => setMockType(event.target.value)}
                      aria-label="Content-Type"
                      placeholder="application/json"
                    />
                  </div>
                  <AutoGrowTextarea
                    className="real-input"
                    rows={3}
                    maxHeight={280}
                    value={mockBody}
                    onChange={(event) => setMockBody(event.target.value)}
                    aria-label="响应体"
                    placeholder="响应体"
                  />
                  <button type="button" className="btn small" disabled={mockBusy || !currentTabId} onClick={() => void addMockRule()}>
                    添加规则
                  </button>
                </div>
              </section>
              <section className="browser-net-section">
                <div className="browser-net-title">规则 <span>{rules.length}</span></div>
                <div className="browser-net-rules">
                  {rules.length ? (
                    [...rules].reverse().map((rule) => (
                      <div key={rule.id} className="browser-net-rule" data-enabled={rule.enabled || undefined}>
                        <label className="browser-net-rule-main">
                          <input type="checkbox" checked={rule.enabled} onChange={() => void toggleMockRule(rule)} />
                          <span className="browser-net-rule-pattern" title={rule.pattern}>{rule.pattern}</span>
                        </label>
                        <span className="browser-net-rule-meta">{rule.status} · {rule.contentType} · 命中 {rule.hits}</span>
                        <button type="button" className="icon-btn tiny" title="删除规则" aria-label={`删除规则 ${rule.pattern}`} onClick={() => void removeMockRules(rule.id)}>
                          ×
                        </button>
                      </div>
                    ))
                  ) : (
                    <p className="browser-net-empty">还没有规则。命中后由宿主直接返回设定的状态码与响应体。</p>
                  )}
                </div>
                {rules.length ? (
                  <button type="button" className="btn small" onClick={() => void removeMockRules()}>
                    清除全部规则
                  </button>
                ) : null}
              </section>
            </div>
          )}
        </section>
      ) : null}

      {aux === 'downloads' ? (
        <section className="browser-drawer" aria-label="下载">
          <div className="browser-drawer-head">
            <strong>下载</strong>
            <button type="button" className="icon-btn tiny" aria-label="收起下载" onClick={() => setAux(null)}>
              ×
            </button>
          </div>
          <BrowserDownloadsPanel downloads={downloads.downloads} onError={setNote} />
        </section>
      ) : null}

      {aux === 'bookmarks' ? (
        <section className="browser-drawer" aria-label="收藏">
          <div className="browser-drawer-head">
            <strong>收藏</strong>
            <button type="button" className="icon-btn tiny" aria-label="收起收藏" onClick={() => setAux(null)}>
              ×
            </button>
          </div>
          <BrowserBookmarksPanel
            bookmarks={bookmarks.bookmarks}
            onOpen={openHistoryUrl}
            onDelete={(id) => {
              void bookmarks.remove(id).catch((error: unknown) =>
                setNote(`删除收藏失败：${error instanceof Error ? error.message : String(error)}`)
              )
            }}
          />
        </section>
      ) : null}

      {aux === 'history' ? (
        <section className="browser-drawer" aria-label="浏览历史">
          <div className="browser-drawer-head">
            <strong>历史</strong>
            <button type="button" className="icon-btn tiny" aria-label="收起历史" onClick={() => setAux(null)}>
              ×
            </button>
          </div>
          <BrowserHistoryPanel onOpen={openHistoryUrl} onError={setNote} />
        </section>
      ) : null}

      {current?.handoff && current.handoff.state !== 'done' ? (
        <div className="browser-handoff">
          <div>
            <strong>{reasonLabel[current.handoff.reason] ?? '需要你操作'}</strong>
            {current.handoff.target?.description ? <span>：{current.handoff.target.description}</span> : null}
          </div>
          {current.handoff.message ? <small>{current.handoff.message}</small> : null}
          <div className="browser-handoff-foot">
            {autoResumes ? <span className="handoff-auto-hint">填完会自动继续</span> : null}
            <button type="button" className="btn primary" disabled={busy} onClick={() => void finishHandoff()}>
              完成，继续
            </button>
          </div>
        </div>
      ) : null}
      {note ? <div className="note">{note}</div> : null}
      <div className="browser-frame" ref={frame}>
        {shotImage.url ? (
          <img src={shotImage.url} alt={current?.title || '页面截图'} />
        ) : shotImage.failed ? (
          <div className="note browser-empty">截图读取失败。</div>
        ) : (
          <div className="note browser-empty">{busy ? '正在截图…' : '还没有打开页面。'}</div>
        )}
      </div>
      <div className="note">页面由原生视图承载，可直接点击和输入；截图用于预览。</div>
    </div>
  )
}
