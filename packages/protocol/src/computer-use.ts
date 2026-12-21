import { z } from 'zod'

// 操作系统级 computer-use：读取并操作本机其他应用的无障碍树、窗口与截图。
// 与应用内 desktop.*（Antumi 自己的窗口）分开命名，避免模型把两者混为一谈。

// 截图跨进程以 base64 传输；运行时本身会把大窗口降采样，这里再设一道硬上限。
export const COMPUTER_MAX_SCREENSHOT_BYTES = 8 * 1024 * 1024
export const COMPUTER_WAIT_DEFAULT_TIMEOUT_MS = 10_000
export const COMPUTER_WAIT_MAX_TIMEOUT_MS = 120_000

const NonNegativeInteger = z.number().int().nonnegative()
const FiniteNumber = z.number().finite()

// 坐标约定：省略时按最近一次返回给模型的截图（像素）；window 是窗口内像素，relative 是 0–999 的千分比。
export const ComputerCoordinateSpace = z.enum(['window', 'screenshot', 'relative'])
export type ComputerCoordinateSpace = z.infer<typeof ComputerCoordinateSpace>

// 动作后的界面观察：none 不读界面，tree 只读无障碍树，screenshot 读树并截图。
export const ComputerActionObserve = z.enum(['none', 'tree', 'screenshot'])
export type ComputerActionObserve = z.infer<typeof ComputerActionObserve>

// 一个可被控制的应用。bundleId 在 Windows 上就是进程名。
export const ComputerApp = z.object({
  name: z.string().max(500),
  bundleId: z.string().max(500).nullable(),
  pid: z.number().int().positive()
})
export type ComputerApp = z.infer<typeof ComputerApp>

export const ComputerFrame = z.object({
  x: FiniteNumber,
  y: FiniteNumber,
  width: z.number().finite().nonnegative(),
  height: z.number().finite().nonnegative()
})
export type ComputerFrame = z.infer<typeof ComputerFrame>

// 一台显示器的虚拟屏幕范围与缩放。id 是设备的稳定名（Windows 为 \\.\DISPLAY1），
// 用户选择“允许操作的显示器”时存 id 而不是 index，拔插显示器后 index 会重排。
export const ComputerMonitor = z.object({
  index: z.number().int().nonnegative(),
  id: z.string().max(200),
  primary: z.boolean(),
  x: FiniteNumber,
  y: FiniteNumber,
  width: z.number().finite().nonnegative(),
  height: z.number().finite().nonnegative(),
  workArea: ComputerFrame,
  dpi: z.number().int().positive().nullable(),
  scale: z.number().finite().positive().nullable()
})
export type ComputerMonitor = z.infer<typeof ComputerMonitor>

// 一个顶层窗口。id 是 agent 后续动作应沿用的窗口句柄，比 index 可靠。
export const ComputerWindow = z.object({
  id: z.number().int().nullable(),
  index: z.number().int().nonnegative().nullable(),
  title: z.string().max(2000),
  x: FiniteNumber.nullable(),
  y: FiniteNumber.nullable(),
  width: z.number().finite().nonnegative(),
  height: z.number().finite().nonnegative(),
  isMinimized: z.boolean().nullable(),
  isOffscreen: z.boolean().nullable(),
  screenIndex: z.number().int().nullable(),
  // 旧宿主没有这两项；有值时用于设置页显示目标窗口所在显示器与缩放。
  monitorId: z.string().max(200).nullable().optional(),
  dpi: z.number().int().positive().nullable().optional()
})
export type ComputerWindow = z.infer<typeof ComputerWindow>

// snapshot 里的一条元素记录。index 只在生成它的那次 snapshot 内有效。
export const ComputerElement = z.object({
  index: NonNegativeInteger,
  role: z.string().max(200),
  // Accessible names can be page text; keep a generous bound so one long label does not fail a snapshot.
  name: z.string().max(20_000),
  value: z.string().max(20_000).nullable(),
  automationId: z.string().max(2000).nullable(),
  controlType: z.string().max(200).nullable(),
  className: z.string().max(2000).nullable(),
  isDisabled: z.boolean(),
  isSelected: z.boolean(),
  frame: ComputerFrame.nullable(),
  actions: z.array(z.string().max(200)).max(100)
})
export type ComputerElement = z.infer<typeof ComputerElement>

export const ComputerTruncation = z.object({
  truncated: z.boolean(),
  maxNodes: z.number().int().positive().optional(),
  maxDepth: z.number().int().positive().optional(),
  maxDepthReached: z.boolean().optional()
})
export type ComputerTruncation = z.infer<typeof ComputerTruncation>

// treeText 是给模型读的紧凑文本树，元素行以 elementIndex 开头；elements 是动作定位用的元数据。
export const ComputerSnapshot = z.object({
  id: z.string().max(200),
  app: ComputerApp,
  window: ComputerWindow,
  coordinateSpace: z.literal('window'),
  treeText: z.string().max(2_000_000),
  elementCount: NonNegativeInteger,
  elements: z.array(ComputerElement).max(2_000),
  focusedElementId: NonNegativeInteger.nullable(),
  // 以 (disabled) 渲染的元素索引，供 computer_wait 的 enabled 条件判断。
  disabledElementIndexes: z.array(NonNegativeInteger).optional(),
  truncation: ComputerTruncation.optional()
})
export type ComputerSnapshot = z.infer<typeof ComputerSnapshot>

export const ComputerScreenshot = z.object({
  // 大截图的 base64；省略时看 screenshotStatus。
  data: z.string().max(Math.ceil(COMPUTER_MAX_SCREENSHOT_BYTES / 3) * 4).optional(),
  format: z.enum(['png', 'jpeg']),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  scale: z.number().finite().positive()
})
export type ComputerScreenshot = z.infer<typeof ComputerScreenshot>

export const ComputerScreenshotStatus = z.union([
  z.object({ state: z.literal('captured') }),
  z.object({ state: z.literal('skipped'), reason: z.literal('no_screenshot_flag') }),
  z.object({ state: z.literal('failed'), code: z.string().max(80), message: z.string().max(2000) })
])
export type ComputerScreenshotStatus = z.infer<typeof ComputerScreenshotStatus>

export const ComputerSnapshotResult = z.object({
  snapshot: ComputerSnapshot,
  screenshot: ComputerScreenshot.nullable(),
  screenshotStatus: ComputerScreenshotStatus
})
export type ComputerSnapshotResult = z.infer<typeof ComputerSnapshotResult>

export const ComputerActionVerification = z.object({
  state: z.enum(['verified', 'unverified']),
  property: z.enum(['focusedText', 'elementText', 'selection', 'value']).optional(),
  reason: z.string().max(200).optional()
})
export type ComputerActionVerification = z.infer<typeof ComputerActionVerification>

// 动作实际怎么送达：accessibility 走 UIA，synthetic 走真实鼠标键盘，clipboard 走剪贴板粘贴。
export const ComputerActionMetadata = z.object({
  path: z.enum(['accessibility', 'synthetic', 'clipboard']),
  actionName: z.string().max(200).nullable(),
  fallbackReason: z.string().max(200).nullable(),
  delivery: z.enum(['background', 'foreground']).optional(),
  verification: ComputerActionVerification.optional()
})
export type ComputerActionMetadata = z.infer<typeof ComputerActionMetadata>

// 动作回执：observe 为 none 时不带 snapshot/screenshot/screenshotStatus。
export const ComputerActionResult = z.object({
  action: ComputerActionMetadata.optional(),
  snapshot: ComputerSnapshot.optional(),
  screenshot: ComputerScreenshot.nullable().optional(),
  screenshotStatus: ComputerScreenshotStatus.optional()
})
export type ComputerActionResult = z.infer<typeof ComputerActionResult>

export const ComputerSupportedActions = z.object({
  click: z.boolean(),
  typeText: z.boolean(),
  typeTextElement: z.boolean().optional(),
  pressKey: z.boolean(),
  hotkey: z.boolean(),
  pasteText: z.boolean(),
  scroll: z.boolean(),
  drag: z.boolean(),
  setValue: z.boolean(),
  performAction: z.boolean()
})

export const ComputerSupports = z.object({
  apps: z.object({ list: z.boolean(), bundleIds: z.boolean(), pids: z.boolean(), launch: z.boolean().optional() }),
  windows: z.object({ list: z.boolean(), targetById: z.boolean(), targetByIndex: z.boolean(), focus: z.boolean(), moveResize: z.boolean() }),
  observation: z.object({
    screenshot: z.boolean(),
    annotatedScreenshot: z.boolean(),
    elementFrames: z.boolean(),
    ocr: z.boolean(),
    treeDiff: z.boolean().optional(),
    disabledState: z.boolean().optional()
  }),
  actions: ComputerSupportedActions,
  surfaces: z.object({ menus: z.boolean(), dialogs: z.boolean(), dock: z.boolean(), menubar: z.boolean() }),
  input: z.object({ background: z.boolean() }).optional()
})
export type ComputerSupports = z.infer<typeof ComputerSupports>

// available=false 时 reason 说明是没开、不是该平台、辅助程序缺失还是权限不足。
export const ComputerCapabilities = z.object({
  available: z.boolean(),
  platform: z.string().max(40),
  provider: z.string().max(120),
  providerVersion: z.string().max(40),
  protocolVersion: z.number().int(),
  reason: z.string().max(2000).optional(),
  permissions: z
    .object({
      accessibility: z.boolean().nullable(),
      screenRecording: z.boolean().nullable()
    })
    .optional(),
  // 旧宿主没有这项；设置界面据此展示显示器与“允许范围”。空数组表示宿主没有提供枚举。
  monitors: z.array(ComputerMonitor).max(16).optional(),
  supports: ComputerSupports
})
export type ComputerCapabilities = z.infer<typeof ComputerCapabilities>

export const ComputerPermissions = z.object({
  platform: z.string().max(40),
  accessibility: z.boolean().nullable(),
  screenRecording: z.boolean().nullable(),
  note: z.string().max(2000).nullable()
})
export type ComputerPermissions = z.infer<typeof ComputerPermissions>

export const ComputerListAppsResult = z.object({ apps: z.array(ComputerApp).max(500) })
export type ComputerListAppsResult = z.infer<typeof ComputerListAppsResult>

export const ComputerListWindowsResult = z.object({
  app: ComputerApp,
  windows: z.array(ComputerWindow).max(200)
})
export type ComputerListWindowsResult = z.infer<typeof ComputerListWindowsResult>

export const ComputerLaunchResult = z.object({
  app: ComputerApp,
  // 应用本来就在运行时为 false：不会为了“启动”再开一个窗口。
  launched: z.boolean(),
  // 启动后实测的投递结果；background 表示没有把用户正在用的窗口挤到后面。
  delivery: z.enum(['background', 'foreground'])
})
export type ComputerLaunchResult = z.infer<typeof ComputerLaunchResult>

// 窗口定位：windowId 与 windowIndex 二选一；都不给由运行时取应用主窗口。
const WindowTarget = z.object({
  windowId: z.number().int().nullable().optional(),
  windowIndex: z.number().int().nonnegative().nullable().optional()
})

const ScreenshotOptions = z.object({
  noScreenshot: z.boolean().optional(),
  screenshotFormat: z.enum(['png', 'jpeg']).optional(),
  screenshotScale: z.number().finite().positive().max(1).optional(),
  screenshotMaxEdge: z.number().int().positive().max(8192).optional()
})

// Core 注入的显示器范围（ComputerMonitor.id）；空/缺省表示所有显示器。
// 不在 MCP 参数里暴露：范围只能由用户在设置里改，Agent 不能自己放宽。
const AllowedMonitors = z.array(z.string().trim().min(1).max(200)).max(16).optional()

const requireWindowTarget = (target: { windowId?: number | null; windowIndex?: number | null }): boolean =>
  !(target.windowId !== undefined && target.windowId !== null && target.windowIndex !== undefined && target.windowIndex !== null)

export const ComputerSnapshotParams = z
  .object({
    app: z.string().trim().min(1).max(500),
    ...WindowTarget.shape,
    restoreWindow: z.boolean().optional(),
    // 单次快照的遍历上限；省略用运行时默认值（1200 节点 / 64 层）。
    maxElements: z.number().int().min(1).max(10000).optional(),
    maxDepth: z.number().int().min(1).max(100).optional(),
    allowedMonitors: AllowedMonitors,
    ...ScreenshotOptions.shape
  })
  .superRefine((params, ctx) => {
    if (!requireWindowTarget(params)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'windowId 和 windowIndex 只能给一个' })
    }
  })
export type ComputerSnapshotParams = z.infer<typeof ComputerSnapshotParams>

// kind 区分动作；每个动作都按运行时真正接受的最小参数集建模。
export const ComputerAction = z.union([
  z
    .object({
      kind: z.literal('click'),
      elementIndex: NonNegativeInteger.optional(),
      x: FiniteNumber.optional(),
      y: FiniteNumber.optional(),
      coordinateSpace: ComputerCoordinateSpace.optional(),
      clickCount: z.number().int().min(1).max(10).optional(),
      mouseButton: z.enum(['left', 'right', 'middle']).optional(),
      modifiers: z.string().trim().max(100).optional(),
      // 每次按下到抬起的毫秒数；省略沿用运行时的普通点击节奏。
      holdMs: z.number().int().min(0).max(5000).optional()
    })
    .superRefine((action, ctx) => {
      const hasElement = action.elementIndex !== undefined
      const hasPoint = action.x !== undefined || action.y !== undefined
      if (hasElement === hasPoint || (hasPoint && (action.x === undefined || action.y === undefined))) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'click 需要 elementIndex，或同时给 x 和 y' })
      }
    }),
  z
    .object({
      kind: z.literal('mouseMove'),
      elementIndex: NonNegativeInteger.optional(),
      x: FiniteNumber.optional(),
      y: FiniteNumber.optional(),
      coordinateSpace: ComputerCoordinateSpace.optional()
    })
    .superRefine((action, ctx) => {
      const hasElement = action.elementIndex !== undefined
      const hasPoint = action.x !== undefined || action.y !== undefined
      if (hasElement === hasPoint || (hasPoint && (action.x === undefined || action.y === undefined))) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'mouseMove 需要 elementIndex，或同时给 x 和 y' })
      }
    }),
  z.object({
    kind: z.literal('secondaryAction'),
    elementIndex: NonNegativeInteger,
    action: z.string().trim().min(1).max(200)
  }),
  z
    .object({
      kind: z.literal('scroll'),
      elementIndex: NonNegativeInteger.optional(),
      x: FiniteNumber.optional(),
      y: FiniteNumber.optional(),
      coordinateSpace: ComputerCoordinateSpace.optional(),
      direction: z.enum(['up', 'down', 'left', 'right']).optional(),
      pages: z.number().finite().positive().max(100).optional(),
      // 精确行增量（-10..10，正数显示上方/左侧内容），与 direction/pages 二选一。
      deltaLinesX: z.number().int().min(-10).max(10).optional(),
      deltaLinesY: z.number().int().min(-10).max(10).optional()
    })
    .superRefine((action, ctx) => {
      const hasElement = action.elementIndex !== undefined
      const hasPoint = action.x !== undefined || action.y !== undefined
      if (hasElement === hasPoint || (hasPoint && (action.x === undefined || action.y === undefined))) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'scroll 需要 elementIndex，或同时给 x 和 y' })
      }
      const hasDirection = action.direction !== undefined
      const hasDelta = (action.deltaLinesX ?? 0) !== 0 || (action.deltaLinesY ?? 0) !== 0
      if (!hasDirection && !hasDelta) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'scroll 需要 direction，或 deltaLinesX/deltaLinesY 至少一个非零' })
      }
      if (hasDirection && hasDelta) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'scroll 的 direction/pages 与 deltaLinesX/deltaLinesY 只能二选一' })
      }
      if (action.pages !== undefined && !hasDirection) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'scroll 的 pages 只能和 direction 一起用' })
      }
    }),
  z
    .object({
      kind: z.literal('drag'),
      fromElementIndex: NonNegativeInteger.optional(),
      toElementIndex: NonNegativeInteger.optional(),
      fromX: FiniteNumber.optional(),
      fromY: FiniteNumber.optional(),
      toX: FiniteNumber.optional(),
      toY: FiniteNumber.optional(),
      coordinateSpace: ComputerCoordinateSpace.optional(),
      mouseButton: z.enum(['left', 'right', 'middle']).optional(),
      modifiers: z.string().trim().max(100).optional(),
      durationMs: z.number().int().min(1).max(5000).optional(),
      steps: z.number().int().min(1).max(240).optional()
    })
    .superRefine((action, ctx) => {
      const elements = action.fromElementIndex !== undefined && action.toElementIndex !== undefined
      const points = [action.fromX, action.fromY, action.toX, action.toY]
      const allPoints = points.every((value) => value !== undefined)
      const somePoints = points.some((value) => value !== undefined)
      if (elements === allPoints || (somePoints && !allPoints)) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'drag 需要 fromElementIndex 和 toElementIndex，或四个坐标都给出' })
      }
    }),
  z.object({
    kind: z.literal('typeText'),
    text: z.string().min(1).max(100_000),
    elementIndex: NonNegativeInteger.optional()
  }),
  z.object({
    kind: z.literal('selectText'),
    elementIndex: NonNegativeInteger,
    text: z.string().min(1).max(10_000),
    selectionType: z.enum(['text', 'cursor_before', 'cursor_after']).optional()
  }),
  z.object({
    kind: z.literal('pressKey'),
    key: z.string().trim().min(1).max(100),
    allowSystemShortcut: z.boolean().optional()
  }),
  z.object({
    kind: z.literal('hotkey'),
    key: z.string().trim().min(1).max(100),
    allowSystemShortcut: z.boolean().optional()
  }),
  z.object({ kind: z.literal('pasteText'), text: z.string().min(1).max(100_000) }),
  z.object({
    kind: z.literal('setValue'),
    elementIndex: NonNegativeInteger,
    value: z.string().max(1_000_000)
  })
])
export type ComputerAction = z.infer<typeof ComputerAction>

export const ComputerActionParams = z
  .object({
    app: z.string().trim().min(1).max(500),
    action: ComputerAction,
    // 元素动作必须带最新快照的 id；坐标动作带它时也校验，避免拿旧截图的几何去点。
    snapshotId: z.string().trim().min(1).max(200).optional(),
    // 不传时保持旧行为：动作后返回一棵新树（tool 层默认发 none，按需请求观察）。
    observe: ComputerActionObserve.optional(),
    ...WindowTarget.shape,
    restoreWindow: z.boolean().optional(),
    allowedMonitors: AllowedMonitors,
    ...ScreenshotOptions.shape
  })
  .superRefine((params, ctx) => {
    if (!requireWindowTarget(params)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'windowId 和 windowIndex 只能给一个' })
    }
  })
export type ComputerActionParams = z.infer<typeof ComputerActionParams>

export const ComputerWaitParams = z
  .object({
    app: z.string().trim().min(1).max(500),
    text: z.string().trim().min(1).max(1000).optional(),
    enabled: z.string().trim().min(1).max(1000).optional(),
    windowTitle: z.string().trim().min(1).max(1000).optional(),
    timeout: z.number().int().min(1).max(COMPUTER_WAIT_MAX_TIMEOUT_MS).optional(),
    ...WindowTarget.shape
  })
  .superRefine((params, ctx) => {
    if (!requireWindowTarget(params)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'windowId 和 windowIndex 只能给一个' })
    }
    if ([params.text, params.enabled, params.windowTitle].filter((value) => value !== undefined).length !== 1) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'text、enabled、windowTitle 必须且只能给一个' })
    }
  })
export type ComputerWaitParams = z.infer<typeof ComputerWaitParams>

// ---- 操作审计
// 只记录“对哪个应用做了哪类操作、结果如何”，不记录输入的文字、按键内容或截图。
// 审计用于设置页回溯和事后排查，不保存剪贴板/敏感字段内容。

export const COMPUTER_AUDIT_MAX_ENTRIES = 500

export const ComputerAuditOutcome = z.enum(['ok', 'refused', 'error'])
export type ComputerAuditOutcome = z.infer<typeof ComputerAuditOutcome>

export const ComputerAuditEntry = z.object({
  id: z.string().max(80),
  // ISO 8601；由 core 生成，显示时按本地时间格式化。
  at: z.string().max(40),
  // action、launch、snapshot、windows、apps、settings；旧客户端忽略未知值。
  method: z.string().max(40),
  app: z.string().max(500).nullable(),
  windowId: z.number().int().nullable(),
  // 动作类别（click、typeText、hotkey…）或其它方法名；不含文本、按键或元素值。
  action: z.string().max(40).nullable(),
  outcome: ComputerAuditOutcome,
  // 拒绝/失败时的错误码（sensitive_target、monitor_not_allowed…）。
  code: z.string().max(80).nullable(),
  detail: z.string().max(1000).nullable(),
  path: z.enum(['accessibility', 'synthetic', 'clipboard']).nullable(),
  delivery: z.enum(['background', 'foreground']).nullable()
})
export type ComputerAuditEntry = z.infer<typeof ComputerAuditEntry>

export const ComputerAuditResult = z.object({
  // 最新的在最前。
  entries: z.array(ComputerAuditEntry).max(COMPUTER_AUDIT_MAX_ENTRIES)
})
export type ComputerAuditResult = z.infer<typeof ComputerAuditResult>

// 用户允许操作的显示器 id；空数组表示所有显示器。
export const ComputerMonitorScope = z.object({
  monitors: z.array(z.string().max(200)).max(16)
})
export type ComputerMonitorScope = z.infer<typeof ComputerMonitorScope>
