// 未发送的输入按会话保存，切换聊天或重启应用都不会丢。
// 文字和引用很小，放在 localStorage；图片字节放在 IndexedDB，避免一张 10 MB 的截图撑爆
// localStorage 的共享配额。任何存储失败都只损失草稿本身，不阻断发送。
import { ChatReference } from '@antumi/protocol'
import { shiftMentions } from './composer-content'
import type { ReplyQuote } from './message-quote'

/** 草稿里图片的元数据；真正的字节在 IndexedDB。 */
export type DraftImage = {
  /** 稳定键：恢复预览、覆盖保存和删除都靠它。 */
  key: string
  name: string
  /** 图片 MIME 类型，重建 File 时使用。 */
  type: string
  /** 字节数；用于判断草稿是否变化。 */
  size: number
  lastModified: number
  /** 已上传到 core 的附件 id；恢复时先核对它是否还在。 */
  attachmentId?: string
  /** MIME+size+sha256；用于恢复后继续去重，不必重新读图。 */
  hash?: string
}

export type ComposerDraft = {
  text: string
  /** 旧字段：只保存第一条引用，供旧版本读取；新代码优先看 quotes。 */
  quote: ReplyQuote | null
  /** 回复的多条消息；顺序就是发送时引用块的顺序。 */
  quotes?: ReplyQuote[]
  images: DraftImage[]
  /** 正文里的结构化引用（文件/会话/Agent/小队），offset 指向 text。 */
  references: ChatReference[]
  /** 光标位置；切换会话或重启后恢复。 */
  caret?: number
}

export type RestoredDraftImage = {
  key: string
  file: File
  attachmentId?: string
  hash?: string
}

/** 与 conversations.send 的正文上限一致，防止一条异常草稿无限增长。 */
export const MAX_DRAFT_TEXT = 100_000
const MAX_DRAFT_IMAGES = 10
const PREFIX = 'assay.draft.'
const DB_NAME = 'assay-drafts'
const DB_VERSION = 1
const STORE = 'images'
const CONVERSATION_INDEX = 'conversation'

function emptyDraft(): ComposerDraft {
  return { text: '', quote: null, images: [], references: [] }
}

function draftKey(conversationId: string): string {
  return PREFIX + conversationId
}

// 每次清空草稿都递增版本；正在进行的图片恢复据此放弃，避免已发送的图片在清空后又贴回来。
const revisions = new Map<string, number>()
function revisionOf(conversationId: string): number {
  return revisions.get(conversationId) ?? 0
}

function boundedText(value: string): string {
  return value.slice(0, MAX_DRAFT_TEXT)
}

function normalizeQuote(value: unknown): ReplyQuote | null {
  if (!value || typeof value !== 'object') return null
  const candidate = value as Record<string, unknown>
  return typeof candidate.author === 'string' && typeof candidate.text === 'string'
    ? { author: candidate.author, text: candidate.text }
    : null
}

function normalizeImage(value: unknown): DraftImage | null {
  if (!value || typeof value !== 'object') return null
  const candidate = value as Record<string, unknown>
  if (
    typeof candidate.key !== 'string' ||
    !candidate.key ||
    typeof candidate.name !== 'string' ||
    typeof candidate.type !== 'string' ||
    typeof candidate.size !== 'number' ||
    !Number.isFinite(candidate.size) ||
    typeof candidate.lastModified !== 'number' ||
    !Number.isFinite(candidate.lastModified)
  ) {
    return null
  }
  return {
    key: candidate.key,
    name: candidate.name,
    type: candidate.type,
    size: candidate.size,
    lastModified: candidate.lastModified,
    ...(typeof candidate.attachmentId === 'string' && candidate.attachmentId
      ? { attachmentId: candidate.attachmentId }
      : {}),
    ...(typeof candidate.hash === 'string' && candidate.hash ? { hash: candidate.hash } : {})
  }
}

function normalizeDraft(value: unknown): ComposerDraft | null {
  if (!value || typeof value !== 'object') return null
  const candidate = value as Record<string, unknown>
  if (typeof candidate.text !== 'string') return null
  const text = boundedText(candidate.text)
  const images = Array.isArray(candidate.images)
    ? candidate.images
        .map(normalizeImage)
        .filter((image): image is DraftImage => image !== null)
        .slice(0, MAX_DRAFT_IMAGES)
    : []
  const references = Array.isArray(candidate.references)
    ? candidate.references.flatMap((entry) => {
        const parsed = ChatReference.safeParse(entry)
        return parsed.success && parsed.data.end <= text.length ? [parsed.data] : []
      })
    : []
  const caret =
    typeof candidate.caret === 'number' && Number.isFinite(candidate.caret)
      ? Math.max(0, Math.min(text.length, Math.trunc(candidate.caret)))
      : undefined
  const single = normalizeQuote(candidate.quote)
  const quotes = Array.isArray(candidate.quotes)
    ? candidate.quotes
        .map(normalizeQuote)
        .filter((quote): quote is ReplyQuote => quote !== null)
        .slice(0, 20)
    : single
      ? [single]
      : []
  return {
    text,
    quote: quotes[0] ?? null,
    ...(quotes.length ? { quotes } : {}),
    images,
    references,
    ...(caret !== undefined ? { caret } : {})
  }
}

// 内存里先改，250ms 后合并落盘；按键再多也只写一次 localStorage。
// flushed 记录 localStorage 里已有的版本，用来判断另一个窗口的改动能不能安全采纳。
type CachedDraft = { draft: ComposerDraft; flushed: string | null }
const memory = new Map<string, CachedDraft>()
const timers = new Map<string, ReturnType<typeof setTimeout>>()
const subscribers = new Map<string, Set<(draft: ComposerDraft) => void>>()
const DEBOUNCE_MS = 250
// 草稿文本可以很大；只缓存最近用过的若干会话，避免切过很多会话后整份草稿常驻内存。
const MAX_CACHED_DRAFTS = 60
const failures = new Set<string>()
const saveListeners = new Set<() => void>()

// 写入缓存并把它挪到最近使用的位置；淘汰时跳过还在防抖或保存失败的草稿，不能丢内容。
function rememberCachedDraft(conversationId: string, entry: CachedDraft): void {
  memory.delete(conversationId)
  memory.set(conversationId, entry)
  while (memory.size > MAX_CACHED_DRAFTS) {
    let candidate: string | null = null
    for (const key of memory.keys()) {
      if (key === conversationId) continue
      if (timers.has(key) || failures.has(key)) continue
      candidate = key
      break
    }
    if (candidate === null) break
    memory.delete(candidate)
  }
}

/** 只通知持久化状态变化，避免每次按键都刷新其他会话。 */
export function subscribeDraftSave(listener: () => void): () => void {
  saveListeners.add(listener)
  return () => saveListeners.delete(listener)
}

export function draftSaveFailed(id: string | null): boolean {
  return id !== null && failures.has(id)
}

function markFailure(id: string, failed: boolean): void {
  if (failures.has(id) === failed) return
  if (failed) failures.add(id)
  else failures.delete(id)
  for (const listener of saveListeners) listener()
}

function cloneDraft(draft: ComposerDraft): ComposerDraft {
  return {
    ...draft,
    images: draft.images.map((image) => ({ ...image })),
    references: draft.references.map((reference) => ({ ...reference }))
  }
}

function parseRaw(raw: string | null): ComposerDraft {
  if (!raw) return emptyDraft()
  // 旧版本把这个键直接存成纯文本；不做 JSON 解析，保留用户原样输入。
  if (!raw.startsWith('{')) return { text: boundedText(raw), quote: null, images: [], references: [] }
  try {
    const parsed: unknown = JSON.parse(raw)
    return normalizeDraft(parsed) ?? emptyDraft()
  } catch {
    // 以 { 开头的普通文本也可能解析失败；宁可当成旧草稿，也不要静默丢弃。
    return { text: boundedText(raw), quote: null, images: [], references: [] }
  }
}

function normalized(draft: ComposerDraft): ComposerDraft {
  const text = boundedText(draft.text)
  const caret =
    draft.caret === undefined ? undefined : Math.max(0, Math.min(text.length, Math.trunc(draft.caret)))
  const quotes = draft.quotes ?? (draft.quote ? [draft.quote] : [])
  return {
    text,
    quote: quotes[0] ?? null,
    ...(quotes.length ? { quotes } : {}),
    images: draft.images.slice(0, MAX_DRAFT_IMAGES),
    references: draft.references.filter((reference) => reference.end <= text.length),
    ...(caret !== undefined ? { caret } : {})
  }
}

function serialize(draft: ComposerDraft): string | null {
  const value = normalized(draft)
  if (!value.text && !value.quote && !value.images.length && !value.references.length) return null
  return JSON.stringify(value)
}

export function readDraft(conversationId: string | null): ComposerDraft {
  if (!conversationId) return emptyDraft()
  const cached = memory.get(conversationId)
  if (cached) {
    // 命中后挪到末尾，Map 的插入顺序充当 LRU。
    rememberCachedDraft(conversationId, cached)
    return cloneDraft(cached.draft)
  }
  let raw: string | null
  try {
    raw = localStorage.getItem(draftKey(conversationId))
  } catch {
    return emptyDraft()
  }
  const draft = parseRaw(raw)
  // 从没写过草稿的会话不占缓存；否则切过很多会话会积下大量空记录。
  if (raw !== null) rememberCachedDraft(conversationId, { draft, flushed: raw })
  return cloneDraft(draft)
}

function scheduleFlush(conversationId: string): void {
  const existing = timers.get(conversationId)
  if (existing) clearTimeout(existing)
  timers.set(conversationId, setTimeout(() => flushDraft(conversationId), DEBOUNCE_MS))
}

/** 立即写出这条草稿；切换会话、关窗前或读之前需要保证落盘时调用。 */
export function flushDraft(conversationId: string): void {
  const timer = timers.get(conversationId)
  if (timer) {
    clearTimeout(timer)
    timers.delete(conversationId)
  }
  const cached = memory.get(conversationId)
  if (!cached) return
  const raw = serialize(cached.draft)
  try {
    if (raw === null) {
      localStorage.removeItem(draftKey(conversationId))
      // 已清空的草稿不需要留在内存里；下次读取直接得到空草稿。
      memory.delete(conversationId)
    } else {
      localStorage.setItem(draftKey(conversationId), raw)
      cached.flushed = raw
    }
    markFailure(conversationId, false)
  } catch {
    // 保留内存副本，切换、关窗或用户主动重试时再次写入。
    markFailure(conversationId, true)
  }
}

export function flushDrafts(): void {
  for (const conversationId of new Set([...timers.keys(), ...failures])) {
    flushDraft(conversationId)
  }
}

function writeStored(conversationId: string, draft: ComposerDraft): void {
  rememberCachedDraft(conversationId, {
    draft: normalized(draft),
    flushed: memory.get(conversationId)?.flushed ?? null
  })
  scheduleFlush(conversationId)
}

// 另一个窗口写了草稿：本地没有未落盘修改时采纳它；两边同时编辑时保留本地，下一次落盘覆盖。
function onStorage(event: StorageEvent): void {
  if (!event.key?.startsWith(PREFIX)) return
  const conversationId = event.key.slice(PREFIX.length)
  const cached = memory.get(conversationId)
  if (cached && (cached.flushed ?? null) !== serialize(cached.draft)) return
  const draft = parseRaw(event.newValue)
  rememberCachedDraft(conversationId, { draft, flushed: event.newValue })
  for (const listener of subscribers.get(conversationId) ?? []) listener(cloneDraft(draft))
}

if (typeof window !== 'undefined') {
  window.addEventListener('storage', onStorage)
  window.addEventListener('pagehide', flushDrafts)
}

/** 另一个窗口改了同一草稿时通知当前输入框；返回取消订阅。 */
export function subscribeDraft(
  conversationId: string | null,
  listener: (draft: ComposerDraft) => void
): () => void {
  if (!conversationId) return () => {}
  const set = subscribers.get(conversationId) ?? new Set<(draft: ComposerDraft) => void>()
  set.add(listener)
  subscribers.set(conversationId, set)
  return () => {
    set.delete(listener)
    if (!set.size) subscribers.delete(conversationId)
  }
}

/** 只更新正文，保留引用和图片元数据；引用随编辑移动。 */
export function writeDraftText(conversationId: string | null, text: string, caret: number | null = null): void {
  if (!conversationId) return
  const current = readDraft(conversationId)
  const bounded = boundedText(text)
  writeStored(conversationId, {
    ...current,
    text: bounded,
    references: shiftMentions(current.references, current.text, bounded, caret),
    ...(caret !== null
      ? { caret: Math.max(0, Math.min(bounded.length, Math.trunc(caret))) }
      : {})
  })
}

/** 只记光标，不改正文；随草稿一起防抖落盘。 */
export function writeDraftCaret(conversationId: string | null, caret: number): void {
  if (!conversationId) return
  const current = readDraft(conversationId)
  const bounded = Math.max(0, Math.min(current.text.length, Math.trunc(caret)))
  if (current.caret === bounded) return
  writeStored(conversationId, { ...current, caret: bounded })
}

/** 一次性写入正文与引用，用于插入提及/长粘贴这类不能分开算位移的操作。 */
export function writeDraftContent(
  conversationId: string | null,
  content: { text: string; references: readonly ChatReference[] }
): void {
  if (!conversationId) return
  const current = readDraft(conversationId)
  const text = boundedText(content.text)
  writeStored(conversationId, {
    ...current,
    text,
    references: [...content.references],
    ...(current.caret !== undefined
      ? { caret: Math.max(0, Math.min(text.length, current.caret)) }
      : {})
  })
}

export function writeDraftReferences(conversationId: string | null, references: readonly ChatReference[]): void {
  if (!conversationId) return
  const current = readDraft(conversationId)
  writeStored(conversationId, { ...current, references: [...references] })
}

/** 只更新回复引用，保留正文和图片。 */
export function writeDraftQuotes(conversationId: string | null, quotes: readonly ReplyQuote[]): void {
  if (!conversationId) return
  const current = readDraft(conversationId)
  const next = quotes.slice(0, 20).map((quote) => ({ ...quote }))
  const value: ComposerDraft = { ...current, quote: next[0] ?? null }
  if (next.length) value.quotes = next
  else delete value.quotes
  writeStored(conversationId, value)
}

/** 旧调用只给一条引用；内部仍写成多引用，读取时兼容旧字段。 */
export function writeDraftQuote(conversationId: string | null, quote: ReplyQuote | null): void {
  writeDraftQuotes(conversationId, quote ? [quote] : [])
}

/** 只更新图片元数据；字节由 saveDraftImages 写入 IndexedDB。 */
export function writeDraftImages(
  conversationId: string | null,
  images: readonly { key: string; file: File; attachmentId?: string | null; hash?: string | null }[]
): void {
  if (!conversationId) return
  const current = readDraft(conversationId)
  writeStored(conversationId, { ...current, images: images.map(metaOf).slice(0, MAX_DRAFT_IMAGES) })
}

function metaOf(image: { key: string; file: File; attachmentId?: string | null; hash?: string | null }): DraftImage {
  return {
    key: image.key,
    name: image.file.name || '剪贴板图片',
    type: image.file.type,
    size: image.file.size,
    lastModified: image.file.lastModified,
    ...(image.attachmentId ? { attachmentId: image.attachmentId } : {}),
    ...(image.hash ? { hash: image.hash } : {})
  }
}

/**
 * 原子地清掉这条草稿：文字和引用立刻从 localStorage 消失，图片字节随后在同一个
 * IndexedDB 事务里删除。发送成功后调用，接下来重开聊天不会再恢复已发出的内容。
 */
export function clearDraft(conversationId: string | null): void {
  if (!conversationId) return
  revisions.set(conversationId, revisionOf(conversationId) + 1)
  const timer = timers.get(conversationId)
  if (timer) {
    clearTimeout(timer)
    timers.delete(conversationId)
  }
  // 删除失败时保留空快照，避免旧文本立刻重新出现在输入框里。
  memory.set(conversationId, { draft: emptyDraft(), flushed: memory.get(conversationId)?.flushed ?? null })
  flushDraft(conversationId)
  if (!failures.has(conversationId)) memory.delete(conversationId)
  void clearStoredImages(conversationId)
}

function sameQuoteList(left: readonly ReplyQuote[], right: readonly ReplyQuote[]): boolean {
  return (
    left.length === right.length &&
    left.every(
      (quote, index) =>
        quote.author === right[index]?.author && quote.text === right[index]?.text
    )
  )
}

/**
 * core 已收下一条消息：只从草稿里移除这条消息自己的正文、引用和图片。
 * 发送被接收后用户可能已经接着写了下一句或贴了新图片，那些内容必须留下；
 * 返回移除后剩下的草稿，调用方据此同步输入框。
 */
export function settleAcceptedDraft(
  conversationId: string | null,
  accepted: { text: string; quotes: readonly ReplyQuote[]; images: number; imageKeys?: readonly string[] }
): ComposerDraft {
  if (!conversationId) return emptyDraft()
  const draft = readDraft(conversationId)
  const textWasSent = draft.text === accepted.text
  const storedQuotes = draft.quotes ?? (draft.quote ? [draft.quote] : [])
  const quotesWereSent = sameQuoteList(storedQuotes, accepted.quotes)
  // 已知具体发送键时只移除那几张，避免把发送期间新贴的图片一起清掉。
  if (accepted.imageKeys !== undefined) {
    const sent = new Set(accepted.imageKeys)
    const value: ComposerDraft = {
      ...draft,
      text: textWasSent ? '' : draft.text,
      references: textWasSent ? [] : draft.references,
      images: draft.images.filter((image) => !sent.has(image.key))
    }
    if (quotesWereSent) {
      value.quote = null
      delete value.quotes
    }
    void removeStoredImages(conversationId, accepted.imageKeys)
    writeStored(conversationId, value)
    return cloneDraft(value)
  }
  // 图片字节只在整份草稿都属于这条消息时删除；文字消息里新加的图片不能被一起清掉。
  if (accepted.images > 0 || (textWasSent && quotesWereSent && draft.images.length === 0)) {
    clearDraft(conversationId)
    if (textWasSent && quotesWereSent) return emptyDraft()
    // 带图片的消息发送期间用户仍可能补写文字，把这些内容放回草稿。
    const rest = emptyDraft()
    if (!textWasSent) {
      rest.text = draft.text
      rest.references = draft.references
    }
    if (!quotesWereSent) {
      rest.quote = storedQuotes[0] ?? null
      if (storedQuotes.length) rest.quotes = storedQuotes
    }
    writeStored(conversationId, rest)
    return cloneDraft(rest)
  }
  const value: ComposerDraft = {
    ...draft,
    text: textWasSent ? '' : draft.text,
    references: textWasSent ? [] : draft.references
  }
  if (quotesWereSent) {
    value.quote = null
    delete value.quotes
  }
  writeStored(conversationId, value)
  return cloneDraft(value)
}

// ---- IndexedDB：只存图片字节，不参与文字草稿 ----

type ImageRecord = {
  /** conversationId + key，作为主键。 */
  id: string
  conversationId: string
  blob: Blob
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

function imageId(conversationId: string, key: string): string {
  return `${conversationId}\u0000${key}`
}

function withStore(
  db: IDBDatabase,
  mode: IDBTransactionMode,
  run: (store: IDBObjectStore) => void
): Promise<void> {
  return new Promise((resolve) => {
    let transaction: IDBTransaction
    try {
      transaction = db.transaction(STORE, mode)
    } catch {
      resolve()
      return
    }
    transaction.oncomplete = () => resolve()
    transaction.onerror = () => resolve()
    transaction.onabort = () => resolve()
    try {
      run(transaction.objectStore(STORE))
    } catch {
      resolve()
    }
  })
}

function deleteByConversation(store: IDBObjectStore, conversationId: string): void {
  const index = store.index(CONVERSATION_INDEX)
  const request = index.openCursor(IDBKeyRange.only(conversationId))
  request.onsuccess = () => {
    const cursor = request.result
    if (!cursor) return
    store.delete(cursor.primaryKey)
    cursor.continue()
  }
}

function clearStoredImages(conversationId: string): Promise<void> {
  return openDb().then((db) => {
    if (!db) return
    return withStore(db, 'readwrite', (store) => deleteByConversation(store, conversationId))
  })
}

// 只删本次发送用掉的图片字节；发送期间新贴的图片仍留在 IndexedDB。
function removeStoredImages(conversationId: string, keys: readonly string[]): Promise<void> {
  if (!keys.length) return Promise.resolve()
  return openDb().then((db) => {
    if (!db) return
    return withStore(db, 'readwrite', (store) => {
      for (const key of keys) store.delete(imageId(conversationId, key))
    })
  })
}

/** 用当前待发送图片覆盖保存：先写元数据，再在一个事务里替换这条会话的全部字节。 */
export async function saveDraftImages(
  conversationId: string | null,
  images: readonly { key: string; file: File; attachmentId?: string | null; hash?: string | null }[]
): Promise<void> {
  if (!conversationId) return
  const started = revisionOf(conversationId)
  writeDraftImages(conversationId, images)
  const db = await openDb()
  // 打开数据库期间草稿已被清空（例如消息刚发送成功）；不要再把旧图片写回来。
  if (!db || revisionOf(conversationId) !== started) return
  await withStore(db, 'readwrite', (store) => {
    const index = store.index(CONVERSATION_INDEX)
    // 已经存在的图片不重写字节；只删除被移除的，再补新增的，避免每次追加都复制全部截图。
    const pending = new Map(images.slice(0, MAX_DRAFT_IMAGES).map((image) => [image.key, image] as const))
    const request = index.openCursor(IDBKeyRange.only(conversationId))
    request.onsuccess = () => {
      const cursor = request.result
      if (cursor) {
        const record = cursor.value as Partial<ImageRecord>
        if (typeof record.id !== 'string') {
          store.delete(cursor.primaryKey)
          cursor.continue()
          return
        }
        const separator = record.id.indexOf('\u0000')
        const key = separator >= 0 ? record.id.slice(separator + 1) : record.id
        if (pending.has(key)) pending.delete(key)
        else store.delete(cursor.primaryKey)
        cursor.continue()
        return
      }
      for (const image of pending.values()) {
        const record: ImageRecord = {
          id: imageId(conversationId, image.key),
          conversationId,
          blob: image.file
        }
        store.put(record)
      }
    }
  })
}

function readStoredImage(db: IDBDatabase, conversationId: string, key: string): Promise<Blob | null> {
  return new Promise((resolve) => {
    try {
      const transaction = db.transaction(STORE, 'readonly')
      const request = transaction.objectStore(STORE).get(imageId(conversationId, key))
      request.onsuccess = () => {
        const record: unknown = request.result
        const blob = record && typeof record === 'object' ? (record as ImageRecord).blob : null
        resolve(blob instanceof Blob ? blob : null)
      }
      request.onerror = () => resolve(null)
      transaction.onabort = () => resolve(null)
    } catch {
      resolve(null)
    }
  })
}

/**
 * 恢复这条草稿的图片文件和预览所需的 File。
 * IndexedDB 不可用、记录缺失或草稿在读取期间被清空时返回空数组，调用方照常可以发送文字。
 */
export async function loadDraftImages(conversationId: string | null): Promise<RestoredDraftImage[]> {
  if (!conversationId) return []
  const started = revisionOf(conversationId)
  const draft = readDraft(conversationId)
  if (!draft.images.length) return []
  const db = await openDb()
  if (!db || revisionOf(conversationId) !== started) return []
  const blobs = await Promise.all(
    draft.images.map((image) => readStoredImage(db, conversationId, image.key))
  )
  if (revisionOf(conversationId) !== started) return []
  const restored: RestoredDraftImage[] = []
  draft.images.forEach((image, index) => {
    const blob = blobs[index]
    if (!blob) return
    try {
      restored.push({
        key: image.key,
        file: new File([blob], image.name, { type: image.type, lastModified: image.lastModified }),
        ...(image.attachmentId ? { attachmentId: image.attachmentId } : {}),
        ...(image.hash ? { hash: image.hash } : {})
      })
    } catch {
      // 没有 File 构造器或 blob 已损坏时跳过这一张，其余图片和文字仍可恢复。
    }
  })
  return restored
}
