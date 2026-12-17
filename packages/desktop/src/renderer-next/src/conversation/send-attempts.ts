// 一次待确认的发送尝试：ref 让 core 对同一条消息去重，attempt 让 core 回报这一次的结果。
// 回复丢失时（断线、窗口关闭），下次发送或重开聊天都用同一组 ref/attempt 重试，
// 已送达的消息不会被当成新消息再发一遍。
import { RPC_ERROR, RpcError, type RpcConnection } from '@antumi/protocol'
import type { ReplyQuote } from './message-quote'
import { SEND_STATUS_BUDGET_MS, withinSendBudget } from './send-budget'

export type SendAttempt = {
  /** conversations.send 的 ref；core 在同一 stage 内按它去重。 */
  ref: string
  /** 这次发送的投递凭据；core 用它区分“同一条消息的哪一次尝试”。 */
  attempt: string
  /** 生成时间，毫秒时间戳；用于清理过期记录。 */
  at: number
  /** 发送时的草稿正文；恢复草稿时只有正文仍一致才清空，避免误删用户后来输入的内容。 */
  text: string
  /** 旧字段：第一条引用，供旧记录读取；新记录优先看 quotes。 */
  quote: ReplyQuote | null
  /** 发送时的全部引用；与 text 一起判断恢复的草稿是否仍是这条消息。 */
  quotes?: ReplyQuote[]
  /** 这条消息带了几张图片；回执到达时只清它自己的图片，用户随后新加的不受影响。 */
  images?: number
  /** 发送时所用草稿图片的本地键；用于只清理这一条消息的图片，保留发送期间新贴的图片。 */
  imageKeys?: string[]
}

const PREFIX = 'assay.sendAttempts.'
/** 只留最近几次，避免一份旧安装无限增长。 */
export const SEND_ATTEMPT_LIMIT = 8
/** 超过一周的尝试不再可能是当前待确认的消息。 */
export const SEND_ATTEMPT_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

function uuid(): string {
  const api = globalThis.crypto
  if (api && typeof api.randomUUID === 'function') return api.randomUUID()
  // 非安全上下文没有 randomUUID；v4 形状的回退足够作为本地去重键。
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (char) => {
    const value = Math.floor(Math.random() * 16)
    return (char === 'x' ? value : (value & 0x3) | 0x8).toString(16)
  })
}

function keyOf(conversationId: string): string {
  return PREFIX + conversationId
}

function normalizeQuote(value: unknown): ReplyQuote | null {
  if (!value || typeof value !== 'object') return null
  const candidate = value as Record<string, unknown>
  return typeof candidate.author === 'string' && typeof candidate.text === 'string'
    ? { author: candidate.author, text: candidate.text }
    : null
}

function normalizeAttempt(value: unknown): SendAttempt | null {
  if (!value || typeof value !== 'object') return null
  const candidate = value as Record<string, unknown>
  if (
    typeof candidate.ref !== 'string' ||
    !UUID.test(candidate.ref) ||
    typeof candidate.attempt !== 'string' ||
    !UUID.test(candidate.attempt) ||
    typeof candidate.at !== 'number' ||
    !Number.isFinite(candidate.at) ||
    typeof candidate.text !== 'string'
  ) {
    return null
  }
  const quotes = Array.isArray(candidate.quotes)
    ? candidate.quotes
        .map(normalizeQuote)
        .filter((quote): quote is ReplyQuote => quote !== null)
        .slice(0, 20)
    : []
  const fallback = normalizeQuote(candidate.quote)
  const images =
    typeof candidate.images === 'number' && Number.isInteger(candidate.images) && candidate.images > 0
      ? candidate.images
      : undefined
  const imageKeys = Array.isArray(candidate.imageKeys)
    ? candidate.imageKeys
        .filter((key): key is string => typeof key === 'string' && key.length > 0)
        .slice(0, 10)
    : []
  return {
    ref: candidate.ref,
    attempt: candidate.attempt,
    at: candidate.at,
    text: candidate.text,
    quote: quotes[0] ?? fallback ?? null,
    ...(quotes.length || fallback ? { quotes: quotes.length ? quotes : [fallback!] } : {}),
    ...(images !== undefined ? { images } : {}),
    ...(imageKeys.length ? { imageKeys } : {})
  }
}

/** 新建一条尝试；ref 与 attempt 都是 UUID，直接满足协议校验。 */
export function newSendAttempt(input: {
  text: string
  quote?: ReplyQuote | null
  quotes?: readonly ReplyQuote[]
  /** 随这条消息发送的图片数；没有图片时不写入记录。 */
  images?: number
  /** 随这条消息发送的草稿图片键；没有图片时不写入记录。 */
  imageKeys?: readonly string[]
}): SendAttempt {
  const quotes = (input.quotes ?? (input.quote ? [input.quote] : []))
    .slice(0, 20)
    .map((quote) => ({ author: quote.author, text: quote.text }))
  const imageKeys = (input.imageKeys ?? []).filter((key) => key.length > 0).slice(0, 10)
  return {
    ref: uuid(),
    attempt: uuid(),
    at: Date.now(),
    text: input.text,
    quote: quotes[0] ?? null,
    ...(quotes.length ? { quotes } : {}),
    ...(input.images && input.images > 0 ? { images: input.images } : {}),
    ...(imageKeys.length ? { imageKeys } : {})
  }
}

/** 只保留有界且仍新鲜的记录；导出供测试验证边界。 */
export function pruneSendAttempts(
  entries: readonly SendAttempt[],
  now = Date.now(),
  limit = SEND_ATTEMPT_LIMIT,
  maxAgeMs = SEND_ATTEMPT_MAX_AGE_MS
): SendAttempt[] {
  return entries
    .filter((entry) => entry.at <= now && now - entry.at <= maxAgeMs)
    .slice(-Math.max(1, limit))
}

export function readSendAttempts(conversationId: string): SendAttempt[] {
  try {
    const raw = localStorage.getItem(keyOf(conversationId))
    if (!raw) return []
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed
      .map(normalizeAttempt)
      .filter((entry): entry is SendAttempt => entry !== null)
  } catch {
    return []
  }
}

/** 最近一次仍未确认且仍新鲜的尝试；没有时返回 null。 */
export function readSendAttempt(conversationId: string): SendAttempt | null {
  const attempts = pruneSendAttempts(readSendAttempts(conversationId))
  return attempts.at(-1) ?? null
}

export function rememberSendAttempt(conversationId: string, attempt: SendAttempt): void {
  try {
    const existing = readSendAttempts(conversationId).filter((entry) => entry.ref !== attempt.ref)
    localStorage.setItem(keyOf(conversationId), JSON.stringify(pruneSendAttempts([...existing, attempt])))
  } catch {
    // 私密窗口或存储已满只损失重试凭据，不阻断这次发送。
  }
}

export function forgetSendAttempt(conversationId: string, ref: string): void {
  try {
    const remaining = readSendAttempts(conversationId).filter((entry) => entry.ref !== ref)
    if (remaining.length) localStorage.setItem(keyOf(conversationId), JSON.stringify(remaining))
    else localStorage.removeItem(keyOf(conversationId))
  } catch {
    // 存储不可用时内存里的调用链仍然按同一 ref 重试。
  }
}

export function sameQuote(left: ReplyQuote | null, right: ReplyQuote | null): boolean {
  return (
    left === right ||
    (left !== null && right !== null && left.author === right.author && left.text === right.text)
  )
}

/** 多条引用按顺序比较；旧记录只有 quote 时视为一条。 */
export function sameQuotes(left: readonly ReplyQuote[] | null | undefined, right: readonly ReplyQuote[] | null | undefined): boolean {
  const a = left ?? []
  const b = right ?? []
  return a.length === b.length && a.every((quote, index) => sameQuote(quote, b[index] ?? null))
}

/** 一条尝试携带的引用，兼容只有 quote 的旧记录。 */
export function attemptQuotes(attempt: Pick<SendAttempt, 'quote' | 'quotes'>): ReplyQuote[] {
  return attempt.quotes ?? (attempt.quote ? [attempt.quote] : [])
}

/**
 * core 是否收到了某一次发送。
 * 用 watchChat 的 delivery 参数查询日志回执，不改动当前页面的消息状态。
 * 查询失败（连接已断）返回 null，调用方应把它当作“结果未知”，不能直接重发。
 */
export async function querySendDelivery(
  rpc: Pick<RpcConnection, 'call'>,
  conversationId: string,
  attempt: Pick<SendAttempt, 'ref' | 'attempt'>
): Promise<'submitted' | 'undelivered' | 'queued' | 'uncertain' | null> {
  try {
    const page = await withinSendBudget(
      rpc.call('conversations.watchChat', {
        id: conversationId,
        limit: 1,
        delivery: { ref: attempt.ref, attempt: attempt.attempt }
      }),
      SEND_STATUS_BUDGET_MS
    )
    return page.deliveryStatus ?? 'uncertain'
  } catch {
    // 连接已断或回执查询超时：结果未知，不能当作没送达直接重发。
    return null
  }
}

/** 发送失败分两类：明确被拒绝的消息可以安全重发；结果未知的只能查询或由用户决定。 */
export type SendFailureKind = 'rejected' | 'uncertain'

export function classifySendFailure(error: unknown): SendFailureKind {
  if (error instanceof RpcError) {
    // core 明确说上一次提交结果未确认：同 ref 再发会被拒绝，需要用户决定。
    if (error.reason === 'delivery-uncertain') return 'uncertain'
    // 内部错误可能发生在已经写入之后；当作未知，先查回执。
    if (error.code === RPC_ERROR.internal) return 'uncertain'
    return 'rejected'
  }
  // 连接关闭、超时等传输错误：core 可能已经收下。
  return 'uncertain'
}
