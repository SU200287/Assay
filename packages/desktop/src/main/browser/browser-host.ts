import { randomUUID } from 'node:crypto'
import { mkdir, rm } from 'node:fs/promises'
import path from 'node:path'
import { app, net, session, shell, WebContentsView, type BrowserWindow, type DownloadItem, type Event, type Session, type WebContents } from 'electron'
import { chromium, type Page } from 'playwright-core'
import { BROWSER_HOST_PROTOCOL_VERSION, writePrivateJson, type BrowserHostResult } from '@antumi/protocol/node'
import { AppSnapshot, BROWSER_VIEWPORT, browserMockMatches, normalizeBrowserUrl, type BrowserMockRule, type BrowserNavigateTo, type BrowserStatus, type BrowserViewport } from '@antumi/protocol'
import * as actions from './actions'
import { HostError } from './host-error'
import { removeHostFileIfOwned } from './host-file'
import { HostGate } from './host-gate'
import { startHostServer, type HostServer } from './host-server'
import { startTabProxy } from './tab-cdp-proxy'
import { TabRegistry, type Tab } from './tabs'
import { chromeUserAgent, mobileClientHints, mobileRequestHeaders, mobileUserAgent, siteUserAgent, type SiteUserAgent } from './user-agent'
import { applyViewport, deviceOf } from './viewport'
import type { WindowSlot } from './window-slot'
import { bindBrowserShortcuts } from './browser-shortcuts'
import { BrowserCapture } from './browser-capture'
import { canShowAgentCursor, clearAgentCursor, showAgentCursor, type AgentCursorSink } from './agent-cursor'
import { BrowserDownloads, type DownloadMirror } from './browser-downloads'
import { UserInputs } from './user-input'
import { pluginSessionRequest } from './plugin-session-request'
import { createComputerProvider } from '../computer/computer-service'

// One session for every tab: cookies and logins outlive the app, apart from its own UI's.
const PARTITION = 'persist:antumi-browser'
// Longer than the gate's wait, so a navigation held for the user is not a timeout.
const NAVIGATION_TIMEOUT_MS = 35_000
const READY: BrowserStatus = { state: 'ready', running: true }

// Keys an agent may send to the app window. Named keys get Chromium's own names; a single
// character is sent as itself, so ctrl+n and ctrl+, reach the shortcuts the renderer listens for.
const APP_KEY_CODES: Record<string, string> = {
  enter: 'Enter', return: 'Enter', escape: 'Escape', esc: 'Escape', tab: 'Tab', space: 'Space',
  backspace: 'Backspace', delete: 'Delete', insert: 'Insert', home: 'Home', end: 'End',
  pageup: 'PageUp', pagedown: 'PageDown',
  arrowup: 'ArrowUp', arrowdown: 'ArrowDown', arrowleft: 'ArrowLeft', arrowright: 'ArrowRight',
  up: 'ArrowUp', down: 'ArrowDown', left: 'ArrowLeft', right: 'ArrowRight'
}
type AppKeyModifier = 'shift' | 'control' | 'alt' | 'command' | 'meta'
const APP_KEY_MODIFIERS: Record<string, AppKeyModifier> = {
  shift: 'shift', ctrl: 'control', control: 'control', alt: 'alt', option: 'alt', cmd: 'command', command: 'command', meta: 'meta'
}

// 只接受已知按键或组合键；未知按键明确报错，避免 Agent 以为按下了却没有效果。
function appKeyStroke(raw: string): { keyCode: string; modifiers: AppKeyModifier[] } {
  const parts = raw.split('+').map((part) => part.trim()).filter(Boolean)
  const key = parts.at(-1)
  if (!key) throw new HostError('app-key-unknown', '按键不能为空')
  const modifiers: AppKeyModifier[] = []
  for (const part of parts.slice(0, -1)) {
    const modifier = APP_KEY_MODIFIERS[part.toLowerCase()]
    if (!modifier) throw new HostError('app-key-unknown', `不支持的组合键：${raw}`)
    modifiers.push(modifier)
  }
  const named = APP_KEY_CODES[key.toLowerCase()]
  if (named) return { keyCode: named, modifiers }
  if (Array.from(key).length === 1) return { keyCode: key.toLowerCase(), modifiers }
  throw new HostError('app-key-unknown', `不支持的按键：${raw}。可用 Enter、Escape、Tab、ArrowUp/Down/Left/Right、Backspace、Delete，或 ctrl+n 这样的组合。`)
}

// What the snapshot runs in the window's page. It keeps only what a user could click or type in,
// and names each element by what the accessibility tree would say, so an agent can pick one out.
const APP_SNAPSHOT_SCRIPT = String.raw`(() => {
  const selector = 'button,input,textarea,select,a[href],[role="button"],[role="tab"],[contenteditable="true"]'
  const elements = []
  for (const node of document.querySelectorAll(selector)) {
    if (elements.length >= 200) break
    if (!(node instanceof HTMLElement)) continue
    const rect = node.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0) continue
    const style = getComputedStyle(node)
    if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') continue
    const clean = (value) => (value || '').replace(/\s+/g, ' ').trim().slice(0, 120)
    const role = node.getAttribute('role') || (node.tagName === 'A' ? 'link' : node.tagName === 'BUTTON' ? 'button' : node.tagName === 'SELECT' ? 'combobox' : node.tagName === 'TEXTAREA' || node.isContentEditable ? 'textbox' : node.tagName === 'INPUT' ? (node.getAttribute('type') === 'checkbox' ? 'checkbox' : 'textbox') : 'generic')
    // Never read a field's value: a snapshot must not hand one conversation another chat's draft
    // or a credential the user typed. Buttons and tabs are named by their text, fields by labels.
    const name = clean(node.getAttribute('aria-label') || node.getAttribute('placeholder') || node.getAttribute('title') || (node.matches('button,a,[role="button"],[role="tab"]') ? node.innerText : ''))
    elements.push({ index: elements.length, role, name, x: Math.round(rect.left), y: Math.round(rect.top), width: Math.round(rect.width), height: Math.round(rect.height) })
  }
  const text = elements.length
    ? elements.map((el) => '- [' + el.index + '] ' + el.role + ' "' + el.name.replace(/"/g, "'") + '" @ (' + el.x + ',' + el.y + ') ' + el.width + 'x' + el.height).join('\n')
    : '（没有可交互元素）'
  return { text, elements }
})()`

// insertText does nothing when no field has focus; say so rather than pretend the text went in.
const APP_HAS_FOCUSED_INPUT_SCRIPT = String.raw`(() => {
  const el = document.activeElement
  return Boolean(el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable))
})()`

type Navigation = BrowserHostResult<'navigate'>

// Requests that may need another name: Google's, and what its sign-in loads from elsewhere.
const GOOGLE_REQUESTS = ['*://google.com/*', '*://*.google.com/*', '*://accounts.youtube.com/*', '*://*.gstatic.com/*', '*://*.googleusercontent.com/*']

// A session's names for itself, one a siteUserAgent. A tab's pages take theirs through
// followSiteUserAgent; requests to Google say Chrome here, and every request from a tab on Google's
// sign-in says Android, so a page never contradicts itself. Set up once a session: Electron keeps
// one header listener per session.
const sessionAgents = new WeakMap<Session, Record<SiteUserAgent, string>>()
function siteUserAgents(target: Session): Record<SiteUserAgent, string> {
  const known = sessionAgents.get(target)
  if (known) return known
  const own = target.getUserAgent()
  const agents = { own, chrome: chromeUserAgent(own, process.versions.chrome), android: mobileUserAgent(process.versions.chrome, true) }
  sessionAgents.set(target, agents)
  const hints = mobileClientHints(process.versions.chrome, true)
  target.webRequest.onBeforeSendHeaders({ urls: GOOGLE_REQUESTS }, (request, callback) => {
    if (request.webContents?.getUserAgent() === agents.android) callback({ requestHeaders: mobileRequestHeaders(request.requestHeaders, agents.android, hints) })
    else if (siteUserAgent(request.url) !== 'own') callback({ requestHeaders: { ...request.requestHeaders, 'User-Agent': agents.chrome } })
    else callback({})
  })
  return agents
}

// What a page reads as navigator.userAgent follows the site it is on, set as each navigation starts.
// A redirect across that line (V2EX's 「Sign in with Google」) is started again instead: changing
// the user agent mid-redirect trips a Chromium check that takes the whole app down, and changing
// it once the redirect is under way makes Chromium reload the page it came from.
// heldAtSize: whether the tab is held at a phone's or a tablet's size, which already passes for
// Android (applyViewport) and keeps doing so.
function followSiteUserAgent(contents: WebContents, heldAtSize: () => boolean): void {
  const agents = siteUserAgents(contents.session)
  const become = (agent: string) => {
    const wasAndroid = contents.getUserAgent() === agents.android
    contents.setUserAgent(agent)
    // navigator.userAgentData, which only the debugger sets.
    if ((agent !== agents.android && !wasAndroid) || heldAtSize() || !contents.debugger.isAttached()) return
    void contents.debugger.sendCommand('Emulation.setUserAgentOverride', agent === agents.android
      ? { userAgent: agent, platform: 'Linux armv8l', userAgentMetadata: mobileClientHints(process.versions.chrome, true) }
      : { userAgent: '' }).catch(() => {})
  }
  contents.on('did-start-navigation', (details) => {
    if (!details.isMainFrame || details.isSameDocument) return
    const agent = agents[siteUserAgent(details.url)]
    if (contents.getUserAgent() !== agent) become(agent)
  })
  contents.on('will-redirect', (details) => {
    const agent = agents[siteUserAgent(details.url)]
    if (!details.isMainFrame || contents.getUserAgent() === agent) return
    details.preventDefault()
    setImmediate(() => {
      if (contents.isDestroyed()) return
      become(agent)
      contents.loadURL(details.url).catch(() => {})
    })
  })
}

export type BrowserHost = {
  server: HostServer
  viewOf(tabId: string): WebContentsView | null
  viewportOf(tabId: string): BrowserViewport | null
  shutdown(): Promise<void>
}

// The browser host, in the app: tabs are WebContentsViews, driven for the agent through Playwright
// over each tab's own CDP proxy, and shown to the user by the window slot. Core connects over the
// host server, finding it through the host file, and keeps every policy; this only does.
// confirmLeave: asks the user, there and then, whether to leave a page that asks before it is left.
// remote: when the backend runs on a server (docs/REMOTE.md 内置浏览器), where tabs go out, so a page
// reaches what that machine does, its localhost included (plugin pages keep this machine's way
// out), and how a finished download is put there for core to read.
export type BrowserServer = { proxy: string | null; mirror: DownloadMirror | null }

export async function startBrowserHost(slot: WindowSlot, hostFile: string, confirmLeave: () => boolean, remote: BrowserServer | null = null, mainWindow: () => BrowserWindow | null = () => null): Promise<BrowserHost> {
  const tabSession = session.fromPartition(PARTITION)
  // Chromium sends loopback addresses past any proxy unless told not to.
  if (remote?.proxy) await tabSession.setProxy({ proxyRules: remote.proxy, proxyBypassRules: '<-loopback>' })
  siteUserAgents(tabSession)
  const views = new Map<string, WebContentsView>()
  const captures = new Map<string, BrowserCapture>()
  const pluginPartitions = new Map<string, string>()
  const pluginRequests = new Map<string, Set<AbortController>>()
  let server: HostServer | null = null
  let closing = false

  const registry = new TabRegistry(() => server?.emit({ event: 'tabs', tabs: registry.list() }))
  // OS-level control of other applications. The provider starts its sidecar only on first use.
  const computer = createComputerProvider()
  const downloads = new BrowserDownloads(path.join(app.getPath('downloads'), 'Assay'), (downloads) => server?.emit({ event: 'downloads', downloads }), remote?.mirror ?? null)
  const tabOf = (webContentsId: number) => registry.all().find((tab) => views.get(tab.id)?.webContents.id === webContentsId) ?? null
  // ---- 调试用网络 mock
  // 规则只保存在宿主内存、按标签页隔离；命中时由 Playwright 的 route.fulfill 直接返回响应，
  // 页面拿到的就是模拟结果，core 和界面都不参与请求处理。路由拦截一旦装上便常驻，
  // 没有规则时只是 continue，避免反复 unroute 造成竞态。
  const mockRules = new Map<string, BrowserMockRule[]>()
  const mockRouted = new WeakSet<Page>()
  const installMockRoute = (tab: Tab): void => {
    const page = tab.page
    if (!mockRules.get(tab.id)?.length || mockRouted.has(page)) return
    mockRouted.add(page)
    void page.route('**/*', async (route) => {
      // 用捕获的 page 反查标签，devtools 恢复后旧 page 的处理器不会误作用到新 page。
      const current = registry.byPage(page)
      const rule = current
        ? (mockRules.get(current.id) ?? []).find((each) => each.enabled && browserMockMatches(each.pattern, route.request().url()))
        : undefined
      if (!rule) {
        await route.continue().catch(() => {})
        return
      }
      // 跨域请求回显 Origin：否则浏览器会按 CORS 拦掉 mock 响应，同源请求不受影响。
      const origin = route.request().headers()['origin']
      const headers = origin ? { 'access-control-allow-origin': origin, 'access-control-allow-credentials': 'true' } : undefined
      try {
        await route.fulfill({ status: rule.status, contentType: rule.contentType, body: rule.body, ...(headers ? { headers } : {}) })
        rule.hits += 1
      } catch {
        // 规则内容本身不合法时退回真实请求，避免页面卡在未处理的拦截上。
        await route.continue().catch(() => {})
      }
    }).catch(() => {})
  }
  const onDownload = (_event: Event, item: DownloadItem, contents: WebContents) => {
    const tab = tabOf(contents.id)
    if (tab) downloads.start(item, tab)
  }
  tabSession.on('will-download', onDownload)
  const gate = new HostGate(tabOf, (check) => server?.emit({ event: 'hostCheck', ...check }))
  // Tabs an agent's action is at work in: its clicks and keys reach the page as the user's do,
  // and are not to be told to core as the user taking the tab.
  const agentActing = new Set<string>()
  const userInputs = new UserInputs()
  // The agent's clicks wait on an element being visible and still, which a resting tab never is:
  // while any of the agent's calls is on it, it lays out, paints and runs its frames.
  const awake = new Map<string, number>()
  const keepAwake = async <T>(tabId: string, run: () => Promise<T>): Promise<T> => {
    const view = views.get(tabId)
    const contents = view?.webContents
    awake.set(tabId, (awake.get(tabId) ?? 0) + 1)
    contents?.setBackgroundThrottling(false)
    if (view) slot.wake(view)
    try {
      return await run()
    } finally {
      const left = (awake.get(tabId) ?? 1) - 1
      if (left > 0) awake.set(tabId, left)
      else {
        awake.delete(tabId)
        if (contents && !contents.isDestroyed()) contents.setBackgroundThrottling(true)
        if (view && views.has(tabId)) slot.rest(view)
      }
    }
  }

  const forget = (tab: Tab) => {
    const view = views.get(tab.id)
    // 标签关闭、切换归属都意味着这次 Agent 的可见指针不再有意义。
    void clearAgentCursor(tab.page)
    if (view) slot.release(view)
    views.delete(tab.id)
    pluginPartitions.delete(tab.id)
    awake.delete(tab.id)
    captures.delete(tab.id)
    mockRules.delete(tab.id)
    slot.tabClosed(tab.id)
    registry.remove(tab.id)
  }

  const open = async (conversationId: string | null, viewport: BrowserViewport | null, userOwned = conversationId === null, partition = PARTITION): Promise<Tab> => {
    // Off the panel a tab rests as a hidden page does (see WindowSlot), its frames and timers held
    // back, so a video or an animation left open costs nothing; keepAwake lifts that for the agent.
    const view = new WebContentsView({ webPreferences: { partition, sandbox: true, contextIsolation: true, nodeIntegration: false } })
    view.setBounds({ x: 0, y: 0, ...BROWSER_VIEWPORT })
    const contents = view.webContents
    gate.install(contents.session)
    followSiteUserAgent(contents, () => deviceOf(tabOf(contents.id)?.viewport ?? null) !== 'desktop')
    await contents.loadURL('about:blank')
    let proxy = await startTabProxy(contents)
    let browser = await chromium.connectOverCDP(proxy.endpoint).catch((error: unknown) => {
      proxy.close()
      contents.close()
      throw error
    })
    const page = browser.contexts()[0]?.pages()[0]
    if (!page) {
      await browser.close().catch(() => {})
      proxy.close()
      contents.close()
      throw new HostError('browser-unavailable', '标签页没有打开')
    }
    if (viewport) await applyViewport(contents, viewport)
    let tab: Tab
    const capture = new BrowserCapture(() => tab.page)
    let restoring: Promise<void> | null = null
    const restore = () => {
      if (restoring) return restoring
      restoring = (async () => {
        if (!views.has(tab.id) || contents.isDestroyed()) return
        proxy = await startTabProxy(contents)
        browser = await chromium.connectOverCDP(proxy.endpoint)
        const resumed = browser.contexts()[0]?.pages()[0]
        if (!resumed) throw new HostError('browser-unavailable', '无法恢复浏览器连接，请重新打开开发者工具后关闭')
        registry.replacePage(tab, resumed)
      })().finally(() => { restoring = null })
      return restoring
    }
    const devtools = async () => {
      if (contents.isDevToolsOpened()) { contents.closeDevTools(); return }
      if (tab.debugging) { await restore(); return }
      await capture.cancel()
      // Electron DevTools takes the debugger transport. Keep the page, then reconnect on close.
      registry.setDebugging(tab, true)
      proxy.close()
      await browser.close().catch(() => {})
      contents.once('devtools-closed', () => { void restore().catch((error: unknown) => console.error('[browser] reconnect after DevTools:', error)) })
      try { contents.openDevTools({ mode: 'detach', activate: true }) }
      catch (error) { await restore(); throw error }
    }
    const close = async () => {
      if (!views.has(tab.id)) return
      await capture.cancel()
      forget(tab)
      await browser.close().catch(() => {})
      proxy.close()
      if (!contents.isDestroyed()) contents.close()
    }
    tab = registry.add(conversationId, page, {
      close,
      devtools,
      cancelCapture: () => capture.cancel(),
      setViewport: async (next) => {
        await applyViewport(contents, next, tab.viewport)
        registry.setViewport(tab, next)
        slot.setViewport(tab.id, next)
      }
    }, viewport, userOwned)
    captures.set(tab.id, capture)
    views.set(tab.id, view)
    if (partition !== PARTITION) pluginPartitions.set(tab.id, partition)
    slot.rest(view)
    contents.once('destroyed', () => {
      userInputs.forget(tab.id)
      void close()
    })
    // A link that wants a window of its own gets a tab of the same owner's instead; one the user
    // just clicked takes that tab for them before it goes, as their click took this one.
    contents.setWindowOpenHandler(({ url }) => {
      if (!/^https?:\/\//i.test(url)) return { action: 'deny' }
      const byUser = userInputs.opensForUser(tab.id, agentActing.has(tab.id), Date.now())
      void open(tab.conversationId, null, tab.userOwned, partition).then((opened) => {
        if (byUser) server?.emit({ event: 'userInput', tabId: opened.id })
        return goto(opened, { url })
      }).catch(() => {})
      return { action: 'deny' }
    })
    bindBrowserShortcuts(contents, tab.id, slot, process.platform === 'darwin' ? 'darwin' : process.platform === 'win32' ? 'win32' : 'linux', () => capture.active)
    // A page that asks before it is left (an editor with unsaved work) has its leaving called off
    // by Electron without a word unless this answers; the dialog Playwright is told of is gone by
    // the time it replies. Back, reload and the page's own links then all did nothing. The user is
    // asked, as Chrome asks.
    // The user clicking or typing in the page takes the tab, as navigating it from the panel does:
    // where it goes then is theirs to say, and the agent waits. Scrolling to read does not.
    contents.on('input-event', (_event, input) => {
      const acting = agentActing.has(tab.id)
      const byUser = userInputs.note(tab.id, input.type, acting, Date.now())
      // 用户接管页面时收回 Agent 的可见指针，避免把两边操作混在一起。
      if (byUser && !acting) void clearAgentCursor(tab.page)
      if (byUser) server?.emit({ event: 'userInput', tabId: tab.id })
    })
    contents.on('will-prevent-unload', (event) => {
      if (confirmLeave()) event.preventDefault()
    })
    contents.on('focus', () => slot.sendToRenderer('antumi:browser-focused', { tabId: tab.id, focused: true }))
    contents.on('blur', () => slot.sendToRenderer('antumi:browser-focused', { tabId: tab.id, focused: false }))
    return tab
  }

  const goto = async (tab: Tab, to: BrowserNavigateTo): Promise<Navigation> => {
    // devtools 关闭后标签页会换成新的 page，导航前补装一次规则路由。
    installMockRoute(tab)
    const { page } = tab
    try {
      if ('url' in to) await page.goto(normalizeBrowserUrl(to.url), { waitUntil: 'load', timeout: NAVIGATION_TIMEOUT_MS })
      else if (to.history === 'back') await page.goBack({ waitUntil: 'load', timeout: NAVIGATION_TIMEOUT_MS })
      else if (to.history === 'forward') await page.goForward({ waitUntil: 'load', timeout: NAVIGATION_TIMEOUT_MS })
      else await page.reload({ waitUntil: 'load', timeout: NAVIGATION_TIMEOUT_MS })
    } catch (error) {
      const outcome = gate.takeOutcome(tab.id)
      if (outcome !== 'done') return { tab: registry.describe(tab), outcome, snapshot: null }
      const message = error instanceof Error ? error.message : String(error)
      // A slow page still shows what it has; anything else is a failure the agent should know,
      // in Chromium's words (net::ERR_NAME_NOT_RESOLVED at https://…), without Playwright's.
      if (!/Timeout/i.test(message)) throw new HostError('browser-navigation-failed', (message.split('\n')[0] ?? message).replace(/^page\.\w+: /, ''))
    }
    await registry.refreshTitle(tab)
    return { tab: registry.describe(tab), outcome: 'done', snapshot: await actions.snapshot(page) }
  }

  // An action on a tab, then the page as it stands afterwards.
  const act = (tabId: string, run: (tab: Tab, cursor: AgentCursorSink) => Promise<void>): Promise<BrowserHostResult<'click'>> => keepAwake(tabId, async () => {
    const tab = registry.get(tabId)
    registry.touch(tab)
    agentActing.add(tabId)
    // 只在动作真的拿到页面坐标时才画指针；宿主不知道位置的调用不会出现假指针。
    const cursor: AgentCursorSink = (point) => {
      if (!views.has(tabId) || !canShowAgentCursor(tab, tab.page.isClosed())) return
      showAgentCursor(tab.page, point)
    }
    try {
      await run(tab, cursor)
      await actions.settle(tab.page)
    } finally {
      agentActing.delete(tabId)
    }
    await registry.refreshTitle(tab)
    return { tab: registry.describe(tab), snapshot: await actions.snapshot(tab.page) }
  })

  const shutdown = async () => {
    if (closing) return
    closing = true
    for (const requests of pluginRequests.values()) for (const request of requests) request.abort()
    gate.cancelAll()
    tabSession.removeListener('will-download', onDownload)
    downloads.dispose()
    computer.dispose()
    await Promise.all(registry.all().map((tab) => tab.attachment.close()))
    await server?.close()
    await removeHostFileIfOwned(hostFile, process.pid)
  }

  // The app's own window, for the app-scoped methods below. An agent drives the same window the
  // user has; with it closed, or still loading, there is nothing yet for it to drive.
  const appWindow = (): BrowserWindow => {
    const win = mainWindow()
    if (!win || win.isDestroyed() || win.webContents.isDestroyed()) throw new HostError('app-window-closed', 'Assay 主窗口已关闭，请先打开应用窗口')
    return win
  }
  const appContents = (): { win: BrowserWindow; contents: WebContents } => {
    const win = appWindow()
    // 加载中直接返回可读错误，避免 executeJavaScript 长时间无响应或作用在旧页面上。
    if (win.webContents.isLoadingMainFrame()) throw new HostError('app-window-loading', 'Assay 主窗口正在加载，请稍后再试')
    return { win, contents: win.webContents }
  }
  // A click or a key reaches the page only while its window has focus, as a real one would.
  const focusApp = (win: BrowserWindow, contents: WebContents): void => {
    if (win.isMinimized()) win.restore()
    if (!win.isVisible()) win.show()
    win.focus()
    contents.focus()
  }
  const appDrag = (contents: WebContents, fromX: number, fromY: number, toX: number, toY: number): void => {
    const from = { x: Math.round(fromX), y: Math.round(fromY) }
    const to = { x: Math.round(toX), y: Math.round(toY) }
    contents.sendInputEvent({ type: 'mouseMove', ...from, button: 'left' })
    contents.sendInputEvent({ type: 'mouseDown', ...from, button: 'left', clickCount: 1 })
    for (let step = 1; step <= 8; step++) {
      // buttons: 1 tells the page the left button is still held, as a real drag reports.
      const move: { type: 'mouseMove'; x: number; y: number; button: 'left'; buttons: number } = {
        type: 'mouseMove',
        x: Math.round(from.x + ((to.x - from.x) * step) / 8),
        y: Math.round(from.y + ((to.y - from.y) * step) / 8),
        button: 'left',
        buttons: 1
      }
      contents.sendInputEvent(move)
    }
    contents.sendInputEvent({ type: 'mouseUp', ...to, button: 'left', clickCount: 1 })
  }

  server = await startHostServer({
    'app.snapshot': async () => {
      const { contents } = appContents()
      try {
        return AppSnapshot.parse(await contents.executeJavaScript(APP_SNAPSHOT_SCRIPT, true))
      } catch (error) {
        throw new HostError('app-unavailable', `无法读取 Assay 窗口：${error instanceof Error ? error.message : String(error)}`)
      }
    },
    'app.screenshot': async () => {
      const { contents } = appContents()
      try {
        const image = await contents.capturePage()
        if (image.isEmpty()) throw new HostError('app-unavailable', '无法截取 Assay 窗口')
        return { jpeg: image.toJPEG(80).toString('base64') }
      } catch (error) {
        if (error instanceof HostError) throw error
        throw new HostError('app-unavailable', `无法截取 Assay 窗口：${error instanceof Error ? error.message : String(error)}`)
      }
    },
    'app.click': ({ x, y, button }) => {
      const { win, contents } = appContents()
      focusApp(win, contents)
      const pressed = button ?? 'left'
      const point = { x: Math.round(x), y: Math.round(y) }
      contents.sendInputEvent({ type: 'mouseMove', ...point, button: pressed })
      contents.sendInputEvent({ type: 'mouseDown', ...point, button: pressed, clickCount: 1 })
      contents.sendInputEvent({ type: 'mouseUp', ...point, button: pressed, clickCount: 1 })
      return { ok: true }
    },
    'app.drag': ({ fromX, fromY, toX, toY }) => {
      const { win, contents } = appContents()
      focusApp(win, contents)
      appDrag(contents, fromX, fromY, toX, toY)
      return { ok: true }
    },
    'app.type': async ({ text }) => {
      const { win, contents } = appContents()
      focusApp(win, contents)
      const focused = await contents.executeJavaScript(APP_HAS_FOCUSED_INPUT_SCRIPT, true).catch(() => false)
      if (!focused) throw new HostError('app-no-input', '没有获得焦点的输入框，请先用 app.click 点击要输入的位置')
      contents.insertText(text)
      return { ok: true }
    },
    'app.key': ({ key }) => {
      const stroke = appKeyStroke(key)
      const { win, contents } = appContents()
      focusApp(win, contents)
      contents.sendInputEvent({ type: 'keyDown', keyCode: stroke.keyCode, modifiers: stroke.modifiers })
      contents.sendInputEvent({ type: 'keyUp', keyCode: stroke.keyCode, modifiers: stroke.modifiers })
      return { ok: true }
    },
    'app.command': async (command) => {
      const { contents } = appContents()
      try {
        // The renderer's bridge listens for this event and runs the same store actions its UI uses.
        await contents.executeJavaScript(`window.dispatchEvent(new CustomEvent('assay:ui-command', { detail: ${JSON.stringify(command)} }))`, true)
        return { ok: true }
      } catch (error) {
        throw new HostError('app-unavailable', `无法执行界面命令：${error instanceof Error ? error.message : String(error)}`)
      }
    },
    // Other applications on this machine. Each call is app-scoped; core enforces the user's
    // 桌面控制 setting and the conversation's read-only limits before forwarding.
    'computer.capabilities': () => computer.capabilities(),
    'computer.permissions': ({ open }) => computer.permissions(open === true),
    'computer.apps': ({ allowedMonitors }) => computer.listApps(allowedMonitors),
    'computer.windows': ({ app, allowedMonitors }) => computer.listWindows(app, allowedMonitors),
    'computer.launch': ({ app, activate }) => computer.launch(app, activate === true),
    'computer.snapshot': (params) => computer.snapshot(params),
    'computer.action': (params) => computer.action(params),
    'plugin.session': async ({ key, site, request }) => {
      const partition = `persist:antumi-plugin-${key}`
      const current = session.fromPartition(partition)
      siteUserAgents(current)
      if (request.action === 'disconnect') {
        for (const controller of pluginRequests.get(key) ?? []) controller.abort()
        await Promise.all(registry.all().filter((tab) => pluginPartitions.get(tab.id) === partition).map((tab) => tab.attachment.close()))
        await current.clearStorageData()
        await current.clearCache()
        return { connected: false }
      }
      if (request.action === 'open') {
        const existing = registry.all().find((tab) => pluginPartitions.get(tab.id) === partition)
        if (existing) {
          void keepAwake(existing.id, () => goto(existing, { url: new URL(site.loginPath, site.origin).href })).catch(() => {})
          return { connected: true, tabId: existing.id }
        }
        const tab = await open(null, null, true, partition)
        void keepAwake(tab.id, () => goto(tab, { url: new URL(site.loginPath, site.origin).href })).catch(() => {})
        return { connected: true, tabId: tab.id }
      }
      const connected = (await current.cookies.get({ url: site.origin })).length > 0
      if (request.action === 'status') return { connected }
      if (!connected) throw new HostError('plugin-login-required', '请先在浏览器登录')
      const controller = new AbortController()
      const requests = pluginRequests.get(key) ?? new Set<AbortController>()
      pluginRequests.set(key, requests)
      requests.add(controller)
      try {
        const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(request.timeoutMs ?? 12_000)])
        const response = await pluginSessionRequest(site.origin, request, signal, (options) => net.request({ ...options, session: current, headers: { ...options.headers, 'User-Agent': current.getUserAgent() } }), site.requestOrigins)
        return { connected: true, response }
      } finally {
        requests.delete(controller)
        if (!requests.size) pluginRequests.delete(key)
      }
    },
    status: () => READY,
    'tabs.list': () => ({ tabs: registry.list() }),
    'tabs.open': async ({ conversationId, url, viewport }) => {
      const tab = await open(conversationId ?? null, viewport ?? null)
      if (!url) return { tab: registry.describe(tab), outcome: 'done', snapshot: null }
      return keepAwake(tab.id, () => goto(tab, { url }))
    },
    'tabs.close': async ({ tabId }) => {
      await registry.get(tabId).attachment.close()
      return { ok: true }
    },
    'tabs.closeAll': async ({ conversationId }) => {
      for (const tab of registry.ofConversation(conversationId)) {
        if (tab.userOwned) registry.share(tab, null)
        else await tab.attachment.close().catch(() => {})
      }
      return { ok: true }
    },
    'tabs.share': async ({ tabId, conversationId }) => {
      const tab = registry.get(tabId)
      await tab.attachment.cancelCapture?.()
      return registry.share(tab, conversationId)
    },
    capture: ({ tabId, mode, accent }) => {
      const tab = registry.get(tabId)
      if (tab.debugging) throw new HostError('browser-debugging', '关闭开发者工具后再选取页面')
      const capture = captures.get(tabId)
      if (!capture) throw new HostError('browser-tab-not-found', '标签页不存在')
      return capture.capture(mode, accent)
    },
    'capture.cancel': async ({ tabId }) => { await registry.get(tabId).attachment.cancelCapture?.(); return { ok: true } },
    devtools: async ({ tabId }) => { await registry.get(tabId).attachment.devtools?.(); return { ok: true } },
    navigate: async ({ tabId, to, viewport }) => {
      const tab = registry.get(tabId)
      registry.touch(tab)
      if (viewport !== undefined && JSON.stringify(viewport) !== JSON.stringify(tab.viewport)) await tab.attachment.setViewport(viewport)
      return keepAwake(tabId, () => goto(tab, to))
    },
    viewport: async ({ tabId, viewport }) => {
      await registry.get(tabId).attachment.setViewport(viewport)
      return { ok: true }
    },
    resumeProbe: async ({ tabId, cookie, ...conditions }) => {
      const tab = registry.get(tabId)
      registry.touch(tab)
      const matched = await actions.probeHandoff(tab.page, conditions)
      if (!matched || !cookie) return { matched }
      const cookies = await tab.page.context().cookies().catch(() => [])
      return { matched: cookies.some((each) => each.name === cookie) }
    },
    snapshot: ({ tabId }) => act(tabId, async () => {}),
    screenshot: async ({ tabId, ...options }) => {
      const tab = registry.get(tabId)
      registry.touch(tab)
      let jpeg: Buffer | null = null
      // A tab the panel is not showing is visible but unattached; Playwright's screenshot can wait
      // on that view forever. The webContents itself captures fine offscreen, so use it for the
      // common viewport shot and keep Playwright for element or full-page ones.
      if (!options.fullPage && !options.ref) {
        const view = views.get(tabId)
        if (view) {
          const image = await keepAwake(tabId, () => view.webContents.capturePage()).catch(() => null)
          if (image && !image.isEmpty()) jpeg = image.toJPEG(80)
        }
      }
      if (!jpeg) jpeg = await keepAwake(tabId, () => actions.screenshot(tab.page, options))
      return { tab: registry.describe(tab), jpeg: jpeg.toString('base64') }
    },
    click: ({ tabId, ...params }) => act(tabId, (tab, cursor) => actions.click(tab.page, params, cursor)),
    type: ({ tabId, ...params }) => act(tabId, (tab, cursor) => actions.type(tab.page, params, cursor)),
    press: ({ tabId, ...params }) => act(tabId, (tab) => actions.press(tab.page, params)),
    hover: ({ tabId, ...params }) => act(tabId, (tab, cursor) => actions.hover(tab.page, params, cursor)),
    scroll: ({ tabId, ...params }) => act(tabId, (tab, cursor) => actions.scroll(tab.page, params, cursor)),
    select: ({ tabId, ...params }) => act(tabId, (tab, cursor) => actions.select(tab.page, params, cursor)),
    wait: ({ tabId, ...params }) => act(tabId, (tab) => actions.wait(tab.page, params)),
    drag: ({ tabId, ...params }) => act(tabId, (tab, cursor) => actions.drag(tab.page, params, cursor)),
    evaluate: ({ tabId, script }) => keepAwake(tabId, async () => {
      const tab = registry.get(tabId)
      registry.touch(tab)
      agentActing.add(tabId)
      try {
        const value = await actions.evaluate(tab.page, { script })
        await actions.settle(tab.page)
        return { tab: registry.describe(tab), snapshot: await actions.snapshot(tab.page), value }
      } finally {
        agentActing.delete(tabId)
      }
    }),
    upload: ({ tabId, ...params }) => act(tabId, (tab, cursor) => actions.upload(tab.page, params, cursor)),
    'downloads.list': () => downloads.list(),
    'downloads.action': async ({ id, action }) => {
      if (action === 'cancel') downloads.cancel(id)
      else {
        const file = await downloads.completedPath(id)
        if (action === 'reveal') shell.showItemInFolder(file)
        else { const error = await shell.openPath(file); if (error) throw new HostError('browser-download-open-failed', error) }
      }
      return { ok: true }
    },
    console: async ({ tabId, sinceNavigation, requestId }) => {
      const tab = registry.get(tabId)
      return { ...registry.console(tab, sinceNavigation ?? false), network: tab.network.list(), ...(requestId ? { request: await tab.network.detail(requestId) } : {}) }
    },
    'mock.rules': ({ tabId }) => {
      registry.get(tabId)
      return { rules: [...(mockRules.get(tabId) ?? [])] }
    },
    'mock.add': ({ tabId, pattern, status, contentType, body }) => {
      const tab = registry.get(tabId)
      const rule: BrowserMockRule = { id: randomUUID(), tabId, pattern, status, contentType, body, enabled: true, hits: 0, createdAt: Date.now() }
      const rules = mockRules.get(tabId) ?? []
      rules.push(rule)
      mockRules.set(tabId, rules)
      installMockRoute(tab)
      return { rule }
    },
    'mock.set': ({ tabId, ruleId, enabled }) => {
      registry.get(tabId)
      const rule = (mockRules.get(tabId) ?? []).find((each) => each.id === ruleId)
      if (!rule) throw new HostError('browser-mock-rule-not-found', '规则不存在')
      rule.enabled = enabled
      return { rule }
    },
    'mock.clear': ({ tabId, ruleId }) => {
      registry.get(tabId)
      const rules = ruleId ? (mockRules.get(tabId) ?? []).filter((each) => each.id !== ruleId) : []
      mockRules.set(tabId, rules)
      return { rules: [...rules] }
    },
    'host.resolve': ({ checkId, allow }) => {
      gate.resolve(checkId, allow)
      return { ok: true }
    },
    shutdown: () => {
      void shutdown()
      return { ok: true }
    }
  })

  await mkdir(path.dirname(hostFile), { recursive: true, mode: 0o700 })
  await writePrivateJson(hostFile, { port: server.port, token: server.token, pid: process.pid, protocolVersion: BROWSER_HOST_PROTOCOL_VERSION })

  return {
    server,
    viewOf: (tabId) => views.get(tabId) ?? null,
    viewportOf: (tabId) => {
      try {
        return registry.get(tabId).viewport
      } catch {
        return null
      }
    },
    shutdown
  }
}
