// The new-chat screen unmounts while a conversation is open. Its text and choices are kept here so
// coming back to it continues where the user left off, across restarts too.
const KEY = 'assay.newChatDraft'

export type NewChatDraft = {
  text: string
  project: string
  mode: 'chat' | 'task'
  agent: string
  model: string
  effort: string
  permissionMode: string
  // The provider picked for this draft. Empty is the agent's own account; the default-provider
  // preference still seeds it when this draft has never chosen one.
  provider: string
}

export function readNewChatDraft(): Partial<NewChatDraft> {
  try {
    const raw = localStorage.getItem(KEY)
    if (!raw) return {}
    const parsed: unknown = JSON.parse(raw)
    if (typeof parsed !== 'object' || parsed === null) return {}
    const value = (key: keyof NewChatDraft): unknown => (parsed as Record<string, unknown>)[key]
    const text = value('text')
    const project = value('project')
    const mode = value('mode')
    const agent = value('agent')
    const model = value('model')
    const effort = value('effort')
    const permissionMode = value('permissionMode')
    const provider = value('provider')
    return {
      ...(typeof text === 'string' ? { text } : {}),
      ...(typeof project === 'string' ? { project } : {}),
      ...(mode === 'chat' || mode === 'task' ? { mode } : {}),
      ...(typeof agent === 'string' ? { agent } : {}),
      ...(typeof model === 'string' ? { model } : {}),
      ...(typeof effort === 'string' ? { effort } : {}),
      ...(typeof permissionMode === 'string' ? { permissionMode } : {}),
      ...(typeof provider === 'string' ? { provider } : {})
    }
  } catch {
    // Unreadable storage or a stale shape only costs the draft, never the screen.
    return {}
  }
}

export function writeNewChatDraft(draft: NewChatDraft): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(draft))
  } catch {
    // A full or read-only store is not an error the user needs to act on.
  }
}
