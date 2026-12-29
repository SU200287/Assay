import { readFile } from 'node:fs/promises'
import { z } from 'zod'
import {
  browserActions,
  browserToolName,
  BrowserUrl, BrowserViewport, BrowserUploadOptions,
  describeBrowserPage,
  describeClosedTab,
  RpcError,
  SnapshotRef,
  type BrowserAction,
  type BrowserConsole,
  type BrowserNavigation,
  type BrowserTab,
  type BrowserToolKind,
  type RpcConnection
} from '@antumi/protocol'
import type { AttachmentStore } from './attachment-store'

// What a browser tool gives the model: text, and for a screenshot the picture itself.
export type ToolOutcome = { text: string; isError?: boolean; image?: { data: string; mimeType: string } }

export type BrowserTools = {
  call(kind: BrowserToolKind, args: Record<string, unknown>): Promise<ToolOutcome>
}

const TabId = z.string().uuid().optional()
const History = z.enum(['back', 'forward', 'reload'])
const Viewport = BrowserViewport.optional()
const viewportProperty = {
  viewport: {
    type: 'object',
    properties: { width: { type: 'integer' }, height: { type: 'integer' } },
    required: ['width', 'height'],
    description: '页面尺寸（像素），默认跟随 Assay 的浏览器面板；要看手机布局时给 390×844 这类值，之后一直保持到再改'
  }
}

// Each tool's arguments; checked before anything is asked of core, so a mistake comes back as
// text the model can act on.
export const BROWSER_ARGUMENTS: Record<BrowserToolKind, z.ZodType<Record<string, unknown>>> = {
  navigate: z
    .object({ url: BrowserUrl.optional(), history: History.optional(), tabId: TabId, viewport: Viewport })
    .refine((args) => (args.url === undefined) !== (args.history === undefined), { message: 'url 和 history 二选一' }),
  snapshot: z.object({ tabId: TabId }),
  screenshot: z.object({ tabId: TabId, fullPage: z.boolean().optional(), ref: SnapshotRef.optional() }),
  click: browserActions.click.extend({ tabId: TabId }),
  type: browserActions.type.extend({ tabId: TabId }),
  press: browserActions.press.extend({ tabId: TabId }),
  hover: browserActions.hover.extend({ tabId: TabId }),
  scroll: browserActions.scroll.extend({ tabId: TabId }),
  select: browserActions.select.extend({ tabId: TabId }),
  drag: browserActions.drag.extend({ tabId: TabId }),
  evaluate: browserActions.evaluate.extend({ tabId: TabId }),
  upload: BrowserUploadOptions.extend({ tabId: TabId }),
  downloads: z.object({ tabId: TabId }),
  wait: browserActions.wait
    .extend({ tabId: TabId })
    .refine((args) => args.text !== undefined || args.textGone !== undefined || args.seconds !== undefined, { message: 'text、textGone、seconds 至少给一个' }),
  tabs: z.object({ action: z.enum(['list', 'new', 'switch', 'close']).default('list'), tabId: TabId, url: BrowserUrl.optional(), viewport: Viewport }),
  console: z.object({ tabId: TabId, sinceNavigation: z.boolean().optional(), requestId: z.string().max(80).optional() })
}

const tabIdProperty = { tabId: { type: 'string', description: '标签页 id，可选；不给就用当前标签页' } }
const refProperty = (what: string) => ({ ref: { type: 'string', description: `${what}在 browser_snapshot 里的 ref，如 e12 或 f1e12` } })

type ToolSpec = {
  name: string
  title: string
  description: string
  inputSchema: { type: 'object'; properties: Record<string, unknown>; required?: string[]; additionalProperties: false }
  annotations: { readOnlyHint: boolean; destructiveHint: boolean; idempotentHint: boolean; openWorldHint: boolean }
}

const readOnly = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const
const acts = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false } as const

// In the order the model should think of them: open, read, act, check.
export const BROWSER_TOOL_SPECS: ReadonlyArray<ToolSpec & { kind: BrowserToolKind }> = [
  {
    kind: 'navigate',
    name: browserToolName('navigate'),
    title: '打开页面',
    description:
      '在 Assay 托管的浏览器里打开一个 URL，或在当前标签页里后退、前进、刷新；返回页面的无障碍树快照。' +
      '验证功能时不要用它直达目标页或弹窗：直接地址会丢失父级菜单带入的数据、筛选条件和会话状态；' +
      '从项目入口用 browser_snapshot + browser_click 逐级进入。' +
      '本地开发地址（localhost、127.0.0.1、*.localhost、*.test）直接打开；第一次访问其他站点时会在对话里请用户确认，' +
      '返回「等待用户确认」时先停下，等用户同意后再调用一次。没有标签页时自动开一个。',
    inputSchema: {
      type: 'object',
      properties: {
        url: { type: 'string', description: '要打开的 URL；没写协议时本地地址用 http，其他用 https' },
        history: { type: 'string', enum: ['back', 'forward', 'reload'], description: '不打开新地址，而是在历史里移动' },
        ...viewportProperty,
        ...tabIdProperty
      },
      additionalProperties: false
    },
    // Not marked open-world although it is: Codex asks before every such call through a request
    // Antumi's chat does not answer, so the page would never open. The site gate in core is the
    // check that matters, the same for both agents.
    annotations: acts
  },
  {
    kind: 'snapshot',
    name: browserToolName('snapshot'),
    title: '读取页面快照',
    description:
      '读取当前标签页的无障碍树快照（YAML），每个可交互元素带一个 ref（如 e12，页面跳转过后形如 f1e12）。' +
      '点击、输入等工具都用这个 ref 指定元素；页面变化后要重新 snapshot，旧的 ref 会失效。比截图更省、更准，优先用它。',
    inputSchema: { type: 'object', properties: { ...tabIdProperty }, additionalProperties: false },
    annotations: readOnly
  },
  {
    kind: 'screenshot',
    name: browserToolName('screenshot'),
    title: '截图',
    description: '给当前标签页截一张图（JPEG）返回给你，同时显示在用户的对话里。要看布局、颜色、遮挡这类视觉问题时用；只是找元素请用 browser_snapshot。',
    inputSchema: {
      type: 'object',
      properties: {
        fullPage: { type: 'boolean', description: '整页截图（最高 4000 像素），默认只截视口' },
        ...refProperty('只截这一个元素：它'),
        ...tabIdProperty
      },
      additionalProperties: false
    },
    annotations: readOnly
  },
  {
    kind: 'click',
    name: browserToolName('click'),
    title: '点击',
    description: '点击快照里的一个元素，返回之后的页面快照。',
    inputSchema: {
      type: 'object',
      properties: {
        ...refProperty('要点的元素'),
        button: { type: 'string', enum: ['left', 'right', 'middle'] },
        double: { type: 'boolean', description: '双击' },
        modifiers: { type: 'array', items: { type: 'string', enum: ['Alt', 'Control', 'Meta', 'Shift'] } },
        ...tabIdProperty
      },
      required: ['ref'],
      additionalProperties: false
    },
    annotations: acts
  },
  {
    kind: 'type',
    name: browserToolName('type'),
    title: '输入文字',
    description: '在快照里的输入框、编辑区里输入文字，返回之后的页面快照。默认追加在已有内容后；replace 先清空；submit 输完按 Enter。',
    inputSchema: {
      type: 'object',
      properties: {
        ...refProperty('要输入的元素'),
        text: { type: 'string' },
        replace: { type: 'boolean', description: '先清空再输入' },
        submit: { type: 'boolean', description: '输完按 Enter' },
        ...tabIdProperty
      },
      required: ['ref', 'text'],
      additionalProperties: false
    },
    annotations: acts
  },
  {
    kind: 'press',
    name: browserToolName('press'),
    title: '按键',
    description: '在页面上按一个键，如 Enter、Escape、Tab、ArrowDown、Control+a。',
    inputSchema: { type: 'object', properties: { key: { type: 'string' }, ...tabIdProperty }, required: ['key'], additionalProperties: false },
    annotations: acts
  },
  {
    kind: 'hover',
    name: browserToolName('hover'),
    title: '悬停',
    description: '把鼠标移到快照里的一个元素上（展开菜单、显示提示），返回之后的页面快照。',
    inputSchema: { type: 'object', properties: { ...refProperty('元素'), ...tabIdProperty }, required: ['ref'], additionalProperties: false },
    annotations: acts
  },
  {
    kind: 'scroll',
    name: browserToolName('scroll'),
    title: '滚动',
    description: '滚动页面或快照里的一个可滚动元素，每格约 100 像素，默认 3 格。',
    inputSchema: {
      type: 'object',
      properties: {
        direction: { type: 'string', enum: ['up', 'down', 'left', 'right'] },
        amount: { type: 'integer', minimum: 1, maximum: 20 },
        ...refProperty('要滚动的元素（不给就滚整页）'),
        ...tabIdProperty
      },
      required: ['direction'],
      additionalProperties: false
    },
    annotations: readOnly
  },
  {
    kind: 'select',
    name: browserToolName('select'),
    title: '选择下拉项',
    description: '在快照里的 <select> 里选中一个或多个选项，按选项的 value 或显示文字。',
    inputSchema: {
      type: 'object',
      properties: { ...refProperty('下拉框'), values: { type: 'array', items: { type: 'string' }, minItems: 1 }, ...tabIdProperty },
      required: ['ref', 'values'],
      additionalProperties: false
    },
    annotations: acts
  },
  {
    kind: 'drag',
    name: browserToolName('drag'),
    title: '拖拽元素',
    description: '把一个快照元素拖到另一个快照元素上，用于排序、滑块、画布等没有可访问性动作的交互。',
    inputSchema: {
      type: 'object',
      properties: { fromRef: { type: 'string', description: '起点元素 ref' }, toRef: { type: 'string', description: '终点元素 ref' }, ...tabIdProperty },
      required: ['fromRef', 'toRef'],
      additionalProperties: false
    },
    annotations: acts
  },
  {
    kind: 'evaluate',
    name: browserToolName('evaluate'),
    title: '执行页面脚本',
    description: '在页面里执行一段 JavaScript 并返回 JSON 结果。只用于读取 SPA 状态或验证工具覆盖不到的交互；能点就用 browser_click。',
    inputSchema: {
      type: 'object',
      properties: { script: { type: 'string', description: '在页面上下文执行的表达式或脚本' }, ...tabIdProperty },
      required: ['script'],
      additionalProperties: false
    },
    annotations: acts
  },
  {
    kind: 'wait',
    name: browserToolName('wait'),
    title: '等待',
    description: '等页面上出现某段文字、某段文字消失，或者等几秒，再返回页面快照。',
    inputSchema: {
      type: 'object',
      properties: {
        text: { type: 'string', description: '等这段文字出现' },
        textGone: { type: 'string', description: '等这段文字消失' },
        seconds: { type: 'number', minimum: 0, maximum: 30 },
        ...tabIdProperty
      },
      additionalProperties: false
    },
    annotations: readOnly
  },
  {
    kind: 'tabs',
    name: browserToolName('tabs'),
    title: '标签页',
    description: '列出这个会话的标签页（list），新开一个（new，可带 url），切换当前标签页（switch），或关闭一个（close）。',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['list', 'new', 'switch', 'close'], description: '默认 list' },
        tabId: { type: 'string', description: 'switch、close 要操作的标签页' },
        url: { type: 'string', description: 'new 时打开的地址' },
        ...viewportProperty
      },
      additionalProperties: false
    },
    annotations: { ...acts, idempotentHint: true }
  },
  {
    kind: 'console',
    name: browserToolName('console'),
    title: '读取控制台',
    description: '读取 console、页面错误及 HTTP 网络请求（含 4xx/5xx）。可用 requestId 查看对应请求和响应详情。',
    inputSchema: {
      type: 'object',
      properties: { sinceNavigation: { type: 'boolean', description: '只看最后一次导航之后的控制台输出' }, requestId: { type: 'string', description: '网络列表返回的请求 ID，读取请求参数和响应详情' }, ...tabIdProperty },
      additionalProperties: false
    },
    annotations: readOnly
  },
  {
    kind: 'upload', name: browserToolName('upload'), title: '向网页上传文件',
    description: '把用户要求上传的本地文件选择到网页的文件输入框，或点击上传按钮后选择文件；网页可能自动发送所选文件。ref 来自最新快照。files 使用 core 所在机器的绝对路径，每次最多 10 个文件、总计 20 MiB；不支持目录。返回新的页面快照。',
    inputSchema: { type: 'object', properties: { ref: { type: 'string', description: '文件输入框或上传按钮的 ref' }, files: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 10, description: '要上传的本地文件绝对路径' }, ...tabIdProperty }, required: ['ref', 'files'], additionalProperties: false }, annotations: acts
  },
  {
    kind: 'downloads', name: browserToolName('downloads'), title: '查看下载文件',
    description: '列出这个会话在 Assay 浏览器中的下载，包含进度、状态和浏览器所在机器的保存路径。tabId 可筛选一个标签页；下载结束后仍可查看。',
    inputSchema: { type: 'object', properties: { ...tabIdProperty }, additionalProperties: false }, annotations: readOnly
  }
]

const describePage = describeBrowserPage

function navigationText(result: BrowserNavigation, host: string): ToolOutcome {
  switch (result.outcome) {
    case 'done':
      return { text: describePage(result.tab, result.snapshot) }
    case 'awaiting-host':
      return { text: `等待用户确认：已在对话里请用户允许访问 ${host}。先停下来告诉用户，等他们同意后再调用一次 browser_navigate。` }
    case 'denied':
      return { text: `用户拒绝了访问 ${host}。`, isError: true }
  }
}

function hostOf(url: string | undefined, tab: BrowserTab): string {
  try {
    return new URL(url ?? tab.url).hostname || tab.url
  } catch {
    return url ?? tab.url
  }
}

function consoleText(output: BrowserConsole): string {
  const messages = output.messages.map((entry) => `[${entry.level}] ${entry.text}`)
  const errors = output.errors.map((error) => `[error] ${error}`)
  const failed = output.failedRequests.map((request) => `[request] ${request.method} ${request.url} — ${request.failure}`)
  const network = (output.network ?? []).filter((request) => (request.status ?? 0) >= 400 || request.failure || ['xhr', 'fetch'].includes(request.resourceType)).slice(-30).map((request) => `[network ${request.id}] ${request.method} ${request.url.slice(0, 1000)} — ${request.status ?? request.failure ?? 'pending'} ${request.statusText}`)
  const detail = output.request ? ['[request details]', JSON.stringify(output.request, null, 2)] : []
  const lines = [...messages, ...errors, ...failed, ...network, ...detail]
  return lines.length ? lines.join('\n') : '（没有控制台输出、页面错误或失败的请求）'
}

// What core's refusals mean to the model, as something it can do about them.
function failureText(error: unknown): string {
  if (error instanceof RpcError && error.reason) {
    switch (error.reason) {
      case 'browser-app-closed':
        return '浏览器在 Assay 应用里运行，现在应用没有打开。请用户打开 Assay 应用后再试。'
      case 'browser-app-outdated':
        return `${error.message}。`
      case 'browser-tab-not-found':
        return '标签页不存在，先用 browser_tabs 看一下有哪些。'
      case 'browser-ref-not-found':
      case 'browser-element-blocked':
        return `${error.message}`
      case 'browser-user-driving':
        return '用户正在操作这个标签页，等一会儿再试，或者问用户是否可以继续。'
      case 'daemon-unavailable':
      case 'browser-unavailable':
      case 'browser-start-failed':
        return `浏览器现在用不了：${error.message}`
    }
  }
  return `浏览器操作失败：${error instanceof Error ? error.message : String(error)}`
}

const MIME: Record<string, string> = { jpg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp' }

// The tools over core's RPC, for one conversation. The process remembers which tab the agent
// last used; a tool without a tabId acts on it.
export function browserToolsOverCore(
  withCore: <T>(work: (rpc: RpcConnection) => Promise<T>) => Promise<T>,
  conversationId: string,
  attachments: Pick<AttachmentStore, 'pathOf'>
): BrowserTools {
  let currentTab: string | null = null

  async function tabFor(rpc: RpcConnection, tabId: unknown): Promise<string> {
    if (typeof tabId === 'string') {
      currentTab = tabId
      return tabId
    }
    const tabs = await rpc.call('browser.tabs', { conversationId })
    if (currentTab && tabs.some((tab) => tab.id === currentTab)) return currentTab
    const chosen = tabs.find((tab) => tab.active) ?? tabs.at(-1)
    if (!chosen) throw new RpcError('没有打开的标签页，先用 browser_navigate 打开一个页面', -32000, 'browser-no-tab')
    currentTab = chosen.id
    return chosen.id
  }

  // One action on a tab; its arguments passed BROWSER_ARGUMENTS already, and are read again
  // through the action's own shape so each call is typed on its own.
  function act(rpc: RpcConnection, kind: Exclude<BrowserToolKind, 'navigate' | 'snapshot' | 'screenshot' | 'tabs' | 'console' | 'downloads'>, tabId: string, rest: Record<string, unknown>): Promise<BrowserAction> {
    switch (kind) {
      case 'click':
        return rpc.call('browser.click', { conversationId, tabId, ...browserActions.click.parse(rest) })
      case 'upload':
        return rpc.call('browser.upload', { conversationId, tabId, ...BrowserUploadOptions.parse(rest) })
      case 'type':
        return rpc.call('browser.type', { conversationId, tabId, ...browserActions.type.parse(rest) })
      case 'press':
        return rpc.call('browser.press', { conversationId, tabId, ...browserActions.press.parse(rest) })
      case 'hover':
        return rpc.call('browser.hover', { conversationId, tabId, ...browserActions.hover.parse(rest) })
      case 'scroll':
        return rpc.call('browser.scroll', { conversationId, tabId, ...browserActions.scroll.parse(rest) })
      case 'select':
        return rpc.call('browser.select', { conversationId, tabId, ...browserActions.select.parse(rest) })
      case 'wait':
        return rpc.call('browser.wait', { conversationId, tabId, ...browserActions.wait.parse(rest) })
      case 'drag':
        return rpc.call('browser.drag', { conversationId, tabId, ...browserActions.drag.parse(rest) })
      case 'evaluate':
        return rpc.call('browser.evaluate', { conversationId, tabId, ...browserActions.evaluate.parse(rest) })
    }
  }

  async function run(kind: BrowserToolKind, args: Record<string, unknown>, rpc: RpcConnection): Promise<ToolOutcome> {
    const page = (result: { tab: BrowserTab; snapshot: string }) => ({ text: describePage(result.tab, result.snapshot) })
    switch (kind) {
      case 'navigate': {
        const { url, history, tabId } = args
        const tabs = typeof tabId === 'string' ? null : await rpc.call('browser.tabs', { conversationId })
        const viewport = Viewport.parse(args.viewport)
        if (tabs && tabs.length === 0 && typeof url === 'string') {
          const opened = await rpc.call('browser.open', { conversationId, url, ...(viewport ? { viewport } : {}) })
          currentTab = opened.tab.id
          return navigationText(opened, hostOf(url, opened.tab))
        }
        const id = await tabFor(rpc, tabId)
        const to = typeof url === 'string' ? { url } : { history: History.parse(history) }
        const result = await rpc.call('browser.navigate', { conversationId, tabId: id, to, ...(viewport ? { viewport } : {}) })
        return navigationText(result, hostOf(typeof url === 'string' ? url : undefined, result.tab))
      }
      case 'snapshot':
        return page(await rpc.call('browser.snapshot', { conversationId, tabId: await tabFor(rpc, args.tabId) }))
      case 'screenshot': {
        const { tabId, ...options } = args
        const shot = await rpc.call('browser.screenshot', { conversationId, tabId: await tabFor(rpc, tabId), ...options })
        const file = await attachments.pathOf(shot.image.id)
        const image = file ? { data: (await readFile(file)).toString('base64'), mimeType: MIME[shot.image.id.split('.').pop() ?? ''] ?? 'image/jpeg' } : undefined
        // The picture goes back as an image block, which the agent's driver shows like any tool's.
        return { text: `截图已保存，用户在对话里能看到这张图。\n${describePage(shot.tab, null)}`, ...(image ? { image } : {}) }
      }
      case 'click':
      case 'type':
      case 'press':
      case 'hover':
      case 'scroll':
      case 'select':
      case 'drag':
      case 'upload':
      case 'wait': {
        const { tabId, ...rest } = args
        const id = await tabFor(rpc, tabId)
        return page(await act(rpc, kind, id, rest))
      }
      case 'evaluate': {
        const { script } = browserActions.evaluate.parse(args)
        const id = await tabFor(rpc, args.tabId)
        const result = await rpc.call('browser.evaluate', { conversationId, tabId: id, script })
        let value: string
        try {
          value = JSON.stringify(result.value, null, 2)?.slice(0, 6000) ?? 'undefined'
        } catch {
          value = String(result.value)
        }
        return { text: `${describePage(result.tab, result.snapshot)}\n\n脚本返回：\n${value}` }
      }
      case 'tabs': {
        const { action, tabId, url } = args
        if (action === 'new') {
          const viewport = Viewport.parse(args.viewport)
          const opened = await rpc.call('browser.open', { conversationId, ...(typeof url === 'string' ? { url } : {}), ...(viewport ? { viewport } : {}) })
          currentTab = opened.tab.id
          return navigationText(opened, hostOf(typeof url === 'string' ? url : undefined, opened.tab))
        }
        const tabs = await rpc.call('browser.tabs', { conversationId })
        if (action === 'switch' || action === 'close') {
          const target = tabs.find((tab) => tab.id === tabId)
          if (!target) return { text: '标签页不存在，先用 browser_tabs 看一下有哪些。', isError: true }
          if (action === 'close') {
            await rpc.call('browser.close', { conversationId, tabId: target.id })
            if (currentTab === target.id) currentTab = null
            return { text: describeClosedTab(target.id) }
          }
          currentTab = target.id
          return { text: `当前标签页：${describePage(target, null)}` }
        }
        if (tabs.length === 0) return { text: '这个会话还没有打开标签页。' }
        return { text: tabs.map((tab) => `- ${tab.id}${tab.id === currentTab ? '（当前）' : ''} ${tab.title || '(无标题)'} ${tab.url}`).join('\n') }
      }
      case 'downloads': {
        const downloads = await rpc.call('browser.downloads', { conversationId, ...(typeof args.tabId === 'string' ? { tabId: args.tabId } : {}) })
        return { text: downloads.length ? JSON.stringify(downloads, null, 2) : '这个会话还没有下载文件。' }
      }
      case 'console': {
        const { tabId, sinceNavigation, requestId } = args
        const output = await rpc.call('browser.console', { conversationId, tabId: await tabFor(rpc, tabId), sinceNavigation: sinceNavigation === true, ...(typeof requestId === 'string' ? { requestId } : {}) })
        return { text: consoleText(output) }
      }
    }
  }

  return {
    call: (kind, args) =>
      withCore((rpc) => run(kind, args, rpc)).catch((error: unknown) => ({ text: failureText(error), isError: true }))
  }
}

// A standalone tool, outside the browser action kinds: asking the user to take the tab is not a
// page action, and the turn should stop after it rather than continue against a tab it no longer drives.
export const BROWSER_HANDOFF_SPEC = {
  name: 'browser_request_user',
  title: '请用户填写',
  description:
    '把一个只能由人完成的步骤交给用户：登录、验证码、密码、单据号等 Agent 不知道的值、支付或确认。' +
    '用户会在同一个浏览器标签页里直接填写；填写完成后核心会自动把手交还并继续你的回合。' +
    '只在你确实不知道这个值、或它是敏感信息时使用；你知道的普通值请自己用 browser_type 填入。调用后请结束当前回合，不要继续操作这个标签页。',
  inputSchema: {
    type: 'object',
    properties: {
      reason: {
        type: 'string',
        enum: ['credentials', 'otp', 'captcha', 'input', 'confirmation', 'payment', 'consent', 'other'],
        description: '为什么需要用户：登录、验证码、普通输入、确认等'
      },
      message: { type: 'string', description: '给用户看的一句话，说明要填什么' },
      target: {
        type: 'object',
        properties: {
          description: { type: 'string', description: '要填的字段，如「单据号」' },
          selector: { type: 'string', description: '可选：字段的 CSS selector，便于高亮' }
        },
        required: ['description'],
        additionalProperties: false
      },
      resumeWhen: {
        type: 'object',
        properties: {
          fieldFilled: { type: 'string', description: '这个 CSS selector 的字段非空时恢复' },
          urlIncludes: { type: 'string', description: 'URL 包含这段文字时恢复' },
          selector: { type: 'string', description: '完成后才会出现的元素' },
          selectorGone: { type: 'string', description: '填写前才有的元素，消失后恢复' },
          text: { type: 'string', description: '页面上出现这段确认文字时恢复' },
          cookie: { type: 'string', description: '出现这个 cookie 时恢复' }
        },
        additionalProperties: false
      },
      tabId: { type: 'string', description: '标签页 id，可选；不给就用当前标签页' }
    },
    required: ['reason'],
    additionalProperties: false
  },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false }
} as const

export const BROWSER_HANDOFF_ARGUMENTS = z.object({
  reason: z.enum(['credentials', 'otp', 'captcha', 'input', 'confirmation', 'payment', 'consent', 'other']),
  message: z.string().max(2000).optional(),
  target: z.object({ description: z.string().min(1).max(500), selector: z.string().max(1000).optional() }).optional(),
  resumeWhen: z
    .object({
      fieldFilled: z.string().min(1).max(1000).optional(),
      urlIncludes: z.string().min(1).max(2000).optional(),
      selector: z.string().min(1).max(1000).optional(),
      selectorGone: z.string().min(1).max(1000).optional(),
      text: z.string().min(1).max(500).optional(),
      cookie: z.string().min(1).max(200).optional()
    })
    .optional(),
  tabId: z.string().uuid().optional()
})

export function handoffToolOverCore(
  withCore: <T>(work: (rpc: RpcConnection) => Promise<T>) => Promise<T>,
  conversationId: string
): (args: Record<string, unknown>) => Promise<ToolOutcome> {
  let currentTab: string | null = null
  return async (raw) => {
    const parsed = BROWSER_HANDOFF_ARGUMENTS.safeParse(raw)
    if (!parsed.success) {
      return { text: `参数不对：${parsed.error.issues.map((issue) => `${issue.path.join('.') || '参数'} ${issue.message}`).join('；')}`, isError: true }
    }
    const args = parsed.data
    try {
      const result = await withCore(async (rpc) => {
        const tabs = await rpc.call('browser.tabs', { conversationId })
        const tab =
          (args.tabId && tabs.find((each) => each.id === args.tabId)) ||
          (currentTab ? tabs.find((each) => each.id === currentTab) : undefined) ||
          tabs.find((each) => each.active) ||
          tabs.at(-1)
        if (!tab) throw new RpcError('没有打开的标签页，先用 browser_navigate 打开页面', -32000, 'browser-no-tab')
        currentTab = tab.id
        await rpc.call('browser.agentRequestHandoff', {
          conversationId,
          tabId: tab.id,
          reason: args.reason,
          message: args.message ?? null,
          target: args.target ?? null,
          resumeWhen: args.resumeWhen ?? null
        })
        return tab
      })
      return {
        text: `已把标签页交给用户填写（${result.title || result.url}）。请结束当前回合，不要继续操作这个标签页；用户完成后会自动收到继续消息。`
      }
    } catch (error) {
      return { text: failureText(error), isError: true }
    }
  }
}
