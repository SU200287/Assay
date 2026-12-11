import { ChatImage, ChatReference, type ChatQueued } from '@antumi/protocol'

/**
 * 取回排队消息编辑的短期凭据。
 *
 * core 先确认撤回、消息随后进输入框；若这两步之间窗口崩溃，队列里已经没有这条消息了。
 * 在撤回前记下它，重开后自动放回输入框；成功放回后删除。
 */
export type RecoveredQueuedEdit = {
  ref: string
  text: string
  references: ChatReference[]
  images: ChatImage[]
  at: number
}

const PREFIX = 'assay.queuedEditRecovery.'

function keyOf(conversationId: string): string {
  return `${PREFIX}${conversationId}`
}

function normalize(value: unknown): RecoveredQueuedEdit | null {
  if (!value || typeof value !== 'object') return null
  const entry = value as Record<string, unknown>
  if (typeof entry.ref !== 'string' || typeof entry.text !== 'string') return null
  const references = Array.isArray(entry.references)
    ? entry.references.flatMap((reference) => {
        const parsed = ChatReference.safeParse(reference)
        return parsed.success && parsed.data.end <= String(entry.text).length ? [parsed.data] : []
      })
    : []
  const images = Array.isArray(entry.images)
    ? entry.images.flatMap((image) => {
        const parsed = ChatImage.safeParse(image)
        return parsed.success ? [parsed.data] : []
      })
    : []
  return {
    ref: entry.ref,
    text: String(entry.text),
    references,
    images,
    at: typeof entry.at === 'number' && Number.isFinite(entry.at) ? entry.at : Date.now()
  }
}

export function rememberQueuedEditRecovery(conversationId: string, entry: ChatQueued): void {
  try {
    const value: RecoveredQueuedEdit = {
      ref: entry.ref,
      text: entry.text,
      references: entry.references ?? [],
      images: entry.images,
      at: Date.now()
    }
    localStorage.setItem(keyOf(conversationId), JSON.stringify(value))
  } catch {
    // 存储不可用时只是少了崩溃恢复；正常取回仍然生效。
  }
}

export function readQueuedEditRecovery(conversationId: string): RecoveredQueuedEdit | null {
  try {
    const raw = localStorage.getItem(keyOf(conversationId))
    return raw ? normalize(JSON.parse(raw) as unknown) : null
  } catch {
    return null
  }
}

export function forgetQueuedEditRecovery(conversationId: string): void {
  try {
    localStorage.removeItem(keyOf(conversationId))
  } catch {
    // 删除失败时下次重开还会再尝试恢复，内容不会丢。
  }
}
