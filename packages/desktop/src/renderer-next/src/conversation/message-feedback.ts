import { useSyncExternalStore } from 'react'
import type { FeedbackRef, MessageFeedback, MessageFeedbackPut, RpcConnection } from '@antumi/protocol'

// Feedback for one conversation, cached for the lifetime of the window so every reply's action
// bar shows the same stored rating without each bar asking core again.

export type ConversationFeedbackState = {
  items: ReadonlyMap<string, MessageFeedback>
  loaded: boolean
}

const EMPTY: ConversationFeedbackState = { items: new Map(), loaded: false }
const states = new Map<string, ConversationFeedbackState>()
const loading = new Map<string, Promise<void>>()
const listeners = new Set<() => void>()

export function feedbackKey(stageId: string, itemId: string): string {
  return `${stageId}\n${itemId}`
}

function emit(): void {
  for (const listener of [...listeners]) listener()
}

export function subscribeConversationFeedback(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function conversationFeedbackOf(conversationId: string): ConversationFeedbackState {
  return states.get(conversationId) ?? EMPTY
}

function setState(conversationId: string, state: ConversationFeedbackState): void {
  states.set(conversationId, state)
  emit()
}

/** Loads the conversation's feedback once; failures leave the state empty but loaded. */
export function ensureConversationFeedback(rpc: RpcConnection | null, conversationId: string): Promise<void> {
  if (!rpc) return Promise.resolve()
  const existing = loading.get(conversationId)
  if (existing) return existing
  if (states.get(conversationId)?.loaded) return Promise.resolve()
  const request = rpc.call('feedback.list', { conversationId }).then((list) => {
    const items = new Map(list.map((item) => [feedbackKey(item.stageId, item.itemId), item]))
    setState(conversationId, { items, loaded: true })
  }).catch(() => {
    setState(conversationId, { items: states.get(conversationId)?.items ?? new Map(), loaded: true })
  }).finally(() => {
    loading.delete(conversationId)
  })
  loading.set(conversationId, request)
  return request
}

export async function saveMessageFeedback(rpc: RpcConnection, input: MessageFeedbackPut): Promise<MessageFeedback> {
  const saved = await rpc.call('feedback.put', input)
  const current = conversationFeedbackOf(input.conversationId)
  const items = new Map(current.items)
  items.set(feedbackKey(saved.stageId, saved.itemId), saved)
  setState(input.conversationId, { items, loaded: true })
  return saved
}

export async function removeMessageFeedback(rpc: RpcConnection, ref: FeedbackRef): Promise<void> {
  await rpc.call('feedback.delete', ref)
  const current = conversationFeedbackOf(ref.conversationId)
  const key = feedbackKey(ref.stageId, ref.itemId)
  if (!current.items.has(key)) return
  const items = new Map(current.items)
  items.delete(key)
  setState(ref.conversationId, { items, loaded: current.loaded })
}

export function useConversationFeedback(conversationId: string): ConversationFeedbackState {
  return useSyncExternalStore(subscribeConversationFeedback, () => conversationFeedbackOf(conversationId))
}
