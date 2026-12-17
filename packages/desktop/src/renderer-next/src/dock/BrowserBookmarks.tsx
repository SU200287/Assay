import { useCallback, useEffect, useState } from 'react'
import { matchBookmarks, type Bookmark } from '@antumi/protocol'
import { useCore } from '../core/core'

export function useBrowserBookmarks(): {
  supported: boolean
  bookmarks: Bookmark[]
  add: (url: string, title: string) => Promise<Bookmark>
  remove: (id: string) => Promise<void>
} {
  const rpc = useCore((state) => state.rpc)
  const supported = rpc?.features.includes('bookmarks') ?? false
  const [bookmarks, setBookmarks] = useState<Bookmark[]>([])

  useEffect(() => {
    setBookmarks([])
    if (!rpc || !supported) return
    let live = true
    const off = rpc.on('bookmarks.changed', ({ bookmarks: next }) => {
      if (live) setBookmarks(next)
    })
    void rpc.call('bookmarks.list', {}).then(
      (next) => {
        if (live) setBookmarks(next)
      },
      () => {}
    )
    return () => {
      live = false
      off()
    }
  }, [rpc, supported])

  const add = useCallback(
    async (url: string, title: string) => {
      if (!rpc) throw new Error('core 未连接')
      const bookmark = await rpc.call('bookmarks.add', { title, url, folder: null })
      setBookmarks((current) => [bookmark, ...current.filter((each) => each.id !== bookmark.id)])
      return bookmark
    },
    [rpc]
  )

  const remove = useCallback(
    async (id: string) => {
      if (!rpc) return
      await rpc.call('bookmarks.delete', { id })
      setBookmarks((current) => current.filter((each) => each.id !== id))
    },
    [rpc]
  )

  return { supported, bookmarks, add, remove }
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname
  } catch {
    return url
  }
}

export function BrowserBookmarksPanel({
  bookmarks,
  onOpen,
  onDelete
}: {
  bookmarks: readonly Bookmark[]
  onOpen: (url: string) => void
  onDelete: (id: string) => void
}) {
  const [query, setQuery] = useState('')
  const found = matchBookmarks(bookmarks, query)

  return (
    <div className="browser-bookmarks-panel">
      <input
        className="real-input"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        placeholder="搜索收藏"
        aria-label="搜索收藏"
      />
      {found.length ? (
        <ul className="browser-bookmark-list">
          {found.map((bookmark) => {
            const title = bookmark.title || hostOf(bookmark.url)
            return (
              <li className="browser-bookmark-row" key={bookmark.id}>
                <button type="button" className="browser-bookmark-open" title={bookmark.url} onClick={() => onOpen(bookmark.url)}>
                  <span className="browser-bookmark-title">{title}</span>
                  <span className="browser-bookmark-url">
                    {bookmark.folder ? `${bookmark.folder} · ` : ''}
                    {hostOf(bookmark.url)}
                  </span>
                </button>
                <button
                  type="button"
                  className="icon-btn tiny"
                  aria-label={`删除收藏 ${title}`}
                  title="删除收藏"
                  onClick={() => onDelete(bookmark.id)}
                >
                  ×
                </button>
              </li>
            )
          })}
        </ul>
      ) : (
        <p className="browser-drawer-empty">{query.trim() ? '没有匹配的收藏。' : '还没有收藏。地址栏的星标可以收藏当前页。'}</p>
      )}
    </div>
  )
}
