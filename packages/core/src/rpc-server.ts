import { timingSafeEqual } from 'node:crypto'
import type { IncomingMessage } from 'node:http'
import type { AddressInfo } from 'node:net'
import { WebSocketServer, WebSocket } from 'ws'
import { ZodError } from 'zod'
import {
  LEGACY_USAGE_WINDOW_KINDS,
  RPC_ERROR,
  RpcRequest,
  isRpcMethod,
  rpcSchemas,
  type RpcMethod,
  type RpcNotificationName,
  type RpcNotificationParams,
  type RpcParsedParams,
  type RpcResult
} from '@antumi/protocol'
import { Rejection } from './rejection'

export type Connection = {
  readonly attached: Set<string>
  // Conversations whose chat items this client wants as they change.
  readonly watching: Set<string>
  // Conversations whose browser tabs this client follows, and may view and drive.
  readonly browsing: Set<string>
  // Conversations whose wire log this client follows (debug.wireEntries).
  readonly wiring: Set<string>
  watchingWechat?: boolean
  // The usage window kinds this client reads, as it last named them (usage.list).
  readonly usageKinds: Set<string>
  notify<N extends RpcNotificationName>(name: N, params: RpcNotificationParams<N>): void
  // For state that belongs to this client alone, like a sign-in waiting on its answers.
  onClose(listener: () => void): () => void
  // Antumi's MCP server for a locked-down conversation: it may call that conversation's tools and nothing else.
  channelTools?: { conversationId: string }
  // Ends the connection from core's side.
  close?(): void
  // What the client said it reads beyond the protocol version (system.hello `reads`).
  reads?: ReadonlySet<string>
}

// Holds a connection, for good, to the tools of one conversation opened for a chat platform's
// asker: what Antumi's MCP server for it says of itself at its first word.
export function holdToChannelTools(connection: Connection, conversationId: string): void {
  connection.channelTools = { conversationId }
}

// Whether a call for a conversation's channel tools comes from the connection held to it. A
// client's own connection is not: the tools are the agent's, never a way for a client to read.
export function ownsChannelTools(connection: Connection, conversationId: string): boolean {
  return connection.channelTools?.conversationId === conversationId
}

// What a connection held to a conversation's channel tools may call, each for that conversation alone.
const CHANNEL_TOOLS_METHODS: ReadonlySet<string> = new Set(['channelTools.call', 'channelTools.list', 'conversations.ownsProcess'])

export type RpcHandlers = {
  [M in RpcMethod]: (
    params: RpcParsedParams<M>,
    connection: Connection
  ) => RpcResult<M> | Promise<RpcResult<M>>
}

export type RpcStats = {
  calls: number
  failures: number
  byMethod: Array<{ method: string; calls: number; failures: number }>
}

export type RpcServer = {
  port: number
  connections: ReadonlySet<Connection>
  broadcast<N extends RpcNotificationName>(name: N, params: RpcNotificationParams<N>): void
  stats(): RpcStats
  close(): Promise<void>
}

function tokenMatches(url: string | undefined, token: string): boolean {
  let given: string
  try {
    given = new URL(url ?? '/', 'ws://localhost').searchParams.get('token') ?? ''
  } catch {
    return false
  }
  const a = Buffer.from(given)
  const b = Buffer.from(token)
  return a.length === b.length && timingSafeEqual(a, b)
}

function errorFrame(id: number | null, code: number, message: string, reason?: string): string {
  const data = reason ? { reason } : undefined
  return JSON.stringify({ jsonrpc: '2.0', id, error: { code, message, data } })
}

export function startRpcServer(options: {
  port: number
  token: string
  handlers: RpcHandlers
}): Promise<RpcServer> {
  const { handlers, token } = options
  const connections = new Set<Connection>()
  let calls = 0
  let failures = 0
  const byMethod = new Map<string, { calls: number; failures: number }>()

  function dispatch<M extends RpcMethod>(method: M, raw: unknown, connection: Connection) {
    return handlers[method](rpcSchemas[method].params.parse(raw ?? {}), connection)
  }

  async function handleFrame(text: string, connection: Connection): Promise<string> {
    let json: unknown
    try {
      json = JSON.parse(text)
    } catch {
      return errorFrame(null, RPC_ERROR.parseError, 'invalid JSON')
    }
    const request = RpcRequest.safeParse(json)
    if (!request.success) {
      return errorFrame(null, RPC_ERROR.invalidRequest, 'invalid request')
    }
    const { id, method, params } = request.data
    if (!isRpcMethod(method)) {
      return errorFrame(id, RPC_ERROR.methodNotFound, `unknown method ${method}`)
    }
    // Before any handler: a request outside what a channel-tools connection may call never reaches one.
    if (connection.channelTools && !CHANNEL_TOOLS_METHODS.has(method)) {
      return errorFrame(id, RPC_ERROR.rejected, `${method} is not available to a channel's tools`, 'channel-tools-only')
    }
    const counter = byMethod.get(method) ?? { calls: 0, failures: 0 }
    counter.calls += 1
    byMethod.set(method, counter)
    calls += 1
    try {
      const result = await dispatch(method, params, connection)
      return JSON.stringify({ jsonrpc: '2.0', id, result })
    } catch (error) {
      failures += 1
      counter.failures += 1
      if (error instanceof ZodError) {
        return errorFrame(id, RPC_ERROR.invalidParams, error.message, 'invalid-params')
      }
      if (error instanceof Rejection) {
        return errorFrame(id, RPC_ERROR.rejected, error.message, error.reason)
      }
      console.error(`[antumi-core] ${method} failed`, error)
      return errorFrame(id, RPC_ERROR.internal, 'internal error')
    }
  }

  // Loopback only, and every client must present the token from core.json:
  // any web page can open ws://127.0.0.1, so the port alone is not a boundary.
  const wss = new WebSocketServer({
    host: '127.0.0.1',
    port: options.port,
    maxPayload: 4 * 1024 * 1024,
    verifyClient: ({ req }: { req: IncomingMessage }) => tokenMatches(req.url, token)
  })

  wss.on('connection', (socket) => {
    const send = (frame: string) => {
      if (socket.readyState === WebSocket.OPEN) {
        socket.send(frame)
      }
    }
    const closeListeners = new Set<() => void>()
    const connection: Connection = {
      attached: new Set(),
      watching: new Set(),
      wiring: new Set(),
      browsing: new Set(),
      usageKinds: new Set(LEGACY_USAGE_WINDOW_KINDS),
      notify: (name, params) => {
        if (connection.channelTools) return
        send(JSON.stringify({ jsonrpc: '2.0', method: name, params }))
      },
      onClose: (listener) => {
        closeListeners.add(listener)
        return () => closeListeners.delete(listener)
      },
      close: () => socket.close()
    }
    connections.add(connection)
    socket.on('message', (data) => {
      void handleFrame(data.toString(), connection).then(send)
    })
    socket.on('close', () => {
      connections.delete(connection)
      closeListeners.forEach((listener) => listener())
    })
  })

  return new Promise((resolve, reject) => {
    wss.once('error', reject)
    wss.once('listening', () => {
      const address: AddressInfo | string | null = wss.address()
      resolve({
        port: address !== null && typeof address === 'object' ? address.port : options.port,
        connections,
        broadcast: (name, params) => connections.forEach((c) => c.notify(name, params)),
        stats: () => ({
          calls,
          failures,
          byMethod: [...byMethod.entries()]
            .map(([method, count]) => ({ method, ...count }))
            .sort((a, b) => (b.failures - a.failures) || (b.calls - a.calls) || a.method.localeCompare(b.method))
            .slice(0, 20)
        }),
        close: () =>
          new Promise((done) => {
            wss.clients.forEach((client) => client.terminate())
            wss.close(() => done())
          })
      })
    })
  })
}
