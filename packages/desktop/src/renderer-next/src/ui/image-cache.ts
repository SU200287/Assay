// Images come from core in chunks and are held as object URLs. A cache keeps a bounded number of
// them alive so scrolling a message list does not read the same image again, while a long chat or
// a stream of browser screenshots cannot grow memory without limit.

export type ImageHandle = {
  // The object URL for the image, or null when it could not be read.
  url: Promise<string | null>
  // Releases the holder's claim. The URL stays alive until the entry is evicted or removed.
  release(): void
}

export type ImageCacheOptions = {
  // How many settled entries may stay cached while nothing holds them.
  maxEntries?: number
  // How many bytes those idle entries may hold together. A single image larger than this is
  // evicted as soon as its last holder releases it.
  maxBytes?: number
  // Injected for tests; the browser's URL functions are the defaults.
  createObjectUrl?: (blob: Blob) => string
  revokeObjectUrl?: (url: string) => void
}

type Entry = {
  url: Promise<string | null>
  // How many components or callers are showing this URL right now.
  refs: number
  // Monotonic access mark; the lowest idle entry is evicted first.
  used: number
  bytes: number
  objectUrl: string | null
  settled: boolean
  // True once the entry left the cache map. Holders keep the URL until they release it.
  detached: boolean
}

export const DEFAULT_MAX_ENTRIES = 40
export const DEFAULT_MAX_BYTES = 64 * 1024 * 1024

export class ImageCache {
  private readonly entries = new Map<string, Entry>()
  private readonly maxEntries: number
  private readonly maxBytes: number
  private readonly createObjectUrl: (blob: Blob) => string
  private readonly revokeObjectUrl: (url: string) => void
  private clock = 0

  constructor(
    private readonly load: (id: string) => Promise<Blob>,
    options: ImageCacheOptions = {}
  ) {
    this.maxEntries = options.maxEntries ?? DEFAULT_MAX_ENTRIES
    this.maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES
    this.createObjectUrl = options.createObjectUrl ?? ((blob) => URL.createObjectURL(blob))
    this.revokeObjectUrl = options.revokeObjectUrl ?? ((url) => URL.revokeObjectURL(url))
  }

  // Concurrent callers for one id share a single load, so a message with both a thumbnail and an
  // open viewer reads its image once.
  acquire(id: string): ImageHandle {
    let entry = this.entries.get(id)
    if (!entry) {
      const created: Entry = {
        url: Promise.resolve(null),
        refs: 0,
        used: 0,
        bytes: 0,
        objectUrl: null,
        settled: false,
        detached: false
      }
      // A failed read is not cached: the next acquire tries again instead of pinning the failure.
      created.url = Promise.resolve()
        .then(() => this.load(id))
        .then((blob) => {
          created.bytes = blob.size
          created.objectUrl = this.createObjectUrl(blob)
          created.settled = true
          // The entry may have been removed while it loaded; the URL still belongs to the
          // holders that acquired it, and is revoked once the last one releases.
          if (created.detached) this.revokeIfIdle(created)
          else this.trim()
          return created.objectUrl
        })
        .catch(() => {
          created.settled = true
          this.forget(id, created)
          return null
        })
      this.entries.set(id, created)
      entry = created
    }

    entry.refs += 1
    entry.used = ++this.clock
    const held = entry
    let released = false
    return {
      url: held.url,
      release: () => {
        if (released) return
        released = true
        held.refs -= 1
        held.used = ++this.clock
        if (held.detached) this.revokeIfIdle(held)
        else this.trim()
      }
    }
  }

  // Removes an entry now. If someone still shows it, the object URL is revoked when they release.
  remove(id: string): void {
    const entry = this.entries.get(id)
    if (entry) this.evict(id, entry)
  }

  // Drops everything, for example when core reconnects and attachment ids may be stale.
  clear(): void {
    for (const [id, entry] of [...this.entries]) this.evict(id, entry)
  }

  get size(): number {
    return this.entries.size
  }

  // Bytes held by entries still in the cache; detached entries are already on their way out.
  get bytes(): number {
    let total = 0
    for (const entry of this.entries.values()) total += entry.bytes
    return total
  }

  private forget(id: string, entry: Entry): void {
    if (this.entries.get(id) === entry) this.entries.delete(id)
    entry.detached = true
    this.revokeIfIdle(entry)
  }

  private evict(id: string, entry: Entry): void {
    if (this.entries.get(id) === entry) this.entries.delete(id)
    entry.detached = true
    this.revokeIfIdle(entry)
  }

  private revokeIfIdle(entry: Entry): void {
    if (entry.refs > 0 || !entry.settled || !entry.objectUrl) return
    const url = entry.objectUrl
    entry.objectUrl = null
    this.revokeObjectUrl(url)
  }

  // Least-recently-used idle entries go first until both caps hold. Entries still shown by a
  // component are never touched, so a cap can be exceeded briefly rather than break an image.
  private trim(): void {
    if (this.entries.size <= this.maxEntries && this.bytes <= this.maxBytes) return
    const idle = [...this.entries]
      .filter(([, entry]) => entry.refs === 0)
      .sort(([, left], [, right]) => left.used - right.used)
    let count = this.entries.size
    let bytes = this.bytes
    for (const [id, entry] of idle) {
      if (count <= this.maxEntries && bytes <= this.maxBytes) break
      this.evict(id, entry)
      count -= 1
      bytes -= entry.bytes
    }
  }
}
