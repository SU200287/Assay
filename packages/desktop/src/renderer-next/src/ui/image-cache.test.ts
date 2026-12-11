import { describe, expect, it } from 'vitest'
import { ImageCache } from './image-cache'

function blobOf(size: number): Blob {
  return new Blob([new Uint8Array(size)])
}

// Object URLs are faked so the tests can see exactly when a URL is revoked.
function objectUrls() {
  let next = 0
  const revoked: string[] = []
  return {
    revoked,
    create: (blob: Blob) => `blob:${(next += 1)}:${blob.size}`,
    revoke: (url: string) => {
      revoked.push(url)
    }
  }
}

describe('ImageCache', () => {
  it('loads an image once for every holder and reuses it after release', async () => {
    const loads: string[] = []
    const urls = objectUrls()
    const cache = new ImageCache(
      async (id) => {
        loads.push(id)
        return blobOf(4)
      },
      { maxEntries: 10, maxBytes: 1000, createObjectUrl: urls.create, revokeObjectUrl: urls.revoke }
    )

    const first = cache.acquire('a')
    const second = cache.acquire('a')
    expect(await first.url).toBe('blob:1:4')
    expect(await second.url).toBe('blob:1:4')
    expect(loads).toEqual(['a'])

    first.release()
    second.release()
    expect(cache.size).toBe(1)
    expect(urls.revoked).toEqual([])

    const again = cache.acquire('a')
    expect(await again.url).toBe('blob:1:4')
    again.release()
    expect(loads).toEqual(['a'])
  })

  it('evicts the least recently used idle URL when over the entry cap', async () => {
    const urls = objectUrls()
    const cache = new ImageCache(async () => blobOf(2), {
      maxEntries: 2,
      maxBytes: 1000,
      createObjectUrl: urls.create,
      revokeObjectUrl: urls.revoke
    })

    const a = cache.acquire('a')
    const urlA = await a.url
    a.release()
    const b = cache.acquire('b')
    const urlB = await b.url
    b.release()
    expect(cache.size).toBe(2)

    const c = cache.acquire('c')
    await c.url
    c.release()
    expect(cache.size).toBe(2)
    expect(urls.revoked).toEqual([urlA])

    const bAgain = cache.acquire('b')
    expect(await bAgain.url).toBe(urlB)
    bAgain.release()
  })

  it('evicts by bytes as well as by entry count', async () => {
    const urls = objectUrls()
    const cache = new ImageCache(async () => blobOf(6), {
      maxEntries: 10,
      maxBytes: 10,
      createObjectUrl: urls.create,
      revokeObjectUrl: urls.revoke
    })

    const a = cache.acquire('a')
    const urlA = await a.url
    a.release()
    expect(cache.bytes).toBe(6)
    expect(cache.size).toBe(1)

    const b = cache.acquire('b')
    await b.url
    b.release()
    expect(cache.size).toBe(1)
    expect(cache.bytes).toBe(6)
    expect(urls.revoked).toEqual([urlA])
  })

  it('evicts a single image larger than the byte cap as soon as it is idle', async () => {
    const urls = objectUrls()
    const cache = new ImageCache(async () => blobOf(8), {
      maxEntries: 10,
      maxBytes: 4,
      createObjectUrl: urls.create,
      revokeObjectUrl: urls.revoke
    })

    const held = cache.acquire('large')
    const url = await held.url
    expect(cache.bytes).toBe(8)
    held.release()
    expect(cache.size).toBe(0)
    expect(urls.revoked).toEqual([url])
  })

  it('never evicts an entry a component still holds', async () => {
    const urls = objectUrls()
    const cache = new ImageCache(async () => blobOf(1), {
      maxEntries: 1,
      maxBytes: 1000,
      createObjectUrl: urls.create,
      revokeObjectUrl: urls.revoke
    })

    const held = cache.acquire('a')
    const urlA = await held.url
    const idle = cache.acquire('b')
    const urlB = await idle.url
    idle.release()

    // The idle one goes instead of the URL still on screen.
    expect(cache.size).toBe(1)
    expect(urls.revoked).toEqual([urlB])
    const again = cache.acquire('a')
    expect(await again.url).toBe(urlA)
    again.release()
    held.release()
  })

  it('does not cache a failed read, so only that image is retried', async () => {
    let attempts = 0
    const urls = objectUrls()
    const cache = new ImageCache(
      async (id) => {
        attempts += 1
        if (id === 'broken') throw new Error('missing')
        return blobOf(1)
      },
      { maxEntries: 10, maxBytes: 1000, createObjectUrl: urls.create, revokeObjectUrl: urls.revoke }
    )

    const broken = cache.acquire('broken')
    expect(await broken.url).toBeNull()
    broken.release()
    expect(cache.size).toBe(0)

    const retried = cache.acquire('broken')
    expect(await retried.url).toBeNull()
    retried.release()
    expect(attempts).toBe(2)

    const good = cache.acquire('good')
    expect(await good.url).toBe('blob:1:1')
    good.release()
    expect(attempts).toBe(3)
    expect(urls.revoked).toEqual([])
  })

  it('shares one failed load between concurrent holders', async () => {
    let attempts = 0
    const cache = new ImageCache(
      async () => {
        attempts += 1
        throw new Error('offline')
      },
      { createObjectUrl: () => 'blob:unused', revokeObjectUrl: () => {} }
    )

    const first = cache.acquire('a')
    const second = cache.acquire('a')
    expect(await first.url).toBeNull()
    expect(await second.url).toBeNull()
    expect(attempts).toBe(1)
    first.release()
    second.release()
  })

  it('revokes a removed URL now when idle, or after its last holder releases', async () => {
    const urls = objectUrls()
    const cache = new ImageCache(async () => blobOf(1), {
      createObjectUrl: urls.create,
      revokeObjectUrl: urls.revoke
    })

    const held = cache.acquire('a')
    const urlA = await held.url
    cache.remove('a')
    expect(urls.revoked).toEqual([])
    held.release()
    expect(urls.revoked).toEqual([urlA])

    const idle = cache.acquire('b')
    const urlB = await idle.url
    idle.release()
    cache.remove('b')
    expect(urls.revoked).toEqual([urlA, urlB])
    expect(cache.size).toBe(0)
  })

  it('revokes once the last holder releases an image removed while it loaded', async () => {
    const urls = objectUrls()
    let finish: (blob: Blob) => void = () => {}
    const pending = new Promise<Blob>((resolve) => {
      finish = resolve
    })
    const cache = new ImageCache(() => pending, {
      createObjectUrl: urls.create,
      revokeObjectUrl: urls.revoke
    })

    const held = cache.acquire('a')
    cache.remove('a')
    finish(blobOf(3))
    const url = await held.url
    expect(url).toBe('blob:1:3')
    expect(urls.revoked).toEqual([])
    held.release()
    expect(urls.revoked).toEqual([url])
  })

  it('clears idle entries and lets held entries finish before revoking', async () => {
    const urls = objectUrls()
    const cache = new ImageCache(async () => blobOf(1), {
      createObjectUrl: urls.create,
      revokeObjectUrl: urls.revoke
    })

    const held = cache.acquire('a')
    const urlA = await held.url
    const idle = cache.acquire('b')
    const urlB = await idle.url
    idle.release()

    cache.clear()
    expect(cache.size).toBe(0)
    expect(urls.revoked).toEqual([urlB])
    held.release()
    expect(urls.revoked).toEqual([urlB, urlA])
  })

  it('ignores a second release from the same holder', async () => {
    const urls = objectUrls()
    const cache = new ImageCache(async () => blobOf(1), {
      createObjectUrl: urls.create,
      revokeObjectUrl: urls.revoke
    })

    const held = cache.acquire('a')
    await held.url
    held.release()
    held.release()
    cache.remove('a')
    expect(urls.revoked).toHaveLength(1)
  })
})
