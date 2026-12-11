import { readdir, readFile, stat } from 'node:fs/promises'
import path from 'node:path'
import { MAX_CONTENT_MATCHES, MAX_FILE_MATCHES, type ProjectContentMatch, type ProjectContentSearchResult, type ProjectFileMatch } from '@antumi/protocol'
import { gitOrNull } from './git-changes'
import { execFileAsync } from './hidden-exec'

const MAX_MATCHES = 20
// Each keystroke in the @ menu asks again; a listing this fresh is answered from memory.
const LISTING_TTL_MS = 5_000
// A folder git does not know is walked, but only so far.
const MAX_WALKED = 5_000
const UNWALKED = new Set(['node_modules'])

// Content search bounds: a keystroke never reads an unbounded tree, a huge file, or the same file
// twice. git grep gets more room than the fallback reader because git does the walking itself.
export const MAX_CONTENT_MATCHES_PER_FILE = 8
export const MAX_CONTENT_PREVIEW_CHARS = 160
const MAX_CONTENT_FILE_BYTES = 512 * 1024
const MAX_CONTENT_FILES = 2_000
const MAX_CONTENT_BYTES = 32 * 1024 * 1024
const MAX_CONTENT_SCAN = 5_000
const CONTENT_READS = 8
const GREP_BUFFER = 8 * 1024 * 1024
// Build output and dependencies: git ignores most of these, but a tracked `dist` is still noise.
const EXCLUDED_DIRECTORIES = new Set(['node_modules', 'dist', 'build', 'out', 'coverage', '.next', '.nuxt', 'target'])
const EXCLUDED_PATHSPECS = [...EXCLUDED_DIRECTORIES].map((directory) => `:(exclude,glob)**/${directory}/**`)

// Files under these folders that a name refers to: the name as written, or the tail of a longer
// path. Only what git knows or would add (tracked, or untracked and not ignored), so node_modules
// and build output stay out. The shallowest match comes first: `src/a.json` over `src/x/y/a.json`.
export async function findFiles(roots: readonly string[], name: string): Promise<string[]> {
  const tail = name.replace(/^\.\//, '').replace(/^\/+/, '')
  if (!tail) return []
  const found = await Promise.all(roots.map(async (root) => {
    const listed = await gitOrNull(root, ['ls-files', '-z', '--cached', '--others', '--exclude-standard'])
    if (listed === null) return []
    return listed.split('\0')
      .filter((file) => file === tail || file.endsWith(`/${tail}`))
      .map((file) => path.join(root, file))
  }))
  const unique = [...new Set(found.flat())]
  return unique
    .sort((a, b) => a.split('/').length - b.split('/').length || a.length - b.length || a.localeCompare(b))
    .slice(0, MAX_MATCHES)
}

type Listing = { files: string[]; directories: string[] }
const listings = new Map<string, { at: number; listing: Promise<Listing> }>()

// The files and folders of each root that fuzzily match `query`, best first: the query starting a
// name, then inside a name, then inside the path, then its letters spread along a name in order
// (along the whole path, nearly everything would match); within each, the shallowest and shortest. An empty query gives each root's top level, folders first.
export async function searchFiles(roots: readonly string[], query: string): Promise<ProjectFileMatch[]> {
  const needle = query.trim().replace(/^\.\//, '').toLowerCase()
  const found = await Promise.all(roots.map(async (root) => {
    const { files, directories } = await listingOf(root)
    const entries = [
      ...directories.map((relative) => ({ relative, kind: 'directory' as const })),
      ...files.map((relative) => ({ relative, kind: 'file' as const }))
    ]
    return entries.flatMap((entry) => {
      const tier = needle ? matchTier(entry.relative.toLowerCase(), needle) : entry.relative.includes('/') ? null : entry.kind === 'directory' ? 0 : 1
      return tier === null ? [] : [{ match: { path: path.join(root, entry.relative), root, relative: entry.relative, kind: entry.kind }, tier }]
    })
  }))
  const seen = new Set<string>()
  return found.flat()
    .sort((a, b) => a.tier - b.tier || depth(a.match.relative) - depth(b.match.relative)
      || a.match.relative.length - b.match.relative.length || a.match.relative.localeCompare(b.match.relative))
    .map((each) => each.match)
    .filter((match) => !seen.has(match.path) && seen.add(match.path))
    .slice(0, MAX_FILE_MATCHES)
}

function matchTier(relative: string, needle: string): number | null {
  const name = relative.slice(relative.lastIndexOf('/') + 1)
  if (name.startsWith(needle)) return 0
  if (name.includes(needle)) return 1
  if (relative.includes(needle)) return 2
  let at = 0
  for (const char of name) {
    if (char === needle[at]) at += 1
    if (at === needle.length) return 3
  }
  return null
}

function depth(relative: string): number {
  return relative.split('/').length
}

function listingOf(root: string): Promise<Listing> {
  const cached = listings.get(root)
  if (cached && Date.now() - cached.at < LISTING_TTL_MS) return cached.listing
  const listing = listRoot(root)
  listings.set(root, { at: Date.now(), listing })
  listing.catch(() => listings.delete(root))
  return listing
}

// What git knows or would add, so ignored output stays out; a folder outside git is walked instead.
async function listRoot(root: string): Promise<Listing> {
  const listed = await gitOrNull(root, ['ls-files', '-z', '--cached', '--others', '--exclude-standard'])
  const files = listed === null ? await walk(root) : listed.split('\0').filter(Boolean)
  const directories = new Set<string>()
  for (const file of files) {
    for (let slash = file.indexOf('/'); slash > 0; slash = file.indexOf('/', slash + 1)) directories.add(file.slice(0, slash))
  }
  return { files, directories: [...directories] }
}

// Breadth first, skipping dot folders and node_modules, so a huge folder still lists its top.
async function walk(root: string): Promise<string[]> {
  const files: string[] = []
  const queue = ['']
  let seen = 0
  for (let folder = queue.shift(); folder !== undefined && seen < MAX_WALKED; folder = queue.shift()) {
    const entries = await readdir(path.join(root, folder), { withFileTypes: true }).catch(() => [])
    for (const entry of entries) {
      if (entry.name.startsWith('.') || seen >= MAX_WALKED) continue
      seen += 1
      const relative = folder ? `${folder}/${entry.name}` : entry.name
      if (entry.isDirectory()) {
        if (!UNWALKED.has(entry.name)) queue.push(relative)
      } else if (entry.isFile()) {
        files.push(relative)
      }
    }
  }
  return files
}

type ContentLine = { file: string; lineNumber: number; text: string }
type RootContent = { matches: ProjectContentMatch[]; truncated: boolean }

// Lines in the projects' files whose text contains `query`, literally and ignoring case. git grep
// answers a repository; a folder outside git is walked and read with bounds instead. Best first:
// the shallowest file, then its path, then the earliest line; a file contributes at most a handful
// of lines so one large file cannot fill the result.
export async function searchContent(roots: readonly string[], query: string): Promise<ProjectContentSearchResult> {
  const needle = query.trim().toLowerCase()
  // A projectless chat has no folder to search; stopping here keeps the core's own cwd out of it.
  const targets = [...new Set(roots)].filter((root) => root.trim())
  if (!needle || needle.includes('\0') || !targets.length) return { matches: [], truncated: false }
  const perRoot = await Promise.all(targets.map((root) => contentOfRoot(root, needle)))
  const all = perRoot.flatMap((each) => each.matches)
  let truncated = perRoot.some((each) => each.truncated) || all.length > MAX_CONTENT_MATCHES
  all.sort(compareContentMatches)
  const seen = new Set<string>()
  const matches: ProjectContentMatch[] = []
  for (const match of all) {
    const key = `${match.path}\0${match.lineNumber}`
    if (seen.has(key)) continue
    if (matches.length >= MAX_CONTENT_MATCHES) {
      truncated = true
      break
    }
    seen.add(key)
    matches.push(match)
  }
  return { matches, truncated }
}

// git grep -z writes `path\0lineNumber\0text\n` per match, so spaces and even newlines in a path
// cannot be mistaken for the boundary between it and the line number.
export function parseGitGrep(output: string, limit = MAX_CONTENT_SCAN): { lines: ContentLine[]; truncated: boolean } {
  const lines: ContentLine[] = []
  let offset = 0
  while (offset < output.length) {
    const pathEnd = output.indexOf('\0', offset)
    if (pathEnd < 0) break
    const numberEnd = output.indexOf('\0', pathEnd + 1)
    if (numberEnd < 0) break
    const next = output.indexOf('\n', numberEnd + 1)
    const end = next < 0 ? output.length : next
    const file = output.slice(offset, pathEnd).replace(/^\.\//, '')
    const lineNumber = Number(output.slice(pathEnd + 1, numberEnd))
    const text = output.slice(numberEnd + 1, end).replace(/\r$/, '')
    offset = next < 0 ? output.length : next + 1
    if (!file || !Number.isInteger(lineNumber) || lineNumber < 1) continue
    if (lines.length >= limit) return { lines, truncated: true }
    lines.push({ file, lineNumber, text })
  }
  return { lines, truncated: false }
}

async function contentOfRoot(root: string, needle: string): Promise<RootContent> {
  const grep = await gitGrep(root, needle)
  if (grep) {
    const parsed = parseGitGrep(grep.output)
    const collected = collectMatches(root, parsed.lines)
    return { matches: collected.matches, truncated: grep.truncated || parsed.truncated || collected.truncated }
  }
  return readFolder(root, needle)
}

// git grep is the fast path: it reads tracked and untracked-not-ignored files itself, and -I skips
// binary ones. null means git could not answer here, so the folder is read instead.
async function gitGrep(root: string, needle: string): Promise<{ output: string; truncated: boolean } | null> {
  try {
    const { stdout } = await execFileAsync(
      'git',
      ['--no-optional-locks', '-C', root, 'grep', '-z', '-n', '-H', '-I', '-i', '--untracked', '--no-color', '--no-column', '-F', '-e', needle, '--', '.', ...EXCLUDED_PATHSPECS],
      { maxBuffer: GREP_BUFFER }
    )
    return { output: stdout, truncated: false }
  } catch (error) {
    // git grep exits 1 for "no match", which is an answer rather than a failure.
    if ((error as { code?: unknown }).code === 1) return { output: '', truncated: false }
    // A full buffer still carries the matches git wrote before it stopped.
    const partial = (error as { stdout?: unknown }).stdout
    if (typeof partial === 'string' && partial) return { output: partial, truncated: true }
    return null
  }
}

function collectMatches(root: string, lines: readonly ContentLine[]): RootContent {
  const perFile = new Map<string, number>()
  const matches: ProjectContentMatch[] = []
  let truncated = false
  for (const line of lines) {
    const relative = line.file.replace(/^\.\//, '')
    if (isExcluded(relative)) continue
    const seen = perFile.get(relative) ?? 0
    if (seen >= MAX_CONTENT_MATCHES_PER_FILE) {
      truncated = true
      continue
    }
    perFile.set(relative, seen + 1)
    matches.push({
      path: path.join(root, relative),
      root,
      relative,
      lineNumber: line.lineNumber,
      preview: previewOf(line.text)
    })
  }
  return { matches, truncated }
}

// A folder outside git is read with the same bounded walk as the file list. A file with a NUL byte
// is binary and one over the size cap is left unread; both are skipped rather than guessed at.
async function readFolder(root: string, needle: string): Promise<RootContent> {
  let files: string[]
  try {
    files = (await listingOf(root)).files.filter((file) => !isExcluded(file))
  } catch {
    return { matches: [], truncated: false }
  }
  const scan = files.slice(0, MAX_CONTENT_FILES)
  let truncated = files.length > scan.length
  const matches: ProjectContentMatch[] = []
  let bytes = 0
  for (let start = 0; start < scan.length; start += CONTENT_READS) {
    if (matches.length >= MAX_CONTENT_SCAN || bytes >= MAX_CONTENT_BYTES) {
      truncated = true
      break
    }
    const batch = scan.slice(start, start + CONTENT_READS)
    const read = await Promise.all(batch.map((relative) => readContentFile(root, relative)))
    for (const file of read) {
      if (!file) continue
      bytes += file.size
      const found = matchLines(root, file.relative, file.text, needle)
      matches.push(...found.matches)
      if (found.truncated) truncated = true
      if (matches.length >= MAX_CONTENT_SCAN) {
        truncated = true
        break
      }
    }
  }
  return { matches: matches.slice(0, MAX_CONTENT_SCAN), truncated }
}

async function readContentFile(root: string, relative: string): Promise<{ relative: string; text: string; size: number } | null> {
  const full = path.join(root, relative)
  const info = await stat(full).catch(() => null)
  if (!info?.isFile() || info.size > MAX_CONTENT_FILE_BYTES) return null
  const data = await readFile(full).catch(() => null)
  if (!data || data.includes(0)) return null
  return { relative, text: data.toString('utf8'), size: data.byteLength }
}

function matchLines(root: string, relative: string, text: string, needle: string): RootContent {
  const matches: ProjectContentMatch[] = []
  let truncated = false
  const lines = text.split(/\r?\n/)
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? ''
    if (!line.toLowerCase().includes(needle)) continue
    if (matches.length >= MAX_CONTENT_MATCHES_PER_FILE) {
      truncated = true
      break
    }
    matches.push({
      path: path.join(root, relative),
      root,
      relative,
      lineNumber: index + 1,
      preview: previewOf(line)
    })
  }
  return { matches, truncated }
}

function isExcluded(relative: string): boolean {
  return relative.split('/').some((segment) => EXCLUDED_DIRECTORIES.has(segment))
}

function previewOf(text: string): string {
  const trimmed = text.trim()
  return trimmed.length > MAX_CONTENT_PREVIEW_CHARS ? `${trimmed.slice(0, MAX_CONTENT_PREVIEW_CHARS - 1)}…` : trimmed
}

function compareContentMatches(left: ProjectContentMatch, right: ProjectContentMatch): number {
  return depth(left.relative) - depth(right.relative)
    || left.relative.localeCompare(right.relative)
    || left.lineNumber - right.lineNumber
}
