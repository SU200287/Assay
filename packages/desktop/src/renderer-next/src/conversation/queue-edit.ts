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
  try {
    await rpc.call('conversations.cancelQueued', {
      id: conversationId,
      ref,
      requireQueued: true
    })
    // requireQueued 的重复调用也会成功（core 用 edit 记录确认已撤回），所以这里不需要额外判重。
    return { ok: true }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return { ok: false, kind: isNoLongerQueued(error) ? 'left-queue' : 'failed', message }
  }
}
