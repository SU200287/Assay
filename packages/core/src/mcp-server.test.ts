import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { takeImageMarkers } from '@antumi/protocol'
import { AttachmentStore } from './attachment-store'
import { pngBytes } from './image-fixtures'
import { checkPreviewFile, conversationToolLimits, createMcpHandler, storingPreview } from './mcp-server'

const frame = (method: string, params?: unknown) => JSON.stringify({ jsonrpc: '2.0', id: 1, method, params })
const notification = (method: string) => JSON.stringify({ jsonrpc: '2.0', method })
// The text of a tool call's result.
const resultText = (response: unknown): string => {
  const result = typeof response === 'object' && response !== null && 'result' in response ? response.result : null
  const content = typeof result === 'object' && result !== null && 'content' in result && Array.isArray(result.content) ? result.content : []
  const first: unknown = content[0]
  return typeof first === 'object' && first !== null && 'text' in first && typeof first.text === 'string' ? first.text : ''
}

describe('antumi MCP server', () => {
  const handle = createMcpHandler({ preview: checkPreviewFile })

  it('acknowledges startup only after initialize and restricts a planning server to read-only tools', async () => {
    let initialized = false
    const readOnly = createMcpHandler({
      preview: checkPreviewFile, planOnly: true,
      initialized: async () => { initialized = true },
      browser: { call: async () => ({ text: 'read' }) },
      terminal: { call: async () => ({ text: 'read' }) }
    })
    const listed = await readOnly(frame('tools/list'))
    expect(initialized).toBe(false)
    expect(listed?.result).toMatchObject({ tools: expect.arrayContaining([expect.objectContaining({ name: 'show_preview' }), expect.objectContaining({ name: 'terminal_read' })]) })
    for (const name of ['terminal_run', 'terminal_stop', 'browser_navigate', 'browser_click', 'browser_type']) {
      expect((await readOnly(frame('tools/call', { name, arguments: {} })))?.error?.code).toBe(-32602)
    }
    await readOnly(frame('initialize'))
    expect(initialized).toBe(true)
  })

  it('reports the tools listed, for an agent that offers them only once it has listed them', async () => {
    let listed = 0
    const server = createMcpHandler({ preview: checkPreviewFile, listed: async () => { listed++ } })
    await server(frame('initialize'))
    expect(listed).toBe(0)
    expect((await server(frame('tools/list')))?.result).toMatchObject({ tools: expect.any(Array) })
    expect(listed).toBe(1)
  })

  it('gives a group chat member only read-only tools and no to-dos', () => {
    expect(conversationToolLimits({ discussionId: 'group' })).toEqual({ readOnly: true, todos: false })
    expect(conversationToolLimits({ workspaceReadOnly: true })).toEqual({ readOnly: true, todos: true })
    expect(conversationToolLimits({})).toEqual({ readOnly: false, todos: true })
  })

  it('answers the handshake with the client version, a tools capability and the shared working rules', async () => {
    const response = await handle(frame('initialize', { protocolVersion: '2025-03-26', capabilities: {} }))
    expect(response?.result).toMatchObject({ protocolVersion: '2025-03-26', capabilities: { tools: {} } })
    const instructions = (response?.result as { instructions?: string } | undefined)?.instructions ?? ''
    expect(instructions).toContain('env_start')
    expect(instructions).toContain('自动继续')
    expect(instructions).toContain('逐级')
    expect(instructions).toContain('弹窗')
    expect(instructions).toContain('回滚')
    expect(instructions).toContain('待你审核执行')
    // The isolated simulation rule lives in the launch instructions once; MCP instructions do not repeat it.
    expect(instructions).not.toContain('隔离模拟测试')
    expect(instructions).not.toContain('tool_search')
    expect(await handle(notification('notifications/initialized'))).toBeNull()
  })

  it('lists the preview tool alone without a conversation', async () => {
    const response = await handle(frame('tools/list'))
    expect(response?.result).toEqual({ tools: [expect.objectContaining({ name: 'show_preview', annotations: expect.objectContaining({ readOnlyHint: true }) })] })
  })

  it('keeps large or occasional tool groups behind tool_search and tool_call in auto exposure', async () => {
    const called: string[] = []
    const server = createMcpHandler({
      preview: checkPreviewFile,
      exposure: 'auto',
      time: () => '当前时间：2026-12-21 15:40（周一，Asia/Shanghai，UTC+08:00）。',
      browser: { call: async (kind) => { called.push(`browser:${kind}`); return { text: `did ${kind}` } } },
      computer: { call: async (kind) => { called.push(`computer:${kind}`); return { text: `did ${kind}` } } },
      desktop: { call: async (kind) => { called.push(`desktop:${kind}`); return { text: `did ${kind}` } } },
      terminal: { call: async (kind) => { called.push(`terminal:${kind}`); return { text: `did ${kind}` } } },
      environment: { call: async (kind) => { called.push(`env:${kind}`); return { text: `did ${kind}` } } },
      history: { call: async (kind) => { called.push(`history:${kind}`); return { text: `did ${kind}` } } },
      web: { call: async (kind) => { called.push(`web:${kind}`); return { text: `did ${kind}` } } },
      goal: { call: async (kind) => { called.push(`goal:${kind}`); return { text: `did ${kind}` } } }
    })
    const handshake = await server(frame('initialize'))
    const instructions = (handshake?.result as { instructions?: string } | undefined)?.instructions ?? ''
    expect(instructions).toContain('tool_search')
    expect(instructions).toContain('get_current_time')
    const listed = (await server(frame('tools/list')))?.result as { tools: { name: string }[] }
    const names = listed.tools.map((tool) => tool.name)
    expect(names).toContain('show_preview')
    expect(names).toContain('get_current_time')
    expect(names).toContain('browser_snapshot')
    expect(names).toContain('terminal_run')
    expect(names).toContain('tool_search')
    expect(names).toContain('tool_call')
    expect(names).not.toContain('computer_snapshot')
    expect(names).not.toContain('desktop_click')
    expect(names).not.toContain('history_list')
    expect(names).not.toContain('browser_evaluate')

    const search = await server(frame('tools/call', { name: 'tool_search', arguments: { group: 'computer', query: 'snapshot' } }))
    expect(resultText(search)).toContain('computer_snapshot')
    expect(resultText(search)).toContain('参数：')
    const used = await server(frame('tools/call', { name: 'tool_call', arguments: { name: 'computer_list_apps', arguments: {} } }))
    expect(resultText(used)).toBe('did list_apps')
    expect(called).toEqual(['computer:list_apps'])
    // A client that already knows a hidden tool's name can call it directly too.
    expect(resultText(await server(frame('tools/call', { name: 'history_list', arguments: {} })))).toBe('did list')
    const missing = await server(frame('tools/call', { name: 'tool_call', arguments: { name: 'no_such_tool' } }))
    expect(missing?.result).toMatchObject({ isError: true, content: [{ text: expect.stringContaining('tool_search') }] })
    expect(resultText(await server(frame('tools/call', { name: 'get_current_time', arguments: {} })))).toContain('2026-12-21 15:40')
  })

  it('auto exposure in a read-only conversation reaches only read-only hidden tools', async () => {
    const called: string[] = []
    const server = createMcpHandler({
      preview: checkPreviewFile,
      exposure: 'auto',
      planOnly: true,
      computer: { call: async (kind) => { called.push(`computer:${kind}`); return { text: `did ${kind}` } } }
    })
    const listed = (await server(frame('tools/list')))?.result as { tools: { name: string; annotations?: { readOnlyHint?: boolean } }[] }
    expect(listed.tools.map((tool) => tool.name)).toEqual(expect.arrayContaining(['show_preview', 'tool_search', 'tool_call']))
    const search = await server(frame('tools/call', { name: 'tool_search', arguments: { group: 'computer' } }))
    expect(resultText(search)).not.toContain('computer_click')
    const refused = await server(frame('tools/call', { name: 'tool_call', arguments: { name: 'computer_click', arguments: {} } }))
    expect(refused?.result).toMatchObject({ isError: true, content: [{ text: expect.stringContaining('tool_search') }] })
    expect(called).toEqual([])
    // The direct path enforces the same table: the write tool is not callable at all.
    expect((await server(frame('tools/call', { name: 'computer_click', arguments: {} })))?.error?.code).toBe(-32602)
  })

  it('turns a browser tool that never answers into an error instead of a running turn', async () => {
    const server = createMcpHandler({
      preview: checkPreviewFile,
      toolTimeoutMs: 20,
      browser: { call: () => new Promise(() => {}) }
    })
    const response = await server(frame('tools/call', { name: 'browser_click', arguments: { ref: 'e1' } }))
    expect(response?.result).toMatchObject({ isError: true, content: [{ text: expect.stringContaining('没有返回') }] })
  })

  it('answers a tool that throws with an error result and keeps serving later calls', async () => {
    const server = createMcpHandler({
      preview: checkPreviewFile,
      browser: {
        call: async (kind) => {
          if (kind === 'click') throw new Error('core 拒绝了这次调用')
          return { text: `did ${kind}` }
        }
      }
    })
    const failed = await server(frame('tools/call', { name: 'browser_click', arguments: { ref: 'e1' } }))
    expect(failed?.result).toMatchObject({ isError: true, content: [{ text: expect.stringContaining('core 拒绝了这次调用') }] })
    expect(resultText(await server(frame('tools/call', { name: 'browser_snapshot', arguments: {} })))).toBe('did snapshot')
  })

  it('adds the browser tools for a conversation, checks their arguments, and passes a screenshot through', async () => {
    const called: Array<[string, unknown]> = []
    const chat = createMcpHandler({
      preview: checkPreviewFile,
      browser: {
        call: async (kind, args) => {
          called.push([kind, args])
          return kind === 'screenshot' ? { text: '截图已保存', image: { data: 'AAAA', mimeType: 'image/jpeg' } } : { text: `did ${kind}` }
        }
      }
    })
    const listed = (await chat(frame('tools/list')))?.result as { tools: { name: string; annotations: { readOnlyHint: boolean } }[] }
    expect(listed.tools.map((tool) => tool.name)).toEqual(['show_preview', 'browser_navigate', 'browser_snapshot', 'browser_screenshot', 'browser_click', 'browser_type', 'browser_press', 'browser_hover', 'browser_scroll', 'browser_select', 'browser_drag', 'browser_evaluate', 'browser_wait', 'browser_tabs', 'browser_console', 'browser_upload', 'browser_downloads'])
    expect(listed.tools.find((tool) => tool.name === 'browser_snapshot')?.annotations.readOnlyHint).toBe(true)
    const bad = await chat(frame('tools/call', { name: 'browser_click', arguments: { ref: 'nope' } }))
    expect(bad?.result).toMatchObject({ isError: true, content: [{ text: expect.stringContaining('参数不对') }] })
    expect(called).toEqual([])
    const shot = await chat(frame('tools/call', { name: 'browser_screenshot', arguments: { fullPage: true } }))
    expect(shot?.result).toEqual({ content: [{ type: 'image', data: 'AAAA', mimeType: 'image/jpeg' }, { type: 'text', text: '截图已保存' }], isError: false })
    expect(called).toEqual([['screenshot', { fullPage: true }]])
    const unknown = await chat(frame('tools/call', { name: 'browser_fly', arguments: {} }))
    expect(unknown?.error?.code).toBe(-32602)
  })

  it('stores a picture it shows, so a client without the file can show it, and stores no page', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'antumi-preview-'))
    try {
      // Made by core at its start, before any agent runs.
      mkdirSync(path.join(dir, 'attachments'))
      const store = new AttachmentStore(path.join(dir, 'attachments'))
      const stored = createMcpHandler({ preview: storingPreview(store) })
      const shot = path.join(dir, 'shot.png')
      writeFileSync(shot, pngBytes(4, 3))
      const page = path.join(dir, 'index.html')
      writeFileSync(page, '<h1>hi</h1>')
      const one = await stored(frame('tools/call', { name: 'show_preview', arguments: { path: shot } }))
      const text = resultText(one)
      const { images } = takeImageMarkers(text)
      expect(images).toEqual([{ id: expect.stringMatching(/^[0-9a-f]{64}\.png$/), width: 4, height: 3 }])
      expect(await store.info(images[0]!.id)).toMatchObject({ width: 4, height: 3 })
      const set = await stored(frame('tools/call', { name: 'show_preview', arguments: { files: [{ path: page }, { path: shot }] } }))
      expect(takeImageMarkers(resultText(set)).images).toHaveLength(1)
      // Not an image the store can read: shown from its path all the same.
      writeFileSync(shot, 'png bytes')
      const unreadable = await stored(frame('tools/call', { name: 'show_preview', arguments: { path: shot } }))
      expect(unreadable?.result).toMatchObject({ isError: false })
      expect(takeImageMarkers(resultText(unreadable)).images).toEqual([])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('shows an HTML file or a picture that exists, and refuses anything else', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'antumi-preview-'))
    try {
      const page = path.join(dir, 'index.html')
      writeFileSync(page, '<h1>hi</h1>')
      const ok = await handle(frame('tools/call', { name: 'show_preview', arguments: { path: page } }))
      expect(ok?.result).toMatchObject({ isError: false, content: [{ text: expect.stringContaining('页面') }] })
      const shot = path.join(dir, 'Shot.PNG')
      writeFileSync(shot, 'png bytes')
      const picture = await handle(frame('tools/call', { name: 'show_preview', arguments: { path: shot } }))
      expect(picture?.result).toMatchObject({ isError: false, content: [{ text: expect.stringContaining('图片') }] })
      const missing = await handle(frame('tools/call', { name: 'show_preview', arguments: { path: path.join(dir, 'gone.html') } }))
      expect(missing?.result).toMatchObject({ isError: true, content: [{ text: expect.stringContaining('文件不存在') }] })
      const other = await handle(frame('tools/call', { name: 'show_preview', arguments: { path: path.join(dir, 'notes.md') } }))
      expect(other?.result).toMatchObject({ isError: true, content: [{ text: expect.stringContaining('.png') }] })
      const relative = await handle(frame('tools/call', { name: 'show_preview', arguments: { path: 'index.html' } }))
      expect(relative?.result).toMatchObject({ isError: true })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('shows a set of files at once, laid out where they fit, or none if one is missing', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'antumi-preview-'))
    try {
      const before = path.join(dir, 'before.png')
      const after = path.join(dir, 'after.png')
      const page = path.join(dir, 'page.html')
      for (const file of [before, after, page]) writeFileSync(file, 'x')
      const call = (args: object) => handle(frame('tools/call', { name: 'show_preview', arguments: args }))
      const pair = await call({ title: '改动前后', files: [{ path: before, title: '前' }, { path: after, title: '后' }] })
      expect(pair?.result).toMatchObject({ isError: false, content: [{ text: expect.stringContaining('2 个文件，并排') }] })
      const mixed = await call({ files: [{ path: before }, { path: page }], layout: 'grid' })
      expect(mixed?.result).toMatchObject({ isError: false, content: [{ text: expect.stringContaining('改成了页签') }] })
      const missing = await call({ files: [{ path: before }, { path: path.join(dir, 'gone.png') }] })
      expect(missing?.result).toMatchObject({ isError: true, content: [{ text: expect.stringContaining('gone.png') }] })
      expect((await call({ path: before, files: [{ path: after }] }))?.result).toMatchObject({ isError: true, content: [{ text: expect.stringContaining('二选一') }] })
      expect((await call({}))?.result).toMatchObject({ isError: true })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('adds the web tools read-only when core supplies them and validates their arguments', async () => {
    const called: Array<[string, unknown]> = []
    const chat = createMcpHandler({
      preview: checkPreviewFile,
      web: {
        call: async (kind, args) => {
          called.push([kind, args])
          return { text: `${kind} result` }
        }
      }
    })
    const listed = (await chat(frame('tools/list')))?.result as { tools: { name: string; annotations: { readOnlyHint: boolean } }[] }
    expect(listed.tools.map((tool) => tool.name)).toEqual(['show_preview', 'web_search', 'web_fetch'])
    expect(listed.tools.every((tool) => tool.annotations.readOnlyHint)).toBe(true)
    const bad = await chat(frame('tools/call', { name: 'web_search', arguments: { queries: [] } }))
    expect(bad?.result).toMatchObject({ isError: true, content: [{ text: expect.stringContaining('参数不对') }] })
    expect(called).toEqual([])
    const ok = await chat(frame('tools/call', { name: 'web_fetch', arguments: { url: 'https://example.com/' } }))
    expect(resultText(ok)).toBe('fetch result')
    expect(called).toEqual([['fetch', { url: 'https://example.com/' }]])
  })

  it('adds goal tools when provided and hides state-changing ones in planning mode', async () => {
    const chat = createMcpHandler({ preview: checkPreviewFile, goal: { call: async () => ({ text: 'goal' }) } })
    const listed = (await chat(frame('tools/list')))?.result as { tools: { name: string }[] }
    expect(listed.tools.map((tool) => tool.name)).toEqual(['show_preview', 'goal_get', 'goal_create', 'goal_update'])
    const planning = createMcpHandler({ preview: checkPreviewFile, planOnly: true, goal: { call: async () => ({ text: 'goal' }) } })
    const planned = (await planning(frame('tools/list')))?.result as { tools: { name: string }[] }
    expect(planned.tools.map((tool) => tool.name)).toEqual(['show_preview', 'goal_get'])
  })

  it('passes a tool result through the retention hook before replying', async () => {
    const server = createMcpHandler({
      preview: checkPreviewFile,
      retain: async (name, result) => ({ ...result, content: [{ type: 'text', text: `retained:${name}` }] }),
      history: { call: async () => ({ text: 'huge result' }) }
    })
    const response = await server(frame('tools/call', { name: 'history_list', arguments: {} }))
    expect(resultText(response)).toBe('retained:history_list')
  })

  it('adds a repeat reminder on the third consecutive identical tool call without blocking it', async () => {
    let calls = 0
    const server = createMcpHandler({
      preview: checkPreviewFile,
      history: { call: async () => { calls++; return { text: 'same result' } } }
    })
    for (let index = 0; index < 3; index++) {
      const response = await server(frame('tools/call', { name: 'history_list', arguments: {} }))
      const content = (response?.result as { content: Array<{ type: string; text?: string }> }).content
      const joined = content.filter((block) => block.type === 'text').map((block) => block.text ?? '').join('\n')
      if (index < 2) expect(joined).not.toContain('连续调用同一个工具')
      else expect(joined).toContain('连续调用同一个工具')
    }
    expect(calls).toBe(3)
    // Different arguments reset the chain.
    const other = await server(frame('tools/call', { name: 'history_list', arguments: { limit: 1 } }))
    expect(resultText(other)).toBe('same result')
  })

  it('rejects unknown tools, unknown methods and garbage', async () => {
    expect((await handle(frame('tools/call', { name: 'rm_rf' })))?.error?.code).toBe(-32602)
    expect((await handle(frame('resources/list')))?.error?.code).toBe(-32601)
    expect((await handle('{oops'))?.error?.code).toBe(-32700)
  })
})
