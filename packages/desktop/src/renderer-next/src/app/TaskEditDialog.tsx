import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import type { Task } from '@antumi/protocol'
import { useCore } from '../core/core'
import { useShell } from './store'
import './task-launch.css'
import './task-edit.css'
import { AutoGrowTextarea } from '../ui/AutoGrowTextarea'

/** 编辑任务标题和详情；依赖与启动选项仍在各自的面板里。 */
export function TaskEditDialog({ task, onClose }: { task: Task; onClose: () => void }) {
  const rpc = useCore((state) => state.rpc)
  const notify = useShell((state) => state.notify)
  const [title, setTitle] = useState(task.title)
  const [details, setDetails] = useState(task.details)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      event.preventDefault()
      event.stopPropagation()
      if (!busy) onClose()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [busy, onClose])

  const save = async () => {
    if (!rpc || busy) return
    const nextTitle = title.trim()
    if (!nextTitle) {
      setError('标题不能为空。')
      return
    }
    setBusy(true)
    setError(null)
    try {
      const updated = await rpc.call('tasks.update', {
        id: task.id,
        title: nextTitle,
        details
      })
      useCore.setState((state) => ({
        tasks: [updated, ...state.tasks.filter((each) => each.id !== updated.id)]
      }))
      notify('任务已更新')
      onClose()
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setBusy(false)
    }
  }

  return createPortal(
    <div
      className="task-launch-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !busy) onClose()
      }}
    >
      <div className="task-launch-dialog task-edit-dialog" role="dialog" aria-modal="true" aria-label="编辑任务">
        <header className="task-launch-head">
          <div>
            <span className="section-label">编辑任务</span>
            <h2>{task.title}</h2>
          </div>
          <button type="button" className="icon-btn tiny" aria-label="关闭" disabled={busy} onClick={onClose}>
            ×
          </button>
        </header>
        <form
          className="task-edit-form"
          onSubmit={(event) => {
            event.preventDefault()
            void save()
          }}
        >
          <label>
            <span>标题</span>
            <input
              value={title}
              onChange={(event) => setTitle(event.target.value)}
              maxLength={200}
              autoFocus
              disabled={busy}
            />
          </label>
          <label>
            <span>详情</span>
            <AutoGrowTextarea
              maxHeight={380}
              value={details}
              onChange={(event) => setDetails(event.target.value)}
              rows={8}
              disabled={busy}
            />
          </label>
          <div className="task-edit-starts">
            <span className="task-edit-starts-title">起点记录</span>
            {task.repos.map((repo) => (
              <div className="task-edit-start" key={repo.path}>
                <span className="mono" title={repo.path}>
                  {repo.path}
                </span>
                <span>
                  {repo.reference
                    ? '只读参考'
                    : repo.start
                      ? `${repo.start.ref} · ${repo.start.commit.slice(0, 7)} · ${new Date(repo.start.at).toLocaleString()}${
                          repo.start.note === 'fetch-failed'
                            ? '（拉取失败，用本地）'
                            : repo.start.note === 'no-remote-default'
                              ? '（无远端默认分支）'
                              : ''
                        }`
                      : repo.branch
                        ? `${repo.branch}（已创建）`
                        : '尚未创建工作树'}
                </span>
              </div>
            ))}
          </div>
          {error ? <div className="task-launch-error">{error}</div> : null}
          <footer className="task-launch-foot">
            <span className="task-launch-note">依赖和启动选项在看板、启动确认里修改。</span>
            <button type="button" className="btn small ghost" disabled={busy} onClick={onClose}>
              取消
            </button>
            <button type="submit" className="btn primary" disabled={busy || !title.trim()}>
              {busy ? '保存中…' : '保存'}
            </button>
          </footer>
        </form>
      </div>
    </div>,
    document.body
  )
}
