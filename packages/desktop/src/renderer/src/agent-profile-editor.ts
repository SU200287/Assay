import { create } from 'zustand'
import type { AgentProfile, AgentProfileFields } from '@antumi/protocol'
import type { AgentProfileMarkdownWarning } from './agent-profile-markdown'
import type { AgentProfileTemplate } from './agent-profile-templates'
import { selectSquad, useCore } from './core-store'

// The small state behind "open this agent's editor". Kept out of AgentProfiles.tsx so a menu item
// that only opens the editor does not pull the profile page, squad view and channel panels in.
export type ImportedOrigin = { sourceName: string | null; warnings: readonly AgentProfileMarkdownWarning[] }
export type ProfileEditorSection = 'basics' | 'tools' | 'channels' | 'memory'

export const useProfileEditor = create<{
  editorKey: string
  view: 'list' | 'editor'
  templatesOpen: boolean
  importOpen: boolean
  profile: AgentProfile | null
  seed: AgentProfileFields | null
  template: AgentProfileTemplate | null
  copyFrom: string | null
  imported: ImportedOrigin | null
  section?: ProfileEditorSection
}>(() => ({
  editorKey: crypto.randomUUID(),
  view: 'list',
  templatesOpen: false,
  importOpen: false,
  profile: null,
  seed: null,
  template: null,
  copyFrom: null,
  imported: null
}))

export function openAgentProfile(id: string, section?: ProfileEditorSection): void {
  const profile = useCore.getState().agentProfiles[id]
  if (!profile) return
  selectSquad(null)
  useCore.setState({ agentProfilesTab: 'profiles' })
  useProfileEditor.setState({ editorKey: crypto.randomUUID(), view: 'editor', templatesOpen: false, importOpen: false, profile, seed: null, template: null, copyFrom: null, imported: null, section })
}

export function editAgentProfile(seed: AgentProfileFields): void {
  selectSquad(null)
  useCore.setState({ agentProfilesTab: 'profiles' })
  useProfileEditor.setState({ editorKey: crypto.randomUUID(), view: 'editor', templatesOpen: false, importOpen: false, profile: null, seed, template: null, copyFrom: null, imported: null, section: undefined })
}
