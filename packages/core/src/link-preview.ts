import { lookup } from 'node:dns/promises'
import { BlockList, isIP } from 'node:net'
import type { LinkPreview, LinkPreviewGithub } from '@antumi/protocol'
import { Rejection } from './rejection'

const CACHE_MS = 5 * 60_000
const CACHE_LIMIT = 100
const FETCH_TIMEOUT_MS = 8_000
const MAX_BYTES = 128 * 1024
const MAX_REDIRECTS = 4

// Private, loopback and link-local ranges a link preview must never reach (the same list the
// WeChat media fetcher uses). A terminal can print any URL, so the request is always validated.
const blocked = new BlockList()
for (const [ip, bits] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
  ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24],
  ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24],
  ['203.0.113.0', 24], ['224.0.0.0', 3]
] as const) blocked.addSubnet(ip, bits)
for (const [ip, bits] of [
  ['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['3fff::', 20]
] as const) blocked.addSubnet(ip, bits, 'ipv6')
const globalV6 = new BlockList()
globalV6.addSubnet('2000::', 3, 'ipv6')

export function publicPreviewAddress(address: string): boolean {
  const family = isIP(address)
  if (family === 4) return !blocked.check(address)
  return family === 6 && globalV6.check(address, 'ipv6') && !blocked.check(address, 'ipv6')
}

type GithubTarget = { owner: string; repo: string; kind: 'pull' | 'issue'; number: number }

export function githubTarget(url: URL): GithubTarget | null {
  if (url.protocol !== 'https:' || url.port || url.username || url.password) return null
  const host = url.hostname.toLowerCase().replace(/^www\./, '')
  if (host !== 'github.com') return null
  const match = /^\/([^/]+)\/([^/]+)\/(pull|issues)\/(\d{1,10})(?:\/|$)/.exec(url.pathname)
  if (!match?.[1] || !match[2] || !match[3] || !match[4]) return null
  return { owner: match[1], repo: match[2], kind: match[3] === 'pull' ? 'pull' : 'issue', number: Number(match[4]) }
}

type GithubLookup = {
  linkPreview(owner: string, repo: string, kind: 'pull' | 'issue', number: number): Promise<{ title: string; github: LinkPreviewGithub }>
}

type Dependencies = {
  github?: Pick<GithubLookup, 'linkPreview'>
  webEnabled?: () => boolean
  fetch?: typeof fetch
  resolve?: (host: string) => Promise<string[]>
}

const decodeEntities = (text: string) =>
  text
    .replace(/&#x([0-9a-f]+);/gi, (_all, code: string) => String.fromCodePoint(Number.parseInt(code, 16)))
    .replace(/&#(\d+);/g, (_all, code: string) => String.fromCodePoint(Number(code)))
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")

function cleanText(value: string | null | undefined, max: number): string | null {
  if (!value) return null
  const cleaned = decodeEntities(value).replace(/\s+/g, ' ').trim()
  return cleaned ? cleaned.slice(0, max) : null
}

type MetaTag = Record<string, string>

function metaTags(html: string): MetaTag[] {
  return [...html.matchAll(/<meta\b[^>]*>/gi)].slice(0, 200).map((match) => {
    const attributes: MetaTag = {}
    for (const attr of match[0].matchAll(/([a-zA-Z-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/g)) {
      const key = attr[1]?.toLowerCase()
      if (key) attributes[key] = attr[2] ?? attr[3] ?? attr[4] ?? ''
    }
    return attributes
  })
}

export function parsePagePreview(html: string, url: URL): Pick<LinkPreview, 'title' | 'siteName' | 'description'> {
  const metas = metaTags(html)
  const pick = (...names: string[]): string | null => {
    for (const name of names) {
      const found = metas.find((meta) => (meta.property ?? meta.name ?? '').toLowerCase() === name)
      if (found?.content) return cleanText(found.content, 300)
    }
    return null
  }
  const titleTag = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1]
  const title = pick('og:title', 'twitter:title') ?? cleanText(titleTag, 300)
  const description = pick('og:description', 'twitter:description', 'description')
  const siteName = pick('og:site_name', 'application-name') ?? url.hostname.replace(/^www\./, '')
  return {
    title,
    siteName: siteName ? siteName.slice(0, 120) : null,
    description: description ? description.slice(0, 500) : null
  }
}

function checkPreviewUrl(raw: string): URL {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    throw new Rejection('link-preview-invalid', '链接地址无效')
  }
  if ((url.protocol !== 'http:' && url.protocol !== 'https:') || url.username || url.password) {
    throw new Rejection('link-preview-invalid', '只支持 http/https 链接')
  }
  if (isIP(url.hostname.replace(/^\[|\]$/g, ''))) {
    if (!publicPreviewAddress(url.hostname.replace(/^\[|\]$/g, ''))) throw new Rejection('link-preview-invalid', '不预览本机或内网地址')
  } else if (!url.hostname.includes('.') || url.hostname.toLowerCase().endsWith('.local')) {
    throw new Rejection('link-preview-invalid', '不预览本机或内网地址')
  }
  return url
}

async function assertPublicHost(host: string, resolve: (host: string) => Promise<string[]>): Promise<void> {
  const addresses = await resolve(host).catch(() => {
    throw new Rejection('link-preview-unavailable', '无法解析链接地址')
  })
  if (addresses.length === 0 || addresses.some((address) => !publicPreviewAddress(address))) {
    throw new Rejection('link-preview-invalid', '不预览本机或内网地址')
  }
}

async function readBounded(response: Response, limit: number): Promise<string> {
  if (!response.body) return ''
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let bytes = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      if (!value) continue
      if (bytes + value.byteLength > limit) {
        const room = Math.max(0, limit - bytes)
        if (room > 0) chunks.push(value.subarray(0, room))
        break
      }
      chunks.push(value)
      bytes += value.byteLength
    }
  } finally {
    await reader.cancel().catch(() => {})
  }
  return Buffer.concat(chunks).toString('utf8')
}

export class LinkPreviewService {
  private readonly cache = new Map<string, { value: LinkPreview; at: number }>()
  private readonly pending = new Map<string, Promise<LinkPreview>>()
  private readonly fetchFn: typeof fetch
  private readonly resolveHost: (host: string) => Promise<string[]>

  constructor(private readonly dependencies: Dependencies = {}) {
    this.fetchFn = dependencies.fetch ?? fetch
    this.resolveHost = dependencies.resolve ?? (async (host) => (await lookup(host, { all: true, verbatim: true })).map((entry) => entry.address))
  }

  async preview(raw: string, now = Date.now()): Promise<LinkPreview> {
    const url = checkPreviewUrl(raw)
    const key = url.href
    const cached = this.cache.get(key)
    if (cached && now - cached.at < CACHE_MS) return cached.value
    const running = this.pending.get(key)
    if (running) return running
    const work = this.load(url, now).then((value) => {
      this.cache.set(key, { value, at: now })
      if (this.cache.size > CACHE_LIMIT) this.cache.delete(this.cache.keys().next().value ?? key)
      return value
    }).finally(() => {
      this.pending.delete(key)
    })
    this.pending.set(key, work)
    return work
  }

  private async load(url: URL, now: number): Promise<LinkPreview> {
    const target = githubTarget(url)
    if (target && this.dependencies.github) {
      try {
        const info = await this.dependencies.github.linkPreview(target.owner, target.repo, target.kind, target.number)
        return { kind: 'github', url: url.href, title: cleanText(info.title, 300), siteName: 'GitHub', description: null, github: info.github }
      } catch (error) {
        // GitHub lookups work even when web previews are off; without them, fall through to the page only if allowed.
        if (this.dependencies.webEnabled?.() === false) {
          throw error instanceof Rejection ? error : new Rejection('link-preview-unavailable', error instanceof Error ? error.message : String(error))
        }
      }
    }
    if (this.dependencies.webEnabled?.() === false) {
      return { kind: target ? 'github' : 'web', url: url.href, title: null, siteName: url.hostname.replace(/^www\./, ''), description: null }
    }
    const page = await this.fetchPage(url)
    return { kind: target ? 'github' : 'web', url: url.href, ...page }
  }

  private async fetchPage(start: URL): Promise<Pick<LinkPreview, 'title' | 'siteName' | 'description'>> {
    let url = start
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      await assertPublicHost(url.hostname.replace(/^\[|\]$/g, ''), this.resolveHost)
      let response: Response
      try {
        response = await this.fetchFn(url, {
          method: 'GET',
          redirect: 'manual',
          signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
          headers: {
            accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.1',
            'accept-language': 'zh-CN,zh;q=0.9,en;q=0.8',
            'user-agent': 'Mozilla/5.0 (compatible; AssayLinkPreview/1.0)'
          }
        })
      } catch (error) {
        throw new Rejection('link-preview-unavailable', error instanceof Error ? error.message : String(error))
      }
      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get('location')
        await response.body?.cancel().catch(() => {})
        if (!location || hop === MAX_REDIRECTS) throw new Rejection('link-preview-unavailable', '链接重定向次数过多')
        let next: URL
        try {
          next = new URL(location, url)
        } catch {
          throw new Rejection('link-preview-unavailable', '链接重定向地址无效')
        }
        url = checkPreviewUrl(next.href)
        continue
      }
      const type = response.headers.get('content-type') ?? ''
      if (!response.ok) {
        await response.body?.cancel().catch(() => {})
        throw new Rejection('link-preview-unavailable', `链接返回 ${response.status}`)
      }
      if (!/text\/html|application\/xhtml/i.test(type)) {
        await response.body?.cancel().catch(() => {})
        throw new Rejection('link-preview-unavailable', '链接不是网页')
      }
      const html = await readBounded(response, MAX_BYTES)
      return parsePagePreview(html, url)
    }
    throw new Rejection('link-preview-unavailable', '链接重定向次数过多')
  }
}
