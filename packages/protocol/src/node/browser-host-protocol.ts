import { z } from 'zod'
import { AppCommand, AppSnapshot, browserActions, BrowserCaptureOptions, BrowserConsole, BrowserHandoffResume, BrowserMockRule, BrowserMockRuleInput, BrowserNavigateTo, BrowserNavigationOutcome, BrowserPageContext, BrowserScreenshotOptions, BrowserStatus, BrowserTab, BrowserTabId, BrowserUrl, BrowserViewport } from '../browser'
import { BrowserDownload, BrowserDownloadAction, MAX_BROWSER_UPLOAD_BYTES, SnapshotRef } from '../browser'
import { PluginBrowserRequest, PluginBrowserResult, PluginBrowserSite } from '../plugin-browser'
import { ComputerActionParams, ComputerActionResult, ComputerCapabilities, ComputerLaunchResult, ComputerListAppsResult, ComputerListWindowsResult, ComputerPermissions, ComputerSnapshotParams, ComputerSnapshotResult } from '../computer-use'

// JSON-RPC-shaped lines over a loopback WebSocket between core and the browser host, which the
// desktop app runs in its main process. The app writes where to connect to the host file
// (paths.browserHostFile, owner-only) while it is up, and removes it as it quits.
export const BROWSER_HOST_PROTOCOL_VERSION = 3

export const BrowserHostEndpoint = z.object({
  port: z.number().int(),
  token: z.string().min(1),
  pid: z.number().int(),
  protocolVersion: z.number().int()
})
export type BrowserHostEndpoint = z.infer<typeof BrowserHostEndpoint>

export function browserHostUrl(endpoint: Pick<BrowserHostEndpoint, 'port' | 'token'>): string {
  return `ws://127.0.0.1:${endpoint.port}/?token=${encodeURIComponent(endpoint.token)}`
}

const TabRef = z.object({ tabId: BrowserTabId })
const Ok = z.object({ ok: z.literal(true) })
// The host's own view of a tab: what the user does with it is core's to know.
export const HostTab = BrowserTab.omit({ userDriving: true, agentActing: true })
export type HostTab = z.infer<typeof HostTab>
// An action's result: the tab and a fresh AI-mode aria snapshot of the page.
const ActionResult = z.object({ tab: HostTab, snapshot: z.string() })
// A host the gate has not cleared holds the navigation until core answers (host.resolve).
const NavigationResult = z.object({ tab: HostTab, outcome: BrowserNavigationOutcome, snapshot: z.string().nullable() })

export const browserHostMethods = {
  'plugin.session': { params: z.object({ key: z.string().regex(/^[a-f0-9]{64}$/), site: PluginBrowserSite, request: PluginBrowserRequest }), result: PluginBrowserResult },
  status: { params: z.object({}), result: BrowserStatus },
  'tabs.list': { params: z.object({}), result: z.object({ tabs: z.array(HostTab) }) },
  // Without a conversation, the tab is the user's own. A viewport holds the tab at that size.
  'tabs.open': { params: z.object({ conversationId: z.string().uuid().optional(), url: BrowserUrl.optional(), viewport: BrowserViewport.nullable().optional() }), result: NavigationResult },
  'tabs.close': { params: TabRef, result: Ok },
  'tabs.closeAll': { params: z.object({ conversationId: z.string().uuid() }), result: Ok },
  'tabs.share': { params: TabRef.extend({ conversationId: z.string().uuid().nullable() }), result: HostTab },
  capture: { params: TabRef.extend(BrowserCaptureOptions.shape), result: BrowserPageContext.omit({ image: true }).extend({ jpeg: z.string().optional() }).nullable() },
  'capture.cancel': { params: TabRef, result: Ok },
  devtools: { params: TabRef, result: Ok },
  navigate: { params: TabRef.extend({ to: BrowserNavigateTo, viewport: BrowserViewport.nullable().optional() }), result: NavigationResult },
  // Holds the tab at a size, or lets it follow the panel again (null).
  viewport: { params: TabRef.extend({ viewport: BrowserViewport.nullable() }), result: Ok },
  snapshot: { params: TabRef, result: ActionResult },
  // Whether the page now satisfies a handoff's resume conditions: a field has a value, an element
  // appeared or went, text is visible, a cookie is set. All given conditions must hold.
  resumeProbe: { params: TabRef.extend(BrowserHandoffResume.omit({ urlIncludes: true }).shape), result: z.object({ matched: z.boolean() }) },
  // A JPEG of the viewport (or the page, or one element), base64; core reads its size as it stores it.
  screenshot: { params: TabRef.extend(BrowserScreenshotOptions.shape), result: z.object({ tab: HostTab, jpeg: z.string() }) },
  click: { params: TabRef.extend(browserActions.click.shape), result: ActionResult },
  type: { params: TabRef.extend(browserActions.type.shape), result: ActionResult },
  press: { params: TabRef.extend(browserActions.press.shape), result: ActionResult },
  hover: { params: TabRef.extend(browserActions.hover.shape), result: ActionResult },
  scroll: { params: TabRef.extend(browserActions.scroll.shape), result: ActionResult },
  select: { params: TabRef.extend(browserActions.select.shape), result: ActionResult },
  wait: { params: TabRef.extend(browserActions.wait.shape), result: ActionResult },
  drag: { params: TabRef.extend(browserActions.drag.shape), result: ActionResult },
  evaluate: { params: TabRef.extend(browserActions.evaluate.shape), result: ActionResult.extend({ value: z.unknown() }) },
  console: { params: TabRef.extend({ sinceNavigation: z.boolean().optional(), requestId: z.string().max(80).optional() }), result: BrowserConsole },
  // 调试用网络 mock：规则由宿主保存并在 Playwright 层执行，core 与界面只读写规则。
  'mock.rules': { params: TabRef, result: z.object({ rules: z.array(BrowserMockRule) }) },
  'mock.add': { params: TabRef.extend(BrowserMockRuleInput.shape), result: z.object({ rule: BrowserMockRule }) },
  'mock.set': { params: TabRef.extend({ ruleId: z.string().uuid(), enabled: z.boolean() }), result: z.object({ rule: BrowserMockRule }) },
  'mock.clear': { params: TabRef.extend({ ruleId: z.string().uuid().optional() }), result: z.object({ rules: z.array(BrowserMockRule) }) },
  upload: { params: TabRef.extend({ ref: SnapshotRef, files: z.array(z.object({ name: z.string().min(1).max(255).regex(/^[^/\\\x00]+$/), mimeType: z.string().min(1).max(200), data: z.string().max(Math.ceil(MAX_BROWSER_UPLOAD_BYTES / 3) * 4) })).min(1).max(10) }), result: ActionResult },
  'downloads.list': { params: z.object({}), result: z.array(BrowserDownload) },
  'downloads.action': { params: z.object({ id: z.string().uuid(), action: BrowserDownloadAction }), result: Ok },
  // The app's own window, driven by an agent: the semantic commands it can take, and the window
  // itself for what only a pointer or a key can reach. Coordinates are the page's CSS pixels.
  'app.snapshot': { params: z.object({}), result: AppSnapshot },
  'app.screenshot': { params: z.object({}), result: z.object({ jpeg: z.string() }) },
  'app.click': { params: z.object({ x: z.number(), y: z.number(), button: z.enum(['left', 'right', 'middle']).optional() }), result: Ok },
  'app.drag': { params: z.object({ fromX: z.number(), fromY: z.number(), toX: z.number(), toY: z.number() }), result: Ok },
  'app.type': { params: z.object({ text: z.string() }), result: Ok },
  'app.key': { params: z.object({ key: z.string().min(1).max(100) }), result: Ok },
  'app.command': { params: AppCommand, result: Ok },
  // OS-level computer use, run by the desktop app's Windows UI Automation sidecar. Core reaches it
  // over this same socket, so a headless core never imports Electron; without the app there is none.
  'computer.capabilities': { params: z.object({}), result: ComputerCapabilities },
  'computer.permissions': { params: z.object({ open: z.boolean().optional() }), result: ComputerPermissions },
  // allowedMonitors 由 core 按用户设置注入；桌面端只负责拒绝范围外的窗口。
  'computer.apps': { params: z.object({ allowedMonitors: z.array(z.string().trim().min(1).max(200)).max(16).optional() }), result: ComputerListAppsResult },
  'computer.windows': { params: z.object({ app: z.string().trim().min(1).max(500), allowedMonitors: z.array(z.string().trim().min(1).max(200)).max(16).optional() }), result: ComputerListWindowsResult },
  'computer.launch': { params: z.object({ app: z.string().trim().min(1).max(500), activate: z.boolean().optional() }), result: ComputerLaunchResult },
  'computer.snapshot': { params: ComputerSnapshotParams, result: ComputerSnapshotResult },
  'computer.action': { params: ComputerActionParams, result: ComputerActionResult },
  // Core's answer to a hostCheck event.
  'host.resolve': { params: z.object({ checkId: z.string(), allow: z.boolean() }), result: Ok },
  shutdown: { params: z.object({}), result: Ok }
} as const

export type BrowserHostMethod = keyof typeof browserHostMethods
export type BrowserHostParams<M extends BrowserHostMethod> = z.input<(typeof browserHostMethods)[M]['params']>
export type BrowserHostParsedParams<M extends BrowserHostMethod> = z.output<(typeof browserHostMethods)[M]['params']>
export type BrowserHostResult<M extends BrowserHostMethod> = z.output<(typeof browserHostMethods)[M]['result']>

// Same generic-index narrowing as rpcSchemas.
export const browserHostSchemas: {
  [M in BrowserHostMethod]: {
    params: z.ZodType<BrowserHostParsedParams<M>>
    result: z.ZodType<BrowserHostResult<M>>
  }
} = browserHostMethods

export function isBrowserHostMethod(name: string): name is BrowserHostMethod {
  return Object.hasOwn(browserHostMethods, name)
}

export const BrowserHostRequest = z.object({ id: z.number(), method: z.string(), params: z.unknown() })

export const BrowserHostEvent = z.discriminatedUnion('event', [
  z.object({ event: z.literal('downloads'), downloads: z.array(BrowserDownload) }),
  z.object({ event: z.literal('status'), status: BrowserStatus }),
  // Every tab the host has, after any change to one of them.
  z.object({ event: z.literal('tabs'), tabs: z.array(HostTab) }),
  // A top-level navigation to a host outside local development ones; held until host.resolve.
  z.object({ event: z.literal('hostCheck'), checkId: z.string(), tabId: BrowserTabId, conversationId: z.string().nullable(), host: z.string(), url: z.string() }),
  // The user clicked or typed in a tab's page themselves, so they have it for a while: a core that
  // does not know the event drops it.
  z.object({ event: z.literal('userInput'), tabId: BrowserTabId })
])
export type BrowserHostEvent = z.infer<typeof BrowserHostEvent>

// Error before result, for the same missing-key reason as RpcFrame.
export const BrowserHostInbound = z.union([
  BrowserHostEvent,
  z.object({ id: z.number(), error: z.object({ reason: z.string(), message: z.string() }) }),
  z.object({ id: z.number(), result: z.unknown() })
])
export type BrowserHostInbound = z.infer<typeof BrowserHostInbound>
