import { useEffect, useState } from 'react'
import type { DirectoryEntry } from '@antumi/protocol'
import { useCore } from '../core/core'
import { Icon } from '../ui/Icon'
import './explorer.css'

function parentOf(path: string): string | null {
  const index = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'))
  return index > 0 ? path.slice(0, index) : null
}

function nameOf(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).at(-1) ?? path
}

export function ExplorerPanel({ conversationId, root }: { conversationId: string; root: string }) {
  const rpc = useCore((state) => state.rpc)
  const [path, setPath] = useState(root)
  const [entries, setEntries] = useState<DirectoryEntry[]>([])
  const [file, setFile] = useState<{ path: string; text: string } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)

  useEffect(() => {
    setPath(root)
    setFile(null)
  }, [root, conversationId])

  useEffect(() => {
    if (!rpc || !conversationId || !path) return
    let disposed = false
    setLoading(true)
    setError(null)
    void rpc
      .call('files.list', { conversationId, path })
      .then((listing) => {
        if (disposed) return
        const sorted = [...listing.entries].sort((left, right) => {
          if (left.kind !== right.kind) return left.kind === 'directory' ? -1 : 1
          return left.name.localeCompare(right.name)
        })
        setEntries(sorted)
      })
      .catch((reason) => {
        if (!disposed) setError(reason instanceof Error ? reason.message : String(reason))
      })
      .finally(() => {
        if (!disposed) setLoading(false)
      })
    return () => {
      disposed = true
    }
  }, [rpc, conversationId, path])

  const open = async (entry: DirectoryEntry) => {
    if (entry.kind === 'directory') {
      setFile(null)
      setPath(entry.path)
      return
    }
    if (!rpc || !conversationId) return
    setError(null)
    try {
      const read = await rpc.call('files.read', { conversationId, path: entry.path })
      if (read.kind === 'text') setFile({ path: entry.path, text: read.text })
      else setError(`无法读取 ${entry.name}：${read.reason}`)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    }
  }

  const up = parentOf(path)

  return (
    <div className="explorer">
      <div className="explorer-head">
        <button type="button" className="icon-btn tiny" title="上一级" aria-label="上一级" disabled={!up || up.length < root.length} onClick={() => up && setPath(up)}>
          <Icon name="chevron" size={12} />
        </button>
        <span className="explorer-path mono" title={path}>
          {nameOf(path)}
        </span>
      </div>
      {error ? <div className="note real-error">{error}</div> : null}
      <div className="explorer-list" role="tree" aria-label="项目文件">
        {loading && entries.length === 0 ? <div className="note">正在读取文件…</div> : null}
        {entries.map((entry) => (
          <button
            key={entry.path}
            type="button"
            role="treeitem"
            className="explorer-row"
            onClick={() => void open(entry)}
            title={entry.path}
          >
            <Icon name={entry.kind === 'directory' ? 'folder' : 'file'} size={12} />
            <span className="explorer-name">{entry.name}</span>
            {entry.symlink ? <span className="explorer-tag">link</span> : null}
          </button>
        ))}
        {!loading && entries.length === 0 && !error ? <div className="note">这个目录是空的。</div> : null}
      </div>
      {file ? (
        <div className="explorer-preview">
          <div className="explorer-preview-head">
            <span className="mono" title={file.path}>{nameOf(file.path)}</span>
            <button type="button" className="icon-btn tiny" aria-label="关闭预览" onClick={() => setFile(null)}>
              ×
            </button>
          </div>
          <pre>{file.text}</pre>
        </div>
      ) : null}
    </div>
  )
}
