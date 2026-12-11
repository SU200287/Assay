// 交付页的内层视图。会话末尾的回合卡通过这些名字请求打开某个证据视图。
export const DELIVERY_VIEWS = ['accept', 'guide', 'chain', 'check', 'pr'] as const
export type DeliveryView = (typeof DELIVERY_VIEWS)[number]

function isDeliveryView(value: string): value is DeliveryView {
  return DELIVERY_VIEWS.some((view) => view === value)
}

// 回合卡用 { view: 'check' } 请求交付页；格式不对或名字未知时忽略，不让旧客户端打开空视图。
export function requestedDeliveryView(value: unknown): DeliveryView | null {
  if (!value || typeof value !== 'object' || !('view' in value)) return null
  const view = value.view
  return typeof view === 'string' && isDeliveryView(view) ? view : null
}

// 提交验收被 core 拒绝时，把稳定 reason 翻译成用户能照做的下一步；
// null 表示没有专门文案，调用方继续显示原始错误。
export function submitErrorMessage(reason: string | null): string | null {
  switch (reason) {
    case 'check-failed':
      return '检查未通过：失败的命令和输出已发给 Agent，任务仍在进行中；修复后可再次提交验收。'
    case 'check-running':
      return '检查正在运行，请等待当前检查结束。'
    case 'no-check':
      return '项目还没有配置检查命令。'
    case 'check-unavailable':
      return '这个 core 没有可运行的项目检查。'
    case 'check-not-started':
      return '任务还没有可检查的 worktree，请先开始执行任务。'
    case 'check-nothing-chosen':
      return '选中的检查已经不在了，请刷新后再试。'
    case 'pull-request-rerun-unsupported':
      return '这些检查不能在 Assay 里重跑，请到托管平台重试。'
    case 'agent-working':
      return 'Agent 还在执行，本轮结束后才能提交验收。'
    case 'not-running':
      return '任务已不在进行中，请刷新后重试。'
    case 'not-chat':
      return '这个任务还没有可提交的会话。'
    case 'squad-busy':
      return '委派工作还在进行，请等待结束后再提交。'
    case 'agent-call-writing':
      return '委派工作还在写入，请等待结束后再提交。'
    case 'project-config-untrusted':
      return '项目的检查命令还没有被信任；请先在设置里确认，再提交验收。'
    case 'project-config-changed':
      return '项目配置已经变化，请重新确认检查命令后再提交验收。'
    default:
      return null
  }
}
