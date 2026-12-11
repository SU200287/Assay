// 右栏面板按需加载。每个分块只在第一次打开对应页签（或悬停/聚焦预取）时下载，
// 加载期间用固定高度的占位撑住内容区，失败时由错误边界给出重试入口。
// TerminalPanel 卸载时只解除订阅、不关闭进程，因此懒加载不会破坏终端或浏览器的存活状态。
import {
  Component,
  Suspense,
  lazy,
  useCallback,
  useMemo,
  useState,
  type ComponentProps,
  type ComponentType,
  type ReactNode
} from 'react'
import type { AgentPanel } from './AgentPanel'
import type { BrowserPanel } from './BrowserPanel'
import type { PortsPanel } from './PortsPanel'
import type { PullRequestsPanel } from './PullRequestsPanel'
import type { ReviewGuide } from './ReviewGuide'
import type { TaskChain } from './TaskChain'
import type { TerminalPanel } from './TerminalPanel'
import type { DockPanelKind } from './lazy-panel-kinds'

// 所有动态入口集中在这里：预取和 lazy 使用同一份 import()，打包器只会生成一个分块。
const imports = {
  agent: () => import('./AgentPanel'),
  browser: () => import('./BrowserPanel'),
  terminal: () => import('./TerminalPanel'),
  ports: () => import('./PortsPanel'),
  'pull-requests': () => import('./PullRequestsPanel'),
  'review-guide': () => import('./ReviewGuide'),
  'task-chain': () => import('./TaskChain'),
  worktrees: () => import('./WorktreesPanel')
} as const

// 悬停/聚焦页签时提前下载，真正切换时通常已命中模块缓存；预取失败保持安静，
// 打开面板时 lazy 仍会重新请求，错误边界负责显示重试。
export function preloadDockPanels(kinds: readonly DockPanelKind[]): void {
  for (const kind of kinds) {
    void imports[kind]().catch(() => {})
  }
}

function loadAgentPanel() {
  return imports.agent().then((module) => ({ default: module.AgentPanel }))
}

function loadBrowserPanel() {
  return imports.browser().then((module) => ({ default: module.BrowserPanel }))
}

function loadTerminalPanel() {
  return imports.terminal().then((module) => ({ default: module.TerminalPanel }))
}

function loadPortsPanel() {
  return imports.ports().then((module) => ({ default: module.PortsPanel }))
}

function loadPullRequestsPanel() {
  return imports['pull-requests']().then((module) => ({ default: module.PullRequestsPanel }))
}

function loadReviewGuide() {
  return imports['review-guide']().then((module) => ({ default: module.ReviewGuide }))
}

function loadTaskChain() {
  return imports['task-chain']().then((module) => ({ default: module.TaskChain }))
}

function loadWorktreesPanel() {
  return imports.worktrees().then((module) => ({ default: module.WorktreesPanel }))
}

// React.lazy 会把一次失败的分块请求记成永久拒绝，所以重试时必须换一个新的 lazy 组件；
// attempt 递增只重建这一块，不影响页签状态或已加载的其他面板。
function useRetryableLazy<P extends object>(load: () => Promise<{ default: ComponentType<P> }>) {
  const [attempt, setAttempt] = useState(0)
  const Component = useMemo(() => lazy(load), [load, attempt])
  const retry = useCallback(() => setAttempt((value) => value + 1), [])
  return { Component, retry }
}

// 应用在运行期间重新构建后，旧页面仍按旧的哈希地址请求分块，而旧文件已被新构建替换。
// React.lazy 的原地重试只会再次请求同一个已不存在的地址，只有重新加载页面才能拿到新入口。
export function isStaleChunkError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error)
  return /failed to fetch dynamically imported module|error loading dynamically imported module|importing a module script failed|unable to preload css/i.test(
    message
  )
}

// 分块加载失败只毁掉当前面板，其余页签仍可切换；按钮重建 lazy 后原地重试。
// 仅限分块本身缺失（界面已更新）时改为重新加载页面，普通渲染错误仍走重试。
class DockPanelBoundary extends Component<
  { label: string; onRetry: () => void; children: ReactNode },
  { failed: boolean; stale: boolean }
> {
  override state = { failed: false, stale: false }

  static getDerivedStateFromError(error: unknown) {
    return { failed: true, stale: isStaleChunkError(error) }
  }

  override componentDidCatch(error: unknown) {
    console.error(`Dock 面板「${this.props.label}」加载失败`, error)
  }

  private retry = () => {
    this.props.onRetry()
    this.setState({ failed: false, stale: false })
  }

  override render() {
    if (this.state.failed) {
      return (
        <div className="dock-state" data-kind="error" role="alert">
          <span>
            {this.state.stale
              ? `界面已在后台更新，「${this.props.label}」面板需要重新加载。`
              : `${this.props.label}面板加载失败，请重试。`}
          </span>
          <div className="dock-state-action">
            <button
              type="button"
              className="btn small ghost"
              onClick={this.state.stale ? () => window.location.reload() : this.retry}
            >
              {this.state.stale ? '重新加载界面' : '重试'}
            </button>
          </div>
        </div>
      )
    }
    return this.props.children
  }
}

// 固定最小高度 + 骨架行，分块到达前后下方内容不会先塌陷再弹开。
// role=status 让读屏先说一句正在加载，而不是静默停在一个空块上。
function DockPanelFallback({ label }: { label: string }) {
  return (
    <div className="dock-lazy-panel" role="status" aria-busy="true">
      <span className="dock-lazy-note">正在加载{label}…</span>
      <span className="dock-lazy-line" aria-hidden="true" />
      <span className="dock-lazy-line" aria-hidden="true" />
      <span className="dock-lazy-line" aria-hidden="true" />
    </div>
  )
}

type AgentPanelProps = ComponentProps<typeof AgentPanel>
type BrowserPanelProps = ComponentProps<typeof BrowserPanel>
type PortsPanelProps = ComponentProps<typeof PortsPanel>
type PullRequestsPanelProps = ComponentProps<typeof PullRequestsPanel>
type ReviewGuideProps = ComponentProps<typeof ReviewGuide>
type TaskChainProps = ComponentProps<typeof TaskChain>
type TerminalPanelProps = ComponentProps<typeof TerminalPanel>

export function LazyAgentPanel(props: AgentPanelProps) {
  const { Component: Panel, retry } = useRetryableLazy(loadAgentPanel)
  return (
    <DockPanelBoundary label="子执行" onRetry={retry}>
      <Suspense fallback={<DockPanelFallback label="子执行" />}>
        <Panel {...props} />
      </Suspense>
    </DockPanelBoundary>
  )
}

export function LazyBrowserPanel(props: BrowserPanelProps) {
  const { Component: Panel, retry } = useRetryableLazy(loadBrowserPanel)
  return (
    <DockPanelBoundary label="浏览器" onRetry={retry}>
      <Suspense fallback={<DockPanelFallback label="浏览器" />}>
        <Panel {...props} />
      </Suspense>
    </DockPanelBoundary>
  )
}

export function LazyTerminalPanel(props: TerminalPanelProps) {
  const { Component: Panel, retry } = useRetryableLazy(loadTerminalPanel)
  return (
    <DockPanelBoundary label="终端" onRetry={retry}>
      <Suspense fallback={<DockPanelFallback label="终端" />}>
        <Panel {...props} />
      </Suspense>
    </DockPanelBoundary>
  )
}

export function LazyPortsPanel(props: PortsPanelProps) {
  const { Component: Panel, retry } = useRetryableLazy(loadPortsPanel)
  return (
    <DockPanelBoundary label="端口" onRetry={retry}>
      <Suspense fallback={<DockPanelFallback label="端口" />}>
        <Panel {...props} />
      </Suspense>
    </DockPanelBoundary>
  )
}

export function LazyPullRequestsPanel(props: PullRequestsPanelProps) {
  const { Component: Panel, retry } = useRetryableLazy(loadPullRequestsPanel)
  return (
    <DockPanelBoundary label="拉取请求" onRetry={retry}>
      <Suspense fallback={<DockPanelFallback label="拉取请求" />}>
        <Panel {...props} />
      </Suspense>
    </DockPanelBoundary>
  )
}

export function LazyReviewGuide(props: ReviewGuideProps) {
  const { Component: Panel, retry } = useRetryableLazy(loadReviewGuide)
  return (
    <DockPanelBoundary label="导览" onRetry={retry}>
      <Suspense fallback={<DockPanelFallback label="导览" />}>
        <Panel {...props} />
      </Suspense>
    </DockPanelBoundary>
  )
}

export function LazyTaskChain(props: TaskChainProps) {
  const { Component: Panel, retry } = useRetryableLazy(loadTaskChain)
  return (
    <DockPanelBoundary label="任务链" onRetry={retry}>
      <Suspense fallback={<DockPanelFallback label="任务链" />}>
        <Panel {...props} />
      </Suspense>
    </DockPanelBoundary>
  )
}

// WorktreesPanel 不接收参数；单独保留无参包装，避免空 props 的宽泛类型。
export function LazyWorktreesPanel() {
  const { Component: Panel, retry } = useRetryableLazy(loadWorktreesPanel)
  return (
    <DockPanelBoundary label="工作树" onRetry={retry}>
      <Suspense fallback={<DockPanelFallback label="工作树" />}>
        <Panel />
      </Suspense>
    </DockPanelBoundary>
  )
}
