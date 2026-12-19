import { z } from 'zod'
import { AgentKind } from '@antumi/protocol'

// What main knows of a newer Antumi, as the renderer shows it.
export const UpdateState = z.object({
  current: z.string(),
  status: z.enum(['idle', 'checking', 'none', 'available', 'ready', 'downloading', 'installing', 'error']),
  latest: z.object({
    version: z.string(),
    notes: z.string(),
    page: z.string(),
    // The installer for this machine, opened in the browser when it cannot be installed in place.
    download: z.string().nullable()
  }).nullable(),
  // Whether main can replace this packaged macOS app or Windows installation.
  canInstall: z.boolean(),
  progress: z.number().min(0).max(1).nullable(),
  // 下载已接收与总字节数；总大小未知时 totalBytes 为 null，界面仍能显示已下载量。
  downloadedBytes: z.number().min(0).default(0),
  totalBytes: z.number().min(0).nullable().default(null),
  // 已下载并通过校验的安装包在本机的完整路径；没有时为 null。
  downloadedPath: z.string().nullable().default(null),
  error: z.string().nullable(),
  // With error agents-running: the daemon sessions still running, for the user to deal with.
  blockers: z.array(z.object({ sessionId: z.string(), agent: AgentKind.optional() })),
  checkedAt: z.number().nullable(),
  automatic: z.boolean().default(true),
  prerelease: z.boolean(),
  skipped: z.string().nullable(),
  // 用户自定义的镜像（换行或逗号分隔）；留空只使用内置镜像。
  mirror: z.string().default('')
})
export type UpdateState = z.infer<typeof UpdateState>

export { compareVersions, isVersion } from '@antumi/protocol'

