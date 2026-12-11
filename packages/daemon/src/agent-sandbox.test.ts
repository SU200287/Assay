import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { applySandbox, sanitizeAgentEnv, type SandboxHost } from './agent-sandbox'

const home = path.join(path.sep, 'home', 'u')

function host(platform: NodeJS.Platform, files: readonly string[], directories: readonly string[] = []): SandboxHost {
  const present = new Set(files)
  const dirs = new Set(directories)
  return {
    platform,
    home,
    exists: (file) => present.has(file),
    isDirectory: (file) => dirs.has(file)
  }
}

describe('agent sandbox', () => {
  it('cleans credential variables and keeps the model provider key', () => {
    const env = sanitizeAgentEnv({
      SSH_AUTH_SOCK: '/tmp/agent',
      AWS_SECRET_ACCESS_KEY: 'secret',
      GH_TOKEN: 'token',
      ANTHROPIC_API_KEY: 'provider-key',
      PATH: '/bin',
      ANTUMI_SANDBOX: '1'
    })
    expect(env).toMatchObject({ PATH: '/bin', ANTHROPIC_API_KEY: 'provider-key', GIT_TERMINAL_PROMPT: '0' })
    expect(env.SSH_AUTH_SOCK).toBeUndefined()
    expect(env.AWS_SECRET_ACCESS_KEY).toBeUndefined()
    expect(env.GH_TOKEN).toBeUndefined()
    expect(env.ANTUMI_SANDBOX).toBeUndefined()
  })

  it('leaves a run that did not ask for a sandbox alone', () => {
    const result = applySandbox({ command: 'claude', args: ['--version'], env: { PATH: '/bin' } }, host('win32', []))
    expect(result).toMatchObject({ command: 'claude', args: ['--version'], env: { PATH: '/bin' }, sandboxed: false })
  })

  it('wraps a macOS unattended run in sandbox-exec with the credential paths denied', () => {
    const ssh = path.join(home, '.ssh')
    const aws = path.join(home, '.aws')
    const result = applySandbox(
      { command: 'claude', args: ['--x'], env: { ANTUMI_SANDBOX: '1', SSH_AUTH_SOCK: '/tmp/agent', ANTHROPIC_API_KEY: 'k' } },
      host('darwin', ['/usr/bin/sandbox-exec', ssh, aws], [ssh, aws])
    )
    expect(result.sandboxed).toBe(true)
    expect(result.command).toBe('/usr/bin/sandbox-exec')
    expect(result.args[0]).toBe('-p')
    expect(result.args[1]).toContain('(deny file-read* file-write*')
    expect(result.args[1]).toContain(ssh.replaceAll('\\', '\\\\'))
    expect(result.args.slice(2)).toEqual(['claude', '--x'])
    expect(result.env).toMatchObject({ ANTHROPIC_API_KEY: 'k', GIT_TERMINAL_PROMPT: '0' })
    expect(result.env.SSH_AUTH_SOCK).toBeUndefined()
  })

  it('wraps a Linux unattended run in bwrap, hiding directories and files', () => {
    const ssh = path.join(home, '.ssh')
    const credentials = path.join(home, '.git-credentials')
    const result = applySandbox(
      { command: 'codex', args: [], env: { ANTUMI_SANDBOX: '1' } },
      host('linux', ['/usr/bin/bwrap', ssh, credentials], [ssh])
    )
    expect(result.sandboxed).toBe(true)
    expect(result.command).toBe('/usr/bin/bwrap')
    expect(result.args).toEqual(expect.arrayContaining(['--tmpfs', ssh, '--bind', '/dev/null', credentials, '--', 'codex']))
  })

  it('falls back to environment cleaning where no OS sandbox exists', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const result = applySandbox(
      { command: 'claude', args: [], env: { ANTUMI_SANDBOX: '1', SSH_AUTH_SOCK: '/tmp/agent' } },
      host('win32', [])
    )
    expect(result).toMatchObject({ command: 'claude', sandboxed: false, reason: 'windows-env-only' })
    expect(result.env.SSH_AUTH_SOCK).toBeUndefined()
    expect(result.env.ANTUMI_SANDBOX).toBeUndefined()
  })
})
