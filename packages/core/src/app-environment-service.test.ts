import { createServer } from 'node:http'
import { describe, expect, it, vi } from 'vitest'
import type { AppEnvironment, ListeningPort, PortList, ProjectConfig, ProjectConfigInfo, Terminal, TerminalOutput } from '@antumi/protocol'
import { AppEnvironmentService } from './app-environment-service'

const CONVERSATION = '00000000-0000-4000-8000-000000000001'
const TERMINAL = '00000000-0000-4000-8000-000000000011'
const NEW_TERMINAL = '00000000-0000-4000-8000-000000000012'
const PROJECT = '/project'
const DEV = 'pnpm dev'
const URL = 'http://localhost:5173'
const TEMPLATE = 'http://localhost:{port}'
const EMPTY: PortList = { ports: [], problem: null }

function terminal(overrides: Partial<Terminal> = {}): Terminal {
  return {
    id: TERMINAL,
    sessionId: 'session-dev',
    cwd: PROJECT,
    title: 'Dev Server',
    createdAt: 1,
    conversationId: CONVERSATION,
    command: DEV,
    exited: false,
    ...overrides
  }
}

function output(id: string, running: boolean, text = ''): TerminalOutput {
  return { id, command: DEV, output: text, truncated: false, running, exitCode: running ? null : 0 }
}

function listening(port: number, overrides: Partial<ListeningPort> = {}): ListeningPort {
  return {
    sessionId: 'session-dev',
    pid: 4321,
    startedAt: '2026-01-01T00:00:00.000Z',
    port,
    address: '127.0.0.1',
    command: 'node',
    canStop: true,
    terminalId: TERMINAL,
    conversationId: CONVERSATION,
    taskId: null,
    cwd: PROJECT,
    label: null,
    ...overrides
  }
}

function configured(config: ProjectConfig = { dev: DEV }, trusted = true): ProjectConfigInfo {
  return { path: PROJECT, config, hash: 'hash', trusted }
}

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => { resolve = done })
  return { promise, resolve }
}

function harness(realProbe = false) {
  const emitted: AppEnvironment[] = []
  const runs: { conversationId: string; cwd: string; command: string; title: string | undefined }[] = []
  const stops: { conversationId: string; terminalId: string; close: boolean }[] = []
  const portResults: (PortList | Promise<PortList>)[] = []
  const reads = new Map<string, () => Promise<TerminalOutput>>()
  const probes: string[] = []
  let reachable = true
  let config: ProjectConfigInfo | null = configured()
  let listed: Terminal[] = []
  let runTerminal: () => Terminal | Promise<Terminal> = () => terminal()
  let clock = 0

  const service = new AppEnvironmentService({
    terminals: {
      list: () => listed,
      run: (conversationId, cwd, command, options) => {
        runs.push({ conversationId, cwd, command, title: options?.title })
        return Promise.resolve(runTerminal())
      },
      read: (_conversationId, id) => (reads.get(id) ?? (() => Promise.resolve(output(id, true))))(),
      stop: async (conversationId, terminalId, close) => {
        stops.push({ conversationId, terminalId, close: close === true })
      }
    },
    ports: {
      list: async () => {
        const next = portResults.length > 1 ? portResults.shift()! : portResults[0]
        return next === undefined ? EMPTY : await next
      }
    },
    configs: { info: async () => config },
    ...(realProbe ? {} : {
      probe: async (url: string) => {
        probes.push(url)
        return reachable
      }
    }),
    now: () => (clock += 1000),
    emit: (environment) => emitted.push(environment)
  })

  return {
    service,
    emitted,
    runs,
    stops,
    probes,
    setReachable: (value: boolean) => { reachable = value },
    setConfig: (info: ProjectConfigInfo | null) => { config = info },
    setTerminals: (terminals: Terminal[]) => { listed = terminals },
    setRead: (id: string, read: () => Promise<TerminalOutput>) => { reads.set(id, read) },
    setPorts: (results: (PortList | Promise<PortList>)[]) => { portResults.splice(0, portResults.length, ...results) },
    setRunResult: (result: () => Terminal | Promise<Terminal>) => { runTerminal = result }
  }
}

describe('AppEnvironmentService start', () => {
  it('resolves a running environment at the explicit port in the url', async () => {
    const env = harness()
    env.setConfig(configured({ dev: DEV, url: URL }))
    env.setRunResult(() => terminal({ id: NEW_TERMINAL }))
    env.setPorts([EMPTY, { ports: [listening(5173, { terminalId: NEW_TERMINAL })], problem: null }])

    const started = await env.service.start(CONVERSATION, PROJECT)

    expect(started.status).toBe('running')
    expect(started.port).toBe(5173)
    expect(started.url).toBe(URL)
    expect(started.terminalId).toBe(NEW_TERMINAL)
    expect(env.runs).toHaveLength(1)
  })

  it('detects the port a url template resolves to, ignoring ports that predate the start', async () => {
    const env = harness()
    env.setConfig(configured({ dev: DEV, url: TEMPLATE }))
    env.setRunResult(() => terminal({ id: NEW_TERMINAL }))
    // An unrelated server was already listening; only the port started under this conversation counts.
    env.setPorts([
      { ports: [listening(5173, { terminalId: null, conversationId: null, sessionId: '' })], problem: null },
      { ports: [listening(5173, { terminalId: null, conversationId: null, sessionId: '' }), listening(3000, { terminalId: NEW_TERMINAL })], problem: null }
    ])

    const started = await env.service.start(CONVERSATION, PROJECT)

    expect(started.status).toBe('running')
    expect(started.port).toBe(3000)
    expect(started.url).toBe('http://localhost:3000')
  })

  it('refuses a project whose config is missing or untrusted without starting a terminal', async () => {
    const missing = harness()
    missing.setConfig(null)
    await expect(missing.service.start(CONVERSATION, PROJECT)).rejects.toMatchObject({ reason: 'project-run-not-configured' })
    expect(missing.runs).toHaveLength(0)
    // 失败也要让界面收到环境，才有「编辑配置」入口。
    expect(missing.emitted.at(-1)).toMatchObject({ status: 'failed', lastError: expect.stringContaining('project.json') })

    const noDev = harness()
    noDev.setConfig(configured({}))
    await expect(noDev.service.start(CONVERSATION, PROJECT)).rejects.toMatchObject({ reason: 'project-run-not-configured' })
    expect(noDev.runs).toHaveLength(0)

    const untrusted = harness()
    untrusted.setConfig(configured({ dev: DEV }, false))
    await expect(untrusted.service.start(CONVERSATION, PROJECT)).rejects.toMatchObject({ reason: 'project-config-untrusted' })
    expect(untrusted.runs).toHaveLength(0)
  })

  it('takes an already running external page without starting a terminal', async () => {
    const env = harness()
    env.setConfig(configured({ url: 'http://mes.local/Report' }))

    const started = await env.service.start(CONVERSATION, PROJECT)

    expect(started).toMatchObject({ status: 'running', url: 'http://mes.local/Report', external: true, command: '', terminalId: null })
    expect(env.runs).toHaveLength(0)
    expect(env.probes).toEqual(['http://mes.local/Report'])
    expect(env.emitted.at(-1)).toMatchObject({ status: 'running', external: true })
  })

  it('probes an external page with a real request, taking any HTTP answer as running', async () => {
    const server = createServer((_request, response) => {
      response.statusCode = 401
      response.end('login required')
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('no port')
    try {
      const env = harness(true)
      env.setConfig(configured({ url: `http://127.0.0.1:${address.port}/Report` }))

      const started = await env.service.start(CONVERSATION, PROJECT)

      expect(started).toMatchObject({ status: 'running', external: true, port: address.port })
      expect(env.runs).toHaveLength(0)
    } finally {
      await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()))
    }
  })

  it('reports an external page that does not answer, keeping the config entry visible', async () => {
    const env = harness()
    env.setConfig(configured({ url: URL }))
    env.setReachable(false)

    const started = await env.service.start(CONVERSATION, PROJECT)

    expect(started.status).toBe('failed')
    expect(started.external).toBe(true)
    expect(started.lastError).toContain(URL)
    expect(env.runs).toHaveLength(0)
    expect(env.service.get(CONVERSATION)?.status).toBe('failed')
  })

  it('refuses an external url template that needs a dev command, and leaves a failed environment', async () => {
    const env = harness()
    env.setConfig(configured({ url: TEMPLATE }))

    await expect(env.service.start(CONVERSATION, PROJECT)).rejects.toMatchObject({ reason: 'project-run-not-configured' })

    expect(env.runs).toHaveLength(0)
    expect(env.service.get(CONVERSATION)).toMatchObject({ status: 'failed' })
  })

  it('stopping an external page closes only the record', async () => {
    const env = harness()
    env.setConfig(configured({ url: URL }))
    await env.service.start(CONVERSATION, PROJECT)

    const stopped = await env.service.stop(CONVERSATION)

    expect(stopped.status).toBe('stopped')
    expect(stopped.url).toBeNull()
    expect(env.stops).toHaveLength(0)
  })

  it('returns the same pending environment and starts only one terminal for concurrent starts', async () => {
    const env = harness()
    env.setConfig(configured({ dev: DEV, url: URL }))
    const slowSpawn = deferred<Terminal>()
    // The first start waits on the spawn; a second start in that window must join it.
    env.setRunResult(() => slowSpawn.promise)
    env.setPorts([EMPTY, { ports: [listening(5173, { terminalId: NEW_TERMINAL })], problem: null }])

    const first = env.service.start(CONVERSATION, PROJECT)
    await vi.waitFor(() => expect(env.runs).toHaveLength(1))
    const second = env.service.start(CONVERSATION, PROJECT)
    slowSpawn.resolve(terminal({ id: NEW_TERMINAL }))

    const [a, b] = await Promise.all([first, second])
    expect(a).toBe(b)
    expect(env.runs).toHaveLength(1)
    expect(a.terminalId).toBe(NEW_TERMINAL)
  })
})

describe('AppEnvironmentService recover', () => {
  it('adopts a running dev server terminal with its terminal id and url', async () => {
    const env = harness()
    env.setConfig(configured({ dev: DEV, url: URL }))
    env.setTerminals([terminal()])
    env.setRead(TERMINAL, async () => output(TERMINAL, true))
    env.setPorts([{ ports: [listening(5173)], problem: null }])

    await env.service.recover()

    const recovered = env.service.get(CONVERSATION)
    expect(recovered?.status).toBe('running')
    expect(recovered?.terminalId).toBe(TERMINAL)
    expect(recovered?.url).toBe(URL)
    expect(env.runs).toHaveLength(0)
  })

  it('marks a terminal whose read fails as failed, not starting', async () => {
    const env = harness()
    env.setConfig(configured({ dev: DEV, url: URL }))
    env.setTerminals([terminal()])
    env.setRead(TERMINAL, async () => { throw new Error('terminal gone') })
    env.setPorts([EMPTY])

    await env.service.recover()

    const recovered = env.service.get(CONVERSATION)
    expect(recovered?.status).toBe('failed')
    expect(recovered?.lastError).toBe('dev 命令已退出')
  })

  it('marks an exited terminal as failed, not starting', async () => {
    const env = harness()
    env.setConfig(configured({ dev: DEV, url: URL }))
    env.setTerminals([terminal({ exited: true })])
    env.setRead(TERMINAL, async () => output(TERMINAL, false, 'Error: port in use'))
    env.setPorts([EMPTY])

    await env.service.recover()

    const recovered = env.service.get(CONVERSATION)
    expect(recovered?.status).toBe('failed')
    expect(recovered?.lastError).toBe('Error: port in use')
  })

  it('does not adopt a terminal that is not a matching dev server', async () => {
    const env = harness()
    env.setConfig(configured({ dev: DEV, url: URL }))
    env.setTerminals([
      terminal({ title: 'Agent shell' }),
      terminal({ id: NEW_TERMINAL, command: 'pnpm test' })
    ])
    env.setRead(TERMINAL, async () => output(TERMINAL, true))
    env.setPorts([{ ports: [listening(5173)], problem: null }])

    await env.service.recover()

    expect(env.service.get(CONVERSATION)).toBeNull()
  })

  it('lets start replace a stale recovered environment whose terminal exited', async () => {
    const env = harness()
    env.setConfig(configured({ dev: DEV, url: URL }))
    env.setTerminals([terminal()])
    env.setRead(TERMINAL, async () => output(TERMINAL, true))
    const stalePoll = deferred<PortList>()
    // Recover's first poll stays pending, so the environment is still `starting` when start runs.
    env.setPorts([
      EMPTY,
      stalePoll.promise,
      EMPTY,
      { ports: [listening(5173, { terminalId: NEW_TERMINAL })], problem: null }
    ])
    env.setRunResult(() => terminal({ id: NEW_TERMINAL }))

    await env.service.recover()
    expect(env.service.get(CONVERSATION)?.status).toBe('starting')

    // The recovered terminal is gone by the time the user starts again.
    env.setRead(TERMINAL, async () => output(TERMINAL, false))
    const started = await env.service.start(CONVERSATION, PROJECT)

    expect(started.status).toBe('running')
    expect(started.terminalId).toBe(NEW_TERMINAL)
    expect(env.runs).toHaveLength(1)

    // The abandoned recovery waiter must not overwrite the new environment.
    stalePoll.resolve(EMPTY)
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(env.service.get(CONVERSATION)?.terminalId).toBe(NEW_TERMINAL)
    expect(env.service.get(CONVERSATION)?.status).toBe('running')
  })
})

describe('AppEnvironmentService stop', () => {
  it('closes the dev terminal and clears port and url', async () => {
    const env = harness()
    env.setConfig(configured({ dev: DEV, url: URL }))
    env.setRunResult(() => terminal({ id: NEW_TERMINAL }))
    env.setPorts([EMPTY, { ports: [listening(5173, { terminalId: NEW_TERMINAL })], problem: null }])
    await env.service.start(CONVERSATION, PROJECT)

    const stopped = await env.service.stop(CONVERSATION)

    expect(stopped.status).toBe('stopped')
    expect(stopped.port).toBeNull()
    expect(stopped.url).toBeNull()
    expect(stopped.terminalId).toBeNull()
    expect(env.stops).toEqual([{ conversationId: CONVERSATION, terminalId: NEW_TERMINAL, close: true }])
  })
})
