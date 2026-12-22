import { ChatItemList, type ChatItem } from '@antumi/protocol'

/**
 * 会话首屏的本地快照。
 *
 * 只存已经加载过的条目和页游标，换取重启后立刻有内容可画；core 连上后仍以 tail 页为准，
 * 快照只做暖启动，不是权威数据。IndexedDB 不可用（隐私模式、测试环境）时全部静默跳过。
 */
export type CachedChatPage = { before: string | null; cursor?: string | null; truncated?: boolean }

export type CachedConversation = {
  items: ChatItem[]
  page: CachedChatPage
  savedAt: number
  format: number
}

// 旧版本写出的快照可能与页游标不一致（条目从半截开始却声称已到会话开头），
// 升级后忽略旧格式，由 core 的尾页重建一份可靠快照。
const CACHE_RECORD_FORMAT = 2

const DB_NAME = 'assay.conversationCache'
const DB_VERSION = 1
const STORE = 'conversations'
// 单个会话超过 4 MiB 不落盘：展开过大量历史的会话首屏用不上这份快照。
const MAX_JSON_LENGTH = 4 * 1024 * 1024
const MAX_ENTRIES = 20
const MAX_AGE_MS = 30 * 24 * 60 * 60_000
// 内存里只留最近停留过的少量快照：每份最多 4 MiB，留太多会明显抬高渲染进程常驻内存。
const PREFETCH_LIMIT = 3

let opening: Promise<IDBDatabase | null> | null = null
const prefetched = new Map<string, CachedConversation>()
const warming = new Set<string>()

function open(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null)
  opening ??= new Promise((resolve) => {
    try {
      const request = indexedDB.open(DB_NAME, DB_VERSION)
      request.onupgradeneeded = () => {
        const db = request.result
        if (!db.objectStoreNames.contains(STORE)) {
          const store = db.createObjectStore(STORE, { keyPath: 'id' })
          store.createIndex('savedAt', 'savedAt')
        }
      }
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => resolve(null)
      request.onblocked = () => resolve(null)
    } catch {
      resolve(null)
    }
  })
  return opening
}

function pageOf(value: unknown): CachedChatPage | null {
  if (!value || typeof value !== 'object') return null
  const page = value as { before?: unknown; cursor?: unknown; truncated?: unknown }
  if (page.before !== null && typeof page.before !== 'string') return null
  if (page.cursor !== undefined && page.cursor !== null && typeof page.cursor !== 'string') return null
  return {
    before: page.before,
    ...(page.cursor !== undefined ? { cursor: page.cursor } : {}),
    ...(page.truncated === true ? { truncated: true } : {})
  }
}

export function parseCachedConversation(value: unknown): CachedConversation | null {
  if (!value || typeof value !== 'object') return null
  const record = value as { items?: unknown; page?: unknown; savedAt?: unknown; format?: unknown }
  if (record.format !== CACHE_RECORD_FORMAT) return null
  const savedAt = record.savedAt
  if (typeof savedAt !== 'number' || !Number.isFinite(savedAt)) return null
  if (Date.now() - savedAt > MAX_AGE_MS) return null
  const parsed = ChatItemList.safeParse(record.items)
  if (!parsed.success || parsed.data.length === 0) return null
  const page = pageOf(record.page)
  if (!page) return null
  return { items: parsed.data, page, savedAt, format: CACHE_RECORD_FORMAT }
}

export async function loadConversationCache(id: string): Promise<CachedConversation | null> {
  const db = await open()
  if (!db) return null
  return new Promise((resolve) => {
    try {
      const request = db.transaction(STORE, 'readonly').objectStore(STORE).get(id)
      request.onsuccess = () => resolve(parseCachedConversation(request.result))
      request.onerror = () => resolve(null)
    } catch {
      resolve(null)
    }
  })
}

export async function saveConversationCache(
  id: string,
  value: { items: readonly ChatItem[]; page: CachedChatPage }
): Promise<void> {
  if (value.items.length === 0) return
  let size: number
  try {
    size = JSON.stringify(value.items).length
  } catch {
    return
  }
  if (size > MAX_JSON_LENGTH) {
    await deleteConversationCache(id)
    return
  }
  const db = await open()
  if (!db) return
  const savedAt = Date.now()
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE, 'readwrite')
      const store = tx.objectStore(STORE)
      store.put({ id, items: value.items, page: value.page, savedAt, format: CACHE_RECORD_FORMAT })
      const count = store.count()
      count.onsuccess = () => {
        let remove = count.result - MAX_ENTRIES
        if (remove <= 0) return
        const cursor = store.index('savedAt').openCursor()
        cursor.onsuccess = () => {
          const entry = cursor.result
          if (!entry || remove <= 0) return
          remove -= 1
          entry.delete()
          entry.continue()
        }
      }
      tx.oncomplete = () => resolve()
      tx.onerror = () => resolve()
      tx.onabort = () => resolve()
    } catch {
      resolve()
    }
  })
}

export async function deleteConversationCache(id: string): Promise<void> {
  prefetched.delete(id)
  const db = await open()
  if (!db) return
  try {
    db.transaction(STORE, 'readwrite').objectStore(STORE).delete(id)
  } catch {
    // 缓存不可用时只是少了暖启动。
  }
}

/** 悬停/聚焦时把本地快照读进内存，等 select 直接取用，不发起网络请求。 */
export async function warmConversationCache(id: string): Promise<void> {
  if (prefetched.has(id) || warming.has(id)) return
  warming.add(id)
  try {
    const cache = await loadConversationCache(id)
    if (!cache) return
    prefetched.delete(id)
    prefetched.set(id, cache)
    while (prefetched.size > PREFETCH_LIMIT) {
      const oldest = prefetched.keys().next()
      if (oldest.done) break
      prefetched.delete(oldest.value)
    }
  } finally {
    warming.delete(id)
  }
}

export function takePrefetchedConversation(id: string): CachedConversation | null {
  const cache = prefetched.get(id)
  if (!cache) return null
  prefetched.delete(id)
  return cache
}

export function forgetPrefetchedConversation(id: string): void {
  prefetched.delete(id)
}
