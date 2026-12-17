import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, mkdir, open, readFile, readdir, realpath, rename as renamePath, rm, stat, unlink, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'
import { fromBuffer } from 'yauzl'
import { MAX_ATTACHMENT_BYTES, MAX_DIRECTORY_ENTRIES, MAX_FILE_PREVIEW_BINARY_BYTES, MAX_FILE_PREVIEW_BYTES, type Conversation, type DirectoryEntry, type DirectoryListing, type FileMedia, type FilePreview, type FileRead, type FileStat, type FileWrite, type ResolvedFile } from '@antumi/protocol'
import { findFiles } from './file-search'
import { Rejection } from './rejection'

const OFFICE_MAX_ENTRY_BYTES = 8 * 1024 * 1024

// Formats a Chromium <audio>/<video> can usually decode without a plugin.
const MEDIA_MIMES: Record<string, string> = {
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.oga': 'audio/ogg',
  '.opus': 'audio/ogg',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.flac': 'audio/flac',
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.webm': 'video/webm',
  '.ogv': 'video/ogg',
  '.mov': 'video/quicktime'
}

// A single entry name, not a path: the panel asks for a new file or a rename, never a move.
const INVALID_ENTRY_NAME = /[\\/:*?"<>|\u0000-\u001f]/
const WINDOWS_RESERVED_NAME = /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\..*)?$/i

// Windows 保留设备名不能作为文件名，结尾的点或空格也会被系统静默截断。
export function windowsInvalidEntryName(name: string): boolean {
  return /[ .]$/.test(name) || WINDOWS_RESERVED_NAME.test(name)
}

function entryName(name: string): string {
  const trimmed = name.trim()
  if (
    !trimmed ||
    trimmed === '.' ||
    trimmed === '..' ||
    trimmed.length > 255 ||
    INVALID_ENTRY_NAME.test(trimmed) ||
    (process.platform === 'win32' && (windowsInvalidEntryName(name) || windowsInvalidEntryName(trimmed)))
  ) {
    throw new Rejection(
      'file-invalid-name',
      process.platform === 'win32'
        ? '文件名不能包含路径分隔符、特殊字符或 Windows 保留名，也不能以点或空格结尾'
        : '文件名不能包含路径分隔符或特殊字符'
    )
  }
  return trimmed
}

// The repository's own .git is never a file to create, rename or delete from the explorer.
function protectedEntry(entry: string): boolean {
  return path.basename(entry) === '.git'
}

function xmlDecode(value: string): string {
  return value
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_all, code: string) => String.fromCodePoint(Number(code)))
    .replace(/&amp;/g, '&')
}

function htmlEscape(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

// Reads only the XML parts an Office preview needs; a document can carry images and media we never
// open, so the zip is walked lazily and each entry is capped.
function readZipText(buffer: Buffer, wanted: (name: string) => boolean): Promise<Map<string, string>> {
  return new Promise((resolve, reject) => {
    fromBuffer(buffer, { lazyEntries: true }, (error, zip) => {
      if (error || !zip) {
        reject(error ?? new Error('无法读取 Office 文件'))
        return
      }
      const found = new Map<string, string>()
      zip.on('error', reject)
      zip.on('end', () => resolve(found))
      zip.on('entry', (entry) => {
        if (!wanted(entry.fileName) || found.has(entry.fileName)) {
          zip.readEntry()
          return
        }
        zip.openReadStream(entry, (streamError, stream) => {
          if (streamError || !stream) {
            zip.readEntry()
            return
          }
          const chunks: Buffer[] = []
          let size = 0
          stream.on('data', (chunk: Buffer) => {
            size += chunk.length
            if (size <= OFFICE_MAX_ENTRY_BYTES) chunks.push(chunk)
          })
          stream.on('end', () => {
            found.set(entry.fileName, Buffer.concat(chunks).toString('utf8'))
            zip.readEntry()
          })
          stream.on('error', () => zip.readEntry())
        })
      })
      zip.readEntry()
    })
  })
}

function officePage(title: string, body: string): string {
  return `<!doctype html><html><head><meta charset="utf-8"><style>
body{margin:0;padding:22px 26px;background:#fff;color:#1d1d1f;font:13px/1.65 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}
h1{font-size:16px;margin:0 0 16px}h2{font-size:13px;margin:20px 0 8px;color:#555}
p{margin:0 0 9px;white-space:pre-wrap}table{border-collapse:collapse;width:100%;margin:6px 0 16px}
td,th{border:1px solid #ddd;padding:4px 7px;text-align:left;vertical-align:top;font-size:12px}
th{background:#f5f5f7}.slide{border-top:1px solid #eee;padding-top:12px;margin-top:12px}
</style></head><body><h1>${htmlEscape(title)}</h1>${body}</body></html>`
}

async function officePreview(file: string, ext: '.docx' | '.xlsx' | '.pptx', bytes: Buffer): Promise<FilePreview> {
  const wanted =
    ext === '.docx'
      ? (name: string) => name === 'word/document.xml'
      : ext === '.xlsx'
        ? (name: string) => name === 'xl/sharedStrings.xml' || /^xl\/worksheets\/sheet\d+\.xml$/.test(name)
        : (name: string) => /^ppt\/slides\/slide\d+\.xml$/.test(name)
  const parts = await readZipText(bytes, wanted)
  const title = path.basename(file)
  if (ext === '.docx') {
    const xml = parts.get('word/document.xml') ?? ''
    const paragraphs = xml
      .split(/<\/w:p>/)
      .map((paragraph) =>
        [...paragraph.matchAll(/<w:t[^>]*>([\s\S]*?)<\/w:t>/g)].map((match) => xmlDecode(match[1] ?? '')).join('')
      )
      .filter((text) => text.trim())
      .slice(0, 5000)
    return { kind: 'document', format: 'docx', html: officePage(title, paragraphs.map((text) => `<p>${htmlEscape(text)}</p>`).join('')), size: bytes.byteLength }
  }
  if (ext === '.xlsx') {
    const shared = [...(parts.get('xl/sharedStrings.xml') ?? '').matchAll(/<si>([\s\S]*?)<\/si>/g)].map((match) =>
      [...(match[1] ?? '').matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map((text) => xmlDecode(text[1] ?? '')).join('')
    )
    const sheets = [...parts.entries()]
      .filter(([name]) => name.startsWith('xl/worksheets/sheet'))
      .sort(([a], [b]) => a.localeCompare(b, undefined, { numeric: true }))
      .slice(0, 12)
    const body = sheets
      .map(([name, xml]) => {
        const rows = [...xml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)].slice(0, 2000)
        const html = rows
          .map((row) => {
            const cells = [...(row[1] ?? '').matchAll(/<c\b([^>]*)>([\s\S]*?)<\/c>/g)].slice(0, 100)
            return `<tr>${cells
              .map((cell) => {
                const type = /t="([^"]+)"/.exec(cell[1] ?? '')?.[1]
                const raw = /<v>([\s\S]*?)<\/v>/.exec(cell[2] ?? '')?.[1]
                const inline = /<t[^>]*>([\s\S]*?)<\/t>/.exec(cell[2] ?? '')?.[1]
                const value = type === 's' ? shared[Number(raw)] ?? '' : xmlDecode(inline ?? raw ?? '')
                return `<td>${htmlEscape(value)}</td>`
              })
              .join('')}</tr>`
          })
          .join('')
        return `<h2>${htmlEscape(path.basename(name))}</h2><table>${html}</table>`
      })
      .join('')
    return { kind: 'document', format: 'xlsx', html: officePage(title, body || '<p>工作表为空。</p>'), size: bytes.byteLength }
  }
  const slides = [...parts.entries()]
    .filter(([name]) => name.startsWith('ppt/slides/slide'))
    .sort(([a], [b]) => a.localeCompare(b, undefined, { numeric: true }))
    .slice(0, 300)
  const body = slides
    .map(([name, xml], index) => {
      const paragraphs = xml
        .split(/<\/a:p>/)
        .map((paragraph) => [...paragraph.matchAll(/<a:t[^>]*>([\s\S]*?)<\/a:t>/g)].map((match) => xmlDecode(match[1] ?? '')).join(''))
        .filter((text) => text.trim())
      return `<section class="slide"><h2>幻灯片 ${index + 1}</h2>${paragraphs.map((text) => `<p>${htmlEscape(text)}</p>`).join('')}</section>`
    })
    .join('')
  return { kind: 'document', format: 'pptx', html: officePage(title, body || '<p>没有可提取的文字。</p>'), size: bytes.byteLength }
}

type FileOwner = Pick<Conversation, 'workspacePath' | 'projectPaths'>
// A conversation's id, whose folders the files belong to, or the folders themselves.
export type FileScope = string | { roots: readonly string[] }

export function fileScope(conversationId: string | undefined, roots: readonly string[] | undefined): FileScope {
  if (conversationId) return conversationId
  if (!roots?.length) throw new Rejection('file-scope-missing', '需要会话或项目目录')
  if (!roots.every((root) => path.isAbsolute(root))) throw new Rejection('file-path-invalid', '项目目录需要绝对路径')
  return { roots: roots.map((root) => path.normalize(root)) }
}

export function projectLocation(file: string, roots: readonly string[], paths = path): { root: string | null; relative: string | null } {
  const root = [...roots].sort((a, b) => b.length - a.length).find((root) => {
    const relative = paths.relative(root, file)
    return relative !== '..' && !relative.startsWith(`..${paths.sep}`) && !paths.isAbsolute(relative)
  })
  return root ? { root, relative: paths.relative(root, file) || '.' } : { root: null, relative: null }
}

function missing(error: unknown): boolean {
  return error instanceof Error && 'code' in error && (error.code === 'ENOENT' || error.code === 'ENOTDIR')
}

export class ConversationFiles {
  constructor(private readonly owner: (id: string) => FileOwner) {}

  private roots(scope: FileScope): readonly string[] {
    if (typeof scope !== 'string') return scope.roots
    const conversation = this.owner(scope)
    return conversation.projectPaths.length ? conversation.projectPaths : [conversation.workspacePath]
  }

  async resolve(scope: FileScope, name: string): Promise<ResolvedFile | null> {
    const roots = this.roots(scope)
    const expanded = name === '~' || /^~[\\/]/.test(name) ? path.join(homedir(), name.slice(2)) : name
    const absolute = path.isAbsolute(expanded)
    const candidates = absolute ? [path.normalize(expanded)] : roots.map((root) => path.resolve(root, expanded))
    const inspect = async (file: string): Promise<ResolvedFile | null> => {
      try {
        const info = await stat(file)
        if (!info.isFile() && !info.isDirectory()) return null
        return { path: file, ...projectLocation(file, roots), kind: info.isDirectory() ? 'directory' : 'file' }
      } catch (error) {
        if (missing(error)) return null
        throw new Rejection('file-unreadable', `无法访问文件：${file}`)
      }
    }
    for (const file of new Set(candidates)) {
      const found = await inspect(file)
      if (found) return found
    }
    if (!absolute && expanded === name) {
      for (const file of await findFiles(roots, name.replaceAll(path.sep, '/'))) {
        const found = await inspect(file)
        if (found) return found
      }
    }
    return null
  }

  async read(scope: FileScope, file: string): Promise<FileRead> {
    this.roots(scope)
    if (!path.isAbsolute(file)) throw new Rejection('file-path-invalid', '读取文件需要绝对路径')
    try {
      const info = await stat(file)
      if (info.isDirectory()) return { kind: 'unavailable', reason: 'is-directory' }
      if (!info.isFile()) return { kind: 'unavailable', reason: 'binary' }
      if (info.size > MAX_FILE_PREVIEW_BYTES) return { kind: 'unavailable', reason: 'too-large' }
      // Nonblocking also protects against a regular file being replaced with a pipe before open.
      const handle = await open(file, constants.O_RDONLY | constants.O_NONBLOCK)
      try {
        const opened = await handle.stat()
        if (!opened.isFile()) return { kind: 'unavailable', reason: opened.isDirectory() ? 'is-directory' : 'binary' }
        if (opened.size > MAX_FILE_PREVIEW_BYTES) return { kind: 'unavailable', reason: 'too-large' }
        const buffer = Buffer.alloc(MAX_FILE_PREVIEW_BYTES + 1)
        let length = 0
        while (length < buffer.length) {
          const { bytesRead } = await handle.read(buffer, length, buffer.length - length, null)
          if (bytesRead === 0) break
          length += bytesRead
        }
        if (length > MAX_FILE_PREVIEW_BYTES) return { kind: 'unavailable', reason: 'too-large' }
        const bytes = buffer.subarray(0, length)
        if (bytes.includes(0)) return { kind: 'unavailable', reason: 'binary' }
        try {
          // TextDecoder drops a UTF-8 BOM by default; report it so a save can put it back.
          const bom = bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf
          const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
          const crlf = (text.match(/\r\n/g) ?? []).length
          const newlines = (text.match(/\r\n|\r|\n/g) ?? []).length
          return {
            kind: 'text',
            text,
            mtimeMs: opened.mtimeMs,
            bom,
            lineEnding: crlf > 0 && newlines === crlf ? 'crlf' : 'lf',
            mixedLineEndings: crlf > 0 && newlines > crlf
          }
        } catch {
          return { kind: 'unavailable', reason: 'binary' }
        }
      } finally {
        await handle.close()
      }
    } catch (error) {
      return { kind: 'unavailable', reason: missing(error) ? 'not-found' : 'unreadable' }
    }
  }

  // The real parent directory and a validated entry name, for create/rename/delete.
  private async entryOf(
    roots: readonly string[],
    file: string
  ): Promise<{ parent: string; name: string; entry: string }> {
    if (!path.isAbsolute(file)) throw new Rejection('file-path-invalid', '文件操作需要绝对路径')
    const name = entryName(path.basename(file))
    const parent = path.dirname(file)
    const realParent = await realpath(parent).catch(() => null)
    const info = realParent ? await stat(realParent).catch(() => null) : null
    if (!realParent || !info?.isDirectory()) throw new Rejection('file-not-found', '文件夹不存在')
    if (realParent.split(/[\\/]/).includes('.git')) {
      throw new Rejection('file-protected', '不能修改 .git 里的文件')
    }
    // 项目根可能是符号链接；用 realpath 比较，避免把合法路径误判为项目外。
    const realRoots = await Promise.all(roots.map((root) => realpath(root).catch(() => root)))
    if (projectLocation(realParent, realRoots).root === null) {
      throw new Rejection('file-outside-project', '只能修改项目里的文件')
    }
    return { parent: realParent, name, entry: path.join(realParent, name) }
  }

  async createEntry(
    scope: FileScope,
    file: string,
    kind: 'file' | 'directory',
    text = ''
  ): Promise<{ path: string }> {
    const roots = this.roots(scope)
    const { entry } = await this.entryOf(roots, file)
    if (protectedEntry(entry)) throw new Rejection('file-protected', '不能创建 .git')
    if (await lstat(entry).catch(() => null)) {
      throw new Rejection('file-exists', '同名文件或文件夹已存在')
    }
    if (kind === 'directory') {
      await mkdir(entry)
    } else {
      if (Buffer.byteLength(text) > MAX_FILE_PREVIEW_BYTES) {
        throw new Rejection('file-too-large', '文件超过 2 MiB，无法创建')
      }
      await writeFile(entry, text, { encoding: 'utf8', flag: 'wx', mode: 0o644 })
    }
    return { path: entry }
  }

  async renameEntry(scope: FileScope, file: string, name: string): Promise<{ path: string }> {
    const roots = this.roots(scope)
    const { parent, name: sourceName, entry: source } = await this.entryOf(roots, file)
    if (protectedEntry(source)) throw new Rejection('file-protected', '不能重命名 .git')
    if (!(await lstat(source).catch(() => null))) throw new Rejection('file-not-found', '文件不存在')
    const nextName = entryName(name)
    if (nextName === sourceName) return { path: source }
    const dest = path.join(parent, nextName)
    if (protectedEntry(dest)) throw new Rejection('file-protected', '不能重命名为 .git')
    const existing = await lstat(dest).catch(() => null)
    // Windows 与 macOS 默认文件系统允许只改大小写；其他已存在的目标一律拒绝，避免静默覆盖。
    if (
      existing &&
      !((process.platform === 'win32' || process.platform === 'darwin') &&
        source.toLowerCase() === dest.toLowerCase())
    ) {
      throw new Rejection('file-exists', '同名文件或文件夹已存在')
    }
    await renamePath(source, dest)
    return { path: dest }
  }

  async deleteEntry(scope: FileScope, file: string): Promise<void> {
    const roots = this.roots(scope)
    const { entry } = await this.entryOf(roots, file)
    if (protectedEntry(entry)) throw new Rejection('file-protected', '不能删除 .git')
    const info = await lstat(entry).catch(() => null)
    if (!info) throw new Rejection('file-not-found', '文件不存在')
    // rm 只删除符号链接本身，不会顺着链接删到项目外；目录内容由用户确认后整体删除。
    if (info.isDirectory()) await rm(entry, { recursive: true, force: false })
    else await unlink(entry)
  }

  // A cheap check for an open editor tab; the panel polls it to notice external writes.
  async stat(scope: FileScope, file: string): Promise<FileStat> {
    this.roots(scope)
    if (!path.isAbsolute(file)) throw new Rejection('file-path-invalid', '读取文件需要绝对路径')
    const info = await stat(file).catch(() => null)
    if (!info) return { kind: 'missing', mtimeMs: null, size: null }
    if (info.isFile()) return { kind: 'file', mtimeMs: info.mtimeMs, size: info.size }
    if (info.isDirectory()) return { kind: 'directory', mtimeMs: info.mtimeMs, size: null }
    return { kind: 'other', mtimeMs: info.mtimeMs, size: null }
  }

  // A file the user picked in the composer: copied under the project's .antumi/attachments, kept
  // out of commits by that folder's own ignore, and named by content so the same file lands once.
  async attach(scope: FileScope, source: string): Promise<{ path: string; relative: string }> {
    const roots = this.roots(scope)
    const root = roots[0]
    if (!root || !path.isAbsolute(source)) throw new Rejection('file-path-invalid', '需要绝对路径')
    const info = await stat(source).catch(() => null)
    if (!info?.isFile()) throw new Rejection('file-not-found', '附件不存在')
    if (info.size > MAX_ATTACHMENT_BYTES) throw new Rejection('file-too-large', '附件不能超过 100 MB')
    return this.attachBytes(scope, await readFile(source), path.basename(source))
  }

  // The same copy for bytes that never had a path on this machine: an upload from a browser or a
  // remote core. Named by content, so the same file lands once and a retry is harmless.
  async attachBytes(scope: FileScope, bytes: Uint8Array, name: string): Promise<{ path: string; relative: string }> {
    const roots = this.roots(scope)
    const root = roots[0]
    if (!root) throw new Rejection('file-path-invalid', '这个会话没有可写项目')
    if (bytes.byteLength > MAX_ATTACHMENT_BYTES) throw new Rejection('file-too-large', '附件不能超过 100 MB')
    const safe = path.basename(name).replace(/[^\w.\-()一-龥]/g, '_').slice(-120) || 'attachment'
    const folder = path.join(root, '.antumi', 'attachments')
    await mkdir(folder, { recursive: true })
    const dest = path.join(folder, `${createHash('sha256').update(bytes).digest('hex').slice(0, 12)}-${safe}`)
    await writeFile(dest, bytes, { flag: 'wx', mode: 0o600 }).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'EEXIST') throw error
    })
    const { relative } = projectLocation(dest, roots)
    return { path: dest, relative: relative ?? path.relative(root, dest) }
  }

  // Images and PDFs only: an HTML or SVG file rendered here could run its own scripts.
  async preview(scope: FileScope, file: string): Promise<FilePreview> {
    this.roots(scope)
    if (!path.isAbsolute(file)) throw new Rejection('file-path-invalid', '预览文件需要绝对路径')
    const info = await stat(file).catch(() => null)
    if (!info?.isFile()) throw new Rejection('file-not-found', '文件不存在')
    if (info.size > MAX_FILE_PREVIEW_BINARY_BYTES) throw new Rejection('file-too-large', '文件过大，无法预览')
    const ext = path.extname(file).toLowerCase()
    const image = ({ '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.bmp': 'image/bmp', '.ico': 'image/x-icon', '.avif': 'image/avif' } as const)[ext as '.png']
    const office = ext === '.docx' || ext === '.xlsx' || ext === '.pptx' ? ext : null
    if (!image && ext !== '.pdf' && !office) throw new Rejection('file-preview-unsupported', '只支持图片、PDF 和 Office 文档预览')
    const bytes = await readFile(file)
    if (office) return officePreview(file, office, bytes)
    return image
      ? { kind: 'image', mime: image, data: bytes.toString('base64'), size: bytes.byteLength }
      : { kind: 'pdf', mime: 'application/pdf', data: bytes.toString('base64'), size: bytes.byteLength }
  }

  // Audio/video for the panel's media element; other binaries stay unreadable.
  async media(scope: FileScope, file: string): Promise<FileMedia> {
    this.roots(scope)
    if (!path.isAbsolute(file)) throw new Rejection('file-path-invalid', '预览文件需要绝对路径')
    const info = await stat(file).catch(() => null)
    if (!info?.isFile()) return { kind: 'unavailable', reason: 'not-found' }
    if (info.size > MAX_FILE_PREVIEW_BINARY_BYTES) return { kind: 'unavailable', reason: 'too-large' }
    const mime = MEDIA_MIMES[path.extname(file).toLowerCase()]
    if (!mime) return { kind: 'unavailable', reason: 'unsupported' }
    try {
      const bytes = await readFile(file)
      return { kind: 'media', mime, data: bytes.toString('base64'), size: bytes.byteLength }
    } catch {
      return { kind: 'unavailable', reason: 'unreadable' }
    }
  }

  async list(scope: FileScope, dir: string): Promise<DirectoryListing> {
    const roots = this.roots(scope)
    if (!path.isAbsolute(dir) || projectLocation(path.normalize(dir), roots).root === null) throw new Rejection('file-path-invalid', '只能列出项目里的目录')
    let found
    try {
      found = await readdir(dir, { withFileTypes: true })
    } catch {
      throw new Rejection('file-unreadable', `无法读取目录：${dir}`)
    }
    const entries = await Promise.all(found.filter((entry) => entry.name !== '.git').map(async (entry): Promise<DirectoryEntry> => {
      const file = path.join(dir, entry.name)
      const symlink = entry.isSymbolicLink()
      const target = symlink ? await stat(file).catch(() => null) : entry
      const kind = target?.isDirectory() ? 'directory' : target?.isFile() ? 'file' : 'other'
      return { name: entry.name, path: file, kind, symlink }
    }))
    entries.sort((a, b) => Number(b.kind === 'directory') - Number(a.kind === 'directory') || a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }))
    return { entries: entries.slice(0, MAX_DIRECTORY_ENTRIES), truncated: entries.length > MAX_DIRECTORY_ENTRIES }
  }

  // Overwrites an existing project file in place, so its mode and hard links survive; `expected` is the
  // mtime the editor read, and a different one means someone else (usually the agent) wrote it since.
  async write(scope: FileScope, file: string, text: string, expected: number | null): Promise<FileWrite> {
    const roots = this.roots(scope)
    if (!path.isAbsolute(file)) throw new Rejection('file-path-invalid', '保存文件需要绝对路径')
    if (Buffer.byteLength(text) > MAX_FILE_PREVIEW_BYTES) throw new Rejection('file-too-large', '文件超过 2 MiB，无法保存')
    let real: string
    try {
      real = await realpath(file)
    } catch (error) {
      if (missing(error)) return { kind: 'conflict', mtimeMs: null }
      throw new Rejection('file-unreadable', `无法访问文件：${file}`)
    }
    const realRoots = await Promise.all(roots.map((root) => realpath(root).catch(() => root)))
    if (projectLocation(real, realRoots).root === null) throw new Rejection('file-outside-project', '只能保存项目里的文件')
    const handle = await open(real, constants.O_WRONLY | constants.O_NONBLOCK).catch(() => {
      throw new Rejection('file-unwritable', `无法写入文件：${file}`)
    })
    try {
      const before = await handle.stat()
      if (!before.isFile()) throw new Rejection('file-unwritable', `无法写入文件：${file}`)
      if (expected !== null && before.mtimeMs !== expected) return { kind: 'conflict', mtimeMs: before.mtimeMs }
      await handle.truncate(0)
      await handle.writeFile(text, 'utf8')
      return { kind: 'saved', mtimeMs: (await handle.stat()).mtimeMs }
    } finally {
      await handle.close()
    }
  }
}
