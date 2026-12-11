import { useEffect, useState } from 'react'
import type { TurnEvidence } from '@antumi/protocol'
import { useCore } from '../core/core'
import { AttachmentImage } from '../ui/AttachmentImage'
import { Icon } from '../ui/Icon'
import { checkStatusLabel } from './turn-delivery'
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
export function TurnEvidenceCard({ evidence }: { evidence: TurnEvidence }) {
  const checks = evidence.checks
  const screenshots = evidence.screenshots
  const files = evidence.files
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
    window.dispatchEvent(new CustomEvent('assay:open-dock', { detail: { tab: 'browser' } }))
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
              key={file.path}
              title={file.project ? file.path : `${file.path}（未匹配到任务仓库）`}
              disabled={!file.project}
              onClick={() => openFile(file)}
            >
              <Icon name="file" size={11} />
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
