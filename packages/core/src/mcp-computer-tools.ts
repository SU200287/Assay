import { z } from 'zod'
import {
  COMPUTER_WAIT_DEFAULT_TIMEOUT_MS,
  COMPUTER_WAIT_MAX_TIMEOUT_MS,
  RpcError,
  type ComputerActionResult,
  type ComputerAction,
  type ComputerLaunchResult,
  type ComputerListAppsResult,
  type ComputerListWindowsResult,
  type ComputerSnapshotResult,
  type RpcConnection
} from '@antumi/protocol'
import type { ToolOutcome } from './mcp-browser-tools'

// OS-level computer use: other applications on the machine, through the desktop app's sidecar.
// Every tool names an app and, when it matters, a window; elementIndex comes from the latest
// computer_snapshot and is invalid after the UI changes. A read-only conversation sees only the
// observation tools (mcp-server filters by readOnlyHint); the user's 桌面控制 setting removes all
// of them until it is on.

export type ComputerToolKind =
  | 'list_apps'
  | 'list_windows'
  | 'launch_app'
  | 'snapshot'
  | 'click'
  | 'secondary_action'
  | 'scroll'
  | 'drag'
  | 'type'
  | 'key'
  | 'hotkey'
  | 'paste'
  | 'set_value'
  | 'wait'

export type ComputerTools = {
  call(kind: ComputerToolKind, args: Record<string, unknown>): Promise<ToolOutcome>
}

const App = z.string().trim().min(1).max(500)
const ElementIndex = z.number().int().nonnegative()
const Coordinate = z.number().finite()
const WindowTarget = { windowId: z.number().int().optional(), windowIndex: z.number().int().nonnegative().optional() }
const RestoreWindow = { restoreWindow: z.boolean().optional() }

const windowTarget = <T extends z.ZodRawShape>(shape: T) =>
  z.object({ ...shape, ...WindowTarget }).refine(
    (value) => {
      const args = value as { windowId?: number; windowIndex?: number }
      return !(args.windowId !== undefined && args.windowIndex !== undefined)
    },
    { message: 'windowId 和 windowIndex 只能给一个' }
  )

const WaitSchema = windowTarget({
  app: App,
  text: z.string().trim().min(1).max(1000).optional(),
  enabled: z.string().trim().min(1).max(1000).optional(),
  windowTitle: z.string().trim().min(1).max(1000).optional(),
  timeout: z.number().int().min(1).max(COMPUTER_WAIT_MAX_TIMEOUT_MS).optional()
}).refine(
  (args) => [args.text, args.enabled, args.windowTitle].filter((value) => value !== undefined).length === 1,
  { message: 'text、enabled、windowTitle 必须且只能给一个' }
)

export const COMPUTER_ARGUMENTS: Record<ComputerToolKind, z.ZodType<Record<string, unknown>>> = {
  list_apps: z.object({}),
  list_windows: windowTarget({ app: App }),
  launch_app: z.object({ app: App, activate: z.boolean().optional() }),
  snapshot: windowTarget({
    app: App,
    restoreWindow: z.boolean().optional(),
    noScreenshot: z.boolean().optional(),
    screenshotFormat: z.enum(['png', 'jpeg']).optional(),
    screenshotScale: z.number().finite().positive().max(1).optional(),
    screenshotMaxEdge: z.number().int().positive().max(8192).optional()
  }),
  click: windowTarget({
    app: App,
    elementIndex: ElementIndex.optional(),
    x: Coordinate.optional(),
    y: Coordinate.optional(),
    clickCount: z.number().int().min(1).max(10).optional(),
    mouseButton: z.enum(['left', 'right', 'middle']).optional(),
    modifiers: z.string().trim().max(100).optional(),
    ...RestoreWindow
  }).refine((args) => {
    const hasElement = args.elementIndex !== undefined
    const hasPoint = args.x !== undefined || args.y !== undefined
    return hasElement !== hasPoint && (!hasPoint || (args.x !== undefined && args.y !== undefined))
  }, { message: 'click 需要 elementIndex，或同时给 x 和 y' }),
  secondary_action: windowTarget({
    app: App,
    elementIndex: ElementIndex,
    action: z.string().trim().min(1).max(200),
    ...RestoreWindow
  }),
  scroll: windowTarget({
    app: App,
    elementIndex: ElementIndex.optional(),
    x: Coordinate.optional(),
    y: Coordinate.optional(),
    direction: z.enum(['up', 'down', 'left', 'right']),
    pages: z.number().finite().positive().max(100).optional(),
    ...RestoreWindow
  }).refine((args) => {
    const hasElement = args.elementIndex !== undefined
    const hasPoint = args.x !== undefined || args.y !== undefined
    return hasElement !== hasPoint && (!hasPoint || (args.x !== undefined && args.y !== undefined))
  }, { message: 'scroll 需要 elementIndex，或同时给 x 和 y' }),
  drag: windowTarget({
    app: App,
    fromElementIndex: ElementIndex.optional(),
    toElementIndex: ElementIndex.optional(),
    fromX: Coordinate.optional(),
    fromY: Coordinate.optional(),
    toX: Coordinate.optional(),
    toY: Coordinate.optional(),
    ...RestoreWindow
  }).refine((args) => {
    const elements = args.fromElementIndex !== undefined && args.toElementIndex !== undefined
    const points = [args.fromX, args.fromY, args.toX, args.toY]
    const allPoints = points.every((value) => value !== undefined)
    const somePoints = points.some((value) => value !== undefined)
    return elements !== allPoints && (!somePoints || allPoints)
  }, { message: 'drag 需要 fromElementIndex 和 toElementIndex，或四个坐标都给出' }),
  type: windowTarget({
    app: App,
    text: z.string().min(1).max(100_000),
    elementIndex: ElementIndex.optional(),
    ...RestoreWindow
  }),
  key: windowTarget({
    app: App,
    key: z.string().trim().min(1).max(100),
    allowSystemShortcut: z.boolean().optional(),
    ...RestoreWindow
  }),
  hotkey: windowTarget({
    app: App,
    key: z.string().trim().min(1).max(100),
    allowSystemShortcut: z.boolean().optional(),
    ...RestoreWindow
  }),
  paste: windowTarget({ app: App, text: z.string().min(1).max(100_000), ...RestoreWindow }),
  set_value: windowTarget({
    app: App,
    elementIndex: ElementIndex,
    value: z.string().max(1_000_000),
    ...RestoreWindow
  }),
  wait: WaitSchema
}

type ToolSpec = {
  name: string
  title: string
  description: string
  inputSchema: { type: 'object'; properties: Record<string, unknown>; required?: string[]; additionalProperties: false }
  annotations: { readOnlyHint: boolean; destructiveHint: boolean; idempotentHint: boolean; openWorldHint: boolean }
}

const readOnly = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const
const acts = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false } as const

const appProperty = { app: { type: 'string', description: '应用名、进程名（可带 .exe）、窗口标题，或 pid:<数字>；先从 computer_list_apps 查' } }
const windowProperties = {
  windowId: { type: 'integer', description: 'computer_list_windows 或 computer_snapshot 返回的窗口 id；与 windowIndex 二选一' },
  windowIndex: { type: 'integer', minimum: 0, description: '窗口序号；Windows 目前只有 0（主窗口）。与 windowId 二选一' }
}
const restoreProperty = {
  restoreWindow: {
    type: 'boolean',
    description:
      '默认 false：后台优先，用 UI Automation 或 WM_* 消息操作，不抢前台、不移动真实鼠标。只有用户明确同意“把目标窗口带到前台并使用真实输入”时才设为 true；这会移动用户焦点，并可能移动真实鼠标'
  }
}
const elementProperty = { elementIndex: { type: 'integer', minimum: 0, description: '最新 computer_snapshot 里元素行开头的索引；界面变化后旧索引会失效' } }
const pointProperties = { x: { type: 'number', description: '窗口内横坐标（像素），与 y 一起给' }, y: { type: 'number', description: '窗口内纵坐标（像素），与 x 一起给' } }

const snapshotHint = '操作前先 computer_snapshot；elementIndex 只来自最新快照。界面变化后重新快照。'
const restoreHint = '默认后台完成：优先 UI Automation，其次向目标窗口发送 WM_* 消息，不抢前台也不移动鼠标。后台无法完成时返回 background_unavailable；只有用户明确同意后才把 restoreWindow 设为 true 使用真实输入。'

export const COMPUTER_TOOL_SPECS: ReadonlyArray<ToolSpec & { kind: ComputerToolKind }> = [
  {
    kind: 'list_apps',
    name: 'computer_list_apps',
    title: '列出可控制的应用',
    description: '列出这台电脑上有可见窗口、可被桌面控制的应用（名称、进程、pid）。密码管理器等敏感应用会被安全策略排除。只读操作，不改动任何东西。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: readOnly
  },
  {
    kind: 'list_windows',
    name: 'computer_list_windows',
    title: '列出应用的窗口',
    description: '列出一个应用的顶层窗口（标题、窗口 id、位置和大小）。后续动作优先用窗口 id 定位；Windows 上通常只有一个可控制的主窗口。',
    inputSchema: { type: 'object', properties: { ...appProperty }, required: ['app'], additionalProperties: false },
    annotations: readOnly
  },
  {
    kind: 'launch_app',
    name: 'computer_launch_app',
    title: '启动应用',
    description: '启动一个尚未运行的应用，默认不让它抢走前台；已经在运行时不重复启动。只有用户明确要求应用到前台时才给 activate=true。',
    inputSchema: {
      type: 'object',
      properties: { ...appProperty, activate: { type: 'boolean', description: '启动后让应用到前台；会抢走用户的键盘，默认 false' } },
      required: ['app'],
      additionalProperties: false
    },
    annotations: acts
  },
  {
    kind: 'snapshot',
    name: 'computer_snapshot',
    title: '读取应用界面',
    description:
      '读取一个应用窗口的无障碍树，返回紧凑文本树、元素列表和一张窗口截图（PNG/JPEG）。元素行以 elementIndex 开头，click、type、set_value 等动作都用它定位。' +
      '优先用它了解界面；检查布局、颜色、遮挡或坐标时看截图。快照与观察默认在后台完成，不会激活目标窗口。' +
      '只读会话只暴露观察工具（列应用/窗口、快照、等待），动作工具不会出现。',
    inputSchema: {
      type: 'object',
      properties: {
        ...appProperty,
        ...windowProperties,
        ...restoreProperty,
        noScreenshot: { type: 'boolean', description: '只看无障碍树，不要截图；更省流量' },
        screenshotFormat: { type: 'string', enum: ['png', 'jpeg'], description: '默认 png' },
        screenshotScale: { type: 'number', exclusiveMinimum: 0, maximum: 1, description: '截图缩放上限，0–1' },
        screenshotMaxEdge: { type: 'integer', minimum: 1, maximum: 8192, description: '截图最长边上限（像素）' }
      },
      required: ['app'],
      additionalProperties: false
    },
    annotations: readOnly
  },
  {
    kind: 'click',
    name: 'computer_click',
    title: '点击应用元素或坐标',
    description:
      `点击一个元素（优先）或窗口内坐标，可双击、右键、中键。${snapshotHint} ` +
      `优先点元素：普通应用能走无障碍 Invoke/Select/Toggle 就不会发鼠标消息；UWP/ApplicationFrameHost 元素默认改发后台鼠标消息，避免 Invoke 把窗口激活。坐标点击、双击、右键和中键默认向目标窗口发送 WM_* 鼠标消息，在后台完成，不移动真实鼠标。带修饰键的点击需要真实键盘，默认会返回 background_unavailable。${restoreHint}`,
    inputSchema: {
      type: 'object',
      properties: {
        ...appProperty,
        ...elementProperty,
        ...pointProperties,
        clickCount: { type: 'integer', minimum: 1, maximum: 10, description: '点击次数，默认 1；2 是双击' },
        mouseButton: { type: 'string', enum: ['left', 'right', 'middle'], description: '默认左键' },
        modifiers: { type: 'string', description: '点击时按住的修饰键，如 ctrl、ctrl+shift、alt；后台无法合成真实修饰键，默认返回 background_unavailable' },
        ...windowProperties,
        ...restoreProperty
      },
      required: ['app'],
      additionalProperties: false
    },
    annotations: acts
  },
  {
    kind: 'secondary_action',
    name: 'computer_secondary_action',
    title: '执行次级无障碍动作',
    description: `对一个元素执行快照里列出的次级无障碍动作（例如 Expand、Collapse、Select、ShowMenu）。动作名必须来自元素行的 Secondary Actions。${snapshotHint}`,
    inputSchema: {
      type: 'object',
      properties: { ...appProperty, ...elementProperty, action: { type: 'string', description: '快照里该元素列出的动作名' }, ...windowProperties, ...restoreProperty },
      required: ['app', 'elementIndex', 'action'],
      additionalProperties: false
    },
    annotations: acts
  },
  {
    kind: 'scroll',
    name: 'computer_scroll',
    title: '滚动应用元素或坐标',
    description:
      `滚动一个可滚动元素或窗口内坐标。优先走无障碍 ScrollPattern；否则默认向目标窗口发送后台滚轮消息，不移动真实鼠标。${snapshotHint}${restoreHint}`,
    inputSchema: {
      type: 'object',
      properties: {
        ...appProperty,
        ...elementProperty,
        ...pointProperties,
        direction: { type: 'string', enum: ['up', 'down', 'left', 'right'] },
        pages: { type: 'number', exclusiveMinimum: 0, maximum: 100, description: '滚动页数，默认 1' },
        ...windowProperties,
        ...restoreProperty
      },
      required: ['app', 'direction'],
      additionalProperties: false
    },
    annotations: acts
  },
  {
    kind: 'drag',
    name: 'computer_drag',
    title: '在应用里拖拽',
    description:
      `从一个元素拖到另一个元素，或从一组窗口内坐标拖到另一组。默认向起点控件发送 WM_LBUTTONDOWN、多次 WM_MOUSEMOVE 和 WM_LBUTTONUP，在后台完成，不移动真实鼠标。${snapshotHint}${restoreHint}`,
    inputSchema: {
      type: 'object',
      properties: {
        ...appProperty,
        fromElementIndex: { type: 'integer', minimum: 0, description: '起点元素索引' },
        toElementIndex: { type: 'integer', minimum: 0, description: '终点元素索引' },
        fromX: { type: 'number', description: '起点横坐标；四个坐标要一起给' },
        fromY: { type: 'number', description: '起点纵坐标' },
        toX: { type: 'number', description: '终点横坐标' },
        toY: { type: 'number', description: '终点纵坐标' },
        ...windowProperties,
        ...restoreProperty
      },
      required: ['app'],
      additionalProperties: false
    },
    annotations: acts
  },
  {
    kind: 'type',
    name: 'computer_type',
    title: '向应用输入文字',
    description:
      `把文字输入当前焦点，或直接输入到指定元素。给 elementIndex 时优先走该输入框的无障碍/原生控件写入，在后台完成；不给元素则向目标窗口当前焦点输入，默认不抢前台，目标没有可写入的焦点时返回 background_unavailable。${snapshotHint}${restoreHint}`,
    inputSchema: {
      type: 'object',
      properties: { ...appProperty, text: { type: 'string', description: '要输入的文字' }, ...elementProperty, ...windowProperties, ...restoreProperty },
      required: ['app', 'text'],
      additionalProperties: false
    },
    annotations: acts
  },
  {
    kind: 'key',
    name: 'computer_key',
    title: '按一个键',
    description: `向目标窗口的当前焦点按一个键，如 Return、Escape、Tab、方向键、普通字符。默认向该控件发送后台 WM_KEYDOWN/CHAR/KEYUP 消息，不抢前台、不移动鼠标；控件不接受后台消息时返回 background_unavailable。${restoreHint}`,
    inputSchema: {
      type: 'object',
      properties: {
        ...appProperty,
        key: { type: 'string', description: '单个键名，如 Return、Escape、Tab、Backspace、Delete、Left' },
        allowSystemShortcut: { type: 'boolean', description: '允许可能关闭应用、锁屏或打开任务管理器的系统快捷键；默认拒绝' },
        ...windowProperties,
        ...restoreProperty
      },
      required: ['app', 'key'],
      additionalProperties: false
    },
    annotations: acts
  },
  {
    kind: 'hotkey',
    name: 'computer_hotkey',
    title: '按组合键',
    description: `向目标窗口的当前焦点按组合键，如 Ctrl+s、Ctrl+Shift+T。默认向该控件发送后台 WM_KEYDOWN/KEYUP 消息，不抢前台、不移动鼠标；依赖全局按键状态的应用可能不接受，此时返回 background_unavailable。系统级危险组合键默认拒绝。${restoreHint}`,
    inputSchema: {
      type: 'object',
      properties: {
        ...appProperty,
        key: { type: 'string', description: '组合键，如 Ctrl+s、Ctrl+Shift+T' },
        allowSystemShortcut: { type: 'boolean', description: '允许可能关闭应用、锁屏或打开任务管理器的系统快捷键；默认拒绝' },
        ...windowProperties,
        ...restoreProperty
      },
      required: ['app', 'key'],
      additionalProperties: false
    },
    annotations: acts
  },
  {
    kind: 'paste',
    name: 'computer_paste',
    title: '粘贴文字',
    description: `把文字放进剪贴板并按 Ctrl+V 粘贴到目标窗口的当前焦点。会临时改写剪贴板并在之后恢复。粘贴依赖键盘焦点，默认不会把目标窗口带到前台；目标没有焦点时返回 background_unavailable。${restoreHint}`,
    inputSchema: {
      type: 'object',
      properties: { ...appProperty, text: { type: 'string', description: '要粘贴的完整文字' }, ...windowProperties, ...restoreProperty },
      required: ['app', 'text'],
      additionalProperties: false
    },
    annotations: acts
  },
  {
    kind: 'set_value',
    name: 'computer_set_value',
    title: '设置元素的值',
    description: `直接设置一个可写元素的值（文本框、组合框），不经过真实键盘，通常可在后台完成。元素必须支持 Value/RangeValue 写入。${snapshotHint}`,
    inputSchema: {
      type: 'object',
      properties: { ...appProperty, ...elementProperty, value: { type: 'string', description: '要设置的新值' }, ...windowProperties, ...restoreProperty },
      required: ['app', 'elementIndex', 'value'],
      additionalProperties: false
    },
    annotations: acts
  },
  {
    kind: 'wait',
    name: 'computer_wait',
    title: '等待界面变化',
    description:
      '轮询应用界面，直到出现包含指定文字的元素、包含指定文字的元素全部启用，或出现标题包含指定文字的窗口。文字匹配不区分大小写；默认 10 秒，最多 120 秒。' +
      '动作之后应用可能自己刷新（保存完成、对话框打开、按钮变为可点），用它代替盲目 sleep；超时会返回最后看到的状态，先 computer_snapshot 再决定。',
    inputSchema: {
      type: 'object',
      properties: {
        ...appProperty,
        text: { type: 'string', description: '等这段文字出现（不区分大小写）' },
        enabled: { type: 'string', description: '等包含这段文字的元素全部启用' },
        windowTitle: { type: 'string', description: '等窗口标题包含这段文字' },
        timeout: { type: 'integer', minimum: 1, maximum: COMPUTER_WAIT_MAX_TIMEOUT_MS, description: `超时毫秒数，默认 ${COMPUTER_WAIT_DEFAULT_TIMEOUT_MS}` },
        ...windowProperties
      },
      required: ['app'],
      additionalProperties: false
    },
    annotations: readOnly
  }
]

// 模型可读的失败说明：尽量告诉它下一步该做什么，而不是只重复错误码。
function failureText(error: unknown): string {
  if (error instanceof RpcError && error.reason) {
    switch (error.reason) {
      case 'computer-disabled':
        return '用户已在设置里关闭桌面控制。不要再读取或操作其他应用；需要时请用户在设置里打开。'
      case 'browser-app-closed':
        return '桌面控制运行在桌面应用里，现在应用没有打开。请用户打开应用后再试。'
      case 'browser-app-outdated':
        return `${error.message}。`
      case 'browser-unavailable':
      case 'browser-start-failed':
        return `桌面控制宿主没有响应：${error.message}。请确认桌面应用仍在运行。`
      case 'app_not_found':
        return `没有找到这个应用：${error.message}。先用 computer_list_apps 看看可控制的应用。`
      case 'app_blocked':
        return `这个应用被安全策略禁止控制（密码管理器等敏感应用）：${error.message}`
      case 'sensitive_target':
        return `这个窗口属于密码管理器或浏览器密码页，安全策略禁止截图和输入：${error.message}`
      case 'monitor_not_allowed':
        return `目标窗口在用户未允许的显示器上：${error.message}。请用户在设置的桌面控制里勾选该显示器，或改用允许显示器上的窗口。`
      case 'app_launch_failed':
        return `启动应用失败：${error.message}。先用 computer_list_apps 检查它是否已经在运行。`
      case 'window_not_found':
        return `没有找到这个窗口：${error.message}。先用 computer_list_windows 确认窗口 id。`
      case 'window_stale':
        return `目标窗口已经变化或关闭：${error.message}。重新 computer_list_windows 和 computer_snapshot。`
      case 'window_not_focused':
        return `这个输入需要目标窗口保持焦点：${error.message}。默认不会抢前台；用户同意后可以先把 restoreWindow 设为 true 再试。`
      case 'background_unavailable':
        return `${error.message}。后台消息无法完成这个动作；先换用元素动作或 set_value/type 的 elementIndex 路径。只有用户明确同意把窗口带到前台并使用真实输入时，才把 restoreWindow 设为 true。`
      case 'permission_denied':
        return `目标应用以管理员权限运行，Windows 不允许从当前进程向它发送输入：${error.message}`
      case 'system_shortcut_blocked':
        return error.message
      case 'element_not_found':
        return `elementIndex 已过期或不在最新快照里：${error.message}。重新 computer_snapshot 并使用新的索引。`
      case 'element_not_enabled':
        return `这个元素当前不可用：${error.message}。先让界面完成启用它的操作，再重新快照。`
      case 'value_not_settable':
        return '这个元素不支持直接设置值；改用 computer_type 或在元素上操作。'
      case 'action_not_supported':
        return `这个元素不支持该次级动作：${error.message}。看快照里该元素的 Secondary Actions。`
      case 'screenshot_failed':
        return `截图失败：${error.message}。可以先用 noScreenshot 只看无障碍树。`
      case 'computer-unavailable':
      case 'unsupported_capability':
        return `桌面控制现在用不了：${error.message}`
      case 'action_timeout':
        return `桌面控制超时：${error.message}。动作可能已经送出，先 computer_snapshot 看当前状态，不要盲目重试。`
      case 'wait_timeout':
        return `等待超时：${error.message}。先 computer_snapshot 看当前界面，或延长 timeout 再试。`
      default:
        return `桌面控制失败：${error.message}`
    }
  }
  if (error instanceof Error && /unsupported_capability/.test(error.message)) {
    return `桌面控制现在用不了：${error.message}`
  }
  return `桌面控制失败：${error instanceof Error ? error.message : String(error)}`
}

function imageOf(result: ComputerSnapshotResult): ToolOutcome['image'] {
  const screenshot = result.screenshot
  if (!screenshot?.data) return undefined
  return { data: screenshot.data, mimeType: screenshot.format === 'jpeg' ? 'image/jpeg' : 'image/png' }
}

function snapshotText(result: ComputerSnapshotResult, headline?: string): string {
  const { snapshot, screenshotStatus } = result
  const window = snapshot.window.title ? `“${snapshot.window.title}”` : '(无标题窗口)'
  const id = snapshot.window.id !== null ? `，窗口 id ${snapshot.window.id}` : ''
  const screenshot =
    result.screenshot
      ? '截图已附上。'
      : screenshotStatus.state === 'failed'
        ? `截图失败：${screenshotStatus.message}`
        : '未截图。'
  return [
    ...(headline ? [headline] : []),
    `应用：${snapshot.app.name}（pid ${snapshot.app.pid}）`,
    `窗口：${window}${id}`,
    '',
    snapshot.treeText,
    '',
    `元素列表即上面的行（每行开头的数字是 elementIndex），共 ${snapshot.elementCount} 个。elementIndex 只对这一次快照有效；界面变化后重新 computer_snapshot。${screenshot}`
  ].join('\n')
}

function actionText(result: ComputerActionResult, elementIndex?: number): string {
  const action = result.action
  const path =
    action?.path === 'synthetic'
      ? '已用真实鼠标/键盘发送'
      : action?.path === 'clipboard'
        ? '已通过剪贴板粘贴'
        : '已通过无障碍接口执行'
  const delivery = action?.delivery === 'background' ? '，后台完成，没有抢占前台' : action?.delivery === 'foreground' ? '，目标窗口到了前台' : ''
  const target = elementIndex !== undefined ? `元素 ${elementIndex}` : '目标'
  return snapshotText(result, `${path}（${target}）${delivery}。`)
}

function appsText(result: ComputerListAppsResult): string {
  if (result.apps.length === 0) return '没有找到可控制的应用（只列出有可见窗口的进程）。'
  return result.apps.map((app) => `- ${app.name}（${app.bundleId ?? '进程名未知'}，pid ${app.pid}）`).join('\n')
}

function windowsText(result: ComputerListWindowsResult): string {
  if (result.windows.length === 0) return `${result.app.name} 没有可控制的顶层窗口。`
  return [
    `应用：${result.app.name}（pid ${result.app.pid}）`,
    ...result.windows.map((window) => {
      const id = window.id !== null ? `窗口 id ${window.id}` : `序号 ${window.index ?? 0}`
      return `- ${id}：${window.title || '(无标题)'}，${Math.round(window.width)}×${Math.round(window.height)} @ (${Math.round(window.x ?? 0)}, ${Math.round(window.y ?? 0)})`
    })
  ].join('\n')
}

function launchText(result: ComputerLaunchResult): string {
  const where = result.delivery === 'background' ? '没有抢占前台' : '应用到了前台'
  return result.launched
    ? `已启动 ${result.app.name}（pid ${result.app.pid}），${where}。`
    : `${result.app.name} 已经在运行（pid ${result.app.pid}），没有重复启动。`
}

// ---- waiting

type WaitArgs = z.infer<typeof WaitSchema>

const WAIT_POLL_MS = 250
const WAIT_NOT_YET = new Set(['app_not_found', 'window_not_found', 'window_stale'])

async function waitFor(rpc: RpcConnection, args: WaitArgs): Promise<ToolOutcome> {
  const timeout = args.timeout ?? COMPUTER_WAIT_DEFAULT_TIMEOUT_MS
  const started = Date.now()
  const deadline = started + timeout
  let last = '还没有读取到界面'
  for (;;) {
    const remaining = deadline - Date.now()
    if (remaining <= 0) break
    try {
      if (args.windowTitle !== undefined) {
        const result = await withDeadline(rpc.call('computer.windows', { app: args.app }), remaining)
        const needle = args.windowTitle.toLowerCase()
        const matches = result.windows.filter((window) => window.title.toLowerCase().includes(needle))
        if (matches.length > 0) {
          return {
            text: [
              `窗口标题在 ${Date.now() - started}ms 后包含“${args.windowTitle}”。`,
              ...matches.map((window) => `- ${window.id !== null ? `窗口 id ${window.id}` : `序号 ${window.index ?? 0}`}：${window.title}`)
            ].join('\n')
          }
        }
        last = result.windows.length
          ? `窗口标题是 ${result.windows.map((window) => `“${window.title}”`).join('、')}`
          : '应用还没有窗口'
      } else {
        const result = await withDeadline(
          rpc.call('computer.snapshot', { app: args.app, windowId: args.windowId, windowIndex: args.windowIndex, noScreenshot: true }),
          remaining
        )
        const needle = (args.text ?? args.enabled ?? '').toLowerCase()
        if (args.text !== undefined) {
          if (result.snapshot.treeText.toLowerCase().includes(needle)) {
            const matching = result.snapshot.treeText.split('\n').filter((line) => line.toLowerCase().includes(needle)).slice(0, 8)
            return { text: [`界面在 ${Date.now() - started}ms 后出现“${args.text}”。`, ...matching].join('\n') }
          }
          last = `界面里还没有“${args.text}”`
        } else {
          const matching = result.snapshot.elements.filter((element) =>
            `${element.name}\n${element.value ?? ''}`.toLowerCase().includes(needle)
          )
          if (matching.length > 0 && matching.some((element) => !element.isDisabled)) {
            return {
              text: [
                `包含“${args.enabled}”的元素在 ${Date.now() - started}ms 后可用。`,
                ...matching.slice(0, 8).map((element) => `${element.index} ${element.role} ${element.name}${element.isDisabled ? ' (disabled)' : ''}`)
              ].join('\n')
            }
          }
          last = matching.length === 0
            ? `界面里还没有包含“${args.enabled}”的元素`
            : `包含“${args.enabled}”的 ${matching.length} 个元素都还不可用`
        }
      }
    } catch (error) {
      if (error instanceof RpcError && error.reason && WAIT_NOT_YET.has(error.reason)) {
        last = `${error.reason}：${error.message}`
      } else {
        throw error
      }
    }
    await new Promise((resolve) => setTimeout(resolve, Math.min(WAIT_POLL_MS, Math.max(0, deadline - Date.now()))))
  }
  return {
    text: `等待超时（${timeout}ms）：${args.text !== undefined ? `等文字“${args.text}”出现` : args.enabled !== undefined ? `等包含“${args.enabled}”的元素可用` : `等窗口标题包含“${args.windowTitle}”`}。最后一次看到：${last}。先 computer_snapshot 看当前界面，或延长 timeout 再试。`,
    isError: true
  }
}

function withDeadline<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new RpcError(`等待超过 ${ms}ms`, -32000, 'wait_timeout')), ms)
    timer.unref?.()
    promise.then(
      (value) => {
        clearTimeout(timer)
        resolve(value)
      },
      (error: unknown) => {
        clearTimeout(timer)
        reject(error)
      }
    )
  })
}

// ---- over core

export function computerToolsOverCore(withCore: <T>(work: (rpc: RpcConnection) => Promise<T>) => Promise<T>): ComputerTools {
  async function run(kind: ComputerToolKind, args: Record<string, unknown>, rpc: RpcConnection): Promise<ToolOutcome> {
    const target = { ...(args.windowId !== undefined ? { windowId: args.windowId as number } : {}), ...(args.windowIndex !== undefined ? { windowIndex: args.windowIndex as number } : {}) }
    const restore = { ...(args.restoreWindow !== undefined ? { restoreWindow: args.restoreWindow as boolean } : {}) }
    switch (kind) {
      case 'list_apps':
        return { text: appsText(await rpc.call('computer.apps', {})) }
      case 'list_windows':
        return { text: windowsText(await rpc.call('computer.windows', { app: args.app as string })) }
      case 'launch_app':
        return { text: launchText(await rpc.call('computer.launch', { app: args.app as string, ...(args.activate !== undefined ? { activate: args.activate as boolean } : {}) })) }
      case 'snapshot': {
        const result = await rpc.call('computer.snapshot', {
          app: args.app as string,
          ...target,
          ...restore,
          ...(args.noScreenshot !== undefined ? { noScreenshot: args.noScreenshot as boolean } : {}),
          ...(args.screenshotFormat !== undefined ? { screenshotFormat: args.screenshotFormat as 'png' | 'jpeg' } : {}),
          ...(args.screenshotScale !== undefined ? { screenshotScale: args.screenshotScale as number } : {}),
          ...(args.screenshotMaxEdge !== undefined ? { screenshotMaxEdge: args.screenshotMaxEdge as number } : {})
        })
        return { text: snapshotText(result), ...(imageOf(result) ? { image: imageOf(result)! } : {}) }
      }
      case 'click': {
        const action = {
          kind: 'click' as const,
          ...(args.elementIndex !== undefined ? { elementIndex: args.elementIndex as number } : {}),
          ...(args.x !== undefined ? { x: args.x as number, y: args.y as number } : {}),
          ...(args.clickCount !== undefined ? { clickCount: args.clickCount as number } : {}),
          ...(args.mouseButton !== undefined ? { mouseButton: args.mouseButton as 'left' | 'right' | 'middle' } : {}),
          ...(args.modifiers !== undefined ? { modifiers: args.modifiers as string } : {})
        }
        return { text: actionText(await act(rpc, args.app as string, action, target, restore), args.elementIndex as number | undefined) }
      }
      case 'secondary_action':
        return {
          text: actionText(
            await act(rpc, args.app as string, { kind: 'secondaryAction', elementIndex: args.elementIndex as number, action: args.action as string }, target, restore),
            args.elementIndex as number
          )
        }
      case 'scroll': {
        const action = {
          kind: 'scroll' as const,
          ...(args.elementIndex !== undefined ? { elementIndex: args.elementIndex as number } : {}),
          ...(args.x !== undefined ? { x: args.x as number, y: args.y as number } : {}),
          direction: args.direction as 'up' | 'down' | 'left' | 'right',
          ...(args.pages !== undefined ? { pages: args.pages as number } : {})
        }
        return { text: actionText(await act(rpc, args.app as string, action, target, restore), args.elementIndex as number | undefined) }
      }
      case 'drag': {
        const action = args.fromElementIndex !== undefined
          ? { kind: 'drag' as const, fromElementIndex: args.fromElementIndex as number, toElementIndex: args.toElementIndex as number }
          : {
              kind: 'drag' as const,
              fromX: args.fromX as number,
              fromY: args.fromY as number,
              toX: args.toX as number,
              toY: args.toY as number
            }
        return { text: actionText(await act(rpc, args.app as string, action, target, restore)) }
      }
      case 'type': {
        const action = {
          kind: 'typeText' as const,
          text: args.text as string,
          ...(args.elementIndex !== undefined ? { elementIndex: args.elementIndex as number } : {})
        }
        return { text: actionText(await act(rpc, args.app as string, action, target, restore), args.elementIndex as number | undefined) }
      }
      case 'key':
        return {
          text: actionText(
            await act(rpc, args.app as string, { kind: 'pressKey', key: args.key as string, ...(args.allowSystemShortcut !== undefined ? { allowSystemShortcut: args.allowSystemShortcut as boolean } : {}) }, target, restore)
          )
        }
      case 'hotkey':
        return {
          text: actionText(
            await act(rpc, args.app as string, { kind: 'hotkey', key: args.key as string, ...(args.allowSystemShortcut !== undefined ? { allowSystemShortcut: args.allowSystemShortcut as boolean } : {}) }, target, restore)
          )
        }
      case 'paste':
        return { text: actionText(await act(rpc, args.app as string, { kind: 'pasteText', text: args.text as string }, target, restore)) }
      case 'set_value':
        return {
          text: actionText(
            await act(rpc, args.app as string, { kind: 'setValue', elementIndex: args.elementIndex as number, value: args.value as string }, target, restore),
            args.elementIndex as number
          )
        }
      case 'wait':
        return await waitFor(rpc, args as WaitArgs)
    }
  }

  function act(
    rpc: RpcConnection,
    app: string,
    action: Record<string, unknown>,
    target: Record<string, number>,
    restore: Record<string, boolean>
  ): Promise<ComputerActionResult> {
    return rpc.call('computer.action', {
      app,
      action: action as ComputerAction,
      ...target,
      ...restore,
      // Action tools answer with the tree alone; the model can ask for a picture separately.
      noScreenshot: true
    })
  }

  return {
    call: (kind, args) =>
      withCore((rpc) => run(kind, args, rpc)).catch((error: unknown) => ({ text: failureText(error), isError: true }))
  }
}

