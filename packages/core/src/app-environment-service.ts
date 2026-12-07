import { Rejection } from './rejection'
import type { PortService } from './port-service'
import type { ProjectConfigStore } from './project-config'
import type { TerminalService } from './terminal-service'
import type { AppEnvironment } from '@antumi/protocol'

type Deps = {
  terminals: TerminalService
  ports: PortService
  configs: ProjectConfigStore
  now?: () => number
  emit: (environment: AppEnvironment) => void
}

const START_TIMEOUT_MS = 45_000
const POLL_MS = 500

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

  private set(environment: AppEnvironment): AppEnvironment {
    this.environments.set(environment.conversationId, environment)
    this.deps.emit(environment)
    return environment
  }

  private async startNow(conversationId: string, projectPath?: string): Promise<AppEnvironment> {
    const existing = this.environments.get(conversationId)
    if (existing && (existing.status === 'running' || existing.status === 'starting')) return existing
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
    const requested = requestedPort(info.config.url)
    try {
      const terminal = await this.deps.terminals.run(conversationId, path, info.config.dev, {
        title: 'Dev Server',
        env: info.config.env
      })
      env.terminalId = terminal.id
      this.set({ ...env })

      const deadline = this.now() + START_TIMEOUT_MS
      while (this.now() < deadline) {
        const ports = (await this.deps.ports.list()).ports
        const candidate = requested
          ? ports.find((port) => port.port === requested)
          : ports.find(
              (port) =>
                !before.has(port.port) &&
                (port.conversationId === conversationId || port.terminalId === terminal.id)
            )
        if (candidate) {
          env.port = candidate.port
          env.url = pageUrl(info.config.url, candidate.port)
          env.status = 'running'
          return this.set({ ...env })
        }
        const output = await this.deps.terminals.read(conversationId, terminal.id, 80).catch(() => null)
        if (output && !output.running) {
          env.status = 'failed'
          env.lastError = output.output.trim().split('\n').slice(-12).join('\n') || 'dev 命令已退出'
          return this.set({ ...env })
        }
        await sleep(POLL_MS)
      }
      env.status = 'failed'
      env.lastError = '等待端口超时；检查 dev 命令是否真的启动了一个服务器'
      return this.set({ ...env })
    } catch (error) {
      env.status = 'failed'
      env.lastError = error instanceof Error ? error.message : String(error)
      return this.set({ ...env })
    }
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
