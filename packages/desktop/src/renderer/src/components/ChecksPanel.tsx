import { useEffect, useState } from 'react'
import type { Task, TaskCheck } from '@antumi/protocol'
import { t } from '../i18n'
import { useCore } from '../core-store'

const STATUS_LABEL = {
  passed: 'ChecksPanel.passed',
  failed: 'ChecksPanel.failed',
  stopped: 'ChecksPanel.stopped',
  stale: 'ChecksPanel.stale'
} as const satisfies Record<TaskCheck['status'], string>

// The task's acceptance evidence: the checks recorded when it was handed in, and what acceptance
// will run next. A passed result from before the workspace moved is shown as stale, not passed.
export function ChecksPanel({ task }: { task: Task }) {
  const rpc = useCore((state) => state.rpc)
  const primary = task.repos[0]?.path ?? null
  const [config, setConfig] = useState<{ check: string | null } | null>(null)
  const [checks, setChecks] = useState<TaskCheck[] | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!rpc || !primary) {
      setConfig({ check: null })
      return
    }
    let current = true
    setConfig(null)
    setError(null)
    void rpc.call('projects.config', { path: primary }).then((info) => {
      if (current) setConfig({ check: info?.config.check?.trim() || null })
    }, (failure: unknown) => {
      if (current) setError(failure instanceof Error ? failure.message : String(failure))
    })
    return () => { current = false }
  }, [rpc, primary])

  useEffect(() => {
    if (!rpc) {
      setChecks([])
      return
    }
    let current = true
    setChecks(null)
    void rpc.call('tasks.checks', { id: task.id }).then((found) => {
      if (current) setChecks(found)
    }, () => {
      if (current) setChecks([])
    })
    return () => { current = false }
  }, [rpc, task.id, task.updatedAt])

  if (!primary) return <p className="inspector-empty muted">{t('ChecksPanel.noProject')}</p>
  if (error) return <p className="inspector-empty muted">{t('ChecksPanel.readFailed', { value1: error })}</p>
  if (config === null) return <p className="inspector-empty muted">{t('ChecksPanel.loading')}</p>

  const latest = checks?.[0] ?? null
  return (
    <section className="checks-panel" aria-label={t('ChecksPanel.title')}>
      <h3 className="inspector-section-title">{t('ChecksPanel.title')}</h3>
      {latest ? (
        <div className="check-result" data-status={latest.status}>
          <div className="check-result-head">
            <strong>{t(STATUS_LABEL[latest.status])}</strong>
            <code className="check-result-command" title={latest.cwd}>{latest.command}</code>
            <span className="check-result-meta">
              {latest.exitCode === null ? t('ChecksPanel.noExitCode') : `exit ${latest.exitCode}`}
              {' · '}
              {Math.round(latest.durationMs / 100) / 10}s
            </span>
          </div>
          {latest.status === 'stale' && <p className="inspector-note">{t('ChecksPanel.staleNote')}</p>}
          {latest.output && <pre className="checks-command"><code>{latest.output}</code></pre>}
        </div>
      ) : (
        <p className="inspector-note muted">{checks === null ? t('ChecksPanel.loading') : t('ChecksPanel.noRuns')}</p>
      )}
      {config.check ? (
        <>
          <p className="inspector-note">{t('ChecksPanel.commandNote')}</p>
          <pre className="checks-command"><code>{config.check}</code></pre>
        </>
      ) : (
        <p className="inspector-note">{t('ChecksPanel.noCommand')}</p>
      )}
      {checks && checks.length > 1 && (
        <details className="check-history">
          <summary>{t('ChecksPanel.history', { count: checks.length })}</summary>
          <ul>
            {checks.map((check) => (
              <li key={check.id} data-status={check.status}>
                <span>{t(STATUS_LABEL[check.status])}</span>
                <code>{check.command}</code>
                <span className="muted">{new Date(check.createdAt).toLocaleTimeString()}</span>
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  )
}
