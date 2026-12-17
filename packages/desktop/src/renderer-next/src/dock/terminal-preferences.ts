import { create } from 'zustand'

export type TerminalCursorStyle = 'block' | 'bar' | 'underline'

export type TerminalPreferences = {
  /** 终端字号，px。 */
  fontSize: number
  /** 行高倍数。 */
  lineHeight: number
  cursorStyle: TerminalCursorStyle
  /** 每个终端保留的回滚行数。 */
  scrollback: number
  /** 选中即复制（鼠标松开后复制一次）。 */
  copyOnSelect: boolean
  /** 右键直接粘贴，而不是打开菜单。 */
  rightClickPaste: boolean
  /** 多行文本粘贴前确认。 */
  confirmMultiLinePaste: boolean
}

export const DEFAULT_TERMINAL_PREFERENCES: TerminalPreferences = {
  fontSize: 13,
  lineHeight: 1,
  cursorStyle: 'block',
  scrollback: 4_000,
  copyOnSelect: false,
  rightClickPaste: false,
  confirmMultiLinePaste: true
}

const STORAGE_KEY = 'assay.terminalPreferences'
const CURSOR_STYLES: readonly TerminalCursorStyle[] = ['block', 'bar', 'underline']

function clamp(value: unknown, min: number, max: number, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
  return Math.min(max, Math.max(min, value))
}

/** 读入的旧值或手改的 localStorage 不能把 xterm 弄崩；逐项夹到安全范围。 */
export function normalizeTerminalPreferences(raw: unknown): TerminalPreferences {
  const value = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  const cursorStyle = CURSOR_STYLES.find((style) => style === value.cursorStyle)
  return {
    fontSize: Math.round(clamp(value.fontSize, 10, 24, DEFAULT_TERMINAL_PREFERENCES.fontSize)),
    lineHeight: clamp(value.lineHeight, 1, 2, DEFAULT_TERMINAL_PREFERENCES.lineHeight),
    cursorStyle: cursorStyle ?? DEFAULT_TERMINAL_PREFERENCES.cursorStyle,
    scrollback: Math.round(clamp(value.scrollback, 1_000, 50_000, DEFAULT_TERMINAL_PREFERENCES.scrollback)),
    copyOnSelect:
      typeof value.copyOnSelect === 'boolean'
        ? value.copyOnSelect
        : DEFAULT_TERMINAL_PREFERENCES.copyOnSelect,
    rightClickPaste:
      typeof value.rightClickPaste === 'boolean'
        ? value.rightClickPaste
        : DEFAULT_TERMINAL_PREFERENCES.rightClickPaste,
    confirmMultiLinePaste:
      typeof value.confirmMultiLinePaste === 'boolean'
        ? value.confirmMultiLinePaste
        : DEFAULT_TERMINAL_PREFERENCES.confirmMultiLinePaste
  }
}

function read(): TerminalPreferences {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    return raw ? normalizeTerminalPreferences(JSON.parse(raw)) : DEFAULT_TERMINAL_PREFERENCES
  } catch {
    return DEFAULT_TERMINAL_PREFERENCES
  }
}

type TerminalPreferencesState = {
  preferences: TerminalPreferences
  update: (patch: Partial<TerminalPreferences>) => void
  reset: () => void
}

function persist(preferences: TerminalPreferences): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(preferences))
  } catch {
    // 隐私窗口写不进去时只影响下次启动。
  }
}

export const useTerminalPreferences = create<TerminalPreferencesState>()((set) => ({
  preferences: read(),
  update: (patch) =>
    set((state) => {
      const preferences = normalizeTerminalPreferences({ ...state.preferences, ...patch })
      persist(preferences)
      return { preferences }
    }),
  reset: () =>
    set(() => {
      persist(DEFAULT_TERMINAL_PREFERENCES)
      return { preferences: DEFAULT_TERMINAL_PREFERENCES }
    })
}))
