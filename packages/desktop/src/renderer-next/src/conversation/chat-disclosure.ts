/**
 * 会话里折叠组的展开状态。
 *
 * 切走再回来时组件会重新挂载，状态原本会丢；按「会话 + 组内第一条」记住用户的选择。
 * 只放在内存里，限制条数，长会话滚动不会无限增长。
 */
const MAX_ENTRIES = 500
const STORAGE_KEY = 'assay.chatDisclosure'
const openState = new Map<string, boolean>()

// 重启后仍保留用户对折叠组的选择；存储不可用时只丢这份记忆。
try {
  const raw = typeof localStorage === 'undefined' ? null : localStorage.getItem(STORAGE_KEY)
  const parsed: unknown = raw ? JSON.parse(raw) : null
  if (Array.isArray(parsed)) {
    for (const entry of parsed) {
      if (!Array.isArray(entry) || entry.length !== 2) continue
      const [key, open] = entry
      if (typeof key === 'string' && typeof open === 'boolean') openState.set(key, open)
    }
  }
} catch {
  // 损坏或不可用的存储从空状态开始。
}

function persist(): void {
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(STORAGE_KEY, JSON.stringify([...openState]))
  } catch {
    // 存储被禁用时只丢重启后的展开状态。
  }
}

export function disclosureKey(conversationId: string | null, stageId: string, itemId: string): string {
  return `${conversationId ?? ''}\u0000${stageId}\u0000${itemId}`
}

export function readDisclosure(key: string): boolean | null {
  const value = openState.get(key)
  if (value === undefined) return null
  // 命中后移到末尾，Map 的插入顺序充当 LRU。
  openState.delete(key)
  openState.set(key, value)
  return value
}

export function writeDisclosure(key: string, open: boolean): void {
  openState.delete(key)
  openState.set(key, open)
  while (openState.size > MAX_ENTRIES) {
    const oldest = openState.keys().next()
    if (oldest.done) break
    openState.delete(oldest.value)
  }
  persist()
}

export function resetDisclosures(): void {
  openState.clear()
  try {
    if (typeof localStorage !== 'undefined') localStorage.removeItem(STORAGE_KEY)
  } catch {
    // 存储不可用时没有需要清的东西。
  }
}
