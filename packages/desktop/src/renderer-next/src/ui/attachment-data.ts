import { useEffect, useState } from 'react'
import { ATTACHMENT_CHUNK_BYTES, type RpcConnection } from '@antumi/protocol'
import { useCore } from '../core/core'
import { ImageCache } from './image-cache'

export type AttachmentBytes = {
  mime: string
  bytes: Uint8Array<ArrayBuffer>
}

// btoa and atob work on binary strings. Decode each chunk on its own: base64 chunks cannot be
// concatenated when a chunk length is not a multiple of three bytes.
function decodeBase64(text: string): Uint8Array<ArrayBuffer> {
  const binary = atob(text)
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index)
  return bytes
}

// One stat names the size, then every chunk is read in one batch. Decoding before joining keeps
// the bytes exact across chunk boundaries; reads for different images are independent, so one
// bad attachment fails only its own preview.
export async function readAttachmentBytes(rpc: RpcConnection, id: string): Promise<AttachmentBytes> {
  const info = await rpc.call('attachments.stat', { id })
  const chunks = await Promise.all(
    Array.from({ length: Math.ceil(info.size / ATTACHMENT_CHUNK_BYTES) }, async (_, index) => {
      const offset = index * ATTACHMENT_CHUNK_BYTES
      const length = Math.min(ATTACHMENT_CHUNK_BYTES, info.size - offset)
      const part = await rpc.call('attachments.read', { id, offset, length })
      return decodeBase64(part.data)
    })
  )
  const bytes = new Uint8Array(info.size)
  let at = 0
  for (const chunk of chunks) {
    bytes.set(chunk, at)
    at += chunk.byteLength
  }
  return { mime: info.mime, bytes }
}

export async function readAttachmentBlob(rpc: RpcConnection, id: string): Promise<Blob> {
  const { mime, bytes } = await readAttachmentBytes(rpc, id)
  return new Blob([bytes], { type: mime })
}

export async function readAttachmentFile(rpc: RpcConnection, id: string, name: string): Promise<File> {
  const { mime, bytes } = await readAttachmentBytes(rpc, id)
  return new File([bytes], name, { type: mime })
}

async function loadAttachmentBlob(id: string): Promise<Blob> {
  const { rpc } = useCore.getState()
  if (!rpc) throw new Error('core is not connected')
  return readAttachmentBlob(rpc, id)
}

// Shared by message thumbnails, the image viewer and browser screenshots. Both caps apply to
// entries nobody holds; a URL still on screen is never revoked under it. 32 MiB is enough for a
// screenful of screenshots while keeping a long session from holding tens of MiB of blobs.
const imageCache = new ImageCache(loadAttachmentBlob, {
  maxEntries: 32,
  maxBytes: 32 * 1024 * 1024
})

export type AttachmentImageState = {
  url: string | null
  failed: boolean
}

type LoadedState = AttachmentImageState & { id: string | null }

function idleState(id: string | null | undefined): LoadedState {
  return { id: id ?? null, url: null, failed: false }
}

// Acquires the image for as long as the component is mounted. A failed read is reported as
// failed instead of cached, so mounting the message again retries only that image.
export function useAttachmentImageUrl(id: string | null | undefined): AttachmentImageState {
  const rpc = useCore((state) => state.rpc)
  const [state, setState] = useState<LoadedState>(() => idleState(id))

  useEffect(() => {
    if (!id || !rpc) {
      setState(idleState(id))
      return
    }
    let live = true
    const handle = imageCache.acquire(id)
    setState({ id, url: null, failed: false })
    void handle.url.then((url) => {
      if (!live) return
      setState({ id, url, failed: url === null })
    })
    return () => {
      live = false
      handle.release()
    }
  }, [rpc, id])

  // The effect runs after the render that changed the id; match the id so a new image never
  // shows the previous one for a frame.
  if (state.id !== (id ?? null)) return idleState(id)
  return state
}
