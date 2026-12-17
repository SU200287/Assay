import { z } from 'zod'

export const MAX_FILE_PREVIEW_BYTES = 2 * 1024 * 1024

export const ResolvedFile = z.object({
  path: z.string(),
  root: z.string().nullable(),
  relative: z.string().nullable(),
  kind: z.enum(['file', 'directory'])
})
export type ResolvedFile = z.infer<typeof ResolvedFile>

export const FileRead = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('text'),
    text: z.string(),
    mtimeMs: z.number().optional(),
    // UTF-8 BOM, and the file's uniform line ending. Older cores leave these out; the panel then
    // detects line endings from text and assumes no BOM.
    bom: z.boolean().optional(),
    lineEnding: z.enum(['lf', 'crlf']).optional(),
    // Both CRLF and lone LF/CR occur; editing can only write one of them.
    mixedLineEndings: z.boolean().optional()
  }),
  z.object({ kind: z.literal('unavailable'), reason: z.enum(['not-found', 'is-directory', 'binary', 'too-large', 'unreadable']) })
])
export type FileRead = z.infer<typeof FileRead>

// Audio/video a browser can play, base64 for the panel's media element. Kept out of FilePreview
// so an older client never receives a variant it cannot parse.
export const FileMedia = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('media'),
    mime: z.string(),
    data: z.string(),
    size: z.number().int().nonnegative()
  }),
  z.object({
    kind: z.literal('unavailable'),
    reason: z.enum(['not-found', 'unsupported', 'too-large', 'unreadable'])
  })
])
export type FileMedia = z.infer<typeof FileMedia>

// A cheap check for an open tab: the panel polls this instead of re-reading its contents.
export const FileStat = z.object({
  kind: z.enum(['file', 'directory', 'missing', 'other']),
  mtimeMs: z.number().nullable(),
  size: z.number().nullable()
})
export type FileStat = z.infer<typeof FileStat>

export const MAX_DIRECTORY_ENTRIES = 5000

// `kind` is what a link points at; `other` is a broken link, a socket or the like.
export const DirectoryEntry = z.object({
  name: z.string(),
  path: z.string(),
  kind: z.enum(['file', 'directory', 'other']),
  symlink: z.boolean()
})
export type DirectoryEntry = z.infer<typeof DirectoryEntry>

export const DirectoryListing = z.object({ entries: z.array(DirectoryEntry), truncated: z.boolean() })
export type DirectoryListing = z.infer<typeof DirectoryListing>

// A conflict means the file changed on disk since the editor read it; `mtimeMs` is null when it is gone.
export const FileWrite = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('saved'), mtimeMs: z.number() }),
  z.object({ kind: z.literal('conflict'), mtimeMs: z.number().nullable() })
])
export type FileWrite = z.infer<typeof FileWrite>

// A binary file the panel can show without handing it to a parser: images, PDFs, and Office files
// reduced to a read-only HTML view in core.
export const MAX_FILE_PREVIEW_BINARY_BYTES = 24 * 1024 * 1024
export const FilePreview = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('image'), mime: z.string(), data: z.string(), size: z.number().int().nonnegative() }),
  z.object({ kind: z.literal('pdf'), mime: z.literal('application/pdf'), data: z.string(), size: z.number().int().nonnegative() }),
  z.object({
    kind: z.literal('document'),
    format: z.enum(['docx', 'xlsx', 'pptx']),
    html: z.string(),
    size: z.number().int().nonnegative()
  })
])
export type FilePreview = z.infer<typeof FilePreview>
