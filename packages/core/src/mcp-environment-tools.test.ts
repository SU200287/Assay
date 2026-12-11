import { describe, expect, it } from 'vitest'
import type { AppEnvironment, BrowserNavigation, RpcConnection, RpcMethod, RpcParams } from '@antumi/protocol'
import { environmentToolsOverCore } from './mcp-environment-tools'

const CONV = '8a0b5f7c-5b0e-4e8d-9d1e-0c1c2b3a4d5e'
const env = (patch: Partial<AppEnvironment> = {}): AppEnvironment => ({
  conversationId: CONV,
  projectPath: 'C:/app',
  status: 'running',
  command: 'npm run dev',
  cwd: 'C:/app',
  port: 5173,
  url: 'http://localhost:5173',
  terminalId: '6f2d4c1e-8a3b-4f5d-9c7e-1a2b3c4d5e6f',
  startedAt: 1,
  lastError: null,
  ...patch
})

describe('environment tools over core', () => {
  const calls: Array<{ method: RpcMethod; params: unknown }> = []
  let current: AppEnvironment | null = null
  let navigation: 'done' | 'denied' = 'done'
  let logs = 'ready on 5173'
  let failWith: Error | null = null

  const rpc = {
    call: async (method: RpcMethod, params: RpcParams<RpcMethod>) => {
      calls.push({ method, params })
      if (failWith) throw failWith
      switch (method) {
        case 'environments.start': current = env(); return current
        case 'environments.status': return current
        case 'environments.logs': return logs
        case 'environments.stop': current = env({ status: 'stopped', port: null, url: null, terminalId: null }); return current
        case 'browser.open':
          return { tab: { id: '1b2c3d4e-5f60-4718-8293-a4b5c6d7e8f9', conversationId: CONV, url: 'http://localhost:5173/', title: 'App', loading: false, active: true, userDriving: false, agentActing: false, viewport: null, createdAt: 1 }, outcome: navigation, snapshot: navigation === 'done' ? '- heading "App" [ref=e1]' : null } satisfies BrowserNavigation
        default: return { ok: true }
      }
    }
  }
  const withCore = <T>(work: (connection: RpcConnection) => Promise<T>) => work(rpc as unknown as RpcConnection)

  it('starts the project and tells the model where it runs', async () => {
    calls.length = 0
    current = null
    const tools = environmentToolsOverCore(withCore, CONV)
    const outcome = await tools.call('start', {})
    expect(calls[0]).toMatchObject({ method: 'environments.start', params: { id: CONV } })
    expect(outcome.text).toContain('项目正在运行：http://localhost:5173')
    expect(outcome.text).toContain('env_open')
  })

  it('distinguishes stopped, starting and failed environments', async () => {
    const tools = environmentToolsOverCore(withCore, CONV)
    current = null
    expect((await tools.call('status', {})).text).toContain('还没有启动')
    current = env({ status: 'starting', port: null, url: null })
    expect((await tools.call('status', {})).text).toContain('正在启动')
    current = env({ status: 'failed', lastError: 'EADDRINUSE' })
    expect((await tools.call('status', {})).text).toContain('启动失败：EADDRINUSE')
  })

  it('returns logs, or says where to look when there are none', async () => {
    const tools = environmentToolsOverCore(withCore, CONV)
    expect((await tools.call('logs', {})).text).toContain('ready on 5173')
    logs = ''
    expect((await tools.call('logs', {})).text).toContain('没有可读的日志')
  })

  it('says when the page is served outside Antumi', async () => {
    const tools = environmentToolsOverCore(withCore, CONV)
    current = env({ external: true, terminalId: null, command: '' })
    expect((await tools.call('status', {})).text).toContain('外部服务')
  })

  it('opens the running URL in the shared browser and returns a snapshot', async () => {
    current = env()
    navigation = 'done'
    const tools = environmentToolsOverCore(withCore, CONV)
    const outcome = await tools.call('open', { path: '/orders?status=new' })
    expect(calls.at(-1)).toMatchObject({ method: 'browser.open', params: { conversationId: CONV, url: 'http://localhost:5173/orders?status=new' } })
    expect(outcome.text).toContain('[ref=e1]')
    expect(outcome.text).toContain('逐级')
    // 入口本身不附这条提示。
    expect((await tools.call('open', {})).text).not.toContain('直接打开子路径')
  })

  it('does not open a page before the project runs', async () => {
    current = null
    const tools = environmentToolsOverCore(withCore, CONV)
    const outcome = await tools.call('open', {})
    expect(outcome.isError).toBe(true)
    expect(outcome.text).toContain('env_start')
  })

  it('stops the project and turns a core rejection into text', async () => {
    current = env()
    const tools = environmentToolsOverCore(withCore, CONV)
    expect((await tools.call('stop', {})).text).toContain('已停止')
    failWith = new Error('环境没有运行')
    const failed = await tools.call('start', {})
    expect(failed.isError).toBe(true)
    expect(failed.text).toContain('环境没有运行')
  })
})
