import { useCore } from '../core/core'

// A demo or failed core connection changes what every button does, so it stays visible until fixed.
export function ConnectionNotice() {
  const status = useCore((state) => state.status)
  const error = useCore((state) => state.error)
  const connect = useCore((state) => state.connect)
  if (status === 'connected') return null

  const retry = (
    <button type="button" className="conn-retry" onClick={() => void connect()} disabled={status === 'connecting'}>
      {status === 'connecting' ? '连接中…' : '重试'}
    </button>
  )

  if (status === 'error') {
    return (
      <div className="conn-notice error" role="alert">
        <strong>core 连接失败</strong>
        <span className="conn-detail" title={error ?? undefined}>
          {error ?? '未知错误'}
        </span>
        {retry}
      </div>
    )
  }

  if (status === 'connecting') {
    return (
      <div className="conn-notice" role="status">
        <strong>正在连接 core…</strong>
      </div>
    )
  }

  return (
    <div className="conn-notice demo" role="status">
      <strong>演示模式</strong>
      <span className="conn-detail">未连接 core，当前内容不会保存</span>
      {retry}
    </div>
  )
}
