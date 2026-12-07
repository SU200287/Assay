import { useEffect, useRef, useState } from 'react'
import {
  ATTACHMENT_CHUNK_BYTES,
  IMAGE_MIME_TYPES,
  MAX_ATTACHMENT_BYTES,
  MAX_CHAT_IMAGES,
  type RpcConnection
} from '@antumi/protocol'
import './composer-images.css'

/** 待发送的图片：发送前只在本机持有原始文件，不上传也不读取内容。 */
export type PendingImage = {
  /** 本地唯一键，仅用于列表渲染和移除。 */
  key: string
  file: File
  /** 本地预览地址；移除图片或组件卸载时必须 revoke。 */
  url: string
}

export const IMAGE_ACCEPT = IMAGE_MIME_TYPES.join(',')

const MAX_ATTACHMENT_MB = MAX_ATTACHMENT_BYTES / (1024 * 1024)

// btoa 只接受二进制字符串；分片转换，避免把整张图展开进一次调用而溢出调用栈。
const BASE64_SLICE = 0x8000

function bytesToBase64(bytes: Uint8Array): string {
  let binary = ''
  for (let offset = 0; offset < bytes.length; offset += BASE64_SLICE) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + BASE64_SLICE))
  }
  return btoa(binary)
}

// 只认 protocol 声明的图片 MIME 类型，避免把其他文件交给 core 后才发现不支持。
function isImageFile(file: File): boolean {
  return IMAGE_MIME_TYPES.some((type) => type === file.type)
}

/** 只取剪贴板里的图片文件；纯文本粘贴保持浏览器原生行为。 */
export function imageFilesOf(data: DataTransfer | null): File[] {
  return [...(data?.files ?? [])].filter(isImageFile)
}

// 剪贴板里的截图通常叫 image.png，用更直观的文字替代，不读取图片内容。
function displayName(file: File): string {
  return file.name || '剪贴板图片'
}

export function useComposerImages(onError: (message: string) => void) {
  const [images, setImages] = useState<PendingImage[]>([])
  // 与 state 同步的镜像：事件处理里按当前数量判断上限，也便于卸载时统一释放 URL。
  const imagesRef = useRef<PendingImage[]>([])
  const urls = useRef(new Set<string>())
  const nextKey = useRef(0)

  // 组件卸载时释放全部预览地址，避免 object URL 泄漏。
  useEffect(() => {
    const live = urls.current
    return () => {
      for (const url of live) URL.revokeObjectURL(url)
      live.clear()
    }
  }, [])

  const addFiles = (files: readonly File[]) => {
    const accepted: PendingImage[] = []
    let room = MAX_CHAT_IMAGES - imagesRef.current.length
    for (const file of files) {
      const name = displayName(file)
      // 只接受 core 支持的图片类型，其他文件忽略并提示。
      if (!isImageFile(file)) {
        onError(`仅支持 PNG、JPEG、WebP 或 GIF 图片：${name}`)
        continue
      }
      // 空文件和超过 core 上限的图片不加入，避免发送时才失败。
      if (file.size <= 0 || file.size > MAX_ATTACHMENT_BYTES) {
        onError(`图片大小需在 ${MAX_ATTACHMENT_MB} MB 以内：${name}`)
        continue
      }
      if (room <= 0) {
        onError(`一条消息最多 ${MAX_CHAT_IMAGES} 张图片`)
        break
      }
      const url = URL.createObjectURL(file)
      urls.current.add(url)
      accepted.push({ key: String(nextKey.current++), file, url })
      room -= 1
    }
    if (!accepted.length) return
    imagesRef.current = [...imagesRef.current, ...accepted]
    setImages(imagesRef.current)
  }

  const remove = (key: string) => {
    const target = imagesRef.current.find((image) => image.key === key)
    if (!target) return
    URL.revokeObjectURL(target.url)
    urls.current.delete(target.url)
    imagesRef.current = imagesRef.current.filter((image) => image.key !== key)
    setImages(imagesRef.current)
  }

  const clear = () => {
    for (const image of imagesRef.current) {
      URL.revokeObjectURL(image.url)
      urls.current.delete(image.url)
    }
    imagesRef.current = []
    setImages(imagesRef.current)
  }

  return { images, addFiles, remove, clear }
}

/** 逐个上传图片，返回 conversations.send 需要的附件 id；任一张失败则整体抛出。 */
export async function uploadImages(
  rpc: Pick<RpcConnection, 'call'>,
  images: readonly PendingImage[]
): Promise<string[]> {
  const ids: string[] = []
  for (const image of images) {
    const bytes = new Uint8Array(await image.file.arrayBuffer())
    const { uploadId } = await rpc.call('attachments.begin', { size: bytes.byteLength })
    // core 的 append 要求 offset 连续且每块不超过 512 KiB，按顺序分片发送。
    for (let offset = 0; offset < bytes.byteLength; offset += ATTACHMENT_CHUNK_BYTES) {
      await rpc.call('attachments.append', {
        uploadId,
        offset,
        data: bytesToBase64(bytes.subarray(offset, offset + ATTACHMENT_CHUNK_BYTES))
      })
    }
    const info = await rpc.call('attachments.commit', { uploadId })
    ids.push(info.id)
  }
  return ids
}

/** 输入框上方的待发送图片缩略图，移除按钮是角标上的 ×。 */
export function ComposerImages({
  images,
  disabled,
  onRemove
}: {
  images: readonly PendingImage[]
  disabled: boolean
  onRemove: (key: string) => void
}) {
  if (!images.length) return null
  return (
    <div className="composer-images" aria-label="待发送的图片">
      {images.map((image) => (
        <div key={image.key} className="composer-image">
          <img src={image.url} alt={displayName(image.file)} draggable={false} />
          <button
            type="button"
            className="composer-image-remove"
            onClick={() => onRemove(image.key)}
            disabled={disabled}
            aria-label={`移除图片：${displayName(image.file)}`}
            title="移除图片"
          >
            ×
          </button>
        </div>
      ))}
    </div>
  )
}
