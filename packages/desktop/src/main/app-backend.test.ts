import net from 'node:net'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { writeCoreEndpoint } from '@antumi/protocol/node'
import { AppBackend } from './app-backend'

vi.mock('electron', () => ({ app: { isPackaged: false } }))

let home = ''
const cleanup: (() => unknown)[] = []

beforeEach(async () => {
  home = await mkdtemp(path.join(tmpdir(), 'antumi-app-backend-'))
  vi.stubEnv('ANTUMI_HOME', home)
})

afterEach(async () => {
  for (const each of cleanup.splice(0).reverse()) await each()
  vi.unstubAllEnvs()
  await rm(home, { recursive: true, force: true })
})

function backend(): AppBackend {
  return new AppBackend({
    locationFile: path.join(home, 'backend-location.json'),
    privateHostFile: path.join(home, 'browser', 'host.json'),
    version: '1.0.0',
    packaged: false,
    platform: process.platform,
    resources: home,
    nodeCache: path.join(home, 'node')
  })
}

// A port nothing listens on, as a core killed at shutdown leaves in core.json.
async function closedPort(): Promise<number> {
  const server = net.createServer()
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('no port')
  await new Promise((resolve) => server.close(resolve))
  return address.port
}

describe('AppBackend.coreEndpoint on this machine', () => {
  it('ignores a core.json left by a core that no longer answers', async () => {
    await writeCoreEndpoint({ port: await closedPort(), token: 'stale', pid: 999999, protocolVersion: 1 }, home)
    expect(await backend().coreEndpoint()).toBeNull()
  })

  it('returns the endpoint of a core that answers', async () => {
    const server = net.createServer((socket) => socket.destroy())
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    cleanup.push(() => new Promise((resolve) => server.close(resolve)))
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('no port')
    await writeCoreEndpoint({ port: address.port, token: 't', pid: process.pid, protocolVersion: 1 }, home)
    expect(await backend().coreEndpoint()).toMatchObject({ port: address.port, token: 't' })
  })
})
