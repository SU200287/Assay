#!/usr/bin/env node
// A small control surface outside the app: read core's state, and create or move chats and tasks.
// It speaks the same loopback RPC as the desktop client, with the token from core.json.
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import WebSocket from 'ws'

const PROTOCOL_VERSION = 20
// 协议规定客户端在 hello 里声明能读的扩展数据；不声明时 core 会过滤掉 GitLab 的 PR 链接。
const PROTOCOL_READS = ['pull-requests-gitlab']

async function readEndpoint() {
  const home = process.env.ANTUMI_HOME ?? join(homedir(), '.workbench')
  const endpoint = JSON.parse(await readFile(join(home, 'core.json'), 'utf8'))
  return { ...endpoint, home }
}

function connect(endpoint) {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(`ws://127.0.0.1:${endpoint.port}/?token=${encodeURIComponent(endpoint.token)}`)
    let sequence = 0
    const waiting = new Map()
    const call = (method, params = {}) =>
      new Promise((done, fail) => {
        const id = ++sequence
        waiting.set(id, { done, fail })
        socket.send(JSON.stringify({ jsonrpc: '2.0', id, method, params }))
      })
    socket.on('message', (raw) => {
      const message = JSON.parse(String(raw))
      const waiter = waiting.get(message.id)
      if (!waiter) return
      waiting.delete(message.id)
      if (message.error) waiter.fail(new Error(message.error.message ?? 'RPC failed'))
      else waiter.done(message.result)
    })
    socket.on('error', reject)
    socket.on('open', async () => {
      try {
        const hello = await call('system.hello', { protocolVersion: PROTOCOL_VERSION, reads: PROTOCOL_READS })
        if (hello.protocolVersion !== PROTOCOL_VERSION) {
          throw new Error(`protocol mismatch: cli ${PROTOCOL_VERSION}, core ${hello.protocolVersion}`)
        }
        resolve({ call, close: () => socket.close(), hello })
      } catch (error) {
        socket.close()
        reject(error)
      }
    })
  })
}

function usage() {
  console.log(`assay — 控制正在运行的 Assay core

  assay status
  assay chats [--all]
  assay chats new --agent <kind> --project <path> [--title <title>] [--text <text>]
  assay chats stop <conversationId>
  assay tasks
  assay tasks create --project <path> --title <title> [--details <details>] [--agent <kind>]
  assay tasks start <taskId>
  assay tasks accept <taskId>
  assay tasks return <taskId> [--reason <reason>]
  assay queue <conversationId>
  assay queue cancel <conversationId> [--ref <ref>]
  assay queue move <conversationId> <ref> up|down
  assay prs <taskId>
  assay prs create <taskId> --title <title> --base <branch> [--body <body>] [--draft] [--repo <path>]
  assay prs merge <taskId> --repo <path> --method squash|merge|rebase --head <sha>
  assay send <conversationId> <text>

环境变量 ANTUMI_HOME 可指向别的 core 目录。`)
}

// 只负责把命令行里的 --name value 拆出来；是否允许某个操作仍由 core 判断。
function parseFlags(args) {
  const flags = {}
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]
    if (!arg.startsWith('--')) continue
    const name = arg.slice(2)
    const value = args[index + 1]
    if (value === undefined || value.startsWith('--')) {
      flags[name] = true
      continue
    }
    flags[name] = value
    index += 1
  }
  return flags
}

function flagValue(flags, name) {
  const value = flags[name]
  if (value === undefined) return undefined
  if (typeof value !== 'string') throw new Error(`--${name} 需要一个值`)
  return value
}

function requiredFlag(flags, name, hint) {
  const value = flagValue(flags, name)
  if (value === undefined || !value.trim()) throw new Error(hint)
  return value.trim()
}

// 可选的短值参数：给了就不能是空串，没给就返回 undefined。
function optionalFlag(flags, name, hint) {
  const value = flagValue(flags, name)
  if (value === undefined) return undefined
  if (!value.trim()) throw new Error(hint)
  return value.trim()
}

const MERGE_METHODS = ['squash', 'merge', 'rebase']
const COMMIT_SHA = /^[0-9a-f]{40}$/

// PR 列表和创建、合并都用同一份摘要，方便命令行直接对照。
function pullRequestSummary(link) {
  return {
    number: link.number,
    url: link.url,
    headBranch: link.headBranch,
    base: link.base,
    state: link.status?.state ?? null,
    draft: link.status?.draft ?? null
  }
}

// blocker 是 core 的判断；这里只负责把它变成人能读懂的提示。
function blockerLabel(eligibility) {
  if (eligibility.blocker === 'existing-pr' && eligibility.existing) {
    return `existing-pr #${eligibility.existing.number} ${eligibility.existing.url}`
  }
  return eligibility.blocker
}

// 一个任务可能有多个仓库；只在 core 判定可创建（blocker 为空）的仓库里选。
function pickEligibility(list, repoPath) {
  if (repoPath !== undefined) {
    const found = list.find((entry) => entry.repoPath === repoPath)
    if (!found) throw new Error(`任务没有仓库 ${repoPath}`)
    return found
  }
  const eligible = list.filter((entry) => entry.blocker === null)
  if (eligible.length === 1) return eligible[0]
  if (eligible.length === 0) {
    throw new Error(
      `没有可以创建 PR 的仓库：${list.map((entry) => `${entry.repoPath}（${blockerLabel(entry)}）`).join('；')}`
    )
  }
  throw new Error(`多个仓库都可以创建 PR，请用 --repo 指定：${eligible.map((entry) => entry.repoPath).join('，')}`)
}

// state 是每个阶段一条、不进入对话流的聊天项；队列以最新阶段的那条为准。
async function readQueue(client, conversationId) {
  const page = await client.call('conversations.watchChat', { id: conversationId })
  const states = page.items.filter((item) => item.kind === 'state')
  const state = states[states.length - 1]
  const queue = Array.isArray(state?.queue) ? state.queue : []
  return {
    conversationId,
    queue: queue.map((entry) => ({
      ref: entry.ref,
      text: entry.text,
      held: entry.held === true,
      images: Array.isArray(entry.images) ? entry.images.map((image) => image.id) : [],
      references: entry.references ?? []
    })),
    // 旧 core 只给第一条排队消息；新 core 同时给全量 queue。
    queued: state?.queued ?? null
  }
}

const [command, ...args] = process.argv.slice(2)
if (!command || command === '-h' || command === '--help') {
  usage()
  process.exit(0)
}

try {
  const endpoint = await readEndpoint()
  const client = await connect(endpoint)
  try {
    if (command === 'status') {
      console.log(
        JSON.stringify(
          {
            core: { port: endpoint.port, pid: endpoint.pid, version: endpoint.version, protocolVersion: endpoint.protocolVersion, home: endpoint.home },
            hello: client.hello
          },
          null,
          2
        )
      )
    } else if (command === 'chats') {
      const sub = args[0]
      if (sub === 'new') {
        const flags = parseFlags(args.slice(1))
        const hint = '用法：assay chats new --agent <kind> --project <path> [--title <title>] [--text <text>]'
        const agent = requiredFlag(flags, 'agent', hint)
        const project = requiredFlag(flags, 'project', hint)
        const title = flagValue(flags, 'title')
        const text = flagValue(flags, 'text')
        if (title !== undefined && !title.trim()) throw new Error(hint)
        if (text !== undefined && !text.trim()) throw new Error(hint)
        // 先建一个不启动 Agent 的会话，避免仅创建就占用一个进程；规则全在 core。
        let chat = await client.call('conversations.create', {
          agent,
          projectPaths: [project],
          allowBypass: false,
          deferStart: true
        })
        if (title !== undefined) {
          chat = await client.call('conversations.rename', { id: chat.id, title })
        }
        if (text !== undefined) {
          // 与桌面端首条消息一致：先让 core 启动 Agent，再把消息交给它。
          await client.call('conversations.continue', { id: chat.id, allowBypass: false })
          await client.call('conversations.send', { id: chat.id, text })
        }
        console.log(JSON.stringify({ id: chat.id, title: chat.title, agent: chat.agent, sent: text !== undefined }, null, 2))
      } else if (sub === 'stop') {
        const id = args[1]
        if (!id) throw new Error('用法：assay chats stop <conversationId>')
        const stopped = await client.call('conversations.stop', { id })
        console.log(JSON.stringify({ stopped: true, id: stopped.id, title: stopped.title }, null, 2))
      } else {
        const list = await client.call('conversations.list', { includeTasks: true })
        console.log(
          list
            .filter((each) => args.includes('--all') || !each.archived)
            .map((each) => `${each.id}  ${each.title}`)
            .join('\n')
        )
      }
    } else if (command === 'tasks') {
      const sub = args[0]
      if (sub === 'create') {
        const flags = parseFlags(args.slice(1))
        const hint = '用法：assay tasks create --project <path> --title <title> [--details <details>] [--agent <kind>]'
        const project = requiredFlag(flags, 'project', hint)
        const title = requiredFlag(flags, 'title', hint)
        const details = flagValue(flags, 'details')
        const agent = flagValue(flags, 'agent')
        // 只组装参数；repos、状态和智能体是否可用都由 core 校验。
        const task = await client.call('tasks.create', {
          title,
          repos: [project],
          ...(details !== undefined ? { details } : {}),
          ...(agent !== undefined ? { agent } : {})
        })
        console.log(JSON.stringify({ id: task.id, title: task.title, status: task.status, repos: task.repos.map((repo) => repo.path) }, null, 2))
      } else if (sub === 'start') {
        const id = args[1]
        if (!id) throw new Error('用法：assay tasks start <taskId>')
        const task = await client.call('tasks.start', { id })
        console.log(JSON.stringify({ id: task.id, title: task.title, status: task.status }, null, 2))
      } else if (sub === 'accept') {
        const id = args[1]
        if (!id) throw new Error('用法：assay tasks accept <taskId>')
        // 接受即用户确认完成；core 会按 manualMoves 拒绝不允许的状态迁移。
        const task = await client.call('tasks.move', { id, status: 'done' })
        console.log(JSON.stringify({ id: task.id, title: task.title, status: task.status }, null, 2))
      } else if (sub === 'return') {
        const id = args[1]
        if (!id) throw new Error('用法：assay tasks return <taskId> [--reason <reason>]')
        const reason = flagValue(parseFlags(args.slice(2)), 'reason')
        const task = await client.call('tasks.redo', { id, ...(reason !== undefined ? { reason } : {}) })
        console.log(JSON.stringify({ id: task.id, title: task.title, status: task.status }, null, 2))
      } else {
        const list = await client.call('tasks.list', {})
        console.log(
          list.map((task) => `${task.id}  [${task.status}]  ${task.title}`).join('\n')
        )
      }
    } else if (command === 'queue') {
      const sub = args[0]
      if (sub === 'cancel') {
        const id = args[1]
        const hint = '用法：assay queue cancel <conversationId> [--ref <ref>]'
        if (!id) throw new Error(hint)
        const ref = optionalFlag(parseFlags(args.slice(2)), 'ref', hint)
        // 不带 ref 时由 core 丢掉全部排队消息；是否允许仍由 core 判断。
        await client.call('conversations.cancelQueued', { id, ...(ref !== undefined ? { ref } : {}) })
        console.log(JSON.stringify({ conversationId: id, cancelled: ref ?? 'all' }, null, 2))
      } else if (sub === 'move') {
        const [id, ref, direction] = args.slice(1)
        if (!id || !ref || (direction !== 'up' && direction !== 'down')) {
          throw new Error('用法：assay queue move <conversationId> <ref> up|down')
        }
        await client.call('conversations.moveQueued', { id, ref, direction })
        console.log(JSON.stringify({ conversationId: id, moved: ref, direction }, null, 2))
      } else {
        const id = sub
        if (!id) throw new Error('用法：assay queue <conversationId>')
        console.log(JSON.stringify(await readQueue(client, id), null, 2))
      }
    } else if (command === 'prs') {
      const sub = args[0]
      if (sub === 'create') {
        const taskId = args[1]
        const hint = '用法：assay prs create <taskId> --title <title> --base <branch> [--body <body>] [--draft] [--repo <path>]'
        if (!taskId) throw new Error(hint)
        const flags = parseFlags(args.slice(2))
        const title = requiredFlag(flags, 'title', hint)
        const base = requiredFlag(flags, 'base', hint)
        const body = flagValue(flags, 'body')
        const repoPath = optionalFlag(flags, 'repo', hint)
        // 协议上限，先给出清晰提示，具体能否创建仍由 core 判断。
        if (title.length > 256) throw new Error('--title 最多 256 个字符')
        if (base.length > 500) throw new Error('--base 最多 500 个字符')
        if (body !== undefined && body.length > 65_536) throw new Error('--body 最多 65536 个字符')
        const checks = await client.call('pullRequests.check', {
          taskId,
          ...(repoPath !== undefined ? { repoPath } : {})
        })
        const eligibility = pickEligibility(checks, repoPath)
        if (eligibility.blocker !== null) {
          throw new Error(`无法创建 PR（${eligibility.repoPath}）：${blockerLabel(eligibility)}`)
        }
        if (!eligibility.headBranch) throw new Error(`无法创建 PR（${eligibility.repoPath}）：core 没有给出分支`)
        // 与桌面端一致：先让 core 生成草稿补全正文；标题始终以用户给的为准。
        const draft = await client.call('pullRequests.draft', {
          taskId,
          repoPath: eligibility.repoPath,
          base
        })
        const link = await client.call('pullRequests.create', {
          taskId,
          repoPath: eligibility.repoPath,
          base,
          title,
          body: body !== undefined ? body : (draft.body ?? ''),
          // 项目配置要求草稿时，core 的 check 会给出 draftDefault。
          draft: flags.draft === true || eligibility.draftDefault === true,
          from: eligibility.headBranch
        })
        console.log(JSON.stringify(pullRequestSummary(link), null, 2))
      } else if (sub === 'merge') {
        const taskId = args[1]
        const hint = '用法：assay prs merge <taskId> --repo <path> --method squash|merge|rebase --head <sha>'
        if (!taskId) throw new Error(hint)
        const flags = parseFlags(args.slice(2))
        const repoPath = requiredFlag(flags, 'repo', hint)
        const method = requiredFlag(flags, 'method', hint)
        const head = requiredFlag(flags, 'head', hint)
        if (!MERGE_METHODS.includes(method)) throw new Error(`--method 只能是 ${MERGE_METHODS.join('、')}`)
        if (!COMMIT_SHA.test(head)) throw new Error('--head 需要 40 位十六进制提交 SHA')
        // core 只在 head 仍是客户端看到的提交时才合并，避免合并到更新的代码。
        const link = await client.call('pullRequests.merge', {
          taskId,
          repoPath,
          method,
          expectedHeadSha: head
        })
        console.log(JSON.stringify(pullRequestSummary(link), null, 2))
      } else {
        const taskId = sub
        if (!taskId) throw new Error('用法：assay prs <taskId>')
        const links = await client.call('pullRequests.list', { taskId })
        console.log(JSON.stringify(links.map(pullRequestSummary), null, 2))
      }
    } else if (command === 'send') {
      const [id, ...words] = args
      const text = words.join(' ').trim()
      if (!id || !text) throw new Error('用法：assay send <conversationId> <text>')
      const conversation = await client.call('conversations.get', { id })
      if (!conversation.sessionId && !conversation.starting) {
        await client.call('conversations.continue', { id, allowBypass: false })
      }
      await client.call('conversations.send', { id, text, queue: true })
      console.log(`已发送到 ${id}`)
    } else {
      usage()
      process.exitCode = 1
    }
  } finally {
    client.close()
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error))
  process.exitCode = 1
}
