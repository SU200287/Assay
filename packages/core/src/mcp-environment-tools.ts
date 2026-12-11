import { z } from 'zod'
import type { RpcConnection } from '@antumi/protocol'
import type { ToolOutcome } from './mcp-browser-tools'

export type EnvironmentToolKind = 'start' | 'status' | 'logs' | 'open' | 'stop'

const spec = (name: string, title: string, description: string, properties: Record<string, unknown> = {}) =>
  ({
    name,
    title,
    description,
    inputSchema: { type: 'object', properties, additionalProperties: false },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false }
  }) as const

export const ENVIRONMENT_TOOL_SPECS = [
  spec(
    'env_start',
    '启动项目',
    '按项目的 project.json 启动开发服务器，等到端口就绪并返回页面地址。' +
      '没有 dev 命令、只填了 url 时，确认该外部地址（IIS、已部署站点）可访问。' +
      '之后用 env_open 打开页面，用 browser_* 操作和截图。已启动时直接返回现有地址。'
  ),
  spec(
    'env_status',
    '项目运行状态',
    '当前项目是否在运行、页面地址、端口和最近错误。做 UI 相关任务前先看这里，不要重复启动。'
  ),
  spec('env_logs', '项目日志', '读取开发服务器日志的尾部；启动失败时先看这里。外部服务没有日志，用 browser_console 看页面报错。'),
  spec(
    'env_open',
    '打开项目入口',
    '在当前会话的浏览器里打开项目入口（登录后的首页/菜单）；返回页面快照。' +
      '功能验证从入口开始，用 browser_snapshot / click 按菜单逐级进入，不要直达具体功能页或弹窗。'
  ),
  spec('env_stop', '停止项目', '停止开发服务器并释放端口；外部服务只关闭跟踪记录，不会停止 IIS 等进程。')
] as const

const ARGUMENTS: Record<EnvironmentToolKind, z.ZodType<Record<string, unknown>>> = {
  start: z.object({}),
  status: z.object({}),
  logs: z.object({}),
  open: z.object({ path: z.string().optional() }),
  stop: z.object({})
}

type EnvironmentResult = { status: string; url: string | null; port: number | null; lastError: string | null; external?: boolean }

function describe(environment: EnvironmentResult | null): string {
  if (!environment) return '项目还没有启动。用 env_start 启动。'
  if (environment.status === 'running') {
    const where = environment.url ?? `端口 ${environment.port ?? '未知'}`
    return environment.external ? `项目页面已在运行：${where}（外部服务，Antumi 不管理进程）` : `项目正在运行：${where}`
  }
  if (environment.status === 'starting') return '项目正在启动，稍后用 env_status 再看。'
  if (environment.status === 'failed') return `项目启动失败：${environment.lastError ?? '查看 env_logs'}`
  return '项目已停止。'
}

export function environmentToolsOverCore(
  withCore: <T>(work: (rpc: RpcConnection) => Promise<T>) => Promise<T>,
  conversationId: string
) {
  return {
    async call(kind: EnvironmentToolKind, raw: Record<string, unknown>): Promise<ToolOutcome> {
      const parsed = ARGUMENTS[kind].safeParse(raw)
      if (!parsed.success) {
        return { text: `参数不对：${parsed.error.issues.map((issue) => issue.message).join('；')}`, isError: true }
      }
      try {
        if (kind === 'start') {
          const environment = await withCore((rpc) => rpc.call('environments.start', { id: conversationId }))
          return { text: `${describe(environment)}${environment.status === 'running' ? ' 用 env_open 打开页面。' : ''}` }
        }
        if (kind === 'status') {
          const environment = await withCore((rpc) => rpc.call('environments.status', { id: conversationId }))
          return { text: describe(environment) }
        }
        if (kind === 'logs') {
          const output = await withCore((rpc) => rpc.call('environments.logs', { id: conversationId }))
          return { text: output.trim() ? output.slice(-8000) : '没有可读的日志；外部服务用 browser_console 看页面报错。' }
        }
        if (kind === 'stop') {
          const environment = await withCore((rpc) => rpc.call('environments.stop', { id: conversationId }))
          return { text: environment.external ? '已关闭这个外部地址的跟踪记录，IIS 等外部进程没有停止。' : describe(environment) }
        }
        const environment = await withCore((rpc) => rpc.call('environments.status', { id: conversationId }))
        if (!environment?.url) return { text: `${describe(environment)} 用 env_start 启动后再打开。`, isError: true }
        const path = typeof parsed.data.path === 'string' ? parsed.data.path : null
        const target = path ? `${environment.url.replace(/\/$/, '')}/${path.replace(/^\//, '')}` : environment.url
        const navigation = await withCore((rpc) => rpc.call('browser.open', { conversationId, url: target }))
        // 直达子路径会绕过父级菜单、筛选和弹窗带入的数据：只允许用来确认可达，
        // 功能验证必须从入口逐级点击。
        const warning = path ? '\n注意：直接打开子路径会丢失父级页面带入的数据；功能验证请从项目入口用 browser_click 逐级进入。' : ''
        return {
          text:
            (navigation.outcome === 'done'
              ? `已打开 ${navigation.tab.url}\n${navigation.snapshot?.slice(0, 12000) ?? ''}`
              : `打开 ${target} 时结果为 ${navigation.outcome}；需要用户确认站点或完成登录。`) + warning
        }
      } catch (error) {
        return { text: error instanceof Error ? error.message : String(error), isError: true }
      }
    }
  }
}

export type EnvironmentTools = ReturnType<typeof environmentToolsOverCore>
