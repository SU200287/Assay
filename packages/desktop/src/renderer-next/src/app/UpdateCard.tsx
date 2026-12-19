import { Icon } from '../ui/Icon'
import { openSettingsAt } from './settings-deeplink'
import {
  downloadUpdate,
  installUpdate,
  revealUpdate,
  skipUpdate,
  formatBytes,
  updateCardKey,
  updateErrorText,
  useUpdate,
  useUpdateCard
} from './update-state'
import './update-card.css'

// 右下角的软件更新卡片：发现更新、手动检查到更新、下载中、下载完成都收在同一处。
export function UpdateCard() {
  const state = useUpdate((s) => s.state)
  const dismissed = useUpdateCard((s) => s.dismissed)
  const key = updateCardKey(state)
  if (!state?.latest || !key || dismissed === key) return null

  const latest = state.latest
  const dismiss = () => useUpdateCard.setState({ dismissed: key })
  const percent = Math.round((state.progress ?? 0) * 100)
  const busy = state.status === 'checking' || state.status === 'downloading' || state.status === 'installing'
  const downloadable = latest.download !== null
  const downloaded = state.downloadedPath
  const title =
    state.status === 'downloading'
      ? `正在下载 v${latest.version}`
      : state.status === 'ready'
        ? `新版本 v${latest.version} 已下载`
        : state.status === 'installing'
          ? `正在安装 v${latest.version}…`
          : state.status === 'error'
            ? `更新 v${latest.version} 失败`
            : `发现新版本 v${latest.version}`
  const errorText = state.status === 'error' && state.error ? updateErrorText(state.error) : null

  return (
    <aside className="update-popup" role="region" aria-label="软件更新">
      <header className="update-popup-head">
        <span className="update-popup-icon" aria-hidden="true">
          <Icon name="down" size={13} />
        </span>
        <div className="update-popup-title">
          <strong>{title}</strong>
          <span>当前版本 v{state.current}</span>
        </div>
        <button type="button" className="update-popup-close" aria-label="关闭更新提示" onClick={dismiss}>
          ×
        </button>
      </header>
      {state.status === 'downloading' ? (
        <div className="update-popup-progress" role="status">
          <progress
            max={100}
            value={state.progress !== null ? percent : undefined}
            aria-label="下载进度"
          />
          <span>
            {state.progress !== null
              ? `${percent}% · ${formatBytes(state.downloadedBytes)}`
              : formatBytes(state.downloadedBytes)}
          </span>
        </div>
      ) : null}
      {errorText ? <p className="update-popup-error">{errorText}</p> : null}
      {downloaded ? (
        <div className="update-popup-file">
          <span>下载路径</span>
          <button type="button" className="update-popup-path" title="在资源管理器中显示" onClick={revealUpdate}>
            {downloaded}
          </button>
        </div>
      ) : null}
      {state.status === 'ready' && state.automatic && state.canInstall ? (
        <p className="update-popup-hint">下次启动时会自动安装；也可以现在安装并重启。</p>
      ) : null}
      {state.status === 'ready' && !state.canInstall ? (
        <p className="update-popup-hint">自动安装不可用，请运行下载的安装包完成更新。</p>
      ) : null}
      <footer className="update-popup-actions">
        {state.status === 'installing' ? (
          <button type="button" className="btn small" disabled>
            正在安装…
          </button>
        ) : state.status === 'ready' ? (
          state.canInstall ? (
            <button type="button" className="btn primary small" onClick={() => installUpdate()}>
              安装并重启
            </button>
          ) : null
        ) : state.status === 'error' && downloaded && state.canInstall ? (
          <button type="button" className="btn primary small" onClick={() => installUpdate()}>
            重试安装
          </button>
        ) : downloadable ? (
          <button type="button" className="btn primary small" disabled={busy} onClick={downloadUpdate}>
            {state.status === 'error'
              ? '重试下载'
              : state.status === 'downloading'
                ? '下载中…'
                : state.status === 'checking'
                  ? '检查中…'
                  : '下载更新'}
          </button>
        ) : state.status !== 'downloading' ? (
          <a className="btn primary small" href={latest.page} target="_blank" rel="noreferrer">
            打开发布页
          </a>
        ) : null}
        <button
          type="button"
          className="btn ghost small"
          onClick={() => openSettingsAt({ section: 'general', anchor: 'settings-update' })}
        >
          详情
        </button>
        {!busy && state.status !== 'ready' ? (
          <button
            type="button"
            className="btn ghost small"
            onClick={() => {
              skipUpdate(latest.version)
              dismiss()
            }}
          >
            跳过
          </button>
        ) : null}
      </footer>
    </aside>
  )
}
