// Terminal tabs keep a per-conversation order the user chose; new terminals append in core order.
const STORAGE_PREFIX = 'assay.terminalOrder.'

export function moveTerminal(
  ids: readonly string[],
  from: string,
  to: string
): string[] {
  const fromIndex = ids.indexOf(from)
  const toIndex = ids.indexOf(to)
  if (fromIndex < 0 || toIndex < 0 || fromIndex === toIndex) return [...ids]
  const next = [...ids]
  const [moved] = next.splice(fromIndex, 1)
  if (moved === undefined) return [...ids]
  next.splice(toIndex, 0, moved)
  return next
}

/** Keep the remembered order, append terminals the order has not seen yet in their input order. */
export function mergeTerminalOrder(
  ids: readonly string[],
  order: readonly string[]
): string[] {
  const present = new Set(ids)
  const seen = new Set<string>()
  const next: string[] = []
  for (const id of order) {
    if (present.has(id) && !seen.has(id)) {
      seen.add(id)
      next.push(id)
    }
  }
  for (const id of ids) {
    if (!seen.has(id)) {
      seen.add(id)
      next.push(id)
    }
  }
  return next
}

export function readTerminalOrder(conversationId: string): string[] {
  if (!conversationId) return []
  try {
    const raw = localStorage.getItem(`${STORAGE_PREFIX}${conversationId}`)
    if (!raw) return []
    const parsed: unknown = JSON.parse(raw)
    return Array.isArray(parsed)
      ? parsed.filter((id): id is string => typeof id === 'string')
      : []
  } catch {
    return []
  }
}

export function rememberTerminalOrder(conversationId: string, ids: readonly string[]): void {
  if (!conversationId) return
  try {
    localStorage.setItem(`${STORAGE_PREFIX}${conversationId}`, JSON.stringify(ids))
  } catch {
    // 隐私窗口写不进去时只影响下次启动的标签顺序。
  }
}
