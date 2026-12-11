import { describe, expect, it } from 'vitest'
import { ATTACHMENT_CHUNK_BYTES, type RpcConnection } from '@antumi/protocol'
import { readAttachmentBytes, readAttachmentFile } from './attachment-data'

const ID = `${'a'.repeat(64)}.png`

function encodeBase64(bytes: Uint8Array): string {
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary)
}

// A fake core: one stat, then the chunk reads the helper is expected to batch. `failAt` makes a
// single chunk fail, as a missing file on core's disk would.
function fakeRpc(content: Uint8Array, failAt?: number) {
  const reads: Array<{ offset: number; length: number }> = []
  let stats = 0
  const call = async (method: string, params: unknown) => {
    if (method === 'attachments.stat') {
      stats += 1
      return { id: ID, mime: 'image/png', size: content.byteLength, width: 2, height: 2 }
    }
    if (method === 'attachments.read') {
      const { offset, length } = params as { offset: number; length: number }
      reads.push({ offset, length })
      if (offset === failAt) throw new Error('chunk failed')
      return { data: encodeBase64(content.subarray(offset, offset + length)) }
    }
    throw new Error(`unexpected method ${method}`)
  }
  return { rpc: { call } as unknown as RpcConnection, reads, stats: () => stats }
}

describe('attachment data', () => {
  it('stats once and joins every decoded chunk exactly', async () => {
    // A chunk length that is not a multiple of three, so the chunks cannot be joined as base64.
    const content = Uint8Array.from({ length: ATTACHMENT_CHUNK_BYTES + 5 }, (_, index) => index % 251)
    const fake = fakeRpc(content)

    const read = await readAttachmentBytes(fake.rpc, ID)

    expect(fake.stats()).toBe(1)
    expect(fake.reads).toEqual([
      { offset: 0, length: ATTACHMENT_CHUNK_BYTES },
      { offset: ATTACHMENT_CHUNK_BYTES, length: 5 }
    ])
    expect(read.mime).toBe('image/png')
    expect(read.bytes).toEqual(content)
  })

  it('reports a failed chunk instead of returning partial bytes', async () => {
    const content = new Uint8Array(ATTACHMENT_CHUNK_BYTES + 1)
    const fake = fakeRpc(content, ATTACHMENT_CHUNK_BYTES)

    await expect(readAttachmentBytes(fake.rpc, ID)).rejects.toThrow('chunk failed')
  })

  it('wraps the bytes as the file the composer expects', async () => {
    const content = Uint8Array.from([1, 2, 3, 4])
    const fake = fakeRpc(content)

    const file = await readAttachmentFile(fake.rpc, ID, '浏览器区域截图')

    expect(file.name).toBe('浏览器区域截图')
    expect(file.type).toBe('image/png')
    expect(file.size).toBe(content.byteLength)
    expect(new Uint8Array(await file.arrayBuffer())).toEqual(content)
  })
})
