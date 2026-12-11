import { WebSocketServer } from 'ws'
import { describe, expect, it } from 'vitest'
import { BROWSER_HOST_PROTOCOL_VERSION } from '@antumi/protocol/node'
import { connectBrowserHost } from './browser-host-client'

const ENDPOINT = (port: number) => ({ port, token: 'test-token', pid: 1, protocolVersion: BROWSER_HOST_PROTOCOL_VERSION })

async function listening(server: WebSocketServer): Promise<number> {
  await new Promise<void>((resolve) => server.once('listening', () => resolve()))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('no port')
  return address.port
}

describe('browser host link', () => {
  it('answers a request', async () => {
    const server = new WebSocketServer({ port: 0 })
    server.on('connection', (socket) => {
      socket.on('message', (raw) => {
        const message = JSON.parse(String(raw))
        socket.send(JSON.stringify({ id: message.id, result: { state: 'ready', running: true } }))
      })
    })
    const port = await listening(server)
    try {
      const link = await connectBrowserHost(ENDPOINT(port))
      await expect(link.request('status', {})).resolves.toEqual({ state: 'ready', running: true })
      link.close()
    } finally {
      server.close()
    }
  })

  it('rejects a request the host never answers instead of hanging the tool', async () => {
    const server = new WebSocketServer({ port: 0 })
    const port = await listening(server)
    try {
      const link = await connectBrowserHost(ENDPOINT(port), { requestTimeoutMs: 30 })
      await expect(link.request('status', {})).rejects.toMatchObject({ reason: 'browser-host-timeout' })
      link.close()
    } finally {
      server.close()
    }
  })
})
