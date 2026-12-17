import { createRoot } from 'react-dom/client'
import { useCore } from '../src/renderer-next/src/core/core'
import { RealThread } from '../src/renderer-next/src/conversation/RealThread'

const id = 'turn-fixture'
const stopCalls: string[] = []
const sends: string[] = []
Object.assign(window, {
  stopCalls,
  sends,
  settle: () => useCore.setState((state) => ({
    conversations: state.conversations.map((item) => ({ ...item, chat: { turn: 'idle' as const } }))
  }))
})
const rpc = {
  features: ['chat-interrupt-recovery', 'chat-interrupt-settle'],
  on: () => () => {},
  async call(method: string, params: { text?: string }) {
    if (method === 'conversations.get') {
      const current = useCore.getState().conversations[0]
      return window.name === 'replaced' ? { ...current, sessionId: 'replacement' } : current
    }
    if (method === 'conversations.send') {
      sends.push(params.text ?? '')
      return {}
    }
    if (method === 'conversations.interrupt' || method === 'conversations.stopInterruptedTurn') {
      stopCalls.push(method)
      return {}
    }
    if (method === 'environments.status') return null
    if (method === 'conversations.chatCatalog') return { models: [] }
    return []
  }
}
const conversation = {
  id,
  agent: 'codex',
  sessionId: 'test-session',
  projectPaths: [],
  workspacePath: '/fixture',
  title: '停止测试',
  chat: { turn: 'running', interruptTurnKey: 'test-turn', turnStartedAt: Date.now() }
}
useCore.setState({
  status: 'connected',
  activeId: id,
  rpc,
  conversations: [conversation],
  itemsByConversation: { [id]: [] }
} as never)
createRoot(document.getElementById('root')!).render(<RealThread />)
