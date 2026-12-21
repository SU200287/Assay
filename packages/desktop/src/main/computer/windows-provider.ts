import {
  COMPUTER_MAX_SCREENSHOT_BYTES,
  type ComputerAction,
  type ComputerActionParams,
  type ComputerActionResult,
  type ComputerApp,
  type ComputerCapabilities,
  type ComputerElement,
  type ComputerFrame,
  type ComputerLaunchResult,
  type ComputerListAppsResult,
  type ComputerListWindowsResult,
  type ComputerMonitor,
  type ComputerPermissions,
  type ComputerSnapshot,
  type ComputerSnapshotParams,
  type ComputerSnapshotResult,
  type ComputerWindow
} from '@antumi/protocol'
import { HostError } from '../browser/host-error'
import type { ComputerProvider } from './provider'
import { ComputerRuntime } from './runtime'
import { computerRuntimeScriptPath } from './runtime-path'

type Raw = Record<string, unknown>

type CachedSnapshot = {
  id: string
  windowId: number | null
  elements: Map<number, Raw>
  window: { width: number; height: number } | null
  screenshot: { width: number; height: number; scale: number } | null
}

export type ActionCoordinateSpace = 'window' | 'screenshot' | 'relative'

export type CoordinateReference = {
  windowWidth: number
  windowHeight: number
  screenshot: { width: number; height: number; scale: number } | null
}

const MAX_CACHE_ENTRIES = 20

type ComputerRequester = Pick<ComputerRuntime, 'request' | 'dispose'>

// 坐标动作未显式指定时按最近一次返回给模型的截图解释，和 DSH 的默认一致。
export function actionCoordinateSpace(action: ComputerAction): ActionCoordinateSpace | null {
  switch (action.kind) {
    case 'click':
    case 'scroll':
    case 'mouseMove':
      return action.x !== undefined && action.y !== undefined ? (action.coordinateSpace ?? 'screenshot') : null
    case 'drag':
      return action.fromX !== undefined && action.fromY !== undefined && action.toX !== undefined && action.toY !== undefined
        ? (action.coordinateSpace ?? 'screenshot')
        : null
    default:
      return null
  }
}

export function mapCoordinatePoint(space: ActionCoordinateSpace, x: number, y: number, reference: CoordinateReference): { x: number; y: number } {
  if (space === 'window') return { x, y }
  if (space === 'screenshot') {
    const screenshot = reference.screenshot
    if (!screenshot) {
      throw new HostError('screenshot_required', '最近一次快照没有截图，无法按截图像素换算；重新 computer_snapshot（不要 noScreenshot），或显式传 coordinateSpace:"window"')
    }
    if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || y < 0 || x >= screenshot.width || y >= screenshot.height) {
      throw new HostError('invalid_argument', `坐标 (${x}, ${y}) 超出截图 ${screenshot.width}×${screenshot.height}`)
    }
    if (!(screenshot.scale > 0)) {
      throw new HostError('screenshot_required', '最近一次快照的缩放信息无效；重新 computer_snapshot 再试')
    }
    return { x: x / screenshot.scale, y: y / screenshot.scale }
  }
  if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || x > 999 || y < 0 || y > 999) {
    throw new HostError('invalid_argument', `相对坐标需要 0–999 的整数，收到 (${x}, ${y})`)
  }
  return {
    x: Math.min(x / 1000 * reference.windowWidth, Math.max(0, reference.windowWidth - 1)),
    y: Math.min(y / 1000 * reference.windowHeight, Math.max(0, reference.windowHeight - 1))
  }
}

// Windows UI Automation provider: every call goes through one PowerShell serve process. The latest
// snapshot per app/window is kept so an action's elementIndex can be resolved to the runtimeId the
// sidecar matches against. Indexes are only valid for the snapshot that produced them.
export class WindowsComputerProvider implements ComputerProvider {
  private runtime: ComputerRequester | null = null
  private readonly cache = new Map<string, CachedSnapshot>()
  private readonly scriptPath: string | null
  private readonly createRuntime: (scriptPath: string) => ComputerRequester
  private capabilitiesValue: ComputerCapabilities | null = null

  constructor(
    scriptPath: string | null = computerRuntimeScriptPath(),
    createRuntime: (scriptPath: string) => ComputerRequester = (path) => new ComputerRuntime(path)
  ) {
    this.scriptPath = scriptPath
    this.createRuntime = createRuntime
  }

  async capabilities(): Promise<ComputerCapabilities> {
    if (this.capabilitiesValue) return this.capabilitiesValue
    if (!this.scriptPath) {
      return this.unavailable('没有找到桌面控制运行时 runtime.ps1；请重新安装应用')
    }
    const response = await this.call({ tool: 'handshake' })
    const raw = asRecord(response.capabilities)
    this.capabilitiesValue = {
      available: true,
      platform: 'win32',
      provider: typeof raw?.provider === 'string' ? raw.provider : 'assay-computer-use-windows',
      providerVersion: typeof raw?.providerVersion === 'string' ? raw.providerVersion : '1.0.0',
      protocolVersion: typeof raw?.protocolVersion === 'number' ? raw.protocolVersion : 1,
      permissions: { accessibility: null, screenRecording: null },
      ...(asArray(raw?.monitors).length > 0 ? { monitors: asArray(raw?.monitors).flatMap((monitor) => {
        const mapped = mapMonitor(asRecord(monitor))
        return mapped ? [mapped] : []
      }) } : {}),
      supports: (raw?.supports as ComputerCapabilities['supports']) ?? EMPTY_SUPPORTS
    }
    return this.capabilitiesValue
  }

  async permissions(_open: boolean): Promise<ComputerPermissions> {
    return {
      platform: 'win32',
      accessibility: null,
      screenRecording: null,
      note: 'Windows 使用 UI Automation，不需要额外的辅助功能或屏幕录制授权。'
    }
  }

  async listApps(allowedMonitors?: string[]): Promise<ComputerListAppsResult> {
    const response = await this.call({ tool: 'list_apps', allowedMonitors })
    return { apps: asArray(response.apps).flatMap((app) => (asRecord(app) ? [mapApp(app as Raw)] : [])) }
  }

  async listWindows(app: string, allowedMonitors?: string[]): Promise<ComputerListWindowsResult> {
    const response = await this.call({ tool: 'list_windows', app, allowedMonitors })
    return {
      app: mapApp(asRecord(response.app) ?? { name: app, pid: 0 }),
      windows: asArray(response.windows).flatMap((window) => {
        const raw = asRecord(window)
        return raw ? [mapWindow(raw)] : []
      })
    }
  }

  async launch(app: string, activate: boolean): Promise<ComputerLaunchResult> {
    const response = await this.call({ tool: 'launch_app', app, activate })
    return {
      app: mapApp(asRecord(response.app) ?? { name: app, pid: 0 }),
      launched: response.launched === true,
      delivery: response.delivery === 'foreground' ? 'foreground' : 'background'
    }
  }

  async snapshot(params: ComputerSnapshotParams): Promise<ComputerSnapshotResult> {
    const response = await this.call({
      tool: 'get_app_state',
      app: params.app,
      windowId: params.windowId,
      windowIndex: params.windowIndex,
      allowedMonitors: params.allowedMonitors,
      ...(params.maxElements !== undefined ? { max_nodes: params.maxElements } : {}),
      ...(params.maxDepth !== undefined ? { max_depth: params.maxDepth } : {}),
      ...screenshotOptions(params),
      restoreWindow: params.restoreWindow === true
    })
    const raw = asRecord(response.snapshot)
    if (!raw) throw new HostError('accessibility_error', '桌面控制没有返回快照')
    const result = mapSnapshot(raw, params.noScreenshot === true)
    this.remember(params.app, raw, result.snapshot, result.screenshot)
    return result
  }

  async action(params: ComputerActionParams): Promise<ComputerActionResult> {
    const { action } = params
    if (action.kind === 'pressKey' || action.kind === 'hotkey') {
      assertSystemShortcutAllowed(action.key, action.allowSystemShortcut === true)
    }
    const entry = this.lookup(params.app, params.windowId ?? null)
    const cached = entry && (params.windowId === undefined || entry.windowId === null || entry.windowId === params.windowId) ? entry : null
    const space = actionCoordinateSpace(action)
    const usesElement = actionUsesElement(action)
    const dragUsesElements = action.kind === 'drag' && (action.fromElementIndex !== undefined || action.toElementIndex !== undefined)
    const needsSnapshot = usesElement || dragUsesElements || (space !== null && space !== 'window')
    if (needsSnapshot) {
      if (params.snapshotId === undefined) {
        throw new HostError('snapshot_required', '元素动作和截图/相对坐标动作必须带最新 computer_snapshot 返回的 snapshotId；先重新快照')
      }
      if (!cached || cached.id !== params.snapshotId) {
        throw new HostError('stale_snapshot', 'snapshotId 不属于最新快照；先 computer_snapshot 再操作')
      }
    } else if (params.snapshotId !== undefined && (!cached || cached.id !== params.snapshotId)) {
      throw new HostError('stale_snapshot', 'snapshotId 不属于最新快照；先 computer_snapshot 再操作')
    }

    const element = usesElement
      ? this.elementFor(params.app, params.windowId ?? null, actionElementIndex(action), params.snapshotId)
      : undefined
    const fromElement = action.kind === 'drag' && action.fromElementIndex !== undefined
      ? this.elementFor(params.app, params.windowId ?? null, action.fromElementIndex, params.snapshotId)
      : undefined
    const toElement = action.kind === 'drag' && action.toElementIndex !== undefined
      ? this.elementFor(params.app, params.windowId ?? null, action.toElementIndex, params.snapshotId)
      : undefined

    let reference: { width: number; height: number } | null = null
    let mapPoint = (x: number, y: number) => ({ x, y })
    if (space !== null && space !== 'window') {
      const window = cached?.window
      if (!cached || !window || !(window.width > 0 && window.height > 0)) {
        throw new HostError(
          space === 'screenshot' ? 'screenshot_required' : 'snapshot_required',
          '坐标默认按最近一次 computer_snapshot 的截图或窗口尺寸换算；先 computer_snapshot 再操作，或显式传 coordinateSpace:"window"'
        )
      }
      const coordinateReference: CoordinateReference = { windowWidth: window.width, windowHeight: window.height, screenshot: cached.screenshot }
      mapPoint = (x, y) => mapCoordinatePoint(space, x, y, coordinateReference)
      reference = { width: window.width, height: window.height }
    }
    let x: number | undefined
    let y: number | undefined
    let fromX: number | undefined
    let fromY: number | undefined
    let toX: number | undefined
    let toY: number | undefined
    if ((action.kind === 'click' || action.kind === 'scroll' || action.kind === 'mouseMove') && action.x !== undefined && action.y !== undefined) {
      const mapped = mapPoint(action.x, action.y)
      x = mapped.x
      y = mapped.y
    } else if (action.kind === 'drag' && action.fromX !== undefined && action.fromY !== undefined && action.toX !== undefined && action.toY !== undefined) {
      const from = mapPoint(action.fromX, action.fromY)
      const to = mapPoint(action.toX, action.toY)
      fromX = from.x
      fromY = from.y
      toX = to.x
      toY = to.y
    }

    const response = await this.call({
      tool: operationTool(action),
      app: params.app,
      element,
      fromElement,
      toElement,
      x,
      y,
      from_x: fromX,
      from_y: fromY,
      to_x: toX,
      to_y: toY,
      click_count: action.kind === 'click' ? action.clickCount : undefined,
      hold_ms: action.kind === 'click' ? action.holdMs : undefined,
      mouse_button: action.kind === 'click' || action.kind === 'drag' ? action.mouseButton : undefined,
      modifiers: action.kind === 'click' || action.kind === 'drag' ? action.modifiers : undefined,
      drag_duration_ms: action.kind === 'drag' ? action.durationMs : undefined,
      drag_steps: action.kind === 'drag' ? action.steps : undefined,
      action: action.kind === 'secondaryAction' ? action.action : undefined,
      direction: action.kind === 'scroll' ? action.direction : undefined,
      pages: action.kind === 'scroll' ? action.pages : undefined,
      delta_lines_x: action.kind === 'scroll' ? action.deltaLinesX : undefined,
      delta_lines_y: action.kind === 'scroll' ? action.deltaLinesY : undefined,
      text: action.kind === 'typeText' || action.kind === 'pasteText' || action.kind === 'selectText' ? action.text : undefined,
      select_type: action.kind === 'selectText' ? action.selectionType : undefined,
      key: action.kind === 'pressKey' || action.kind === 'hotkey' ? action.key : undefined,
      value: action.kind === 'setValue' ? action.value : undefined,
      windowId: params.windowId,
      windowIndex: params.windowIndex,
      allowedMonitors: params.allowedMonitors,
      windowBounds: null,
      ...(params.observe !== undefined ? { observe: params.observe } : {}),
      ...(reference ? { referenceWindowWidth: reference.width, referenceWindowHeight: reference.height } : {}),
      ...screenshotOptions(params),
      restoreWindow: params.restoreWindow === true
    })
    const metadata = asRecord(response.action)
    const actionMeta: Pick<ComputerActionResult, 'action'> = metadata
      ? {
          action: {
            path: metadata.path === 'synthetic' || metadata.path === 'clipboard' ? metadata.path : 'accessibility',
            actionName: typeof metadata.actionName === 'string' ? metadata.actionName : null,
            fallbackReason: typeof metadata.fallbackReason === 'string' ? metadata.fallbackReason : null,
            delivery: metadata.delivery === 'foreground' ? 'foreground' : metadata.delivery === 'background' ? 'background' : undefined,
            ...(asRecord(metadata.verification)
              ? {
                  verification: {
                    state: asRecord(metadata.verification)?.state === 'verified' ? 'verified' as const : 'unverified' as const,
                    property: ['focusedText', 'elementText', 'selection', 'value'].includes(String(asRecord(metadata.verification)?.property))
                      ? asRecord(metadata.verification)?.property as 'focusedText' | 'elementText' | 'selection' | 'value'
                      : undefined,
                    reason: typeof asRecord(metadata.verification)?.reason === 'string' ? String(asRecord(metadata.verification)?.reason) : undefined
                  }
                }
              : {})
          }
        }
      : {}
    const raw = asRecord(response.snapshot)
    if (!raw) return actionMeta
    const result = mapSnapshot(raw, params.noScreenshot === true)
    this.remember(params.app, raw, result.snapshot, result.screenshot)
    return { ...result, ...actionMeta }
  }

  dispose(): void {
    this.cache.clear()
    this.capabilitiesValue = null
    this.runtime?.dispose()
    this.runtime = null
  }

  private async call(operation: Raw): Promise<Raw> {
    if (!this.scriptPath) throw new HostError('computer-unavailable', '没有找到桌面控制运行时 runtime.ps1')
    this.runtime ??= this.createRuntime(this.scriptPath)
    const response = await this.runtime.request(operation)
    if (response.ok !== true) {
      throw mapRuntimeError(typeof response.error === 'string' ? response.error : '桌面控制失败')
    }
    return response
  }

  private elementFor(app: string, windowId: number | null, index: number, snapshotId?: string): Raw {
    const cached = this.lookup(app, windowId)
    if (!cached || snapshotId === undefined || cached.id !== snapshotId) {
      throw new HostError('stale_snapshot', 'snapshotId 不属于最新快照；先 computer_snapshot 再操作')
    }
    const element = cached.elements.get(index)
    if (!element) {
      throw new HostError('element_not_found', `elementIndex ${index} 不在这个应用的最新快照里；请先调用 computer_snapshot，并使用最新快照里的索引`)
    }
    // PowerShell's Find-OrcaElement matches runtimeId; omit the rest of the record to keep the wire small.
    return { index, runtimeId: element.runtimeId }
  }

  private lookup(app: string, windowId: number | null): CachedSnapshot | null {
    for (const key of this.cacheKeys(app, windowId)) {
      const cached = this.cache.get(key)
      if (cached) return cached
    }
    return null
  }

  private remember(app: string, rawSnapshot: Raw, snapshot: ComputerSnapshot, screenshot: ComputerSnapshotResult['screenshot']): void {
    const rawElements = new Map<number, Raw>()
    for (const value of asArray(rawSnapshot.elements)) {
      const item = asRecord(value)
      if (item && typeof item.index === 'number') rawElements.set(item.index, item)
    }
    const cached: CachedSnapshot = {
      id: snapshot.id,
      windowId: snapshot.window.id,
      elements: rawElements,
      window: snapshot.window.width > 0 && snapshot.window.height > 0 ? { width: snapshot.window.width, height: snapshot.window.height } : null,
      screenshot: screenshot ? { width: screenshot.width, height: screenshot.height, scale: screenshot.scale } : null
    }
    for (const key of this.cacheKeys(app, snapshot.window.id)) this.cache.set(key, cached)
    for (const key of this.cacheKeys(snapshot.app.name, snapshot.window.id)) this.cache.set(key, cached)
    for (const key of this.cacheKeys(`pid:${snapshot.app.pid}`, snapshot.window.id)) this.cache.set(key, cached)
    // Bound the cache; an old window's indexes are stale anyway.
    while (this.cache.size > MAX_CACHE_ENTRIES) {
      const oldest = this.cache.keys().next().value
      if (oldest === undefined) break
      this.cache.delete(oldest)
    }
  }

  private cacheKeys(app: string, windowId: number | null): string[] {
    const name = app.trim().toLowerCase()
    return [`app:${name}|w:${windowId ?? 'auto'}`, `app:${name}|w:auto`]
  }

  private unavailable(reason: string): ComputerCapabilities {
    return {
      available: false,
      platform: 'win32',
      provider: 'assay-computer-use-windows',
      providerVersion: '0.0.0',
      protocolVersion: 1,
      reason,
      supports: EMPTY_SUPPORTS
    }
  }
}

const EMPTY_SUPPORTS: ComputerCapabilities['supports'] = {
  apps: { list: false, bundleIds: false, pids: false, launch: false },
  windows: { list: false, targetById: false, targetByIndex: false, focus: false, moveResize: false },
  observation: { screenshot: false, annotatedScreenshot: false, elementFrames: false, ocr: false },
  actions: { click: false, typeText: false, pressKey: false, hotkey: false, pasteText: false, scroll: false, drag: false, setValue: false, performAction: false },
  surfaces: { menus: false, dialogs: false, dock: false, menubar: false },
  input: { background: false }
}

function screenshotOptions(params: ComputerSnapshotParams | ComputerActionParams): Raw {
  if (params.noScreenshot === true) return { noScreenshot: true }
  return {
    screenshotFormat: params.screenshotFormat,
    screenshotScale: params.screenshotScale,
    screenshotMaxEdge: params.screenshotMaxEdge
  }
}

export function operationTool(action: ComputerAction): string {
  switch (action.kind) {
    case 'click': return 'click'
    case 'mouseMove': return 'mouse_move'
    case 'secondaryAction': return 'perform_secondary_action'
    case 'selectText': return 'select_text'
    case 'scroll': return 'scroll'
    case 'drag': return 'drag'
    case 'typeText': return 'type_text'
    case 'pressKey': return 'press_key'
    case 'hotkey': return 'hotkey'
    case 'pasteText': return 'paste_text'
    case 'setValue': return 'set_value'
  }
}

export function actionUsesElement(action: ComputerAction): boolean {
  switch (action.kind) {
    case 'click':
    case 'mouseMove':
      return action.elementIndex !== undefined
    case 'secondaryAction':
    case 'setValue':
    case 'selectText':
      return true
    case 'scroll': return action.elementIndex !== undefined
    case 'typeText': return action.elementIndex !== undefined
    default: return false
  }
}

export function actionElementIndex(action: ComputerAction): number {
  switch (action.kind) {
    case 'click':
    case 'mouseMove':
    case 'scroll':
    case 'typeText':
      return action.elementIndex ?? 0
    case 'secondaryAction':
    case 'setValue':
    case 'selectText':
      return action.elementIndex
    default:
      return 0
  }
}

// ---- bridge shapes

export function mapApp(raw: Raw): ComputerApp {
  return {
    name: typeof raw.name === 'string' ? raw.name : '',
    bundleId: typeof raw.bundleId === 'string' ? raw.bundleId : typeof raw.bundleIdentifier === 'string' ? raw.bundleIdentifier : null,
    pid: typeof raw.pid === 'number' ? raw.pid : Number(raw.pid ?? 0)
  }
}

export function mapWindow(raw: Raw): ComputerWindow {
  return {
    id: typeof raw.id === 'number' ? raw.id : null,
    index: typeof raw.index === 'number' ? raw.index : null,
    title: typeof raw.title === 'string' ? raw.title : '',
    x: typeof raw.x === 'number' ? raw.x : null,
    y: typeof raw.y === 'number' ? raw.y : null,
    width: typeof raw.width === 'number' && raw.width >= 0 ? raw.width : 0,
    height: typeof raw.height === 'number' && raw.height >= 0 ? raw.height : 0,
    isMinimized: typeof raw.isMinimized === 'boolean' ? raw.isMinimized : null,
    isOffscreen: typeof raw.isOffscreen === 'boolean' ? raw.isOffscreen : null,
    screenIndex: typeof raw.screenIndex === 'number' ? raw.screenIndex : null,
    ...(typeof raw.monitorId === 'string' ? { monitorId: raw.monitorId } : {}),
    ...(typeof raw.dpi === 'number' && raw.dpi > 0 ? { dpi: raw.dpi } : {})
  }
}

// 显示器枚举来自 runtime.ps1 的 EnumDisplayMonitors；index 只对本次会话有效。
export function mapMonitor(raw: Raw | null): ComputerMonitor | null {
  if (!raw) return null
  const workArea = asRecord(raw.workArea)
  const frame = mapFrame(workArea)
  if (
    typeof raw.index !== 'number' ||
    typeof raw.id !== 'string' ||
    typeof raw.x !== 'number' ||
    typeof raw.y !== 'number' ||
    typeof raw.width !== 'number' ||
    typeof raw.height !== 'number' ||
    !frame
  ) {
    return null
  }
  return {
    index: raw.index,
    id: raw.id,
    primary: raw.primary === true,
    x: raw.x,
    y: raw.y,
    width: Math.max(0, raw.width),
    height: Math.max(0, raw.height),
    workArea: frame,
    dpi: typeof raw.dpi === 'number' && raw.dpi > 0 ? raw.dpi : null,
    scale: typeof raw.scale === 'number' && raw.scale > 0 ? raw.scale : null
  }
}

export function mapSnapshot(raw: Raw, noScreenshot: boolean): ComputerSnapshotResult {
  const app = mapApp(asRecord(raw.app) ?? {})
  const bounds = asRecord(raw.windowBounds)
  const window: ComputerWindow = {
    id: typeof raw.windowId === 'number' ? raw.windowId : null,
    index: null,
    title: typeof raw.windowTitle === 'string' ? raw.windowTitle : app.name,
    x: typeof bounds?.x === 'number' ? bounds.x : null,
    y: typeof bounds?.y === 'number' ? bounds.y : null,
    width: typeof bounds?.width === 'number' ? Math.max(0, bounds.width) : 0,
    height: typeof bounds?.height === 'number' ? Math.max(0, bounds.height) : 0,
    isMinimized: typeof raw.isMinimized === 'boolean' ? raw.isMinimized : null,
    isOffscreen: typeof raw.isOffscreen === 'boolean' ? raw.isOffscreen : null,
    screenIndex: typeof raw.screenIndex === 'number' ? raw.screenIndex : null,
    ...(typeof raw.monitorId === 'string' ? { monitorId: raw.monitorId } : {}),
    ...(typeof raw.dpi === 'number' && raw.dpi > 0 ? { dpi: raw.dpi } : {})
  }
  const elements: ComputerElement[] = asArray(raw.elements).flatMap((value) => {
    const item = asRecord(value)
    if (!item || typeof item.index !== 'number') return []
    return [{
      // Keep runtimeId out of the protocol element; the provider's cache keeps the raw record.
      index: item.index,
      role: typeof item.localizedControlType === 'string' ? item.localizedControlType : typeof item.controlType === 'string' ? item.controlType : '',
      name: typeof item.name === 'string' ? item.name : '',
      value: typeof item.value === 'string' ? item.value : null,
      automationId: typeof item.automationId === 'string' ? item.automationId : null,
      controlType: typeof item.controlType === 'string' ? item.controlType : null,
      className: typeof item.className === 'string' ? item.className : null,
      isDisabled: item.isDisabled === true,
      isSelected: item.isSelected === true,
      frame: mapFrame(asRecord(item.frame)),
      actions: asArray(item.actions).flatMap((action) => (typeof action === 'string' ? [action] : []))
    }]
  })
  const treeText = renderTreeText(app, window, asArray(raw.treeLines))
  const screenshot = mapScreenshot(raw, noScreenshot)
  return {
    snapshot: {
      id: typeof raw.snapshotId === 'string' ? raw.snapshotId : `${app.name}:${app.pid}:${window.id ?? 'window'}`,
      app,
      window,
      coordinateSpace: 'window',
      treeText,
      elementCount: elements.length,
      elements,
      focusedElementId: typeof raw.focusedElementId === 'number' && elements.some((element) => element.index === raw.focusedElementId) ? raw.focusedElementId : null,
      disabledElementIndexes: elements.filter((element) => element.isDisabled).map((element) => element.index),
      ...(asRecord(raw.truncation)
        ? {
            truncation: {
              truncated: asRecord(raw.truncation)?.truncated === true,
              maxNodes: typeof asRecord(raw.truncation)?.maxNodes === 'number' ? asRecord(raw.truncation)?.maxNodes as number : undefined,
              maxDepth: typeof asRecord(raw.truncation)?.maxDepth === 'number' ? asRecord(raw.truncation)?.maxDepth as number : undefined,
              maxDepthReached: asRecord(raw.truncation)?.maxDepthReached === true
            }
          }
        : {})
    },
    ...screenshot
  }
}

export function mapFrame(raw: Raw | null): ComputerFrame | null {
  if (!raw) return null
  if (typeof raw.x !== 'number' || typeof raw.y !== 'number' || typeof raw.width !== 'number' || typeof raw.height !== 'number') return null
  return { x: raw.x, y: raw.y, width: raw.width, height: raw.height }
}

export function mapScreenshot(raw: Raw, noScreenshot: boolean): Pick<ComputerSnapshotResult, 'screenshot' | 'screenshotStatus'> {
  const data = typeof raw.screenshotBase64 === 'string' ? raw.screenshotBase64 : null
  if (data) {
    const bytes = Math.ceil((data.length * 3) / 4)
    if (bytes > COMPUTER_MAX_SCREENSHOT_BYTES) {
      return {
        screenshot: null,
        screenshotStatus: { state: 'failed', code: 'screenshot_failed', message: `截图超过 ${COMPUTER_MAX_SCREENSHOT_BYTES} 字节上限；请用 noScreenshot 或缩小窗口后重试` }
      }
    }
    return {
      screenshot: {
        data,
        format: raw.screenshotFormat === 'jpeg' ? 'jpeg' : 'png',
        width: typeof raw.screenshotWidth === 'number' && raw.screenshotWidth > 0 ? raw.screenshotWidth : Math.max(1, Math.round(typeof raw.windowBounds === 'object' ? Number(asRecord(raw.windowBounds)?.width ?? 1) : 1)),
        height: typeof raw.screenshotHeight === 'number' && raw.screenshotHeight > 0 ? raw.screenshotHeight : Math.max(1, Math.round(typeof raw.windowBounds === 'object' ? Number(asRecord(raw.windowBounds)?.height ?? 1) : 1)),
        scale: typeof raw.screenshotScale === 'number' && raw.screenshotScale > 0 ? raw.screenshotScale : 1
      },
      screenshotStatus: { state: 'captured' }
    }
  }
  if (noScreenshot) return { screenshot: null, screenshotStatus: { state: 'skipped', reason: 'no_screenshot_flag' } }
  const error = asRecord(raw.screenshotError)
  return {
    screenshot: null,
    screenshotStatus: {
      state: 'failed',
      // A password page reports sensitive_target with its own explanation; other failures stay generic.
      code: typeof error?.code === 'string' ? error.code : 'screenshot_failed',
      message: typeof error?.message === 'string' ? error.message : '桌面控制没有返回截图；可先用 noScreenshot 只看无障碍树'
    }
  }
}

function renderTreeText(app: ComputerApp, window: ComputerWindow, lines: unknown[]): string {
  const header = [
    `App=${app.bundleId ?? app.name} (pid ${app.pid})`,
    `Window: "${window.title.replaceAll('\n', ' ')}", App: ${app.name.replaceAll('\n', ' ')}.`,
    '',
    ...lines.flatMap((line) => (typeof line === 'string' ? [line] : []))
  ]
  return header.join('\n')
}

// ---- validation and errors

// Ported from Orca's Windows blocked combos: a synthesized key must not close the app, lock Windows
// or open Task Manager unless the caller explicitly allows a system shortcut.
export function assertSystemShortcutAllowed(key: string, allow: boolean): void {
  if (allow) return
  const parts = key === '+' ? ['+'] : key.split('+')
  const modifiers = new Set<string>()
  let name = ''
  for (const part of parts) {
    const normalized = part.trim().toLowerCase().replace(/[\s_-]/g, '')
    if (['ctrl', 'control', 'cmdorctrl', 'commandorcontrol'].includes(normalized)) modifiers.add('ctrl')
    else if (['meta', 'super', 'win', 'cmd', 'command'].includes(normalized)) modifiers.add('win')
    else if (['alt', 'option'].includes(normalized)) modifiers.add('alt')
    else if (normalized === 'shift') modifiers.add('shift')
    else name = normalized === 'esc' ? 'escape' : normalized
  }
  const blocked =
    (name === 'f4' && modifiers.has('alt')) ||
    (name === 'l' && modifiers.has('win')) ||
    (name === 'escape' && modifiers.has('ctrl') && modifiers.has('shift'))
  if (blocked) {
    throw new HostError('system_shortcut_blocked', `“${key}”会关闭应用、锁定 Windows 或打开任务管理器；除非调用方明确允许系统快捷键，否则不会发送`)
  }
}

export function mapRuntimeError(message: string): HostError {
  const text = message.trim() || '桌面控制失败'
  const coded = /^(background_unavailable|element_not_enabled|monitor_not_allowed|unsupported_capability|window_changed|screenshot_required|snapshot_required|stale_snapshot):/.exec(text)?.[1]
  if (coded) return new HostError(coded, text)
  if (/appBlocked|app blocked/i.test(text)) return new HostError('app_blocked', text)
  if (/sensitive_target/i.test(text)) return new HostError('sensitive_target', text)
  if (/clipboard_unavailable/i.test(text)) return new HostError('clipboard_unavailable', text)
  if (/clipboard_restore_failed/i.test(text)) return new HostError('clipboard_restore_failed', text)
  if (/appNotFound|app not found/i.test(text)) return new HostError('app_not_found', text)
  if (/app_launch_failed/i.test(text)) return new HostError('app_launch_failed', text)
  if (/target_elevated|integrity/i.test(text)) return new HostError('permission_denied', text)
  if (/window_not_focused|keyboard input requires.*window.*focused|target window.*focused/i.test(text)) return new HostError('window_not_focused', text)
  if (/window_not_found|windowNotFound|No top-level UI Automation window/i.test(text)) return new HostError('window_not_found', text)
  if (/windowStale|window stale/i.test(text)) return new HostError('window_stale', text)
  if (/stale element|fresh element index|unknown element_index/i.test(text)) return new HostError('element_not_found', text)
  if (/not settable/i.test(text)) return new HostError('value_not_settable', text)
  if (/not a valid secondary action/i.test(text)) return new HostError('action_not_supported', text)
  if (/system_shortcut_blocked/i.test(text)) return new HostError('system_shortcut_blocked', text)
  if (/window_not_responding|text_input_incomplete/i.test(text)) return new HostError('action_timeout', text)
  if (/screenshot_failed|screenshot|payload cap/i.test(text)) return new HostError('screenshot_failed', text)
  if (/unsupported mouse button|unsupported scroll direction|outside the target window|Unsupported key|Unsupported hotkey|Unsupported modifier|is required|must be a positive|must be a finite number/i.test(text)) {
    return new HostError('invalid_argument', text)
  }
  if (/unsupported capability/i.test(text)) return new HostError('unsupported_capability', text)
  return new HostError('accessibility_error', text)
}

function asRecord(value: unknown): Raw | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Raw : null
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}
