import { z } from 'zod'

// A project's running app, as the agent and the user share it: the dev command, the page it serves,
// and the terminal holding it. Distinct from Environment, which is what is installed on the machine.
export const APP_ENVIRONMENT_STATUSES = ['stopped', 'starting', 'running', 'failed'] as const
export const AppEnvironmentStatus = z.enum(APP_ENVIRONMENT_STATUSES)
export type AppEnvironmentStatus = z.infer<typeof AppEnvironmentStatus>

export const AppEnvironment = z.object({
  conversationId: z.string().uuid(),
  projectPath: z.string(),
  status: AppEnvironmentStatus,
  command: z.string(),
  cwd: z.string(),
  port: z.number().int().positive().nullable(),
  url: z.string().nullable(),
  terminalId: z.string().uuid().nullable(),
  // 页面由外部服务提供（如 IIS），core 只探测地址、不持有进程；停止只关闭这条记录。
  external: z.boolean().optional(),
  startedAt: z.number().nullable(),
  lastError: z.string().nullable()
})
export type AppEnvironment = z.infer<typeof AppEnvironment>
