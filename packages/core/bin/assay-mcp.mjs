#!/usr/bin/env node
// An MCP server for tools outside Assay: read and steer the running core's chats and tasks. It
// holds no task logic; every rule stays in core behind the same RPC.
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import WebSocket from 'ws'

const PROTOCOL_VERSION = 20
// 协议规定客户端在 hello 里声明能读的扩展数据；不声明时 core 会过滤掉 GitLab 的 PR 链接。
const PROTOCOL_READS = ['pull-requests-gitlab']
const MCP_VERSION = '2025-06-18'
const MERGE_METHODS = ['squash', 'merge', 'rebase']

async function endpoint() {
  const home = process.env.ANTUMI_HOME ?? join(homedir(), '.workbench')
  const found = JSON.parse(await readFile(join(home, 'core.json'), 'utf8'))
  return { ...found, home }
}

function connect(core) {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(`ws://127.0.0.1:${core.port}/?token=${encodeURIComponent(core.token)}`)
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
          throw new Error(`protocol mismatch: mcp ${PROTOCOL_VERSION}, core ${hello.protocolVersion}`)
        }
        resolve({ call, close: () => socket.close(), hello })
      } catch (error) {
        socket.close()
        reject(error)
      }
    })
  })
}

const tools = [
  {
    name: 'assay_status',
    description: 'Read the running Assay core: version, home, worktrees folder and supported features.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false }
  },
  {
    name: 'assay_chats',
    description: 'List conversations in the running Assay core, newest first. Archived chats are left out unless asked.',
    inputSchema: {
      type: 'object',
      properties: {
        includeArchived: { type: 'boolean', description: 'Include archived conversations; default false' },
        limit: { type: 'integer', minimum: 1, maximum: 200, description: 'Maximum rows; default 50' }
      },
      additionalProperties: false
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false }
  },
  {
    name: 'assay_tasks',
    description: 'List tasks with their status and the conversation each runs in.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false }
  },
  {
    name: 'assay_chat_create',
    description: 'Create a conversation on a project. Without text it stays a draft; with text the agent is started and given that message.',
    inputSchema: {
      type: 'object',
      properties: {
        agent: { type: 'string', minLength: 1, description: 'Agent kind the conversation runs on' },
        project: { type: 'string', minLength: 1, description: 'Absolute path of the primary project' },
        title: { type: 'string', minLength: 1, description: 'Title to pin to the new conversation' },
        text: { type: 'string', minLength: 1, description: 'First message; sending it starts the agent' }
      },
      required: ['agent', 'project'],
      additionalProperties: false
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false }
  },
  {
    name: 'assay_chat_stop',
    description: 'Stop the running turn of an Assay conversation, as stopping it in the app does.',
    inputSchema: {
      type: 'object',
      properties: {
        conversationId: { type: 'string', minLength: 1, description: 'Conversation id from assay_chats' }
      },
      required: ['conversationId'],
      additionalProperties: false
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false }
  },
  {
    name: 'assay_task_create',
    description: 'Create a task on a project. Core validates the project and the agent.',
    inputSchema: {
      type: 'object',
      properties: {
        project: { type: 'string', minLength: 1, description: 'Absolute path of the primary project' },
        title: { type: 'string', minLength: 1, description: 'Task title' },
        details: { type: 'string', description: 'What the task should do' },
        agent: { type: 'string', minLength: 1, description: 'Agent kind the task runs on; without one the task cannot start yet' }
      },
      required: ['project', 'title'],
      additionalProperties: false
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false }
  },
  {
    name: 'assay_task_start',
    description: 'Start a pending task, planning first and then carrying the plan out, as the app does.',
    inputSchema: {
      type: 'object',
      properties: {
        taskId: { type: 'string', minLength: 1, description: 'Task id from assay_tasks' }
      },
      required: ['taskId'],
      additionalProperties: false
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false }
  },
  {
    name: 'assay_task_accept',
    description: 'Accept a task result by moving the task to done. Core refuses a move it does not allow.',
    inputSchema: {
      type: 'object',
      properties: {
        taskId: { type: 'string', minLength: 1, description: 'Task id from assay_tasks' }
      },
      required: ['taskId'],
      additionalProperties: false
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false }
  },
  {
    name: 'assay_task_return',
    description: 'Send a task back for another go from scratch, keeping its earlier work on a branch.',
    inputSchema: {
      type: 'object',
      properties: {
        taskId: { type: 'string', minLength: 1, description: 'Task id from assay_tasks' },
        reason: { type: 'string', maxLength: 500, description: 'What the next agent should know' }
      },
      required: ['taskId'],
      additionalProperties: false
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false }
  },
  {
    name: 'assay_pull_requests',
    description: 'List the pull requests of a task, with the state the host last reported.',
    inputSchema: {
      type: 'object',
      properties: {
        taskId: { type: 'string', minLength: 1, description: 'Task id from assay_tasks' }
      },
      required: ['taskId'],
      additionalProperties: false
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false }
  },
  {
    name: 'assay_pull_request_create',
    description: 'Open a pull request for a task branch. Core checks what it allows and drafts the description first.',
    inputSchema: {
      type: 'object',
      properties: {
        taskId: { type: 'string', minLength: 1, description: 'Task id from assay_tasks' },
        title: { type: 'string', minLength: 1, maxLength: 256, description: 'Pull request title' },
        base: { type: 'string', minLength: 1, maxLength: 500, description: 'Branch to merge into, as the host names it' },
        body: { type: 'string', maxLength: 65536, description: 'Description; omitted, core drafts one' },
        draft: { type: 'boolean', description: 'Open as a draft; defaults to the project configuration' },
        repoPath: { type: 'string', minLength: 1, description: 'Repo of the task; needed when several can open one' }
      },
      required: ['taskId', 'title', 'base'],
      additionalProperties: false
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true }
  },
  {
    name: 'assay_pull_request_merge',
    description: 'Merge a task pull request on the host, only while its head is still the commit given.',
    inputSchema: {
      type: 'object',
      properties: {
        taskId: { type: 'string', minLength: 1, description: 'Task id from assay_tasks' },
        repoPath: { type: 'string', minLength: 1, description: 'Repo whose pull request is merged' },
        method: { type: 'string', enum: MERGE_METHODS, description: 'How the host merges it' },
        headSha: { type: 'string', pattern: '^[0-9a-f]{40}$', description: 'Head commit the caller saw' }
      },
      required: ['taskId', 'repoPath', 'method', 'headSha'],
      additionalProperties: false
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true }
  },
  {
    name: 'assay_queue_list',
    description: 'List the messages waiting behind a running turn in an Assay conversation, in order.',
    inputSchema: {
      type: 'object',
      properties: {
        conversationId: { type: 'string', minLength: 1, description: 'Conversation id from assay_chats' }
      },
      required: ['conversationId'],
      additionalProperties: false
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false }
  },
  {
    name: 'assay_queue_cancel',
    description: 'Drop a waiting message from an Assay conversation, or every waiting message when no ref is given.',
    inputSchema: {
      type: 'object',
      properties: {
        conversationId: { type: 'string', minLength: 1, description: 'Conversation id from assay_chats' },
        ref: { type: 'string', minLength: 1, description: 'Ref of one waiting message from assay_queue_list' }
      },
      required: ['conversationId'],
      additionalProperties: false
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false }
  },
  {
    name: 'assay_queue_move',
    description: 'Move a waiting message one place up or down in an Assay conversation queue.',
    inputSchema: {
      type: 'object',
      properties: {
        conversationId: { type: 'string', minLength: 1, description: 'Conversation id from assay_chats' },
        ref: { type: 'string', minLength: 1, description: 'Ref of one waiting message from assay_queue_list' },
        direction: { type: 'string', enum: ['up', 'down'], description: 'Which way it moves' }
      },
      required: ['conversationId', 'ref', 'direction'],
      additionalProperties: false
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false }
  },
  {
    name: 'assay_send',
    description: 'Send a message into an Assay conversation. It queues behind a running turn rather than interrupting it.',
    inputSchema: {
      type: 'object',
      properties: {
        conversationId: { type: 'string', description: 'Conversation id from assay_chats' },
        text: { type: 'string', minLength: 1, description: 'Message text' }
      },
      required: ['conversationId', 'text'],
      additionalProperties: false
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false }
  }
]

function textArgument(args, key) {
  const value = args[key]
  if (typeof value !== 'string' || !value.trim()) throw new Error(`${key} must be a non-empty string`)
  return value.trim()
}

function optionalText(args, key) {
  if (args[key] === undefined) return undefined
  if (typeof args[key] !== 'string' || !args[key].trim()) throw new Error(`${key} must be a non-empty string when given`)
  return args[key]
}

// 正文允许为空；显式给出时不再用 core 生成的草稿正文。
function optionalString(args, key) {
  if (args[key] === undefined) return undefined
  if (typeof args[key] !== 'string') throw new Error(`${key} must be a string when given`)
  return args[key]
}

function optionalTrimmed(args, key) {
  if (args[key] === undefined) return undefined
  return textArgument(args, key)
}

const COMMIT_SHA = /^[0-9a-f]{40}$/

function directionArgument(args) {
  if (args.direction !== 'up' && args.direction !== 'down') throw new Error('direction must be "up" or "down"')
  return args.direction
}

function mergeMethodArgument(args) {
  const value = args.method
  if (!MERGE_METHODS.includes(value)) throw new Error(`method must be one of ${MERGE_METHODS.join(', ')}`)
  return value
}

function shaArgument(args, key) {
  const value = textArgument(args, key)
  if (!COMMIT_SHA.test(value)) throw new Error(`${key} must be a full 40-character commit sha`)
  return value
}

// blocker 是 core 的判断，这里只转成可读的拒绝原因。
function blockerLabel(eligibility) {
  if (eligibility.blocker === 'existing-pr' && eligibility.existing) {
    return `existing-pr #${eligibility.existing.number} ${eligibility.existing.url}`
  }
  return eligibility.blocker
}

// 一个任务可能有多个仓库；只在 core 判定可创建（blocker 为空）的仓库里选。
function selectEligibility(list, repoPath) {
  if (repoPath !== undefined) {
    const found = list.find((entry) => entry.repoPath === repoPath)
    if (!found) throw new Error(`the task has no repo ${repoPath}`)
    return found
  }
  const eligible = list.filter((entry) => entry.blocker === null)
  if (eligible.length === 1) return eligible[0]
  if (eligible.length === 0) {
    throw new Error(
      `no repo can open a pull request: ${list.map((entry) => `${entry.repoPath} (${blockerLabel(entry)})`).join('; ')}`
    )
  }
  throw new Error(`several repos can open one; pass repoPath: ${eligible.map((entry) => entry.repoPath).join(', ')}`)
}

function linkSummary(link) {
  return {
    number: link.number,
    url: link.url,
    headBranch: link.headBranch,
    base: link.base,
    state: link.status?.state ?? null,
    draft: link.status?.draft ?? null
  }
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

async function run(name, args) {
  const core = await endpoint()
  const client = await connect(core)
  try {
    if (name === 'assay_status') {
      return { core: { version: core.version, port: core.port, home: core.home }, hello: client.hello }
    }
    if (name === 'assay_chats') {
      const list = await client.call('conversations.list', {})
      const limit = Math.min(200, Math.max(1, Number(args.limit) || 50))
      return list
        .filter((each) => args.includeArchived === true || !each.archived)
        .slice(0, limit)
        .map((each) => ({ id: each.id, title: each.title, agent: each.agent, taskId: each.taskId ?? null, updatedAt: each.updatedAt }))
    }
    if (name === 'assay_tasks') {
      const list = await client.call('tasks.list', {})
      return list.map((task) => ({ id: task.id, title: task.title, status: task.status, agent: task.agent, conversationId: task.conversationId }))
    }
    if (name === 'assay_chat_create') {
      const agent = textArgument(args, 'agent')
      const project = textArgument(args, 'project')
      const title = optionalText(args, 'title')
      const text = optionalText(args, 'text')
      // 先建不启动 Agent 的会话；是否启动、能否发送都交给 core 判断。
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
        await client.call('conversations.continue', { id: chat.id, allowBypass: false })
        await client.call('conversations.send', { id: chat.id, text })
      }
      return { id: chat.id, title: chat.title, agent: chat.agent, project, sent: text !== undefined }
    }
    if (name === 'assay_chat_stop') {
      const id = textArgument(args, 'conversationId')
      const stopped = await client.call('conversations.stop', { id })
      return { stopped: true, conversationId: stopped.id, title: stopped.title }
    }
    if (name === 'assay_task_create') {
      const project = textArgument(args, 'project')
      const title = textArgument(args, 'title')
      const details = optionalText(args, 'details')
      const agent = optionalText(args, 'agent')
      // 只转发参数；项目、repos 和智能体的合法性由 core 校验。
      const task = await client.call('tasks.create', {
        title,
        repos: [project],
        ...(details !== undefined ? { details } : {}),
        ...(agent !== undefined ? { agent } : {})
      })
      return { id: task.id, title: task.title, status: task.status, repos: task.repos.map((repo) => repo.path) }
    }
    if (name === 'assay_task_start') {
      const id = textArgument(args, 'taskId')
      const task = await client.call('tasks.start', { id })
      return { id: task.id, title: task.title, status: task.status }
    }
    if (name === 'assay_task_accept') {
      const id = textArgument(args, 'taskId')
      // 接受等于用户确认完成；core 的 manualMoves 决定这次迁移是否允许。
      const task = await client.call('tasks.move', { id, status: 'done' })
      return { id: task.id, title: task.title, status: task.status }
    }
    if (name === 'assay_task_return') {
      const id = textArgument(args, 'taskId')
      const reason = optionalText(args, 'reason')
      const task = await client.call('tasks.redo', { id, ...(reason !== undefined ? { reason } : {}) })
      return { id: task.id, title: task.title, status: task.status }
    }
    if (name === 'assay_pull_requests') {
      const taskId = textArgument(args, 'taskId')
      const links = await client.call('pullRequests.list', { taskId })
      return links.map((link) => ({
        number: link.number,
        url: link.url,
        headBranch: link.headBranch,
        base: link.base,
        state: link.status?.state ?? null,
        draft: link.status?.draft ?? null
      }))
    }
    if (name === 'assay_pull_request_create') {
      const taskId = textArgument(args, 'taskId')
      const title = textArgument(args, 'title')
      const base = textArgument(args, 'base')
      const body = optionalString(args, 'body')
      const repoPath = optionalTrimmed(args, 'repoPath')
      if (title.length > 256) throw new Error('title must be at most 256 characters')
      if (base.length > 500) throw new Error('base must be at most 500 characters')
      if (body !== undefined && body.length > 65_536) throw new Error('body must be at most 65536 characters')
      if (args.draft !== undefined && typeof args.draft !== 'boolean') throw new Error('draft must be a boolean when given')
      // check 决定哪个仓库能创建、从哪个 head 创建；create 仍会再校验一次。
      const checks = await client.call('pullRequests.check', {
        taskId,
        ...(repoPath !== undefined ? { repoPath } : {})
      })
      const eligibility = selectEligibility(checks, repoPath)
      if (eligibility.blocker !== null) {
        throw new Error(`cannot open a pull request for ${eligibility.repoPath}: ${blockerLabel(eligibility)}`)
      }
      if (!eligibility.headBranch) throw new Error(`cannot open a pull request for ${eligibility.repoPath}: core gave no head branch`)
      // 与桌面端一致：先让 core 生成草稿补全正文；标题和正文以调用方给的为准。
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
        draft: args.draft !== undefined ? args.draft : eligibility.draftDefault === true,
        from: eligibility.headBranch
      })
      return linkSummary(link)
    }
    if (name === 'assay_pull_request_merge') {
      const taskId = textArgument(args, 'taskId')
      const repoPath = textArgument(args, 'repoPath')
      const method = mergeMethodArgument(args)
      const headSha = shaArgument(args, 'headSha')
      // core 只在 head 仍是这个提交时才合并。
      const link = await client.call('pullRequests.merge', { taskId, repoPath, method, expectedHeadSha: headSha })
      return linkSummary(link)
    }
    if (name === 'assay_queue_list') {
      const conversationId = textArgument(args, 'conversationId')
      return await readQueue(client, conversationId)
    }
    if (name === 'assay_queue_cancel') {
      const conversationId = textArgument(args, 'conversationId')
      const ref = optionalText(args, 'ref')
      // 不带 ref 时由 core 丢掉全部排队消息；是否允许仍由 core 判断。
      await client.call('conversations.cancelQueued', {
        id: conversationId,
        ...(ref !== undefined ? { ref } : {})
      })
      return { cancelled: true, conversationId, ref: ref ?? null }
    }
    if (name === 'assay_queue_move') {
      const conversationId = textArgument(args, 'conversationId')
      const ref = textArgument(args, 'ref')
      const direction = directionArgument(args)
      await client.call('conversations.moveQueued', { id: conversationId, ref, direction })
      return { moved: true, conversationId, ref, direction }
    }
    if (name === 'assay_send') {
      const id = String(args.conversationId ?? '')
      const text = String(args.text ?? '').trim()
      if (!id || !text) throw new Error('conversationId and text are required')
      const conversation = await client.call('conversations.get', { id })
      if (!conversation.sessionId && !conversation.starting) {
        await client.call('conversations.continue', { id, allowBypass: false })
      }
      await client.call('conversations.send', { id, text, queue: true })
      return { sent: true, conversationId: id }
    }
    throw new Error(`unknown tool: ${name}`)
  } finally {
    client.close()
  }
}

function reply(id, result) {
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\n')
}

function fail(id, message) {
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32000, message } }) + '\n')
}

const lines = createInterface({ input: process.stdin })
lines.on('line', async (line) => {
  if (!line.trim()) return
  let message
  try {
    message = JSON.parse(line)
  } catch {
    return
  }
  if (message.id === undefined) return
  try {
    if (message.method === 'initialize') {
      reply(message.id, {
        protocolVersion: MCP_VERSION,
        capabilities: { tools: {} },
        serverInfo: { name: 'assay-control', version: '1.0.0' }
      })
    } else if (message.method === 'ping') {
      reply(message.id, {})
    } else if (message.method === 'tools/list') {
      reply(message.id, { tools })
    } else if (message.method === 'tools/call') {
      const name = String(message.params?.name ?? '')
      const args = message.params?.arguments ?? {}
      const result = await run(name, args)
      reply(message.id, { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] })
    } else {
      fail(message.id, `unknown method: ${message.method}`)
    }
  } catch (error) {
    reply(message.id, {
      content: [{ type: 'text', text: error instanceof Error ? error.message : String(error) }],
      isError: true
    })
  }
})
