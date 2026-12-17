import { describe, expect, it } from 'vitest'
import { reusableDraftChat, reusableEmptyChat, reusedChatOptionChanges, type ReusableChat, type ReusableDraftChat } from './start-new-chat'

const project = 'E:\\代码\\任达\\最新代码\\LeanMES_8_5_KPRD'
const other = 'E:\\代码\\Orca\\Workbench'

function chat(patch: Partial<ReusableDraftChat> = {}): ReusableDraftChat {
  return {
    title: '新会话',
    projectPaths: [project],
    lastTurn: null,
    archivedAt: null,
    chat: null,
    agent: 'claude',
    modelProvider: null,
    chatOptions: { permissionMode: 'ask', model: null, effort: null },
    starting: false,
    ...patch
  }
}

describe('reusableEmptyChat', () => {
  it('finds the empty chat of the project, including the one already on screen', () => {
    const active = chat()
    expect(reusableEmptyChat([active], project)).toBe(active)
  })

  it('leaves chats of other projects, chats with a turn, archived ones and running ones alone', () => {
    expect(reusableEmptyChat([chat({ projectPaths: [other] })], project)).toBeUndefined()
    expect(reusableEmptyChat([chat({ lastTurn: { stageId: 's', id: 't', state: 'completed' } })], project)).toBeUndefined()
    expect(reusableEmptyChat([chat({ archivedAt: 1 })], project)).toBeUndefined()
    expect(reusableEmptyChat([chat({ chat: { turn: 'running' } })], project)).toBeUndefined()
  })

  it('matches a worktree by the project it is listed under', () => {
    const grouped = chat({ projectPaths: ['E:\\worktrees\\chat\\LeanMES_8_5_KPRD'], projectGroupPath: project })
    expect(reusableEmptyChat([grouped], project)).toBe(grouped)
  })
})

describe('reusedChatOptionChanges', () => {
  it('syncs a reused empty chat to the remembered model and effort', () => {
    const stale = chat({ chatOptions: { permissionMode: 'bypass', model: 'sonnet', effort: null } })
    expect(reusedChatOptionChanges(stale, 'claude', null, { model: 'opus', effort: 'xhigh' })).toEqual({
      model: 'opus',
      effort: 'xhigh'
    })
  })

  it('leaves a chat that already matches alone', () => {
    const current = chat({ chatOptions: { permissionMode: 'bypass', model: 'opus', effort: 'xhigh' } })
    expect(reusedChatOptionChanges(current, 'claude', null, { model: 'opus', effort: 'xhigh' })).toEqual({})
  })

  it('changes only the effort when the model is already the same', () => {
    const stale = chat({ chatOptions: { permissionMode: 'bypass', model: 'opus', effort: null } })
    expect(reusedChatOptionChanges(stale, 'claude', null, { model: 'opus', effort: 'xhigh' })).toEqual({
      effort: 'xhigh'
    })
  })

  it('does not copy a route-specific choice onto another agent, provider or empty defaults', () => {
    const otherAgent = chat({ agent: 'codex', chatOptions: { permissionMode: 'ask', model: 'opus', effort: null } })
    expect(reusedChatOptionChanges(otherAgent, 'claude', null, { model: 'opus', effort: 'xhigh' })).toEqual({})
    const providerChat = chat({ modelProvider: 'gateway', chatOptions: { permissionMode: 'ask', model: 'sonnet', effort: null } })
    expect(reusedChatOptionChanges(providerChat, 'claude', null, { model: 'opus', effort: 'xhigh' })).toEqual({})
    const stale = chat({ chatOptions: { permissionMode: 'ask', model: 'sonnet', effort: 'high' } })
    expect(reusedChatOptionChanges(stale, 'claude', null, { model: '', effort: '' })).toEqual({})
  })
})

describe('reusableDraftChat', () => {
  const target = {
    project,
    agent: 'claude' as const,
    model: null,
    effort: null,
    permissionMode: 'ask',
    provider: null
  }

  it('reuses an empty new chat only when the launch options still match', () => {
    const existing = chat()
    expect(reusableDraftChat([existing], target)).toBe(existing)
  })

  it('does not reuse a chat from another agent, provider, model or permission mode', () => {
    expect(reusableDraftChat([chat({ agent: 'codex' })], target)).toBeUndefined()
    expect(reusableDraftChat([chat({ modelProvider: 'gateway' })], target)).toBeUndefined()
    expect(reusableDraftChat([chat({ chatOptions: { permissionMode: 'ask', model: 'sonnet', effort: null } })], target)).toBeUndefined()
    expect(reusableDraftChat([chat({ chatOptions: { permissionMode: 'plan', model: null, effort: null } })], target)).toBeUndefined()
  })

  it('leaves chats with a turn, running work, another project or a deleted/archived state alone', () => {
    expect(reusableDraftChat([chat({ lastTurn: { stageId: 's', id: 't', state: 'completed' } })], target)).toBeUndefined()
    expect(reusableDraftChat([chat({ chat: { turn: 'running' } })], target)).toBeUndefined()
    expect(reusableDraftChat([chat({ starting: true })], target)).toBeUndefined()
    expect(reusableDraftChat([chat({ projectPaths: [other] })], target)).toBeUndefined()
    expect(reusableDraftChat([chat({ archivedAt: 1 })], target)).toBeUndefined()
  })
})
