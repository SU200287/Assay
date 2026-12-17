import { useEffect, useRef, useState } from 'react'
import type { SplitPlan, SplitProjectBrief } from '@antumi/protocol'
import {
  existingWorkIdFor,
  existingWorkOptionsFor,
  groupQuestionTexts,
  mergeSplitGroups,
  removeSplitGroup,
  renameSplitGroup,
  setSplitGroupDoneMeans,
  setSplitGroupDestination,
  setSplitGroupExistingWork,
  setSplitGroupProject,
  setSplitGroupWorkspace,
  setSplitSharedBrief,
  splitPlanProblem
} from './split-actions'
import './split-preview.css'

export type SplitPreviewProps = {
  /** 为 null 且 loading 为 true 时显示分析中；分析完成且需要拆分时传入计划。 */
  plan: SplitPlan | null
  loading?: boolean
  busy?: boolean
  error?: string | null
  onChange: (plan: SplitPlan) => void
  onConfirm: () => void
  onSendWithout: () => void
  onCancel: () => void
  /** 计划因来源变化而过期时，重新生成分组预览。 */
  onRefresh?: () => void
  /** 保存项目级长期背景；返回保存后的记录（用于更新版本号做并发校验）。 */
  onSaveProjectBrief?: (text: string, expectedVersion: number | null) => Promise<SplitProjectBrief>
}

function workKindLabel(kind: SplitPlan['existingWork'][number]['kind']): string {
  if (kind === 'conversation') return '会话'
  if (kind === 'task') return '任务工作区'
  return '已有工作区'
}

/**
 * 批量问题拆分预览：展示分组、目标项目、已有工作复用、完成标准与长期背景，
 * 支持改名、合并、删除和切换。创建会话和发送由父组件调用 core RPC 完成。
 */
export function SplitPreview({
  plan,
  loading = false,
  busy = false,
  error = null,
  onChange,
  onConfirm,
  onSendWithout,
  onCancel,
  onRefresh,
  onSaveProjectBrief
}: SplitPreviewProps) {
  const dialogRef = useRef<HTMLDivElement>(null)
  const upstreamBrief = plan?.projectBrief?.text ?? ''
  const upstreamVersion = plan?.projectBrief?.version ?? null
  const briefPath = plan?.projectBrief?.projectPath ?? plan?.projects[0]?.path ?? null
  const [projectBriefDraft, setProjectBriefDraft] = useState(upstreamBrief)
  const [briefVersion, setBriefVersion] = useState(upstreamVersion)
  const [briefSaving, setBriefSaving] = useState(false)
  const [briefError, setBriefError] = useState<string | null>(null)
  const [briefSaved, setBriefSaved] = useState(false)

  // 弹层出现时把焦点移入对话框，避免键盘输入继续落到后方输入框里。
  useEffect(() => {
    dialogRef.current?.focus()
  }, [plan])

  // 项目背景随项目或已保存版本变化同步；只编辑本次共享背景时不会覆盖正在输入的长期背景。
  useEffect(() => {
    setProjectBriefDraft(upstreamBrief)
    setBriefVersion(upstreamVersion)
    setBriefError(null)
    setBriefSaved(false)
  }, [briefPath, upstreamBrief, upstreamVersion])

  useEffect(() => {
    if (busy) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        onCancel()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [busy, onCancel])

  const saveProjectBrief = async () => {
    if (!onSaveProjectBrief || !briefPath || briefSaving) return
    setBriefSaving(true)
    setBriefError(null)
    setBriefSaved(false)
    try {
      const saved = await onSaveProjectBrief(projectBriefDraft, briefVersion)
      setBriefVersion(saved.version)
      setBriefSaved(true)
    } catch (reason) {
      setBriefError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setBriefSaving(false)
    }
  }

  if (!plan) {
    return (
      <div className="split-preview-backdrop" role="presentation">
        <div
          ref={dialogRef}
          className="split-preview"
          role="dialog"
          aria-modal="true"
          aria-label="拆分问题到多个会话"
          tabIndex={-1}
        >
          <div className="split-preview-loading" aria-busy={loading}>
            <span className="step-spinner" aria-hidden="true" />
            <span>正在分析问题分组…</span>
          </div>
          <footer className="split-preview-actions">
            <button type="button" className="btn ghost" onClick={onCancel}>
              取消
            </button>
          </footer>
        </div>
      </div>
    )
  }

  const problem = splitPlanProblem(plan)
  const newCount = plan.groups.filter((group) => group.destination === 'new').length

  return (
    <div className="split-preview-backdrop" role="presentation">
      <div
        ref={dialogRef}
        className="split-preview"
        role="dialog"
        aria-modal="true"
        aria-label="拆分问题到多个会话"
        tabIndex={-1}
      >
        <header className="split-preview-head">
          <div>
            <h2>拆分问题</h2>
            <p>相关的问题留在同一会话，独立的问题拆到新会话或复用已有工作；需要改代码的组可使用独立 worktree。</p>
          </div>
        </header>

        <label className="split-preview-brief">
          <span>本次公共背景（发送给新会话，可留空）</span>
          <textarea
            value={plan.sharedBrief}
            rows={2}
            maxLength={4000}
            disabled={busy}
            placeholder="例如：都在同一个仓库，重点检查登录流程；不要写分支或会话进度"
            onChange={(event) => onChange(setSplitSharedBrief(plan, event.target.value))}
          />
        </label>

        {onSaveProjectBrief ? (
          <section className="split-project-brief" aria-label="项目长期背景">
            <label className="split-preview-brief">
              <span>项目长期背景（保存后用于该项目以后拆分的新会话；不要写实时状态）</span>
              <textarea
                value={projectBriefDraft}
                rows={2}
                maxLength={4000}
                disabled={busy || briefSaving || !briefPath}
                placeholder="例如：项目术语、常见约束、验证注意事项"
                onChange={(event) => {
                  setProjectBriefDraft(event.target.value)
                  setBriefSaved(false)
                  setBriefError(null)
                }}
              />
            </label>
            <div className="split-project-brief-actions">
              <span className="split-group-hint">{briefPath ?? '没有项目，无法保存项目背景'}</span>
              <span className="split-project-brief-status">
                {briefSaved ? `已保存（v${briefVersion ?? 1}）` : null}
                {briefError ? <span className="split-error">{briefError}</span> : null}
              </span>
              <button
                type="button"
                className="split-link-button"
                disabled={busy || briefSaving || !briefPath}
                onClick={() => void saveProjectBrief()}
              >
                {briefSaving ? '正在保存…' : '保存项目背景'}
              </button>
            </div>
          </section>
        ) : null}

        <div className="split-preview-groups">
          {plan.groups.map((group, index) => {
            const previous = plan.groups[index - 1]
            const projectOption = plan.projects.find((project) => project.path === group.projectPath)
            const worktreeAvailable = projectOption
              ? projectOption.worktreeAvailable
              : plan.worktree.available
            const worktreeReason = projectOption?.worktreeReason ?? plan.worktree.reason
            const workOptions = existingWorkOptionsFor(plan, group.projectPath)
            const selectedWork = existingWorkIdFor(plan, group)
            const selectedWorkEntry = plan.existingWork.find((work) => work.id === selectedWork)
            return (
              <section className="split-group" key={group.id} aria-label={`分组 ${index + 1}`}>
                <div className="split-group-head">
                  <input
                    className="split-group-title"
                    value={group.title}
                    maxLength={40}
                    disabled={busy}
                    aria-label="分组标题"
                    onChange={(event) => onChange(renameSplitGroup(plan, group.id, event.target.value))}
                  />
                  <div className="split-group-tools">
                    {previous ? (
                      <button
                        type="button"
                        className="split-link-button"
                        disabled={busy}
                        onClick={() => onChange(mergeSplitGroups(plan, previous.id, group.id))}
                      >
                        合并到上一组
                      </button>
                    ) : null}
                    {plan.groups.length > 1 ? (
                      <button
                        type="button"
                        className="split-link-button danger"
                        disabled={busy}
                        onClick={() => onChange(removeSplitGroup(plan, group.id))}
                      >
                        删除
                      </button>
                    ) : null}
                  </div>
                </div>

                <div className="split-group-options">
                  <div className="split-segmented" role="group" aria-label="去向">
                    <button
                      type="button"
                      aria-pressed={group.destination === 'main'}
                      disabled={busy}
                      onClick={() => onChange(setSplitGroupDestination(plan, group.id, 'main'))}
                    >
                      留在主会话
                    </button>
                    <button
                      type="button"
                      aria-pressed={group.destination === 'new'}
                      disabled={busy}
                      onClick={() => onChange(setSplitGroupDestination(plan, group.id, 'new'))}
                    >
                      新会话
                    </button>
                  </div>

                  {group.destination === 'new' && plan.projects.length > 1 ? (
                    <label className="split-select-field">
                      <span>目标项目</span>
                      <select
                        value={group.projectPath}
                        disabled={busy}
                        aria-label="目标项目"
                        onChange={(event) => onChange(setSplitGroupProject(plan, group.id, event.target.value))}
                      >
                        {plan.projects.map((project) => (
                          <option key={project.path} value={project.path}>
                            {project.name}
                          </option>
                        ))}
                      </select>
                    </label>
                  ) : null}

                  {group.destination === 'new' && workOptions.length > 0 ? (
                    <label className="split-select-field">
                      <span>已有工作/会话</span>
                      <select
                        value={selectedWork}
                        disabled={busy}
                        aria-label="已有工作或会话"
                        onChange={(event) =>
                          onChange(setSplitGroupExistingWork(plan, group.id, event.target.value || null))
                        }
                      >
                        <option value="">新建（按下方工作区设置）</option>
                        {workOptions.map((work) => (
                          <option key={work.id} value={work.id}>
                            {workKindLabel(work.kind)} · {work.title}（{work.state}{work.pr ? ` · PR ${work.pr}` : ''}）
                          </option>
                        ))}
                      </select>
                    </label>
                  ) : null}

                  {group.destination === 'new' && !selectedWork ? (
                    <div className="split-segmented" role="group" aria-label="工作区">
                      <button
                        type="button"
                        aria-pressed={group.workspace === 'shared'}
                        disabled={busy}
                        onClick={() => onChange(setSplitGroupWorkspace(plan, group.id, 'shared'))}
                      >
                        共享目录
                      </button>
                      <button
                        type="button"
                        aria-pressed={group.workspace === 'worktree'}
                        disabled={busy || !worktreeAvailable}
                        title={!worktreeAvailable ? worktreeReason ?? '当前配置不能创建 worktree' : undefined}
                        onClick={() => onChange(setSplitGroupWorkspace(plan, group.id, 'worktree'))}
                      >
                        独立 worktree
                      </button>
                    </div>
                  ) : null}

                  {group.needsCodeChange ? <span className="split-tag">改代码</span> : null}
                  {selectedWorkEntry?.conversationId ? (
                    <span className="split-tag reuse">复用已有会话</span>
                  ) : null}
                  {selectedWorkEntry && !selectedWorkEntry.conversationId ? (
                    <span className="split-tag reuse">复用已有工作区</span>
                  ) : null}
                </div>

                {selectedWorkEntry ? (
                  <small className="split-group-hint">
                    {selectedWorkEntry.conversationId
                      ? `将把这组问题发送到已有会话「${selectedWorkEntry.title}」，不新建会话。`
                      : `将在已有工作区 ${selectedWorkEntry.workspacePath ?? ''} 中新开会话，不创建新 worktree。`}
                  </small>
                ) : null}
                {group.destination === 'new' && !selectedWork && !worktreeAvailable && group.workspace === 'shared' ? (
                  <small className="split-group-hint">{worktreeReason ?? '当前配置不能创建 worktree，将使用共享目录'}</small>
                ) : null}

                <label className="split-group-done">
                  <span>完成标准</span>
                  <textarea
                    value={group.doneMeans}
                    rows={1}
                    maxLength={600}
                    disabled={busy}
                    placeholder="例如：给出根因、涉及文件、验证结果和未验证项"
                    onChange={(event) =>
                      onChange(setSplitGroupDoneMeans(plan, group.id, event.target.value))
                    }
                  />
                </label>

                <div className="split-group-questions">
                  {groupQuestionTexts(plan, group).map((text, questionIndex) => (
                    <p key={`${group.id}:${questionIndex}`}>{text}</p>
                  ))}
                </div>
              </section>
            )
          })}
        </div>

        {error || problem ? (
          <div className="split-preview-message" role="alert">
            <span>{error ?? problem}</span>
            {error && onRefresh ? (
              <button type="button" className="split-link-button" disabled={busy} onClick={onRefresh}>
                重新生成
              </button>
            ) : null}
          </div>
        ) : null}

        <footer className="split-preview-actions">
          <button type="button" className="btn ghost" disabled={busy} onClick={onCancel}>
            取消
          </button>
          <div className="split-preview-actions-main">
            <button type="button" className="btn" disabled={busy} onClick={onSendWithout}>
              不拆分，直接发送
            </button>
            <button
              type="button"
              className="btn primary"
              disabled={busy || problem !== null}
              onClick={onConfirm}
            >
              {busy ? '正在创建会话…' : newCount > 0 ? `确认拆分（${newCount} 个新会话）` : '确认发送'}
            </button>
          </div>
        </footer>
      </div>
    </div>
  )
}
