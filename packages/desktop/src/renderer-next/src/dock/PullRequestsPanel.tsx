import { useCallback, useEffect, useState } from 'react'
import { mergeMethodsFor, type PullRequestAutomation, type PullRequestCheck, type PullRequestComment, type PullRequestDraft, type PullRequestEligibility, type PullRequestLink, type PullRequestMergeMethod, type PullRequestReview, type RpcConnection } from '@antumi/protocol'
import { Icon } from '../ui/Icon'
import { confirmAction } from '../ui/confirm'
import { PrReview } from './PrReview'
import { PrReviewGuide } from './PrReviewGuide'
import { openBrowserTab } from './browser-focus'
import './pr-automation.css'
import { AutoGrowTextarea } from '../ui/AutoGrowTextarea'

const checkTone: Record<string, string> = {
  success: 'ok',
  failure: 'bad',
  running: 'warn',
  queued: 'warn',
  skipped: '',
  neutral: ''
}

// 检查状态以文字说明，不只靠颜色；窄栏里也能一眼看出是失败还是仍在运行。
const checkStateLabel: Record<PullRequestCheck['state'], string> = {
  queued: '排队',
  running: '运行中',
  success: '通过',
  failure: '失败',
  skipped: '跳过',
  neutral: '中性'
}

const MERGE_METHOD_LABEL = { squash: '压缩合并', merge: '创建合并提交', rebase: '变基合并' } as const

const blockerLabel: Record<string, string> = {
  'not-github': '远端不是支持的代码托管',
  'detached-head': '当前是分离头指针',
  auth: '没有托管平台的凭据',
  'head-is-default': '当前分支就是默认分支',
  'existing-pr': '这个分支已有 PR',
  dirty: '还有未提交改动',
  'no-commits': '没有可提交的 commit',
  'base-missing': '目标分支不在远端'
}

const mergeMethodLabel: Record<PullRequestMergeMethod, string> = {
  squash: '压缩合并',
  merge: '合并提交',
  rebase: '变基合并'
}

const reviewStateLabel: Record<PullRequestReview['state'], string> = {
  approved: '通过',
  changes_requested: '要求修改',
  commented: '评论'
}

// One display thread: a review with its inline comments, or comments on the same diff line, or a
// conversation comment. Grouping is by reviewId first, then path and line, so a thread reads as the
// reviewer wrote it.
type ReviewThread = {
  key: string
  kind: 'review' | 'diff' | 'conversation'
  author: string
  state: PullRequestReview['state'] | null
  path: string | null
  line: number | null
  resolved: boolean | null
  body: string
  comments: PullRequestComment[]
  at: number
}

function resolvedOf(comments: readonly PullRequestComment[]): boolean | null {
  if (comments.some((comment) => comment.resolved === false)) return false
  if (comments.length > 0 && comments.every((comment) => comment.resolved === true)) return true
  return null
}

function reviewThreads(reviews: readonly PullRequestReview[], comments: readonly PullRequestComment[]): ReviewThread[] {
  const taken = new Set<string>()
  const threads: ReviewThread[] = reviews.map((review) => {
    const inline = comments.filter((comment) => comment.reviewId === review.id)
    for (const comment of inline) taken.add(comment.id)
    return {
      key: `review:${review.id}`,
      kind: 'review',
      author: review.author,
      state: review.state,
      path: null,
      line: null,
      resolved: resolvedOf(inline),
      body: review.body,
      comments: inline,
      at: review.submittedAt
    }
  })
  const loose = new Map<string, ReviewThread>()
  for (const comment of comments) {
    if (taken.has(comment.id)) continue
    if (comment.path !== null) {
      const key = `diff:${comment.path}:${comment.line ?? ''}`
      const existing = loose.get(key)
      if (existing) {
        existing.comments.push(comment)
        existing.resolved = resolvedOf(existing.comments)
        continue
      }
      loose.set(key, {
        key,
        kind: 'diff',
        author: comment.author,
        state: null,
        path: comment.path,
        line: comment.line,
        resolved: resolvedOf([comment]),
        body: '',
        comments: [comment],
        at: comment.createdAt
      })
      continue
    }
    loose.set(`comment:${comment.id}`, {
      key: `comment:${comment.id}`,
      kind: 'conversation',
      author: comment.author,
      state: null,
      path: null,
      line: null,
      resolved: resolvedOf([comment]),
      body: '',
      comments: [comment],
      at: comment.createdAt
    })
  }
  return [...threads, ...loose.values()].sort((left, right) => left.at - right.at)
}

// The task's pull requests, creation and merge, and the one-click handoff that puts a failing
// check or a review back in front of the agent with its context.
export function PullRequestsPanel({
  rpc,
  conversationId,
  taskId,
  notify
}: {
  rpc: RpcConnection
  conversationId: string
  taskId: string
  notify: (message: string) => void
}) {
  const [links, setLinks] = useState<PullRequestLink[]>([])
  const [eligibility, setEligibility] = useState<PullRequestEligibility[]>([])
  const [automation, setAutomation] = useState<PullRequestAutomation[]>([])
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState<string | null>(null)
  const [createFor, setCreateFor] = useState<PullRequestEligibility | null>(null)
  const [bases, setBases] = useState<string[]>([])
  const [base, setBase] = useState('')
  const [title, setTitle] = useState('')
  const [body, setBody] = useState('')
  const [draft, setDraft] = useState(false)
  const [creating, setCreating] = useState(false)
  const [view, setView] = useState<'overview' | 'guide' | 'review'>('overview')
  const [guideRepoPath, setGuideRepoPath] = useState('')
  // 旧 core 没有重跑 RPC；只在这个 core 明确声明能力时才显示入口。
  const rerunSupported = rpc.features.includes('pull-request-check-rerun')
  const guideSupported = rpc.features.includes('pull-request-review-guide')
  // 评审动作（线程、回复、解决、行内评论、提交）由 core 声明；旧 core 不显示入口。
  const reviewSupported = rpc.features.includes('pull-request-review-actions')

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const [list, checks, settings] = await Promise.all([
        rpc.call('pullRequests.list', { taskId }),
        rpc.call('pullRequests.check', { taskId }),
        // An older core has no automation RPC; the panel then simply shows no switches.
        rpc.call('pullRequests.automation', { taskId }).catch((): PullRequestAutomation[] => [])
      ])
      setLinks(list)
      setEligibility(checks)
      setAutomation(settings)
    } catch (error) {
      notify(`读取 PR 失败：${error instanceof Error ? error.message : String(error)}`)
    } finally {
      setLoading(false)
    }
  }, [rpc, taskId, notify])

  useEffect(() => {
    void load()
  }, [load])

  // 选中项跟随 PR 列表变化：被解除关联或换任务时，不保留一个已不存在的仓库路径。
  useEffect(() => {
    setGuideRepoPath((current) => links.some((link) => link.repoPath === current) ? current : (links[0]?.repoPath ?? ''))
  }, [links])

  // 向托管平台重新读取检查状态，而不是只重读 core 里的旧快照。
  const refreshChecks = async () => {
    if (busy !== null) return
    setBusy('refresh')
    try {
      const fresh = await rpc.call('pullRequests.refresh', { taskId })
      setLinks(fresh)
      await load()
    } catch (error) {
      notify(`刷新检查失败：${error instanceof Error ? error.message : String(error)}`)
    } finally {
      setBusy(null)
    }
  }

  useEffect(() => {
    let disposed = false
    const offLinks = rpc.on('pullRequests.changed', (event) => {
      if (!disposed && event.taskId === taskId) setLinks(event.links)
    })
    const offAutomation = rpc.on('pullRequests.automationChanged', (event) => {
      if (!disposed && event.taskId === taskId) setAutomation(event.states)
    })
    void rpc.call('pullRequests.watch', { taskId, open: true }).catch(() => null)
    return () => {
      disposed = true
      offLinks()
      offAutomation()
      void rpc.call('pullRequests.watch', { taskId, open: false }).catch(() => null)
    }
  }, [rpc, taskId])

  const draftFor = async (entry: PullRequestEligibility, branch: string) => {
    if (!branch) return
    setCreating(true)
    try {
      const next: PullRequestDraft = await rpc.call('pullRequests.draft', { taskId, repoPath: entry.repoPath, base: branch })
      setTitle(next.title)
      setBody(next.body)
    } catch (error) {
      notify(`生成 PR 草稿失败：${error instanceof Error ? error.message : String(error)}`)
    } finally {
      setCreating(false)
    }
  }

  const startCreate = async (entry: PullRequestEligibility) => {
    setCreateFor(entry)
    setTitle('')
    setBody('')
    setDraft(entry.draftDefault === true)
    const branch = entry.base ?? entry.baseFallback ?? ''
    setBase(branch)
    const list: string[] = await rpc
      .call('pullRequests.baseBranches', { taskId, repoPath: entry.repoPath })
      .catch((): string[] => [])
    setBases(list)
    const chosen = list.includes(branch) ? branch : (list[0] ?? branch)
    setBase(chosen)
    if (chosen) void draftFor(entry, chosen)
  }

  const create = async () => {
    if (!createFor || !base || !title.trim() || !createFor.headBranch) return
    setCreating(true)
    try {
      const link = await rpc.call('pullRequests.create', {
        taskId,
        repoPath: createFor.repoPath,
        base,
        title: title.trim(),
        body,
        draft,
        from: createFor.headBranch
      })
      setLinks((current) => [link, ...current.filter((each) => each.number !== link.number || each.repoPath !== link.repoPath)])
      setCreateFor(null)
      notify(`已创建 PR #${link.number}`)
      await load()
    } catch (error) {
      notify(`创建 PR 失败：${error instanceof Error ? error.message : String(error)}`)
    } finally {
      setCreating(false)
    }
  }

  const merge = async (link: PullRequestLink, method: 'squash' | 'merge' | 'rebase') => {
    if (!link.status?.headSha || busy) return
    const confirmed = await confirmAction({
      title: `合并 #${link.number}（${MERGE_METHOD_LABEL[method]}）？`,
      description: '合并会立即更新远端分支，无法在 Assay 中撤销。',
      confirmLabel: '合并 PR',
      danger: true
    })
    if (!confirmed) return
    setBusy(`merge:${link.repoPath}`)
    try {
      const next = await rpc.call('pullRequests.merge', {
        taskId,
        repoPath: link.repoPath,
        method,
        expectedHeadSha: link.status.headSha
      })
      setLinks((current) => current.map((each) => (each.repoPath === next.repoPath ? next : each)))
      notify(`已合并 #${next.number}`)
      await load()
    } catch (error) {
      notify(`合并失败：${error instanceof Error ? error.message : String(error)}`)
    } finally {
      setBusy(null)
    }
  }

  const unlink = async (link: PullRequestLink) => {
    const confirmed = await confirmAction({
      title: `解除 #${link.number} 的关联？`,
      description: '只会解除这个任务与 PR 的关联，远端 PR 不受影响，之后可以重新关联。',
      confirmLabel: '解除关联'
    })
    if (!confirmed) return
    setBusy(`unlink:${link.repoPath}`)
    try {
      await rpc.call('pullRequests.unlink', { taskId, repoPath: link.repoPath })
      setLinks((current) => current.filter((each) => each.repoPath !== link.repoPath))
      notify('已取消 PR 关联')
    } catch (error) {
      notify(`取消关联失败：${error instanceof Error ? error.message : String(error)}`)
    } finally {
      setBusy(null)
    }
  }

  // 只重跑失败的检查；core 判断该托管平台能否就地重跑，不能时给出明确原因。
  const rerun = async (link: PullRequestLink, failed: readonly PullRequestCheck[]) => {
    if (!rerunSupported || !failed.length || busy) return
    setBusy(`rerun:${link.repoPath}`)
    try {
      const next = await rpc.call('pullRequests.rerunChecks', {
        taskId,
        repoPath: link.repoPath,
        ids: failed.map((check) => check.id)
      })
      setLinks((current) => current.map((each) => (each.repoPath === next.repoPath ? next : each)))
      notify(`已请求重跑 ${failed.length} 项失败检查`)
      await load()
    } catch (error) {
      notify(`重跑检查失败：${error instanceof Error ? error.message : String(error)}`)
    } finally {
      setBusy(null)
    }
  }

  const handoff = async (link: PullRequestLink, kind: 'checks' | 'reviews' | 'conflicts', ids: string[]) => {
    if (!ids.length || busy) return
    setBusy(`${kind}:${link.repoPath}`)
    try {
      await rpc.call('pullRequests.handoff', { taskId, repoPath: link.repoPath, kind, ids })
      notify(kind === 'checks' ? '已把失败检查交给 Agent' : kind === 'reviews' ? '已把评审意见交给 Agent' : '已把合并冲突交给 Agent')
    } catch (error) {
      notify(`回传失败：${error instanceof Error ? error.message : String(error)}`)
    } finally {
      setBusy(null)
    }
  }

  const saveAutomation = async (link: PullRequestLink, patch: { mergeEnabled?: boolean; mergeMethod?: PullRequestMergeMethod; handoffChecks?: boolean; handoffReviews?: boolean; handoffConflicts?: boolean }) => {
    if (busy) return
    setBusy(`automation:${link.repoPath}`)
    try {
      const next = await rpc.call('pullRequests.setAutomation', { taskId, repoPath: link.repoPath, ...patch })
      setAutomation((current) => current.some((state) => state.repoPath === next.repoPath)
        ? current.map((state) => (state.repoPath === next.repoPath ? next : state))
        : [...current, next])
    } catch (error) {
      notify(`保存自动化设置失败：${error instanceof Error ? error.message : String(error)}`)
    } finally {
      setBusy(null)
    }
  }

  const creatable = eligibility.filter((entry) => !entry.blocker && !entry.existing && entry.headBranch)
  const blocked = eligibility.filter((entry) => entry.blocker && !entry.existing)
  const guideLink = links.find((link) => link.repoPath === guideRepoPath) ?? links[0] ?? null

  return (
    <div className="panel" data-active="true">
      <div className="section-label">
        拉取请求
        {guideSupported || reviewSupported ? (
          <div className="pr-panel-tabs" role="tablist" aria-label="拉取请求视图">
            <button
              type="button"
              role="tab"
              aria-selected={view === 'overview'}
              className={view === 'overview' ? 'active' : undefined}
              onClick={() => setView('overview')}
            >
              概览
            </button>
            {guideSupported ? (
              <button
                type="button"
                role="tab"
                aria-selected={view === 'guide'}
                className={view === 'guide' ? 'active' : undefined}
                onClick={() => setView('guide')}
              >
                导览
              </button>
            ) : null}
            {reviewSupported ? (
              <button
                type="button"
                role="tab"
                aria-selected={view === 'review'}
                className={view === 'review' ? 'active' : undefined}
                onClick={() => setView('review')}
              >
                评审
              </button>
            ) : null}
          </div>
        ) : null}
        {view === 'overview' ? (
          <button type="button" className="btn small ghost right" disabled={loading || busy !== null} onClick={() => void refreshChecks()}>
            {busy === 'refresh' ? '刷新中…' : '刷新检查'}
          </button>
        ) : null}
      </div>

      {view === 'guide' ? (
        guideLink ? (
          <>
            {links.length > 1 ? (
              <div className="pr-guide-picker" role="tablist" aria-label="选择 PR">
                {links.map((link) => (
                  <button
                    key={link.repoPath}
                    type="button"
                    role="tab"
                    aria-selected={link.repoPath === guideLink.repoPath}
                    className={link.repoPath === guideLink.repoPath ? 'active' : undefined}
                    onClick={() => setGuideRepoPath(link.repoPath)}
                  >
                    #{link.number} {link.status?.title ?? link.headBranch}
                  </button>
                ))}
              </div>
            ) : null}
            <PrReviewGuide rpc={rpc} taskId={taskId} link={guideLink} supported={guideSupported} />
          </>
        ) : (
          <div className="note dock-empty">这个任务还没有关联的 PR，暂时没有可审阅的导览。</div>
        )
      ) : view === 'review' ? (
        guideLink ? (
          <>
            {links.length > 1 ? (
              <div className="pr-guide-picker" role="tablist" aria-label="选择 PR">
                {links.map((link) => (
                  <button
                    key={link.repoPath}
                    type="button"
                    role="tab"
                    aria-selected={link.repoPath === guideLink.repoPath}
                    className={link.repoPath === guideLink.repoPath ? 'active' : undefined}
                    onClick={() => setGuideRepoPath(link.repoPath)}
                  >
                    #{link.number} {link.status?.title ?? link.headBranch}
                  </button>
                ))}
              </div>
            ) : null}
            <PrReview
              rpc={rpc}
              taskId={taskId}
              link={guideLink}
              notify={notify}
              onRefresh={() => void load()}
            />
          </>
        ) : (
          <div className="note dock-empty">这个任务还没有关联的 PR，暂时没有可评审的线程。</div>
        )
      ) : (
        <>
      {createFor ? (
        <div className="pr-create">
          <div className="pr-create-head">
            <strong>新建 PR · {createFor.headBranch}</strong>
            <button type="button" className="icon-btn tiny" aria-label="取消新建 PR" onClick={() => setCreateFor(null)}>
              ×
            </button>
          </div>
          <label>
            目标分支
            <select value={base} onChange={(event) => {
              setBase(event.target.value)
              void draftFor(createFor, event.target.value)
            }}>
              {bases.map((each) => (
                <option key={each} value={each}>{each}</option>
              ))}
            </select>
          </label>
          <input className="real-input" value={title} onChange={(event) => setTitle(event.target.value)} placeholder="PR 标题" />
          <AutoGrowTextarea className="real-input" rows={5} maxHeight={360} value={body} onChange={(event) => setBody(event.target.value)} placeholder="PR 描述" />
          <label className="pr-create-draft">
            <input type="checkbox" checked={draft} onChange={(event) => setDraft(event.target.checked)} />
            创建为草稿
          </label>
          <div className="pr-actions">
            <button type="button" className="btn primary" disabled={creating || !title.trim() || !base} onClick={() => void create()}>
              {creating ? '创建中…' : '创建 PR'}
            </button>
            <button type="button" className="btn ghost" disabled={creating} onClick={() => void draftFor(createFor, base)}>
              重新生成描述
            </button>
          </div>
        </div>
      ) : null}

      {creatable.length ? (
        <div className="real-stack">
          {creatable.map((entry) => (
            <div className="pr-card" key={entry.repoPath}>
              <div className="pr-head">
                <strong>{entry.headBranch} → {entry.base ?? entry.baseFallback ?? '默认分支'}</strong>
                <button type="button" className="btn small primary" onClick={() => void startCreate(entry)}>
                  新建 PR
                </button>
              </div>
              {entry.needsPush ? <div className="pr-meta">创建时会先推送这个分支。</div> : null}
            </div>
          ))}
        </div>
      ) : null}

      {links.length ? (
        <div className="real-stack">
          {links.map((link) => {
            const checks = link.status?.checks ?? []
            const reviews = link.status?.reviews ?? []
            const comments = link.status?.comments ?? []
            const failed = checks.filter((check) => check.state === 'failure')
            const threads = reviewThreads(reviews, comments)
            const auto = automation.find((state) => state.repoPath === link.repoPath) ?? null
            const latest = auto?.activity.at(-1) ?? null
            return (
              <div className="pr-card" key={`${link.repoPath}:${link.number}`}>
                <div className="pr-head">
                  <span className={`pr-state ${link.status?.state === 'merged' ? 'merged' : link.status?.state === 'closed' ? 'closed' : 'open'}`}>
                    {link.status?.state === 'merged' ? '已合并' : link.status?.state === 'closed' ? '已关闭' : '开放'}
                  </span>
                  <strong>
                    #{link.number} {link.status?.title ?? link.headBranch}
                  </strong>
                  <button
                    type="button"
                    className="btn small ghost"
                    onClick={() => {
                      void rpc
                        .call('browser.newTab', { conversationId, url: link.url })
                        .then((tab) => openBrowserTab(tab.id))
                        .catch(() => window.open(link.url, '_blank'))
                    }}
                  >
                    打开
                  </button>
                </div>
                <div className="pr-meta mono">
                  {link.headBranch} → {link.base}
                  {link.problem ? ` · ${link.problem.message}` : ''}
                </div>
                {checks.length ? (
                  <div className="pr-checks">
                    {checks.slice(0, 8).map((check) => (
                      <span key={check.id} className={`pr-check ${checkTone[check.state] ?? ''}`} title={`${check.name} · ${checkStateLabel[check.state] ?? check.state}`}>
                        <span className="state-dot" />
                        <span className="pr-check-name">{check.name}</span>
                        <span className="pr-check-state">{checkStateLabel[check.state] ?? check.state}</span>
                      </span>
                    ))}
                    {checks.length > 8 ? <span className="pr-meta">另有 {checks.length - 8} 项</span> : null}
                  </div>
                ) : null}
                {threads.length ? (
                  <div className="pr-threads">
                    <div className="pr-threads-head">
                      评审线程
                      <span>{threads.length}</span>
                    </div>
                    {threads.map((thread) => (
                      <div key={thread.key} className={`pr-thread ${thread.state ?? ''}${thread.resolved === true ? ' resolved' : ''}`}>
                        <div className="pr-thread-head">
                          <span className="pr-thread-author">{thread.author}</span>
                          {thread.state ? <span className={`pr-thread-state ${thread.state}`}>{reviewStateLabel[thread.state]}</span> : null}
                          {thread.path ? (
                            <span className="pr-thread-path mono">{thread.path}{thread.line ? `:${thread.line}` : ''}</span>
                          ) : null}
                          {thread.resolved !== null ? (
                            <span className={`pr-thread-resolved ${thread.resolved ? 'ok' : 'warn'}`}>{thread.resolved ? '已解决' : '未解决'}</span>
                          ) : null}
                        </div>
                        {thread.body ? (
                          <p className="pr-thread-body">{thread.body.length > 600 ? `${thread.body.slice(0, 600)}…` : thread.body}</p>
                        ) : null}
                        {thread.comments.length ? (
                          <div className="pr-thread-comments">
                            {thread.comments.map((comment) => (
                              <div key={comment.id} className="pr-thread-comment">
                                <div className="pr-thread-comment-head">
                                  <span>{comment.author}</span>
                                  {comment.path ? (
                                    <span className="mono">{comment.path}{comment.line ? `:${comment.line}` : ''}</span>
                                  ) : null}
                                  {comment.resolved !== null ? (
                                    <span className={comment.resolved ? 'ok' : 'warn'}>{comment.resolved ? '已解决' : '未解决'}</span>
                                  ) : null}
                                </div>
                                <p>{comment.body.length > 600 ? `${comment.body.slice(0, 600)}…` : comment.body}</p>
                              </div>
                            ))}
                          </div>
                        ) : null}
                      </div>
                    ))}
                    <div className="note">暂不支持在 Assay 内回复评审；请到 GitHub / GitLab 的 PR 页面回复。</div>
                  </div>
                ) : null}
                {auto ? (
                  <div className="pr-automation">
                    <div className="pr-automation-row">
                      <label className="pr-switch">
                        <input
                          type="checkbox"
                          checked={auto.mergeEnabled}
                          disabled={busy !== null}
                          onChange={(event) => void saveAutomation(link, { mergeEnabled: event.target.checked })}
                        />
                        检查通过后自动合并
                      </label>
                      {auto.mergeEnabled ? (
                        <select
                          aria-label="自动合并方式"
                          value={auto.mergeMethod}
                          disabled={busy !== null}
                          onChange={(event) => {
                            const method = mergeMethodsFor(link.repo.host).find((each) => each === event.target.value)
                            if (method) void saveAutomation(link, { mergeMethod: method })
                          }}
                        >
                          {mergeMethodsFor(link.repo.host).map((method) => (
                            <option key={method} value={method}>{mergeMethodLabel[method]}</option>
                          ))}
                        </select>
                      ) : null}
                    </div>
                    <div className="pr-automation-row">
                      <label className="pr-switch">
                        <input
                          type="checkbox"
                          checked={auto.handoffChecks}
                          disabled={busy !== null}
                          onChange={(event) => void saveAutomation(link, { handoffChecks: event.target.checked })}
                        />
                        检查失败自动交给 Agent
                      </label>
                    </div>
                    <div className="pr-automation-row">
                      <label className="pr-switch">
                        <input
                          type="checkbox"
                          checked={Boolean(auto.handoffReviews)}
                          disabled={busy !== null}
                          onChange={(event) => void saveAutomation(link, { handoffReviews: event.target.checked })}
                        />
                        评审要求修改或新增意见自动交给 Agent
                      </label>
                    </div>
                    <div className="pr-automation-row">
                      <label className="pr-switch">
                        <input
                          type="checkbox"
                          checked={Boolean(auto.handoffConflicts)}
                          disabled={busy !== null}
                          onChange={(event) => void saveAutomation(link, { handoffConflicts: event.target.checked })}
                        />
                        合并冲突自动交给 Agent 解决
                      </label>
                    </div>
                    <div className={`pr-automation-status ${latest?.outcome ?? ''}`}>
                      {latest
                        ? latest.message
                        : auto.mergeEnabled || auto.handoffChecks || auto.handoffReviews || Boolean(auto.handoffConflicts)
                          ? '已开启，等待下一次检查、评审或冲突状态。'
                          : '自动化关闭；开启后 core 才会合并或回传。'}
                    </div>
                    {auto.activity.length > 1 ? (
                      <ul className="pr-automation-log">
                        {auto.activity.slice(0, -1).slice(-4).reverse().map((event, index) => (
                          <li key={`${event.at}:${index}`}>
                            {new Date(event.at).toLocaleTimeString()} · {event.message}
                          </li>
                        ))}
                      </ul>
                    ) : null}
                  </div>
                ) : null}
                <div className="pr-actions">
                  {link.status?.state === 'open' && link.status.headSha ? (
                    <>
                      <button type="button" className="btn small" disabled={busy !== null} onClick={() => void merge(link, 'squash')}>
                        压缩合并
                      </button>
                      <button type="button" className="btn small ghost" disabled={busy !== null} onClick={() => void merge(link, 'merge')}>
                        合并提交
                      </button>
                      <button type="button" className="btn small ghost" disabled={busy !== null} onClick={() => void merge(link, 'rebase')}>
                        变基合并
                      </button>
                    </>
                  ) : null}
                  {rerunSupported && failed.length ? (
                    <button
                      type="button"
                      className="btn small"
                      disabled={busy !== null}
                      onClick={() => void rerun(link, failed)}
                      title="让托管平台重新运行失败的检查"
                    >
                      {busy === `rerun:${link.repoPath}` ? '重跑中…' : '重跑失败检查'}
                    </button>
                  ) : null}
                  <button
                    type="button"
                    className="btn small"
                    disabled={!failed.length || busy !== null}
                    onClick={() => void handoff(link, 'checks', failed.map((check) => check.id))}
                  >
                    失败检查给 Agent
                  </button>
                  <button type="button" className="btn small ghost" disabled={busy !== null} onClick={() => void unlink(link)}>
                    取消关联
                  </button>
                  <button
                    type="button"
                    className="btn small"
                    disabled={!reviews.length || busy !== null}
                    onClick={() => void handoff(link, 'reviews', reviews.map((review) => review.id))}
                  >
                    <Icon name="check" size={11} />
                    评审意见给 Agent
                  </button>
                  {link.status?.mergeable === 'conflicting' ? (
                    <button
                      type="button"
                      className="btn small"
                      disabled={busy !== null || !link.status.headSha}
                      onClick={() => void handoff(link, 'conflicts', [link.status?.headSha ?? 'conflict'])}
                    >
                      合并冲突给 Agent
                    </button>
                  ) : null}
                </div>
              </div>
            )
          })}
        </div>
      ) : null}

      {!links.length && !creatable.length ? (
        <div className="note dock-empty">{loading ? '正在读取 PR…' : '这个任务还没有关联的 PR。'}</div>
      ) : null}
      {blocked.length ? (
        <div className="note">
          {blocked.map((entry) => `${entry.headBranch ?? entry.repoPath}：${blockerLabel[entry.blocker ?? ''] ?? entry.blocker}`).join('；')}
        </div>
      ) : null}
        </>
      )}
    </div>
  )
}
