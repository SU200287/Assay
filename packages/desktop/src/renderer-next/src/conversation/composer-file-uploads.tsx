import { useCallback, useEffect, useRef, useState } from 'react'
import { MAX_ATTACHMENT_BYTES, type RpcConnection } from '@antumi/protocol'
import { hashBytes } from './attachment-hash'
import type { MentionTarget } from './composer-content'

const UPLOAD_CONCURRENCY = 3
const UPLOAD_TRIES = 3
const MAX_PENDING_FILES = 20

export type PendingFileStatus = 'waiting' | 'queued' | 'uploading' | 'error'

export type PendingFile = {
  key: string
  file: File
  name: string
  status: PendingFileStatus
  /** 0..1；仅在上传期间有意义。 */
  progress: number
  error: string | null
  attempts: number
  fingerprint: string | null
}

function newFileKey(): string {
  const api = globalThis.crypto
  if (api && typeof api.randomUUID === 'function') return api.randomUUID()
  return `file-${Date.now()}-${Math.random().toString(36).slice(2)}`
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * 把一个文件上传到会话的附件目录，返回 Agent 可读的路径引用。
 * 只走字节上传，因此浏览器、远程 core 和本地 core 行为一致；文件永不需要客户端的本地路径。
 */
export async function uploadFileToConversation(
  rpc: Pick<RpcConnection, 'call' | 'features'>,
  conversationId: string,
  file: File,
  onProgress?: (progress: number) => void
): Promise<MentionTarget> {
  if (!rpc.features.includes('attachment-files')) {
    throw new Error('当前 core 还不支持直接上传文件，请升级 core')
  }
  if (file.size <= 0 || file.size > MAX_ATTACHMENT_BYTES) {
    throw new Error(`文件大小需在 ${MAX_ATTACHMENT_BYTES / (1024 * 1024)} MB 以内：${file.name}`)
  }
  const bytes = new Uint8Array(await file.arrayBuffer())
  const { uploadId } = await rpc.call('attachments.begin', { size: bytes.byteLength })
  const chunkSize = 512 * 1024
  for (let offset = 0; offset < bytes.byteLength; offset += chunkSize) {
    const chunk = bytes.subarray(offset, Math.min(offset + chunkSize, bytes.byteLength))
    await rpc.call('attachments.append', {
      uploadId,
      offset,
      data: bytesToBase64(chunk)
    })
    onProgress?.(Math.min(1, (offset + chunk.byteLength) / bytes.byteLength))
  }
  const result = await rpc.call('attachments.commitFile', {
    uploadId,
    conversationId,
    name: file.webkitRelativePath || file.name
  })
  return { kind: 'file', path: result.path, relative: result.relative }
}

// btoa 只接受二进制字符串；分片转换，避免把整块附件展开进一次调用。
function bytesToBase64(bytes: Uint8Array): string {
  let binary = ''
  const slice = 0x8000
  for (let offset = 0; offset < bytes.length; offset += slice) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + slice))
  }
  return btoa(binary)
}

/** 拖入的文件夹展开成文件列表；普通文件沿用浏览器给的列表，避免重复读取。 */
export async function filesFromDrop(data: DataTransfer): Promise<File[]> {
  const items = [...data.items] as Array<DataTransferItem & { webkitGetAsEntry?: () => FileSystemEntry | null }>
  const entries = items
    .map((item) => item.webkitGetAsEntry?.())
    .filter((entry): entry is FileSystemEntry => Boolean(entry))
  if (!entries.some((entry) => entry.isDirectory)) return [...data.files]
  const found: File[] = []
  for (const entry of entries) await walkEntry(entry, found, 80)
  return found.length ? found : [...data.files]
}

async function walkEntry(entry: FileSystemEntry, out: File[], limit: number): Promise<void> {
  if (out.length >= limit) return
  if (entry.isFile) {
    try {
      const file = await new Promise<File>((resolve, reject) => {
        (entry as FileSystemFileEntry).file(resolve, reject)
      })
      out.push(file)
    } catch {
      // 单个文件读不出来时跳过，其余文件仍可添加。
    }
    return
  }
  if (!entry.isDirectory) return
  const reader = (entry as FileSystemDirectoryEntry).createReader()
  for (;;) {
    const batch = await new Promise<FileSystemEntry[]>((resolve, reject) => {
      reader.readEntries(resolve, reject)
    }).catch(() => [])
    if (!batch.length) break
    for (const child of batch) {
      if (out.length >= limit) return
      await walkEntry(child, out, limit)
    }
  }
}

/** 输入框上方的待上传文件：先显示名称和进度，成功后才插入路径引用。 */
export function useComposerFileUploads(input: {
  rpc: Pick<RpcConnection, 'call' | 'features'> | null
  conversationId: string | null
  onAttached: (targets: readonly MentionTarget[]) => void
  notify: (message: string) => void
}) {
  const [files, setFiles] = useState<PendingFile[]>([])
  const filesRef = useRef<PendingFile[]>([])
  const rpcRef = useRef(input.rpc)
  const conversationRef = useRef(input.conversationId)
  const onAttachedRef = useRef(input.onAttached)
  const notifyRef = useRef(input.notify)
  const active = useRef(0)
  const generation = useRef(0)
  const done = useRef(new Set<string>())
  // 同一内容可能被同时加入两次（改名或并发拖入）；在算完 hash 后先占位，避免两份一起上传。
  const inflight = useRef(new Set<string>())

  useEffect(() => { rpcRef.current = input.rpc }, [input.rpc])
  useEffect(() => { onAttachedRef.current = input.onAttached }, [input.onAttached])
  useEffect(() => { notifyRef.current = input.notify }, [input.notify])

  const commit = useCallback((next: PendingFile[]) => {
    filesRef.current = next
    setFiles(next)
  }, [])

  const update = useCallback((key: string, change: Partial<PendingFile>) => {
    commit(filesRef.current.map((file) => (file.key === key ? { ...file, ...change } : file)))
  }, [commit])

  const deliver = useCallback((key: string, targets: readonly MentionTarget[]) => {
    onAttachedRef.current(targets)
    commit(filesRef.current.filter((file) => file.key !== key))
  }, [commit])

  const upload = useCallback(async (key: string, connection: Pick<RpcConnection, 'call' | 'features'>) => {
    const started = generation.current
    const conversationId = conversationRef.current
    const item = filesRef.current.find((file) => file.key === key)
    if (!item || !conversationId) return
    if (!connection.features.includes('attachment-files')) {
      update(key, { status: 'error', error: '当前 core 还不支持直接上传文件，请升级 core' })
      return
    }
    update(key, { status: 'uploading', progress: 0, error: null, attempts: item.attempts + 1 })
    let bytes: Uint8Array<ArrayBuffer>
    try {
      bytes = new Uint8Array(await item.file.arrayBuffer())
    } catch (error) {
      update(key, { status: 'error', error: `读取文件失败：${errorText(error)}` })
      return
    }
    const fingerprint = `${item.file.name}:${item.file.size}:${await hashBytes(bytes)}`
    // 上传占位按会话隔离：切走后旧上传的 finally 不会误删新会话的同内容文件。
    const inflightKey = `${conversationId}:${fingerprint}`
    if (done.current.has(fingerprint) || inflight.current.has(inflightKey)) {
      notifyRef.current(`同一个文件已添加过：${item.name}`)
      commit(filesRef.current.filter((file) => file.key !== key))
      return
    }
    inflight.current.add(inflightKey)
    update(key, { fingerprint })
    try {
      for (let attempt = 0; attempt < UPLOAD_TRIES; attempt++) {
        if (generation.current !== started) return
        try {
          const { uploadId } = await connection.call('attachments.begin', { size: bytes.byteLength })
          const chunkSize = 512 * 1024
          for (let offset = 0; offset < bytes.byteLength; offset += chunkSize) {
            const chunk = bytes.subarray(offset, Math.min(offset + chunkSize, bytes.byteLength))
            await connection.call('attachments.append', {
              uploadId,
              offset,
              data: bytesToBase64(chunk)
            })
            if (generation.current !== started) return
            update(key, { progress: Math.min(1, (offset + chunk.byteLength) / bytes.byteLength) })
          }
          const result = await connection.call('attachments.commitFile', {
            uploadId,
            conversationId,
            name: item.file.webkitRelativePath || item.name
          })
          if (generation.current !== started || conversationRef.current !== conversationId) return
          // 用户在上传期间移除了这个文件：不再把引用塞回正文。
          if (!filesRef.current.some((file) => file.key === key)) return
          done.current.add(fingerprint)
          deliver(key, [{ kind: 'file', path: result.path, relative: result.relative }])
          return
        } catch (error) {
          if (generation.current !== started) return
          if (attempt + 1 < UPLOAD_TRIES) {
            await wait(400 * (attempt + 1))
            continue
          }
          const message = `文件上传失败：${errorText(error)}`
          update(key, { status: 'error', error: message })
        }
      }
    } finally {
      inflight.current.delete(inflightKey)
    }
  }, [commit, deliver, update])

  const pump = useCallback(() => {
    const connection = rpcRef.current
    if (!connection || !conversationRef.current) return
    while (active.current < UPLOAD_CONCURRENCY) {
      const next = filesRef.current.find((file) => file.status === 'waiting' || file.status === 'queued')
      if (!next) break
      active.current += 1
      update(next.key, { status: 'uploading', progress: 0 })
      void upload(next.key, connection).finally(() => {
        active.current -= 1
        pump()
      })
    }
  }, [update, upload])

  // 切换会话时清掉上一个会话的待上传文件；已经完成并插入引用的不受影响。
  useEffect(() => {
    conversationRef.current = input.conversationId
    generation.current += 1
    active.current = 0
    filesRef.current = []
    setFiles([])
    done.current.clear()
    pump()
  }, [input.conversationId, pump])

  useEffect(() => {
    if (!input.rpc) return
    for (const file of filesRef.current) {
      if (file.status === 'error') update(file.key, { status: 'queued', error: null, progress: 0 })
    }
    pump()
  }, [input.rpc, pump, update])

  const addFiles = useCallback((incoming: readonly File[]) => {
    const accepted: PendingFile[] = []
    let room = MAX_PENDING_FILES - filesRef.current.length
    for (const file of incoming) {
      if (file.type.startsWith('image/')) continue
      if (file.size <= 0 || file.size > MAX_ATTACHMENT_BYTES) {
        notifyRef.current(`文件大小需在 ${MAX_ATTACHMENT_BYTES / (1024 * 1024)} MB 以内：${file.name}`)
        continue
      }
      if (room <= 0) {
        notifyRef.current(`一次最多添加 ${MAX_PENDING_FILES} 个文件`)
        break
      }
      const known = [...filesRef.current, ...accepted].some(
        (each) => each.file.name === file.name && each.file.size === file.size && each.file.lastModified === file.lastModified
      )
      if (known) {
        notifyRef.current(`同一个文件已在待发送列表中：${file.name}`)
        continue
      }
      accepted.push({
        key: newFileKey(),
        file,
        name: file.webkitRelativePath || file.name,
        status: input.conversationId ? 'queued' : 'waiting',
        progress: 0,
        error: null,
        attempts: 0,
        fingerprint: null
      })
      room -= 1
    }
    if (!accepted.length) return
    commit([...filesRef.current, ...accepted])
    pump()
  }, [commit, input.conversationId, pump])

  const remove = useCallback((key: string) => {
    commit(filesRef.current.filter((file) => file.key !== key))
  }, [commit])

  const retry = useCallback((key: string) => {
    const item = filesRef.current.find((file) => file.key === key)
    if (!item) return
    update(key, { status: 'queued', error: null, progress: 0 })
    pump()
  }, [pump, update])

  const uploading = files.some((file) => file.status === 'waiting' || file.status === 'queued' || file.status === 'uploading')
  const failed = files.some((file) => file.status === 'error')

  return { files, addFiles, remove, retry, uploading, failed }
}

/** 待上传文件的进度条；成功前不会把路径插入正文。 */
export function ComposerFiles({
  files,
  disabled,
  onRemove,
  onRetry
}: {
  files: readonly PendingFile[]
  disabled: boolean
  onRemove: (key: string) => void
  onRetry: (key: string) => void
}) {
  if (!files.length) return null
  return (
    <div className="composer-files" aria-label="待发送的文件">
      {files.map((file) => (
        <div key={file.key} className="composer-file" data-status={file.status}>
          <span className="composer-file-name" title={file.name}>{file.name}</span>
          {file.status === 'uploading' ? (
            <span className="composer-file-progress" role="status">
              {Math.round(file.progress * 100)}%
            </span>
          ) : file.status === 'error' ? (
            <button
              type="button"
              className="composer-file-retry"
              title={file.error ?? '上传失败'}
              onClick={() => onRetry(file.key)}
            >
              重试
            </button>
          ) : (
            <span className="composer-file-progress">等待</span>
          )}
          <button
            type="button"
            className="composer-file-remove"
            aria-label={`移除文件：${file.name}`}
            disabled={disabled}
            onClick={() => onRemove(file.key)}
          >
            ×
          </button>
        </div>
      ))}
    </div>
  )
}
