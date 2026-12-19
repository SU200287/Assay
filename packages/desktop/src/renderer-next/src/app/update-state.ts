import { useEffect } from 'react'
import { create } from 'zustand'
import { UpdateState } from '../../../shared/app-update'
import { useCore } from '../core/core'

export const RELEASES_PAGE = 'https://github.com/SU200287/Assay/releases'

// 主进程推送的应用更新状态；脱离 Electron 或开发模式下没有 updater 时为 null。
// loaded 区分“还没读到主进程状态”和“主进程没有 updater”，避免设置页一直停在骨架。
export const useUpdate = create<{ state: UpdateState | null; loaded: boolean }>()(() => ({ state: null, loaded: false }))

function accept(value: unknown): void {
  if (value === null || value === undefined) {
    useUpdate.setState({ loaded: true })
    return
  }
  const parsed = UpdateState.safeParse(value)
  if (parsed.success) useUpdate.setState({ state: parsed.data, loaded: true })
}

// 订阅主进程推送并读取一次当前状态，供状态栏与设置页共用同一份数据。
export function useUpdateFeed(): void {
  useEffect(() => {
    const bridge = window.antumi
    if (!bridge?.updateState) return
    const stop = bridge.onUpdate ? bridge.onUpdate(accept) : () => {}
    void bridge.updateState().then(accept, () => useUpdate.setState({ loaded: true }))
    return stop
  }, [])
}

// 右下角更新卡片：按版本和阶段记住被关闭的状态；主动检查更新时重新弹出。
export const useUpdateCard = create<{ dismissed: string | null }>()(() => ({ dismissed: null }))

export function updateCardKey(state: UpdateState | null): string | null {
  if (!state?.latest || !updateOffered(state)) return null
  const active = state.status === 'downloading' || state.status === 'ready' || state.status === 'installing'
  return `${state.latest.version}:${active ? 'active' : 'notice'}`
}

export function checkForUpdate(): void {
  useUpdateCard.setState({ dismissed: null })
  void window.antumi?.checkForUpdate?.().catch(() => {})
}

export function downloadUpdate(): void {
  void window.antumi?.downloadUpdate?.().catch(() => {})
}

export function revealUpdate(): void {
  void window.antumi?.revealUpdate?.().catch(() => {})
}

// Windows 安装前先释放空闲待命会话，减少安装被运行中会话挡住的机会；主进程仍会校验并返回阻塞项。
export function installUpdate(confirmed?: string[]): void {
  void (async () => {
    const rpc = useCore.getState().rpc
    if (rpc && window.antumi?.platform === 'win32') {
      await rpc.call('conversations.releaseIdle', {}).catch(() => {})
    }
    await window.antumi?.installUpdate?.(confirmed)
  })().catch(() => {})
}

export function skipUpdate(version: string | null): void {
  void window.antumi?.skipUpdate?.(version).catch(() => {})
}

export function setUpdatePrerelease(prerelease: boolean): void {
  void window.antumi?.setUpdatePrerelease?.(prerelease).catch(() => {})
}

export async function setUpdateAutomatic(automatic: boolean): Promise<void> {
  if (!window.antumi?.setUpdateAutomatic) throw new Error('unsupported')
  await window.antumi.setUpdateAutomatic(automatic)
}

export async function setUpdateMirror(mirror: string): Promise<void> {
  if (!window.antumi?.setUpdateMirror) throw new Error('unsupported')
  await window.antumi.setUpdateMirror(mirror)
}

// 状态栏与设置页是否要提示：有未跳过的新版本，或更新正在下载/安装。
export function updateOffered(state: UpdateState | null): boolean {
  if (!state?.latest) return false
  if (state.status === 'downloading' || state.status === 'installing') return true
  return state.latest.version !== state.skipped && ['available', 'ready', 'checking', 'error'].includes(state.status)
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(bytes >= 100 * 1024 * 1024 ? 0 : 1)} MB`
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`
  return `${Math.round(bytes)} B`
}

// 下载中的进度文案：总大小已知时给百分比和已下载/总大小，未知时给已下载量。
export function downloadProgressText(state: UpdateState): string {
  const size = state.totalBytes && state.totalBytes > 0
    ? `${formatBytes(state.downloadedBytes)} / ${formatBytes(state.totalBytes)}`
    : formatBytes(state.downloadedBytes)
  if (state.progress !== null) return `正在下载更新 ${Math.round(state.progress * 100)}%（${size}）`
  return `正在下载更新（${size}）`
}

// 主进程返回的错误码转成用户能看懂的说明；未知错误原样展示。
export function updateErrorText(error: string): string {
  if (error.startsWith('net::')) return '连不上更新服务器，请检查网络或代理后重试'
  if (/abort|timed? out/i.test(error)) return '连接更新服务器超时，请检查网络后重试'
  if (error === 'GitHub 404') return '更新源不存在或尚未发布版本（GitHub 404），请确认仓库公开且有 Release'
  if (error === 'GitHub 403' || error === 'GitHub 429') return 'GitHub 接口限流，请稍后再试'
  switch (error) {
    case 'download-failed':
      return '安装包下载失败'
    case 'incomplete':
      return '安装包没有下载完整'
    case 'digest-mismatch':
      return '安装包校验失败，已拒绝运行'
    case 'wrong-app':
    case 'wrong-version':
    case 'no-app-in-dmg':
      return '安装包不是这个版本，已拒绝安装'
    case 'agents-running':
      return '还有会话正在运行，需要先停止'
    case 'core-unresponsive':
    case 'daemon-unresponsive':
    case 'backend-unresponsive':
      return '后台没有按时退出，请重试'
    case 'not-packaged':
      return '开发模式不安装更新'
    case 'not-installed':
    case 'not-a-bundle':
    case 'not-appimage':
    case 'not-writable':
    case 'read-only':
    case 'unsupported':
      return '当前安装方式不支持自动更新，请下载安装包手动安装'
    default:
      return error
  }
}
