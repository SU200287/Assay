import { ATTACHMENT_CHUNK_BYTES, MAX_ATTACHMENT_BYTES, type ChatImage, type RpcConnection } from '@antumi/protocol'
import { heldPastePath, type Mention, type MentionedText, type MentionTarget } from './composer-content'

/** 超过这个字符数的粘贴转成会话里的文本文件，避免把一条巨长消息直接塞给 Agent。 */
export const PASTE_AS_FILE_CHARS = 4000

export function pastedLines(text: string): number {
  return text.replace(/\r?\n$/, '').split(/\r\n|\r|\n/).length
}

const BASE64_SLICE = 0x8000

function bytesToBase64(bytes: Uint8Array): string {
  let binary = ''
  for (let offset = 0; offset < bytes.length; offset += BASE64_SLICE) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + BASE64_SLICE))
  }
  return btoa(binary)
}

// 草稿还没有会话时，长粘贴先留在内存里；建会话后再上传成真正的文本文件。
const held = new Map<string, string>()

export function holdPaste(text: string): MentionTarget {
  const path = heldPastePath(crypto.randomUUID())
  held.set(path, text)
  return { kind: 'file', path, relative: null, pasted: { lines: pastedLines(text) } }
}

export async function keepPastedText(
  rpc: Pick<RpcConnection, 'call'>,
  conversationId: string,
  text: string
): Promise<MentionTarget | null> {
  const bytes = new TextEncoder().encode(text)
  if (bytes.byteLength > MAX_ATTACHMENT_BYTES) return null
  try {
    const { uploadId } = await rpc.call('attachments.begin', { size: bytes.byteLength })
    for (let offset = 0; offset < bytes.byteLength; offset += ATTACHMENT_CHUNK_BYTES) {
      await rpc.call('attachments.append', {
        uploadId,
        offset,
        data: bytesToBase64(bytes.subarray(offset, offset + ATTACHMENT_CHUNK_BYTES))
      })
    }
    const { path } = await rpc.call('attachments.commitText', { uploadId, conversationId })
    return { kind: 'file', path, relative: null, pasted: { lines: pastedLines(text) } }
  } catch {
    return null
  }
}

/**
 * 把草稿里由 `held` 占位的长粘贴上传到刚创建的会话；上传失败的那一段放回原文，
 * 不让粘贴内容丢失。
 */
export async function keepHeldPastes(
  rpc: Pick<RpcConnection, 'call'>,
  conversationId: string,
  value: MentionedText
): Promise<{ value: MentionedText; failed: boolean }> {
  let text = ''
  let at = 0
  let failed = false
  const mentions: Mention[] = []
  for (const mention of [...value.mentions].sort((left, right) => left.start - right.start)) {
    text += value.text.slice(at, mention.start)
    at = mention.end
    const { target } = mention
    const pasted = target.kind === 'file' && held.has(target.path) ? held.get(target.path) : undefined
    const kept = pasted === undefined ? target : await keepPastedText(rpc, conversationId, pasted)
    if (target.kind === 'file') held.delete(target.path)
    if (kept) {
      mentions.push({ start: text.length, end: text.length + (mention.end - mention.start), target: kept })
      text += value.text.slice(mention.start, mention.end)
    } else {
      failed = true
      text += pasted ?? value.text.slice(mention.start, mention.end)
    }
  }
  return { value: { text: text + value.text.slice(at), mentions }, failed }
}

export function lostPastes(value: MentionedText): boolean {
  return value.mentions.some(
    ({ target }) => target.kind === 'file' && target.path.startsWith('antumi-held-paste:') && !held.has(target.path)
  )
}

/** 取回排队消息里的图片字节，重新变成输入框可编辑的 File。 */
export async function attachmentFiles(
  rpc: Pick<RpcConnection, 'call'>,
  images: readonly ChatImage[]
): Promise<File[]> {
  const files: File[] = []
  for (const image of images) {
    const info = await rpc.call('attachments.stat', { id: image.id })
    const chunks: BlobPart[] = []
    for (let offset = 0; offset < info.size; offset += ATTACHMENT_CHUNK_BYTES) {
      const length = Math.min(ATTACHMENT_CHUNK_BYTES, info.size - offset)
      const { data } = await rpc.call('attachments.read', { id: image.id, offset, length })
      const binary = atob(data)
      const bytes = new Uint8Array(binary.length)
      for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index)
      chunks.push(bytes)
    }
    files.push(new File(chunks, image.name ?? image.id, { type: info.mime }))
  }
  return files
}
