import { createHash } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { z } from 'zod'
import { compareVersions, isVersion, type UpdateState } from '../shared/app-update'
import { PRODUCT_NAME } from './app-identity'

// Releases as GitHub's REST API lists them; only what picking one needs.
const Asset = z.object({ name: z.string().regex(/^[^/\\]+$/), browser_download_url: z.string().url(), size: z.number(), digest: z.string().nullish() })
const Release = z.object({
  tag_name: z.string(),
  body: z.string().nullish(),
  html_url: z.string().url(),
  draft: z.boolean(),
  prerelease: z.boolean(),
  assets: z.array(Asset)
})
export type Release = z.infer<typeof Release>
export type ReleaseAsset = z.infer<typeof Asset>

// The repository publishing this app's releases. Its assets must be named <PRODUCT_NAME>-...;
// a release built under another name is never offered for installation.
export const RELEASES_REPO = 'SU200287/Assay'
const NOTES_LIMIT = 20_000
const CHECK_EVERY = 6 * 60 * 60 * 1000
const FIRST_CHECK = 10_000
const RETRY_AFTER = 10 * 60_000
const FEED_TAG = /<link\b[^>]*\bhref="[^"]*\/releases\/tag\/([^"]+)"/g
const CHECKSUM_LINE = /^([0-9a-f]{64})\s+\*?(\S+)$/
// An installer this updater downloaded; nothing else in its folder is ever removed.
const INSTALLER = new RegExp(`^${PRODUCT_NAME.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}-.+\\.(dmg|exe|AppImage|deb)$`)

// Public GitHub release proxies used before falling back to GitHub itself. They only carry the
// traffic; the installer is still verified against the SHA-256 from the release's checksums.
export const DEFAULT_MIRRORS = [
  'https://gh-proxy.com/',
  'https://gh-proxy.org/'
] as const
type Route = { readonly kind: 'direct' } | { readonly kind: 'mirror'; readonly prefix: string }
const REQUEST_TIMEOUT = 15_000
const PROBE_TIMEOUT = 1_500
const PROBE_BYTES = 256 * 1024
const DOWNLOAD_IDLE_TIMEOUT = 30_000

function normalizeMirror(value: string): string {
  const trimmed = value.trim().replace(/\/+$/, '')
  return /^https?:\/\//i.test(trimmed) ? trimmed : ''
}

// Comma- or newline-separated custom mirrors; invalid entries are ignored.
export function parseMirrors(value: string): string[] {
  return value.split(/[\s,]+/).map(normalizeMirror).filter(Boolean)
}

// A mirror is a prefix proxy (https://mirror/ https://github.com/...) or a template with {url}
// for services that take the target as a query parameter.
export function viaMirror(prefix: string, url: string): string {
  const base = normalizeMirror(prefix)
  if (!base) return url
  return base.includes('{url}') ? base.replaceAll('{url}', encodeURIComponent(url)) : `${base}/${url}`
}

function routeKey(route: Route): string {
  return route.kind === 'direct' ? 'direct' : route.prefix
}

function isInterruption(error: unknown): boolean {
  return /abort|timed? out/i.test(error instanceof Error ? error.message : String(error))
}

// Whether a file in the download folder is one of this updater's installers.
export function isOwnInstaller(name: string): boolean {
  return INSTALLER.test(name)
}

// The newest published release above the running version, a pre-release only when the user takes
// them. A skipped version is still found, so the settings page can say it is there.
export function newestRelease(releases: readonly Release[], current: string, prerelease: boolean): Release | null {
  let best: Release | null = null
  for (const release of releases) {
    if (release.draft || (release.prerelease && !prerelease) || !isVersion(release.tag_name)) continue
    if (compareVersions(release.tag_name, current) <= 0) continue
    if (!best || compareVersions(release.tag_name, best.tag_name) > 0) best = release
  }
  return best
}

// How the app came onto a Linux machine: the AppImage replaces itself, a deb is only offered.
export type LinuxPackage = 'AppImage' | 'deb'

// The installer built for this machine: the dmg for this Mac's architecture, the Windows setup,
// on Linux the package the app came as, named with Linux's names for the architecture.
export function installerFor(release: Release, platform: NodeJS.Platform, arch: string, linuxPackage: LinuxPackage = 'AppImage'): ReleaseAsset | null {
  const suffix = platform === 'darwin' ? `-${arch}.dmg`
    : platform === 'win32' ? `-${arch}.exe`
      : platform === 'linux' ? (linuxPackage === 'deb' ? `-${arch === 'x64' ? 'amd64' : arch}.deb` : `-${arch === 'x64' ? 'x86_64' : arch}.AppImage`)
        : null
  // The product prefix is part of the match, not just the suffix: a release that still carries
  // installers from before the rename must not replace this app with the old one.
  const prefix = `${PRODUCT_NAME}-`
  return suffix ? (release.assets.find((asset) => asset.name.startsWith(prefix) && asset.name.endsWith(suffix)) ?? null) : null
}

export function versionOf(release: Release): string {
  return release.tag_name.replace(/^v/, '')
}

// An install refused because the daemon still runs these sessions.
export class InstallBlocked extends Error {
  constructor(readonly blockers: UpdateState['blockers']) {
    super('agents-running')
  }
}

const Preferences = z.object({
  automatic: z.boolean().catch(true),
  prerelease: z.boolean().catch(false),
  skipped: z.string().nullable().catch(null),
  mirror: z.string().catch('')
})
type Preferences = z.infer<typeof Preferences>

export type UpdaterOptions = {
  current: string
  platform: NodeJS.Platform
  arch: string
  linuxPackage?: LinuxPackage
  // GitHub's API, or a stand-in serving the same shape (ANTUMI_UPDATE_API, for trying an update).
  api: string
  // GitHub's site, read when the API refuses; github.com unless a test stands in for it.
  site?: string
  // Built-in mirror prefixes tried before GitHub itself; tests pass none unless testing mirrors.
  mirrors?: readonly string[]
  preferencesFile: string
  downloads: string
  fetch: (url: string, init?: { headers?: Record<string, string>; signal?: AbortSignal }) => Promise<Response>
  // Why the app cannot replace itself here, or null when it can.
  installBlocked: () => Promise<string | null>
  // Puts the app from the downloaded installer in place of this one and restarts into it.
  install: (installer: string, version: string, confirmed?: readonly string[]) => Promise<void>
  publish: (state: UpdateState) => void
}

// Downloads updates in the background; applies a verified pending download on the next launch.
export class AppUpdater {
  private state: UpdateState
  private release: Release | null = null
  private timer: ReturnType<typeof setInterval> | null = null
  private firstCheck: ReturnType<typeof setTimeout> | null = null
  private retryTimer: ReturnType<typeof setInterval> | null = null
  private stopped = false
  private automaticRun: Promise<void> | null = null
  private retryAt = 0
  private saving: Promise<void> = Promise.resolve()
  private checking: Promise<void> | null = null
  private installing: Promise<void> | null = null
  private downloaded: string | null = null
  private downloadedAsset: string | null = null
  private manualDownload: Promise<void> | null = null
  private currentRoute: Route | null = null

  constructor(private readonly options: UpdaterOptions) {
    this.state = { current: options.current, status: 'idle', latest: null, canInstall: false, progress: null, downloadedBytes: 0, totalBytes: null, downloadedPath: null, error: null, blockers: [], checkedAt: null, prerelease: false, skipped: null, automatic: true, mirror: '' }
  }

  // True when installation took over startup and will relaunch the application.
  async start(): Promise<boolean> {
    this.stopped = false
    const preferences = await this.preferences()
    if (this.stopped) return false
    this.set(preferences)
    await this.restorePending()
    if (this.state.status === 'ready' && this.canDownloadAutomatically()) {
      await this.install()
      if (this.current().status === 'installing') return true
    }
    if (this.stopped) return false
    this.firstCheck = setTimeout(() => void this.check(), FIRST_CHECK)
    this.firstCheck.unref?.()
    this.retryTimer = setInterval(() => void this.runAutomatic(), RETRY_AFTER)
    this.retryTimer.unref?.()
    this.timer = setInterval(() => void this.check(), CHECK_EVERY)
    this.timer.unref?.()
    return false
  }

  stop(): void {
    this.stopped = true
    if (this.firstCheck) clearTimeout(this.firstCheck)
    if (this.retryTimer) clearInterval(this.retryTimer)
    this.firstCheck = null
    this.retryTimer = null
    if (this.timer) clearInterval(this.timer)
    this.timer = null
  }

  current(): UpdateState {
    return this.state
  }

  check(): Promise<void> {
    if (this.automaticRun) return this.automaticRun
    if (this.busy()) return Promise.resolve()
    this.checking ??= this.fetchNewest().then(() => this.runAutomatic()).finally(() => { this.checking = null })
    return this.checking
  }

  async setPrerelease(prerelease: boolean): Promise<void> {
    await this.savePreferences({ prerelease })
    this.set({ prerelease })
    await this.check()
  }

  async setAutomatic(automatic: boolean): Promise<void> {
    await this.savePreferences({ automatic })
    this.set({ automatic })
    if (automatic) void this.check()
  }

  async skip(version: string | null): Promise<void> {
    await this.savePreferences({ skipped: version })
    this.set({ skipped: version })
  }

  async setMirror(mirror: string): Promise<void> {
    const cleaned = mirror.trim()
    await this.savePreferences({ mirror: cleaned })
    this.set({ mirror: cleaned })
    await this.check()
  }

  // Downloads the current installer on demand, even where this installation cannot apply it.
  downloadCurrent(): Promise<void> {
    this.manualDownload ??= this.downloadCurrentNow().finally(() => { this.manualDownload = null })
    return this.manualDownload
  }

  private async downloadCurrentNow(): Promise<void> {
    if (this.automaticRun) await this.automaticRun
    const release = this.release
    const asset = release && installerFor(release, this.options.platform, this.options.arch, this.options.linuxPackage)
    if (!release || !asset || this.busy() || this.state.status === 'checking') return
    try {
      const file = await this.downloadRelease(release, asset)
      this.set({ status: 'ready', progress: null, error: null, blockers: [], downloadedPath: file })
    } catch (error) {
      this.failed(error)
    }
  }

  install(confirmed?: readonly string[]): Promise<void> {
    this.installing ??= this.installNow(confirmed).finally(() => { this.installing = null })
    return this.installing
  }

  private async installNow(confirmed?: readonly string[]): Promise<void> {
    if (this.automaticRun) await this.automaticRun
    const release = this.release
    const asset = release && installerFor(release, this.options.platform, this.options.arch, this.options.linuxPackage)
    if (!release || !asset || this.busy() || this.state.status === 'checking' || !this.state.canInstall) return
    // A dialog can outlive a check or retry in another window. Its consent covers only the shown sessions.
    if (confirmed && (this.options.platform !== 'win32' || this.state.status !== 'error' || this.state.error !== 'agents-running'
      || !this.hasDownload(asset) || !confirmed.length || confirmed.length !== this.state.blockers.length
      || this.state.blockers.some((b) => !confirmed.includes(b.sessionId)))) return
    try {
      const file = await this.downloadRelease(release, asset)
      this.set({ status: 'installing', progress: null, error: null, blockers: [], downloadedPath: file })
      await this.options.install(file, versionOf(release), confirmed)
    } catch (error) {
      this.failed(error)
    }
  }

  private canDownloadAutomatically(): boolean {
    const release = this.release
    const asset = release && installerFor(release, this.options.platform, this.options.arch, this.options.linuxPackage)
    return !this.stopped && this.state.automatic && this.state.canInstall
      && Boolean(release && versionOf(release) !== this.state.skipped && (!release.prerelease || this.state.prerelease))
      && Boolean(asset?.digest?.match(/^sha256:[0-9a-f]{64}$/))
  }

  private runAutomatic(): Promise<void> {
    if (this.automaticRun) return this.automaticRun
    const release = this.release
    const asset = release && installerFor(release, this.options.platform, this.options.arch, this.options.linuxPackage)
    if (!release || !asset || !this.canDownloadAutomatically() || this.hasDownload(asset) || this.busy()
      || this.state.status === 'checking' || Date.now() < this.retryAt) return Promise.resolve()
    this.automaticRun = this.downloadRelease(release, asset).then(() => {
      this.set({ status: 'ready', progress: null, error: null, blockers: [] })
    }).catch((error: unknown) => {
      this.retryAt = Date.now() + RETRY_AFTER
      this.failed(error)
    }).finally(() => { this.automaticRun = null })
    return this.automaticRun
  }

  private async downloadRelease(release: Release, asset: ReleaseAsset): Promise<string> {
    const file = join(this.options.downloads, asset.name)
    if (!this.hasDownload(asset)) {
      this.set({ status: 'downloading', progress: 0, downloadedBytes: 0, totalBytes: null, error: null, blockers: [], downloadedPath: null })
      await this.download(asset, file)
      // A complete, verified installer survives quitting; partial files are never marked pending.
      if (asset.digest?.match(/^sha256:[0-9a-f]{64}$/)) {
        const temporary = `${this.pendingFile}.tmp`
        await writeFile(temporary, JSON.stringify(release))
        await rename(temporary, this.pendingFile)
        await this.removeSuperseded(asset.name)
      }
      this.downloaded = file
      this.downloadedAsset = JSON.stringify(asset)
      this.set({ downloadedPath: file })
    }
    return file
  }

  // An installer downloaded for a version a newer one replaced before it was installed: only the
  // pending one is ever installed or cleared once applied, so the rest would stay for good.
  private async removeSuperseded(pending: string): Promise<void> {
    const names = await readdir(this.options.downloads).catch(() => [])
    for (const name of names) {
      if (name !== pending && isOwnInstaller(name)) await rm(join(this.options.downloads, name), { force: true }).catch(() => {})
    }
  }

  private get pendingFile(): string {
    return join(this.options.downloads, 'pending.json')
  }

  private async restorePending(): Promise<void> {
    const text = await readFile(this.pendingFile, 'utf8').catch(() => null)
    if (!text) return
    try {
      const release = Release.parse(JSON.parse(text))
      if (!isVersion(release.tag_name) || compareVersions(release.tag_name, this.options.current) <= 0) {
        await rm(this.pendingFile, { force: true })
        const applied = installerFor(release, this.options.platform, this.options.arch, this.options.linuxPackage)
        if (applied) await rm(join(this.options.downloads, applied.name), { force: true })
        return
      }
      const asset = installerFor(release, this.options.platform, this.options.arch, this.options.linuxPackage)
      if (!asset?.digest?.match(/^sha256:[0-9a-f]{64}$/) || release.draft || (release.prerelease && !this.state.prerelease)) return
      this.offer(release, asset, await this.options.installBlocked() === null)
      const file = join(this.options.downloads, asset.name)
      const hash = createHash('sha256')
      let size = 0
      try {
        for await (const chunk of createReadStream(file)) { hash.update(chunk); size += chunk.length }
      } catch { throw new Error('download-failed') }
      if (asset.size > 0 && size !== asset.size) throw new Error('incomplete')
      if (`sha256:${hash.digest('hex')}` !== asset.digest) throw new Error('digest-mismatch')
      this.downloaded = file
      this.downloadedAsset = JSON.stringify(asset)
      this.set({ status: 'ready', downloadedPath: file })
    } catch (error) {
      await rm(this.pendingFile, { force: true }).catch(() => {})
      if (this.release) this.failed(error)
    }
  }

  private failed(error: unknown): void {
    this.set({
      status: 'error',
      progress: null,
      downloadedBytes: 0,
      totalBytes: null,
      error: error instanceof Error ? error.message : String(error),
      blockers: error instanceof InstallBlocked ? error.blockers : [],
      downloadedPath: this.downloaded
    })
  }

  private hasDownload(asset: ReleaseAsset): boolean {
    return this.downloaded === join(this.options.downloads, asset.name) && this.downloadedAsset === JSON.stringify(asset)
  }

  private busy(): boolean {
    return this.state.status === 'downloading' || this.state.status === 'installing'
  }

  private offer(release: Release, asset: ReleaseAsset | null, canInstall: boolean): void {
    this.release = release
    this.set({
      status: asset && this.hasDownload(asset) ? 'ready' : 'available',
      canInstall,
      progress: null,
      downloadedBytes: 0,
      totalBytes: null,
      downloadedPath: asset && this.hasDownload(asset) ? join(this.options.downloads, asset.name) : null,
      latest: { version: versionOf(release), notes: (release.body ?? '').slice(0, NOTES_LIMIT), page: release.html_url, download: asset ? this.assetUrl(asset) : null }
    })
  }

  private assetUrl(asset: ReleaseAsset): string {
    const route = this.currentRoute ?? this.routeList()[0]
    return route?.kind === 'mirror' ? viaMirror(route.prefix, asset.browser_download_url) : asset.browser_download_url
  }

  private async fetchNewest(): Promise<void> {
    this.set({ status: 'checking', error: null })
    try {
      const { releases, feed, route } = await this.releases()
      this.rememberRoute(route)
      const newest = newestRelease(releases, this.options.current, this.state.prerelease)
      const release = newest && feed ? await this.withChecksums(newest) : newest
      if (release) {
        const asset = installerFor(release, this.options.platform, this.options.arch, this.options.linuxPackage)
        this.offer(release, asset, asset !== null && await this.options.installBlocked() === null)
        this.set({ checkedAt: Date.now() })
      } else {
        this.release = null
        this.set({ status: 'none', latest: null, canInstall: false, checkedAt: Date.now() })
      }
    } catch (error) {
      // A verified pending installer remains usable even when the network is unavailable.
      const asset = this.release && installerFor(this.release, this.options.platform, this.options.arch, this.options.linuxPackage)
      const downloaded = asset && this.hasDownload(asset)
      this.set({
        status: downloaded ? 'ready' : this.release ? 'available' : 'error',
        checkedAt: Date.now(),
        error: error instanceof Error ? error.message : String(error),
        downloadedPath: downloaded && asset ? join(this.options.downloads, asset.name) : this.downloaded
      })
    }
  }

  private get site(): string {
    return this.options.site ?? 'https://github.com'
  }

  private get headers(): Record<string, string> {
    return { 'user-agent': `${PRODUCT_NAME}/${this.options.current}` }
  }

  // Bounds a single request until the response headers arrive, so an unreachable host or mirror
  // falls through instead of stalling the check or download.
  private async request(url: string, headers: Record<string, string> = this.headers, signal?: AbortSignal): Promise<Response> {
    const controller = new AbortController()
    const abort = () => controller.abort()
    if (signal) {
      if (signal.aborted) controller.abort()
      else signal.addEventListener('abort', abort, { once: true })
    }
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT)
    timer.unref?.()
    try {
      return await this.options.fetch(url, { headers, signal: controller.signal })
    } finally {
      clearTimeout(timer)
      // The listener stays on the race signal so aborting a losing route also cancels a body
      // that has already received its headers.
    }
  }

  // Custom mirrors first, then built-ins, GitHub itself last; mirrors only carry GitHub URLs.
  private routeList(): Route[] {
    const mirrors = [...new Set([
      ...parseMirrors(this.state.mirror),
      ...(this.options.mirrors ?? []).map(normalizeMirror).filter(Boolean)
    ])]
    const routes: Route[] = mirrors.map((prefix) => ({ kind: 'mirror', prefix }))
    routes.push({ kind: 'direct' })
    return routes
  }

  private rememberRoute(route: Route): void {
    this.currentRoute = route
  }

  // Runs the same attempt over every route at once and takes the first that answers; the rest
  // are aborted. This makes checks, periodic checks and downloads use whichever mirror is fastest.
  private raceRoutes<T>(routes: readonly Route[], attempt: (route: Route, signal: AbortSignal) => Promise<T>): Promise<{ value: T; route: Route }> {
    return new Promise((resolve, reject) => {
      if (routes.length === 0) {
        reject(new Error('mirror-unavailable'))
        return
      }
      const controllers = routes.map(() => new AbortController())
      let settled = false
      let failed = 0
      let reported: unknown = null
      const finish = (action: () => void) => {
        if (settled) return
        settled = true
        for (const controller of controllers) controller.abort()
        action()
      }
      routes.forEach((route, index) => {
        attempt(route, controllers[index]!.signal).then(
          (value) => finish(() => resolve({ value, route })),
          (error) => {
            // Keep a definitive answer (for example 404 or 500) over a sibling mirror timing out.
            if (reported === null || (isInterruption(reported) && !isInterruption(error))) reported = error
            failed += 1
            if (failed === routes.length) finish(() => reject(reported instanceof Error ? reported : new Error(String(reported))))
          }
        )
      })
    })
  }

  // Sample every route in parallel and pick the one with the highest measured throughput, not
  // just the first packet: mirror latency and sustained speed often disagree.
  private async fastestRoute(asset: ReleaseAsset, routes: readonly Route[]): Promise<Route | null> {
    if (routes.length <= 1) return routes[0] ?? null
    const measured = await Promise.all(routes.map(async (route) => {
      try {
        return { route, speed: await this.measureRoute(route, asset) }
      } catch {
        return null
      }
    }))
    let best: { route: Route; speed: number } | null = null
    for (const item of measured) {
      if (item && (!best || item.speed > best.speed)) best = item
    }
    return best?.route ?? null
  }

  private async measureRoute(route: Route, asset: ReleaseAsset): Promise<number> {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), PROBE_TIMEOUT)
    timer.unref?.()
    const started = Date.now()
    let bytes = 0
    try {
      const response = await this.options.fetch(this.routeUrl(route, asset.browser_download_url), {
        headers: { ...this.headers, range: `bytes=0-${PROBE_BYTES - 1}` },
        signal: controller.signal
      })
      if (!response.ok || !response.body) throw new Error('probe-failed')
      const reader = response.body.getReader()
      try {
        while (bytes < PROBE_BYTES) {
          const { done, value } = await reader.read()
          if (done) break
          if (value) bytes += value.byteLength
        }
      } finally {
        await reader.cancel().catch(() => {})
      }
    } catch (error) {
      // A route that stalls after sending some bytes still has a usable throughput sample.
      if (bytes === 0) throw error
    } finally {
      clearTimeout(timer)
    }
    return bytes / Math.max(1, Date.now() - started)
  }

  private routeUrl(route: Route, url: string): string {
    return route.kind === 'mirror' ? viaMirror(route.prefix, url) : url
  }

  // Mirror routes read the site's Atom feed because public proxies usually only carry github.com
  // paths, not api.github.com; direct reads the API for release notes and falls back to the feed.
  private async releases(): Promise<{ releases: Release[]; feed: boolean; route: Route }> {
    const { value, route } = await this.raceRoutes(this.routeList(), (route, signal) =>
      route.kind === 'direct' ? this.directReleases(signal) : this.feedReleases(route.prefix, signal))
    this.rememberRoute(route)
    return { ...value, route }
  }

  private async directReleases(signal?: AbortSignal): Promise<{ releases: Release[]; feed: boolean }> {
    let response: Response
    try {
      response = await this.request(
        `${this.options.api}/repos/${RELEASES_REPO}/releases?per_page=20`,
        { ...this.headers, accept: 'application/vnd.github+json' },
        signal
      )
    } catch (error) {
      // api.github.com can be unreachable while github.com still answers; try its feed once.
      try {
        return await this.feedReleases('', signal)
      } catch {
        throw error
      }
    }
    if (response.ok) {
      const releases = z.array(z.unknown()).parse(await response.json()).flatMap((entry) => {
        const parsed = Release.safeParse(entry)
        return parsed.success ? [parsed.data] : []
      })
      return { releases, feed: false }
    }
    const refused = `GitHub ${response.status}`
    // 403/429: the hourly API allowance is spent (common behind a shared VPN); the Atom feed is
    // not counted against it, so the check goes on there.
    if (response.status !== 403 && response.status !== 429) throw new Error(refused)
    try {
      return await this.feedReleases('', signal)
    } catch {
      throw new Error(refused)
    }
  }

  private async feedReleases(prefix: string, signal?: AbortSignal): Promise<{ releases: Release[]; feed: boolean }> {
    const direct = `${this.site}/${RELEASES_REPO}/releases.atom`
    const feed = await this.request(viaMirror(prefix, direct), this.headers, signal)
    if (!feed.ok) throw new Error(`GitHub ${feed.status}`)
    const xml = await feed.text()
    // A mirror that answers 200 with an HTML landing page is not serving GitHub's feed.
    if (!/<feed\b/.test(xml)) throw new Error('invalid-feed')
    // The feed has neither assets nor a pre-release flag; the release workflow marks a version
    // with a pre-release part as one, and assets come from its checksums once one is picked.
    const tags = [...xml.matchAll(FEED_TAG)].map((match) => decodeURIComponent(match[1] ?? ''))
    return {
      feed: true,
      releases: tags.map((tag) => ({ tag_name: tag, body: '', html_url: `${this.site}/${RELEASES_REPO}/releases/tag/${tag}`, draft: false, prerelease: tag.includes('-'), assets: [] }))
    }
  }

  // A release read from the feed gets the installers its SHA256SUMS lists, each with that digest,
  // so they are verified as the API's would be. Without the file (releases before it, or no way to
  // reach it) it has none: the user is sent to the release page rather than run an unchecked one.
  private async withChecksums(release: Release): Promise<Release> {
    const directBase = `${this.site}/${RELEASES_REPO}/releases/download/${encodeURIComponent(release.tag_name)}`
    let text: string
    let route: Route
    try {
      const winner = await this.raceRoutes(this.routeList(), async (each, signal) => {
        const response = await this.request(viaMirror(each.kind === 'mirror' ? each.prefix : '', `${directBase}/SHA256SUMS`), this.headers, signal)
        if (!response.ok) throw new Error(`GitHub ${response.status}`)
        const body = await response.text()
        if (!body.split(/\r?\n/).some((line) => CHECKSUM_LINE.test(line.trim()))) throw new Error('invalid-checksums')
        return body
      })
      text = winner.value
      route = winner.route
    } catch {
      return release
    }
    this.rememberRoute(route)
    const assets = text.split(/\r?\n/).flatMap((line) => {
      const match = CHECKSUM_LINE.exec(line.trim())
      return match?.[1] && match[2] ? [{ name: match[2], browser_download_url: `${directBase}/${encodeURIComponent(match[2])}`, size: 0, digest: `sha256:${match[1]}` }] : []
    })
    return { ...release, assets }
  }

  private async download(asset: ReleaseAsset, file: string): Promise<void> {
    this.downloaded = null
    this.downloadedAsset = null
    await mkdir(dirname(file), { recursive: true })
    const routes = this.routeList()
    // Race the mirrors for the first bytes of the installer, then download from the fastest one;
    // if it fails part way, the remaining routes are tried in the original order.
    const fastest = await this.fastestRoute(asset, routes)
    const ordered = fastest
      ? [fastest, ...routes.filter((route) => routeKey(route) !== routeKey(fastest))]
      : routes
    let lastError: unknown = new Error('download-failed')
    for (const route of ordered) {
      try {
        await this.downloadVia(route, asset, file)
        this.rememberRoute(route)
        return
      } catch (error) {
        lastError = error
        await rm(file, { force: true }).catch(() => {})
      }
    }
    throw lastError instanceof Error ? lastError : new Error(String(lastError))
  }

  private async downloadVia(route: Route, asset: ReleaseAsset, file: string): Promise<void> {
    await rm(file, { force: true })
    const controller = new AbortController()
    let timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT)
    timer.unref?.()
    // Reset the idle deadline as chunks arrive; a mirror that stops sending aborts so the next
    // route can take over.
    const keepAlive = () => {
      clearTimeout(timer)
      timer = setTimeout(() => controller.abort(), DOWNLOAD_IDLE_TIMEOUT)
      timer.unref?.()
    }
    const hash = createHash('sha256')
    const out = createWriteStream(file)
    let received = 0
    let shown = 0
    let shownBytes = 0
    let lastPublish = 0
    try {
      const response = await this.options.fetch(this.routeUrl(route, asset.browser_download_url), {
        headers: this.headers,
        signal: controller.signal
      })
      if (!response.ok || !response.body) throw new Error('download-failed')
      // Checksum-only releases carry no asset size, so the mirror's Content-Length supplies the
      // total; without it the UI still counts received bytes instead of staying at 0%.
      const headerLength = Number(response.headers.get('content-length'))
      const total = asset.size > 0 ? asset.size : Number.isFinite(headerLength) && headerLength > 0 ? headerLength : 0
      this.set({ progress: total > 0 ? 0 : null, downloadedBytes: 0, totalBytes: total > 0 ? total : null })
      keepAlive()
      const reader = response.body.getReader()
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        keepAlive()
        hash.update(value)
        received += value.byteLength
        if (!out.write(value)) await new Promise((resolve) => out.once('drain', resolve))
        const progress = total > 0 ? Math.min(1, received / total) : null
        const now = Date.now()
        const due = progress !== null ? progress - shown >= 0.005 || now - lastPublish >= 250 : received - shownBytes >= 256 * 1024 || now - lastPublish >= 250
        if (due) {
          if (progress !== null) shown = progress
          shownBytes = received
          lastPublish = now
          this.set({ progress, downloadedBytes: received, totalBytes: total > 0 ? total : null })
        }
      }
      if (received !== shownBytes) this.set({ progress: total > 0 ? 1 : null, downloadedBytes: received, totalBytes: total > 0 ? total : null })
    } finally {
      clearTimeout(timer)
      await new Promise<void>((resolve, reject) => out.end((error?: Error | null) => (error ? reject(error) : resolve())))
    }
    if (asset.size > 0 && received !== asset.size) throw new Error('incomplete')
    const expected = asset.digest?.startsWith('sha256:') ? asset.digest.slice('sha256:'.length) : null
    if (expected && hash.digest('hex') !== expected) throw new Error('digest-mismatch')
  }

  private set(change: Partial<UpdateState>): void {
    this.state = { ...this.state, ...change }
    this.options.publish(this.state)
  }

  private async preferences(): Promise<Preferences> {
    const text = await readFile(this.options.preferencesFile, 'utf8').catch(() => '{}')
    try {
      return Preferences.parse(JSON.parse(text))
    } catch {
      return { automatic: true, prerelease: false, skipped: null, mirror: '' }
    }
  }

  private savePreferences(change: Partial<Preferences>): Promise<void> {
    const save = this.saving.catch(() => {}).then(async () => {
      const next = { ...(await this.preferences()), ...change }
      await mkdir(dirname(this.options.preferencesFile), { recursive: true })
      const temporary = `${this.options.preferencesFile}.tmp`
      await writeFile(temporary, JSON.stringify(next, null, 2))
      await rename(temporary, this.options.preferencesFile)
    })
    this.saving = save
    return save
  }
}
