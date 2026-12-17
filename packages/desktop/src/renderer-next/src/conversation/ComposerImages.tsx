import { useCallback, useEffect, useRef, useState } from 'react'
import {
  ATTACHMENT_CHUNK_BYTES,
  IMAGE_MIME_TYPES,
  MAX_ATTACHMENT_BYTES,
  MAX_CHAT_IMAGES,
  type RpcConnection
} from '@antumi/protocol'
import { loadDraftImages, saveDraftImages } from './composer-draft'
import { hashBytes } from './attachment-hash'
import './composer-images.css'

/** 待发送图片的上传状态；草稿恢复后已上传的图片会直接进入 uploaded。 */
export type PendingImageStatus = 'queued' | 'uploading' | 'uploaded' | 'error'

/** 待发送的图片：本地预览始终保留，上传在加入时就开始，发送时只等待并取 id。 */
export type PendingImage = {
  /** 本地唯一键，仅用于列表渲染、移除和草稿恢复。 */
  key: string
  file: File
  /** 本地预览地址；移除图片或组件卸载时必须 revoke。 */
  url: string
  /** MIME+size+sha256，用于同一张图片只上传/发送一次。 */
  fingerprint: string | null
  status: PendingImageStatus
  /** 0..1；仅在上传期间有意义。 */
  progress: number
  attachmentId: string | null
  error: string | null
  attempts: number
}

export type ComposerImagesOptions = {
  /**
   * 传入会话 id 时，待发送图片会随该会话的草稿保存到 IndexedDB：
   * 切换聊天或重启应用后恢复预览、原始文件和已上传的附件 id。
   */
  draftId?: string | null
  /**
   * 图片从待发送列表移除（用户点删除或上传时发现重复被丢弃）时回调。
   * index 是移除前在列表中的位置（0 开始），调用方据此清理正文里的图片标记并重排编号。
   */
  onImageDropped?: (key: string, index: number) => void
}

export const IMAGE_ACCEPT = IMAGE_MIME_TYPES.join(',')

const MAX_ATTACHMENT_MB = MAX_ATTACHMENT_BYTES / (1024 * 1024)
const UPLOAD_CONCURRENCY = 3
const UPLOAD_TRIES = 3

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

// 稳定键让草稿元数据、恢复后的预览和删除操作指向同一张图；计数键在重启后会撞车。
function newImageKey(): string {
  const api = globalThis.crypto
  if (api && typeof api.randomUUID === 'function') return api.randomUUID()
  return `img-${Date.now()}-${Math.random().toString(36).slice(2)}`
}

function signatureOf(images: readonly PendingImage[]): string {
  return images
    .map((image) => `${image.key}:${image.file.size}:${image.attachmentId ?? ''}:${image.fingerprint ?? ''}`)
    .join('|')
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

type Waiter = {
  promise: Promise<string | null>
  resolve: (id: string | null) => void
  reject: (error: unknown) => void
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * 输入框里的图片：加入即后台上传（并发 3、失败重试、断线重连后重试），发送只等待并取附件 id。
 * 草稿仍保存原始字节，恢复时已有 id 的图片先校验 core 里还在，不在才重新上传。
 */
export function useComposerImages(
  rpc: Pick<RpcConnection, 'call'> | null,
  onError: (message: string) => void,
  options?: ComposerImagesOptions
) {
  const draftId = options?.draftId ?? null
  const [images, setImages] = useState<PendingImage[]>([])
  // 与 state 同步的镜像：事件处理里按当前数量判断上限，也便于卸载时统一释放 URL。
  const imagesRef = useRef<PendingImage[]>([])
  const rpcRef = useRef(rpc)
  const onErrorRef = useRef(onError)
  const onImageDroppedRef = useRef(options?.onImageDropped)
  const urls = useRef(new Set<string>())
  const waiters = useRef(new Map<string, Waiter>())
  const active = useRef(0)
  // 每次清空、切换草稿或重新恢复都递增；旧上传完成后据此丢弃结果。
  const generation = useRef(0)
  // 只有恢复完成后的变化才回写草稿，防止切换瞬间把上一个聊天的图片存到新聊天。
  const loadedFor = useRef<string | null>(null)
  const savedSignature = useRef<string | null>(null)

  useEffect(() => {
    onErrorRef.current = onError
  }, [onError])

  useEffect(() => {
    onImageDroppedRef.current = options?.onImageDropped
  }, [options?.onImageDropped])

  const commit = useCallback((next: PendingImage[]) => {
    imagesRef.current = next
    setImages(next)
  }, [])

  const update = useCallback((key: string, change: Partial<PendingImage>) => {
    commit(imagesRef.current.map((image) => (image.key === key ? { ...image, ...change } : image)))
  }, [commit])

  const ensureWaiter = useCallback((key: string) => {
    let waiter = waiters.current.get(key)
    if (waiter) return waiter
    let resolve!: (id: string | null) => void
    let reject!: (error: unknown) => void
    const promise = new Promise<string | null>((done, fail) => {
      resolve = done
      reject = fail
    })
    waiter = { promise, resolve, reject }
    waiters.current.set(key, waiter)
    return waiter
  }, [])

  const settle = useCallback((key: string, id: string | null) => {
    const waiter = waiters.current.get(key)
    waiters.current.delete(key)
    waiter?.resolve(id)
  }, [])

  const fail = useCallback((key: string, error: unknown) => {
    const waiter = waiters.current.get(key)
    waiters.current.delete(key)
    waiter?.reject(error)
  }, [])

  const drop = useCallback((key: string) => {
    const index = imagesRef.current.findIndex((image) => image.key === key)
    if (index < 0) return
    const target = imagesRef.current[index]!
    URL.revokeObjectURL(target.url)
    urls.current.delete(target.url)
    commit(imagesRef.current.filter((image) => image.key !== key))
    onImageDroppedRef.current?.(key, index)
  }, [commit])

  const upload = useCallback(async (key: string, connection: Pick<RpcConnection, 'call'>) => {
    const started = generation.current
    const item = imagesRef.current.find((image) => image.key === key)
    if (!item || item.status !== 'queued') return
    update(key, { status: 'uploading', progress: 0, error: null, attempts: item.attempts + 1 })
    let bytes: Uint8Array<ArrayBuffer>
    try {
      bytes = new Uint8Array(await item.file.arrayBuffer())
    } catch (error) {
      update(key, { status: 'error', error: `读取图片失败：${errorText(error)}` })
      fail(key, error)
      return
    }
    const fingerprint = `${item.file.type}:${item.file.size}:${await hashBytes(bytes)}`
    const list = imagesRef.current
    const mine = list.findIndex((image) => image.key === key)
    const winner = list.findIndex((image) => image.fingerprint === fingerprint && image.status !== 'error')
    // 同一张图已在列表里：后来的这张让位；发送时两张会指向同一个附件 id，最终会去重。
    if (winner >= 0 && winner < mine) {
      const first = list[winner]!
      const waiter = waiters.current.get(key)
      waiters.current.delete(key)
      if (first.attachmentId) waiter?.resolve(first.attachmentId)
      else void ensureWaiter(first.key).promise.then(
        (id) => waiter?.resolve(id),
        (error) => waiter?.reject(error)
      )
      drop(key)
      onErrorRef.current('同一张图片已在待发送列表中')
      return
    }
    update(key, { fingerprint })
    for (let attempt = 0; attempt < UPLOAD_TRIES; attempt++) {
      if (generation.current !== started) return
      try {
        const { uploadId } = await connection.call('attachments.begin', { size: bytes.byteLength })
        for (let offset = 0; offset < bytes.byteLength; offset += ATTACHMENT_CHUNK_BYTES) {
          const chunk = bytes.subarray(offset, Math.min(offset + ATTACHMENT_CHUNK_BYTES, bytes.byteLength))
          await connection.call('attachments.append', {
            uploadId,
            offset,
            data: bytesToBase64(chunk)
          })
          if (generation.current !== started) return
          update(key, { progress: Math.min(1, (offset + chunk.byteLength) / bytes.byteLength) })
        }
        const info = await connection.call('attachments.commit', { uploadId })
        if (generation.current !== started) return
        update(key, { status: 'uploaded', progress: 1, attachmentId: info.id })
        settle(key, info.id)
        return
      } catch (error) {
        if (generation.current !== started) return
        if (attempt + 1 < UPLOAD_TRIES) {
          await wait(400 * (attempt + 1))
          continue
        }
        const message = `图片上传失败：${errorText(error)}`
        update(key, { status: 'error', error: message })
        fail(key, new Error(message))
      }
    }
  }, [drop, ensureWaiter, fail, settle, update])

  const pump = useCallback(() => {
    const connection = rpcRef.current
    if (!connection) return
    while (active.current < UPLOAD_CONCURRENCY) {
      const next = imagesRef.current.find((image) => image.status === 'queued')
      if (!next) break
      active.current += 1
      // 状态必须由 upload() 切换：这里提前改成 uploading 会让 upload 的 queued 守卫直接返回，图片永远停在 0%。
      void upload(next.key, connection).finally(() => {
        active.current -= 1
        pump()
      })
    }
  }, [upload])

  const verifyUploaded = useCallback((connection: Pick<RpcConnection, 'call'>, started: number) => {
    for (const item of imagesRef.current) {
      if (item.status !== 'uploaded' || !item.attachmentId) continue
      void connection.call('attachments.stat', { id: item.attachmentId }).catch(() => {
        if (generation.current !== started) return
        // core 已清掉这个附件（例如草稿放了很久）：清空 id，重新上传。
        ensureWaiter(item.key)
        update(item.key, { status: 'queued', attachmentId: null, progress: 0 })
        pump()
      })
    }
  }, [ensureWaiter, pump, update])

  // 连接建立或重连：自动重试失败的上传，并核对恢复出来的附件 id 是否还在 core 里。
  useEffect(() => {
    rpcRef.current = rpc
    if (!rpc) return
    const started = generation.current
    for (const item of imagesRef.current) {
      if (item.status !== 'error') continue
      ensureWaiter(item.key)
      update(item.key, { status: 'queued', error: null, progress: 0 })
    }
    verifyUploaded(rpc, started)
    pump()
  }, [rpc, ensureWaiter, pump, update, verifyUploaded])

  // 切换会话：先停掉旧上传、清掉预览，再从 IndexedDB 恢复这个聊天的图片。
  useEffect(() => {
    const started = ++generation.current
    loadedFor.current = null
    savedSignature.current = null
    for (const waiter of waiters.current.values()) waiter.reject(new Error('草稿已切换'))
    waiters.current.clear()
    for (const image of imagesRef.current) URL.revokeObjectURL(image.url)
    urls.current.clear()
    imagesRef.current = []
    setImages([])
    if (!draftId) return
    let cancelled = false
    void loadDraftImages(draftId).then((restored) => {
      if (cancelled || started !== generation.current) return
      const existing = imagesRef.current
      const existingKeys = new Set(existing.map((image) => image.key))
      const restoredItems = restored
        .filter((entry) => !existingKeys.has(entry.key))
        .map((entry): PendingImage => {
          const url = URL.createObjectURL(entry.file)
          urls.current.add(url)
          const attachmentId = entry.attachmentId ?? null
          const image: PendingImage = {
            key: entry.key,
            file: entry.file,
            url,
            fingerprint: entry.hash ?? null,
            status: attachmentId ? 'uploaded' : 'queued',
            progress: attachmentId ? 1 : 0,
            attachmentId,
            error: null,
            attempts: 0
          }
          if (!attachmentId) ensureWaiter(entry.key)
          return image
        })
      const merged = [...restoredItems, ...existing]
      imagesRef.current = merged
      loadedFor.current = draftId
      if (!existing.length) savedSignature.current = signatureOf(merged)
      setImages(merged)
      if (rpcRef.current) verifyUploaded(rpcRef.current, started)
      pump()
    })
    return () => {
      cancelled = true
    }
  }, [draftId, ensureWaiter, pump, verifyUploaded])

  // 图片列表变化后覆盖保存这条会话的草稿图片；进度变化不触发元数据重写。
  useEffect(() => {
    if (!draftId || loadedFor.current !== draftId) return
    const signature = signatureOf(images)
    if (signature === savedSignature.current) return
    savedSignature.current = signature
    void saveDraftImages(
      draftId,
      imagesRef.current.map((image) => ({
        key: image.key,
        file: image.file,
        attachmentId: image.attachmentId,
        hash: image.fingerprint
      }))
    )
  }, [images, draftId])

  useEffect(() => {
    const live = urls.current
    return () => {
      for (const url of live) URL.revokeObjectURL(url)
      live.clear()
      for (const waiter of waiters.current.values()) waiter.reject(new Error('输入框已关闭'))
      waiters.current.clear()
    }
  }, [])

  const addFiles = useCallback((files: readonly File[]) => {
    const accepted: PendingImage[] = []
    const firstNumber = imagesRef.current.length + 1
    let room = MAX_CHAT_IMAGES - imagesRef.current.length
    for (const file of files) {
      const name = displayName(file)
      // 只接受 core 支持的图片类型，其他文件忽略并提示。
      if (!isImageFile(file)) {
        onErrorRef.current(`仅支持 PNG、JPEG、WebP 或 GIF 图片：${name}`)
        continue
      }
      // 空文件和超过 core 上限的图片不加入，避免上传时才失败。
      if (file.size <= 0 || file.size > MAX_ATTACHMENT_BYTES) {
        onErrorRef.current(`图片大小需在 ${MAX_ATTACHMENT_MB} MB 以内：${name}`)
        continue
      }
      if (room <= 0) {
        onErrorRef.current(`一条消息最多 ${MAX_CHAT_IMAGES} 张图片`)
        break
      }
      // 先用文件名/大小/时间挡住明显重复，内容 hash 稍后在上传时补上。
      const known = [...imagesRef.current, ...accepted].some(
        (image) =>
          image.file.name === file.name &&
          image.file.size === file.size &&
          image.file.lastModified === file.lastModified
      )
      if (known) {
        onErrorRef.current(`同一张图片已在待发送列表中：${name}`)
        continue
      }
      const key = newImageKey()
      const url = URL.createObjectURL(file)
      urls.current.add(url)
      ensureWaiter(key)
      accepted.push({
        key,
        file,
        url,
        fingerprint: null,
        status: 'queued',
        progress: 0,
        attachmentId: null,
        error: null,
        attempts: 0
      })
      room -= 1
    }
    if (!accepted.length) return []
    commit([...imagesRef.current, ...accepted])
    pump()
    // 返回新加入图片的正文标记编号（对应待发送列表顺序，从 1 开始）。
    return accepted.map((image, index) => ({ key: image.key, number: firstNumber + index }))
  }, [commit, ensureWaiter, pump])

  const remove = useCallback((key: string) => {
    fail(key, new Error('图片已移除'))
    drop(key)
  }, [drop, fail])

  const retry = useCallback((key: string) => {
    const item = imagesRef.current.find((image) => image.key === key)
    if (!item || item.status === 'uploaded') return
    ensureWaiter(key)
    update(key, { status: 'queued', error: null, progress: 0 })
    pump()
  }, [ensureWaiter, pump, update])

  const clear = useCallback(() => {
    generation.current += 1
    for (const waiter of waiters.current.values()) waiter.reject(new Error('图片已清空'))
    waiters.current.clear()
    for (const image of imagesRef.current) URL.revokeObjectURL(image.url)
    urls.current.clear()
    imagesRef.current = []
    setImages([])
  }, [])

  // 只移除已发送的那几张；不改 generation，发送期间新贴的图片和上传继续保留。
  const removeKeys = useCallback((keys: readonly string[]) => {
    if (!keys.length) return
    const sent = new Set(keys)
    const kept: PendingImage[] = []
    for (const image of imagesRef.current) {
      if (!sent.has(image.key)) {
        kept.push(image)
        continue
      }
      URL.revokeObjectURL(image.url)
      urls.current.delete(image.url)
      waiters.current.delete(image.key)
    }
    if (kept.length !== imagesRef.current.length) commit(kept)
  }, [commit])

  // 发送时等待这批图片上传完成，返回去重后的附件 id；任一张失败则整体拒绝。
  const waitForImages = useCallback(async (keys?: readonly string[]): Promise<string[]> => {
    const selected = keys ?? imagesRef.current.map((image) => image.key)
    const snapshot = selected
      .map((key) => imagesRef.current.find((image) => image.key === key))
      .filter((image): image is PendingImage => image !== undefined)
    if (!snapshot.length) return []
    if (!rpcRef.current) throw new Error('core 未连接，图片还没有上传')
    pump()
    const ids = await Promise.all(snapshot.map(async (image) => {
      if (image.status === 'uploaded' && image.attachmentId) return image.attachmentId
      if (image.status === 'error') throw new Error(image.error ?? '图片上传失败')
      const id = await ensureWaiter(image.key).promise
      if (!id) throw new Error('图片没有上传完成')
      return id
    }))
    return [...new Set(ids)]
  }, [ensureWaiter, pump])

  const uploading = images.some((image) => image.status === 'queued' || image.status === 'uploading')
  const failed = images.some((image) => image.status === 'error')

  return { images, addFiles, remove, retry, clear, removeKeys, waitForImages, uploading, failed }
}

/** 输入框上方的待发送图片缩略图，带上传进度和失败重试。 */
export function ComposerImages({
  images,
  disabled,
  onRemove,
  onRetry
}: {
  images: readonly PendingImage[]
  disabled: boolean
  onRemove: (key: string) => void
  onRetry: (key: string) => void
}) {
  const [open, setOpen] = useState<PendingImage | null>(null)

  useEffect(() => {
    if (!open) return
    const close = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(null)
    }
    window.addEventListener('keydown', close)
    return () => window.removeEventListener('keydown', close)
  }, [open])

  if (!images.length) return null
  return (
    <>
      <div className="composer-images" aria-label="待发送的图片">
        {images.map((image) => (
          <div key={image.key} className="composer-image" data-status={image.status}>
            <button
              type="button"
              className="composer-image-open"
              onClick={() => setOpen(image)}
              aria-label={`查看大图：${displayName(image.file)}`}
              title="点击查看大图"
            >
              <img src={image.url} alt={displayName(image.file)} draggable={false} />
            </button>
            {image.status === 'queued' || image.status === 'uploading' ? (
              <span className="composer-image-upload" role="status" title="正在上传图片">
                <span
                  className="composer-image-upload-fill"
                  style={{ width: `${Math.round(image.progress * 100)}%` }}
                />
                <span className="composer-image-upload-label">
                  {image.status === 'queued' ? '等待' : `${Math.round(image.progress * 100)}%`}
                </span>
              </span>
            ) : null}
            {image.status === 'error' ? (
              <button
                type="button"
                className="composer-image-retry"
                title={image.error ?? '上传失败'}
                onClick={() => onRetry(image.key)}
              >
                重试
              </button>
            ) : null}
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
      {open ? (
        <div
          className="shot-overlay"
          role="dialog"
          aria-modal="true"
          aria-label={displayName(open.file)}
          onClick={() => setOpen(null)}
        >
          <img src={open.url} alt={displayName(open.file)} />
          <button type="button" className="shot-close" aria-label="关闭大图">
            Esc
          </button>
        </div>
      ) : null}
    </>
  )
}
