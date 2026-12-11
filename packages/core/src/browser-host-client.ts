import { WebSocket } from 'ws'
import {
  BrowserHostInbound,
  browserHostSchemas,
  browserHostUrl,
  type BrowserHostEvent,
  type BrowserHostEndpoint,
  type BrowserHostMethod,
  type BrowserHostParams,
  type BrowserHostResult
} from '@antumi/protocol/node'
import { Rejection } from './rejection'

// Core's side of the browser host's socket. No reconnecting: the socket going is the app going,
// and the service connects again when the app writes a new host file.
export type HostLink = {
  request<M extends BrowserHostMethod>(method: M, params: BrowserHostParams<M>): Promise<BrowserHostResult<M>>
  onEvent(listener: (event: BrowserHostEvent) => void): () => void
  onClose(listener: () => void): () => void
  close(): void
}

export type HostConnect = (endpoint: BrowserHostEndpoint) => Promise<HostLink>

type Pending = { resolve: (value: unknown) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }

const CONNECT_TIMEOUT_MS = 10_000
const REQUEST_TIMEOUT_MS = 60_000

export type HostLinkOptions = {
  // Tests use short values; core keeps the defaults.
  connectTimeoutMs?: number
  requestTimeoutMs?: number
}

export function connectBrowserHost(endpoint: BrowserHostEndpoint, options: HostLinkOptions = {}): Promise<HostLink> {
  const connectTimeoutMs = options.connectTimeoutMs ?? CONNECT_TIMEOUT_MS
  const requestTimeoutMs = options.requestTimeoutMs ?? REQUEST_TIMEOUT_MS
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(browserHostUrl(endpoint), { maxPayload: 32 * 1024 * 1024 })
    const pending = new Map<number, Pending>()
    const eventListeners = new Set<(event: BrowserHostEvent) => void>()
    const closeListeners = new Set<() => void>()
    let nextId = 1
    let open = false
    // A host that accepts the socket but never opens it would otherwise hang every browser call.
    const connectTimer = setTimeout(() => {
      socket.terminate()
      reject(new Rejection('browser-host-timeout', '浏览器宿主连接超时'))
    }, connectTimeoutMs)
    connectTimer.unref()
    const clearConnectTimer = () => clearTimeout(connectTimer)
    socket.on('message', (data) => {
      let parsed
      try {
        parsed = BrowserHostInbound.safeParse(JSON.parse(data.toString()))
      } catch {
        return
      }
      if (!parsed.success) return
      const message = parsed.data
      if ('event' in message) {
        eventListeners.forEach((listener) => listener(message))
        return
      }
      const waiter = pending.get(message.id)
      if (!waiter) return
      pending.delete(message.id)
      clearTimeout(waiter.timer)
      if ('error' in message) waiter.reject(new Rejection(message.error.reason, message.error.message))
      else waiter.resolve(message.result)
    })
    socket.on('error', (error) => {
      if (!open) reject(new Rejection('browser-unavailable', `browser host refused: ${error.message}`))
    })
    socket.on('close', () => {
      clearConnectTimer()
      pending.forEach((waiter) => {
        clearTimeout(waiter.timer)
        waiter.reject(new Rejection('browser-unavailable', '浏览器没有运行'))
      })
      pending.clear()
      if (open) closeListeners.forEach((listener) => listener())
    })
    socket.on('open', () => {
      clearConnectTimer()
      open = true
      resolve({
        async request(method, params) {
          if (socket.readyState !== WebSocket.OPEN) throw new Rejection('browser-unavailable', '浏览器没有运行')
          const id = nextId++
          const raw = await new Promise<unknown>((resolveRequest, rejectRequest) => {
            // The host usually answers in milliseconds; a page action has its own Playwright
            // timeout. This is the backstop for a host that stops answering altogether.
            const timer = setTimeout(() => {
              pending.delete(id)
              rejectRequest(new Rejection('browser-host-timeout', `浏览器宿主 ${method} 超过 ${Math.round(requestTimeoutMs / 1000)} 秒没有响应`))
            }, requestTimeoutMs)
            timer.unref()
            pending.set(id, { resolve: resolveRequest, reject: rejectRequest, timer })
            socket.send(JSON.stringify({ id, method, params }))
          })
          return browserHostSchemas[method].result.parse(raw)
        },
        onEvent: (listener) => {
          eventListeners.add(listener)
          return () => eventListeners.delete(listener)
        },
        onClose: (listener) => {
          closeListeners.add(listener)
          return () => closeListeners.delete(listener)
        },
        close: () => socket.close()
      })
    })
  })
}
