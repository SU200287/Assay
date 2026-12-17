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
      requireQueued: true,
      editLease: expect.any(String)
    })
  })

  it('reuses the same edit lease after an uncertain failure and drops it once withdrawn', async () => {
    const call = vi.fn().mockRejectedValueOnce(new Error('core is restarting')).mockResolvedValue({})
    await expect(takeQueuedForEdit(rpcOf(call), 'chat-lease', 'ref-lease')).resolves.toMatchObject({
      ok: false,
      kind: 'failed'
    })
    const firstLease = call.mock.calls[0]?.[1] as { editLease?: string }
    await expect(takeQueuedForEdit(rpcOf(call), 'chat-lease', 'ref-lease')).resolves.toEqual({ ok: true })
    const secondLease = call.mock.calls[1]?.[1] as { editLease?: string }
    expect(firstLease.editLease).toBeTruthy()
    expect(secondLease.editLease).toBe(firstLease.editLease)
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
