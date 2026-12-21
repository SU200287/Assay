import { randomBytes } from 'node:crypto'
import { mkdir, readdir, rm, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { AttachmentStore } from './attachment-store'

// MCP tool results cross process boundaries as one text block plus at most a few images. A big
// snapshot or terminal dump would otherwise land in every agent's context verbatim, so over-budget
// results are saved in full to a conversation-scoped file and the model only keeps head + tail
// plus a notice with the path. Saving failures keep the original result visible.

export const MCP_INLINE_TOKEN_LIMIT = 16_000
export const MCP_IMAGE_INLINE_TOKENS = 1_200
// Spilled results are large by nature; each conversation keeps the newest few up to a byte budget.
export const MCP_SPILL_MAX_FILES = 40
export const MCP_SPILL_MAX_BYTES = 64 * 1024 * 1024

export type RetainableMcpContent =
  | { type: 'text'; text: string }
  | { type: 'image'; data: string; mimeType: string }

export type RetainableMcpResult = {
  content: RetainableMcpContent[]
  isError: boolean
}

export type OutcomeRetentionOptions = {
  directory: string
  attachments?: AttachmentStore
  maxInlineTokens?: number
  maxFiles?: number
  maxBytes?: number
  now?: () => number
  nonce?: () => string
}

export type OutcomeRetention = (toolName: string, result: RetainableMcpResult) => Promise<RetainableMcpResult>

const GAP = '\n\n[...]\n\n'

// Conservative and monotonic: ASCII ~0.25 token/char, non-ASCII ~1 token/char (CJK and emoji are
// around one token each; over-estimating is safer than under-estimating for a context budget).
export function estimateOutcomeTokens(text: string): number {
  let tokens = 0
  for (const character of text) {
    tokens += (character.codePointAt(0) ?? 0) <= 0x7f ? 0.25 : 1
  }
  return Math.ceil(tokens)
}

function takeHead(text: string, budget: number): string {
  if (budget <= 0) return ''
  let tokens = 0
  let end = 0
  for (const character of text) {
    const cost = (character.codePointAt(0) ?? 0) <= 0x7f ? 0.25 : 1
    if (tokens + cost > budget) break
    tokens += cost
    end += character.length
  }
  return text.slice(0, end)
}

function takeTail(text: string, budget: number): string {
  if (budget <= 0) return ''
  let tokens = 0
  let index = text.length
  while (index > 0) {
    let start = index - 1
    const unit = text.charCodeAt(start)
    if (unit >= 0xdc00 && unit <= 0xdfff && start > 0) start -= 1
    const cost = (text.codePointAt(start) ?? 0) <= 0x7f ? 0.25 : 1
    if (tokens + cost > budget) break
    tokens += cost
    index = start
  }
  return text.slice(index)
}

function splitRetained(text: string, budget: number): { head: string; tail: string; omittedBytes: number; omittedLines: number } {
  if (budget <= 0) {
    return { head: '', tail: '', omittedBytes: Buffer.byteLength(text, 'utf8'), omittedLines: text.length === 0 ? 0 : text.split('\n').length }
  }
  const head = takeHead(text, budget / 2)
  const tail = takeTail(text, budget - budget / 2)
  if (head.length + tail.length >= text.length) {
    return { head: text, tail: '', omittedBytes: 0, omittedLines: 0 }
  }
  const middle = text.slice(head.length, text.length - tail.length)
  return {
    head,
    tail,
    omittedBytes: Buffer.byteLength(middle, 'utf8'),
    omittedLines: middle.split('\n').length
  }
}

function safeName(toolName: string): string {
  return toolName.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 48) || 'tool'
}

function extensionOf(mimeType: string): string {
  if (mimeType === 'image/jpeg') return 'jpg'
  if (mimeType === 'image/webp') return 'webp'
  if (mimeType === 'image/gif') return 'gif'
  return 'png'
}

type SavedImage = { original: Extract<RetainableMcpContent, { type: 'image' }>; savedPath: string }

async function saveImage(image: Extract<RetainableMcpContent, { type: 'image' }>, options: OutcomeRetentionOptions, base: string, index: number): Promise<string> {
  const bytes = Buffer.from(image.data, 'base64')
  if (options.attachments) {
    try {
      const info = await options.attachments.put(bytes)
      const stored = await options.attachments.pathOf(info.id)
      if (stored) return stored
    } catch {
      // Attachment storage unavailable (missing directory, unknown format): fall back to the spill directory.
    }
  }
  const file = `${base}-image-${index}.${extensionOf(image.mimeType)}`
  await writeFile(file, bytes, { mode: 0o600 })
  return file
}

// Keep the newest spilled files up to a count and a byte budget; the file just written (newest)
// always stays so its notice keeps pointing at a real file.
async function pruneSpill(directory: string, keep: number, maxBytes: number): Promise<void> {
  let names: string[]
  try {
    names = await readdir(directory)
  } catch {
    return
  }
  const files = (await Promise.all(names.map(async (name) => {
    const file = path.join(directory, name)
    const info = await stat(file).catch(() => null)
    return info?.isFile() ? { file, size: info.size, mtimeMs: info.mtimeMs } : null
  }))).filter((entry): entry is { file: string; size: number; mtimeMs: number } => entry !== null)
  files.sort((a, b) => b.mtimeMs - a.mtimeMs || b.file.localeCompare(a.file))
  let kept = 0
  for (const [index, entry] of files.entries()) {
    if (index > 0 && (index >= keep || kept + entry.size > maxBytes)) {
      await rm(entry.file, { force: true }).catch(() => {})
      continue
    }
    kept += entry.size
  }
}

export function createOutcomeRetention(options: OutcomeRetentionOptions): OutcomeRetention {
  const cap = options.maxInlineTokens ?? MCP_INLINE_TOKEN_LIMIT
  const now = options.now ?? (() => Date.now())
  const nonce = options.nonce ?? (() => randomBytes(4).toString('hex'))

  return async (toolName, result) => {
    try {
      const texts = result.content.filter((block): block is Extract<RetainableMcpContent, { type: 'text' }> => block.type === 'text')
      const images = result.content.filter((block): block is Extract<RetainableMcpContent, { type: 'image' }> => block.type === 'image')
      const text = texts.map((block) => block.text).join('\n\n')
      const totalCost = estimateOutcomeTokens(text) + images.length * MCP_IMAGE_INLINE_TOKENS
      if (totalCost <= cap) return result

      await mkdir(options.directory, { recursive: true, mode: 0o700 })
      const base = path.join(options.directory, `${now()}-${safeName(toolName)}-${nonce()}`)
      const textPath = `${base}.txt`
      const savedImages: SavedImage[] = []
      for (const [index, image] of images.entries()) {
        savedImages.push({ original: image, savedPath: await saveImage(image, options, base, index) })
      }
      const fullText = [
        ...savedImages.map((image) => `[Image: ${image.savedPath}; ${image.original.mimeType}; read the file to view it.]`),
        text
      ].join('\n\n')
      await writeFile(textPath, fullText, { encoding: 'utf8', mode: 0o600 })
      await pruneSpill(options.directory, options.maxFiles ?? MCP_SPILL_MAX_FILES, options.maxBytes ?? MCP_SPILL_MAX_BYTES).catch(() => {})

      // Keep images inline only when they fit comfortably and still leave room for real text.
      const keepImageCount = cap >= MCP_IMAGE_INLINE_TOKENS + 800 ? Math.min(images.length, 1) : 0
      const keptImages = savedImages.slice(0, keepImageCount).map((image) => image.original)
      const imageCost = keptImages.length * MCP_IMAGE_INLINE_TOKENS
      const imageNotice = savedImages.length > 0 ? ` Images: ${savedImages.map((image) => image.savedPath).join(', ')}.` : ''
      const droppedImages = savedImages.length - keptImages.length

      let budget = Math.max(0, cap - imageCost - 260)
      let split = splitRetained(text, budget)
      const makeNotice = (retained: typeof split): string => [
        `[Tool output trimmed for context: ${retained.omittedBytes} bytes (${retained.omittedLines} lines) omitted from the middle.`,
        droppedImages > 0 ? ` Omitted ${droppedImages} image${droppedImages === 1 ? '' : 's'}.` : '',
        ` Full formatted result stored at: ${textPath}.${imageNotice} Read the file to view the full result.]`
      ].join('')

      let notice = makeNotice(split)
      let cost = estimateOutcomeTokens((split.head ? split.head + GAP : '') + split.tail + notice) + imageCost
      for (let attempt = 0; attempt < 3 && cost > cap; attempt++) {
        budget = Math.max(0, budget - (cost - cap) - 16)
        split = splitRetained(text, budget)
        notice = makeNotice(split)
        cost = estimateOutcomeTokens((split.head ? split.head + GAP : '') + split.tail + notice) + imageCost
      }
      if (estimateOutcomeTokens(notice) + imageCost > cap) return result

      const retainedText = (split.head ? split.head + (split.tail ? GAP + split.tail : '') : split.tail) + (split.head || split.tail ? '\n\n' : '') + notice
      return {
        content: [...keptImages, { type: 'text', text: retainedText }],
        isError: result.isError
      }
    } catch (error) {
      console.warn(`[antumi-core] keeping inline tool result for ${toolName}:`, error instanceof Error ? error.message : String(error))
      return result
    }
  }
}
