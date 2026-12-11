// “需要我”收件箱的历史与通知偏好。
//
// 历史只存在本机 localStorage：它记录每条提醒首次进入收件箱的时间，以及后来被
// 已读/忽略或自动消失（收到条件不再成立）的时间。容量有限，超出后优先丢掉最早的
// 已处理记录，仍在收件箱里的条目不会被挤掉。
//
// 这里是纯数据逻辑，不依赖 React；组件只负责把它接到界面和通知上。

export type NeedsHistoryOutcome = 'read' | 'resolved'

// 收件箱里一条提醒的最小信息，Sidebar 的 NeedItem 可以直接传进来。
export type NeedsHistoryItem = {
  // task:<任务 id> 或 chat:<会话 id>，按它去重。
  key: string
  title: string
  meta: string
  category: string
  conversationId: string | null
}

export type NeedsHistoryEntry = NeedsHistoryItem & {
  // 首次进入“需要我”的时间（毫秒时间戳）。
  seenAt: number
  // 处理完成的时间；null 表示仍留在收件箱里。
  handledAt: number | null
  outcome: NeedsHistoryOutcome | null
}

export type NeedsPreferences = {
  // 任务进入待验收时是否发系统通知。会话与失败的提醒由 AgentNotifications 负责，
  // 这里不重复发送。
  systemNotifications: boolean
  // 开启时只在窗口不活跃（用户不在本应用里）时才提示。
  inactiveOnly: boolean
}

export const NEEDS_HISTORY_KEY = 'assay.needsHistory'
// 最多保留的历史条数；已处理的记录多于此数时按时间从旧到新丢弃。
export const NEEDS_HISTORY_MAX = 40

const NEEDS_NOTIFY_SYSTEM_KEY = 'assay.needsNotifySystem'
const NEEDS_NOTIFY_INACTIVE_KEY = 'assay.needsNotifyInactiveOnly'

export const NEEDS_PREFERENCES_DEFAULT: NeedsPreferences = {
  systemNotifications: true,
  inactiveOnly: true
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function isHistoryEntry(value: unknown): value is NeedsHistoryEntry {
  if (!isRecord(value)) return false
  const outcome = value.outcome
  return (
    typeof value.key === 'string' &&
    typeof value.title === 'string' &&
    typeof value.meta === 'string' &&
    typeof value.category === 'string' &&
    (value.conversationId === null || typeof value.conversationId === 'string') &&
    typeof value.seenAt === 'number' &&
    Number.isFinite(value.seenAt) &&
    (value.handledAt === null || (typeof value.handledAt === 'number' && Number.isFinite(value.handledAt))) &&
    (outcome === null || outcome === 'read' || outcome === 'resolved')
  )
}

// 读取历史；损坏或格式不符的记录直接跳过，坏数据不影响收件箱本身。
export function readNeedsHistory(): readonly NeedsHistoryEntry[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(NEEDS_HISTORY_KEY) ?? '[]')
    if (!Array.isArray(parsed)) return []
    const entries: NeedsHistoryEntry[] = []
    for (const value of parsed) {
      if (isHistoryEntry(value)) entries.push(value)
    }
    return entries.slice(0, NEEDS_HISTORY_MAX)
  } catch {
    return []
  }
}

export function saveNeedsHistory(history: readonly NeedsHistoryEntry[]): void {
  try {
    localStorage.setItem(NEEDS_HISTORY_KEY, JSON.stringify(history.slice(0, NEEDS_HISTORY_MAX)))
  } catch {
    // 存储被禁用或写满时，只影响重启后的历史，不影响本次会话。
  }
}

// 用于排序的参考时间：处理过的看处理时间，仍在收件箱的看进入时间。
function referenceTime(entry: NeedsHistoryEntry): number {
  return entry.handledAt ?? entry.seenAt
}

function sameEntry(a: NeedsHistoryEntry, b: NeedsHistoryEntry): boolean {
  return (
    a.key === b.key &&
    a.title === b.title &&
    a.meta === b.meta &&
    a.category === b.category &&
    a.conversationId === b.conversationId &&
    a.seenAt === b.seenAt &&
    a.handledAt === b.handledAt &&
    a.outcome === b.outcome
  )
}

function sameHistory(a: readonly NeedsHistoryEntry[], b: readonly NeedsHistoryEntry[]): boolean {
  if (a.length !== b.length) return false
  for (let index = 0; index < a.length; index += 1) {
    const left = a[index]
    const right = b[index]
    if (!left || !right || !sameEntry(left, right)) return false
  }
  return true
}

// 按参考时间从新到旧排序；容量满时只裁掉已处理的旧记录，仍在收件箱的不动。
function orderedWithinCapacity(entries: readonly NeedsHistoryEntry[]): NeedsHistoryEntry[] {
  const ordered = [...entries].sort((a, b) => referenceTime(b) - referenceTime(a))
  const pending = ordered.filter((entry) => entry.handledAt === null)
  const handled = ordered.filter((entry) => entry.handledAt !== null)
  const keptHandled = handled.slice(0, Math.max(0, NEEDS_HISTORY_MAX - pending.length))
  return [...pending, ...keptHandled].sort((a, b) => referenceTime(b) - referenceTime(a))
}

// 把当前收件箱与历史对齐：
// - 新出现的提醒记下进入时间；
// - 已自动消失（resolved）后同一 id 又回到收件箱的，视为新一轮提醒并重新计时；
// - 上一次同步时还在、这一次消失的提醒标为“已处理”（收到条件已不成立）；
// - previousActive 为 null 表示本次启动后的首次同步，此时把上次遗留、如今已不在收件箱
//   的未处理记录也视为已处理，避免它们永远占着未处理状态。
export function mergeNeedsHistory(
  history: readonly NeedsHistoryEntry[],
  active: readonly NeedsHistoryItem[],
  previousActive: ReadonlySet<string> | null,
  now: number
): readonly NeedsHistoryEntry[] {
  const byKey = new Map(history.map((entry) => [entry.key, entry]))
  const activeKeys = new Set<string>()

  for (const item of active) {
    activeKeys.add(item.key)
    const existing = byKey.get(item.key)
    if (!existing) {
      byKey.set(item.key, { ...item, seenAt: now, handledAt: null, outcome: null })
      continue
    }
    // 已消失（resolved）后同一 id 又回到收件箱，视为新一轮提醒；已读/忽略且仍留在
    // 收件箱里的（outcome 为 read）保持原来的已处理状态。
    const reentered = existing.handledAt !== null && existing.outcome === 'resolved'
    byKey.set(item.key, {
      ...existing,
      title: item.title,
      meta: item.meta,
      category: item.category,
      conversationId: item.conversationId,
      seenAt: reentered ? now : existing.seenAt,
      handledAt: reentered ? null : existing.handledAt,
      outcome: reentered ? null : existing.outcome
    })
  }

  for (const entry of [...byKey.values()]) {
    if (entry.handledAt !== null || activeKeys.has(entry.key)) continue
    // 首次同步（previousActive 为 null）把遗留的未处理记录也收尾；否则只处理上一次
    // 确实在收件箱里的条目，避免启动早期数据未就绪时误判。
    const wasActive = previousActive === null || previousActive.has(entry.key)
    if (!wasActive) continue
    byKey.set(entry.key, { ...entry, handledAt: now, outcome: 'resolved' })
  }

  const next = orderedWithinCapacity([...byKey.values()])
  return sameHistory(history, next) ? history : next
}

// 用户点“已读/忽略”时立刻记入历史，不依赖下一次收件箱同步。
export function markNeedsHistoryHandled(
  history: readonly NeedsHistoryEntry[],
  items: readonly NeedsHistoryItem[],
  now: number
): readonly NeedsHistoryEntry[] {
  if (!items.length) return history
  const byKey = new Map(history.map((entry) => [entry.key, entry]))
  for (const item of items) {
    const existing = byKey.get(item.key)
    byKey.set(
      item.key,
      existing
        ? { ...existing, handledAt: now, outcome: 'read' }
        : { ...item, seenAt: now, handledAt: now, outcome: 'read' }
    )
  }
  const next = orderedWithinCapacity([...byKey.values()])
  return sameHistory(history, next) ? history : next
}

// “恢复忽略”把这些提醒放回收件箱，历史里也退回未处理状态。
export function restoreNeedsHistory(
  history: readonly NeedsHistoryEntry[],
  keys: ReadonlySet<string>
): readonly NeedsHistoryEntry[] {
  let changed = false
  const next = history.map((entry) => {
    if (!keys.has(entry.key) || entry.handledAt === null) return entry
    changed = true
    return { ...entry, handledAt: null, outcome: null }
  })
  return changed ? next : history
}

// 只清掉已处理的记录，仍在收件箱的条目保留。
export function clearHandledNeedsHistory(
  history: readonly NeedsHistoryEntry[]
): readonly NeedsHistoryEntry[] {
  const next = history.filter((entry) => entry.handledAt === null)
  return next.length === history.length ? history : next
}

function readBoolean(key: string, fallback: boolean): boolean {
  try {
    const value = localStorage.getItem(key)
    return value === 'on' ? true : value === 'off' ? false : fallback
  } catch {
    return fallback
  }
}

function writeBoolean(key: string, value: boolean): void {
  try {
    localStorage.setItem(key, value ? 'on' : 'off')
  } catch {
    // 存储被禁用时只在重启后忘记偏好。
  }
}

export function readNeedsPreferences(): NeedsPreferences {
  return {
    systemNotifications: readBoolean(NEEDS_NOTIFY_SYSTEM_KEY, NEEDS_PREFERENCES_DEFAULT.systemNotifications),
    inactiveOnly: readBoolean(NEEDS_NOTIFY_INACTIVE_KEY, NEEDS_PREFERENCES_DEFAULT.inactiveOnly)
  }
}

export function saveNeedsPreferences(preferences: NeedsPreferences): void {
  writeBoolean(NEEDS_NOTIFY_SYSTEM_KEY, preferences.systemNotifications)
  writeBoolean(NEEDS_NOTIFY_INACTIVE_KEY, preferences.inactiveOnly)
}

// 历史里的时间显示得短一些：刚刚 / N 分钟前 / N 小时前 / 月日。
export function formatNeedsTime(at: number, now: number): string {
  const elapsed = Math.max(0, now - at)
  const minute = 60_000
  const hour = 60 * minute
  const day = 24 * hour
  if (elapsed < minute) return '刚刚'
  if (elapsed < hour) return `${Math.floor(elapsed / minute)} 分钟前`
  if (elapsed < day) return `${Math.floor(elapsed / hour)} 小时前`
  const date = new Date(at)
  return `${date.getMonth() + 1} 月 ${date.getDate()} 日`
}
