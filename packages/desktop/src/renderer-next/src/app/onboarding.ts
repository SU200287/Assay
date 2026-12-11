// 首次使用引导的纯状态机：分类、步骤顺序、完成条件与前进/跳过规则都在这里，
// UI 只负责读取事实并把按钮接到这些转换上，测试不需要挂载 React。

export type OnboardingStepId = 'agent' | 'project' | 'theme' | 'permissions'
export type OnboardingStatus = 'new' | 'active' | 'complete' | 'skipped'

export type OnboardingStep = {
  readonly id: OnboardingStepId
  readonly title: string
  readonly description: string
}

export const ONBOARDING_STEPS: readonly OnboardingStep[] = [
  {
    id: 'agent',
    title: 'Agent 安装与登录',
    description: '至少一个 Agent 能在本机启动；登录或切换账号在设置里完成。'
  },
  {
    id: 'project',
    title: '添加或导入项目',
    description: '选择一个本地文件夹，或从 Agent 历史导入已有会话。'
  },
  {
    id: 'theme',
    title: '选择主题',
    description: '跟随系统，或固定为浅色、深色。'
  },
  {
    id: 'permissions',
    title: '确认默认权限',
    description: '决定新会话默认如何确认编辑与命令；之后仍可随时修改。'
  }
]

export const ONBOARDING_STORAGE_KEY = 'assay.onboarding'
export const OPEN_ONBOARDING_EVENT = 'assay:open-onboarding'

export type OnboardingState = {
  readonly status: OnboardingStatus
  readonly step: OnboardingStepId
  /** 用户明确点过主题；跟随系统本身是有效选择，所以单独记一次动作。 */
  readonly themeChosen: boolean
  /** 默认权限设置已成功读取过一次；读取失败不应当作完成。 */
  readonly permissionsSeen: boolean
  readonly updatedAt: number
}

export type OnboardingFacts = {
  readonly agentReady: boolean
  readonly agentLoading: boolean
  readonly agentError: string | null
  readonly projectCount: number
  readonly themeChosen: boolean
  readonly permissionsSeen: boolean
}

function isStepId(value: unknown): value is OnboardingStepId {
  return value === 'agent' || value === 'project' || value === 'theme' || value === 'permissions'
}

function isStatus(value: unknown): value is OnboardingStatus {
  return value === 'new' || value === 'active' || value === 'complete' || value === 'skipped'
}

export function createOnboardingState(
  status: OnboardingStatus = 'new',
  now = Date.now()
): OnboardingState {
  return { status, step: 'agent', themeChosen: false, permissionsSeen: false, updatedAt: now }
}

export function parseOnboardingState(raw: string | null | undefined): OnboardingState {
  if (!raw) return createOnboardingState()
  try {
    const parsed: unknown = JSON.parse(raw)
    if (typeof parsed !== 'object' || parsed === null) return createOnboardingState()
    const status = Reflect.get(parsed, 'status')
    const step = Reflect.get(parsed, 'step')
    const updatedAt = Reflect.get(parsed, 'updatedAt')
    return {
      status: isStatus(status) ? status : 'new',
      step: isStepId(step) ? step : 'agent',
      themeChosen: Reflect.get(parsed, 'themeChosen') === true,
      permissionsSeen: Reflect.get(parsed, 'permissionsSeen') === true,
      updatedAt: typeof updatedAt === 'number' && Number.isFinite(updatedAt) ? updatedAt : Date.now()
    }
  } catch {
    return createOnboardingState()
  }
}

export function serializeOnboardingState(state: OnboardingState): string {
  return JSON.stringify(state)
}

// 只有真正首次运行才自动出现：已有会话/项目的用户不被打断，完成或跳过过的也不再冒出。
export function decideFirstRunOnboarding(input: {
  readonly saved: OnboardingState | null
  readonly connected: boolean
  readonly hasWork: boolean
}): OnboardingState | null {
  if (!input.connected) return null
  if (input.saved && input.saved.status !== 'new') {
    return input.saved.status === 'active' ? input.saved : null
  }
  if (input.hasWork) return null
  return createOnboardingState('active')
}

export function isOnboardingStepComplete(
  step: OnboardingStepId,
  state: OnboardingState,
  facts: OnboardingFacts
): boolean {
  switch (step) {
    case 'agent':
      return !facts.agentLoading && facts.agentError === null && facts.agentReady
    case 'project':
      return facts.projectCount > 0
    case 'theme':
      return state.themeChosen || facts.themeChosen
    case 'permissions':
      return state.permissionsSeen || facts.permissionsSeen
  }
}

export type OnboardingProgress = {
  readonly current: OnboardingStepId
  readonly index: number
  readonly completed: Readonly<Record<OnboardingStepId, boolean>>
  readonly doneCount: number
  readonly total: number
}

export function onboardingProgress(
  state: OnboardingState,
  facts: OnboardingFacts
): OnboardingProgress {
  const completed = Object.fromEntries(
    ONBOARDING_STEPS.map((step) => [step.id, isOnboardingStepComplete(step.id, state, facts)])
  ) as Record<OnboardingStepId, boolean>
  return {
    current: state.step,
    index: ONBOARDING_STEPS.findIndex((step) => step.id === state.step),
    completed,
    doneCount: ONBOARDING_STEPS.filter((step) => completed[step.id]).length,
    total: ONBOARDING_STEPS.length
  }
}

function stepIndex(step: OnboardingStepId): number {
  return ONBOARDING_STEPS.findIndex((each) => each.id === step)
}

export function goToOnboardingStep(
  state: OnboardingState,
  step: OnboardingStepId,
  now = Date.now()
): OnboardingState {
  if (state.status !== 'active') return state
  return { ...state, step, updatedAt: now }
}

export function previousOnboardingStep(
  state: OnboardingState,
  now = Date.now()
): OnboardingState {
  if (state.status !== 'active') return state
  const index = stepIndex(state.step)
  const previous = ONBOARDING_STEPS[Math.max(0, index - 1)]
  return previous ? { ...state, step: previous.id, updatedAt: now } : state
}

export type OnboardingAdvance = {
  readonly state: OnboardingState
  /** 当前步骤还没完成；调用方应把按钮留在本步，而不是假装已经前进。 */
  readonly blocked: boolean
}

// 当前步骤完成后跳到下一个未完成步骤；后面的步骤都完成了则整体完成。
// 若用户先跳到后面的步骤，而前面的步骤仍未完成，会回到最前面的未完成项。
export function advanceOnboarding(
  state: OnboardingState,
  facts: OnboardingFacts,
  now = Date.now()
): OnboardingAdvance {
  if (state.status !== 'active') return { state, blocked: false }
  if (!isOnboardingStepComplete(state.step, state, facts)) return { state, blocked: true }
  const current = stepIndex(state.step)
  const after = ONBOARDING_STEPS.slice(current + 1).find(
    (step) => !isOnboardingStepComplete(step.id, state, facts)
  )
  const firstIncomplete = ONBOARDING_STEPS.find(
    (step) => !isOnboardingStepComplete(step.id, state, facts)
  )
  const next = after ?? firstIncomplete
  if (!next) {
    return { state: { ...state, status: 'complete', updatedAt: now }, blocked: false }
  }
  return { state: { ...state, step: next.id, updatedAt: now }, blocked: false }
}

export function markThemeChosen(state: OnboardingState, now = Date.now()): OnboardingState {
  return { ...state, themeChosen: true, updatedAt: now }
}

export function markPermissionsSeen(state: OnboardingState, now = Date.now()): OnboardingState {
  return { ...state, permissionsSeen: true, updatedAt: now }
}

export function skipOnboarding(state: OnboardingState, now = Date.now()): OnboardingState {
  return { ...state, status: 'skipped', updatedAt: now }
}

export function completeOnboarding(state: OnboardingState, now = Date.now()): OnboardingState {
  return { ...state, status: 'complete', updatedAt: now }
}

export function restartOnboarding(now = Date.now()): OnboardingState {
  return createOnboardingState('active', now)
}
