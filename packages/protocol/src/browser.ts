import { z } from 'zod'
import { ChatImage } from './chat'

// The browser Antumi hosts for its chat agents: the app's own Chromium, tabs tagged by the
// conversation they belong to. A tab is laid out at the browser panel's size, so what the agent
// screenshots is what the user sees; this is the size of one no panel has shown yet.
export const BROWSER_VIEWPORT = { width: 1280, height: 800 } as const

// A page size asked for over the panel's: the agent's for a narrow layout, the user's from the
// panel's presets. null returns the tab to the panel's size.
export const BrowserViewport = z.object({ width: z.number().int().min(320).max(3840), height: z.number().int().min(240).max(2160) })
export type BrowserViewport = z.infer<typeof BrowserViewport>

export const BrowserTabId = z.string().uuid()

// A step only the user can complete: a credential, a one-time code, a business identifier the
// agent cannot know, a confirmation, payment or consent. The agent keeps the tab, pauses its turn
// and gets it back when the resume condition holds (or the user presses 完成).
export const BROWSER_HANDOFF_REASONS = ['credentials', 'otp', 'captcha', 'input', 'confirmation', 'payment', 'consent', 'other'] as const
export const BrowserHandoffReason = z.enum(BROWSER_HANDOFF_REASONS)
export type BrowserHandoffReason = z.infer<typeof BrowserHandoffReason>

export const BrowserHandoffState = z.enum(['requested', 'user-driving', 'detected', 'resuming', 'done', 'cancelled'])
export type BrowserHandoffState = z.infer<typeof BrowserHandoffState>

// What makes the tab the agent's again. fieldFilled is a CSS selector whose value must be non-empty;
// the others are matched against the page as it stands. Empty means only the user's 完成,继续 resumes.
export const BrowserHandoffResume = z.object({
  fieldFilled: z.string().trim().min(1).max(1000).optional(),
  urlIncludes: z.string().trim().min(1).max(2000).optional(),
  selector: z.string().trim().min(1).max(1000).optional(),
  selectorGone: z.string().trim().min(1).max(1000).optional(),
  text: z.string().trim().min(1).max(500).optional(),
  cookie: z.string().trim().min(1).max(200).optional()
})
export type BrowserHandoffResume = z.infer<typeof BrowserHandoffResume>

export const BrowserHandoff = z.object({
  id: z.string().uuid(),
  tabId: BrowserTabId,
  state: BrowserHandoffState,
  reason: BrowserHandoffReason,
  message: z.string().max(2000).nullable(),
  // What to fill, for the user; never the value itself.
  target: z.object({ description: z.string().max(500), selector: z.string().max(1000).optional() }).nullable(),
  requestedAt: z.number(),
  resumeWhen: BrowserHandoffResume.nullable(),
  resumedAt: z.number().nullable()
})
export type BrowserHandoff = z.infer<typeof BrowserHandoff>

export const BrowserTab = z.object({
  id: BrowserTabId,
  // Whose tab it is: a conversation's, for its agent to drive, or null for one the user opened
  // themselves in the browser panel, which no agent sees.
  conversationId: z.string().uuid().nullable(),
  // A user's tab can be lent to one conversation, and returned without closing its page.
  userOwned: z.boolean().optional(),
  debugging: z.boolean().optional(),
  url: z.string().max(4096),
  title: z.string().max(500),
  loading: z.boolean(),
  // The conversation's tab its tools act on when they name none: the one last used.
  active: z.boolean(),
  // The user is acting in the live view; the agent's calls on the tab are refused meanwhile.
  userDriving: z.boolean().default(false),
  // One of the agent's calls is under way on the tab.
  agentActing: z.boolean().default(false),
  // The size the tab is held at, or null while it follows the panel.
  viewport: BrowserViewport.nullable().default(null),
  // Set while the agent waits for the user to fill or confirm something; older cores omit it.
  handoff: BrowserHandoff.nullable().optional(),
  createdAt: z.number()
})
export type BrowserTab = z.infer<typeof BrowserTab>

export const BrowserDownload = z.object({
  id: z.string().uuid(), tabId: BrowserTabId, conversationId: z.string().uuid().nullable(),
  url: z.string(), filename: z.string(), path: z.string(),
  receivedBytes: z.number().nonnegative(), totalBytes: z.number().nonnegative(),
  state: z.enum(['progressing', 'completed', 'cancelled', 'interrupted']), paused: z.boolean(),
  startedAt: z.number(), finishedAt: z.number().nullable()
})
export type BrowserDownload = z.infer<typeof BrowserDownload>
export const BrowserDownloadAction = z.enum(['cancel', 'open', 'reveal'])

export const MAX_BROWSER_UPLOAD_BYTES = 20 * 1024 * 1024

// app-closed: the desktop app, which runs the browser, is not up · starting: core is connecting
// to it · ready: tabs can be opened · error: the last attempt failed (message says how).
// running: core is connected to the app's browser host.
export const BrowserStatus = z.object({
  state: z.enum(['app-closed', 'starting', 'ready', 'error']),
  message: z.string().max(2000).optional(),
  running: z.boolean()
})
export type BrowserStatus = z.infer<typeof BrowserStatus>

// An element reference from an AI-mode aria snapshot ([ref=e12]); stale once the page changes.
// After the tab's main frame has navigated, Playwright numbers the document it is on (f1e12),
// so a ref from the page before cannot be taken for one on this page.
export const SnapshotRef = z.string().regex(/^(?:f\d+)?e\d+$/)
export const BrowserUploadOptions = z.object({ ref: SnapshotRef, files: z.array(z.string().min(1).max(32768)).min(1).max(10) })

export const BrowserUrl = z.string().trim().min(1).max(4096)
// Where a navigation goes: a URL, or a step through the tab's own history.
export const BrowserNavigateTo = z.union([
  z.object({ url: BrowserUrl }),
  z.object({ history: z.enum(['back', 'forward', 'reload']) })
])
export type BrowserNavigateTo = z.infer<typeof BrowserNavigateTo>

// Parameters of the actions an agent takes on a tab, shared by core's RPC and the host's wire.
export const browserActions = {
  click: z.object({
    ref: SnapshotRef,
    button: z.enum(['left', 'right', 'middle']).optional(),
    double: z.boolean().optional(),
    modifiers: z.array(z.enum(['Alt', 'Control', 'Meta', 'Shift'])).max(4).optional()
  }),
  // submit presses Enter after the text; replace clears the field first.
  type: z.object({ ref: SnapshotRef, text: z.string().max(10_000), submit: z.boolean().optional(), replace: z.boolean().optional() }),
  press: z.object({ key: z.string().min(1).max(40) }),
  hover: z.object({ ref: SnapshotRef }),
  // Scrolls the element under ref, or the page; amount in wheel ticks of roughly a hundred pixels.
  scroll: z.object({ ref: SnapshotRef.optional(), direction: z.enum(['up', 'down', 'left', 'right']), amount: z.number().int().min(1).max(20).optional() }),
  select: z.object({ ref: SnapshotRef, values: z.array(z.string().max(500)).min(1).max(50) }),
  // Waits for text to appear, for text to go, or for a number of seconds.
  wait: z.object({ text: z.string().max(500).optional(), textGone: z.string().max(500).optional(), seconds: z.number().min(0).max(30).optional() }),
  // Drags one snapshot element onto another (sorting, sliders, canvas handles).
  drag: z.object({ fromRef: SnapshotRef, toRef: SnapshotRef }),
  // Runs a script in the page and returns its JSON value; for SPA state the tree does not expose.
  evaluate: z.object({ script: z.string().min(1).max(20_000) })
} as const
export type BrowserActionName = keyof typeof browserActions

export const BrowserScreenshotOptions = z.object({ fullPage: z.boolean().optional(), ref: SnapshotRef.optional() })

// What a navigation came to: done · awaiting-host: the user has been asked about the site and
// has not answered yet, so the agent should try again once they have · denied: they refused.
export const BrowserNavigationOutcome = z.enum(['done', 'awaiting-host', 'denied'])
export type BrowserNavigationOutcome = z.infer<typeof BrowserNavigationOutcome>
export const BrowserNavigation = z.object({ tab: BrowserTab, outcome: BrowserNavigationOutcome, snapshot: z.string().nullable() })
export type BrowserNavigation = z.infer<typeof BrowserNavigation>

// An action's result: the tab as it stands and a fresh snapshot of the page.
export const BrowserAction = z.object({ tab: BrowserTab, snapshot: z.string() })
export type BrowserAction = z.infer<typeof BrowserAction>

export const BrowserSnapshot = z.object({ tab: BrowserTab, snapshot: z.string() })
export const BrowserScreenshot = z.object({ tab: BrowserTab, image: ChatImage })
export type BrowserScreenshot = z.infer<typeof BrowserScreenshot>

// The app's own window, for an agent that drives its UI. An element is where a click lands, in
// the CSS pixels of the window's page, and its index is the one the snapshot's text names.
export const AppElement = z.object({
  index: z.number().int().nonnegative(),
  role: z.string().max(100),
  name: z.string().max(500),
  x: z.number(),
  y: z.number(),
  width: z.number(),
  height: z.number()
})
export type AppElement = z.infer<typeof AppElement>

export const AppSnapshot = z.object({ text: z.string(), elements: z.array(AppElement) })
export type AppSnapshot = z.infer<typeof AppSnapshot>

// The right panel's tabs, and the semantic actions an agent may ask the app to take.
export const APP_DOCK_TABS = ['turn', 'trace', 'explorer', 'files', 'git', 'check', 'terminal', 'browser', 'agents', 'accept'] as const
export const AppDockTab = z.enum(APP_DOCK_TABS)
export type AppDockTab = z.infer<typeof AppDockTab>

export const APP_COMMANDS = ['setDockWidth', 'openSettings', 'newChat', 'selectConversation', 'openDockTab'] as const
export const AppCommandName = z.enum(APP_COMMANDS)
export type AppCommandName = z.infer<typeof AppCommandName>

export const AppCommand = z.object({
  command: AppCommandName,
  width: z.number().finite().optional(),
  conversationId: z.string().uuid().optional(),
  tab: AppDockTab.optional()
})
export type AppCommand = z.infer<typeof AppCommand>

export const BrowserConsole = z.object({
  messages: z.array(z.object({ level: z.string().max(20), text: z.string().max(4000), at: z.number() })),
  errors: z.array(z.string().max(4000)),
  failedRequests: z.array(z.object({ method: z.string().max(10), url: z.string().max(4096), failure: z.string().max(500) })),
  network: z.array(z.object({
    id: z.string().max(80), method: z.string().max(20), url: z.string().max(4096), resourceType: z.string().max(50),
    status: z.number().nullable(), statusText: z.string().max(200), startedAt: z.number(), durationMs: z.number().nullable(), failure: z.string().max(500).nullable()
  })).optional(),
  request: z.object({
    id: z.string().max(80), requestHeaders: z.record(z.string(), z.string()), requestBody: z.string().max(8192).nullable(),
    responseHeaders: z.record(z.string(), z.string()), responseBody: z.string().max(16384).nullable(), bodyNote: z.enum(['unavailable', 'binary', 'large', 'pending', 'truncated']).nullable()
  }).optional()
})
export type BrowserConsole = z.infer<typeof BrowserConsole>
export type BrowserNetworkRequest = NonNullable<BrowserConsole['network']>[number]
export type BrowserNetworkDetail = NonNullable<BrowserConsole['request']>

// 网络 mock：用户在浏览器面板为某个标签页添加的规则，命中后由宿主的 Playwright 直接返回
// 指定响应。规则只保存在宿主内存、只对所属标签页生效，关闭标签页即释放，不写入站点或磁盘。
export const MAX_BROWSER_MOCK_BODY_CHARS = 200_000
export const BrowserMockRuleInput = z.object({
  // URL 子串；含 * 或 ? 时按整段通配符匹配（见 browserMockMatches）。
  pattern: z.string().trim().min(1).max(2000),
  // 返回的 HTTP 状态码与 Content-Type。
  status: z.number().int().min(100).max(599),
  contentType: z.string().trim().min(1).max(200),
  // 返回的响应体，按 UTF-8 文本处理。
  body: z.string().max(MAX_BROWSER_MOCK_BODY_CHARS)
})
export type BrowserMockRuleInput = z.infer<typeof BrowserMockRuleInput>

export const BrowserMockRule = BrowserMockRuleInput.extend({
  id: z.string().uuid(),
  tabId: BrowserTabId,
  // 关闭的规则保留在列表里但不参与匹配。
  enabled: z.boolean(),
  // 命中次数，方便在面板里确认规则确实生效。
  hits: z.number().int().nonnegative(),
  createdAt: z.number()
})
export type BrowserMockRule = z.infer<typeof BrowserMockRule>

// 规则匹配：不含通配符时按子串，含 * 或 ? 时按整段 glob。宿主执行与界面标记共用同一判断，
// 避免两边对「命中」的理解不一致。
export function browserMockMatches(pattern: string, url: string): boolean {
  const text = pattern.trim()
  if (!text) return false
  if (!/[*?]/.test(text)) return url.includes(text)
  let source = ''
  for (const char of text) {
    if (char === '*') source += '.*'
    else if (char === '?') source += '.'
    else source += char.replace(/[.+^${}()|[\]\\]/g, '\\$&')
  }
  try {
    return new RegExp(`^${source}$`).test(url)
  } catch {
    return false
  }
}

export const BrowserCaptureMode = z.enum(['page', 'selection', 'element', 'region'])
export type BrowserCaptureMode = z.infer<typeof BrowserCaptureMode>
export const BrowserCaptureOptions = z.object({ mode: BrowserCaptureMode, accent: z.string().max(100).optional() })
export const BrowserPageContext = z.object({
  url: z.string().max(4096), title: z.string().max(500), text: z.string().max(16000),
  selector: z.string().max(2000).nullable(), html: z.string().max(16000), styles: z.record(z.string(), z.string()),
  // 页面标注里用户写的备注；普通的取元素/选区/取页面没有该字段。
  note: z.string().max(4000).optional(),
  image: ChatImage.optional()
})
export type BrowserPageContext = z.infer<typeof BrowserPageContext>

// How long a navigation to a site the user has not cleared waits for their answer before the
// agent is told to try again later. Under the agents' own tool timeouts.
export const BROWSER_HOST_DECISION_WAIT_MS = 25_000

// A bare host name goes to https, except what is plainly a local server. localhost:5173 reads as
// a scheme to a URL parser, so only the schemes a page can have count as one.
export function normalizeBrowserUrl(input: string): string {
  const text = input.trim()
  if (/^(https?|file|about|data|blob):/i.test(text)) return text
  return /^(localhost|127\.0\.0\.1|\[::1\]|0\.0\.0\.0)(:|\/|$)/i.test(text) ? `http://${text}` : `https://${text}`
}

// The web host a URL goes to, or null for anything that is not a web page (about:blank, data:).
export function browserHostOf(url: string): string | null {
  try {
    const parsed = new URL(normalizeBrowserUrl(url))
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.hostname : null
  } catch {
    return null
  }
}

// The model's view of a page, as the browser tools word it: where it is, which tab it is, and
// the snapshot. A client reads the head back with parseBrowserPage for the page's card.
export function describeBrowserPage(tab: Pick<BrowserTab, 'id' | 'url' | 'title'>, snapshot: string | null): string {
  const head = `${tab.title ? `${tab.title} — ` : ''}${tab.url}\n标签页 ${tab.id}`
  return snapshot ? `${head}\n\n${snapshot}` : head
}

const PAGE_HEAD = /^(?:(.*) — )?(\S+)\n标签页 ([0-9a-f-]{36})(?:\n|$)/
export function parseBrowserPage(text: string): Pick<BrowserTab, 'id' | 'url' | 'title'> | null {
  const match = PAGE_HEAD.exec(text)
  return match ? { title: match[1] ?? '', url: match[2] ?? '', id: match[3] ?? '' } : null
}

// What closing a tab tells the model; a client reads it back with parseClosedTab to mark its historical page closed.
export function describeClosedTab(id: string): string {
  return `已关闭标签页 ${id}`
}

const CLOSED_TAB = /^已关闭标签页 ([0-9a-f-]{36})$/
export function parseClosedTab(text: string): string | null {
  return CLOSED_TAB.exec(text)?.[1] ?? null
}

// Hosts the browser opens without asking: where a developer's own servers live. A rule on the
// name alone; a name that resolves to loopback is not local by it.
export function isLocalHost(hostname: string): boolean {
  const name = hostname.toLowerCase().replace(/^\[|\]$/g, '')
  if (name === 'localhost' || name === '127.0.0.1' || name === '::1' || name === '0.0.0.0') return true
  return name.endsWith('.localhost') || name.endsWith('.test')
}
