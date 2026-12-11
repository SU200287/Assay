import { StatusBar } from './StatusBar'

// 连接 core 期间的占位：保留侧栏、会话和右栏的轮廓，让用户知道界面正在成形，
// 而不是只看到一行“正在连接”。所有色块都走语义 token，深浅主题自动跟随。
const lineWidths = [64, 42, 78, 56]
const messageWidths = ['92%', '74%', '86%', '61%']

function Lines({ widths }: { widths: Array<number | string> }) {
  return (
    <>
      {widths.map((width, index) => (
        <span
          key={`${width}-${index}`}
          className="skeleton-line skeleton-shimmer"
          style={{ width }}
        />
      ))}
    </>
  )
}

export function AppSkeleton() {
  return (
    <div className="app-skeleton" aria-busy="true">
      <aside className="skeleton-sidebar">
        <div className="skeleton-brand">
          <span className="skeleton-avatar skeleton-shimmer" />
          <span className="skeleton-line skeleton-shimmer" style={{ width: 58 }} />
        </div>
        <span className="skeleton-button skeleton-shimmer" />
        <span className="skeleton-input skeleton-shimmer" />
        <div className="skeleton-section">
          <span className="skeleton-line skeleton-shimmer" style={{ width: '44%' }} />
          <div className="skeleton-group">
            <Lines widths={lineWidths} />
          </div>
        </div>
        <div className="skeleton-section">
          <span className="skeleton-line skeleton-shimmer" style={{ width: '36%' }} />
          <div className="skeleton-group">
            <Lines widths={[70, 52, 64]} />
          </div>
        </div>
      </aside>

      <main className="skeleton-main">
        <div className="skeleton-main-head">
          <span className="skeleton-line skeleton-shimmer" style={{ width: 132 }} />
          <span className="skeleton-pill skeleton-shimmer" />
        </div>
        <div className="skeleton-thread">
          <div className="skeleton-turn">
            <span className="skeleton-line skeleton-shimmer" style={{ width: 96 }} />
            <div className="skeleton-message">
              <Lines widths={messageWidths} />
            </div>
          </div>
          <div className="skeleton-turn">
            <span className="skeleton-line skeleton-shimmer" style={{ width: 74 }} />
            <div className="skeleton-message">
              <Lines widths={['88%', '69%']} />
            </div>
          </div>
        </div>
        <span className="skeleton-composer skeleton-shimmer" />
        <p className="skeleton-caption" role="status">
          <span className="skeleton-spinner" aria-hidden="true" />
          正在连接 core…
        </p>
      </main>

      <aside className="skeleton-dock">
        <div className="skeleton-tabs">
          {[0, 1, 2, 3].map((index) => (
            <span key={index} className="skeleton-tab skeleton-shimmer" />
          ))}
        </div>
        <span className="skeleton-card skeleton-shimmer" />
        <span className="skeleton-card skeleton-shimmer" />
        <div className="skeleton-group">
          <Lines widths={['84%', '66%', '76%']} />
        </div>
      </aside>

      <StatusBar />
    </div>
  )
}
