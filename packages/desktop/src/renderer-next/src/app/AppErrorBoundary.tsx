import { Component, type ErrorInfo, type ReactNode } from 'react'
import { useShell } from './store'

type ErrorSummary = {
  name: string
  message: string
  stack: string | null
}

type Props = { children: ReactNode }
type State = { error: ErrorSummary | null }

// 渲染错误只保留可展示的摘要，避免把任意抛出值直接当成 React 节点。
function summarize(error: unknown): ErrorSummary {
  if (error instanceof Error) {
    return { name: error.name || 'Error', message: error.message || '没有错误信息', stack: error.stack ?? null }
  }
  return { name: 'Error', message: String(error), stack: null }
}

// P0 兜底：任何面板渲染异常都不应该让整个窗口变成白屏。
// 重新加载会重建整个渲染进程；“回到首页”只重置本边界并打开新聊天草稿，
// 适合由某次交互触发的临时状态错误。
export class AppErrorBoundary extends Component<Props, State> {
  override state: State = { error: null }

  static getDerivedStateFromError(error: unknown): State {
    return { error: summarize(error) }
  }

  override componentDidCatch(error: Error, info: ErrorInfo) {
    // 保留完整堆栈到控制台，界面只显示摘要；不要把敏感数据写进 UI。
    console.error('工作台渲染失败', error, info.componentStack)
  }

  private reload = () => {
    window.location.reload()
  }

  private goHome = () => {
    // 先恢复壳层的起始状态，再清除错误；App 会重新挂载并显示新聊天草稿。
    useShell.getState().openDraft()
    this.setState({ error: null })
  }

  override render() {
    const { error } = this.state
    if (!error) return this.props.children

    return (
      <div className="error-boundary" role="alert" aria-labelledby="error-boundary-title">
        <section className="error-boundary-card">
          <span className="error-boundary-mark" aria-hidden="true">
            !
          </span>
          <h1 id="error-boundary-title">界面遇到问题</h1>
          <p>当前页面没能完成渲染。可以重新加载窗口，或回到首页继续使用其他功能。</p>
          <pre className="error-boundary-summary" aria-label="错误摘要">
            {error.name}: {error.message}
          </pre>
          <div className="error-boundary-actions">
            <button type="button" className="btn primary" onClick={this.reload} autoFocus>
              重新加载
            </button>
            <button type="button" className="btn" onClick={this.goHome}>
              回到首页
            </button>
          </div>
          {error.stack ? (
            <details className="error-boundary-details">
              <summary>技术细节</summary>
              <pre>{error.stack}</pre>
            </details>
          ) : null}
        </section>
      </div>
    )
  }
}
