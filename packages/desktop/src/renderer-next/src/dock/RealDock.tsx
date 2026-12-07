import { useCallback, useEffect, useRef, useState } from 'react'
import type { ChangedFile, ChatItem, Commit, ProjectBranches, ProjectHead, Task, TaskCheck } from '@antumi/protocol'
import { useCore } from '../core/core'
import { TerminalPanel } from './TerminalPanel'
import { BrowserPanel } from './BrowserPanel'
import { AgentPanel } from './AgentPanel'
import { toolIcon, toolLabel, toolStatusLabel } from '../ui/tool-label'
import { TracePanel } from './TracePanel'
import { ExplorerPanel } from './ExplorerPanel'
import { Icon } from '../ui/Icon'

type Tab = 'turn' | 'trace' | 'explorer' | 'files' | 'git' | 'check' | 'terminal' | 'browser' | 'agents' | 'accept'

type ChangeFolder = { path: string; branch: string | null; commits: Commit[]; files: ChangedFile[] }

const changeLabel: Record<string, string> = {
  added: '新增',
  modified: '修改',
  deleted: '删除',
  renamed: '重命名',
  untracked: '未跟踪'
}

const taskStatusLabel: Record<string, string> = {
  pending: '待开始',
  running: '进行中',
  review: '待验收',
  done: '已完成',
  abandoned: '已放弃'
}

const checkLabel: Record<string, string> = {
  passed: '通过',
  failed: '失败',
  stopped: '已停止',
  stale: '已过期'
}

function ToolRow({ item }: { item: Extract<ChatItem, { kind: 'tool' }> }) {
  return (
    <div className="real-tool" title={item.name}>
      <Icon name={toolIcon(item.name)} size={12} />
      <span className="tool-name">{toolLabel(item.name)}</span>
      <span className="real-text">{item.title}</span>
      <span className={`status ${item.status === 'failed' ? 'bad' : item.status === 'running' ? 'warn' : 'ok'}`}>
        {toolStatusLabel(item.status)}
      </span>
    </div>
  )
}

export function RealDock() {
  const rpc = useCore((state) => state.rpc)
  const activeId = useCore((state) => state.activeId)
  const conversations = useCore((state) => state.conversations)
  const items = useCore((state) => (state.activeId ? (state.itemsByConversation[state.activeId] ?? []) : []))
  const handoff = useCore((state) => state.handoff)
  const [tab, setTab] = useState<Tab>('turn')
  const [changes, setChanges] = useState<ChangeFolder[] | null>(null)
  const [branches, setBranches] = useState<ProjectHead[] | null>(null)
  const [branchOptions, setBranchOptions] = useState<ProjectBranches[] | null>(null)
  const [branchChoice, setBranchChoice] = useState('')
  const [checks, setChecks] = useState<TaskCheck[] | null>(null)
  const [task, setTask] = useState<Task | null>(null)
  const [redoReason, setRedoReason] = useState('')
  const [actionError, setActionError] = useState<string | null>(null)
  const [commitMessage, setCommitMessage] = useState('')
  const [gitBusy, setGitBusy] = useState(false)
  const [gitError, setGitError] = useState<string | null>(null)
  const [diff, setDiff] = useState<{ path: string; text: string; truncated: boolean } | null>(null)
  const [loading, setLoading] = useState(false)
  const reloadId = useRef(0)
  const conversation = conversations.find((each) => each.id === activeId)

  useEffect(() => {
    if (handoff && handoff.handoff.state !== 'done' && handoff.conversationId === activeId) setTab('browser')
  }, [handoff, activeId])
  const tabs: { id: Tab; label: string }[] = [
    { id: 'turn', label: '本轮' },
    { id: 'trace', label: '过程' },
    { id: 'explorer', label: '文件树' },
    { id: 'files', label: '文件' },
    { id: 'git', label: 'Git' },
    { id: 'check', label: '检查' },
    { id: 'terminal', label: '终端' },
    { id: 'browser', label: '浏览器' },
    { id: 'agents', label: '子执行' },
    ...(conversation?.taskId ? [{ id: 'accept' as const, label: '验收' }] : [])
  ]

  const reload = useCallback(async () => {
    if (!rpc || !activeId) return
    const id = ++reloadId.current
    setLoading(true)
    const taskId = conversation?.taskId
    const [rawChanges, nextBranches, nextBranchOptions] = await Promise.all([
      taskId
        ? rpc.call('tasks.changes', { id: taskId }).catch(() => null)
        : rpc.call('conversations.changes', { id: activeId }).catch(() => null),
      rpc.call('conversations.branches', { id: activeId }).catch(() => null),
      rpc.call('conversations.branchOptions', { id: activeId }).catch(() => null)
    ])
    const nextChanges = rawChanges?.map((folder) => ({ ...folder, commits: folder.commits ?? [] })) ?? null
    if (id !== reloadId.current) return
    const [nextChecks, nextTask] = taskId
      ? await Promise.all([
          rpc.call('tasks.checks', { id: taskId }).catch(() => null),
          rpc.call('tasks.get', { id: taskId }).catch(() => null)
        ])
      : [null, null]
    if (id !== reloadId.current) return
    setChanges(nextChanges)
    setBranches(nextBranches)
    setBranchOptions(nextBranchOptions)
    setChecks(nextChecks)
    setTask(nextTask)
    setLoading(false)
  }, [rpc, activeId, conversation?.taskId])

  useEffect(() => {
    if (tab === 'git' || tab === 'files' || tab === 'check' || tab === 'accept') void reload()
  }, [tab, reload])

  useEffect(() => {
    setChanges(null)
    setBranches(null)
    setChecks(null)
    setTask(null)
    setDiff(null)
    setActionError(null)
    setRedoReason('')
    setCommitMessage('')
    setGitError(null)
    setBranchChoice('')
    setBranchOptions(null)
    void reload()
  }, [reload])

  const submitTask = async () => {
    if (!rpc || !task) return
    setActionError(null)
    const next = await rpc.call('tasks.submit', { id: task.id }).catch((error) => {
      setActionError(error instanceof Error ? error.message : String(error))
      return null
    })
    if (next) {
      setTask(next)
      await reload()
    }
  }

  const acceptTask = async () => {
    if (!rpc || !task) return
    setActionError(null)
    const next = await rpc.call('tasks.move', { id: task.id, status: 'done' }).catch((error) => {
      setActionError(error instanceof Error ? error.message : String(error))
      return null
    })
    if (next) {
      setTask(next)
      await reload()
    }
  }

  const redoTask = async () => {
    if (!rpc || !task) return
    setActionError(null)
    const next = await rpc.call('tasks.redo', { id: task.id, reason: redoReason.trim() || undefined }).catch((error) => {
      setActionError(error instanceof Error ? error.message : String(error))
      return null
    })
    if (next) {
      setTask(next)
      setRedoReason('')
      await reload()
    }
  }

  useEffect(() => {
    const project = branchOptions?.[0]
    if (!project) return
    const currentRef = project.refs.find((ref) => ref === `refs/heads/${project.branch}`) ?? project.refs[0] ?? ''
    setBranchChoice((choice) => (choice && project.refs.includes(choice) ? choice : currentRef))
  }, [branchOptions])

  const switchBranch = () => {
    const project = branchOptions?.[0]
    if (!rpc || !activeId || !project || !branchChoice) return
    setGitBusy(true)
    setGitError(null)
    const nextName = branchChoice.replace(/^refs\/(heads|remotes)\//, '')
    setBranches((current) => current?.map((head) => (head.path === project.path ? { ...head, branch: nextName } : head)) ?? null)
    setBranchOptions((current) => current?.map((option) => (option.path === project.path ? { ...option, branch: nextName } : option)) ?? null)
    reloadId.current++
    void rpc
      .call('conversations.switchBranch', { id: activeId, project: project.path, ref: branchChoice })
      .catch((error) => setGitError(error instanceof Error ? error.message : String(error)))
      .finally(() => setGitBusy(false))
    // The checkout has moved even if a slow reply is still in flight; refresh independently.
    setTimeout(() => void reload(), 700)
  }

  const gitPath = branches?.[0]?.path ?? changes?.[0]?.path ?? conversation?.workspacePath ?? ''

  const commitChanges = async () => {
    if (!rpc || !activeId || !gitPath || !commitMessage.trim()) return
    setGitBusy(true)
    setGitError(null)
    try {
      await rpc.call('conversations.commit', { id: activeId, project: gitPath, message: commitMessage.trim() })
      setCommitMessage('')
      await reload()
    } catch (error) {
      setGitError(error instanceof Error ? error.message : String(error))
    } finally {
      setGitBusy(false)
    }
  }

  const pushChanges = async () => {
    if (!rpc || !activeId || !gitPath) return
    setGitBusy(true)
    setGitError(null)
    try {
      await rpc.call('conversations.push', { id: activeId, project: gitPath })
      await reload()
    } catch (error) {
      setGitError(error instanceof Error ? error.message : String(error))
    } finally {
      setGitBusy(false)
    }
  }

  const openDiff = async (project: string, file: string) => {
    if (!rpc || !activeId) return
    const result = conversation?.taskId
      ? await rpc.call('tasks.diff', { id: conversation.taskId, repo: project, file }).catch(() => null)
      : await rpc.call('conversations.diff', { id: activeId, project, file }).catch(() => null)
    setDiff(result ? { path: file, text: result.diff, truncated: result.truncated } : null)
  }

  const latestStageId = items.at(-1)?.stageId
  const currentItems = latestStageId ? items.filter((item) => item.stageId === latestStageId) : items
  const latestTurn = [...currentItems].reverse().find((item) => item.kind === 'turn')
  const tools = currentItems.filter((item): item is Extract<ChatItem, { kind: 'tool' }> => item.kind === 'tool')
  const replies = currentItems.filter((item): item is Extract<ChatItem, { kind: 'assistant' }> => item.kind === 'assistant')
  const latestReply = replies.at(-1)
  const changedFiles = (changes ?? []).flatMap((folder) => folder.files)
  const commits = (changes ?? []).flatMap((folder) => folder.commits ?? [])
  const canAct = Boolean(task && (task.status === 'review' || (task.status === 'running' && task.awaitingInput)))
  const running = currentItems.some(
    (item) => (item.kind === 'assistant' || item.kind === 'reasoning') && item.streaming
  )

  return (
    <aside className="dock" aria-label="工作台">
      <div className="dock-tabs" role="tablist" aria-label="右栏">
        {tabs.map((each) => (
          <button
            key={each.id}
            type="button"
            role="tab"
            className="dock-tab"
            aria-selected={tab === each.id}
            onClick={() => setTab(each.id)}
          >
            {each.label}
            {each.id === 'files' && changedFiles.length > 0 ? <span className="badge">{changedFiles.length}</span> : null}
            {each.id === 'check' && checks && checks.some((check) => check.status === 'failed') ? (
              <span className="badge warn">!</span>
            ) : null}
          </button>
        ))}
      </div>

      <div className="dock-head">
        <div className="dock-path">
          <Icon name="folder" size={12} />
          <span>{branches?.[0]?.path ?? conversation?.workspacePath ?? '项目'}</span>
        </div>
        <div className="dock-follow">
          <span className={`state-dot ${running ? 'run' : latestTurn?.state === 'failed' ? 'wait' : 'ok'}`} aria-hidden="true" />
          {running ? '本轮进行中' : latestTurn ? `本轮${latestTurn.state === 'failed' ? '失败' : '已完成'}` : '还没有回合'}
          <button type="button" className="icon-btn tiny" title="刷新" aria-label="刷新" onClick={() => void reload()}>
            <Icon name="refresh" size={12} />
          </button>
        </div>
      </div>

      <div className="dock-body">
        {tab === 'turn' ? (
          <div className="panel" data-active="true">
            <div className="real-stat-row">
              <div className="real-stat">
                <b>{tools.length}</b>
                <span>工具调用</span>
              </div>
              <div className="real-stat">
                <b>{changedFiles.length}</b>
                <span>{conversation?.taskId ? '任务改动' : '未提交改动'}</span>
              </div>
              <div className="real-stat">
                <b>{commits.length}</b>
                <span>提交</span>
              </div>
            </div>
            <div>
              <div className="section-label">
                本轮工具
                {loading ? <span className="right">读取中…</span> : null}
              </div>
              <div className="real-stack">
                {tools.length ? (
                  tools.map((item) => <ToolRow key={`${item.stageId}:${item.id}`} item={item} />)
                ) : (
                  <div className="note">这一回合还没有工具调用。</div>
                )}
              </div>
            </div>
            <div>
              <div className="section-label">最新回复</div>
              {latestReply ? <div className="reply real-reply">{latestReply.text}</div> : <div className="note">还没有回复。</div>}
            </div>
            <div>
              <div className="section-label">改动文件</div>
              {changedFiles.length ? (
                <div className="real-stack">
                  {changedFiles.slice(0, 8).map((file) => (
                    <div className="real-file" key={file.path}>
                      <span className="mono">{file.path}</span>
                      <span className="real-file-meta">
                        {changeLabel[file.kind] ?? file.kind}
                        {file.additions !== null ? ` +${file.additions}` : ''}
                        {file.deletions !== null ? ` −${file.deletions}` : ''}
                      </span>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="note">没有改动。</div>
              )}
            </div>
          </div>
        ) : null}

        {tab === 'trace' ? (
          <div className="panel" data-active="true">
            <TracePanel items={items} />
          </div>
        ) : null}

        {tab === 'explorer' && activeId ? (
          <div className="panel" data-active="true">
            <ExplorerPanel
              conversationId={activeId}
              root={conversation?.workspacePath ?? branches?.[0]?.path ?? ''}
            />
          </div>
        ) : null}

        {tab === 'files' ? (
          <div className="panel" data-active="true">
            {diff ? (
              <>
                <div className="diff-head">
                  <span className="diff-file">{diff.path}</span>
                  <button type="button" className="icon-btn tiny" onClick={() => setDiff(null)} aria-label="返回文件列表">
                    <Icon name="chevron" size={12} />
                  </button>
                </div>
                <pre className="real-diff">
                  {diff.text.split('\n').map((line, index) => {
                    const tone =
                      line.startsWith('+') && !line.startsWith('+++')
                        ? 'add'
                        : line.startsWith('-') && !line.startsWith('---')
                          ? 'del'
                          : ''
                    return (
                      <div key={index} className={tone}>
                        {line || ' '}
                      </div>
                    )
                  })}
                </pre>
                {diff.truncated ? <div className="note">差异过大，只显示前面部分。</div> : null}
              </>
            ) : changes && changes.length ? (
              changes.map((folder) => (
                <div key={folder.path}>
                  <div className="section-label">
                    <span className="mono">{folder.path}</span>
                    <span className="right">{folder.branch ?? '非 Git'}</span>
                  </div>
                  {folder.files.length ? (
                    <div className="real-stack">
                      {folder.files.map((file) => (
                        <button
                          type="button"
                          className="real-file real-file-btn"
                          key={file.path}
                          onClick={() => void openDiff(folder.path, file.path)}
                        >
                          <span className="mono">{file.path}</span>
                          <span className="real-file-meta">
                            {changeLabel[file.kind] ?? file.kind}
                            {file.additions !== null ? ` +${file.additions}` : ''}
                            {file.deletions !== null ? ` −${file.deletions}` : ''}
                          </span>
                        </button>
                      ))}
                    </div>
                  ) : (
                    <div className="note">没有改动。</div>
                  )}
                </div>
              ))
            ) : (
              <div className="note">{loading ? '正在读取改动…' : '这个会话没有可读的改动。'}</div>
            )}
          </div>
        ) : null}

        {tab === 'git' ? (
          <div className="panel" data-active="true">
            {branches && branches.length ? (
              branches.map((head) => (
                <div className="real-stat" key={head.path}>
                  <div className="mono real-branch">{head.branch ?? (head.detached ? 'detached' : '无分支')}</div>
                  <span>{head.path}</span>
                  <div className="note">
                    {head.ahead ? `领先 ${head.ahead} ` : ''}
                    {head.behind ? `落后 ${head.behind} ` : ''}
                    {head.changes !== undefined ? `${head.changes} 个改动` : ''}
                  </div>
                </div>
              ))
            ) : (
              <div className="note">{loading ? '正在读取分支…' : '没有 Git 信息。'}</div>
            )}
            {branchOptions?.[0]?.git ? (
              <div>
                <div className="section-label">分支</div>
                <div className="git-branch-row">
                  <select
                    className="real-input"
                    value={branchChoice}
                    onChange={(event) => setBranchChoice(event.target.value)}
                    aria-label="切换分支"
                    disabled={gitBusy}
                  >
                    {branchOptions[0].refs.map((ref) => (
                      <option key={ref} value={ref}>
                        {ref.replace(/^refs\/(heads|remotes)\//, '')}
                      </option>
                    ))}
                  </select>
                  <button type="button" className="btn" disabled={gitBusy || !branchChoice || branchChoice === `refs/heads/${branchOptions[0].branch}`} onClick={() => void switchBranch()}>
                    切换
                  </button>
                </div>
              </div>
            ) : null}
            <div>
              <div className="section-label">提交与推送</div>
              <input
                className="real-input"
                value={commitMessage}
                onChange={(event) => setCommitMessage(event.target.value)}
                placeholder={gitPath ? `提交信息：${gitPath.split(/[\\/]/).filter(Boolean).at(-1) ?? ''}` : '提交信息'}
                aria-label="提交信息"
                disabled={!gitPath || gitBusy}
              />
              <div className="plan-actions" style={{ marginTop: 6 }}>
                <button
                  type="button"
                  className="btn primary"
                  disabled={!gitPath || !commitMessage.trim() || gitBusy}
                  onClick={() => void commitChanges()}
                >
                  提交
                </button>
                <button type="button" className="btn" disabled={!gitPath || gitBusy} onClick={() => void pushChanges()}>
                  推送
                </button>
              </div>
              {gitError ? <div className="note real-error">{gitError}</div> : null}
            </div>
            <div>
              <div className="section-label">本轮提交</div>
              {commits.length ? (
                <div className="real-stack">
                  {commits.map((commit) => (
                    <div className="real-file" key={commit.sha}>
                      <span className="real-file-meta mono">{commit.sha.slice(0, 7)}</span>
                      <span className="real-text">{commit.subject}</span>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="note">本轮还没有提交。</div>
              )}
            </div>
          </div>
        ) : null}

        {tab === 'check' ? (
          <div className="panel" data-active="true">
            {conversation?.taskId ? (
              checks && checks.length ? (
                checks.map((check) => (
                  <div key={check.id} className="real-check">
                    <div className="real-check-head">
                      <span className={`status ${check.status === 'passed' ? 'ok' : check.status === 'failed' ? 'bad' : 'warn'}`}>
                        {checkLabel[check.status] ?? check.status}
                      </span>
                      <span className="mono">{check.command}</span>
                      <span className="right">{Math.round(check.durationMs / 1000)}s</span>
                    </div>
                    {check.output ? <pre className="real-output">{check.output.slice(0, 3000)}</pre> : null}
                  </div>
                ))
              ) : (
                <div className="note">{loading ? '正在读取检查…' : '还没有检查结果。'}</div>
              )
            ) : (
              <div className="note">这是自由聊天，没有任务检查项。任务会话的检查运行后会出现在这里。</div>
            )}
          </div>
        ) : null}

        {tab === 'agents' && activeId ? (
          <div className="panel real-agents-panel" data-active="true">
            <AgentPanel conversationId={activeId} />
          </div>
        ) : null}

        {tab === 'browser' && activeId ? (
          <div className="panel real-browser-panel" data-active="true">
            <BrowserPanel conversationId={activeId} />
          </div>
        ) : null}

        {tab === 'terminal' ? (
          <div className="panel real-terminal-panel" data-active="true">
            <TerminalPanel cwd={conversation?.workspacePath ?? branches?.[0]?.path ?? ''} conversationId={activeId ?? ''} />
          </div>
        ) : null}

        {tab === 'accept' ? (
          <div className="panel" data-active="true">
            <div className="real-stat-row">
              <div className="real-stat">
                <b>{task ? (taskStatusLabel[task.status] ?? task.status) : '—'}</b>
                <span>任务状态</span>
              </div>
              <div className="real-stat">
                <b>{checks?.length ?? 0}</b>
                <span>检查</span>
              </div>
              <div className="real-stat">
                <b>{commits.length}</b>
                <span>提交</span>
              </div>
            </div>
            <div className="note">验收是任务级的：Agent 停下后先提交验收，待验收时再接受完成；退回会让 Agent 按原因重做。</div>
            {actionError ? <div className="note real-error">{actionError}</div> : null}
            <div>
              <div className="section-label">退回原因（可选）</div>
              <input
                className="real-input"
                value={redoReason}
                onChange={(event) => setRedoReason(event.target.value)}
                placeholder="例如：缺少测试，或与需求不符"
              />
            </div>
            <div className="plan-actions">
              <button
                type="button"
                className="btn primary"
                disabled={!canAct}
                onClick={() => void (task?.status === 'review' ? acceptTask() : submitTask())}
              >
                {task?.status === 'review'
                  ? '接受并完成'
                  : task?.status === 'done'
                    ? '已完成'
                    : task?.status === 'abandoned'
                      ? '已放弃'
                      : task?.status === 'running' && !task.awaitingInput
                        ? '等待 Agent'
                        : '提交验收'}
              </button>
              <button
                type="button"
                className="btn"
                disabled={!task || !['review', 'done', 'abandoned'].includes(task.status)}
                onClick={() => void redoTask()}
              >
                退回重做
              </button>
            </div>
            {task?.status === 'running' && !task.awaitingInput ? <div className="note">Agent 还在执行；本轮结束后才能验收。</div> : null}
            {task?.status === 'running' && task.awaitingInput ? <div className="note">Agent 已停下，可以提交验收。</div> : null}
          </div>
        ) : null}
      </div>
    </aside>
  )
}
