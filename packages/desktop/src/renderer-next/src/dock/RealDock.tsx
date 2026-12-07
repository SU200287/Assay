import { useCallback, useEffect, useState } from 'react'
import type { ChatItem, FolderChanges, ProjectHead, TaskCheck } from '@antumi/protocol'
import { useCore } from '../core/core'
import { Icon } from '../ui/Icon'

type Tab = 'turn' | 'files' | 'git' | 'check'

const tabs: { id: Tab; label: string }[] = [
  { id: 'turn', label: '本轮' },
  { id: 'files', label: '文件' },
  { id: 'git', label: 'Git' },
  { id: 'check', label: '检查' }
]

const changeLabel: Record<string, string> = {
  added: '新增',
  modified: '修改',
  deleted: '删除',
  renamed: '重命名',
  untracked: '未跟踪'
}

const checkLabel: Record<string, string> = {
  passed: '通过',
  failed: '失败',
  stopped: '已停止',
  stale: '已过期'
}

function ToolRow({ item }: { item: Extract<ChatItem, { kind: 'tool' }> }) {
  return (
    <div className="real-tool">
      <span className="mono">{item.name}</span>
      <span className="real-text">{item.title}</span>
      <span className={`status ${item.status === 'failed' ? 'bad' : item.status === 'running' ? 'warn' : 'ok'}`}>
        {item.status}
      </span>
    </div>
  )
}

export function RealDock() {
  const rpc = useCore((state) => state.rpc)
  const activeId = useCore((state) => state.activeId)
  const conversations = useCore((state) => state.conversations)
  const items = useCore((state) => (state.activeId ? (state.itemsByConversation[state.activeId] ?? []) : []))
  const [tab, setTab] = useState<Tab>('turn')
  const [changes, setChanges] = useState<FolderChanges[] | null>(null)
  const [branches, setBranches] = useState<ProjectHead[] | null>(null)
  const [checks, setChecks] = useState<TaskCheck[] | null>(null)
  const [diff, setDiff] = useState<{ path: string; text: string; truncated: boolean } | null>(null)
  const [loading, setLoading] = useState(false)
  const conversation = conversations.find((each) => each.id === activeId)

  const reload = useCallback(async () => {
    if (!rpc || !activeId) return
    setLoading(true)
    const [nextChanges, nextBranches] = await Promise.all([
      rpc.call('conversations.changes', { id: activeId }).catch(() => null),
      rpc.call('conversations.branches', { id: activeId }).catch(() => null)
    ])
    const taskId = conversation?.taskId
    const nextChecks = taskId ? await rpc.call('tasks.checks', { id: taskId }).catch(() => null) : null
    setChanges(nextChanges)
    setBranches(nextBranches)
    setChecks(nextChecks)
    setLoading(false)
  }, [rpc, activeId, conversation?.taskId])

  useEffect(() => {
    setChanges(null)
    setBranches(null)
    setChecks(null)
    setDiff(null)
    void reload()
  }, [reload])

  const openDiff = async (project: string, file: string) => {
    if (!rpc || !activeId) return
    const result = await rpc.call('conversations.diff', { id: activeId, project, file }).catch(() => null)
    setDiff(result ? { path: file, text: result.diff, truncated: result.truncated } : null)
  }

  const latestTurn = [...items].reverse().find((item) => item.kind === 'turn')
  const tools = items.filter((item): item is Extract<ChatItem, { kind: 'tool' }> => item.kind === 'tool')
  const replies = items.filter((item): item is Extract<ChatItem, { kind: 'assistant' }> => item.kind === 'assistant')
  const latestReply = replies.at(-1)
  const changedFiles = (changes ?? []).flatMap((folder) => folder.files)
  const commits = (changes ?? []).flatMap((folder) => folder.commits ?? [])
  const running = items.some(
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
                <span>改动文件</span>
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
                {tools.length ? tools.map((item) => <ToolRow key={`${item.stageId}:${item.id}`} item={item} />) : <div className="note">这一回合还没有工具调用。</div>}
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
                <div className="note">没有未提交改动。</div>
              )}
            </div>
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
                  {diff.text.split('\n').map((line, index) => (
                    <div key={index} className={line.startsWith('+') && !line.startsWith('+++') ? 'add' : line.startsWith('-') && !line.startsWith('---') ? 'del' : ''}>
                      {line || ' '}
                    </div>
                  ))}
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
                    <div className="note">没有未提交改动。</div>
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
      </div>
    </aside>
  )
}
