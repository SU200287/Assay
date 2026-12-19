// Assay 的统一快捷键注册表。
// 这里只放纯逻辑：动作定义、默认键位、平台格式化、匹配、冲突、保留键和本机存储解析。
// 组件通过 keybindings-store.ts 读取当前覆盖值，保证设置页与各处理器看到同一份数据。

export type KeybindingPlatform = 'darwin' | 'win32' | 'linux'

// 作用域决定两个动作是否会同时响应同一个按键。
// app 覆盖整个窗口，content 覆盖聊天正文，composer 只覆盖聊天输入框；
// diff / file / form 分别只在 Diff 面板、文件编辑器和请求卡片里生效。
export type KeybindingScope = 'app' | 'content' | 'composer' | 'diff' | 'file' | 'form'

export type KeybindingBinding = {
  readonly key: string
  readonly ctrl: boolean
  readonly meta: boolean
  readonly alt: boolean
  readonly shift: boolean
}

// 与 KeyboardEvent 的最小交集，方便测试直接构造事件，也避免组件依赖完整 DOM 类型。
export type KeybindingInput = {
  readonly key: string
  readonly code?: string
  readonly ctrlKey: boolean
  readonly metaKey: boolean
  readonly altKey: boolean
  readonly shiftKey: boolean
  readonly isComposing?: boolean
  readonly defaultPrevented?: boolean
  readonly keyCode?: number
  // 只查询 AltGraph；React 的 KeyboardEvent 用更窄的 ModifierKey 参数，这样可以直接传入。
  readonly getModifierState?: (key: 'AltGraph') => boolean
}

export type KeybindingDefinition = {
  readonly label: string
  readonly description: string
  readonly scope: KeybindingScope
  readonly defaults: (platform: KeybindingPlatform) => readonly KeybindingBinding[]
}

export const KEYBINDING_ACTIONS = [
  'new-chat',
  'command-palette',
  'open-settings',
  'toggle-dock',
  'toggle-focus',
  'reopen-closed-view',
  'find-in-chat',
  'send-message',
  'send-alternate',
  'steer-queued',
  'accept-suggestion',
  'find-in-diff',
  'save-file',
  'submit-form'
] as const

export type KeybindingAction = (typeof KEYBINDING_ACTIONS)[number]

export const KEYBINDING_SCOPE_LABELS: Record<KeybindingScope, string> = {
  app: '应用',
  content: '聊天内容',
  composer: '聊天输入框',
  diff: 'Diff 面板',
  file: '文件编辑',
  form: '批注与请求'
}

// 设置页按这个顺序展示，处理器的生效位置也和分组说明一致。
export const KEYBINDING_GROUPS: readonly {
  readonly scope: KeybindingScope
  readonly label: string
  readonly description: string
  readonly actions: readonly KeybindingAction[]
}[] = [
  {
    scope: 'app',
    label: KEYBINDING_SCOPE_LABELS.app,
    description: '在窗口内生效；新建聊天和右侧面板会避开正在编辑的输入框。',
    actions: ['new-chat', 'command-palette', 'open-settings', 'toggle-dock', 'toggle-focus', 'reopen-closed-view']
  },
  {
    scope: 'content',
    label: KEYBINDING_SCOPE_LABELS.content,
    description: '打开聊天后生效；对话框、终端和网页保留自己的查找。',
    actions: ['find-in-chat']
  },
  {
    scope: 'composer',
    label: KEYBINDING_SCOPE_LABELS.composer,
    description: '只在聊天输入框内生效；输入法与候选菜单优先。',
    actions: ['send-message', 'send-alternate', 'steer-queued', 'accept-suggestion']
  },
  {
    scope: 'diff',
    label: KEYBINDING_SCOPE_LABELS.diff,
    description: '焦点在 Diff 面板内时生效；聊天、终端、编辑器和网页保留自己的查找。',
    actions: ['find-in-diff']
  },
  {
    scope: 'file',
    label: KEYBINDING_SCOPE_LABELS.file,
    description: '只在文件编辑器的草稿里生效；把当前文件写回磁盘。',
    actions: ['save-file']
  },
  {
    scope: 'form',
    label: KEYBINDING_SCOPE_LABELS.form,
    description: '在评审批注框和等待处理的请求卡片里生效；普通 Enter 的输入行为保持不变。',
    actions: ['submit-form']
  }
]

// macOS 用 Command，其余平台用 Ctrl。这里不把“物理 Control”混进默认值。
const primary = (key: string, platform: KeybindingPlatform, shift = false): KeybindingBinding => ({
  key,
  ctrl: platform !== 'darwin',
  meta: platform === 'darwin',
  alt: false,
  shift
})

const plain = (key: string): KeybindingBinding => ({
  key,
  ctrl: false,
  meta: false,
  alt: false,
  shift: false
})

export const KEYBINDINGS: Record<KeybindingAction, KeybindingDefinition> = {
  'new-chat': {
    label: '新建聊天',
    description: '打开新的聊天草稿；焦点在输入框时不接管。',
    scope: 'app',
    defaults: (platform) => [primary('n', platform)]
  },
  'command-palette': {
    label: '命令面板',
    description: '搜索并打开会话、任务、文件、消息、设置或操作。',
    scope: 'app',
    defaults: (platform) => [primary('k', platform), primary('j', platform)]
  },
  'open-settings': {
    label: '打开设置',
    description: '打开当前窗口的设置页。',
    scope: 'app',
    defaults: (platform) => [primary(',', platform)]
  },
  'toggle-dock': {
    label: '显示或隐藏右侧面板',
    description: '收起或展开聊天右侧的工具面板；焦点在输入框时不接管。',
    scope: 'app',
    defaults: (platform) => [primary('b', platform, true)]
  },
  'toggle-focus': {
    label: '专注模式',
    description: '隐藏侧栏和右侧面板，只保留当前会话与输入框；再按一次恢复。',
    scope: 'app',
    defaults: (platform) => [primary('.', platform)]
  },
  'reopen-closed-view': {
    label: '重新打开上次关闭的视图',
    description: '恢复当前会话最近关闭的文件标签或 Diff；文件或工作区已不存在时自动跳过。',
    scope: 'app',
    defaults: (platform) => [primary('t', platform, true)]
  },
  'find-in-chat': {
    label: '在当前聊天中查找',
    description: '打开聊天查找栏；对话框、终端和网页保留自己的查找行为。',
    scope: 'content',
    defaults: (platform) => [primary('f', platform)]
  },
  'send-message': {
    label: '发送消息',
    description: '在输入框发送；运行中按当前默认行为排队或插入当前轮。',
    scope: 'composer',
    defaults: () => [plain('Enter')]
  },
  'send-alternate': {
    label: '发送并执行相反行为',
    description: '在输入框发送，并改用与当前默认相反的排队 / 插入行为。',
    scope: 'composer',
    defaults: (platform) => [primary('Enter', platform)]
  },
  'steer-queued': {
    label: '把队首消息插入当前回合',
    description: '在输入框把最早一条排队消息送进正在运行的回合。',
    scope: 'composer',
    defaults: (platform) => [primary('Enter', platform, true)]
  },
  'accept-suggestion': {
    label: '采用输入建议',
    description: '输入框为空且 Agent 给出建议时，把建议放进输入框；候选菜单打开时仍优先插入候选。',
    scope: 'composer',
    defaults: () => [plain('Tab'), plain('ArrowRight')]
  },
  'find-in-diff': {
    label: '在 Diff 中查找',
    description: '焦点在 Diff 面板内时打开查找栏；不接管聊天、终端、编辑器和网页的查找。',
    scope: 'diff',
    defaults: (platform) => [primary('f', platform)]
  },
  'save-file': {
    label: '保存当前文件',
    description: '在文件编辑器里把当前草稿写回磁盘；文件被外部修改时仍会先确认。',
    scope: 'file',
    defaults: (platform) => [primary('s', platform)]
  },
  'submit-form': {
    label: '提交批注或审批',
    description: '提交评审意见或审批卡片；普通 Enter 的输入和继续行为保持不变。',
    scope: 'form',
    defaults: (platform) => [primary('Enter', platform)]
  }
}

export const KEYBINDING_PLATFORMS = ['darwin', 'win32', 'linux'] as const

const NAMED_KEYS = new Set([
  'Backquote',
  'Enter',
  'Tab',
  'Backspace',
  'Delete',
  'Escape',
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
  'Home',
  'End',
  'PageUp',
  'PageDown',
  'F1',
  'F2',
  'F3',
  'F4',
  'F5',
  'F6',
  'F7',
  'F8',
  'F9',
  'F10',
  'F11',
  'F12'
])

const NAVIGATION_KEYS = new Set([
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
  'Home',
  'End',
  'PageUp',
  'PageDown'
])

// 系统保留的“主修饰键 + 字母”组合。默认键位本身不受这条限制：
// 例如 Enter 是发送动作的默认值，虽然普通字母输入区不能占用。
const RESERVED = {
  darwin: {
    primary: 'acdhklmoqruvwxyz',
    primaryShift: 'acdiklrvwz/',
    primaryAlt: 'cdhijmw',
    control: 'abdefhklnoptvy'
  },
  other: {
    primary: 'acmqrvwxyz',
    primaryShift: 'cirvwz',
    primaryAlt: '',
    control: ''
  }
} as const

export function isKeybindingKey(key: string): boolean {
  if (NAMED_KEYS.has(key)) return true
  return key.length === 1 && !/\s/u.test(key) && !/[\u0000-\u001f\u007f]/u.test(key)
}

function isBoolean(value: unknown): value is boolean {
  return typeof value === 'boolean'
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

export function isKeybindingBinding(value: unknown): value is KeybindingBinding {
  const record = asRecord(value)
  if (!record) return false
  return (
    typeof record.key === 'string' &&
    isKeybindingKey(record.key) &&
    isBoolean(record.ctrl) &&
    isBoolean(record.meta) &&
    isBoolean(record.alt) &&
    isBoolean(record.shift)
  )
}

export function currentPlatform(): KeybindingPlatform {
  if (typeof navigator === 'undefined') return 'linux'
  const platform = typeof navigator.platform === 'string' ? navigator.platform : ''
  if (platform.startsWith('Mac')) return 'darwin'
  if (platform.startsWith('Win')) return 'win32'
  return 'linux'
}

export const KEYBINDING_PLATFORM: KeybindingPlatform = currentPlatform()

export type KeybindingOverrides = Partial<
  Record<KeybindingAction, KeybindingBinding | null>
>

export type KeybindingSettings = {
  // 版本固定为 1；以后迁移时再放宽。
  version: 1
  darwin?: KeybindingOverrides
  win32?: KeybindingOverrides
  linux?: KeybindingOverrides
}

export const EMPTY_KEYBINDING_SETTINGS: KeybindingSettings = { version: 1 }

// 存储解析要容忍旧版本、手工编辑和已被删除的动作：坏条目只丢自己，不影响其他绑定。
export function parseKeybindingSettings(value: unknown): KeybindingSettings {
  let raw = value
  if (typeof value === 'string') {
    try {
      raw = JSON.parse(value)
    } catch {
      return { ...EMPTY_KEYBINDING_SETTINGS }
    }
  }
  const record = asRecord(raw)
  if (!record || record.version !== 1) return { ...EMPTY_KEYBINDING_SETTINGS }

  const settings: KeybindingSettings = { version: 1 }
  for (const platform of KEYBINDING_PLATFORMS) {
    if (!Object.hasOwn(record, platform)) continue
    const overrides: KeybindingOverrides = {}
    const stored = asRecord(record[platform])
    if (!stored) {
      settings[platform] = overrides
      continue
    }
    for (const action of KEYBINDING_ACTIONS) {
      if (!Object.hasOwn(stored, action)) continue
      const entry = stored[action]
      if (entry === null) overrides[action] = null
      else if (isKeybindingBinding(entry)) overrides[action] = entry
    }
    settings[platform] = overrides
  }
  return settings
}

export const KEYBINDING_STORAGE_KEY = 'assay.keybindings'

export function readKeybindingSettings(): KeybindingSettings {
  try {
    return parseKeybindingSettings(localStorage.getItem(KEYBINDING_STORAGE_KEY))
  } catch {
    // 隐私窗口、被禁用的存储或没有 localStorage 的测试环境都当作“没有自定义”。
    return { ...EMPTY_KEYBINDING_SETTINGS }
  }
}

export function writeKeybindingSettings(settings: KeybindingSettings): boolean {
  try {
    localStorage.setItem(KEYBINDING_STORAGE_KEY, JSON.stringify(settings))
    return true
  } catch {
    return false
  }
}

export function bindingsFor(
  settings: KeybindingSettings,
  platform: KeybindingPlatform,
  action: KeybindingAction
): readonly KeybindingBinding[] {
  const overrides = settings[platform]
  const override = overrides?.[action]
  if (override === undefined) return KEYBINDINGS[action].defaults(platform)
  return override === null ? [] : [override]
}

export function withKeybindingOverride(
  settings: KeybindingSettings,
  platform: KeybindingPlatform,
  action: KeybindingAction,
  binding: KeybindingBinding | null | undefined
): KeybindingSettings {
  const overrides: KeybindingOverrides = { ...settings[platform] }
  if (binding === undefined) delete overrides[action]
  else overrides[action] = binding
  const next: KeybindingSettings = { ...settings }
  next[platform] = overrides
  return next
}

// “恢复全部默认”只清当前平台，避免把另一台设备的自定义也一起丢。
export function resetKeybindingOverrides(
  settings: KeybindingSettings,
  platform: KeybindingPlatform
): KeybindingSettings {
  const next: KeybindingSettings = { ...settings }
  delete next[platform]
  return next
}

export function sameKeybinding(
  left: KeybindingBinding | null,
  right: KeybindingBinding | null
): boolean {
  if (left === null || right === null) return left === right
  return (
    left.key === right.key &&
    left.ctrl === right.ctrl &&
    left.meta === right.meta &&
    left.alt === right.alt &&
    left.shift === right.shift
  )
}

export function bindingFromEvent(input: KeybindingInput): KeybindingBinding | null {
  // 中文输入法的组合键、AltGraph 和 229 都不能被快捷键抢走。
  if (input.isComposing || input.keyCode === 229 || input.getModifierState?.('AltGraph')) {
    return null
  }
  // 反引号按物理位置归一化，避免 Shift 后打印成 ~ 时匹配不到默认键。
  const rawKey =
    input.code === 'Backquote' || input.key === '`' || input.key === '~'
      ? 'Backquote'
      : input.key
  const key = rawKey.length === 1 ? rawKey.toLowerCase() : rawKey
  if (!isKeybindingKey(key)) return null
  return {
    key,
    ctrl: input.ctrlKey,
    meta: input.metaKey,
    alt: input.altKey,
    shift: input.shiftKey
  }
}

const KEY_LABELS: Record<string, string> = {
  Backquote: '`',
  Enter: 'Enter',
  Tab: 'Tab',
  Backspace: 'Backspace',
  Delete: 'Delete',
  Escape: 'Esc',
  ArrowUp: '↑',
  ArrowDown: '↓',
  ArrowLeft: '←',
  ArrowRight: '→',
  PageUp: 'PageUp',
  PageDown: 'PageDown'
}

export function formatKeybinding(
  binding: KeybindingBinding | null,
  platform: KeybindingPlatform
): string {
  if (!binding) return ''
  const key =
    KEY_LABELS[binding.key] ??
    (binding.key.length === 1 ? binding.key.toUpperCase() : binding.key)
  return platform === 'darwin'
    ? `${binding.ctrl ? '⌃' : ''}${binding.alt ? '⌥' : ''}${binding.shift ? '⇧' : ''}${binding.meta ? '⌘' : ''}${key}`
    : [
        binding.ctrl ? 'Ctrl' : '',
        binding.alt ? 'Alt' : '',
        binding.shift ? 'Shift' : '',
        key
      ]
        .filter(Boolean)
        .join('+')
}

export function keybindingLabel(
  settings: KeybindingSettings,
  platform: KeybindingPlatform,
  action: KeybindingAction
): string {
  return bindingsFor(settings, platform, action)
    .map((binding) => formatKeybinding(binding, platform))
    .join(' / ')
}

// 两个作用域会同时看到同一个按键时才算冲突。
// app 与任何作用域重叠；composer 和 content 在聊天页同时存在。
// form 与 composer 都由焦点决定谁接收按键：焦点在请求卡片时输入框不处理键盘，
// 焦点在输入框时卡片不处理键盘，所以两者可以共用同一个组合键而不冲突。
export function keybindingScopesOverlap(
  left: KeybindingScope,
  right: KeybindingScope
): boolean {
  if (left === right || left === 'app' || right === 'app') return true
  if (
    (left === 'content' && right === 'composer') ||
    (left === 'composer' && right === 'content')
  ) {
    return true
  }
  return (
    (left === 'form' && right === 'content') ||
    (left === 'content' && right === 'form')
  )
}

export function keybindingConflict(
  settings: KeybindingSettings,
  platform: KeybindingPlatform,
  action: KeybindingAction,
  bindings: readonly KeybindingBinding[]
): KeybindingAction | null {
  if (bindings.length === 0) return null
  const scope = KEYBINDINGS[action].scope
  for (const other of KEYBINDING_ACTIONS) {
    if (other === action) continue
    if (!keybindingScopesOverlap(scope, KEYBINDINGS[other].scope)) continue
    const otherBindings = bindingsFor(settings, platform, other)
    if (bindings.some((binding) => otherBindings.some((key) => sameKeybinding(binding, key)))) {
      return other
    }
  }
  return null
}

export function isReservedKeybinding(
  action: KeybindingAction,
  binding: KeybindingBinding,
  platform: KeybindingPlatform
): boolean {
  // 默认键位展示的是应用承诺的组合，不能被保留键规则反咬。
  if (KEYBINDINGS[action].defaults(platform).some((key) => sameKeybinding(key, binding))) {
    return false
  }
  const { key, ctrl, meta, alt, shift } = binding
  const mac = platform === 'darwin'

  // 另一平台的系统键、以及 Ctrl+Alt（AltGr）用来输入字符。
  if (mac ? ctrl && meta : meta || (ctrl && alt)) return true
  if (key === 'Escape' || key === 'Tab' || key === 'Backspace' || key === 'Delete') return true
  if (NAVIGATION_KEYS.has(key)) return true

  // 没有任何主修饰键时，普通字母、数字、空格和标点都留给输入区；功能键例外。
  if (!ctrl && !meta) {
    if (alt) return true
    return !/^F([1-3]|[6-9]|10)$/.test(key)
  }

  if (['=', '+', '-', '0', 'F4', 'F5', 'F11', 'F12'].includes(key)) return true

  const reserved = RESERVED[mac ? 'darwin' : 'other']
  const among = (keys: string) => key.length === 1 && keys.includes(key)
  if (mac && ctrl) return !shift && among(reserved.control)
  // macOS 切换窗口、截图和注销。
  if (mac && (key === 'Backquote' || (shift && among('3456q')))) return true
  if (alt) return among(reserved.primaryAlt)
  return among(shift ? reserved.primaryShift : reserved.primary)
}

export function matchesKeybinding(
  action: KeybindingAction,
  input: KeybindingInput,
  settings: KeybindingSettings,
  platform: KeybindingPlatform
): boolean {
  if (input.defaultPrevented) return false
  const binding = bindingFromEvent(input)
  if (!binding) return false
  if (isReservedKeybinding(action, binding, platform)) return false
  if (!bindingsFor(settings, platform, action).some((key) => sameKeybinding(key, binding))) {
    return false
  }
  // 手工编辑存储产生冲突时宁可不触发，也不让两个动作同时执行。
  return keybindingConflict(settings, platform, action, [binding]) === null
}

// 新建聊天和面板开关不抢输入框里的按键；保留和 command palette 等原有行为由调用方决定。
export function isEditableEventTarget(target: EventTarget | null): boolean {
  if (typeof HTMLElement === 'undefined' || !(target instanceof HTMLElement)) return false
  return (
    target.tagName === 'INPUT' ||
    target.tagName === 'TEXTAREA' ||
    target.isContentEditable
  )
}
