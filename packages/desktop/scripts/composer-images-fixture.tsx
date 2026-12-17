import { createRoot } from 'react-dom/client'
import type { RpcConnection } from '@antumi/protocol'
import { ComposerImages, useComposerImages } from '../src/renderer-next/src/conversation/ComposerImages'
import '../src/renderer-next/src/conversation/composer-images.css'

// 1x1 PNG：只用于触发真实的 File → hash → 分片上传链路。
const png = Uint8Array.from(
  atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='),
  (char) => char.charCodeAt(0)
)

type Call = { method: string; params: unknown }
const calls: Call[] = []
const notices: string[] = []
const rpc = {
  call: async (method: string, params: unknown): Promise<unknown> => {
    calls.push({ method, params })
    if (method === 'attachments.begin') return { uploadId: 'upload-1' }
    if (method === 'attachments.append') return {}
    if (method === 'attachments.commit') return { id: 'attachment-1' }
    if (method === 'attachments.stat') return { id: 'attachment-1' }
    throw new Error(`unexpected ${method}`)
  }
} as unknown as Pick<RpcConnection, 'call'>

function Harness() {
  const images = useComposerImages(rpc, (message) => notices.push(message))
  return (
    <div>
      <button
        id="add"
        onClick={() => images.addFiles([new File([png], 'paste.png', { type: 'image/png' })])}
      >
        add
      </button>
      <ComposerImages
        images={images.images}
        disabled={false}
        onRemove={images.remove}
        onRetry={images.retry}
      />
      <output id="state">
        {JSON.stringify(images.images.map((image) => ({
          status: image.status,
          progress: image.progress,
          id: image.attachmentId
        })))}
      </output>
      <output id="calls">{JSON.stringify(calls.map((call) => call.method))}</output>
      <output id="notices">{JSON.stringify(notices)}</output>
    </div>
  )
}

createRoot(document.getElementById('root')!).render(<Harness />)
