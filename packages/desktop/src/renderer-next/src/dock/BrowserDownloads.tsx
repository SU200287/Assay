import { useCallback, useEffect, useState } from 'react'
import type { BrowserDownload } from '@antumi/protocol'
import { useCore } from '../core/core'
import { activeDownloadCount, downloadPercent, downloadSize } from './browser-downloads'

export function useBrowserDownloads(): { supported: boolean; downloads: BrowserDownload[] } {
  const rpc = useCore((state) => state.rpc)
  const supported = rpc?.features.includes('browser-file-transfers') ?? false
  const [downloads, setDownloads] = useState<BrowserDownload[]>([])

  useEffect(() => {
    setDownloads([])
    if (!rpc || !supported) return
    let live = true
    const off = rpc.on('browser.downloadsChanged', ({ downloads: next }) => {
      if (live) setDownloads(next)
    })
    void rpc.call('browser.downloads', {}).then(
      (next) => {
        if (live) setDownloads(next)
      },
      () => {}
    )
    return () => {
      live = false
      off()
    }
  }, [rpc, supported])

  return { supported, downloads }
}

export function BrowserDownloadsPanel({
  downloads,
  onError
}: {
  downloads: readonly BrowserDownload[]
  onError: (message: string) => void
}) {
  const rpc = useCore((state) => state.rpc)
  const [acting, setActing] = useState<string | null>(null)

  const act = useCallback(
    async (download: BrowserDownload, action: 'open' | 'reveal' | 'cancel') => {
      if (!rpc || acting) return
      setActing(download.id)
      try {
        await rpc.call('browser.downloadAction', { id: download.id, action })
      } catch (error) {
        onError(`下载操作失败：${error instanceof Error ? error.message : String(error)}`)
      } finally {
        setActing(null)
      }
    },
    [rpc, acting, onError]
  )

  if (!downloads.length) {
    return <p className="browser-drawer-empty">还没有下载。页面下载的文件会显示在这里。</p>
  }

  return (
    <div className="browser-downloads">
      <div className="browser-downloads-head">
        <span>下载</span>
        <span>{activeDownloadCount(downloads)} 个进行中</span>
      </div>
      <ul className="browser-download-list">
        {downloads.map((download) => {
          const active = download.state === 'progressing'
          const percentage = downloadPercent(download)
          const state = download.paused
            ? '已暂停'
            : download.state === 'completed'
              ? '已完成'
              : download.state === 'cancelled'
                ? '已取消'
                : download.state === 'interrupted'
                  ? '已中断'
                  : '下载中'
          return (
            <li className="browser-download-row" key={download.id}>
              <div className="browser-download-name" title={download.path || download.url}>
                {download.filename || download.url}
              </div>
              <div className="browser-download-meta">
                <span>
                  {downloadSize(download.receivedBytes)}
                  {download.totalBytes > 0 ? ` / ${downloadSize(download.totalBytes)}` : ''}
                  {active && percentage !== null ? ` · ${percentage}%` : ''}
                </span>
                <span>{state}</span>
              </div>
              {active ? (
                <div className="browser-download-actions">
                  <progress
                    max={download.totalBytes || undefined}
                    value={download.totalBytes > 0 ? download.receivedBytes : undefined}
                    aria-label={`${download.filename} 下载进度`}
                  />
                  <button
                    type="button"
                    className="btn small ghost"
                    disabled={acting !== null}
                    onClick={() => void act(download, 'cancel')}
                  >
                    取消
                  </button>
                </div>
              ) : download.state === 'completed' ? (
                <div className="browser-download-actions">
                  <button
                    type="button"
                    className="btn small ghost"
                    disabled={acting !== null}
                    onClick={() => void act(download, 'open')}
                  >
                    打开
                  </button>
                  <button
                    type="button"
                    className="btn small ghost"
                    disabled={acting !== null}
                    onClick={() => void act(download, 'reveal')}
                  >
                    显示位置
                  </button>
                </div>
              ) : null}
            </li>
          )
        })}
      </ul>
    </div>
  )
}
