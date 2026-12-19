import { projectDisplayKey } from '../core/project-display'

// 选完文件夹后的项目确认弹窗入口。任意模块调用 openProjectDialog 拿到 Promise，
// 由主入口挂载的 ProjectDialogHost 渲染；队列语义与确认框、输入框一致。

export type ProjectDialogOptions = {
  /** 刚选好的文件夹；工作树会在弹窗里解析回源项目。 */
  path: string
  /** 原先会立即新建聊天的入口才在确认后新建聊天。 */
  allowStartChat?: boolean
  /** 确认后立即新建聊天的入口才允许在弹窗里选择新会话使用的分支。 */
  allowBranchSelection?: boolean
}

export type ProjectDialogResult = {
  /** 最终添加的项目路径；工作树已替换为源项目路径。 */
  path: string
  /** 保存后的别名；null 表示使用文件夹名。 */
  name: string | null
  /** 保存后的颜色；新项目会自动随机分配一个主题色。 */
  color: string | null
  /** 新建聊天时要切换到的完整分支名（refs/heads/…）；null 表示保持当前分支。 */
  branch: string | null
  startChat: boolean
  /** 该项目原本已在最近项目、会话或任务里。 */
  existing: boolean
  /** 本机存储是否写入成功；失败时调用方提示重启后可能无法保留。 */
  persisted: boolean
}

/** 本机存储写入失败时附在成功提示后的说明。 */
export function projectDialogNote(result: Pick<ProjectDialogResult, 'persisted'>): string {
  return result.persisted ? '' : '（本机存储不可用，名称和颜色重启后可能无法保留）'
}

export type QueuedProjectDialog = ProjectDialogOptions & {
  readonly id: number
  readonly trigger: HTMLElement | null
  readonly resolve: (value: ProjectDialogResult | null) => void
}

let nextId = 1
let pending: readonly QueuedProjectDialog[] = []
const listeners = new Set<() => void>()

function publish(): void {
  for (const listener of listeners) listener()
}

export function subscribeProjectDialogs(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function getProjectDialogs(): readonly QueuedProjectDialog[] {
  return pending
}

/** 打开添加项目弹窗；确认返回结果，Esc、取消或点击遮罩返回 null。 */
export function openProjectDialog(options: ProjectDialogOptions): Promise<ProjectDialogResult | null> {
  return new Promise<ProjectDialogResult | null>((resolve) => {
    const trigger =
      typeof document !== 'undefined' && document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null
    pending = [...pending, { ...options, id: nextId, trigger, resolve }]
    nextId += 1
    publish()
  })
}

export function settleProjectDialog(id: number, value: ProjectDialogResult | null): void {
  const item = pending.find((each) => each.id === id)
  if (!item) return
  pending = pending.filter((each) => each.id !== id)
  item.resolve(value)
  publish()
}

/** 路径是否已经出现在最近项目、会话或任务里；已存在时弹窗按「项目设置」展示。 */
export function isKnownProjectPath(
  path: string,
  recentProjects: readonly string[],
  conversations: readonly {
    projectPaths: readonly string[]
    projectGroupPath?: string
    workspacePath?: string
  }[],
  tasks: readonly { repos: readonly { path: string }[] }[]
): boolean {
  const key = projectDisplayKey(path)
  if (!key) return false
  const matches = (candidate: string | null | undefined) =>
    Boolean(candidate) && projectDisplayKey(candidate ?? '') === key
  if (recentProjects.some(matches)) return true
  if (
    conversations.some(
      (conversation) =>
        matches(conversation.projectGroupPath) ||
        matches(conversation.workspacePath) ||
        conversation.projectPaths.some(matches)
    )
  ) {
    return true
  }
  return tasks.some((task) => task.repos.some((repo) => matches(repo.path)))
}
