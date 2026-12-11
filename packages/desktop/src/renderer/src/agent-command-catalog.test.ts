import { describe, expect, it } from 'vitest'
import { createRpcClient, RpcRequest, type RpcConnection } from '@antumi/protocol'
import { cachedAgentCommands, loadAgentCommands } from './agent-command-catalog'

function connection() {
  const sent: Array<ReturnType<typeof RpcRequest.parse>> = []
  const client = createRpcClient((frame) => sent.push(RpcRequest.parse(JSON.parse(frame))))
  const rpc: RpcConnection = { ...client, features: ['chat-command-discovery'], close() {}, closed: new Promise(() => {}) }
  return { rpc, sent, reply: (index: number, result: unknown) => rpc.receive(JSON.stringify({ jsonrpc: '2.0', id: sent[index]?.id, result })) }
}

describe('commands before a conversation starts', () => {
  it('shares a pending read without creating a conversation or sending a message', async () => {
    const { rpc, sent, reply } = connection()
    const params = { agent: 'codex' as const, projectPaths: ['/work/repo'] }
    const first = loadAgentCommands(rpc, params)
    const second = loadAgentCommands(rpc, { ...params })
    expect(first).toBe(second)
    expect(sent).toHaveLength(1)
    expect(sent[0]).toMatchObject({ method: 'conversations.chatCommands', params })
    const commands = [{ name: 'review', description: '', argumentHint: null, kind: 'skill' }]
    reply(0, commands)
    expect(await first).toEqual(commands)
  })

  it('reads each agent, project and account separately and refreshes when / reopens', async () => {
    const { rpc, sent, reply } = connection()
    const first = loadAgentCommands(rpc, { agent: 'codex', projectPaths: ['/one'] })
    const otherAgent = loadAgentCommands(rpc, { agent: 'claude', projectPaths: ['/one'] })
    const otherProject = loadAgentCommands(rpc, { agent: 'codex', projectPaths: ['/two'] })
    const otherAccount = loadAgentCommands(rpc, { agent: 'codex', projectPaths: ['/one'], account: 'default' })
    expect(sent).toHaveLength(4)
    for (let i = 0; i < 4; i++) reply(i, [])
    await Promise.all([first, otherAgent, otherProject, otherAccount])
    const refreshed = loadAgentCommands(rpc, { agent: 'codex', projectPaths: ['/one'] })
    expect(sent).toHaveLength(5)
    reply(4, [{ name: 'new-skill', description: '', argumentHint: null, kind: 'skill' }])
    expect((await refreshed)?.[0]?.name).toBe('new-skill')
  })

  it('does not reuse a stopped conversation’s read after its account changes', async () => {
    const { rpc, sent, reply } = connection()
    const params = { id: '11111111-1111-4111-8111-111111111111' }
    const first = loadAgentCommands(rpc, params, 'account-one')
    const changed = loadAgentCommands(rpc, params, 'account-two')
    expect(sent).toHaveLength(2)
    reply(1, [])
    reply(0, [])
    await Promise.all([first, changed])
  })

  it('allows retrying a failed read and keeps different core connections separate', async () => {
    const first = connection()
    const second = connection()
    const params = { agent: 'codex' as const, projectPaths: [] }
    const failed = loadAgentCommands(first.rpc, params)
    const other = loadAgentCommands(second.rpc, params)
    first.reply(0, null)
    second.reply(0, [])
    expect(await failed).toBeNull()
    expect(await other).toEqual([])
    const retry = loadAgentCommands(first.rpc, params)
    expect(first.sent).toHaveLength(2)
    first.reply(1, [])
    expect(await retry).toEqual([])
  })

  it('opens another chat on the same choices with the last list while its read runs', async () => {
    const { rpc, sent, reply } = connection()
    const environment = JSON.stringify(['claude', ['/work/repo'], '/work/repo', null, null, null])
    const commands = [{ name: 'init', description: 'Initialize a CLAUDE.md', argumentHint: null }]
    const first = loadAgentCommands(rpc, { id: '11111111-1111-4111-8111-111111111111' }, environment)
    expect(cachedAgentCommands(rpc, { id: '22222222-2222-4222-8222-222222222222' }, environment)).toBeUndefined()
    reply(0, commands)
    expect(await first).toEqual(commands)
    expect(cachedAgentCommands(rpc, { id: '22222222-2222-4222-8222-222222222222' }, environment)).toEqual(commands)

    // Empty and failed reads leave the remembered list alone, and another core starts with none.
    const empty = loadAgentCommands(rpc, { id: '33333333-3333-4333-8333-333333333333' }, environment)
    reply(1, [])
    expect(await empty).toEqual([])
    expect(cachedAgentCommands(rpc, { id: '22222222-2222-4222-8222-222222222222' }, environment)).toEqual(commands)
    expect(cachedAgentCommands(connection().rpc, { id: '22222222-2222-4222-8222-222222222222' }, environment)).toBeUndefined()
    expect(cachedAgentCommands(rpc, { id: '22222222-2222-4222-8222-222222222222' }, JSON.stringify(['codex', [], null, null, null, null]))).toBeUndefined()
    expect(sent).toHaveLength(2)
  })
})
