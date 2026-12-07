import { useEffect, useState } from 'react'
import { useCore } from '../core/core'

const CHUNK = 512 * 1024
const cache = new Map<string, Promise<string>>()

async function load(
  rpc: NonNullable<ReturnType<typeof useCore.getState>['rpc']>,
  id: string
): Promise<string> {
  const info = await rpc.call('attachments.stat', { id })
  const parts: string[] = []
  for (let offset = 0; offset < info.size; offset += CHUNK) {
    const part = await rpc.call('attachments.read', {
      id,
      offset,
      length: Math.min(CHUNK, info.size - offset)
    })
    parts.push(part.data)
  }
  return `data:${info.mime};base64,${parts.join('')}`
}

export function AttachmentImage({ id, alt, className }: { id: string; alt: string; className?: string }) {
  const rpc = useCore((state) => state.rpc)
  const [src, setSrc] = useState<string | null>(null)
  const [error, setError] = useState(false)

  useEffect(() => {
    if (!rpc) return
    let disposed = false
    const pending = cache.get(id) ?? load(rpc, id)
    cache.set(id, pending)
    void pending
      .then((value) => {
        if (!disposed) setSrc(value)
      })
      .catch(() => {
        if (!disposed) setError(true)
      })
    return () => {
      disposed = true
    }
  }, [rpc, id])

  if (error) return <div className="note">截图读取失败</div>
  if (!src) return <div className="note">正在读取截图…</div>
  return <img className={className ?? 'tool-shot'} src={src} alt={alt} loading="lazy" />
}
