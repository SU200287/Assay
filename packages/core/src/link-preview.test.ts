import { describe, expect, it } from 'vitest'
import { LinkPreviewService, githubTarget, parsePagePreview, publicPreviewAddress } from './link-preview'

const publicResolve = async () => ['93.184.216.34']

function htmlResponse(html: string, init: ResponseInit = {}) {
  return new Response(html, { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' }, ...init })
}

describe('link preview', () => {
  it('recognises GitHub pull request and issue links, and only github.com', () => {
    expect(githubTarget(new URL('https://github.com/stablyai/orca/pull/123/files'))).toEqual({ owner: 'stablyai', repo: 'orca', kind: 'pull', number: 123 })
    expect(githubTarget(new URL('https://www.github.com/acme/app/issues/9'))).toEqual({ owner: 'acme', repo: 'app', kind: 'issue', number: 9 })
    expect(githubTarget(new URL('https://evil.example/github.com/a/b/pull/1'))).toBeNull()
    expect(githubTarget(new URL('http://github.com/a/b/pull/1'))).toBeNull()
  })

  it('blocks loopback and private addresses before fetching', async () => {
    expect(publicPreviewAddress('93.184.216.34')).toBe(true)
    expect(publicPreviewAddress('127.0.0.1')).toBe(false)
    expect(publicPreviewAddress('10.0.0.1')).toBe(false)
    expect(publicPreviewAddress('::1')).toBe(false)
    let fetched = false
    const service = new LinkPreviewService({
      fetch: async () => { fetched = true; return htmlResponse('<title>x</title>') },
      resolve: publicResolve
    })
    await expect(service.preview('http://localhost:8080/admin')).rejects.toThrow(/本机或内网/)
    await expect(service.preview('http://127.0.0.1/admin')).rejects.toThrow(/本机或内网/)
    await expect(service.preview('not a url')).rejects.toThrow()
    expect(fetched).toBe(false)
  })

  it('reads title, site name and description from Open Graph and title tags', () => {
    const html = `<html><head>
      <title>Fallback &amp; Title</title>
      <meta content="OG Title" property="og:title">
      <meta name="description" content="A page about things">
      <meta property="og:site_name" content="Example Docs">
    </head></html>`
    expect(parsePagePreview(html, new URL('https://docs.example.com/a'))).toEqual({
      title: 'OG Title',
      siteName: 'Example Docs',
      description: 'A page about things'
    })
  })

  it('fetches a web page through public addresses, follows a redirect and caches the answer', async () => {
    const calls: string[] = []
    const service = new LinkPreviewService({
      resolve: publicResolve,
      fetch: async (input) => {
        calls.push(String(input))
        if (calls.length === 1) return new Response('', { status: 302, headers: { location: 'https://docs.example.com/next' } })
        return htmlResponse('<title>Docs</title><meta name="description" content="Read me">')
      }
    })
    const first = await service.preview('https://example.com/start')
    expect(first).toEqual({ kind: 'web', url: 'https://example.com/start', title: 'Docs', siteName: 'docs.example.com', description: 'Read me' })
    expect(calls).toEqual(['https://example.com/start', 'https://docs.example.com/next'])
    await service.preview('https://example.com/start')
    expect(calls).toHaveLength(2)
  })

  it('rejects redirects into private networks', async () => {
    const service = new LinkPreviewService({
      resolve: publicResolve,
      fetch: async () => new Response('', { status: 302, headers: { location: 'http://192.168.1.1/admin' } })
    })
    await expect(service.preview('https://example.com/start')).rejects.toThrow(/本机或内网/)
  })

  it('uses GitHub metadata even when web previews are switched off', async () => {
    const service = new LinkPreviewService({
      webEnabled: () => false,
      github: {
        linkPreview: async () => ({
          title: 'Fix it',
          github: { kind: 'pull' as const, number: 7, state: 'open' as const, checks: 'passing' as const, additions: 12, deletions: 3 }
        })
      }
    })
    expect(await service.preview('https://github.com/acme/app/pull/7')).toEqual({
      kind: 'github',
      url: 'https://github.com/acme/app/pull/7',
      title: 'Fix it',
      siteName: 'GitHub',
      description: null,
      github: { kind: 'pull', number: 7, state: 'open', checks: 'passing', additions: 12, deletions: 3 }
    })
  })

  it('does not touch the network for web pages when previews are off', async () => {
    let fetched = false
    const service = new LinkPreviewService({
      webEnabled: () => false,
      resolve: publicResolve,
      fetch: async () => { fetched = true; return htmlResponse('<title>x</title>') }
    })
    expect(await service.preview('https://example.com/')).toEqual({
      kind: 'web', url: 'https://example.com/', title: null, siteName: 'example.com', description: null
    })
    expect(fetched).toBe(false)
  })
})
