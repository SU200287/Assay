import { randomUUID } from 'node:crypto'
import { isLocalHost, type BrowserDownload, type BrowserMockRule, type BrowserNavigationOutcome, type ComputerSnapshotResult } from '@antumi/protocol'
import { BROWSER_HOST_PROTOCOL_VERSION, type BrowserHostEndpoint, type BrowserHostEvent, type BrowserHostMethod, type BrowserHostParams, type BrowserHostResult, type HostTab } from '@antumi/protocol/node'
import type { HostLink } from './browser-host-client'
import { pngBytes } from './image-fixtures'
import { Rejection } from './rejection'

type Check = { checkId: string; tabId: string; resolve: (allow: boolean) => void }

function fakeComputerWindow() {
  return { id: 7, index: 0, title: 'Untitled - Notepad', x: 0, y: 0, width: 800, height: 600, isMinimized: false, isOffscreen: false, screenIndex: 0 }
}

function fakeComputerSnapshot(app: string, windowId: number, noScreenshot: boolean): ComputerSnapshotResult {
  const appInfo = { name: app, bundleId: app, pid: 42 }
  const treeText = `App=${app} (pid 42)\nWindow: "Untitled - Notepad", App: ${app}.\n\n0 document "Text editor"\n1 edit "Text editor"\n2 button "保存"`
  return {
    snapshot: {
      id: 'fake-snapshot',
      app: appInfo,
      window: { ...fakeComputerWindow(), id: windowId },
      coordinateSpace: 'window',
      treeText,
      elementCount: 3,
      elements: [
        { index: 0, role: 'document', name: 'Text editor', value: null, automationId: null, controlType: 'DocumentControl', className: null, isDisabled: false, isSelected: false, frame: null, actions: [] },
        { index: 1, role: 'edit', name: 'Text editor', value: 'hello', automationId: '15', controlType: 'EditControl', className: 'Edit', isDisabled: false, isSelected: false, frame: null, actions: [] },
        { index: 2, role: 'button', name: '保存', value: null, automationId: '1', controlType: 'ButtonControl', className: 'Button', isDisabled: false, isSelected: false, frame: null, actions: ['Invoke'] }
      ],
      focusedElementId: 1,
      disabledElementIndexes: []
    },
    screenshot: noScreenshot ? null : { data: Buffer.from(pngBytes(16, 9)).toString('base64'), format: 'png', width: 16, height: 9, scale: 1 },
    screenshotStatus: noScreenshot ? { state: 'skipped', reason: 'no_screenshot_flag' } : { state: 'captured' }
  }
}

// For tests: a browser host in memory. Tabs open and navigate at once; a site outside local
// development raises a hostCheck and waits for host.resolve, as the real gate does.
export function fakeBrowserHost() {
  const tabs = new Map<string, HostTab>()
  const downloads: BrowserDownload[] = []
  const checks: Check[] = []
  // 测试宿主也按标签页保存 mock 规则，让面板的增删改查有可观察的结果。
  const mockRules = new Map<string, BrowserMockRule[]>()
  const calls: Array<{ method: string; params: unknown }> = []
  const eventListeners = new Set<(event: BrowserHostEvent) => void>()
  const closeListeners = new Set<() => void>()
  let closed = false
  let resumeProbe = false

  const emit = (event: BrowserHostEvent) => eventListeners.forEach((listener) => listener(event))
  const tabsEvent = () => emit({ event: 'tabs', tabs: [...tabs.values()] })
  const tab = (tabId: string): HostTab => {
    const found = tabs.get(tabId)
    if (!found) throw new Rejection('browser-tab-not-found', '标签页不存在')
    return found
  }
  const activate = (tabId: string) => {
    const current = tab(tabId)
    for (const each of tabs.values()) if (each.conversationId === current.conversationId) each.active = each.id === tabId
  }
  // Waits for core's answer when the host is outside local development.
  const gate = (tabId: string, url: string): Promise<BrowserNavigationOutcome> => {
    const host = new URL(url).hostname
    const current = tab(tabId)
    if (isLocalHost(host) || current.conversationId === null) return Promise.resolve('done')
    return new Promise((resolve) => {
      const checkId = randomUUID()
      checks.push({ checkId, tabId, resolve: (allow) => resolve(allow ? 'done' : 'denied') })
      emit({ event: 'hostCheck', checkId, tabId, conversationId: current.conversationId, host, url })
    })
  }
  const navigate = async (tabId: string, url: string) => {
    const current = tab(tabId)
    current.loading = true
    tabsEvent()
    const outcome = await gate(tabId, url)
    current.loading = false
    if (outcome === 'done') {
      current.url = url
      current.title = `Title of ${new URL(url).hostname}`
    }
    tabsEvent()
    return { tab: current, outcome, snapshot: outcome === 'done' ? `- heading "${current.title}" [ref=e1]` : null }
  }

  const handlers: { [M in BrowserHostMethod]: (params: BrowserHostParams<M>) => Promise<BrowserHostResult<M>> | BrowserHostResult<M> } = {
    'plugin.session': () => ({ connected: false }),
    status: () => ({ state: 'ready', running: true }),
    'tabs.list': () => ({ tabs: [...tabs.values()] }),
    'tabs.open': async ({ conversationId, url, viewport }) => {
      const opened: HostTab = { id: randomUUID(), conversationId: conversationId ?? null, userOwned: !conversationId, url: 'about:blank', title: '', loading: false, active: true, viewport: viewport ?? null, createdAt: Date.now() }
      tabs.set(opened.id, opened)
      activate(opened.id)
      tabsEvent()
      return url ? navigate(opened.id, url) : { tab: opened, outcome: 'done', snapshot: null }
    },
    'tabs.close': ({ tabId }) => {
      tab(tabId)
      tabs.delete(tabId)
      tabsEvent()
      return { ok: true }
    },
    'tabs.closeAll': ({ conversationId }) => {
      for (const each of [...tabs.values()]) if (each.conversationId === conversationId) { if (each.userOwned) each.conversationId = null; else tabs.delete(each.id) }
      tabsEvent()
      return { ok: true }
    },
    'tabs.share': ({ tabId, conversationId }) => {
      const current = tab(tabId)
      if (!current.userOwned) throw new Rejection('browser-tab-owned')
      current.conversationId = conversationId
      tabsEvent()
      return current
    },
    capture: ({ tabId, mode }) => ({ url: tab(tabId).url, title: tab(tabId).title, text: mode === 'selection' ? 'selected text' : '', selector: null, html: '', styles: {}, ...(mode === 'selection' ? {} : { jpeg: Buffer.from(pngBytes(16, 9)).toString('base64') }) }),
    'capture.cancel': () => ({ ok: true }),
    devtools: ({ tabId }) => { const current = tab(tabId); current.debugging = !current.debugging; tabsEvent(); return { ok: true } },
    navigate: ({ tabId, to, viewport }) => {
      activate(tabId)
      if (viewport !== undefined) tab(tabId).viewport = viewport
      return 'url' in to ? navigate(tabId, to.url) : { tab: tab(tabId), outcome: 'done', snapshot: `after ${to.history}` }
    },
    viewport: ({ tabId, viewport }) => {
      tab(tabId).viewport = viewport
      tabsEvent()
      return { ok: true }
    },
    resumeProbe: () => ({ matched: resumeProbe }),
    snapshot: ({ tabId }) => ({ tab: tab(tabId), snapshot: `- heading "${tab(tabId).title}" [ref=e1]` }),
    screenshot: ({ tabId }) => ({ tab: tab(tabId), jpeg: Buffer.from(pngBytes(16, 9)).toString('base64') }),
    'app.snapshot': () => ({ text: '- [0] button "设置" @ (10,10) 80x24', elements: [{ index: 0, role: 'button', name: '设置', x: 10, y: 10, width: 80, height: 24 }] }),
    'app.screenshot': () => ({ jpeg: Buffer.from(pngBytes(16, 9)).toString('base64') }),
    'app.click': () => ({ ok: true }),
    'app.drag': () => ({ ok: true }),
    'app.type': () => ({ ok: true }),
    'app.key': () => ({ ok: true }),
    'app.command': () => ({ ok: true }),
    'computer.capabilities': () => ({
      available: true,
      platform: 'win32',
      provider: 'assay-computer-use-windows',
      providerVersion: '1.0.0',
      protocolVersion: 1,
      permissions: { accessibility: null, screenRecording: null },
      supports: {
        apps: { list: true, bundleIds: true, pids: true, launch: true },
        windows: { list: true, targetById: true, targetByIndex: true, focus: false, moveResize: false },
        observation: { screenshot: true, annotatedScreenshot: false, elementFrames: true, ocr: false, disabledState: true },
        actions: { click: true, typeText: true, typeTextElement: true, pressKey: true, hotkey: true, pasteText: true, scroll: true, drag: true, setValue: true, performAction: true },
        surfaces: { menus: false, dialogs: false, dock: false, menubar: false },
        input: { background: true }
      }
    }),
    'computer.permissions': () => ({ platform: 'win32', accessibility: null, screenRecording: null, note: '测试宿主' }),
    'computer.apps': () => ({ apps: [{ name: 'notepad', bundleId: 'notepad', pid: 42 }] }),
    'computer.windows': ({ app }) => ({ app: { name: app, bundleId: app, pid: 42 }, windows: [fakeComputerWindow()] }),
    'computer.launch': ({ app }) => ({ app: { name: app, bundleId: app, pid: 42 }, launched: true, delivery: 'background' }),
    'computer.snapshot': ({ app, windowId, noScreenshot }) => fakeComputerSnapshot(app, windowId ?? 7, noScreenshot === true),
    'computer.action': ({ app, windowId, noScreenshot }) => ({ ...fakeComputerSnapshot(app, windowId ?? 7, noScreenshot !== false), action: { path: 'accessibility', actionName: 'Invoke', fallbackReason: null, delivery: 'background' } }),
    click: ({ tabId, ref }) => ({ tab: tab(tabId), snapshot: `clicked ${ref}` }),
    type: ({ tabId, ref, text }) => ({ tab: tab(tabId), snapshot: `typed ${text} into ${ref}` }),
    press: ({ tabId, key }) => ({ tab: tab(tabId), snapshot: `pressed ${key}` }),
    hover: ({ tabId, ref }) => ({ tab: tab(tabId), snapshot: `hovered ${ref}` }),
    scroll: ({ tabId, direction }) => ({ tab: tab(tabId), snapshot: `scrolled ${direction}` }),
    select: ({ tabId, values }) => ({ tab: tab(tabId), snapshot: `selected ${values.join(',')}` }),
    wait: ({ tabId }) => ({ tab: tab(tabId), snapshot: 'waited' }),
    drag: ({ tabId, fromRef, toRef }) => ({ tab: tab(tabId), snapshot: `dragged ${fromRef} to ${toRef}` }),
    evaluate: ({ tabId }) => ({ tab: tab(tabId), snapshot: 'evaluated', value: 'ok' }),
    upload: ({ tabId, ref, files }) => ({ tab: tab(tabId), snapshot: `uploaded ${files.map((file) => file.name).join(',')} into ${ref}` }),
    'downloads.list': () => downloads,
    'downloads.action': () => ({ ok: true }),
    console: () => ({ messages: [{ level: 'log', text: 'hello', at: 1 }], errors: [], failedRequests: [] }),
    'mock.rules': ({ tabId }) => {
      tab(tabId)
      return { rules: [...(mockRules.get(tabId) ?? [])] }
    },
    'mock.add': ({ tabId, pattern, status, contentType, body }) => {
      tab(tabId)
      const rule: BrowserMockRule = { id: randomUUID(), tabId, pattern, status, contentType, body, enabled: true, hits: 0, createdAt: Date.now() }
      const rules = mockRules.get(tabId) ?? []
      rules.push(rule)
      mockRules.set(tabId, rules)
      return { rule }
    },
    'mock.set': ({ tabId, ruleId, enabled }) => {
      tab(tabId)
      const rule = (mockRules.get(tabId) ?? []).find((each) => each.id === ruleId)
      if (!rule) throw new Rejection('browser-mock-rule-not-found', '规则不存在')
      rule.enabled = enabled
      return { rule }
    },
    'mock.clear': ({ tabId, ruleId }) => {
      tab(tabId)
      const rules = ruleId ? (mockRules.get(tabId) ?? []).filter((each) => each.id !== ruleId) : []
      mockRules.set(tabId, rules)
      return { rules: [...rules] }
    },
    'host.resolve': ({ checkId, allow }) => {
      const index = checks.findIndex((check) => check.checkId === checkId)
      if (index >= 0) checks.splice(index, 1)[0]?.resolve(allow)
      return { ok: true }
    },
    shutdown: () => ({ ok: true })
  }

  const link: HostLink = {
    async request(method, params) {
      if (closed) throw new Rejection('browser-unavailable', '浏览器没有运行')
      calls.push({ method, params })
      const handler = handlers[method]
      return handler(params)
    },
    onEvent: (listener) => {
      eventListeners.add(listener)
      return () => eventListeners.delete(listener)
    },
    onClose: (listener) => {
      closeListeners.add(listener)
      return () => closeListeners.delete(listener)
    },
    close: () => {
      closed = true
    }
  }

  return {
    link,
    tabs,
    downloads,
    checks,
    calls,
    emit,
    setResumeProbe: (value: boolean) => { resumeProbe = value },
    // What the app writes to the host file while it is up.
    endpoint: (pid = 1): BrowserHostEndpoint => ({ port: 1, token: 't', pid, protocolVersion: BROWSER_HOST_PROTOCOL_VERSION }),
    connect: async (_endpoint?: BrowserHostEndpoint) => link,
    // The app went away: what core sees when the socket drops.
    drop: () => {
      closed = true
      closeListeners.forEach((listener) => listener())
    }
  }
}
