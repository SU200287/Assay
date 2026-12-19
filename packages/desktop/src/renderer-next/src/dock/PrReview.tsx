import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type {
  PullRequestLink,
  PullRequestReviewCapabilities,
  PullRequestReviewFiles,
  PullRequestReviewLine,
  PullRequestReviewThread,
  PullRequestReviewThreads,
  PullRequestReviewVerdict,
  RpcConnection
} from '@antumi/protocol'
import {
  draftsOnOtherHead,
  loadReviewDrafts,
  reviewDraftKey,
  reviewDraftPayload,
  saveReviewDrafts,
  type PendingReviewDraft
} from './pr-review-drafts'
import './pr-review.css'
import { AutoGrowTextarea } from '../ui/AutoGrowTextarea'

const verdictLabel: Record<PullRequestReviewVerdict, string> = {
  comment: '评论',
  approve: '通过',
  'request-changes': '要求修改'
}

// How many diff rows a selected file draws at once. The full diff stays in the Diff view, which
// every path opens on the real line.
const MAX_FILE_ROWS = 400

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function shortSha(sha: string | null | undefined): string {
  return sha ? sha.slice(0, 10) : '—'
}

function hostName(link: PullRequestLink): string {
  return link.repo.host === 'gitlab' ? 'GitLab' : 'GitHub'
}

// The same event the conversation's change cards use; the dock opens the file and focuses the
// side and line when the diff has it.
function openDiff(project: string, file: string, line: number | null, side: 'new' | 'old'): void {
  window.dispatchEvent(
    new CustomEvent('assay:open-diff', {
      detail: { project, file, ...(line ? { line, side } : {}) }
    })
  )
}

function browserStorage(): Storage | null {
  try {
    return window.localStorage
  } catch {
    return null
  }
}

// A draft id only needs to be unique among this key's drafts; content-derived ids would collide.
function draftId(): string {
  return `draft-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}

function lineSide(line: PullRequestReviewLine): { side: 'new' | 'old'; number: number | null } {
  return line.kind === 'deletion'
    ? { side: 'old', number: line.oldLine }
    : { side: 'new', number: line.newLine }
}

function Unsupported({ children }: { children: ReactNode }) {
  return <div className="note pr-review-unsupported">{children}</div>
}

export function PrReview({
  rpc,
  taskId,
  link,
  notify,
  onRefresh
}: {
  rpc: RpcConnection
  taskId: string
  link: PullRequestLink
  notify: (message: string) => void
  onRefresh?: () => void
}) {
  const [threads, setThreads] = useState<PullRequestReviewThreads | null>(null)
  const [files, setFiles] = useState<PullRequestReviewFiles | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [filesError, setFilesError] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [drafts, setDrafts] = useState<PendingReviewDraft[]>([])
  const [verdict, setVerdict] = useState<PullRequestReviewVerdict>('comment')
  const [summary, setSummary] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [replying, setReplying] = useState<string | null>(null)
  const [replyText, setReplyText] = useState('')
  const [selectedFile, setSelectedFile] = useState('')
  const [commentLine, setCommentLine] = useState<{ path: string; oldPath?: string; line: number; side: 'new' | 'old'; oldLine?: number } | null>(null)
  const [commentText, setCommentText] = useState('')
  // Which key the drafts in state were loaded for. Saving only after that state catches up keeps
  // the first render from writing an empty list over drafts stored by the last session.
  const [draftsLoadedKey, setDraftsLoadedKey] = useState('')
  const mounted = useRef(true)
  const submittingRef = useRef(false)
  const storageKey = reviewDraftKey(taskId, link.repoPath, link.number)

  const load = useCallback(async (quiet = false) => {
    if (!quiet) setLoading(true)
    try {
      const nextThreads = await rpc.call('pullRequests.reviewThreads', { taskId, repoPath: link.repoPath })
      if (!mounted.current) return
      setThreads(nextThreads)
      setError(null)
      if (!nextThreads.capabilities.inlineComment) {
        setFiles(null)
        setFilesError(null)
        return
      }
      try {
        const nextFiles = await rpc.call('pullRequests.reviewFiles', { taskId, repoPath: link.repoPath })
        if (!mounted.current) return
        setFiles(nextFiles)
        setFilesError(null)
      } catch (failure) {
        if (!mounted.current) return
        setFiles(null)
        setFilesError(errorText(failure))
      }
    } catch (failure) {
      if (mounted.current) setError(errorText(failure))
    } finally {
      if (mounted.current && !quiet) setLoading(false)
    }
  }, [rpc, taskId, link.repoPath])

  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])

  // A new PR, or a newer head the panel learned about, is a new review: reload its threads.
  useEffect(() => {
    setLoading(true)
    void load()
  }, [load, link.number, link.status?.headSha])

  // Drafts are per PR and survive a reload; the head they were written on is kept with each.
  useEffect(() => {
    const stored = browserStorage()
    const loaded = stored ? loadReviewDrafts(stored, storageKey) : []
    setDrafts(loaded)
    setDraftsLoadedKey(storageKey)
    setCommentLine(null)
    setCommentText('')
  }, [storageKey])

  useEffect(() => {
    if (draftsLoadedKey !== storageKey) return
    const stored = browserStorage()
    if (stored) saveReviewDrafts(stored, storageKey, drafts)
  }, [drafts, draftsLoadedKey, storageKey])

  // Keep the chosen verdict on one the host accepts; GitLab has no request-changes here.
  useEffect(() => {
    const offered = threads?.capabilities.verdicts ?? []
    if (offered.length === 0) return
    setVerdict((current) => (offered.includes(current) ? current : offered[0] ?? 'comment'))
  }, [threads?.capabilities.verdicts])

  // The selected file follows the file list; a reload can drop the one that was open.
  useEffect(() => {
    const list = files?.files ?? []
    setSelectedFile((current) => (list.some((file) => file.path === current) ? current : (list[0]?.path ?? '')))
  }, [files])

  const headSha = threads?.headSha ?? link.status?.headSha ?? ''
  const capabilities: PullRequestReviewCapabilities | null = threads?.capabilities ?? null
  const staleDrafts = headSha ? draftsOnOtherHead(drafts, headSha) : drafts
  const file = files?.files.find((entry) => entry.path === selectedFile) ?? null

  const addDraft = () => {
    if (!commentLine || !commentText.trim() || !headSha) return
    const body = commentText.trim()
    const draft: PendingReviewDraft = {
      id: draftId(),
      path: commentLine.path,
      ...(commentLine.oldPath ? { oldPath: commentLine.oldPath } : {}),
      line: commentLine.line,
      side: commentLine.side,
      body,
      headSha,
      createdAt: Date.now()
    }
    setDrafts((current) => [...current, draft])
    setCommentLine(null)
    setCommentText('')
  }

  const removeDraft = (id: string) => {
    setDrafts((current) => current.filter((draft) => draft.id !== id))
  }

  const reply = async (thread: PullRequestReviewThread) => {
    const body = replyText.trim()
    if (!body || busy !== null) return
    setBusy(`reply:${thread.id}`)
    try {
      await rpc.call('pullRequests.replyToThread', { taskId, repoPath: link.repoPath, threadId: thread.id, body })
      if (!mounted.current) return
      setReplyText('')
      setReplying(null)
      notify(`${hostName(link)} 上已回复这个评审线程。`)
      await load(true)
    } catch (failure) {
      notify(`回复失败：${errorText(failure)}`)
    } finally {
      if (mounted.current) setBusy(null)
    }
  }

  const resolve = async (thread: PullRequestReviewThread) => {
    if (busy !== null || !thread.canResolve) return
    const resolved = thread.resolved !== true
    setBusy(`resolve:${thread.id}`)
    try {
      await rpc.call('pullRequests.resolveThread', { taskId, repoPath: link.repoPath, threadId: thread.id, resolved })
      if (!mounted.current) return
      notify(resolved ? '评审线程已在托管平台标记为已解决。' : '评审线程已重新打开。')
      await load(true)
    } catch (failure) {
      notify(`更新评审线程失败：${errorText(failure)}`)
    } finally {
      if (mounted.current) setBusy(null)
    }
  }

  const canSubmit =
    capabilities?.submitReview === true &&
    capabilities.verdicts.includes(verdict) &&
    threads !== null &&
    !submitting &&
    staleDrafts.length === 0 &&
    (verdict === 'approve' || summary.trim().length > 0 || drafts.length > 0)

  const submit = async () => {
    if (!canSubmit || submittingRef.current) return
    submittingRef.current = true
    setSubmitting(true)
    try {
      await rpc.call('pullRequests.submitReview', {
        taskId,
        repoPath: link.repoPath,
        expectedHeadSha: headSha,
        verdict,
        body: summary,
        comments: reviewDraftPayload(drafts)
      })
      if (!mounted.current) return
      setDrafts([])
      setSummary('')
      notify(`评审已提交到 ${hostName(link)}。`)
      onRefresh?.()
      await load(true)
    } catch (failure) {
      // The drafts stay exactly as they were: nothing was kept locally as if it had been posted.
      notify(`提交评审失败：${errorText(failure)}`)
    } finally {
      submittingRef.current = false
      if (mounted.current) setSubmitting(false)
    }
  }

  const rows = useMemo(() => {
    if (!file) return []
    const shown: { key: string; text: string; line: number; side: 'new' | 'old'; kind: PullRequestReviewLine['kind']; oldLine?: number }[] = []
    for (const hunk of file.hunks) {
      for (const line of hunk.lines) {
        if (shown.length >= MAX_FILE_ROWS) return shown
        const target = lineSide(line)
        if (target.number === null || target.number < 1) continue
        // A context row is on both sides; GitLab anchors it with both line counters.
        shown.push({
          key: `${target.side}:${target.number}`,
          text: line.text,
          line: target.number,
          side: target.side,
          kind: line.kind,
          ...(line.kind === 'context' && line.oldLine ? { oldLine: line.oldLine } : {})
        })
      }
    }
    return shown
  }, [file])

  if (!capabilities && loading) {
    return <div className="note dock-empty">正在读取 PR 的评审线程…</div>
  }

  if (!capabilities) {
    return (
      <div className="pr-review">
        <div className="pr-review-state failed" role="status">
          <strong>没有读到评审线程：</strong>{error ?? '托管平台没有给出可用的评审数据。'}
        </div>
        <button type="button" className="btn small" disabled={loading} onClick={() => void load()}>
          重试
        </button>
      </div>
    )
  }

  const offeredVerdicts = capabilities.verdicts
  const canRequestChanges = offeredVerdicts.includes('request-changes')

  return (
    <div className="pr-review">
      <div className="pr-review-head">
        <div className="pr-review-heading">
          <div className="section-label">
            PR 评审
            <span className="right">#{link.number}</span>
          </div>
          <div className="pr-review-subtitle">
            {link.status?.title ?? link.headBranch} · head {shortSha(headSha)} · {hostName(link)}
          </div>
        </div>
        <button type="button" className="btn small ghost" disabled={loading || busy !== null || submitting} onClick={() => void load()}>
          {loading ? '刷新中…' : '刷新'}
        </button>
      </div>

      {error ? (
        <div className="pr-review-state failed" role="status">
          <strong>刷新没有完成：</strong>{error} 下面仍是上一次读到的线程，提交前请先重试。
        </div>
      ) : null}

      {capabilities.reply === false || capabilities.resolve === false || capabilities.inlineComment === false || capabilities.submitReview === false ? (
        <Unsupported>
          {[
            ...(capabilities.reply ? [] : ['回复线程']),
            ...(capabilities.resolve ? [] : ['解决线程']),
            ...(capabilities.inlineComment ? [] : ['行内评论']),
            ...(capabilities.submitReview ? [] : ['提交评审'])
          ].join('、')} 在这个托管平台上不可用；请到 {hostName(link)} 的 PR 页面处理。
        </Unsupported>
      ) : null}

      {threads?.truncated ? (
        <div className="note">线程或评论太多，这里只显示了一部分；其余请在 {hostName(link)} 的 PR 页面查看。</div>
      ) : null}

      <section className="pr-review-section" aria-label="评审线程">
        <div className="pr-review-section-head">
          <span>评审线程</span>
          <span className="pr-review-count">{threads?.threads.length ?? 0}</span>
        </div>
        {(threads?.threads.length ?? 0) === 0 ? (
          <div className="note">这个 PR 还没有评审线程。可以在下面的 Diff 行上写一条行内评论，提交时会一起发送。</div>
        ) : (
          <div className="pr-review-threads">
            {threads?.threads.map((thread) => {
              const replyPending = busy === `reply:${thread.id}`
              const resolvePending = busy === `resolve:${thread.id}`
              return (
                <article key={thread.id} className={`pr-review-thread${thread.resolved === true ? ' resolved' : ''}`}>
                  <div className="pr-review-thread-head">
                    {thread.path ? (
                      <button
                        type="button"
                        className="pr-review-anchor mono"
                        title="在 Diff 中打开这一行"
                        onClick={() => openDiff(link.repoPath, thread.path ?? '', thread.line, thread.side)}
                      >
                        {thread.path}{thread.line ? `:${thread.line}` : ''}
                      </button>
                    ) : (
                      <span className="pr-review-anchor">会话评论</span>
                    )}
                    {thread.resolved === null ? null : (
                      <span className={`pr-review-resolved ${thread.resolved ? 'ok' : 'warn'}`}>
                        {thread.resolved ? '已解决' : '未解决'}
                      </span>
                    )}
                    {capabilities.resolve && thread.canResolve ? (
                      <button
                        type="button"
                        className="btn small ghost right"
                        disabled={busy !== null}
                        onClick={() => void resolve(thread)}
                      >
                        {resolvePending ? '更新中…' : thread.resolved === true ? '重新打开' : '标记已解决'}
                      </button>
                    ) : null}
                  </div>
                  <div className="pr-review-comments">
                    {thread.comments.map((comment) => (
                      <div key={comment.id} className="pr-review-comment">
                        <div className="pr-review-comment-head">
                          <span className="pr-review-author">{comment.author || '（未知作者）'}</span>
                          <span>{new Date(comment.createdAt).toLocaleString()}</span>
                          {comment.url ? (
                            <a className="right" href={comment.url} target="_blank" rel="noreferrer">在 {hostName(link)} 查看</a>
                          ) : null}
                        </div>
                        <p className="pr-review-body">{comment.body}</p>
                      </div>
                    ))}
                  </div>
                  {capabilities.reply ? (
                    replying === thread.id ? (
                      <div className="pr-review-reply">
                        <AutoGrowTextarea
                          className="real-input"
                          rows={3}
                          value={replyText}
                          autoFocus
                          placeholder="回复这个线程；提交后会直接发到托管平台"
                          onChange={(event) => setReplyText(event.target.value)}
                        />
                        <div className="pr-review-actions">
                          <button
                            type="button"
                            className="btn small primary"
                            disabled={!replyText.trim() || busy !== null}
                            onClick={() => void reply(thread)}
                          >
                            {replyPending ? '发送中…' : '回复'}
                          </button>
                          <button
                            type="button"
                            className="btn small ghost"
                            disabled={replyPending}
                            onClick={() => { setReplying(null); setReplyText('') }}
                          >
                            取消
                          </button>
                        </div>
                      </div>
                    ) : (
                      <button
                        type="button"
                        className="btn small ghost"
                        disabled={busy !== null}
                        onClick={() => { setReplying(thread.id); setReplyText('') }}
                      >
                        回复
                      </button>
                    )
                  ) : null}
                </article>
              )
            })}
          </div>
        )}
      </section>

      {capabilities.inlineComment ? (
        <section className="pr-review-section" aria-label="行内评论">
          <div className="pr-review-section-head">
            <span>行内评论</span>
            <span className="pr-review-count">{drafts.length} 条待提交</span>
          </div>
          {filesError ? (
            <div className="pr-review-state failed" role="status">
              <strong>没有读到 PR 的 Diff 行：</strong>{filesError}
              <button type="button" className="btn small ghost" disabled={loading} onClick={() => void load()}>重试</button>
            </div>
          ) : !files ? (
            <div className="note">正在读取 PR 的改动文件…</div>
          ) : files.files.length === 0 ? (
            <div className="note">这个 PR 没有可评论的文本改动。</div>
          ) : (
            <>
              {files.truncated ? (
                <div className="note">改动太多，这里只显示前一部分；其余行请在 Diff 中查看，或到 {hostName(link)} 评论。</div>
              ) : null}
              <select
                className="pr-review-file-select"
                aria-label="选择要评论的文件"
                value={selectedFile}
                onChange={(event) => { setSelectedFile(event.target.value); setCommentLine(null); setCommentText('') }}
              >
                {files.files.map((entry) => (
                  <option key={entry.path} value={entry.path}>{entry.path} (+{entry.additions} −{entry.deletions})</option>
                ))}
              </select>
              {file ? (
                <button
                  type="button"
                  className="btn small ghost"
                  onClick={() => openDiff(link.repoPath, file.path, null, 'new')}
                >
                  在 Diff 中打开 {file.path}
                </button>
              ) : null}

              {commentLine ? (
                <div className="pr-review-compose">
                  <div className="pr-review-compose-head">
                    <span className="mono">{commentLine.path}:{commentLine.line}</span>
                    <span className="pr-review-count">{commentLine.side === 'old' ? '旧行' : '新行'} · 待提交</span>
                  </div>
                  <AutoGrowTextarea
                    className="real-input"
                    rows={3}
                    value={commentText}
                    autoFocus
                    placeholder="这条评论会和评审一起提交，提交前不会发到托管平台"
                    onChange={(event) => setCommentText(event.target.value)}
                  />
                  <div className="pr-review-actions">
                    <button type="button" className="btn small primary" disabled={!commentText.trim()} onClick={addDraft}>
                      加入待提交
                    </button>
                    <button type="button" className="btn small ghost" onClick={() => { setCommentLine(null); setCommentText('') }}>
                      取消
                    </button>
                  </div>
                </div>
              ) : null}

              <div className="pr-review-file" aria-label={`${file?.path ?? ''} 的 Diff 行`}>
                {rows.length === 0 ? (
                  <div className="note">这个文件没有可逐行评论的文本改动。</div>
                ) : (
                  rows.map((row) => (
                    <div key={row.key} className={`pr-review-line ${row.kind}`}>
                      <span className="pr-review-line-no mono">{row.line}</span>
                      <code className="pr-review-line-text">{row.text}</code>
                      <button
                        type="button"
                        className="btn small ghost pr-review-line-add"
                        aria-label={`在 ${file?.path ?? ''} 第 ${row.line} 行添加评论`}
                        onClick={() => {
                          setCommentLine({
                            path: file?.path ?? '',
                            ...(file?.oldPath ? { oldPath: file.oldPath } : {}),
                            line: row.line,
                            side: row.side,
                            ...(row.oldLine ? { oldLine: row.oldLine } : {})
                          })
                          setCommentText('')
                        }}
                      >
                        +
                      </button>
                    </div>
                  ))
                )}
              </div>
              {rows.length >= MAX_FILE_ROWS ? (
                <div className="note">这个文件太大，只画出了前 {MAX_FILE_ROWS} 行；其余行请在 Diff 中查看。</div>
              ) : null}
            </>
          )}

          {drafts.length > 0 ? (
            <div className="pr-review-drafts">
              <div className="pr-review-section-head">
                <span>待提交的行内评论</span>
                <span className="pr-review-count">{drafts.length}</span>
              </div>
              {drafts.map((draft) => {
                const stale = Boolean(headSha) && draft.headSha !== headSha
                return (
                  <div key={draft.id} className={`pr-review-draft${stale ? ' stale' : ''}`}>
                    <div className="pr-review-draft-head">
                      <button
                        type="button"
                        className="pr-review-anchor mono"
                        onClick={() => openDiff(link.repoPath, draft.path, draft.line, draft.side)}
                      >
                        {draft.path}:{draft.line}
                      </button>
                      <span className="pr-review-count">{draft.side === 'old' ? '旧行' : '新行'}</span>
                      {stale ? <span className="pr-review-resolved warn">基于旧 head {shortSha(draft.headSha)}</span> : null}
                      <button type="button" className="btn small ghost right" onClick={() => removeDraft(draft.id)}>
                        删除
                      </button>
                    </div>
                    <p className="pr-review-body">{draft.body}</p>
                  </div>
                )
              })}
              {staleDrafts.length > 0 ? (
                <div className="pr-review-state failed" role="status">
                  {staleDrafts.length} 条评论写在旧 head 上，行号可能已经变了；请删除或重新添加后再提交。
                </div>
              ) : null}
            </div>
          ) : null}
        </section>
      ) : null}

      <section className="pr-review-section pr-review-submit" aria-label="提交评审">
        <div className="pr-review-section-head">
          <span>提交评审</span>
          <span className="pr-review-count">{hostName(link)}</span>
        </div>
        {capabilities.submitReview ? (
          <>
            <div className="pr-review-verdicts" role="radiogroup" aria-label="评审结论">
              {offeredVerdicts.map((option) => (
                <button
                  key={option}
                  type="button"
                  role="radio"
                  aria-checked={verdict === option}
                  className={verdict === option ? 'active' : undefined}
                  disabled={submitting}
                  onClick={() => setVerdict(option)}
                >
                  {verdictLabel[option]}
                </button>
              ))}
            </div>
            {offeredVerdicts.length <= 1 ? (
              <div className="note">{hostName(link)} 在这个 core 里只支持{offeredVerdicts.map((entry) => verdictLabel[entry]).join('、')}；其他结论请到 PR 页面提交。</div>
            ) : null}
            <AutoGrowTextarea
              className="real-input"
              rows={4}
              value={summary}
              disabled={submitting}
              placeholder={verdict === 'approve' ? '评审说明（可选）' : '评审说明；没有行内评论时必填'}
              onChange={(event) => setSummary(event.target.value)}
            />
            <div className="pr-review-submit-row">
              <span className="pr-review-count">
                {drafts.length} 条行内评论 · {summary.trim() ? '有说明' : '无说明'}
                {canRequestChanges ? '' : ' · 不支持在 Assay 内要求修改'}
              </span>
              <button type="button" className="btn small primary" disabled={!canSubmit} onClick={() => void submit()}>
                {submitting ? '提交中…' : `提交${verdictLabel[verdict]}`}
              </button>
            </div>
            <div className="note">
              提交后评论和结论会直接发到 {hostName(link)}；在成功返回前，界面只把它们当作待提交草稿。
            </div>
          </>
        ) : (
          <div className="note">这个托管平台不支持在 Assay 内提交评审；请到 {hostName(link)} 的 PR 页面提交。</div>
        )}
      </section>
    </div>
  )
}
