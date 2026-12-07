import type { Conversation } from '@antumi/protocol'
import { useCore } from '../core-store'
import { t } from '../i18n'
import { SessionTerminal } from './SessionTerminal'

// A terminal conversation is the agent's own CLI in a PTY. The conversation row and its project
// are the same as a chat's; only the surface differs.
export function ConversationTerminal({ conversation }: { conversation: Conversation }) {
  const terminal = useCore((state) => state.terminals.find((each) => each.conversationId === conversation.id) ?? null)
  if (!terminal) {
    return <div className="conversation-terminal-empty"><p className="muted">{t('ConversationTerminal.starting')}</p></div>
  }
  return <div className="conversation-terminal"><SessionTerminal sessionId={terminal.sessionId} /></div>
}
