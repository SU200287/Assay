import { useCallback, useEffect, useRef, useState } from 'react'
import { browserMockMatches, type BrowserCaptureMode, type BrowserConsole, type BrowserHandoff, type BrowserMockRule, type BrowserStatus, type BrowserTab, type RpcConnection } from '@antumi/protocol'
import { useCore } from '../core/core'
import { useShell } from '../app/store'
import { Icon } from '../ui/Icon'
import { readAttachmentFile, useAttachmentImageUrl } from '../ui/attachment-data'
import { browserAnnotationBlockText, browserAnnotationGate, browserOwnership, browserOwnershipText } from './browser-capabilities'
import './browser-design.css'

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

export function BrowserPanel({ conversationId }: { conversationId: string }) {
  const rpc = useCore((state) => state.rpc)
  const insertComposer = useShell((state) => state.insertComposer)
  const [tabs, setTabs] = useState<BrowserTab[]>([])
  const [currentId, setCurrentId] = useState<string | null>(null)
  const [url, setUrl] = useState('https://example.com')
  const [status, setStatus] = useState<BrowserStatus | null>(null)
  const [imageId, setImageId] = useState<string | null>(null)
  // 截图和消息图片共用同一个 LRU：组件在时持有 URL，卸载或换图后按上限回收。
  const shotImage = useAttachmentImageUrl(imageId)
  const [note, setNote] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [capturing, setCapturing] = useState<BrowserCaptureMode | null>(null)
  // 网络调试抽屉：记录复用 browser.userConsole，mock 规则由宿主执行。
  const [netOpen, setNetOpen] = useState(false)
  const [netView, setNetView] = useState<'traffic' | 'mock'>('traffic')
  const [consoleData, setConsoleData] = useState<BrowserConsole | null>(null)
  const [rules, setRules] = useState<BrowserMockRule[]>([])
  const [netError, setNetError] = useState<string | null>(null)
  const [mockPattern, setMockPattern] = useState('')
  const [mockStatus, setMockStatus] = useState('200')
  const [mockType, setMockType] = useState('application/json')
  const [mockBody, setMockBody] = useState('{\n  "ok": true\n}')
  const [mockBusy, setMockBusy] = useState(false)
  const netFetching = useRef(false)
  const current = tabs.find((tab) => tab.id === currentId) ?? tabs[0] ?? null
  const currentTabId = current?.id ?? null
  const autoResumes = current?.handoff ? handoffAutoResumes(current.handoff) : false
  const loading = useRef(false)
  const frame = useRef<HTMLDivElement>(null)
  // The pick belongs to the tab it started on, even if the user switches tabs meanwhile. The
  // sequence number drops a result that a cancel has already answered.
  const captureSeq = useRef(0)
  const captureTab = useRef<string | null>(null)

  const shot = async (tab: BrowserTab) => {
    if (!rpc || loading.current) return
    // While the user drives, a screenshot is both useless and risky; the live view is the page.
    if (tab.handoff && tab.handoff.state !== 'done') return
    loading.current = true
    setBusy(true)
    try {
      const screenshot = await rpc.call('browser.screenshot', { conversationId, tabId: tab.id })
      setImageId(screenshot.image.id)
      setNote(null)
    } catch (error) {
      setNote(`无法读取页面：${error instanceof Error ? error.message : String(error)}`)
    } finally {
      loading.current = false
      setBusy(false)
    }
  }

  useEffect(() => {
    if (!rpc) return
    let disposed = false
    const offTabs = rpc.on('browser.tabsChanged', ({ tabs: next }) => {
      if (!disposed) setTabs(next)
    })
    const offStatus = rpc.on('browser.changed', ({ status: next }) => {
      if (!disposed) setStatus(next)
    })
    void (async () => {
      const now = await rpc.call('browser.status', {}).catch(() => null)
      if (!disposed) setStatus(now)
      if (now?.state !== 'ready') {
        setNote(now?.message ?? '浏览器还没启动；打开一次页面会重试。')
        return
      }
      const next = await rpc.call('browser.watchAll', {}).catch(() => [])
      if (disposed) return
      setTabs(next)
      if (next[0]) setCurrentId(next[0].id)
    })()
    return () => {
      disposed = true
      offTabs()
      offStatus()
      void rpc.call('browser.unwatchAll', {}).catch(() => {})
    }
  }, [rpc])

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

  const closeCurrent = async () => {
    if (!rpc || !current) return
    setBusy(true)
    try {
      if (current.conversationId) {
        await rpc.call('browser.close', { conversationId: current.conversationId, tabId: current.id })
      } else {
        await rpc.call('browser.closeTab', { tabId: current.id })
      }
      setTabs((tabs) => tabs.filter((tab) => tab.id !== current.id))
      setCurrentId(null)
      setImageId(null)
    } catch (error) {
      setNote(error instanceof Error ? error.message : String(error))
    } finally {
      setBusy(false)
    }
  }

  const open = async () => {
    if (!rpc) return
    const target = /^[a-z]+:\/\//i.test(url) ? url : `https://${url}`
    setBusy(true)
    try {
      const tab = await rpc.call('browser.newTab', { conversationId, url: target })
      setTabs((tabs) => [...tabs.filter((each) => each.id !== tab.id), tab])
      setCurrentId(tab.id)
      setNote(null)
    } catch (error) {
      setNote(`无法打开：${error instanceof Error ? error.message : String(error)}`)
    } finally {
      setBusy(false)
    }
  }

  const capture = async (mode: BrowserCaptureMode) => {
    if (!rpc || !current) return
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
    const tabId = current.id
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
      if (seq !== captureSeq.current) return
      if (!insertImageIntoComposer(file)) {
        setNote('没有找到聊天输入框，无法插入标注截图')
        return
      }
      // 备注单独追加在图片之后；空备注不留下多余空行。
      const noteText = context.note?.trim()
      if (noteText) insertComposer(noteText)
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

  const go = async (to: { url: string } | { history: 'back' | 'forward' | 'reload' }) => {
    if (!rpc || !current) return
    setBusy(true)
    try {
      await rpc.call('browser.navigate', { conversationId, tabId: current.id, to })
      await shot({ ...current, url: 'url' in to ? to.url : current.url })
    } catch (error) {
      setNote(`导航失败：${error instanceof Error ? error.message : String(error)}`)
    } finally {
      setBusy(false)
    }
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
        <button type="button" className="icon-btn tiny" title="后退" aria-label="后退" onClick={() => void go({ history: 'back' })}>
          ‹
        </button>
        <button type="button" className="icon-btn tiny" title="前进" aria-label="前进" onClick={() => void go({ history: 'forward' })}>
          ›
        </button>
        <button type="button" className="icon-btn tiny" title="刷新" aria-label="刷新" onClick={() => void go({ history: 'reload' })}>
          <Icon name="refresh" size={12} />
        </button>
        <input
          className="real-input"
          value={url}
          onChange={(event) => setUrl(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') void open()
          }}
          placeholder="输入网址，Enter 打开"
          aria-label="网址"
        />
        <button type="button" className="btn small" disabled={busy} onClick={() => void open()}>
          打开
        </button>
        <button type="button" className="icon-btn tiny" title="关闭标签" aria-label="关闭标签" disabled={!current || busy} onClick={() => void closeCurrent()}>
          ×
        </button>
      </div>

      <div className="browser-actions">
        <button type="button" className="btn small" disabled={!current || capturing !== null} onClick={() => void capture('element')}>
          {capturing === 'element' ? '点选…' : '取元素'}
        </button>
        <button type="button" className="btn small" disabled={!current || capturing !== null} onClick={() => void capture('selection')}>
          取选区
        </button>
        <button type="button" className="btn small" disabled={!current || capturing !== null} onClick={() => void capture('page')}>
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
        {capturing ? (
          <button type="button" className="btn small" onClick={() => void cancelCapture()}>
            取消选择
          </button>
        ) : null}
        <button
          type="button"
          className="btn small browser-net-toggle"
          aria-pressed={netOpen}
          onClick={() => {
            setNetOpen(!netOpen)
            setNetView('traffic')
          }}
        >
          网络
        </button>
      </div>

      {ownership !== 'idle' ? (
        <div className="browser-ownership" data-owner={ownership} role="status">
          {browserOwnershipText[ownership]}
        </div>
      ) : null}

      {tabs.length ? (
        <div className="browser-tabs" role="tablist" aria-label="浏览器标签页">
          {tabs.map((tab) => (
            <button
              key={tab.id}
              type="button"
              role="tab"
              className="browser-tab"
              aria-selected={tab.id === current?.id}
              title={tab.url}
              onClick={() => setCurrentId(tab.id)}
            >
              {tab.title || tab.url || '新标签页'}
            </button>
          ))}
        </div>
      ) : null}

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
            <button type="button" className="icon-btn tiny" title="收起网络调试" aria-label="收起网络调试" onClick={() => setNetOpen(false)}>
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
                  <textarea
                    className="real-input"
                    rows={3}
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
