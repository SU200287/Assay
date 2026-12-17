import type { Terminal as Xterm } from '@xterm/xterm'
import { pastedCommand } from './terminal-commands'

// 面板里已经 attach 完成的 xterm，按 session 登记。代码块运行、保存命令和“引用到对话”
// 都通过这里操作当前屏幕上的终端，而不是再开一个只跑一条命令的有限终端。
const terminals = new Map<string, Xterm>()

export function registerTerminal(sessionId: string, term: Xterm): void {
  terminals.set(sessionId, term)
}

export function unregisterTerminal(sessionId: string, term: Xterm): void {
  if (terminals.get(sessionId) === term) terminals.delete(sessionId)
}

export function terminalOf(sessionId: string): Xterm | null {
  return terminals.get(sessionId) ?? null
}

export function terminalSelection(sessionId: string): string {
  return terminals.get(sessionId)?.getSelection() ?? ''
}

/**
 * 把命令像粘贴一样送进终端。run=false 时只留在提示符，不按 Enter；
 * 多行命令在没有 bracketed paste 的 shell 里会拼成一行，避免后一行被当上一行的 stdin。
 */
export function typeIntoTerminal(sessionId: string, command: string, run: boolean): boolean {
  const term = terminals.get(sessionId)
  if (!term) return false
  term.paste(pastedCommand(command, term.modes.bracketedPasteMode))
  if (run) term.input('\r')
  term.focus()
  return true
}

/** 面板可能刚从懒加载出现，等 xterm attach 完成再输入；超时返回 null。 */
export async function waitForTerminal(
  sessionId: string,
  timeoutMs = 4_000
): Promise<Xterm | null> {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    const term = terminals.get(sessionId)
    if (term) return term
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  return null
}
