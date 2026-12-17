// 把排队消息取回输入框编辑。requireQueued 让 core 在消息已经离开队列时明确拒绝：
// 此时不能再把它加回输入框，否则用户会以为撤回成功，实际消息已经发出。
import { RpcError, type RpcConnection } from '@antumi/protocol'

export type QueueEditOutcome =
  | { ok: true }
  | {
      ok: false
      kind: 'left-queue' | 'failed'
      message: string
    }

// 每个客户端为一次取回生成独立租约；同一 ref 的重试沿用租约，避免响应丢失后误判，也防止
// 另一个窗口用不同租约再次取回同一条消息。
const leases = new Map<string, string>()

function newLease(): string {
  const api = globalThis.crypto
  if (api && typeof api.randomUUID === 'function') return api.randomUUID()
  return `lease-${Date.now()}-${Math.random().toString(36).slice(2)}`
}

function leaseOf(key: string): string {
  let lease = leases.get(key)
  if (!lease) {
    lease = newLease()
    if (leases.size >= 200) {
      const oldest = leases.keys().next()
      if (!oldest.done) leases.delete(oldest.value)
    }
    leases.set(key, lease)
  }
  return lease
}

// 旧 core 可能只给 message；两种说法都指向“这条消息不在队列里了”。
function isNoLongerQueued(error: unknown): boolean {
  if (error instanceof RpcError) {
    return error.reason === 'chat-nothing-queued' || /no longer waiting|not.*queu/i.test(error.message)
  }
  return error instanceof Error && /no longer waiting|nothing-queued/i.test(error.message)
}

export async function takeQueuedForEdit(
  rpc: Pick<RpcConnection, 'call'>,
  conversationId: string,
  ref: string
): Promise<QueueEditOutcome> {
  const key = `${conversationId}\u0000${ref}`
  const editLease = leaseOf(key)
  try {
    await rpc.call('conversations.cancelQueued', {
      id: conversationId,
      ref,
      requireQueued: true,
      editLease
    })
    // requireQueued 的重复调用也会成功（core 用 edit 记录确认已撤回），所以这里不需要额外判重。
    leases.delete(key)
    return { ok: true }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    if (isNoLongerQueued(error)) leases.delete(key)
    return { ok: false, kind: isNoLongerQueued(error) ? 'left-queue' : 'failed', message }
  }
}
