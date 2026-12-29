import { useEffect, useState } from 'react'
import type { TurnEvidence } from '@antumi/protocol'
import { useCore } from '../core/core'
import { openBrowserTab } from '../dock/browser-focus'
import { AttachmentImage } from '../ui/AttachmentImage'
import { Icon } from '../ui/Icon'
import { CHANGE_LABEL, CHANGE_LETTER } from './change-kind'
import { checkStatusLabel } from './turn-delivery'
import { offlineSummary, reviewIssues } from './evidence-review'
import { exportMarkdown, exportReview } from './local-export'
import { readReviewNotes, reviewChanged, updateReviewNotes } from './review-notes'
import { isTestCodePath } from './test-code-path'
import './turn-evidence.css'

const TURN_STATE_LABEL: Record<TurnEvidence['state'], string> = {
  completed: '完成',
  interrupted: '中断',
  failed: '失败'
}

function basename(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).at(-1) ?? path
}

function shortHash(value: string | null): string {
  return value ? value.slice(0, 8) : '未记录'
}

function hasRevision(repo: TurnEvidence['repos'][number]): boolean {
  return repo.beforeHead !== null || repo.beforeDiffHash !== null || repo.afterHead !== null || repo.afterDiffHash !== null
}

function revisionChanged(repo: TurnEvidence['repos'][number]): boolean {
  return repo.beforeHead !== repo.afterHead || repo.beforeDiffHash !== repo.afterDiffHash
}

// 任务每轮结束时记录的证据。读取时 core 已按当前工作区重新判定过期状态，这里只展示真实数据，
// 不从回合文案推断“复现/修复”等业务步骤。
type ChecklistNote = { id: string; label: string; createdAt: number; verifiedBy: string | null }

function ReviewChecklist({ evidence }: { evidence: TurnEvidence }) {
  const rpc = useCore((state) => state.rpc)
  const id = evidence.conversationId
  const coreNotes = Boolean(rpc?.features.includes('task-review-notes'))
  const [notes, setNotes] = useState<ChecklistNote[] | null>(() => coreNotes ? null : readReviewNotes(id))
  const [message, setMessage] = useState('')
  const [checking, setChecking] = useState(false)
  const loadCoreNotes = async (): Promise<ChecklistNote[] | null> => {
    if (!rpc) return null
    try {
      const list = await rpc.call('tasks.reviewNotes', { id: evidence.taskId })
      return list.map((note) => ({ id: note.id, label: note.label, createdAt: note.createdAt, verifiedBy: note.verifiedBy }))
    } catch {
      return null
    }
  }
  useEffect(() => {
    let cancelled = false
    if (coreNotes && rpc) {
      void loadCoreNotes().then((loaded) => {
        if (cancelled) return
        setNotes(loaded)
        setMessage('')
      })
      return () => {
        cancelled = true
      }
    }
    const refresh = () => {
      setNotes(readReviewNotes(id))
      setMessage('')
    }
    refresh()
    window.addEventListener(reviewChanged, refresh)
    window.addEventListener('storage', refresh)
    return () => {
      window.removeEventListener(reviewChanged, refresh)
      window.removeEventListener('storage', refresh)
    }
  }, [id, evidence.id, evidence.taskId, rpc, coreNotes])
  const relevant = notes?.filter((note) => note.createdAt <= evidence.settledAt)
  const pending = relevant?.filter((note) => note.verifiedBy !== evidence.id)
  const setVerified = async (note: ChecklistNote, checked: boolean) => {
    const verifiedBy = checked ? evidence.id : null
    if (coreNotes && rpc) {
      try {
        const updated = await rpc.call('tasks.verifyReviewNote', {
          id: evidence.taskId, noteId: note.id, evidenceId: verifiedBy
        })
        setNotes((current) => current?.map((item) => item.id === updated.id
          ? { id: updated.id, label: updated.label, createdAt: updated.createdAt, verifiedBy: updated.verifiedBy }
          : item) ?? current)
      } catch (error) {
        setMessage(`标注状态保存失败：${error instanceof Error ? error.message : String(error)}`)
      }
      return
    }
    const saved = updateReviewNotes(id, (all) => all.map((item) =>
      item.id === note.id ? { ...item, verifiedBy } : item
    ))
    if (!saved) setMessage('标注状态保存失败')
  }
  const verify = async () => {
    if (!rpc || checking) return
    setChecking(true)
    setMessage('')
    try {
      // 验收以刚读取的工作区为准。旧卡片通过后，工作区仍可能再次变化。
      const list = await rpc.call('tasks.turnEvidence', { id: evidence.taskId })
      const current = list.find((entry) => entry.id === evidence.id && entry.conversationId === id)
      const latest = coreNotes ? await loadCoreNotes() : readReviewNotes(id)
      if (!current || !latest) {
        setMessage('无法读取本轮证据或标注，请重试')
        return
      }
      setNotes(latest)
      const issues = reviewIssues(current)
      if (latest.some((note) => note.createdAt <= current.settledAt && note.verifiedBy !== current.id)) {
        issues.push('还有标注未核对')
      }
      setMessage(issues.length ? issues.join('。') : '本次人工复验通过 · ' + new Date().toLocaleTimeString())
    } catch {
      setMessage('复验读取失败，请重新连接后再试')
    } finally {
      setChecking(false)
    }
  }
  return (
    <div>
      {relevant?.map((note) => (
        <label key={note.id} className="turn-evidence-file">
          <input
            type="checkbox"
            checked={note.verifiedBy === evidence.id}
            onChange={(event) => void setVerified(note, event.currentTarget.checked)}
          />
          {note.label}
        </label>
      ))}
      {!notes ? <p>无法读取复验清单，暂不能验收</p> : null}
      <button
        type="button"
        className="turn-evidence-action"
        disabled={!rpc || checking || !notes || Boolean(pending?.length)}
        onClick={() => void verify()}
      >
        {checking ? '正在复验…' : pending?.length ? '还有 ' + pending.length + ' 项标注待核对' : '确认并复验本轮'}
      </button>
      <p role="status">{message}</p>
    </div>
  )
}

export function TurnEvidenceCard({ evidence }: { evidence: TurnEvidence }) {
  const [reviewOpen, setReviewOpen] = useState(false)
  const checks = evidence.checks
  const issues = reviewIssues(evidence)
  const screenshots = evidence.screenshots
  // 与「本轮交付」一致：测试文件不进入本轮改动列表，按路径稳定排序方便逐项核对。
  const files = evidence.files
    .filter((file) => !isTestCodePath(file.path))
    .sort((left, right) =>
      left.path.localeCompare(right.path, undefined, { numeric: true, sensitivity: 'base' })
    )
  const shownFiles = files.slice(0, 8)
  const shownShots = screenshots.slice(0, 4)
  const empty = files.length === 0 && screenshots.length === 0 && checks.length === 0
  const firstOpenable = files.find((file) => file.project) ?? null

  const openFile = (file: TurnEvidence['files'][number]) => {
    if (!file.project) return
    window.dispatchEvent(new CustomEvent('assay:open-diff', { detail: { project: file.project, file: file.path } }))
  }
  const openDiff = () => {
    if (firstOpenable) openFile(firstOpenable)
  }
  const openCheck = () => {
    window.dispatchEvent(new CustomEvent('assay:open-delivery', { detail: { view: 'check' } }))
  }
  const openBrowser = () => {
    openBrowserTab()
  }

  return (
    <section className="turn-evidence" data-stale={evidence.staleReason ? 'true' : undefined} aria-label="本轮证据">
      <div className="turn-evidence-head">
        <Icon name="check" size={11} />
        <span className="turn-evidence-title">本轮证据</span>
        <span className="turn-evidence-state" data-state={evidence.state}>
          {TURN_STATE_LABEL[evidence.state]}
        </span>
        {evidence.staleReason ? <span className="turn-evidence-stale">已过期</span> : null}
      </div>
      {evidence.staleReason ? <p className="turn-evidence-warning">{evidence.staleReason}</p> : null}
      <details onToggle={(event) => setReviewOpen(event.currentTarget.open)}>
        <summary>
          {issues.length ? '待复验 · ' + issues.length + ' 项' : '已记录的检查通过 · 待人工验收'}
        </summary>
        {issues.map((issue) => <p key={issue} className="turn-evidence-warning">{issue}</p>)}
        {reviewOpen ? <ReviewChecklist key={evidence.id} evidence={evidence} /> : null}
        <button
          type="button"
          className="turn-evidence-action"
          title="仅导出结果和数量，不含路径、命令、日志或截图"
          onClick={() => exportMarkdown('review-' + evidence.settledAt + '.md', offlineSummary(evidence))}
        >
          导出脱敏摘要
        </button>
        <button
          type="button"
          className="turn-evidence-action"
          onClick={() => exportReview('review-' + evidence.settledAt + '.html', offlineSummary(evidence))}
        >
          导出离线网页
        </button>
      </details>
      {evidence.repos.some(hasRevision) ? (
        <div className="turn-evidence-revs">
          {evidence.repos.filter(hasRevision).map((repo) => (
            <div className="turn-evidence-rev" key={repo.path} title={repo.path}>
              <span className="turn-evidence-rev-name">{basename(repo.path)}</span>
              <code>HEAD {shortHash(repo.beforeHead)} → {shortHash(repo.afterHead)} · diff {shortHash(repo.beforeDiffHash)} → {shortHash(repo.afterDiffHash)}</code>
              {revisionChanged(repo) ? (
                <span className="turn-evidence-rev-changed">已变化</span>
              ) : (
                <span className="turn-evidence-rev-same">无变化</span>
              )}
            </div>
          ))}
        </div>
      ) : null}
      {files.length ? (
        <div className="turn-evidence-files">
          {shownFiles.map((file) => (
            <button
              type="button"
              className="turn-evidence-file"
              data-change={file.change}
              key={file.path}
              title={
                (file.project ? file.path : `${file.path}（未匹配到任务仓库）`) +
                ` · ${CHANGE_LABEL[file.change]}`
              }
              disabled={!file.project}
              onClick={() => openFile(file)}
            >
              <Icon name="file" size={11} />
              <span
                className="turn-evidence-file-kind"
                title={CHANGE_LABEL[file.change]}
                aria-label={CHANGE_LABEL[file.change]}
              >
                {CHANGE_LETTER[file.change]}
              </span>
              <span className="turn-evidence-file-name">{basename(file.path)}</span>
              <span className="turn-evidence-file-path">{file.path}</span>
              <span className="turn-evidence-file-count mono">
                {file.additions > 0 ? <span className="add">+{file.additions}</span> : null}
                {file.deletions > 0 ? <span className="del">−{file.deletions}</span> : null}
              </span>
            </button>
          ))}
          {files.length > shownFiles.length ? (
            <div className="turn-evidence-more">还有 {files.length - shownFiles.length} 个文件，在 Git 页查看</div>
          ) : null}
        </div>
      ) : null}
      {screenshots.length ? (
        <div className="turn-evidence-shots">
          <div className="turn-evidence-section-head">
            <Icon name="globe" size={11} />
            <span>浏览器截图</span>
            <span className="turn-evidence-count">{screenshots.length}</span>
          </div>
          <div className="turn-evidence-shot-list">
            {shownShots.map((image, index) => (
              <AttachmentImage
                key={image.id}
                id={image.id}
                alt={`本轮浏览器截图 ${index + 1}`}
                className="turn-evidence-shot"
              />
            ))}
            {screenshots.length > shownShots.length ? (
              <span className="turn-evidence-count">+{screenshots.length - shownShots.length}</span>
            ) : null}
          </div>
        </div>
      ) : null}
      {checks.length ? (
        <div className="turn-evidence-checks">
          <div className="turn-evidence-section-head">
            <Icon name="list" size={11} />
            <span>检查</span>
          </div>
          {checks.map((check) => (
            <div className="turn-evidence-check" key={check.id} data-status={check.status}>
              <span className="turn-evidence-check-status">{checkStatusLabel(check.status)}</span>
              <code className="turn-evidence-check-command" title={check.command}>{check.command}</code>
            </div>
          ))}
        </div>
      ) : null}
      {empty ? <div className="turn-evidence-empty">这一回合没有文件改动、截图或检查。</div> : null}
      {files.length || screenshots.length || checks.length ? (
        <div className="turn-evidence-actions">
          {files.length ? (
            <button
              type="button"
              className="turn-evidence-action is-primary"
              disabled={!firstOpenable}
              title={firstOpenable ? '在 Git 中查看本轮第一个文件' : '任务仓库未就绪，暂时无法打开 diff'}
              onClick={openDiff}
            >
              查看 Diff
            </button>
          ) : null}
          {checks.length ? (
            <button type="button" className="turn-evidence-action" onClick={openCheck}>
              检查
            </button>
          ) : null}
          {screenshots.length ? (
            <button type="button" className="turn-evidence-action" onClick={openBrowser}>
              浏览器
            </button>
          ) : null}
        </div>
      ) : null}
    </section>
  )
}

// 一次读取任务的全部回合证据，按 turnId 建索引。lastTurn 变化时才重新读取，
// 避免流式输出期间反复请求；core 在读取时会补上尚未落盘的结束记录。
export function useTurnEvidence(
  taskId: string | null,
  lastTurnKey: string | null
): ReadonlyMap<string, TurnEvidence> {
  const rpc = useCore((state) => state.rpc)
  const supported = Boolean(rpc?.features.includes('task-turn-evidence'))
  const [evidence, setEvidence] = useState<ReadonlyMap<string, TurnEvidence>>(() => new Map())
  useEffect(() => {
    if (!rpc || !taskId || !supported) {
      setEvidence(new Map())
      return
    }
    let cancelled = false
    void rpc
      .call('tasks.turnEvidence', { id: taskId })
      .then((list) => {
        if (!cancelled) setEvidence(new Map(list.map((each) => [each.turnId, each])))
      })
      .catch(() => {
        if (!cancelled) setEvidence(new Map())
      })
    return () => {
      cancelled = true
    }
  }, [rpc, taskId, lastTurnKey, supported])
  return evidence
}
