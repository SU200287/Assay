import { create } from 'zustand'
import { questions } from './demo'

export type View = 'thread' | 'dock' | 'accept'
export type DockTab = 'turn' | 'accept' | 'files' | 'git' | 'check' | 'terminal' | 'browser' | 'agents'
export type Theme = 'light' | 'dark' | null
export type Answer = { question: string; answer: string; custom: boolean }

const questionTitle = (key: string): string => questions.find((question) => question.key === key)?.title ?? key

const storedTheme = (): Theme => {
  try {
    const value = localStorage.getItem('wb-theme')
    return value === 'light' || value === 'dark' ? value : null
  } catch {
    return null
  }
}

type ShellState = {
  view: View
  dockTab: DockTab
  activeChatId: string
  draft: boolean
  // The project the new-chat draft sends to. Shared so adding a folder in the sidebar selects it.
  draftProject: string
  theme: Theme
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
  toast: string | null
  setView: (view: View) => void
  setDockTab: (tab: DockTab) => void
  openChat: (id: string) => void
  openDraft: () => void
  setDraftProject: (project: string) => void
  setTheme: (theme: Theme) => void
  toggleTheme: () => void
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
  notify: (message: string) => void
  clearToast: () => void
}

export const useShell = create<ShellState>((set, get) => ({
  view: 'thread',
  dockTab: 'turn',
  activeChatId: 'export',
  draft: false,
  draftProject: '报表服务',
  theme: storedTheme(),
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
  toast: null,

  setView: (view) => set({ view, dockTab: view === 'accept' ? 'accept' : view === 'dock' ? 'files' : 'turn', draft: false }),
  setDockTab: (dockTab) => set({ dockTab, draft: false, view: dockTab === 'accept' ? 'accept' : dockTab === 'files' ? 'dock' : 'thread' }),
  openChat: (activeChatId) => set({ activeChatId, draft: false, view: 'thread', dockTab: 'turn' }),
  openDraft: () => set({ draft: true, view: 'thread', dockTab: 'turn' }),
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
  notify: (toast) => set({ toast }),
  clearToast: () => set({ toast: null })
}))
