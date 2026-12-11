import { describe, expect, it } from 'vitest'
import type { RpcConnection } from '@antumi/protocol'
import { holdPaste, keepHeldPastes, lostPastes, pastedLines } from './composer-files'

describe('composer pasted text', () => {
  it('counts lines without a trailing empty line', () => {
    expect(pastedLines('a\nb\n')).toBe(2)
    expect(pastedLines('a\r\nb\r\nc')).toBe(3)
  })

  it('keeps a held paste in the draft until a conversation can store it', async () => {
    const target = holdPaste('long text\nsecond line')
    const value = { text: 'see 粘贴的文本 · 2 行 ', mentions: [{ start: 4, end: 15, target }] }
    expect(lostPastes(value)).toBe(false)
    const calls: string[] = []
    const rpc = {
      call: async (method: string, params: unknown): Promise<unknown> => {
        calls.push(method)
        if (method === 'attachments.begin') return { uploadId: 'u1' }
        if (method === 'attachments.append') return {}
        if (method === 'attachments.commitText') return { path: '/repo/.antumi/pasted.txt' }
        throw new Error(`unexpected ${method} ${JSON.stringify(params)}`)
      }
    } as unknown as Pick<RpcConnection, 'call'>
    const kept = await keepHeldPastes(rpc, 'chat-1', value)
    expect(kept.failed).toBe(false)
    expect(kept.value.text).toBe('see 粘贴的文本 · 2 行 ')
    expect(kept.value.mentions[0]?.target).toMatchObject({
      kind: 'file',
      path: '/repo/.antumi/pasted.txt',
      pasted: { lines: 2 }
    })
    expect(calls).toEqual(['attachments.begin', 'attachments.append', 'attachments.commitText'])
    expect(lostPastes(value)).toBe(true)
  })

  it('puts the original text back when core will not keep it', async () => {
    const target = holdPaste('long text')
    const value = { text: 'see 粘贴的文本 · 1 行 ', mentions: [{ start: 4, end: 15, target }] }
    const rpc = {
      call: async (): Promise<unknown> => {
        throw new Error('offline')
      }
    } as unknown as Pick<RpcConnection, 'call'>
    const kept = await keepHeldPastes(rpc, 'chat-1', value)
    expect(kept.failed).toBe(true)
    expect(kept.value.text).toContain('long text')
    expect(kept.value.mentions).toEqual([])
  })
})
