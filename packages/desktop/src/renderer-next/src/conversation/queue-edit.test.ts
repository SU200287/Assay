import { describe, expect, it, vi } from 'vitest'
import { RPC_ERROR, RpcError, type RpcConnection } from '@antumi/protocol'
import { takeQueuedForEdit } from './queue-edit'

function rpcOf(call: ReturnType<typeof vi.fn>): Pick<RpcConnection, 'call'> {
  return { call } as unknown as Pick<RpcConnection, 'call'>
}

describe('queue edit', () => {
  it('asks core to withdraw the message only while it is still queued', async () => {
    const call = vi.fn().mockResolvedValue({})
    const outcome = await takeQueuedForEdit(rpcOf(call), 'chat-1', 'ref-1')
    expect(outcome).toEqual({ ok: true })
    expect(call).toHaveBeenCalledWith('conversations.cancelQueued', {
      id: 'chat-1',
      ref: 'ref-1',
      requireQueued: true
    })
  })

  it('reports a message that already left the queue instead of pretending it was withdrawn', async () => {
    const call = vi
      .fn()
      .mockRejectedValue(
        new RpcError('the message is no longer waiting in the queue', RPC_ERROR.rejected, 'chat-nothing-queued')
      )
    await expect(takeQueuedForEdit(rpcOf(call), 'chat-1', 'ref-1')).resolves.toMatchObject({
      ok: false,
      kind: 'left-queue'
    })
  })

  it('keeps other failures distinct so the caller can offer a retry', async () => {
    const call = vi.fn().mockRejectedValue(new Error('core is restarting'))
    await expect(takeQueuedForEdit(rpcOf(call), 'chat-1', 'ref-1')).resolves.toMatchObject({
      ok: false,
      kind: 'failed',
      message: 'core is restarting'
    })
  })
})
