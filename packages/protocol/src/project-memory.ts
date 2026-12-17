import { z } from 'zod'

// 项目共享记忆：按仓库主工作区保存，同一项目下的所有 Agent 会话都会收到，供团队共享规范与经验。
export const MAX_SHARED_PROJECT_MEMORY_CHARS = 4000

export const ProjectMemorySource = z.object({ conversationId: z.string() })
export type ProjectMemorySource = z.infer<typeof ProjectMemorySource>

export const ProjectMemory = z.object({
  id: z.string(),
  // 仓库主工作区绝对路径（worktree 归一化到同一仓库）；非 Git 目录为自身路径。
  project: z.string(),
  text: z.string(),
  source: ProjectMemorySource.nullable().default(null),
  createdAt: z.number(),
  updatedAt: z.number()
})
export type ProjectMemory = z.infer<typeof ProjectMemory>
