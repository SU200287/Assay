// Markdown 文件预览里的本地引用解析：相对链接和图片按当前 md 文件所在目录展开，
// 图片再交给主进程的 antumi-preview 协议读取，避免相对路径落到应用自身的 file:// 页面。

const WINDOWS_DRIVE = /^[a-zA-Z]:[\\/]/
const URL_SCHEME = /^[a-zA-Z][a-zA-Z\d+.-]*:/

export function isWindowsDocumentPath(path: string): boolean {
  return WINDOWS_DRIVE.test(path) || path.startsWith('\\\\')
}

function folderOf(path: string): string {
  const index = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'))
  return index > 0 ? path.slice(0, index) : path
}

function joinFolder(folder: string, relative: string): string {
  const windows = isWindowsDocumentPath(folder)
  const parts = folder.split(/[\\/]/)
  for (const part of relative.split(/[\\/]/)) {
    if (part === '..') parts.pop()
    else if (part !== '.' && part !== '') parts.push(part)
  }
  return parts.join(windows ? '\\' : '/') || (windows ? '\\' : '/')
}

function decodePath(path: string): string {
  try {
    return decodeURIComponent(path)
  } catch {
    // 单独一个 % 是文件名的一部分。
    return path
  }
}

function lineFromHash(hash: string): number | null {
  const match = /^#L(\d+)(?:-L?\d+)?$/i.exec(hash)
  return match ? Number(match[1]) : null
}

// Agents point at a line as file.ts:12 or as GitHub does, file.ts#L12.
function stripLineSuffix(path: string): { path: string; line: number | null } {
  const colon = /:(\d+)(?::\d+)?$/.exec(path)
  if (colon) return { path: path.slice(0, colon.index), line: Number(colon[1]) }
  return { path, line: null }
}

// 把 href 拆成文件路径和可选行号；外链、锚点和其它协议不归文件预览处理。
function parseHref(href: string): { path: string; line: number | null } | null {
  const value = href.trim()
  if (!value || value.startsWith('#') || value.startsWith('//')) return null
  if (value.startsWith('file://')) {
    try {
      const url = new URL(value)
      const rawPath = `${url.host ? `//${url.host}` : ''}${url.pathname}`
      // Windows 路径在 URL 里是 /C:/x，去掉开头的斜杠。
      const decoded = decodePath(/^\/[a-zA-Z]:\//.test(rawPath) ? rawPath.slice(1) : rawPath)
      const suffix = stripLineSuffix(decoded)
      return { path: suffix.path, line: lineFromHash(url.hash) ?? suffix.line }
    } catch {
      return null
    }
  }
  if (!WINDOWS_DRIVE.test(value) && URL_SCHEME.test(value)) return null
  const hashIndex = value.indexOf('#')
  const withoutHash = hashIndex >= 0 ? value.slice(0, hashIndex) : value
  const hash = hashIndex >= 0 ? value.slice(hashIndex) : ''
  const queryIndex = withoutHash.indexOf('?')
  const rawPath = queryIndex >= 0 ? withoutHash.slice(0, queryIndex) : withoutHash
  const decoded = decodePath(rawPath)
  const suffix = stripLineSuffix(decoded)
  return { path: suffix.path, line: lineFromHash(hash) ?? suffix.line }
}

function isAbsoluteDocumentPath(path: string): boolean {
  return /^[\\/]/.test(path) || WINDOWS_DRIVE.test(path)
}

/** 解析文档内的文件引用：返回按文档目录展开后的路径和可选行号；外部链接返回 null。 */
export function documentReference(
  href: string,
  baseFile: string
): { path: string; line: number | null } | null {
  const parsed = parseHref(href)
  if (!parsed) return null
  const cleaned = parsed.path.trim()
  if (!cleaned) return null
  if (isAbsoluteDocumentPath(cleaned)) {
    const windows = isWindowsDocumentPath(cleaned)
    return { path: windows ? cleaned.replaceAll('/', '\\') : cleaned, line: parsed.line }
  }
  return { path: joinFolder(folderOf(baseFile), cleaned), line: parsed.line }
}

// 绝对路径转成 URL 路径：Windows 盘符保留，其余片段逐个编码，空格和 # 不会截断地址。
export function urlPath(path: string): string {
  const forward = isWindowsDocumentPath(path) ? path.replaceAll('\\', '/') : path
  const rooted = /^[a-zA-Z]:\//.test(forward) ? `/${forward}` : forward
  return rooted
    .split('/')
    .map((part, index) => (index === 1 && /^[a-zA-Z]:$/.test(part) ? part : encodeURIComponent(part)))
    .join('/')
}

export function previewUrl(path: string): string {
  return `antumi-preview://file${urlPath(path)}`
}

export type DocumentImage =
  | { kind: 'local'; src: string }
  | { kind: 'remote'; href: string }

/** 文档内的图片：本地图片走预览协议，网络图片只作为外链，不直接加载。 */
export function documentImageSource(src: string, baseFile: string): DocumentImage | null {
  const value = src.trim()
  if (!value || value.startsWith('data:') || value.startsWith('blob:')) return null
  if (/^https?:\/\//i.test(value) || value.startsWith('//')) return { kind: 'remote', href: value }
  const reference = documentReference(value, baseFile)
  return reference ? { kind: 'local', src: previewUrl(reference.path) } : null
}
