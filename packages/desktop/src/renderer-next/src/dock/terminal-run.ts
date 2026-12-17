import type { RpcConnection, Terminal } from '@antumi/protocol'
import { useShell } from '../app/store'
import { focusTerminal } from './terminal-focus'
import { typeIntoTerminal, waitForTerminal } from './terminal-registry'

// 每个会话保留一个用来运行代码块/保存命令的交互 shell。它不属于某条 Agent 命令，
// 所以 cd、虚拟环境、环境变量能在下一个代码块继续生效。
const scopes = new Map<string, { id: string; sessionId: string }>()
const opening = new Map<string, Promise<Terminal>>()

async function scopeTerminal(
  rpc: RpcConnection,
  key: string,
  cwd: string
): Promise<Terminal> {
  const kept = scopes.get(key)
  if (kept) {
    // 进程可能已经退出或被用户关了；列表是唯一可靠的真值。
    const list = await rpc.call('terminals.list', {})
    const found = list.find(
      (terminal) => terminal.id === kept.id && !terminal.exited && terminal.cwd === cwd
    )
    if (found) return found
    scopes.delete(key)
  }
  const pending = opening.get(key)
  if (pending) return pending
  const task = (async () => {
    const opened = await rpc.call('terminals.open', {
      ...(cwd ? { cwd } : {})
    })
    scopes.set(key, { id: opened.id, sessionId: opened.sessionId })
    return opened
  })()
  opening.set(key, task)
  try {
    return await task
  } finally {
    opening.delete(key)
  }
}

/**
 * 在会话的持久 shell 里运行/粘贴一段代码。
 *
 * 单行命令可以走 sessions.write 兜底；多行和“只插入不执行”必须等 xterm attach 完成，
 * 由 xterm.paste 按 bracketed paste 处理。
 */
export async function runInConversationTerminal({
  rpc,
  conversationId,
  cwd,
  command,
  run = true
}: {
  rpc: RpcConnection
  conversationId: string
  cwd: string
  command: string
  run?: boolean
}): Promise<void> {
  if (!command.trim()) return
  const terminal = await scopeTerminal(rpc, conversationId || cwd, cwd)
  // 先选中/打开终端，面板挂载后 xterm 才会登记到 registry。
  focusTerminal(terminal.id)
  useShell.getState().setDockTab('terminal')
  const view = await waitForTerminal(terminal.sessionId)
  if (view) {
    if (!typeIntoTerminal(terminal.sessionId, command, run)) {
      throw new Error('终端还没有准备好，请再试一次。')
    }
    return
  }
  // 面板还没完成 attach 时，单行“直接运行”可以写到 PTY；多行粘贴不能冒险逐行执行。
  if (run && !command.includes('\n')) {
    await rpc.call('sessions.write', {
      sessionId: terminal.sessionId,
      data: `${command}\r`
    })
    return
  }
  throw new Error('终端还没有准备好，请再试一次。')
}
