import { useCallback, useEffect, useState } from 'react'
import {
  AGENT_KINDS,
  AgentCallWorkspace,
  AgentKind,
  WorkflowApproval,
  WorkflowStageMode,
  WorkflowStagePermission,
  agentDescriptor,
  type Workflow,
  type WorkflowInput,
  type WorkflowRun,
  type WorkflowRunStatus,
  type WorkflowStage,
  type WorkflowStageStatus
} from '@antumi/protocol'
import { useCore } from '../core/core'
import { confirmAction } from '../ui/confirm'
import './workflow.css'
import { AutoGrowTextarea } from '../ui/AutoGrowTextarea'

// 工作流面板：可挂载组件，不依赖 App 的路由或状态。它只通过 core 的 workflows.* RPC
// 读写定义与运行，阶段编辑不触碰 AgentPanel / RealDock 等既有界面。

const runStatusLabel: Record<WorkflowRunStatus, string> = {
  running: '执行中',
  awaiting_approval: '等待审批',
  completed: '已完成',
  failed: '失败',
  cancelled: '已取消'
}

const stageStatusLabel: Record<WorkflowStageStatus, string> = {
  pending: '待执行',
  waiting_approval: '等待审批',
  running: '执行中',
  completed: '完成',
  failed: '失败',
  cancelled: '已取消'
}

type Draft = {
  id?: string
  name: string
  description: string
  inputs: WorkflowInput[]
  stages: WorkflowStage[]
}

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error))

// 运行耗时在继续执行时按当前时间计算；已结束时停在 endedAt。
function formatElapsed(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return '—'
  const seconds = Math.round(ms / 1000)
  if (seconds < 60) return `${seconds}s`
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return seconds % 60 ? `${minutes}m ${seconds % 60}s` : `${minutes}m`
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`
}

function runElapsed(run: WorkflowRun): string {
  return formatElapsed((run.endedAt ?? Date.now()) - run.startedAt)
}

let stageSeq = 0
// 稳定且唯一的阶段 id；用户不直接编辑它，重命名不会破坏已有运行。
function blankStage(name: string): WorkflowStage {
  stageSeq += 1
  return {
    id: `stage-${Date.now().toString(36)}-${stageSeq}`,
    name,
    agent: 'claude',
    profileId: null,
    model: null,
    effort: null,
    modelProvider: null,
    permission: 'readOnly',
    workspace: 'shared',
    promptTemplate: '',
    mode: 'sequential',
    approval: 'none',
    dependsOn: []
  }
}

function blankDraft(): Draft {
  return { name: '', description: '', inputs: [], stages: [blankStage('阶段 1')] }
}

function draftOf(workflow: Workflow): Draft {
  return {
    id: workflow.id,
    name: workflow.name,
    description: workflow.description,
    inputs: workflow.inputs,
    stages: workflow.stages
  }
}

function startValues(workflow: Workflow, typed: Record<string, string>): Record<string, string> {
  const values: Record<string, string> = {}
  for (const input of workflow.inputs) values[input.key] = typed[input.key] ?? input.default
  return values
}

export function WorkflowPanel({ conversationId, onClose }: { conversationId: string; onClose?: () => void }) {
  const rpc = useCore((state) => state.rpc)
  // 新 core 才支持阶段重试/单阶段取消；连接旧 core 时隐藏这些按钮，避免调用不存在的 RPC。
  const stageControls = rpc?.features.includes('workflow-stage-controls') === true
  const [workflows, setWorkflows] = useState<Workflow[]>([])
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [draft, setDraft] = useState<Draft | null>(null)
  const [runs, setRuns] = useState<WorkflowRun[]>([])
  const [typedInputs, setTypedInputs] = useState<Record<string, string>>({})
  const [saving, setSaving] = useState(false)
  // 正在等待某个操作返回，避免重复点击；值同时标识操作对象。
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const selected = workflows.find((workflow) => workflow.id === selectedId) ?? null

  useEffect(() => {
    if (!rpc) return
    let disposed = false
    void rpc
      .call('workflows.list', {})
      .then((list) => {
        if (disposed) return
        setWorkflows(list)
        setSelectedId((current) => current ?? list[0]?.id ?? null)
      })
      .catch((reason) => {
        if (!disposed) setError(messageOf(reason))
      })
    return () => {
      disposed = true
    }
  }, [rpc])

  // 选中项变化或列表刷新后，用已保存的定义重置编辑区。selectedId 为空表示正在新建，
  // 此时保留 create() 刚放好的草稿，避免把编辑区清空。
  useEffect(() => {
    if (selectedId === null) return
    const workflow = workflows.find((each) => each.id === selectedId)
    if (workflow) {
      setDraft(draftOf(workflow))
      setTypedInputs(Object.fromEntries(workflow.inputs.map((input) => [input.key, input.default])))
    }
  }, [selectedId, workflows])

  const loadRuns = useCallback(() => {
    if (!rpc || selectedId === null) return
    void rpc
      .call('workflows.runs', { workflowId: selectedId, limit: 20 })
      .then(setRuns)
      .catch(() => {})
  }, [rpc, selectedId])

  useEffect(() => {
    if (selectedId === null) {
      setRuns([])
      return
    }
    loadRuns()
    // 主路径是 workflows.changed；低频轮询只作断线或漏通知时的兜底。
    const timer = window.setInterval(loadRuns, 10_000)
    return () => window.clearInterval(timer)
  }, [selectedId, loadRuns])

  // core 在每次运行落库后广播；只处理当前工作流，其他工作流的运行在切换时查询。
  useEffect(() => {
    if (!rpc) return
    let disposed = false
    const off = rpc.on('workflows.changed', ({ run }) => {
      if (disposed) return
      setRuns((current) => {
        if (current.some((each) => each.id === run.id)) {
          return current.map((each) => (each.id === run.id ? run : each))
        }
        return run.workflowId === selectedId ? [run, ...current] : current
      })
    })
    return () => {
      disposed = true
      off()
    }
  }, [rpc, selectedId])

  const create = () => {
    setSelectedId(null)
    setDraft(blankDraft())
    setTypedInputs({})
    setRuns([])
    setError(null)
  }

  const save = async () => {
    if (!rpc || !draft) return
    if (draft.name.trim() === '') {
      setError('请填写工作流名称')
      return
    }
    if (draft.stages.some((stage) => stage.name.trim() === '' || stage.promptTemplate.trim() === '')) {
      setError('每个阶段都需要名称和提示词')
      return
    }
    setSaving(true)
    setError(null)
    try {
      const saved = await rpc.call('workflows.save', {
        id: draft.id,
        name: draft.name,
        description: draft.description,
        inputs: draft.inputs,
        stages: draft.stages
      })
      setWorkflows((current) => {
        const at = current.findIndex((workflow) => workflow.id === saved.id)
        if (at < 0) return [saved, ...current]
        return current.map((workflow) => (workflow.id === saved.id ? saved : workflow))
      })
      setSelectedId(saved.id)
      setDraft(draftOf(saved))
    } catch (reason) {
      setError(messageOf(reason))
    } finally {
      setSaving(false)
    }
  }

  const remove = async () => {
    if (!rpc || !draft?.id) return
    const confirmed = await confirmAction({
      title: `删除工作流「${draft.name || '未命名工作流'}」？`,
      description: '工作流定义会删除，无法恢复；已有运行记录会保留，但不能再从这个工作流发起新的运行。',
      confirmLabel: '删除工作流',
      danger: true
    })
    if (!confirmed) return
    setSaving(true)
    setError(null)
    try {
      await rpc.call('workflows.remove', { id: draft.id })
      const remaining = workflows.filter((workflow) => workflow.id !== draft.id)
      setWorkflows(remaining)
      setSelectedId(remaining[0]?.id ?? null)
      setDraft(null)
    } catch (reason) {
      setError(messageOf(reason))
    } finally {
      setSaving(false)
    }
  }

  const start = async () => {
    if (!rpc || !selected) return
    setBusy('start')
    setError(null)
    try {
      const run = await rpc.call('workflows.start', {
        workflowId: selected.id,
        conversationId,
        inputs: startValues(selected, typedInputs)
      })
      setRuns((current) => [run, ...current.filter((each) => each.id !== run.id)])
    } catch (reason) {
      setError(messageOf(reason))
    } finally {
      setBusy(null)
    }
  }

  const decide = async (run: WorkflowRun, stageId: string, decision: 'approve' | 'reject') => {
    if (!rpc) return
    setBusy(`${run.id}:${stageId}`)
    setError(null)
    try {
      const updated = await rpc.call('workflows.approve', { runId: run.id, stageId, decision })
      setRuns((current) => current.map((each) => (each.id === updated.id ? updated : each)))
    } catch (reason) {
      setError(messageOf(reason))
    } finally {
      setBusy(null)
    }
  }

  const cancelRun = async (run: WorkflowRun) => {
    if (!rpc) return
    setBusy(run.id)
    setError(null)
    try {
      const updated = await rpc.call('workflows.cancel', { runId: run.id })
      setRuns((current) => current.map((each) => (each.id === updated.id ? updated : each)))
    } catch (reason) {
      setError(messageOf(reason))
    } finally {
      setBusy(null)
    }
  }

  const retryStage = async (run: WorkflowRun, stageId: string) => {
    if (!rpc || !stageControls) return
    setBusy(`${run.id}:${stageId}`)
    setError(null)
    try {
      const updated = await rpc.call('workflows.retry', { runId: run.id, stageId })
      setRuns((current) => current.map((each) => (each.id === updated.id ? updated : each)))
    } catch (reason) {
      setError(messageOf(reason))
    } finally {
      setBusy(null)
    }
  }

  const resumeRun = async (run: WorkflowRun) => {
    if (!rpc || !stageControls) return
    setBusy(run.id)
    setError(null)
    try {
      const updated = await rpc.call('workflows.resume', { runId: run.id })
      setRuns((current) => current.map((each) => (each.id === updated.id ? updated : each)))
    } catch (reason) {
      setError(messageOf(reason))
    } finally {
      setBusy(null)
    }
  }

  const cancelStage = async (run: WorkflowRun, stageId: string, stageName: string) => {
    if (!rpc || !stageControls) return
    const confirmed = await confirmAction({
      title: `停止阶段「${stageName}」？`,
      description: '这个阶段和同一次运行里其他未结束的阶段都会停止，已完成阶段的结果保留。之后可以恢复运行。',
      confirmLabel: '停止阶段',
      danger: true
    })
    if (!confirmed) return
    setBusy(`${run.id}:${stageId}`)
    setError(null)
    try {
      const updated = await rpc.call('workflows.cancelStage', { runId: run.id, stageId })
      setRuns((current) => current.map((each) => (each.id === updated.id ? updated : each)))
    } catch (reason) {
      setError(messageOf(reason))
    } finally {
      setBusy(null)
    }
  }

  const updateStage = (index: number, patch: Partial<WorkflowStage>) => {
    setDraft((current) => current === null
      ? current
      : { ...current, stages: current.stages.map((stage, at) => (at === index ? { ...stage, ...patch } : stage)) })
  }

  const addStage = () => {
    setDraft((current) => current === null
      ? current
      : { ...current, stages: [...current.stages, blankStage(`阶段 ${current.stages.length + 1}`)] })
  }

  const removeStage = (index: number) => {
    setDraft((current) => {
      if (current === null) return current
      const removed = current.stages[index]
      if (!removed) return current
      return {
        ...current,
        // 同时清掉其他阶段对它的显式依赖，避免保存时报“依赖不存在的阶段”。
        stages: current.stages
          .filter((_stage, at) => at !== index)
          .map((stage) => ({ ...stage, dependsOn: stage.dependsOn.filter((id) => id !== removed.id) }))
      }
    })
  }

  const updateInput = (index: number, patch: Partial<WorkflowInput>) => {
    setDraft((current) => current === null
      ? current
      : { ...current, inputs: current.inputs.map((input, at) => (at === index ? { ...input, ...patch } : input)) })
  }

  const addInput = () => {
    setDraft((current) => current === null
      ? current
      : {
          ...current,
          inputs: [...current.inputs, { key: `input${current.inputs.length + 1}`, label: '', default: '', required: false }]
        })
  }

  const removeInput = (index: number) => {
    setDraft((current) => current === null
      ? current
      : { ...current, inputs: current.inputs.filter((_input, at) => at !== index) })
  }

  return (
    <section className="workflow-panel" aria-label="工作流">
      <header className="workflow-head">
        <div className="workflow-head-text">
          <strong>工作流</strong>
          <span>多阶段 Agent 编排</span>
        </div>
        <div className="workflow-head-actions">
          <button type="button" className="workflow-button workflow-button-ghost" onClick={create}>
            新建
          </button>
          {onClose ? (
            <button type="button" className="workflow-button workflow-button-ghost" onClick={onClose}>
              关闭
            </button>
          ) : null}
        </div>
      </header>

      {error ? (
        <div className="workflow-error" role="alert">
          {error}
        </div>
      ) : null}

      <div className="workflow-body">
        <aside className="workflow-list" aria-label="工作流列表">
          {workflows.map((workflow) => (
            <button
              key={workflow.id}
              type="button"
              className="workflow-list-item"
              data-active={workflow.id === selectedId ? 'true' : undefined}
              onClick={() => setSelectedId(workflow.id)}
            >
              <strong>{workflow.name}</strong>
              <span>
                {workflow.stages.length} 个阶段
                {workflow.description ? ` · ${workflow.description}` : ''}
              </span>
            </button>
          ))}
          {workflows.length === 0 ? <p className="workflow-empty">还没有工作流，点“新建”开始。</p> : null}
        </aside>

        <div className="workflow-main">
          {draft === null ? (
            <p className="workflow-empty">选择左侧工作流，或新建一个。</p>
          ) : (
            <>
              <div className="workflow-editor">
                <div className="workflow-fields">
                  <label className="workflow-field">
                    <span>名称</span>
                    <input
                      value={draft.name}
                      onChange={(event) => setDraft({ ...draft, name: event.target.value })}
                      placeholder="例如：发布前检查"
                    />
                  </label>
                  <label className="workflow-field">
                    <span>说明</span>
                    <input
                      value={draft.description}
                      onChange={(event) => setDraft({ ...draft, description: event.target.value })}
                      placeholder="这次编排做什么"
                    />
                  </label>
                </div>

                <section className="workflow-section">
                  <div className="workflow-section-head">
                    <h3>输入项</h3>
                    <button type="button" className="workflow-button workflow-button-ghost" onClick={addInput}>
                      添加输入
                    </button>
                  </div>
                  {draft.inputs.length === 0 ? <p className="workflow-hint">提示词里可用 {'{{key}}'} 引用输入。</p> : null}
                  {draft.inputs.map((input, index) => (
                    <div key={`${input.key}-${index}`} className="workflow-input-row">
                      <input
                        className="workflow-input-key"
                        value={input.key}
                        onChange={(event) => updateInput(index, { key: event.target.value })}
                        placeholder="key"
                      />
                      <input
                        value={input.label}
                        onChange={(event) => updateInput(index, { label: event.target.value })}
                        placeholder="显示名称"
                      />
                      <input
                        value={input.default}
                        onChange={(event) => updateInput(index, { default: event.target.value })}
                        placeholder="默认值"
                      />
                      <label className="workflow-check">
                        <input
                          type="checkbox"
                          checked={input.required}
                          onChange={(event) => updateInput(index, { required: event.target.checked })}
                        />
                        必填
                      </label>
                      <button type="button" className="workflow-button workflow-button-ghost" onClick={() => removeInput(index)}>
                        删除
                      </button>
                    </div>
                  ))}
                </section>

                <section className="workflow-section">
                  <div className="workflow-section-head">
                    <h3>阶段</h3>
                    <button type="button" className="workflow-button workflow-button-ghost" onClick={addStage}>
                      添加阶段
                    </button>
                  </div>
                  <div className="workflow-stages">
                    {draft.stages.map((stage, index) => (
                      <article key={stage.id} className="workflow-stage" data-mode={stage.mode}>
                        <div className="workflow-stage-head">
                          <span className="workflow-stage-index">{index + 1}</span>
                          <input
                            className="workflow-stage-name"
                            value={stage.name}
                            onChange={(event) => updateStage(index, { name: event.target.value })}
                            placeholder="阶段名称"
                          />
                          <select
                            value={stage.agent}
                            onChange={(event) => {
                              // 不用类型断言：只有合法 AgentKind 才写回草稿。
                              const parsed = AgentKind.safeParse(event.target.value)
                              if (parsed.success) updateStage(index, { agent: parsed.data })
                            }}
                          >
                            {AGENT_KINDS.map((agent) => (
                              <option key={agent} value={agent}>
                                {agentDescriptor(agent).label}
                              </option>
                            ))}
                          </select>
                          <select
                            value={stage.mode}
                            onChange={(event) => {
                              const parsed = WorkflowStageMode.safeParse(event.target.value)
                              if (parsed.success) updateStage(index, { mode: parsed.data })
                            }}
                          >
                            <option value="sequential">顺序</option>
                            <option value="parallel">并行</option>
                          </select>
                          <button type="button" className="workflow-button workflow-button-ghost" onClick={() => removeStage(index)}>
                            删除
                          </button>
                        </div>
                        <input
                          className="workflow-profile"
                          value={stage.profileId ?? ''}
                          onChange={(event) => updateStage(index, { profileId: event.target.value.trim() || null })}
                          placeholder="已保存智能体 ID（可选；留空按 Agent 直接调用）"
                        />
                        <div className="workflow-stage-options">
                          <label>
                            权限
                            <select
                              value={stage.permission ?? 'readOnly'}
                              onChange={(event) => {
                                const parsed = WorkflowStagePermission.safeParse(event.target.value)
                                if (parsed.success) updateStage(index, { permission: parsed.data })
                              }}
                              disabled={Boolean(stage.profileId)}
                              title={stage.profileId ? '已保存智能体沿用自己的权限设置' : undefined}
                            >
                              <option value="readOnly">只读</option>
                              <option value="develop">可修改</option>
                            </select>
                          </label>
                          <label>
                            工作区
                            <select
                              value={stage.workspace ?? 'shared'}
                              onChange={(event) => {
                                const parsed = AgentCallWorkspace.safeParse(event.target.value)
                                if (!parsed.success) return
                                updateStage(index, {
                                  workspace: parsed.data,
                                  // worktree 必须可写；直接调用时联动权限，避免保存后才发现无效。
                                  ...(parsed.data === 'worktree' && !stage.profileId ? { permission: 'develop' as const } : {})
                                })
                              }}
                            >
                              <option value="shared">共享目录</option>
                              <option value="worktree">独立 worktree</option>
                            </select>
                          </label>
                          <label className="workflow-stage-model">
                            模型
                            <input
                              value={stage.model ?? ''}
                              onChange={(event) => updateStage(index, { model: event.target.value.trim() || null })}
                              placeholder="留空用 Agent 默认模型"
                              disabled={Boolean(stage.profileId)}
                              title={stage.profileId ? '已保存智能体沿用自己的模型设置' : undefined}
                            />
                          </label>
                          <label className="workflow-stage-effort">
                            推理强度
                            <input
                              value={stage.effort ?? ''}
                              onChange={(event) => updateStage(index, { effort: event.target.value.trim() || null })}
                              placeholder="可选，例如 high"
                              disabled={Boolean(stage.profileId)}
                              title={stage.profileId ? '已保存智能体沿用自己的推理强度' : undefined}
                            />
                          </label>
                        </div>
                        {stage.workspace === 'worktree' ? (
                          <p className="workflow-hint">
                            独立 worktree 需要会话恰好绑定一个已提交的 Git 项目；阶段结果会带上分支和改动统计，供主会话合并。
                          </p>
                        ) : null}
                        <AutoGrowTextarea
                          maxHeight={320}
                          value={stage.promptTemplate}
                          onChange={(event) => updateStage(index, { promptTemplate: event.target.value })}
                          placeholder={'阶段提示词；可用 {{key}}、{{stage.<阶段 id>}} 引用输入和前序结果'}
                          rows={3}
                        />
                        <div className="workflow-stage-foot">
                          <label>
                            审批
                            <select
                              value={stage.approval}
                              onChange={(event) => {
                                const parsed = WorkflowApproval.safeParse(event.target.value)
                                if (parsed.success) updateStage(index, { approval: parsed.data })
                              }}
                            >
                              <option value="none">不审批</option>
                              <option value="before">阶段前</option>
                              <option value="after">阶段后</option>
                            </select>
                          </label>
                          <span>{stage.mode === 'parallel' ? '与同组阶段并发' : '等待上一组完成'}</span>
                        </div>
                      </article>
                    ))}
                  </div>
                </section>

                <div className="workflow-actions">
                  <button type="button" className="workflow-button" onClick={save} disabled={saving || !rpc}>
                    {saving ? '保存中…' : '保存'}
                  </button>
                  {draft.id ? (
                    <button type="button" className="workflow-button workflow-button-danger" onClick={remove} disabled={saving || !rpc}>
                      删除
                    </button>
                  ) : null}
                </div>
              </div>

              {selected ? (
                <section className="workflow-start">
                  <div className="workflow-section-head">
                    <h3>启动到当前会话</h3>
                    <span className="workflow-hint">使用已保存的定义</span>
                  </div>
                  {selected.inputs.length === 0 ? null : (
                    <div className="workflow-start-inputs">
                      {selected.inputs.map((input) => (
                        <label key={input.key} className="workflow-field">
                          <span>{input.label || input.key}</span>
                          <input
                            value={typedInputs[input.key] ?? input.default}
                            onChange={(event) => setTypedInputs({ ...typedInputs, [input.key]: event.target.value })}
                          />
                        </label>
                      ))}
                    </div>
                  )}
                  <button type="button" className="workflow-button" onClick={start} disabled={busy !== null || !rpc}>
                    启动工作流
                  </button>
                </section>
              ) : null}

              <section className="workflow-runs">
                <div className="workflow-section-head">
                  <h3>运行记录</h3>
                  <button type="button" className="workflow-button workflow-button-ghost" onClick={loadRuns} disabled={!rpc}>
                    刷新
                  </button>
                </div>
                {runs.length === 0 ? <p className="workflow-empty">还没有运行记录。</p> : null}
                {runs.map((run) => (
                  <article key={run.id} className="workflow-run" data-status={run.status}>
                    <header className="workflow-run-head">
                      <strong>{run.workflowName}</strong>
                      <span className="workflow-run-status">{runStatusLabel[run.status]}</span>
                      <span className="workflow-run-time">
                        {new Date(run.startedAt).toLocaleString('zh-CN', { hour12: false })}
                        <span className="workflow-run-elapsed"> · {runElapsed(run)}</span>
                      </span>
                      {run.status === 'running' || run.status === 'awaiting_approval' ? (
                        <button
                          type="button"
                          className="workflow-button workflow-button-ghost"
                          onClick={() => cancelRun(run)}
                          disabled={busy !== null || !rpc}
                        >
                          取消运行
                        </button>
                      ) : stageControls && (run.status === 'failed' || run.status === 'cancelled') ? (
                        <button
                          type="button"
                          className="workflow-button"
                          onClick={() => resumeRun(run)}
                          disabled={busy !== null || !rpc}
                          title="保留已完成阶段，其余未完成阶段重新执行"
                        >
                          恢复运行
                        </button>
                      ) : null}
                    </header>
                    {run.error ? <p className="workflow-run-error">{run.error}</p> : null}
                    <ol className="workflow-run-stages">
                      {run.stageRuns.map((stageRun) => {
                        const definition = run.stages.find((stage) => stage.id === stageRun.stageId)
                        const retryable = stageControls && (
                          stageRun.status === 'failed'
                          || stageRun.status === 'cancelled'
                          || (stageRun.status === 'waiting_approval' && definition?.approval === 'after')
                        )
                        const elapsed = stageRun.startedAt === null
                          ? null
                          : formatElapsed((stageRun.endedAt ?? Date.now()) - stageRun.startedAt)
                        return (
                          <li key={stageRun.stageId} className="workflow-run-stage" data-status={stageRun.status}>
                            <div className="workflow-run-stage-head">
                              <span className="workflow-run-stage-name">{stageRun.name}</span>
                              {stageRun.attempt > 0 ? <span className="workflow-run-stage-attempt">第 {stageRun.attempt + 1} 次</span> : null}
                              {elapsed ? <span className="workflow-run-stage-time">{elapsed}</span> : null}
                              <span className="workflow-run-stage-status">{stageStatusLabel[stageRun.status]}</span>
                              {stageRun.status === 'waiting_approval' ? (
                                <span className="workflow-approval-actions">
                                  <span className="workflow-approval-kind">{definition?.approval === 'after' ? '完成审批' : '启动审批'}</span>
                                  <button
                                    type="button"
                                    className="workflow-button"
                                    onClick={() => decide(run, stageRun.stageId, 'approve')}
                                    disabled={busy !== null || !rpc}
                                  >
                                    批准
                                  </button>
                                  <button
                                    type="button"
                                    className="workflow-button workflow-button-danger"
                                    onClick={() => decide(run, stageRun.stageId, 'reject')}
                                    disabled={busy !== null || !rpc}
                                  >
                                    拒绝
                                  </button>
                                </span>
                              ) : null}
                              {retryable ? (
                                <button
                                  type="button"
                                  className="workflow-button workflow-button-ghost"
                                  onClick={() => retryStage(run, stageRun.stageId)}
                                  disabled={busy !== null || !rpc}
                                  title={stageRun.status === 'waiting_approval' ? '不接受这个结果，重新执行阶段' : '重新执行这个阶段'}
                                >
                                  重试
                                </button>
                              ) : null}
                              {stageControls && stageRun.status === 'running' ? (
                                <button
                                  type="button"
                                  className="workflow-button workflow-button-danger"
                                  onClick={() => cancelStage(run, stageRun.stageId, stageRun.name)}
                                  disabled={busy !== null || !rpc}
                                >
                                  停止阶段
                                </button>
                              ) : null}
                            </div>
                            {stageRun.result ? <pre className="workflow-stage-result">{stageRun.result}</pre> : null}
                            {stageRun.error ? <p className="workflow-stage-error">{stageRun.error}</p> : null}
                          </li>
                        )
                      })}
                    </ol>
                  </article>
                ))}
              </section>
            </>
          )}
        </div>
      </div>
    </section>
  )
}
