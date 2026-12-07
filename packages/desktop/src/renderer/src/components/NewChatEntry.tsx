import { useCore } from '../core-store'
import { t } from '../i18n'
import { newConversation, newConversationInProject } from './ConversationActions'
import { PencilIcon } from './icons'

type NewChatState = {
  section: string
  selectedConversationId: string | null
  conversations: Record<string, { projectGroupPath?: string; projectPaths: readonly string[]; workspacePath: string }>
  selectedId: string | null
  tasks: Record<string, { repos: readonly { path: string }[] }>
}

// The project the new chat starts in. A conversation's group path is the project itself; its
// projectPaths may be empty or point at a worktree, and a scratch conversation has only its
// workspace. A task starts from its source project, not the worktree its agent already works in.
export function newChatProject(s: NewChatState): string | null {
  if (s.section === 'conversations') {
    const conversation = s.selectedConversationId ? s.conversations[s.selectedConversationId] : undefined
    return conversation?.projectGroupPath ?? conversation?.projectPaths[0] ?? conversation?.workspacePath ?? null
  }
  const repo = (s.selectedId ? s.tasks[s.selectedId] : undefined)?.repos[0]
  return repo?.path ?? null
}

// The sidebar's own new-chat row: opens a draft in the project the user is looking at, or lets the
// page pick one when nothing is open. Separate from the project header's ＋ so the two actions
// never share a target.
export function NewChatEntry() {
  const project = useCore(newChatProject)
  return (
    <button
      type="button"
      className="inbox-entry sidebar-new-chat"
      aria-label={t('ConversationList.newConversation')}
      title={t('ConversationList.newConversation')}
      onClick={() => project ? void newConversationInProject(project) : newConversation()}
    >
      <PencilIcon />
      <span className="sidebar-navigation-label">{t('ConversationList.newConversation')}</span>
    </button>
  )
}
