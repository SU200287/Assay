import { existsSync, statSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

// The credentials an unattended agent must not read. The agent still needs its own config and
// sign-in; these are the stores that grant access to the machine and its accounts instead.
const CREDENTIAL_ENTRIES = [
  '.ssh',
  '.aws',
  '.azure',
  '.config/gcloud',
  '.kube',
  '.docker',
  '.gnupg',
  '.git-credentials',
  '.netrc',
  '.npmrc',
  '.pypirc',
  '.config/gh',
  '.config/glab'
]

const SECRET_ENV = /^(?:SSH_AUTH_SOCK|SSH_AGENT_PID|SSH_ASKPASS|GIT_ASKPASS|GIT_SSH|GIT_SSH_COMMAND|GIT_CONFIG_GLOBAL|GIT_CONFIG_SYSTEM|AWS_.*|AZURE_.*|GOOGLE_APPLICATION_CREDENTIALS|CLOUDSDK_.*|KUBECONFIG|DOCKER_CONFIG|NPM_TOKEN|NODE_AUTH_TOKEN|YARN_NPM_AUTH_TOKEN|GH_TOKEN|GITHUB_TOKEN|GITLAB_TOKEN|HF_TOKEN|HUGGING_FACE_HUB_TOKEN|VAULT_TOKEN|SIGNING_.*)$/i

const SANDBOX_EXEC = '/usr/bin/sandbox-exec'
const BWRAP = ['/usr/bin/bwrap', '/usr/local/bin/bwrap', '/bin/bwrap']

export type SandboxHost = {
  platform: NodeJS.Platform
  home: string
  exists(file: string): boolean
  isDirectory(file: string): boolean
}

export const nodeSandboxHost: SandboxHost = {
  platform: process.platform,
  home: os.homedir(),
  exists: existsSync,
  isDirectory(file) {
    try { return statSync(file).isDirectory() } catch { return false }
  }
}

// Only a run that asked for it is touched: the caller sets ANTUMI_SANDBOX for unattended work.
export function sandboxRequested(env: NodeJS.ProcessEnv): boolean {
  return env.ANTUMI_SANDBOX === '1'
}

// A key or token the agent needs for its model provider stays; credentials to the machine and to
// other services go. GIT_TERMINAL_PROMPT stops git from waiting on a prompt that cannot appear.
export function sanitizeAgentEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const safe: NodeJS.ProcessEnv = {}
  for (const [name, value] of Object.entries(env)) {
    if (name === 'ANTUMI_SANDBOX' || SECRET_ENV.test(name)) continue
    safe[name] = value
  }
  safe.GIT_TERMINAL_PROMPT = '0'
  return safe
}

function quote(value: string): string {
  return `"${value.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`
}

function credentialPaths(host: SandboxHost): string[] {
  return CREDENTIAL_ENTRIES.map((entry) => path.join(host.home, entry)).filter((file) => host.exists(file))
}

function darwinProfile(host: SandboxHost): string {
  const rules = credentialPaths(host).map((file) => `(deny file-read* file-write* (subpath ${quote(file)}))`)
  return ['(version 1)', '(allow default)', ...rules].join('\n')
}

function linuxArgs(host: SandboxHost, command: string, args: readonly string[]): string[] {
  const wrapped = ['--dev-bind', '/', '/', '--die-with-parent']
  for (const file of credentialPaths(host)) {
    if (host.isDirectory(file)) wrapped.push('--tmpfs', file)
    else wrapped.push('--bind', '/dev/null', file)
  }
  return [...wrapped, '--', command, ...args]
}

let warned = false

// Wraps the agent in the platform's own sandbox when it exists. Windows has no equivalent we can
// apply around an arbitrary CLI yet, so it gets the environment cleaning only and says so once.
export function applySandbox(
  launch: { command: string; args: readonly string[]; env: NodeJS.ProcessEnv },
  host: SandboxHost = nodeSandboxHost
): { command: string; args: string[]; env: NodeJS.ProcessEnv; sandboxed: boolean; reason?: string } {
  if (!sandboxRequested(launch.env)) return { command: launch.command, args: [...launch.args], env: launch.env, sandboxed: false }
  const env = sanitizeAgentEnv(launch.env)
  if (host.platform === 'darwin' && host.exists(SANDBOX_EXEC)) {
    return { command: SANDBOX_EXEC, args: ['-p', darwinProfile(host), launch.command, ...launch.args], env, sandboxed: true }
  }
  if (host.platform === 'linux') {
    const bwrap = BWRAP.find((file) => host.exists(file))
    if (bwrap) return { command: bwrap, args: linuxArgs(host, launch.command, launch.args), env, sandboxed: true }
  }
  const reason = host.platform === 'win32' ? 'windows-env-only' : 'sandbox-tool-missing'
  if (!warned) {
    warned = true
    console.warn(`[antumi-daemon] unattended agent started without an OS sandbox: ${reason}`)
  }
  return { command: launch.command, args: [...launch.args], env, sandboxed: false, reason }
}
