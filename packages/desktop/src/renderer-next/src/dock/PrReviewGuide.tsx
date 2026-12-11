import { useCallback, useEffect, useRef, useState } from 'react'
import type {
  PullRequestLink,
  PullRequestReviewGuide,
  PullRequestReviewGuideAttentionKind,
  PullRequestReviewGuideExcerpt,
  PullRequestReviewGuideNote,
  PullRequestReviewGuideResult,
  RpcConnection
} from '@antumi/protocol'
import './pr-review-guide.css'

const attentionLabel: Record<PullRequestReviewGuideAttentionKind, string> = {
  tradeoff: '权衡',
  contract: '契约',
  product: '产品',
  risk: '风险',
  accessibility: '无障碍'
}

const shortSha = (sha: string | null) => (sha ? sha.slice(0, 10) : '—')

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function noteMarker(index: number): string {
  return index < 26 ? String.fromCharCode(65 + index) : String(index + 1)
}

function sideLabel(side: 'new' | 'old'): string {
  return side === 'new' ? '新行' : '旧行'
}

// The dock's diff view is opened through the same event the conversation changes card uses.
// A line is named with its side so an updated host can focus it: deleted rows only exist on the
// old side, added/context rows on the new side. The host still opens the file when it cannot focus.
function openDiff(project: string, file: string, line?: number | null, side?: 'new' | 'old'): void {
  window.dispatchEvent(
    new CustomEvent('assay:open-diff', {
      detail: { project, file, ...(line ? { line, side: side ?? 'new' } : {}) }
    })
  )
}

function ExcerptCard({
  excerpt,
  onOpen
}: {
  excerpt: PullRequestReviewGuideExcerpt
  onOpen: (path: string, line?: number | null, side?: 'new' | 'old') => void
}) {
  return (
    <section className="pr-guide-excerpt">
      <button
        type="button"
        className="pr-guide-excerpt-head"
        onClick={() => onOpen(excerpt.path, excerpt.start, excerpt.side)}
        title="在 Diff 中打开这个文件"
      >
        <span className="mono pr-guide-path">{excerpt.path}</span>
        <span className="pr-guide-range">{sideLabel(excerpt.side)} {excerpt.start}–{excerpt.end}</span>
        <span className="right">打开 Diff</span>
      </button>
      {excerpt.caption ? <p className="pr-guide-caption">{excerpt.caption}</p> : null}
      <pre className="pr-guide-code">{excerpt.code}</pre>
    </section>
  )
}

function NoteRow({
  note,
  marker,
  onOpen
}: {
  note: PullRequestReviewGuideNote
  marker: string
  onOpen: (path: string, line?: number | null, side?: 'new' | 'old') => void
}) {
  return (
    <li className="pr-guide-note">
      <span className="pr-guide-marker">{marker}</span>
      <div>
        <button type="button" className="pr-guide-note-head" onClick={() => onOpen(note.path, note.line, note.side)}>
          <span className="mono pr-guide-path">{note.path}:{note.line}</span>
          <span className="pr-guide-note-title">{note.title}</span>
        </button>
        {note.body ? <p>{note.body}</p> : null}
      </div>
    </li>
  )
}

export function PrReviewGuide({
  rpc,
  taskId,
  link,
  supported
}: {
  rpc: RpcConnection
  taskId: string
  link: PullRequestLink
  supported: boolean
}) {
  const [result, setResult] = useState<PullRequestReviewGuideResult | null>(null)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [stopIndex, setStopIndex] = useState(0)
  const mounted = useRef(true)

  const load = useCallback(async (quiet = false) => {
    if (!quiet) setLoading(true)
    try {
      const next = await rpc.call('pullRequests.reviewGuide', { taskId, repoPath: link.repoPath })
      if (!mounted.current) return next
      setResult(next)
      setError(null)
      return next
    } catch (failure) {
      if (mounted.current) setError(errorText(failure))
      return null
    } finally {
      if (mounted.current && !quiet) setLoading(false)
    }
  }, [rpc, taskId, link.repoPath])

  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])

  // A new PR, or a newer head the panel learned about, cannot reuse the old guide or its selection.
  useEffect(() => {
    setStopIndex(0)
    setResult(null)
    setError(null)
    setLoading(true)
    void load()
  }, [load, link.status?.headSha, link.problem?.message])

  // Generation is asynchronous in core. Polling only while a run is in flight keeps an idle tab
  // quiet and makes a restart-visible run state recover without a notification RPC.
  useEffect(() => {
    if (result?.run?.state !== 'running') return
    const timer = setTimeout(() => { void load(true) }, 1200)
    return () => clearTimeout(timer)
  }, [load, result?.run?.state, result?.run?.startedAt])

  const generate = async (force: boolean) => {
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      const next = await rpc.call('pullRequests.generateReviewGuide', { taskId, repoPath: link.repoPath, force })
      if (mounted.current) {
        setResult(next)
        setStopIndex(0)
      }
    } catch (failure) {
      if (mounted.current) setError(errorText(failure))
    } finally {
      if (mounted.current) setBusy(false)
    }
  }

  const guide: PullRequestReviewGuide | null = result?.guide ?? null
  const run = result?.run ?? null
  const currentHead = result?.currentHeadSha ?? link.status?.headSha ?? null
  const stale = guide !== null && currentHead !== null && guide.headSha !== currentHead
  const running = busy || run?.state === 'running'
  const failure = run?.state === 'failed' ? run.detail : error
  const stops = guide?.stops ?? []
  const position = Math.max(0, Math.min(stopIndex, Math.max(0, stops.length - 1)))
  const stop = stops[position] ?? null

  if (!supported) {
    return <div className="note dock-empty">这个 core 不支持 PR 审阅导览。</div>
  }

  return (
    <div className="pr-guide" data-active="true">
      <div className="pr-guide-head">
        <div className="pr-guide-heading">
          <div className="section-label">
            PR 审阅导览
            <span className="right">#{link.number}</span>
          </div>
          <div className="pr-guide-subtitle">
            {link.status?.title ?? link.headBranch} · {shortSha(currentHead)}
          </div>
        </div>
        <button
          type="button"
          className="btn small"
          disabled={running || loading}
          onClick={() => void generate(Boolean(guide))}
        >
          {running ? '生成中…' : guide ? (stale ? '按当前 head 重新生成' : '重新生成') : failure ? '重试' : '生成导览'}
        </button>
      </div>

      <div
        className={`pr-guide-state ${running ? 'running' : failure ? 'failed' : stale ? 'stale' : guide ? 'current' : 'empty'}`}
        role="status"
      >
        {running ? (
          <>
            正在读取 PR head {shortSha(run?.headSha ?? currentHead)} 的真实 diff 并生成导览；模型请求可能需要几分钟。
            {run?.headSha && currentHead && run.headSha !== currentHead ? ` PR 当前已是 ${shortSha(currentHead)}，这次结果会标为旧 head。` : ''}
          </>
        ) : failure ? (
          <>
            <strong>没有生成导览：</strong>{failure}
            {guide && stale ? ' 旧导览仍保留，但它不能当作当前 head 的审阅依据。' : guide ? ' 上一次生成的导览仍可阅读。' : ''}
          </>
        ) : stale && guide ? (
          <>这份导览基于 {shortSha(guide.headSha)} 生成；PR 当前 head 是 {shortSha(currentHead)}，旧导览只保留作对照。</>
        ) : guide ? (
          <>基于当前 PR head {shortSha(guide.headSha)} 生成{guide.model ? ` · ${guide.model}` : ''}。</>
        ) : loading ? (
          '正在读取导览状态…'
        ) : (
          '还没有导览。生成时会读取当前 PR head 的真实文件 diff，并只保留可定位到 diff 行的站点。'
        )}
      </div>

      {failure && !guide ? (
        <div className="pr-guide-empty">
          <div className="note">没有展示任何替代内容：模型或 diff 不可用时，Assay 不会伪造一份导览。</div>
          <button type="button" className="btn small ghost" disabled={running} onClick={() => void generate(true)}>
            重试生成
          </button>
        </div>
      ) : stop ? (
        <div className="pr-guide-body">
          <aside className="pr-guide-rail" aria-label="导览站点">
            <div className="pr-guide-rail-head">阅读顺序</div>
            <ol>
              {stops.map((each, index) => (
                <li key={`${index}:${each.title}`}>
                  <button
                    type="button"
                    className={index === position ? 'active' : undefined}
                    aria-current={index === position ? 'step' : undefined}
                    onClick={() => setStopIndex(index)}
                  >
                    <span className="pr-guide-stop-no">{index + 1}</span>
                    <span className="pr-guide-stop-title">{each.title}</span>
                    <span className="pr-guide-stop-count">{each.excerpts.length || each.files.length}</span>
                  </button>
                </li>
              ))}
            </ol>
          </aside>

          <article className="pr-guide-stop">
            <div className="pr-guide-stop-head">
              <div>
                <div className="pr-guide-step">第 {position + 1} / {stops.length} 站</div>
                <h3>{stop.title}</h3>
              </div>
              {stop.attention ? (
                <span className={`pr-guide-attention ${stop.attention.kind}`}>
                  {attentionLabel[stop.attention.kind]}
                  <span>{stop.attention.note}</span>
                </span>
              ) : null}
            </div>

            {stop.summary ? <p className="pr-guide-summary">{stop.summary}</p> : null}

            {stop.excerpts.length ? (
              <div className="pr-guide-excerpts">
                {stop.excerpts.map((excerpt) => (
                  <ExcerptCard
                    key={`${excerpt.path}:${excerpt.side}:${excerpt.start}:${excerpt.end}`}
                    excerpt={excerpt}
                    onOpen={(path, line, side) => openDiff(link.repoPath, path, line, side)}
                  />
                ))}
              </div>
            ) : null}

            {stop.files.length ? (
              <div className="pr-guide-files">
                <div className="pr-guide-section-label">这一站还涉及</div>
                {stop.files.map((file) => (
                  <div className="pr-guide-file" key={file.path}>
                    <button type="button" className="mono pr-guide-path" onClick={() => openDiff(link.repoPath, file.path)}>
                      {file.path}
                    </button>
                    {file.note ? <span>{file.note}</span> : null}
                  </div>
                ))}
              </div>
            ) : null}

            {stop.notes.length ? (
              <div className="pr-guide-notes">
                <div className="pr-guide-section-label">审阅批注</div>
                <ul>
                  {stop.notes.map((note, index) => (
                    <NoteRow
                      key={`${note.path}:${note.side}:${note.line}:${index}`}
                      note={note}
                      marker={noteMarker(index)}
                      onOpen={(path, line, side) => openDiff(link.repoPath, path, line, side)}
                    />
                  ))}
                </ul>
              </div>
            ) : null}

            {stop.questions.length ? (
              <div className="pr-guide-questions">
                <div className="pr-guide-section-label">需要确认的问题</div>
                <ul>
                  {stop.questions.map((question, index) => (
                    <li key={`${index}:${question}`}>{question}</li>
                  ))}
                </ul>
              </div>
            ) : null}

            <div className="pr-guide-nav">
              <button type="button" className="btn small ghost" disabled={position === 0} onClick={() => setStopIndex(position - 1)}>
                上一站
              </button>
              <span>{position + 1} / {stops.length}</span>
              <button
                type="button"
                className="btn small ghost"
                disabled={position >= stops.length - 1}
                onClick={() => setStopIndex(position + 1)}
              >
                下一站
              </button>
            </div>
          </article>
        </div>
      ) : (
        <div className="pr-guide-empty">
          <div className="note">
            {loading ? '正在读取导览…' : running ? '正在生成导览，完成后会自动显示。' : '导览还没有内容。'}
          </div>
        </div>
      )}
    </div>
  )
}
