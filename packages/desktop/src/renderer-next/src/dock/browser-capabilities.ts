import type { BrowserStatus, BrowserTab } from '@antumi/protocol'

// 标注入口为什么不可用。界面据此给出可理解的原因，而不是把按钮一禁了之。
export type BrowserAnnotationBlock = 'no-tab' | 'not-ready' | 'debugging' | 'agent-busy' | 'busy' | 'handoff'
export type BrowserAnnotationGate = { allowed: true } | { allowed: false; reason: BrowserAnnotationBlock }

// 标注会在页面上接管指针与键盘，因此只在页面属于用户、Agent 没有在操作时开启。
// 用户自己持有的标签页仍可标注；handoff 期间 Agent 正在等用户，标注会干扰它的续跑条件。
export function browserAnnotationGate(
  tab: BrowserTab | null,
  options: { status: BrowserStatus | null; capturing: boolean; busy: boolean }
): BrowserAnnotationGate {
  if (!tab) return { allowed: false, reason: 'no-tab' }
  if (options.status?.state !== 'ready') return { allowed: false, reason: 'not-ready' }
  if (tab.debugging) return { allowed: false, reason: 'debugging' }
  if (tab.agentActing) return { allowed: false, reason: 'agent-busy' }
  if (options.capturing || options.busy) return { allowed: false, reason: 'busy' }
  if (tab.handoff && tab.handoff.state !== 'done') return { allowed: false, reason: 'handoff' }
  return { allowed: true }
}

export const browserAnnotationBlockText: Record<BrowserAnnotationBlock, string> = {
  'no-tab': '先打开一个页面再标注',
  'not-ready': '浏览器还没启动',
  debugging: '关闭开发者工具后再标注',
  'agent-busy': 'Agent 正在操作这个页面，等它完成后再标注',
  busy: '当前操作完成后再标注',
  handoff: '先在页面上完成需要你操作的步骤'
}

// 页面归属状态，供面板显示谁在操作；标注期间明确写「Agent 暂停」。
export type BrowserOwnership = 'agent' | 'user' | 'annotation' | 'idle'

export function browserOwnership(tab: BrowserTab | null, annotating: boolean): BrowserOwnership {
  if (annotating) return 'annotation'
  if (!tab) return 'idle'
  if (tab.agentActing) return 'agent'
  if (tab.userDriving || tab.userOwned) return 'user'
  return 'idle'
}

export const browserOwnershipText: Record<BrowserOwnership, string> = {
  agent: 'Agent 正在操作',
  user: '你正在操作这个标签页',
  annotation: '标注中 · Agent 暂停',
  idle: ''
}
