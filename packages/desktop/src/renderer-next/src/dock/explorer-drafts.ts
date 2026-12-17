import type { FileLineEnding } from './file-format'

// 未保存的文件草稿放在 IndexedDB：2 MiB 的源码放 localStorage 很容易挤爆共享配额。
// 保存成功、取消编辑或确认关闭标签后删除；崩溃或退出时留下的记录在下次打开同一文件时恢复。
const DB_NAME = 'assay-explorer-drafts'
const DB_VERSION = 1
const STORE = 'drafts'
const CONVERSATION_INDEX = 'conversation'
const MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000
const SAVE_THROTTLE_MS = 1_000

export type StoredFileDraft = {
  conversationId: string
  path: string
  /** 编辑器里的当前文本（已归一为 LF）。 */
  text: string
  /** 这份草稿开始编辑时磁盘上的文本；用于发现磁盘后来又变过。 */
  base: string
  /** base 对应的 mtime。 */
  mtimeMs: number | null
  bom?: boolean
  lineEnding?: FileLineEnding
  at: number
}

type DraftRecord = StoredFileDraft & { id: string }

const timers = new Map<string, ReturnType<typeof setTimeout>>()
const pending = new Map<string, StoredFileDraft>()

function keyOf(conversationId: string, path: string): string {
  return `${conversationId}\u0000${path}`
}

let dbPromise: Promise<IDBDatabase | null> | null = null

function openDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null)
  if (!dbPromise) {
    dbPromise = new Promise((resolve) => {
      try {
        const request = indexedDB.open(DB_NAME, DB_VERSION)
        request.onupgradeneeded = () => {
          const db = request.result
          if (!db.objectStoreNames.contains(STORE)) {
            const store = db.createObjectStore(STORE, { keyPath: 'id' })
            store.createIndex(CONVERSATION_INDEX, 'conversationId')
          }
        }
        request.onsuccess = () => resolve(request.result)
        request.onerror = () => resolve(null)
        request.onblocked = () => resolve(null)
      } catch {
        resolve(null)
      }
    })
  }
  return dbPromise
}

function withStore<T>(
  db: IDBDatabase,
  mode: IDBTransactionMode,
  run: (store: IDBObjectStore) => IDBRequest<T> | null
): Promise<T | null> {
  return new Promise((resolve) => {
    try {
      const transaction = db.transaction(STORE, mode)
      const request = run(transaction.objectStore(STORE))
      let result: T | null = null
      if (request) request.onsuccess = () => (result = request.result)
      transaction.oncomplete = () => resolve(result)
      transaction.onerror = () => resolve(null)
      transaction.onabort = () => resolve(null)
    } catch {
      resolve(null)
    }
  })
}

async function write(entry: StoredFileDraft): Promise<void> {
  const db = await openDb()
  if (!db) return
  const record: DraftRecord = { ...entry, id: keyOf(entry.conversationId, entry.path) }
  await withStore(db, 'readwrite', (store) => store.put(record))
}

async function remove(conversationId: string, path: string): Promise<void> {
  const db = await openDb()
  if (!db) return
  await withStore(db, 'readwrite', (store) => store.delete(keyOf(conversationId, path)))
}

export async function loadFileDraft(
  conversationId: string,
  path: string
): Promise<StoredFileDraft | null> {
  const db = await openDb()
  if (!db) return null
  const record = await withStore<DraftRecord | undefined>(db, 'readonly', (store) =>
    store.get(keyOf(conversationId, path))
  )
  if (!record || Date.now() - record.at > MAX_AGE_MS) {
    if (record) await remove(conversationId, path)
    return null
  }
  return {
    conversationId: record.conversationId,
    path: record.path,
    text: record.text,
    base: record.base,
    mtimeMs: record.mtimeMs,
    ...(record.bom !== undefined ? { bom: record.bom } : {}),
    ...(record.lineEnding ? { lineEnding: record.lineEnding } : {}),
    at: record.at
  }
}

/** 节流写草稿：连续输入最多每秒落一次盘，不会一直等到停下来。 */
export function scheduleFileDraft(entry: Omit<StoredFileDraft, 'at'>): void {
  const key = keyOf(entry.conversationId, entry.path)
  pending.set(key, { ...entry, at: Date.now() })
  if (timers.has(key)) return
  timers.set(
    key,
    setTimeout(() => {
      timers.delete(key)
      const value = pending.get(key)
      pending.delete(key)
      if (value) void write(value)
    }, SAVE_THROTTLE_MS)
  )
}

/** 立即写出；切会话、关闭标签或关窗时使用。 */
export function flushFileDraft(conversationId: string, path: string): void {
  const key = keyOf(conversationId, path)
  const timer = timers.get(key)
  if (timer) clearTimeout(timer)
  timers.delete(key)
  const value = pending.get(key)
  pending.delete(key)
  if (value) void write(value)
}

export function forgetFileDraft(conversationId: string, path: string): void {
  const key = keyOf(conversationId, path)
  const timer = timers.get(key)
  if (timer) clearTimeout(timer)
  timers.delete(key)
  pending.delete(key)
  void remove(conversationId, path)
}

export function flushPendingFileDrafts(): void {
  for (const key of [...timers.keys()]) {
    const value = pending.get(key)
    const timer = timers.get(key)
    if (timer) clearTimeout(timer)
    timers.delete(key)
    pending.delete(key)
    if (value) void write(value)
  }
}

if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  window.addEventListener('pagehide', flushPendingFileDrafts)
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') flushPendingFileDrafts()
  })
}

// A directory rename or delete moves/removes the drafts beneath it too.
export async function moveFileDrafts(
  conversationId: string,
  from: string,
  to: string
): Promise<void> {
  const prefix = `${from}${from.includes('\\') ? '\\' : '/'}`
  const movedPath = (path: string) => (path === from ? to : `${to}${path.slice(from.length)}`)
  // 还在防抖队列里的草稿也要跟着改名；先摘出来，等数据库记录移动后重新排队。
  const pendingMoves: StoredFileDraft[] = []
  for (const [key, entry] of pending) {
    if (entry.conversationId !== conversationId) continue
    if (entry.path !== from && !entry.path.startsWith(prefix)) continue
    const timer = timers.get(key)
    if (timer) clearTimeout(timer)
    timers.delete(key)
    pending.delete(key)
    pendingMoves.push(entry)
  }
  const db = await openDb()
  if (db) {
    const records = await withStore<DraftRecord[]>(db, 'readonly', (store) => {
      const index = store.index(CONVERSATION_INDEX)
      return index.getAll(conversationId)
    })
    const moved = (records ?? []).filter(
      (record) => record.path === from || record.path.startsWith(prefix)
    )
    if (moved.length) {
      await new Promise<void>((resolve) => {
        try {
          const transaction = db.transaction(STORE, 'readwrite')
          const store = transaction.objectStore(STORE)
          for (const record of moved) {
            const path = movedPath(record.path)
            store.delete(record.id)
            store.put({ ...record, id: keyOf(conversationId, path), path })
          }
          transaction.oncomplete = () => resolve()
          transaction.onerror = () => resolve()
          transaction.onabort = () => resolve()
        } catch {
          resolve()
        }
      })
    }
  }
  for (const entry of pendingMoves) {
    const { at: _at, ...rest } = entry
    scheduleFileDraft({ ...rest, path: movedPath(entry.path) })
  }
}

export async function deleteFileDraftsUnder(conversationId: string, path: string): Promise<void> {
  const prefix = `${path}${path.includes('\\') ? '\\' : '/'}`
  // 防抖队列里的草稿还没进数据库，也要在这里丢掉，否则删除后可能又写回旧路径。
  for (const [key, entry] of pending) {
    if (entry.conversationId !== conversationId) continue
    if (entry.path !== path && !entry.path.startsWith(prefix)) continue
    const timer = timers.get(key)
    if (timer) clearTimeout(timer)
    timers.delete(key)
    pending.delete(key)
  }
  const db = await openDb()
  if (!db) return
  const records = await withStore<DraftRecord[]>(db, 'readonly', (store) => {
    const index = store.index(CONVERSATION_INDEX)
    return index.getAll(conversationId)
  })
  if (!records) return
  const doomed = records.filter(
    (record) => record.path === path || record.path.startsWith(prefix)
  )
  for (const record of doomed) {
    const key = keyOf(conversationId, record.path)
    const timer = timers.get(key)
    if (timer) clearTimeout(timer)
    timers.delete(key)
    pending.delete(key)
  }
  if (!doomed.length) return
  await new Promise<void>((resolve) => {
    try {
      const transaction = db.transaction(STORE, 'readwrite')
      const store = transaction.objectStore(STORE)
      for (const record of doomed) store.delete(record.id)
      transaction.oncomplete = () => resolve()
      transaction.onerror = () => resolve()
      transaction.onabort = () => resolve()
    } catch {
      resolve()
    }
  })
}
