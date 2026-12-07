import { Rejection } from './rejection'
import type { PortService } from './port-service'
import type { ProjectConfigStore } from './project-config'
import type { TerminalService } from './terminal-service'
import type { AppEnvironment } from '@antumi/protocol'

type Deps = {
  terminals: Pick<TerminalService, 'list' | 'run' | 'read' | 'stop'>
  ports: Pick<PortService, 'list'>
  configs: Pick<ProjectConfigStore, 'info'>
  now?: () => number
  emit: (environment: AppEnvironment) => void
}

const START_TIMEOUT_MS = 45_000
const POLL_MS = 500
const DEV_TITLE = 'Dev Server'

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

// A project's dev server, held in a terminal owned by the conversation. The agent and the user
// share it: the agent gets the URL and logs, the shell shows the same terminal and browser tab.
export class AppEnvironmentService {
  private readonly environments = new Map<string, AppEnvironment>()
  private readonly starting = new Map<string, Promise<AppEnvironment>>()
  private readonly now: () => number

  constructor(private readonly deps: Deps) {
    this.now = deps.now ?? Date.now
  }

  get(conversationId: string): AppEnvironment | null {
    return this.environments.get(conversationId) ?? null
  }

  async start(conversationId: string, projectPath?: string): Promise<AppEnvironment> {
    const running = this.starting.get(conversationId)
    if (running) return running
    const work = this.startNow(conversationId, projectPath).finally(() => this.starting.delete(conversationId))
    this.starting.set(conversationId, work)
    return work
  }

  // Core restarts do not stop the daemon's terminals. Adopt the dev servers that are still there,
  // so a restart does not lose the URL or make the agent start a second one.
  async recover(): Promise<void> {
    const terminals = this.deps.terminals
      .list()
      .filter((terminal) => terminal.conversationId && terminal.command && terminal.title === DEV_TITLE)
    if (!terminals.length) return
    const ports = (await this.deps.ports.list()).ports
    for (const terminal of terminals) {
      const conversationId = terminal.conversationId
      if (!conversationId || this.environments.has(conversationId)) continue
      const info = await this.deps.configs.info(terminal.cwd).catch(() => null)
      if (!info?.config.dev || info.config.dev !== terminal.command) continue
      const output = await this.deps.terminals.read(conversationId, terminal.id, 40).catch(() => null)
      const running = output?.running ?? false
      const port = findPort(conversationId, terminal.id, info.config.url, ports)
      const env: AppEnvironment = {
        conversationId,
        projectPath: terminal.cwd,
        status: running ? (port ? 'running' : 'starting') : 'failed',
        command: terminal.command,
        cwd: terminal.cwd,
        port: port?.port ?? null,
        url: port ? pageUrl(info.config.url, port.port) : null,
        terminalId: terminal.id,
        startedAt: terminal.createdAt,
        lastError: running ? null : output?.output.trim().split('\n').slice(-12).join('\n') ?? 'dev 命令已退出'
      }
      this.set(env)
      if (running && !port) void this.waitForPort(env, terminal.id, info.config.url, null)
    }
  }

  private set(environment: AppEnvironment): AppEnvironment {
    this.environments.set(environment.conversationId, environment)
    this.deps.emit(environment)
    return environment
  }

  private async startNow(conversationId: string, projectPath?: string): Promise<AppEnvironment> {
    const existing = this.environments.get(conversationId)
    if (existing?.status === 'running') return existing
    // Recovery leaves an environment `starting` only while its terminal still runs. Once that
    // terminal is gone or exited, start must launch a new one instead of returning the stale state.
    if (existing?.status === 'starting') {
      if (existing.terminalId && (await this.terminalRunning(conversationId, existing.terminalId))) return existing
      existing.status = 'failed'
      existing.lastError = existing.lastError ?? 'dev 命令已退出'
      this.set({ ...existing })
    }
    const path = projectPath ?? existing?.projectPath
    if (!path) throw new Rejection('environment-no-project', '这个会话没有项目路径')
    const info = await this.deps.configs.info(path)
    if (!info) throw new Rejection('project-run-not-configured', '项目没有 project.json')
    if (!info.config.dev) throw new Rejection('project-run-not-configured', 'project.json 还没有 dev 命令')
    if (!info.trusted) throw new Rejection('project-config-untrusted', '先信任这个项目的运行配置')

    const env: AppEnvironment = {
      conversationId,
      projectPath: path,
      status: 'starting',
      command: info.config.dev,
      cwd: path,
      port: null,
      url: null,
      terminalId: null,
      startedAt: this.now(),
      lastError: null
    }
    this.set(env)
    const before = new Set((await this.deps.ports.list()).ports.map((port) => port.port))
    try {
      const terminal = await this.deps.terminals.run(conversationId, path, info.config.dev, {
        title: DEV_TITLE,
        env: info.config.env
      })
      env.terminalId = terminal.id
      this.set({ ...env })
      return await this.waitForPort(env, terminal.id, info.config.url, before)
    } catch (error) {
      env.status = 'failed'
      env.lastError = error instanceof Error ? error.message : String(error)
      return this.set({ ...env })
    }
  }

  private async waitForPort(
    env: AppEnvironment,
    terminalId: string,
    urlTemplate: string | undefined,
    before: Set<number> | null
  ): Promise<AppEnvironment> {
    const deadline = this.now() + START_TIMEOUT_MS
    while (this.now() < deadline) {
      const ports = (await this.deps.ports.list()).ports
      const candidate = findPort(env.conversationId, terminalId, urlTemplate, ports)
      if (candidate && (!before || !before.has(candidate.port))) {
        env.port = candidate.port
        env.url = pageUrl(urlTemplate, candidate.port)
        env.status = 'running'
        env.lastError = null
        return this.commit(env)
      }
      const output = await this.deps.terminals.read(env.conversationId, terminalId, 80).catch(() => null)
      if (output && !output.running) {
        env.status = 'failed'
        env.lastError = output.output.trim().split('\n').slice(-12).join('\n') || 'dev 命令已退出'
        return this.commit(env)
      }
      await sleep(POLL_MS)
    }
    env.status = 'failed'
    env.lastError = '等待端口超时；检查 dev 命令是否真的启动了一个服务器'
    return this.commit(env)
  }

  // A start may replace the environment a recovery waiter is still polling. Such a waiter must
  // report what is current rather than overwrite the new environment with its stale one.
  private commit(env: AppEnvironment): AppEnvironment {
    const current = this.environments.get(env.conversationId)
    if (current?.terminalId !== env.terminalId) return current ?? env
    return this.set({ ...env })
  }

  private async terminalRunning(conversationId: string, terminalId: string): Promise<boolean> {
    const output = await this.deps.terminals.read(conversationId, terminalId, 40).catch(() => null)
    return output?.running === true
  }

  async stop(conversationId: string): Promise<AppEnvironment> {
    const env = this.environments.get(conversationId)
    if (!env) throw new Rejection('environment-not-found', '这个会话没有运行中的项目')
    if (env.terminalId) await this.deps.terminals.stop(conversationId, env.terminalId, true).catch(() => {})
    env.status = 'stopped'
    env.terminalId = null
    env.port = null
    env.url = null
    return this.set({ ...env })
  }

  async logs(conversationId: string): Promise<string> {
    const env = this.environments.get(conversationId)
    if (!env?.terminalId) return ''
    const output = await this.deps.terminals.read(conversationId, env.terminalId, 200)
    return output.output
  }
}

type Listening = { port: number; conversationId: string | null; terminalId: string | null }

function findPort(
  conversationId: string,
  terminalId: string,
  url: string | undefined,
  ports: readonly Listening[]
): Listening | undefined {
  const requested = requestedPort(url)
  if (requested) return ports.find((port) => port.port === requested)
  return ports.find((port) => port.conversationId === conversationId || port.terminalId === terminalId)
}

function requestedPort(url: string | undefined): number | null {
  if (!url) return null
  const match = url.match(/:(\d{2,5})(?:\/|$)/)
  if (!match) return null
  const port = Number(match[1])
  return Number.isInteger(port) && port > 0 && port < 65536 ? port : null
}

function pageUrl(template: string | undefined, port: number): string {
  const base = template || 'http://localhost:{port}'
  return base.includes('{port}') ? base.replaceAll('{port}', String(port)) : base
}
