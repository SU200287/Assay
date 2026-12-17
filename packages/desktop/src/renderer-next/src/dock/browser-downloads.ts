import type { BrowserDownload } from '@antumi/protocol'

export function downloadSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  const [value, unit] =
    bytes < 1024 ** 2
      ? [bytes / 1024, 'KB']
      : bytes < 1024 ** 3
        ? [bytes / 1024 ** 2, 'MB']
        : [bytes / 1024 ** 3, 'GB']
  return `${value < 10 ? value.toFixed(1) : Math.round(value)} ${unit}`
}

export function downloadPercent(download: Pick<BrowserDownload, 'receivedBytes' | 'totalBytes'>): number | null {
  if (download.totalBytes <= 0) return null
  return Math.min(100, Math.floor((download.receivedBytes / download.totalBytes) * 100))
}

export function activeDownloadCount(downloads: readonly BrowserDownload[]): number {
  return downloads.filter((download) => download.state === 'progressing').length
}
