import { create } from 'zustand'
import { questions } from './demo'

export type View = 'thread' | 'dock' | 'accept'
export type DockTab = 'turn' | 'accept' | 'files' | 'git' | 'check' | 'terminal' | 'browser' | 'agents'
export type Theme = 'light' | 'dark' | null
export type Palette = 'terracotta' | 'indigo' | 'nord' | 'paper' | 'catppuccin'
export type Answer = { question: string; answer: string; custom: boolean }

// 通知的语气只影响图标和进度线颜色，不改变调用方传入的文案。
export type ToastTone = 'info' | 'success' | 'error'
// 动作由通知发起，例如“重试”；调用方负责动作本身的副作用。
export type ToastAction = { label: string; run: () => void }
export type ToastOptions = { tone?: ToastTone; action?: ToastAction }
export type ToastMessage = { id: number; message: string; tone: ToastTone; action: ToastAction | null }

const questionTitle = (key: string): string => questions.find((question) => question.key === key)?.title ?? key

const storedTheme = (): Theme => {
  try {
    const value = localStorage.getItem('wb-theme')
    return value === 'light' || value === 'dark' ? value : null
  } catch {
    return null
  }
}

const PALETTES: readonly Palette[] = ['terracotta', 'indigo', 'nord', 'paper', 'catppuccin']

const storedPalette = (): Palette => {
  try {
    const value = localStorage.getItem('wb-palette')
    return PALETTES.find((each) => each === value) ?? 'terracotta'
  } catch {
    return 'terracotta'
  }
}

const storedSidebarCollapsed = (): boolean => {
  try {
    return localStorage.getItem('assay.sidebarCollapsed') === '1'
  } catch {
    return false
  }
}

type ShellState = {
  view: View
  dockTab: DockTab
  activeChatId: string
  draft: boolean
  // Opening the draft as a chat or a task; the task entry uses this.
  draftMode: 'chat' | 'task'
  // The project the new-chat draft sends to. Shared so adding a folder in the sidebar selects it.
  draftProject: string
  theme: Theme
  /** 界面配色：只覆盖颜色与能量光谱令牌，不改布局与字号。 */
  palette: Palette
  /** 侧栏是否收起成 64px 图标轨（宽窗生效，窄窗抽屉仍显示完整内容）。 */
  sidebarCollapsed: boolean
  /** 设置面板是否打开；所有入口共用这一份状态，避免只依赖窗口事件。 */
  settingsOpen: boolean
  // The right panel's width in pixels. App clamps it to the window and remembers the clamped value.
  dockWidth: number
  planApproved: boolean
  nextPlanVisible: boolean
  nextPlanApproved: boolean
  answers: Record<string, Answer>
  custom: Record<string, string>
  askSubmitted: boolean
  askSummary: Answer[]
  acceptedTurn: boolean
  acceptedTask: boolean
  returnOpen: boolean
  returnSent: boolean
  annotationSent: boolean
  committed: boolean
  boardOpen: boolean
  composerSeed: { text: string; nonce: number } | null
  /** 终端等面板把一段文字作为引用放进当前输入框。 */
  composerQuoteSeed: { author: string; text: string; nonce: number } | null
  // 所有待展示的通知；ToastHost 只同时挂载前三条，其余自然排队。
  toasts: ToastMessage[]
  setView: (view: View) => void
  setDockTab: (tab: DockTab) => void
  setBoardOpen: (open: boolean) => void
  insertComposer: (text: string) => void
  insertComposerQuote: (quote: { author: string; text: string }) => void
  openChat: (id: string) => void
  openDraft: (mode?: 'chat' | 'task') => void
  setDraftProject: (project: string) => void
  setTheme: (theme: Theme) => void
  toggleTheme: () => void
  setPalette: (palette: Palette) => void
  setSidebarCollapsed: (collapsed: boolean) => void
  setSettingsOpen: (open: boolean) => void
  setDockWidth: (width: number) => void
  answer: (key: string, value: string) => void
  answerCustom: (key: string, text: string) => void
  submitAsk: () => void
  approveNextPlan: () => void
  acceptTurn: () => void
  acceptTask: () => void
  openReturn: () => void
  closeReturn: () => void
  submitReturn: (reason: string) => void
  sendAnnotation: () => void
  commit: () => void
  stop: () => void
  // 保留原有的 notify(message) 调用；第二个参数仅用于语气和可选动作。
  notify: (message: string, options?: ToastOptions) => void
  dismissToast: (id: number) => void
}

// 通知 id 只在本次会话内保证唯一，React 用它做列表 key 和关闭定位。
let nextToastId = 0

export const useShell = create<ShellState>((set, get) => ({
  view: 'thread',
  dockTab: 'turn',
  activeChatId: 'export',
  draft: false,
  draftMode: 'chat',
  draftProject: '报表服务',
  theme: storedTheme(),
  palette: storedPalette(),
  sidebarCollapsed: storedSidebarCollapsed(),
  settingsOpen: false,
  dockWidth: 600,
  planApproved: true,
  nextPlanVisible: false,
  nextPlanApproved: false,
  answers: {},
  custom: {},
  askSubmitted: false,
  askSummary: [],
  acceptedTurn: false,
  acceptedTask: false,
  returnOpen: false,
  returnSent: false,
  annotationSent: false,
  committed: false,
  boardOpen: false,
  composerSeed: null,
  composerQuoteSeed: null,
  toasts: [],

  setView: (view) => set({ view, dockTab: view === 'accept' ? 'accept' : view === 'dock' ? 'files' : 'turn', draft: false }),
  setDockTab: (dockTab) => set({ dockTab, draft: false, view: dockTab === 'accept' ? 'accept' : dockTab === 'files' ? 'dock' : 'thread' }),
  setBoardOpen: (boardOpen) => set({ boardOpen }),
  insertComposer: (text) => set({ composerSeed: { text, nonce: Date.now() } }),
  insertComposerQuote: (quote) => {
    const text = quote.text.trim()
    if (!text) return
    set({
      composerQuoteSeed: {
        author: quote.author,
        text,
        nonce: Date.now()
      }
    })
  },
  openChat: (activeChatId) => set({ activeChatId, draft: false, view: 'thread', dockTab: 'turn' }),
  openDraft: (draftMode = 'chat') => set({ draft: true, draftMode, view: 'thread', dockTab: 'turn' }),
  setDraftProject: (draftProject) => set({ draftProject }),
  setTheme: (theme) => {
    set({ theme })
    try {
      if (theme) localStorage.setItem('wb-theme', theme)
      else localStorage.removeItem('wb-theme')
    } catch {
      // A private window or a cleared store is fine: the choice just is not remembered.
    }
  },
  toggleTheme: () => {
    const current = get().theme ?? (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')
    get().setTheme(current === 'dark' ? 'light' : 'dark')
  },
  setPalette: (palette) => {
    set({ palette })
    try {
      localStorage.setItem('wb-palette', palette)
    } catch {
      // 私有窗口里无法记住时，只影响下次启动的配色。
    }
  },
  setSettingsOpen: (settingsOpen) => set({ settingsOpen }),
  setSidebarCollapsed: (sidebarCollapsed) => {
    set({ sidebarCollapsed })
    try {
      localStorage.setItem('assay.sidebarCollapsed', sidebarCollapsed ? '1' : '0')
    } catch {
      // 同上，仅影响记忆。
    }
  },
  // App owns the clamping and the stored value; this only takes a width the bridge or the pointer
  // gave it.
  setDockWidth: (dockWidth) => set({ dockWidth }),

  answer: (key, value) => set((state) => {
    const option = questions.find((question) => question.key === key)?.options.find((each) => each.value === value)
    if (!option) return state
    return {
      answers: { ...state.answers, [key]: { question: questionTitle(key), answer: option.label, custom: false } },
      custom: { ...state.custom, [key]: '' }
    }
  }),
  answerCustom: (key, text) => set((state) => {
    const answers = { ...state.answers }
    if (text.trim()) answers[key] = { question: questionTitle(key), answer: text.trim(), custom: true }
    else delete answers[key]
    return { answers, custom: { ...state.custom, [key]: text } }
  }),
  submitAsk: () => {
    const state = get()
    if (Object.keys(state.answers).length < questions.length) {
      state.notify('还有问题没有回答')
      return
    }
    set({ askSubmitted: true, askSummary: Object.values(state.answers), nextPlanVisible: true })
    state.notify('三个回答已一起提交')
  },
  approveNextPlan: () => {
    set({ nextPlanApproved: true })
    get().notify('方案已批准，开始执行')
  },
  acceptTurn: () => {
    set({ acceptedTurn: true })
    get().notify('本轮已接受，证据记录写入 91c4b2')
  },
  acceptTask: () => {
    set({ acceptedTask: true })
    get().notify('任务已接受：HEAD 4c81e0d · 指纹 91c4b2')
  },
  openReturn: () => set({ returnOpen: true }),
  closeReturn: () => set({ returnOpen: false }),
  submitReturn: (reason) => {
    if (!reason.trim()) {
      get().notify('退回需要写明原因')
      return
    }
    set({ returnSent: true, returnOpen: false })
    get().notify('已退回，检查输出与本轮 diff 已附回聊天')
  },
  sendAnnotation: () => {
    set({ annotationSent: true })
    get().notify('批注已作为上下文发回聊天')
  },
  commit: () => {
    set({ committed: true })
    get().notify('已提交到 fix/export-csv（未推送）')
  },
  stop: () => get().notify('已停止本轮；检查输出已保留'),
  notify: (message, options) => set((state) => ({
    toasts: [
      ...state.toasts,
      {
        id: ++nextToastId,
        message,
        tone: options?.tone ?? 'info',
        action: options?.action ?? null
      }
    ]
  })),
  dismissToast: (id) => set((state) => ({ toasts: state.toasts.filter((toast) => toast.id !== id) }))
}))
