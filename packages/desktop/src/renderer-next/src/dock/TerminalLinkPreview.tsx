import type { LinkPreview } from '@antumi/protocol'

const LINK_PREVIEW_CACHE_MS = 5 * 60_000
const linkPreviewCache = new Map<string, { data: LinkPreview; at: number }>()

export function cachedLinkPreview(url: string): LinkPreview | null {
  const hit = linkPreviewCache.get(url)
  if (!hit) return null
  if (Date.now() - hit.at > LINK_PREVIEW_CACHE_MS) {
    linkPreviewCache.delete(url)
    return null
  }
  return hit.data
}

export function rememberLinkPreview(url: string, data: LinkPreview): void {
  linkPreviewCache.set(url, { data, at: Date.now() })
  if (linkPreviewCache.size > 100) linkPreviewCache.delete(linkPreviewCache.keys().next().value ?? url)
}

export type TerminalLinkPreviewState = {
  url: string
  x: number
  y: number
  status: 'loading' | 'ready' | 'error'
  data?: LinkPreview
  error?: string
}

const GITHUB_STATE_LABEL: Record<string, string> = {
  open: '开放中',
  merged: '已合并',
  closed: '已关闭'
}
const GITHUB_CHECK_LABEL: Record<string, string> = {
  passing: '检查通过',
  failing: '检查未通过',
  pending: '检查进行中',
  none: '没有检查'
}

/**
 * 终端链路悬停卡片：固定定位在指针附近，可移入卡片滚动并点击重试或打开。
 * 地址与操作始终在卡片中，网络失败只影响卡片内容，不影响终端点击打开链接。
 */
export function TerminalLinkPreviewCard({
  state,
  onEnter,
  onLeave,
  onRetry
}: {
  state: TerminalLinkPreviewState
  onEnter: () => void
  onLeave: () => void
  onRetry: () => void
}) {
  const width = 320
  const left = Math.max(8, Math.min(state.x + 12, window.innerWidth - width - 12))
  const above = state.y + 220 > window.innerHeight
  const top = Math.max(8, above ? state.y - 196 : state.y + 18)
  const data = state.data
  let host = state.url
  try {
    host = new URL(state.url).hostname
  } catch {
    // Keep the raw address if parsing fails.
  }
  const github = data?.github
  return (
    <div
      className="terminal-link-preview"
      style={{ left, top, width }}
      role="dialog"
      aria-label="链接预览"
      onMouseEnter={onEnter}
      onMouseLeave={onLeave}
      onFocus={onEnter}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) onLeave()
      }}
    >
      <div className="terminal-link-preview-head">
        <span className="terminal-link-preview-site">
          {github ? `GitHub · ${github.kind === 'pull' ? 'PR' : 'Issue'} #${github.number}` : (data?.siteName ?? host)}
        </span>
        {github ? (
          <span className={`terminal-link-preview-state ${github.state}`}>
            {github.draft ? '草稿' : (GITHUB_STATE_LABEL[github.state] ?? github.state)}
          </span>
        ) : null}
      </div>
      {state.status === 'loading' ? (
        <p className="terminal-link-preview-loading">正在获取链接预览…</p>
      ) : state.status === 'error' ? (
        <>
          <p className="terminal-link-preview-error" role="alert">{state.error ?? '无法获取预览'}</p>
          <div className="terminal-link-preview-actions">
            <button type="button" className="btn small ghost" onClick={onRetry}>重试</button>
            <button type="button" className="btn small ghost" onClick={() => window.open(state.url, '_blank', 'noopener,noreferrer')}>在浏览器打开</button>
          </div>
        </>
      ) : data ? (
        <>
          {data.title ? <strong className="terminal-link-preview-title">{data.title}</strong> : null}
          {data.description ? <p className="terminal-link-preview-desc">{data.description}</p> : null}
          {github ? (
            <div className="terminal-link-preview-meta">
              {github.checks ? <span>{GITHUB_CHECK_LABEL[github.checks] ?? github.checks}</span> : null}
              {github.additions !== null && github.additions !== undefined ? <span className="add">+{github.additions}</span> : null}
              {github.deletions !== null && github.deletions !== undefined ? <span className="del">−{github.deletions}</span> : null}
              {github.comments !== undefined ? <span>{github.comments} 条评论</span> : null}
            </div>
          ) : null}
          {!data.title && !data.description ? <p className="terminal-link-preview-loading">没有可显示的预览信息</p> : null}
          <div className="terminal-link-preview-foot">
            <span className="terminal-link-preview-url" title={state.url}>{state.url}</span>
            <button type="button" className="link-button" onClick={() => window.open(state.url, '_blank', 'noopener,noreferrer')}>打开</button>
          </div>
        </>
      ) : null}
    </div>
  )
}
