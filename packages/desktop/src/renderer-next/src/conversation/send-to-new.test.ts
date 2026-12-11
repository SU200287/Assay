import { describe, expect, it } from 'vitest'
import type { ConversationConfiguration } from '@antumi/protocol'
import { newConversationParams } from './send-to-new'

const configuration: ConversationConfiguration = {
  agent: 'claude',
  projectPaths: ['/repo'],
  modelProvider: 'anthropic',
  profileId: '00000000-0000-4000-8000-000000000001',
  account: 'account-1',
  permissionMode: 'ask',
  model: 'claude-sonnet-5-5',
  effort: 'high'
}

const modern = [
  'chat-options',
  'deferred-conversation-start',
  'deferred-workspace'
]

describe('new conversation from the current one', () => {
  it('copies the agent, project and start configuration', () => {
    expect(newConversationParams(configuration, modern)).toEqual({
      agent: 'claude',
      projectPaths: ['/repo'],
      deferStart: true,
      deferWorkspace: true,
      allowBypass: true,
      permissionMode: 'ask',
      model: 'claude-sonnet-5-5',
      effort: 'high',
      modelProvider: 'anthropic',
      profileId: '00000000-0000-4000-8000-000000000001',
      account: 'account-1'
    })
  })

  it('does not send options an older core cannot take', () => {
    expect(
      newConversationParams(
        { ...configuration, permissionMode: null, model: null, effort: null, profileId: null, account: null, modelProvider: null },
        ['deferred-conversation-start']
      )
    ).toEqual({
      agent: 'claude',
      projectPaths: ['/repo'],
      deferStart: true
    })
  })

  it('drops a permission mode that is no longer in the protocol', () => {
    expect(
      newConversationParams({ ...configuration, permissionMode: 'retired-mode' }, ['chat-options'])
        .permissionMode
    ).toBeUndefined()
  })
})
