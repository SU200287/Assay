import { useEffect, useState } from 'react'
import { fileIconId, fileIconUrl, loadFileIcons } from '../file-icons'
import { DocumentIcon } from './icons'

export function FileTypeIcon({ path, directory = false, expanded = false, root = false, dark }: {
  path: string; directory?: boolean; expanded?: boolean; root?: boolean; dark: boolean
}) {
  // The icon manifest is megabytes; the generic document icon shows until it arrives.
  const [loaded, setLoaded] = useState(false)
  useEffect(() => {
    let alive = true
    void loadFileIcons().then(() => { if (alive) setLoaded(true) }).catch(() => {})
    return () => { alive = false }
  }, [])
  const url = loaded ? fileIconUrl(fileIconId(path, { directory, expanded, root, dark })) : undefined
  return <span className="file-tree-icon" aria-hidden>
    {url ? <img src={url} alt="" width={16} height={16} loading="lazy" decoding="async" /> : <DocumentIcon />}
  </span>
}
