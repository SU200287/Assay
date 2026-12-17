import type { ITheme } from '@xterm/xterm'

type AnsiPalette = Pick<
  ITheme,
  | 'black'
  | 'red'
  | 'green'
  | 'yellow'
  | 'blue'
  | 'magenta'
  | 'cyan'
  | 'white'
  | 'brightBlack'
  | 'brightRed'
  | 'brightGreen'
  | 'brightYellow'
  | 'brightBlue'
  | 'brightMagenta'
  | 'brightCyan'
  | 'brightWhite'
>

// 与旧壳 terminal-theme.ts 同一套 ANSI 色，贴近新壳的中性冷灰画布。
const DARK_ANSI: AnsiPalette = {
  black: '#4a4843',
  red: '#ef6b62',
  green: '#6bbf7a',
  yellow: '#e0b44c',
  blue: '#6ea3f5',
  magenta: '#c690e8',
  cyan: '#5cc4c4',
  white: '#d6d4cc',
  // CLIs print secondary text in bright black, so it must stay readable.
  brightBlack: '#8a8679',
  brightRed: '#ff8a80',
  brightGreen: '#8fd99b',
  brightYellow: '#f2cd6d',
  brightBlue: '#93bbff',
  brightMagenta: '#dcb0f5',
  brightCyan: '#82dcdc',
  brightWhite: '#f5f4ef'
}

// Darker hues that stay readable on the light terminal surface.
const LIGHT_ANSI: AnsiPalette = {
  black: '#1f1e1b',
  red: '#b3261e',
  green: '#2f7a3f',
  yellow: '#8a6a00',
  blue: '#2f5fc4',
  magenta: '#8a3fb3',
  cyan: '#1c7a7a',
  white: '#6f6b61',
  brightBlack: '#6f6b61',
  brightRed: '#d0433a',
  brightGreen: '#3b8a4f',
  brightYellow: '#a37f00',
  brightBlue: '#3f74de',
  brightMagenta: '#a052cc',
  brightCyan: '#248f8f',
  brightWhite: '#8a8578'
}

function token(name: string, fallback: string): string {
  const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim()
  return value || fallback
}

// xterm 的颜色解析器只认 #hex 和逗号分隔的 rgb()/rgba()；从 accent token 生成兼容的 rgba。
function withAlpha(hex: string, alpha: number): string {
  const match = /^#([\da-f]{6})$/i.exec(hex)
  if (!match) return `rgba(185, 79, 43, ${alpha})`
  const value = Number.parseInt(match[1]!, 16)
  return `rgba(${(value >> 16) & 0xff}, ${(value >> 8) & 0xff}, ${value & 0xff}, ${alpha})`
}

export function isDarkTheme(): boolean {
  const theme = document.documentElement.dataset.theme
  if (theme === 'dark') return true
  if (theme === 'light') return false
  return window.matchMedia('(prefers-color-scheme: dark)').matches
}

export function terminalTheme(): ITheme {
  const background = token('--code-bg', isDarkTheme() ? '#141619' : '#f3f5f7')
  return {
    background,
    foreground: token('--text', '#1b1e22'),
    cursor: token('--accent', '#b94f2b'),
    cursorAccent: background,
    selectionBackground: withAlpha(token('--accent', '#b94f2b'), 0.22),
    ...(isDarkTheme() ? DARK_ANSI : LIGHT_ANSI)
  }
}
