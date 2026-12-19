import { create } from 'zustand'

// 项目在本机界面上的显示偏好：别名、颜色、固定状态。只影响界面，不改磁盘文件夹，
// 也不写 core；按规范化后的项目路径保存，重启和多窗口都保持一致。

export const MAX_PROJECT_NAME = 60
export const PROJECT_COLOR_CHOICES = ['var(--accent)', 'var(--info)', 'var(--ok)', 'var(--warn)', 'var(--danger)'] as const
export const DEFAULT_PROJECT_COLOR = 'var(--text-3)'

const NAMES_KEY = 'assay.projectNames'
const COLORS_KEY = 'assay.projectColors'
const PINNED_KEY = 'assay.pinnedProjects'
// 旧壳把项目别名存在同一份 antumi.preferences 里；壳层切换后未再次改名时回退读取。
const LEGACY_PREFERENCES_KEY = 'antumi.preferences'

/** 项目文件夹名；路径为空或只有分隔符时原样返回。 */
export function projectFolderName(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).at(-1) ?? path
}

// 同一个目录在不同入口可能带不同分隔符、末尾斜杠或盘符大小写；
// Windows 路径大小写不敏感，统一成小写键，避免同一项目存出两份别名。
export function projectDisplayKey(path: string): string {
  const normalized = path.trim().replace(/\\/g, '/').replace(/\/+$/, '')
  return /^(?:[A-Za-z]:\/|\/\/)/.test(normalized) ? normalized.toLowerCase() : normalized
}

/** 用户输入的项目名；空白或与文件夹名相同都视为没有别名。 */
export function normalizeProjectName(path: string, name: string | null | undefined): string | null {
  const trimmed = (name ?? '').trim()
  if (!trimmed) return null
  const limited = trimmed.slice(0, MAX_PROJECT_NAME)
  return limited === projectFolderName(path) ? null : limited
}

/** 显示名：优先用户别名，其次调用方给的默认名，最后退回文件夹名。 */
export function displayNameOf(
  names: Readonly<Record<string, string>>,
  path: string,
  fallback?: string
): string {
  const custom = names[projectDisplayKey(path)]
  if (custom) return custom
  return fallback ?? projectFolderName(path)
}

/** 给新项目随机分配一个主题色；优先避开其他项目已经用到的颜色。 */
export function randomProjectColor(
  paths: readonly string[],
  colors: Readonly<Record<string, string>>
): string {
  const used = new Set<string>()
  for (const path of paths) {
    const color = colors[projectDisplayKey(path)]
    if (color) used.add(color)
  }
  const unused = PROJECT_COLOR_CHOICES.filter((color) => !used.has(color))
  const pool = unused.length > 0 ? unused : PROJECT_COLOR_CHOICES
  return pool[Math.floor(Math.random() * pool.length)] ?? PROJECT_COLOR_CHOICES[0]
}

/** 非 React 场景（通知、事件回调）读取当前显示名。 */
export function projectDisplayName(path: string, fallback?: string): string {
  return displayNameOf(useProjectDisplay.getState().names, path, fallback)
}

export type ProjectDisplayPatch = {
  /** 新显示名；null 或与文件夹名相同表示清除别名。 */
  name?: string | null
  /** 新颜色；null 表示恢复默认色。 */
  color?: string | null
  pinned?: boolean
}

export type ProjectDisplayState = {
  names: Record<string, string>
  colors: Record<string, string>
  pinned: ReadonlySet<string>
  // 返回是否成功写入本机存储；失败时内存里的修改仍立即生效。
  update: (path: string, patch: ProjectDisplayPatch) => boolean
  reload: () => void
}

function hasStorage(): boolean {
  return typeof localStorage !== 'undefined'
}

function readRecord(key: string): Record<string, unknown> {
  if (!hasStorage()) return {}
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(key) ?? '{}')
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {}
  } catch {
    return {}
  }
}

function readNameMap(raw: unknown): Record<string, string> {
  const result: Record<string, string> = {}
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return result
  for (const [path, value] of Object.entries(raw)) {
    if (typeof value !== 'string') continue
    const key = projectDisplayKey(path)
    const name = value.trim().slice(0, MAX_PROJECT_NAME)
    if (key && name) result[key] = name
  }
  return result
}

function readColors(): Record<string, string> {
  const raw = readRecord(COLORS_KEY)
  const result: Record<string, string> = {}
  for (const [path, value] of Object.entries(raw)) {
    const key = projectDisplayKey(path)
    if (key && typeof value === 'string' && value.trim()) result[key] = value
  }
  return result
}

function readPinned(): Set<string> {
  if (!hasStorage()) return new Set()
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(PINNED_KEY) ?? '[]')
    if (!Array.isArray(parsed)) return new Set()
    return new Set(
      parsed
        .filter((value): value is string => typeof value === 'string')
        .map(projectDisplayKey)
        .filter(Boolean)
    )
  } catch {
    return new Set()
  }
}

function readNames(): Record<string, string> {
  const legacy = readNameMap(readRecord(LEGACY_PREFERENCES_KEY).projectNames)
  // 新壳自己的记录优先，避免旧壳里过期的别名覆盖刚改过的名称。
  return { ...legacy, ...readNameMap(readRecord(NAMES_KEY)) }
}

function readPreferences(): Pick<ProjectDisplayState, 'names' | 'colors' | 'pinned'> {
  return { names: readNames(), colors: readColors(), pinned: readPinned() }
}

// 三个键分开写：一个键写失败时不连累其他偏好，调用方只根据返回值提示“重启后可能不保留”。
function writePreferences(state: Pick<ProjectDisplayState, 'names' | 'colors' | 'pinned'>): boolean {
  if (!hasStorage()) return false
  let persisted = true
  try {
    localStorage.setItem(NAMES_KEY, JSON.stringify(state.names))
  } catch {
    persisted = false
  }
  try {
    localStorage.setItem(COLORS_KEY, JSON.stringify(state.colors))
  } catch {
    persisted = false
  }
  try {
    localStorage.setItem(PINNED_KEY, JSON.stringify([...state.pinned]))
  } catch {
    persisted = false
  }
  return persisted
}

export const useProjectDisplay = create<ProjectDisplayState>((set, get) => ({
  ...readPreferences(),
  update: (path, patch) => {
    const key = projectDisplayKey(path)
    if (!key) return false
    const current = get()
    const names = { ...current.names }
    if (patch.name !== undefined) {
      const name = normalizeProjectName(path, patch.name)
      if (name) names[key] = name
      else delete names[key]
    }
    const colors = { ...current.colors }
    if (patch.color !== undefined) {
      if (patch.color) colors[key] = patch.color
      else delete colors[key]
    }
    let pinned = current.pinned
    if (patch.pinned !== undefined) {
      const next = new Set(current.pinned)
      if (patch.pinned) next.add(key)
      else next.delete(key)
      pinned = next
    }
    set({ names, colors, pinned })
    return writePreferences({ names, colors, pinned })
  },
  reload: () => set(readPreferences())
}))

// 其他窗口或旧壳改了同一份偏好时同步到当前窗口，避免两边互相覆盖。
if (typeof window !== 'undefined') {
  window.addEventListener('storage', (event) => {
    if (event.key === null || [NAMES_KEY, COLORS_KEY, PINNED_KEY, LEGACY_PREFERENCES_KEY].includes(event.key)) {
      useProjectDisplay.getState().reload()
    }
  })
}
