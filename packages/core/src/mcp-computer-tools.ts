import { z } from 'zod'
import {
  COMPUTER_WAIT_DEFAULT_TIMEOUT_MS,
  COMPUTER_WAIT_MAX_TIMEOUT_MS,
  RpcError,
  type ComputerActionResult,
  type ComputerAction,
  type ComputerActionObserve,
  type ComputerCoordinateSpace,
  type ComputerLaunchResult,
  type ComputerListAppsResult,
  type ComputerListWindowsResult,
  type ComputerSnapshot,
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
  | 'list_actions'
  | 'click'
  | 'move'
  | 'secondary_action'
  | 'scroll'
  | 'drag'
  | 'type'
  | 'key'
  | 'hotkey'
  | 'paste'
  | 'set_value'
  | 'select_text'
  | 'wait'
  | 'batch'

export type ComputerTools = {
  call(kind: ComputerToolKind, args: Record<string, unknown>): Promise<ToolOutcome>
}

const App = z.string().trim().min(1).max(500)
const ElementIndex = z.number().int().nonnegative()
const Coordinate = z.number().finite()
const SnapshotId = z.string().trim().min(1).max(200)
const CoordinateSpace = z.enum(['window', 'screenshot', 'relative'])
const Observe = z.enum(['none', 'tree', 'screenshot'])
const WindowTarget = { windowId: z.number().int().optional(), windowIndex: z.number().int().nonnegative().optional() }
const RestoreWindow = { restoreWindow: z.boolean().optional() }
const SnapshotRef = { snapshotId: SnapshotId.optional() }
const Observation = { observe: Observe.optional() }
const requireSnapshot = (
  value: { snapshotId?: string; elementIndex?: number; x?: number; y?: number; coordinateSpace?: 'window' | 'screenshot' | 'relative' },
  ctx: z.RefinementCtx
) => {
  const needsElement = value.elementIndex !== undefined
  const needsScreenshot = value.x !== undefined && value.y !== undefined && (value.coordinateSpace ?? 'screenshot') !== 'window'
  if ((needsElement || needsScreenshot) && value.snapshotId === undefined) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['snapshotId'], message: '元素动作和截图/相对坐标动作必须带最新 computer_snapshot 返回的 snapshotId' })
  }
}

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
    screenshotMaxEdge: z.number().int().positive().max(8192).optional(),
    maxElements: z.number().int().min(1).max(10000).optional(),
    maxDepth: z.number().int().min(1).max(100).optional()
  }),
  list_actions: z.object({
    snapshotId: SnapshotId,
    elementIndex: ElementIndex
  }),
  click: windowTarget({
    app: App,
    elementIndex: ElementIndex.optional(),
    x: Coordinate.optional(),
    y: Coordinate.optional(),
    coordinateSpace: CoordinateSpace.optional(),
    clickCount: z.number().int().min(1).max(10).optional(),
    mouseButton: z.enum(['left', 'right', 'middle']).optional(),
    modifiers: z.string().trim().max(100).optional(),
    holdMs: z.number().int().min(0).max(5000).optional(),
    ...RestoreWindow,
    ...SnapshotRef,
    ...Observation
  })
    .refine((args) => {
      const hasElement = args.elementIndex !== undefined
      const hasPoint = args.x !== undefined || args.y !== undefined
      return hasElement !== hasPoint && (!hasPoint || (args.x !== undefined && args.y !== undefined))
    }, { message: 'click 需要 elementIndex，或同时给 x 和 y' })
    .superRefine(requireSnapshot),
  move: windowTarget({
    app: App,
    elementIndex: ElementIndex.optional(),
    x: Coordinate.optional(),
    y: Coordinate.optional(),
    coordinateSpace: CoordinateSpace.optional(),
    ...RestoreWindow,
    ...SnapshotRef,
    ...Observation
  })
    .refine((args) => {
      const hasElement = args.elementIndex !== undefined
      const hasPoint = args.x !== undefined || args.y !== undefined
      return hasElement !== hasPoint && (!hasPoint || (args.x !== undefined && args.y !== undefined))
    }, { message: 'move 需要 elementIndex，或同时给 x 和 y' })
    .superRefine(requireSnapshot),
  secondary_action: windowTarget({
    app: App,
    elementIndex: ElementIndex,
    action: z.string().trim().min(1).max(200),
    ...RestoreWindow,
    snapshotId: SnapshotId,
    ...Observation
  }),
  scroll: windowTarget({
    app: App,
    elementIndex: ElementIndex.optional(),
    x: Coordinate.optional(),
    y: Coordinate.optional(),
    coordinateSpace: CoordinateSpace.optional(),
    direction: z.enum(['up', 'down', 'left', 'right']).optional(),
    pages: z.number().finite().positive().max(100).optional(),
    deltaLinesX: z.number().int().min(-10).max(10).optional(),
    deltaLinesY: z.number().int().min(-10).max(10).optional(),
    ...RestoreWindow,
    ...SnapshotRef,
    ...Observation
  })
    .superRefine((args, ctx) => {
      const hasElement = args.elementIndex !== undefined
      const hasPoint = args.x !== undefined || args.y !== undefined
      if (hasElement === hasPoint || (hasPoint && (args.x === undefined || args.y === undefined))) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'scroll 需要 elementIndex，或同时给 x 和 y' })
      }
      const hasDirection = args.direction !== undefined
      const hasDelta = (args.deltaLinesX ?? 0) !== 0 || (args.deltaLinesY ?? 0) !== 0
      if (!hasDirection && !hasDelta) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'scroll 需要 direction，或 deltaLinesX/deltaLinesY 至少一个非零' })
      }
      if (hasDirection && hasDelta) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'scroll 的 direction/pages 与 deltaLinesX/deltaLinesY 只能二选一' })
      }
      if (args.pages !== undefined && !hasDirection) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'scroll 的 pages 只能和 direction 一起用' })
      }
      requireSnapshot(args, ctx)
    }),
  drag: windowTarget({
    app: App,
    fromElementIndex: ElementIndex.optional(),
    toElementIndex: ElementIndex.optional(),
    fromX: Coordinate.optional(),
    fromY: Coordinate.optional(),
    toX: Coordinate.optional(),
    toY: Coordinate.optional(),
    coordinateSpace: CoordinateSpace.optional(),
    mouseButton: z.enum(['left', 'right', 'middle']).optional(),
    modifiers: z.string().trim().max(100).optional(),
    durationMs: z.number().int().min(1).max(5000).optional(),
    steps: z.number().int().min(1).max(240).optional(),
    ...RestoreWindow,
    ...SnapshotRef,
    ...Observation
  })
    .refine((args) => {
      const elements = args.fromElementIndex !== undefined && args.toElementIndex !== undefined
      const points = [args.fromX, args.fromY, args.toX, args.toY]
      const allPoints = points.every((value) => value !== undefined)
      const somePoints = points.some((value) => value !== undefined)
      return elements !== allPoints && (!somePoints || allPoints)
    }, { message: 'drag 需要 fromElementIndex 和 toElementIndex，或四个坐标都给出' })
    .superRefine((args, ctx) => {
      const needsElement = args.fromElementIndex !== undefined || args.toElementIndex !== undefined
      const needsScreenshot = args.fromX !== undefined && (args.coordinateSpace ?? 'screenshot') !== 'window'
      if ((needsElement || needsScreenshot) && args.snapshotId === undefined) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['snapshotId'], message: '拖拽的元素或截图/相对坐标必须带最新 computer_snapshot 返回的 snapshotId' })
      }
    }),
  type: windowTarget({
    app: App,
    text: z.string().min(1).max(100_000),
    elementIndex: ElementIndex.optional(),
    ...RestoreWindow,
    ...SnapshotRef,
    ...Observation
  }).superRefine(requireSnapshot),
  key: windowTarget({
    app: App,
    key: z.string().trim().min(1).max(100),
    allowSystemShortcut: z.boolean().optional(),
    ...RestoreWindow,
    ...SnapshotRef,
    ...Observation
  }),
  hotkey: windowTarget({
    app: App,
    key: z.string().trim().min(1).max(100),
    allowSystemShortcut: z.boolean().optional(),
    ...RestoreWindow,
    ...SnapshotRef,
    ...Observation
  }),
  paste: windowTarget({ app: App, text: z.string().min(1).max(100_000), ...RestoreWindow, ...SnapshotRef, ...Observation }),
  set_value: windowTarget({
    app: App,
    elementIndex: ElementIndex,
    value: z.string().max(1_000_000),
    ...RestoreWindow,
    snapshotId: SnapshotId,
    ...Observation
  }),
  select_text: windowTarget({
    app: App,
    elementIndex: ElementIndex,
    text: z.string().min(1).max(10_000),
    selectionType: z.enum(['text', 'cursor_before', 'cursor_after']).optional(),
    ...RestoreWindow,
    snapshotId: SnapshotId,
    ...Observation
  }),
  wait: WaitSchema,
  batch: z.object({
    app: App.optional(),
    steps: z.array(z.object({
      kind: z.enum(['click', 'move', 'secondary_action', 'scroll', 'drag', 'type', 'key', 'hotkey', 'paste', 'set_value', 'select_text', 'snapshot']),
      args: z.record(z.string(), z.unknown()).optional()
    })).min(1).max(20)
  })
}

// 批量步骤里会用到快照的元素/坐标动作；上一步拿到新快照时自动补 snapshotId。
const SNAPSHOT_ACTION_KINDS: ReadonlySet<string> = new Set(['click', 'move', 'secondary_action', 'scroll', 'drag', 'type', 'set_value', 'select_text'])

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
const pointProperties = {
  x: { type: 'number', description: '横坐标，与 y 一起给；默认是最近一次截图里的像素（coordinateSpace 可改窗口像素或 0–999 相对坐标）' },
  y: { type: 'number', description: '纵坐标，与 x 一起给；单位同 x' }
}
const snapshotProperty = {
  snapshotId: {
    type: 'string',
    description: '最新 computer_snapshot 返回的快照 id；elementIndex 动作以及截图/相对坐标动作必填，且必须是最新快照的 id。界面变化后重新快照'
  }
}
const coordinateSpaceProperty = {
  coordinateSpace: {
    type: 'string',
    enum: ['screenshot', 'window', 'relative'],
    description:
      '坐标单位。默认 screenshot：最近一次 computer_snapshot 返回的截图里的像素（即使截图缩小过也能点准）；window：窗口内像素；relative：窗口宽高的 0–999 千分比（不受截图缩放影响，优先用它）'
  }
}
const observeProperty = {
  observe: {
    type: 'string',
    enum: ['none', 'tree', 'screenshot'],
    description: '动作后的观察：默认 none 只回执、不读界面（更快，需确认时再 computer_snapshot）；tree 立即返回新的无障碍树文本；screenshot 返回新树和截图'
  }
}

const snapshotHint = '操作前先 computer_snapshot；elementIndex 只来自最新快照，元素动作要带快照返回的 snapshotId。界面变化后重新快照。'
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
      '读取一个应用窗口的无障碍树，返回紧凑文本树、元素列表、快照 id（snapshotId）和一张窗口截图（PNG/JPEG）。元素行以 elementIndex 开头，元素动作必须带这个 snapshotId；坐标默认按这张截图的像素（coordinateSpace），文本里会列出截图的宽高和缩放。' +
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
        screenshotMaxEdge: { type: 'integer', minimum: 1, maximum: 8192, description: '截图最长边上限（像素）' },
        maxElements: { type: 'integer', minimum: 1, maximum: 10000, description: '本次快照最多遍历的元素数，默认 1200；界面很小时可调小' },
        maxDepth: { type: 'integer', minimum: 1, maximum: 100, description: '本次快照的最大树深度，默认 64；菜单/深树可调大调小' }
      },
      required: ['app'],
      additionalProperties: false
    },
    annotations: readOnly
  },
  {
    kind: 'list_actions',
    name: 'computer_list_actions',
    title: '列出元素支持的动作',
    description: '列出最近一次 computer_snapshot 里某个元素支持的无障碍动作（Invoke/Select/Toggle/Expand/SetValue/Scroll/Overscroll…）以及快照文本里的 Secondary Actions。只需 snapshotId 和 elementIndex，不读界面。',
    inputSchema: {
      type: 'object',
      properties: { ...snapshotProperty, ...elementProperty },
      required: ['snapshotId', 'elementIndex'],
      additionalProperties: false
    },
    annotations: readOnly
  },
  {
    kind: 'batch',
    name: 'computer_batch',
    title: '批量执行桌面动作',
    description:
      '按顺序执行最多 20 个桌面动作，一步失败即停；每步写 kind（click/move/secondary_action/scroll/drag/type/key/hotkey/paste/set_value/snapshot）和 args（参数与同名 computer_* 工具一致）。顶层 app 会补到没写 app 的步骤；步骤里产生的快照 id 会自动补到后续需要快照的步骤（也可在 args 里显式传 snapshotId）。动作默认 observe:"none"，需要某步返回界面就在它的 args 里传 observe:"tree"/"screenshot"；snapshot 步骤总是返回快照。',
    inputSchema: {
      type: 'object',
      properties: {
        app: { type: 'string', description: '默认应用；步骤 args.app 可覆盖' },
        steps: {
          type: 'array',
          minItems: 1,
          maxItems: 20,
          items: {
            type: 'object',
            properties: {
              kind: { type: 'string', enum: ['click', 'move', 'secondary_action', 'scroll', 'drag', 'type', 'key', 'hotkey', 'paste', 'set_value', 'select_text', 'snapshot'] },
              args: { type: 'object' }
            },
            required: ['kind'],
            additionalProperties: false
          }
        }
      },
      required: ['steps'],
      additionalProperties: false
    },
    annotations: acts
  },
  {
    kind: 'click',
    name: 'computer_click',
    title: '点击应用元素或坐标',
    description:
      `点击一个元素（优先）或坐标，可双击、右键、中键。坐标默认按最近一次 computer_snapshot 的截图像素换算（coordinateSpace 可改 window 或 relative）；带 elementIndex 或截图/相对坐标时必须带 snapshotId（只有 coordinateSpace:"window" 且给窗口像素时可不带）。${snapshotHint} ` +
      `优先点元素：普通应用能走无障碍 Invoke/Select/Toggle 就不会发鼠标消息；UWP/ApplicationFrameHost 元素默认改发后台鼠标消息，避免 Invoke 把窗口激活。坐标点击、双击、右键和中键默认向目标窗口发送 WM_* 鼠标消息，在后台完成，不移动真实鼠标。带修饰键的点击需要真实键盘，默认会返回 background_unavailable。${restoreHint} 动作默认只回执（observe:"none"），需要马上确认界面时传 observe:"tree" 或 "screenshot"。`,
    inputSchema: {
      type: 'object',
      properties: {
        ...appProperty,
        ...elementProperty,
        ...pointProperties,
        ...coordinateSpaceProperty,
        ...snapshotProperty,
        ...observeProperty,
        clickCount: { type: 'integer', minimum: 1, maximum: 10, description: '点击次数，默认 1；2 是双击' },
        mouseButton: { type: 'string', enum: ['left', 'right', 'middle'], description: '默认左键' },
        modifiers: { type: 'string', description: '点击时按住的修饰键，如 ctrl、ctrl+shift、alt；后台无法合成真实修饰键，默认返回 background_unavailable' },
        holdMs: { type: 'integer', minimum: 0, maximum: 5000, description: '每次按下到抬起的毫秒数（长按）；省略用运行时默认节奏' },
        ...windowProperties,
        ...restoreProperty
      },
      required: ['app'],
      additionalProperties: false
    },
    annotations: acts
  },
  {
    kind: 'move',
    name: 'computer_move',
    title: '悬停鼠标',
    description:
      `把鼠标悬停到一个元素或坐标上，不点击。默认向目标窗口发送后台 WM_MOUSEMOVE，不移动真实鼠标；需要真实悬停（悬停菜单、tooltip）时，只有用户明确同意后才把 restoreWindow 设为 true：会把真实鼠标移到该点并且不恢复原位置。${snapshotHint} 动作默认只回执（observe:"none"）。`,
    inputSchema: {
      type: 'object',
      properties: {
        ...appProperty,
        ...elementProperty,
        ...pointProperties,
        ...coordinateSpaceProperty,
        ...snapshotProperty,
        ...observeProperty,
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
    description: `对一个元素执行快照里列出的次级无障碍动作（例如 Expand、Collapse、Select、ShowMenu）。动作名必须来自元素行的 Secondary Actions，并带最新快照的 snapshotId。${snapshotHint} 动作默认只回执（observe:"none"）。`,
    inputSchema: {
      type: 'object',
      properties: { ...appProperty, ...elementProperty, action: { type: 'string', description: '快照里该元素列出的动作名' }, ...snapshotProperty, ...observeProperty, ...windowProperties, ...restoreProperty },
      required: ['app', 'elementIndex', 'action', 'snapshotId'],
      additionalProperties: false
    },
    annotations: acts
  },
  {
    kind: 'scroll',
    name: 'computer_scroll',
    title: '滚动应用元素或坐标',
    description:
      `滚动一个可滚动元素或坐标。优先走无障碍 ScrollPattern（direction/pages 方式）；否则默认向目标窗口发送后台滚轮消息，不移动真实鼠标。可用 direction + pages，或精确的 deltaLinesX/deltaLinesY（-10..10，正数显示上方/左侧内容，两者二选一）。坐标默认按最近一次 computer_snapshot 的截图像素换算（coordinateSpace 可改 window 或 relative）；带 elementIndex 或截图/相对坐标时必须带 snapshotId。${snapshotHint}${restoreHint} 动作默认只回执（observe:"none"）。`,
    inputSchema: {
      type: 'object',
      properties: {
        ...appProperty,
        ...elementProperty,
        ...pointProperties,
        ...coordinateSpaceProperty,
        ...snapshotProperty,
        ...observeProperty,
        direction: { type: 'string', enum: ['up', 'down', 'left', 'right'], description: '按方向滚动；与 deltaLinesX/deltaLinesY 二选一' },
        pages: { type: 'number', exclusiveMinimum: 0, maximum: 100, description: '滚动页数，默认 1；只能和 direction 一起用' },
        deltaLinesX: { type: 'integer', minimum: -10, maximum: 10, description: '水平行增量（-10..10，正数向左/显示左侧内容）' },
        deltaLinesY: { type: 'integer', minimum: -10, maximum: 10, description: '垂直行增量（-10..10，正数向上/显示上方内容）' },
        ...windowProperties,
        ...restoreProperty
      },
      required: ['app'],
      additionalProperties: false
    },
    annotations: acts
  },
  {
    kind: 'drag',
    name: 'computer_drag',
    title: '在应用里拖拽',
    description:
      `从一个元素拖到另一个元素，或从一组坐标拖到另一组。默认向起点控件发送 WM_LBUTTONDOWN、多次 WM_MOUSEMOVE 和 WM_LBUTTONUP，在后台完成，不移动真实鼠标。坐标默认按最近一次 computer_snapshot 的截图像素换算（coordinateSpace 可改 window 或 relative）；元素拖拽或截图/相对坐标必须带 snapshotId。${snapshotHint}${restoreHint} 动作默认只回执（observe:"none"）。`,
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
        mouseButton: { type: 'string', enum: ['left', 'right', 'middle'], description: '拖拽用的鼠标键，默认左键' },
        modifiers: { type: 'string', description: '拖拽时可按住的修饰键，如 ctrl、shift；后台拖拽不支持修饰键，会返回 background_unavailable' },
        durationMs: { type: 'integer', minimum: 1, maximum: 5000, description: '拖拽总时长（毫秒）；省略按每步 20ms 的默认节奏' },
        steps: { type: 'integer', minimum: 1, maximum: 240, description: '拖拽移动步数；省略为 12 步' },
        ...coordinateSpaceProperty,
        ...snapshotProperty,
        ...observeProperty,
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
      `把文字输入当前焦点，或直接输入到指定元素。给 elementIndex 时优先走该输入框的无障碍/原生控件写入，在后台完成，并必须带 snapshotId；不给元素则向目标窗口当前焦点输入，默认不抢前台，目标没有可写入的焦点时返回 background_unavailable。${snapshotHint}${restoreHint} 动作默认只回执（observe:"none"）。`,
    inputSchema: {
      type: 'object',
      properties: { ...appProperty, text: { type: 'string', description: '要输入的文字' }, ...elementProperty, ...snapshotProperty, ...observeProperty, ...windowProperties, ...restoreProperty },
      required: ['app', 'text'],
      additionalProperties: false
    },
    annotations: acts
  },
  {
    kind: 'key',
    name: 'computer_key',
    title: '按一个键',
    description: `向目标窗口的当前焦点按一个键，如 Return、Escape、Tab、方向键、普通字符。默认向该控件发送后台 WM_KEYDOWN/CHAR/KEYUP 消息，不抢前台、不移动鼠标；控件不接受后台消息时返回 background_unavailable。${restoreHint} 动作默认只回执（observe:"none"）。`,
    inputSchema: {
      type: 'object',
      properties: {
        ...appProperty,
        key: { type: 'string', description: '单个键名，如 Return、Escape、Tab、Backspace、Delete、Left' },
        allowSystemShortcut: { type: 'boolean', description: '允许可能关闭应用、锁屏或打开任务管理器的系统快捷键；默认拒绝' },
        ...snapshotProperty,
        ...observeProperty,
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
    description: `向目标窗口的当前焦点按组合键，如 Ctrl+s、Ctrl+Shift+T。默认向该控件发送后台 WM_KEYDOWN/KEYUP 消息，不抢前台、不移动鼠标；依赖全局按键状态的应用可能不接受，此时返回 background_unavailable。系统级危险组合键默认拒绝。${restoreHint} 动作默认只回执（observe:"none"）。`,
    inputSchema: {
      type: 'object',
      properties: {
        ...appProperty,
        key: { type: 'string', description: '组合键，如 Ctrl+s、Ctrl+Shift+T' },
        allowSystemShortcut: { type: 'boolean', description: '允许可能关闭应用、锁屏或打开任务管理器的系统快捷键；默认拒绝' },
        ...snapshotProperty,
        ...observeProperty,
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
    description: `把文字放进剪贴板并按 Ctrl+V 粘贴到目标窗口的当前焦点。会临时改写剪贴板并在之后恢复。粘贴依赖键盘焦点，默认不会把目标窗口带到前台；目标没有焦点时返回 background_unavailable。${restoreHint} 动作默认只回执（observe:"none"）。`,
    inputSchema: {
      type: 'object',
      properties: { ...appProperty, text: { type: 'string', description: '要粘贴的完整文字' }, ...snapshotProperty, ...observeProperty, ...windowProperties, ...restoreProperty },
      required: ['app', 'text'],
      additionalProperties: false
    },
    annotations: acts
  },
  {
    kind: 'set_value',
    name: 'computer_set_value',
    title: '设置元素的值',
    description: `直接设置一个可写元素的值（文本框、组合框），不经过真实键盘，通常可在后台完成。元素必须支持 Value/RangeValue 写入，并带最新快照的 snapshotId。${snapshotHint} 动作默认只回执（observe:"none"）。`,
    inputSchema: {
      type: 'object',
      properties: { ...appProperty, ...elementProperty, value: { type: 'string', description: '要设置的新值' }, ...snapshotProperty, ...observeProperty, ...windowProperties, ...restoreProperty },
      required: ['app', 'elementIndex', 'value', 'snapshotId'],
      additionalProperties: false
    },
    annotations: acts
  },
  {
    kind: 'select_text',
    name: 'computer_select_text',
    title: '选中元素里的文字',
    description: `在支持 UI Automation TextPattern 的文本控件里找到一段文字并选中，或把光标放到它前面/后面（selectionType: text | cursor_before | cursor_after）。元素必须来自最新快照并带 snapshotId；选中/定位后会回读确认。${snapshotHint} 动作默认只回执（observe:"none"）。`,
    inputSchema: {
      type: 'object',
      properties: {
        ...appProperty,
        ...elementProperty,
        text: { type: 'string', description: '要选中的字面文字' },
        selectionType: { type: 'string', enum: ['text', 'cursor_before', 'cursor_after'], description: '默认 text：选中这段文字；cursor_before/cursor_after：把光标放到它前面/后面' },
        ...snapshotProperty,
        ...observeProperty,
        ...windowProperties,
        ...restoreProperty
      },
      required: ['app', 'elementIndex', 'text', 'snapshotId'],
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
        return `elementIndex 已过期或不在最新快照里：${error.message}。重新 computer_snapshot 并使用新的索引和 snapshotId。`
      case 'stale_snapshot':
        return `快照 id 不对（不是最新快照，或动作前没有快照）：${error.message}。先 computer_snapshot 并把返回的 snapshotId 原样带上；界面变化后重新快照。`
      case 'snapshot_required':
        return `这个动作需要先 computer_snapshot：${error.message}。快照后用返回的 snapshotId，坐标/元素都按最新快照来。`
      case 'screenshot_required':
        return `这个坐标动作需要最近一次快照的截图来换算：${error.message}。重新 computer_snapshot（不要 noScreenshot），或显式传 coordinateSpace:"window" 并提供窗口像素。`
      case 'window_changed':
        return `快照之后窗口尺寸变了，旧截图的坐标和旧元素都不再可靠：${error.message}。重新 computer_list_windows 和 computer_snapshot 再做。`
      case 'invalid_argument':
        return `参数不对：${error.message}。检查坐标是否在截图/窗口范围内；relative 坐标是 0–999 的整数。`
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

function imageOf(result: Pick<ComputerActionResult, 'screenshot'>): ToolOutcome['image'] {
  const screenshot = result.screenshot
  if (!screenshot?.data) return undefined
  return { data: screenshot.data, mimeType: screenshot.format === 'jpeg' ? 'image/jpeg' : 'image/png' }
}

function snapshotText(result: Pick<ComputerActionResult, 'snapshot' | 'screenshot' | 'screenshotStatus'>, headline?: string): string {
  const snapshot = result.snapshot
  if (!snapshot) {
    return [
      ...(headline ? [headline] : []),
      '动作已派发，未验证。需要确认界面时重新 computer_snapshot，或动作时传 observe:"tree" 或 observe:"screenshot"（会返回新快照）。'
    ].join('\n')
  }
  const window = snapshot.window.title ? `“${snapshot.window.title}”` : '(无标题窗口)'
  const id = snapshot.window.id !== null ? `，窗口 id ${snapshot.window.id}` : ''
  const screenshot =
    result.screenshot
      ? `截图 ${result.screenshot.width}×${result.screenshot.height} 已附上（窗口 ${Math.round(snapshot.window.width)}×${Math.round(snapshot.window.height)}，缩放 ${result.screenshot.scale.toFixed(3)}）。坐标默认按截图像素（coordinateSpace:"screenshot"）；也可传 "window" 用窗口像素，或 "relative" 用 0–999 千分比。`
      : result.screenshotStatus?.state === 'failed'
        ? `截图失败：${result.screenshotStatus.message}`
        : '未截图。'
  return [
    ...(headline ? [headline] : []),
    `快照 id：${snapshot.id}`,
    `应用：${snapshot.app.name}（pid ${snapshot.app.pid}）`,
    `窗口：${window}${id}`,
    '',
    snapshot.treeText,
    '',
    `元素列表即上面的行（每行开头的数字是 elementIndex），共 ${snapshot.elementCount} 个。elementIndex 只对这一次快照有效，元素动作、截图坐标和相对坐标动作必须带上上面的快照 id（snapshotId）；界面变化后重新 computer_snapshot。${screenshot}`
  ].join('\n')
}

function actionText(result: ComputerActionResult, elementIndex?: number): string {
  const action = result.action
  const path =
    action?.path === 'synthetic'
      ? '已用真实鼠标/键盘派发'
      : action?.path === 'clipboard'
        ? '已通过剪贴板派发'
        : '已通过无障碍接口派发'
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
  // 最近快照的元素动作只留在本 MCP 进程里，list_actions 按 snapshotId 查，不额外读界面。
  const knownSnapshots = new Map<string, ComputerSnapshot>()
  function rememberSnapshot(snapshot: ComputerSnapshot): void {
    knownSnapshots.delete(snapshot.id)
    knownSnapshots.set(snapshot.id, snapshot)
    while (knownSnapshots.size > 8) {
      const oldest = knownSnapshots.keys().next().value
      if (oldest === undefined) break
      knownSnapshots.delete(oldest)
    }
  }

  async function run(kind: ComputerToolKind, args: Record<string, unknown>, rpc: RpcConnection): Promise<ToolOutcome> {
    const target = { ...(args.windowId !== undefined ? { windowId: args.windowId as number } : {}), ...(args.windowIndex !== undefined ? { windowIndex: args.windowIndex as number } : {}) }
    const restore = { ...(args.restoreWindow !== undefined ? { restoreWindow: args.restoreWindow as boolean } : {}) }
    const snapshotId = args.snapshotId as string | undefined
    const observe = args.observe as ComputerActionObserve | undefined
    const coordinateSpace = args.coordinateSpace !== undefined ? { coordinateSpace: args.coordinateSpace as ComputerCoordinateSpace } : {}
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
          ...(args.screenshotMaxEdge !== undefined ? { screenshotMaxEdge: args.screenshotMaxEdge as number } : {}),
          ...(args.maxElements !== undefined ? { maxElements: args.maxElements as number } : {}),
          ...(args.maxDepth !== undefined ? { maxDepth: args.maxDepth as number } : {})
        })
        rememberSnapshot(result.snapshot)
        return { text: snapshotText(result), ...(imageOf(result) ? { image: imageOf(result)! } : {}) }
      }
      case 'list_actions': {
        const snapshot = knownSnapshots.get(args.snapshotId as string)
        if (!snapshot) {
          return { text: `找不到快照 ${args.snapshotId} 的元素动作列表（快照可能来自别的进程或已过期）；重新 computer_snapshot 再用新的 snapshotId 调。`, isError: true }
        }
        const element = snapshot.elements.find((candidate) => candidate.index === args.elementIndex)
        if (!element) {
          return { text: `elementIndex ${args.elementIndex} 不在快照 ${args.snapshotId} 里；重新 computer_snapshot 并使用新的索引。`, isError: true }
        }
        const noisy = new Set(['Invoke', 'ScrollToVisible', 'ShowMenu'])
        const secondary = element.actions.filter((action) => !noisy.has(action))
        return {
          text: [
            `元素 ${element.index}（${element.role}${element.name ? ` ${element.name}` : ''}）支持的动作：${element.actions.length > 0 ? element.actions.join('、') : '无'}`,
            `快照里的 Secondary Actions：${secondary.length > 0 ? secondary.join('、') : '无'}`
          ].join('\n')
        }
      }
      case 'click': {
        const action = {
          kind: 'click' as const,
          ...(args.elementIndex !== undefined ? { elementIndex: args.elementIndex as number } : {}),
          ...(args.x !== undefined ? { x: args.x as number, y: args.y as number } : {}),
          ...coordinateSpace,
          ...(args.clickCount !== undefined ? { clickCount: args.clickCount as number } : {}),
          ...(args.mouseButton !== undefined ? { mouseButton: args.mouseButton as 'left' | 'right' | 'middle' } : {}),
          ...(args.modifiers !== undefined ? { modifiers: args.modifiers as string } : {}),
          ...(args.holdMs !== undefined ? { holdMs: args.holdMs as number } : {})
        }
        return actionOutcome(await act(rpc, args.app as string, action, target, restore, snapshotId, observe), args.elementIndex as number | undefined)
      }
      case 'move': {
        const action = {
          kind: 'mouseMove' as const,
          ...(args.elementIndex !== undefined ? { elementIndex: args.elementIndex as number } : {}),
          ...(args.x !== undefined ? { x: args.x as number, y: args.y as number } : {}),
          ...coordinateSpace
        }
        return actionOutcome(await act(rpc, args.app as string, action, target, restore, snapshotId, observe), args.elementIndex as number | undefined)
      }
      case 'secondary_action':
        return actionOutcome(
          await act(rpc, args.app as string, { kind: 'secondaryAction', elementIndex: args.elementIndex as number, action: args.action as string }, target, restore, snapshotId, observe),
          args.elementIndex as number
        )
      case 'scroll': {
        const action = {
          kind: 'scroll' as const,
          ...(args.elementIndex !== undefined ? { elementIndex: args.elementIndex as number } : {}),
          ...(args.x !== undefined ? { x: args.x as number, y: args.y as number } : {}),
          ...coordinateSpace,
          ...(args.direction !== undefined ? { direction: args.direction as 'up' | 'down' | 'left' | 'right' } : {}),
          ...(args.pages !== undefined ? { pages: args.pages as number } : {}),
          ...(args.deltaLinesX !== undefined ? { deltaLinesX: args.deltaLinesX as number } : {}),
          ...(args.deltaLinesY !== undefined ? { deltaLinesY: args.deltaLinesY as number } : {})
        }
        return actionOutcome(await act(rpc, args.app as string, action, target, restore, snapshotId, observe), args.elementIndex as number | undefined)
      }
      case 'drag': {
        const dragOptions = {
          ...(args.mouseButton !== undefined ? { mouseButton: args.mouseButton as 'left' | 'right' | 'middle' } : {}),
          ...(args.modifiers !== undefined ? { modifiers: args.modifiers as string } : {}),
          ...(args.durationMs !== undefined ? { durationMs: args.durationMs as number } : {}),
          ...(args.steps !== undefined ? { steps: args.steps as number } : {})
        }
        const action = args.fromElementIndex !== undefined
          ? { kind: 'drag' as const, fromElementIndex: args.fromElementIndex as number, toElementIndex: args.toElementIndex as number, ...dragOptions }
          : {
              kind: 'drag' as const,
              fromX: args.fromX as number,
              fromY: args.fromY as number,
              toX: args.toX as number,
              toY: args.toY as number,
              ...coordinateSpace,
              ...dragOptions
            }
        return actionOutcome(await act(rpc, args.app as string, action, target, restore, snapshotId, observe))
      }
      case 'type': {
        const action = {
          kind: 'typeText' as const,
          text: args.text as string,
          ...(args.elementIndex !== undefined ? { elementIndex: args.elementIndex as number } : {})
        }
        return actionOutcome(await act(rpc, args.app as string, action, target, restore, snapshotId, observe), args.elementIndex as number | undefined)
      }
      case 'key':
        return actionOutcome(
          await act(rpc, args.app as string, { kind: 'pressKey', key: args.key as string, ...(args.allowSystemShortcut !== undefined ? { allowSystemShortcut: args.allowSystemShortcut as boolean } : {}) }, target, restore, snapshotId, observe)
        )
      case 'hotkey':
        return actionOutcome(
          await act(rpc, args.app as string, { kind: 'hotkey', key: args.key as string, ...(args.allowSystemShortcut !== undefined ? { allowSystemShortcut: args.allowSystemShortcut as boolean } : {}) }, target, restore, snapshotId, observe)
        )
      case 'paste':
        return actionOutcome(await act(rpc, args.app as string, { kind: 'pasteText', text: args.text as string }, target, restore, snapshotId, observe))
      case 'set_value':
        return actionOutcome(
          await act(rpc, args.app as string, { kind: 'setValue', elementIndex: args.elementIndex as number, value: args.value as string }, target, restore, snapshotId, observe),
          args.elementIndex as number
        )
      case 'select_text': {
        const action = {
          kind: 'selectText' as const,
          elementIndex: args.elementIndex as number,
          text: args.text as string,
          ...(args.selectionType !== undefined ? { selectionType: args.selectionType as 'text' | 'cursor_before' | 'cursor_after' } : {})
        }
        return actionOutcome(await act(rpc, args.app as string, action, target, restore, snapshotId, observe), args.elementIndex as number)
      }
      case 'wait':
        return await waitFor(rpc, args as WaitArgs)
      case 'batch': {
        const steps = args.steps as Array<{ kind: ComputerToolKind; args?: Record<string, unknown> }>
        const batchApp = args.app as string | undefined
        const parts: string[] = []
        let latestSnapshotId: string | undefined
        let lastImage: ToolOutcome['image']
        let failed = false
        for (let index = 0; index < steps.length; index++) {
          const step = steps[index]
          if (!step) continue
          const kind = step.kind
          if (kind === 'batch' || kind === 'wait' || kind === 'list_apps' || kind === 'list_windows' || kind === 'launch_app') {
            parts.push(`第 ${index + 1} 步（${kind}）：不支持在 batch 里执行这个工具。`)
            failed = true
            break
          }
          const rawArgs: Record<string, unknown> = { ...(step.args ?? {}) }
          if (rawArgs.app === undefined && batchApp !== undefined) rawArgs.app = batchApp
          if (rawArgs.snapshotId === undefined && latestSnapshotId !== undefined && SNAPSHOT_ACTION_KINDS.has(kind)) rawArgs.snapshotId = latestSnapshotId
          const parsed = COMPUTER_ARGUMENTS[kind].safeParse(rawArgs)
          if (!parsed.success) {
            parts.push(`第 ${index + 1} 步（${kind}）参数不对：${parsed.error.issues.map((issue) => `${issue.path.join('.') || '参数'} ${issue.message}`).join('；')}`)
            failed = true
            break
          }
          const outcome = await run(kind, parsed.data, rpc)
          parts.push(`第 ${index + 1} 步（${kind}）：${outcome.text}`)
          if (outcome.image) lastImage = outcome.image
          const snapshotMatch = /快照 id：([^\s\n]+)/.exec(outcome.text)
          if (snapshotMatch) latestSnapshotId = snapshotMatch[1]
          if (outcome.isError) {
            failed = true
            break
          }
        }
        return { text: parts.join('\n\n'), ...(lastImage ? { image: lastImage } : {}), ...(failed ? { isError: true } : {}) }
      }
    }
  }

  function actionOutcome(result: ComputerActionResult, elementIndex?: number): ToolOutcome {
    const image = imageOf(result)
    if (result.snapshot) rememberSnapshot(result.snapshot)
    return { text: actionText(result, elementIndex), ...(image ? { image } : {}) }
  }

  function act(
    rpc: RpcConnection,
    app: string,
    action: Record<string, unknown>,
    target: Record<string, number>,
    restore: Record<string, boolean>,
    snapshotId?: string,
    observe?: ComputerActionObserve
  ): Promise<ComputerActionResult> {
    const mode = observe ?? 'none'
    return rpc.call('computer.action', {
      app,
      action: action as ComputerAction,
      ...(snapshotId !== undefined ? { snapshotId } : {}),
      observe: mode,
      ...target,
      ...restore,
      // Only an explicit screenshot observation asks the sidecar for a picture.
      ...(mode === 'screenshot' ? {} : { noScreenshot: true })
    })
  }

  return {
    call: (kind, args) =>
      withCore((rpc) => run(kind, args, rpc)).catch((error: unknown) => ({ text: failureText(error), isError: true }))
  }
}

