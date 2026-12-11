import { z } from 'zod'
import { AgentKind } from './agent'
import { AgentCallWorkspace } from './agent-profile'
import { ModelProviderId } from './model-provider'

// 阶段权限：只读执行，或允许修改调用方目录。
// 工作流不另造 permissionMode；实际权限仍由父会话和所选智能体推导，结果记录在 AgentCall 上。
export const WORKFLOW_STAGE_PERMISSIONS = ['readOnly', 'develop'] as const
export const WorkflowStagePermission = z.enum(WORKFLOW_STAGE_PERMISSIONS)
export type WorkflowStagePermission = z.infer<typeof WorkflowStagePermission>

// 多阶段工作流：一组按顺序或并行执行的 Agent 阶段，绑定到发起它的父会话。
// 这是新的 Antumi 设计（T3Code 式行为），不是从 T3 代码移植；执行复用现有的 agentCalls。

// 阶段与前一阶段的关系：
// - sequential：在上一组阶段全部完成后开始（第一个阶段直接开始）。
// - parallel：与同组的前一个阶段同时开始，共用该组的进入依赖。
export const WORKFLOW_STAGE_MODES = ['sequential', 'parallel'] as const
export const WorkflowStageMode = z.enum(WORKFLOW_STAGE_MODES)
export type WorkflowStageMode = z.infer<typeof WorkflowStageMode>

// 人工审批点：
// - before：派发该阶段前暂停，用户批准后才启动 Agent。
// - after：Agent 完成后暂停，用户批准后才继续后续阶段。
// - none：不暂停。
export const WORKFLOW_APPROVALS = ['none', 'before', 'after'] as const
export const WorkflowApproval = z.enum(WORKFLOW_APPROVALS)
export type WorkflowApproval = z.infer<typeof WorkflowApproval>

// 启动工作流时由用户填写的输入项；提示词里用 {{key}} 或 {{input.key}} 引用。
export const WorkflowInput = z.object({
  // 模板变量名，只能包含字母、数字、下划线、点和短横线。
  key: z.string().trim().min(1).max(60).regex(/^[A-Za-z0-9_.-]+$/),
  // 界面展示用的说明，可为空。
  label: z.string().trim().max(100).default(''),
  // 用户没有填写时使用的值。
  default: z.string().trim().max(2000).default(''),
  // 为 true 时启动必须提供非空值，否则 core 拒绝启动。
  required: z.boolean().default(false)
})
export type WorkflowInput = z.infer<typeof WorkflowInput>

export const WorkflowStage = z.object({
  // 在同一个工作流内唯一；提示词和运行记录都用它定位阶段。
  id: z.string().trim().min(1).max(100),
  name: z.string().trim().min(1).max(200),
  // profileId 为空时按 agent 直接调用；有值时调用该已保存的智能体。
  // 两种方式都走 agentCalls.dispatch，因此保留 core 原有的权限、队列和只读规则。
  agent: AgentKind,
  profileId: z.string().uuid().nullable().default(null),
  // 直接调用时选择的模型 / 推理强度 / 模型提供方；保存的智能体沿用其自身设置。
  // 旧客户端不传时按 agent 默认模型执行。
  model: z.string().trim().min(1).max(200).nullable().default(null),
  effort: z.string().trim().min(1).max(200).nullable().default(null),
  modelProvider: ModelProviderId.nullable().default(null),
  // 直接调用时的权限；readOnly 不修改文件，develop 允许按父会话的权限修改。
  // 保存的智能体仍以它自己的 capability 为准，这里只是界面上的快照/默认值。
  permission: WorkflowStagePermission.default('readOnly'),
  // 共享父会话目录，或为这个阶段单独开一个 worktree（需要 develop 权限和单一 Git 项目）。
  workspace: AgentCallWorkspace.default('shared'),
  // 阶段提示词；支持 {{key}} / {{input.key}} / {{stage.<阶段 id>}} 占位符。
  promptTemplate: z.string().trim().min(1).max(20000),
  mode: WorkflowStageMode.default('sequential'),
  approval: WorkflowApproval.default('none'),
  // 显式依赖的阶段 id；为空时按 mode 自动推导。只能引用更早的阶段。
  dependsOn: z.array(z.string().trim().min(1).max(100)).max(50).default([])
})
export type WorkflowStage = z.infer<typeof WorkflowStage>

// 阶段的进入依赖。显式 dependsOn 优先；否则 sequential 等待上一组全部完成，
// parallel 与同组阶段共用进入依赖，从而并发执行。返回值按阶段 id 索引。
// core 执行和桌面编排图共用这一份规则，避免界面画出的依赖与实际派发不一致。
export function workflowStageDependencies(stages: readonly WorkflowStage[]): Map<string, string[]> {
  const deps = new Map<string, string[]>()
  let currentGroup: string[] = []
  let entryDeps: string[] = []
  for (const stage of stages) {
    let dependencies: string[]
    if (stage.dependsOn.length > 0) {
      dependencies = [...stage.dependsOn]
      currentGroup = [stage.id]
      entryDeps = [...dependencies]
    } else if (stage.mode === 'parallel' && currentGroup.length > 0) {
      dependencies = [...entryDeps]
      currentGroup = [...currentGroup, stage.id]
    } else {
      dependencies = [...currentGroup]
      currentGroup = [stage.id]
      entryDeps = [...dependencies]
    }
    deps.set(stage.id, dependencies)
  }
  return deps
}

// 用户可保存的工作流定义。
export const WorkflowFields = z.object({
  name: z.string().trim().min(1).max(200),
  description: z.string().trim().max(2000).default(''),
  inputs: z.array(WorkflowInput).max(50).default([]),
  stages: z.array(WorkflowStage).min(1).max(30)
})
export type WorkflowFields = z.input<typeof WorkflowFields>

export const Workflow = WorkflowFields.extend({
  id: z.string().uuid(),
  createdAt: z.number(),
  updatedAt: z.number()
})
export type Workflow = z.infer<typeof Workflow>

export const WORKFLOW_STAGE_STATUSES = ['pending', 'waiting_approval', 'running', 'completed', 'failed', 'cancelled'] as const
export const WorkflowStageStatus = z.enum(WORKFLOW_STAGE_STATUSES)
export type WorkflowStageStatus = z.infer<typeof WorkflowStageStatus>

export const WORKFLOW_RUN_STATUSES = ['running', 'awaiting_approval', 'completed', 'failed', 'cancelled'] as const
export const WorkflowRunStatus = z.enum(WORKFLOW_RUN_STATUSES)
export type WorkflowRunStatus = z.infer<typeof WorkflowRunStatus>

// 一次运行里的一个阶段。callId 指向实际执行它的 agentCalls；审批暂停时 status 为
// waiting_approval，approvedAt 记录 before 审批通过的时间。
export const WorkflowStageRun = z.object({
  stageId: z.string(),
  name: z.string(),
  status: WorkflowStageStatus,
  approval: WorkflowApproval,
  // 已派发次数：首次为 0，重试后递增。派发引用带 attempt，重试不会撞上旧委派。
  attempt: z.number().int().nonnegative().default(0),
  callId: z.string().uuid().nullable(),
  conversationId: z.string().uuid().nullable(),
  approvedAt: z.number().nullable(),
  result: z.string().nullable(),
  error: z.string().nullable(),
  startedAt: z.number().nullable(),
  endedAt: z.number().nullable()
})
export type WorkflowStageRun = z.infer<typeof WorkflowStageRun>

const WorkflowError = z.object({
  // 出错的阶段 id；空字符串表示运行级别的错误（例如 core 无法继续）。
  stageId: z.string(),
  message: z.string()
})

// 一次运行。stages 是启动时的快照：之后编辑或删除工作流都不会改变已经开始的运行。
export const WorkflowRun = z.object({
  id: z.string().uuid(),
  workflowId: z.string().uuid(),
  workflowName: z.string(),
  // 运行绑定的父会话；所有阶段都作为该会话的委派执行。
  conversationId: z.string().uuid(),
  stages: z.array(WorkflowStage).min(1).max(30),
  stageRuns: z.array(WorkflowStageRun),
  // 已完成阶段的结果，按阶段 id 索引（与 stageRuns 中的 result 保持一致）。
  results: z.record(z.string(), z.string()).default({}),
  errors: z.array(WorkflowError).default([]),
  // 启动时解析后的输入值（输入项默认值已填入）。
  inputs: z.record(z.string(), z.string()).default({}),
  status: WorkflowRunStatus,
  // 运行级别的错误；阶段自身的错误在 errors 和 stageRuns 里。
  error: z.string().nullable().default(null),
  startedAt: z.number(),
  endedAt: z.number().nullable(),
  updatedAt: z.number()
})
export type WorkflowRun = z.infer<typeof WorkflowRun>
