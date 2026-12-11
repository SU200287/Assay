import { describe, expect, it } from 'vitest'
import { RpcError, type ComputerActionResult, type ComputerSnapshotResult, type RpcConnection, type RpcMethod, type RpcParams } from '@antumi/protocol'
import { createMcpHandler } from './mcp-server'
import { COMPUTER_ARGUMENTS, computerToolsOverCore } from './mcp-computer-tools'

const frame = (method: string, params?: unknown) => JSON.stringify({ jsonrpc: '2.0', id: 1, method, params })

function snapshot(treeText = '0 document "编辑器"\n1 edit "编辑器"\n2 button "保存"'): ComputerSnapshotResult {
  return {
    snapshot: {
      id: 's1',
      app: { name: 'notepad', bundleId: 'notepad', pid: 42 },
      window: { id: 7, index: 0, title: '未命名 - 记事本', x: 0, y: 0, width: 800, height: 600, isMinimized: false, isOffscreen: false, screenIndex: 0 },
      coordinateSpace: 'window',
      treeText,
      elementCount: 3,
      elements: [
        { index: 0, role: 'document', name: '编辑器', value: null, automationId: null, controlType: 'DocumentControl', className: null, isDisabled: false, isSelected: false, frame: null, actions: [] },
        { index: 1, role: 'edit', name: '编辑器', value: '', automationId: '15', controlType: 'EditControl', className: 'Edit', isDisabled: false, isSelected: false, frame: null, actions: [] },
        { index: 2, role: 'button', name: '保存', value: null, automationId: '1', controlType: 'ButtonControl', className: 'Button', isDisabled: false, isSelected: false, frame: null, actions: ['Invoke'] }
      ],
      focusedElementId: 1,
      disabledElementIndexes: []
    },
    screenshot: { data: 'AAAA', format: 'png', width: 16, height: 9, scale: 1 },
    screenshotStatus: { state: 'captured' }
  }
}

describe('computer MCP tools', () => {
  const calls: Array<{ method: RpcMethod; params: unknown }> = []
  let response = snapshot()
  let failure: RpcError | null = null

  const rpc = {
    call: async (method: RpcMethod, params: RpcParams<RpcMethod>) => {
      calls.push({ method, params })
      if (failure) throw failure
      if (method === 'computer.apps') return { apps: [{ name: 'notepad', bundleId: 'notepad', pid: 42 }] }
      if (method === 'computer.windows') return { app: { name: 'notepad', bundleId: 'notepad', pid: 42 }, windows: response.snapshot.window ? [response.snapshot.window] : [] }
      if (method === 'computer.launch') return { app: { name: 'notepad', bundleId: 'notepad', pid: 42 }, launched: true, delivery: 'background' }
      if (method === 'computer.snapshot') return response
      if (method === 'computer.action') {
        return { ...response, action: { path: 'accessibility', actionName: 'Invoke', fallbackReason: null, delivery: 'background' } } satisfies ComputerActionResult
      }
      return {}
    }
  }
  const withCore = <T>(work: (connection: RpcConnection) => Promise<T>) => work(rpc as unknown as RpcConnection)
  const tools = computerToolsOverCore(withCore)

  // 每个用例都从同一份假界面开始，避免上一条动作改动影响下一条。
  const reset = () => {
    calls.length = 0
    response = snapshot()
    failure = null
  }

  it('lists apps and windows, and returns a snapshot with its screenshot', async () => {
    reset()
    expect((await tools.call('list_apps', {})).text).toContain('notepad')
    expect((await tools.call('list_windows', { app: 'notepad' })).text).toContain('窗口 id 7')
    const got = await tools.call('snapshot', { app: 'notepad' })
    expect(got.text).toContain('button "保存"')
    expect(got.image).toEqual({ data: 'AAAA', mimeType: 'image/png' })
    expect(calls.at(-1)).toMatchObject({ method: 'computer.snapshot', params: { app: 'notepad' } })
  })

  it('sends element actions without a screenshot and keeps the element index', async () => {
    reset()
    const clicked = await tools.call('click', { app: 'notepad', elementIndex: 2 })
    expect(clicked.text).toContain('元素 2')
    expect(calls.at(-1)).toMatchObject({
      method: 'computer.action',
      params: { app: 'notepad', action: { kind: 'click', elementIndex: 2 }, noScreenshot: true }
    })
    await tools.call('set_value', { app: 'notepad', elementIndex: 1, value: '新内容' })
    expect(calls.at(-1)).toMatchObject({ method: 'computer.action', params: { action: { kind: 'setValue', elementIndex: 1, value: '新内容' } } })
    await tools.call('hotkey', { app: 'notepad', key: 'Ctrl+s', restoreWindow: true })
    expect(calls.at(-1)).toMatchObject({ method: 'computer.action', params: { action: { kind: 'hotkey', key: 'Ctrl+s' }, restoreWindow: true } })
  })

  it('waits for text, for enabled controls, and for a window title, then times out readably', async () => {
    reset()
    expect((await tools.call('wait', { app: 'notepad', text: '保存', timeout: 500 })).text).toContain('出现“保存”')
    expect((await tools.call('wait', { app: 'notepad', enabled: '保存', timeout: 500 })).text).toContain('可用')
    expect((await tools.call('wait', { app: 'notepad', windowTitle: '记事本', timeout: 500 })).text).toContain('窗口标题')
    const timedOut = await tools.call('wait', { app: 'notepad', text: '永远不出现的文字', timeout: 5 })
    expect(timedOut.isError).toBe(true)
    expect(timedOut.text).toContain('等待超时')
  })

  it('tells the model to snapshot again when an element index is stale', async () => {
    reset()
    failure = new RpcError('stale', -32000, 'element_not_found')
    const failed = await tools.call('click', { app: 'notepad', elementIndex: 9 })
    expect(failed.isError).toBe(true)
    expect(failed.text).toContain('重新 computer_snapshot')
  })

  it('lists every required tool in a normal conversation', async () => {
    const handler = createMcpHandler({ preview: async () => {}, computer: tools })
    const listed = (await handler(frame('tools/list')))?.result as { tools: { name: string }[] }
    expect(listed.tools.map((tool) => tool.name)).toEqual([
      'show_preview',
      'computer_list_apps',
      'computer_list_windows',
      'computer_launch_app',
      'computer_snapshot',
      'computer_click',
      'computer_secondary_action',
      'computer_scroll',
      'computer_drag',
      'computer_type',
      'computer_key',
      'computer_hotkey',
      'computer_paste',
      'computer_set_value',
      'computer_wait'
    ])
  })

  it('keeps only observation tools in a read-only conversation', async () => {
    const handler = createMcpHandler({ preview: async () => {}, planOnly: true, computer: tools })
    const listed = (await handler(frame('tools/list')))?.result as { tools: { name: string }[] }
    expect(listed.tools.map((tool) => tool.name)).toEqual([
      'show_preview',
      'computer_list_apps',
      'computer_list_windows',
      'computer_snapshot',
      'computer_wait'
    ])
    expect((await handler(frame('tools/call', { name: 'computer_click', arguments: { app: 'notepad', elementIndex: 2 } })))?.error?.code).toBe(-32602)
  })

  it('checks the arguments before asking core', () => {
    expect(COMPUTER_ARGUMENTS.click.safeParse({ app: 'x', elementIndex: 1 }).success).toBe(true)
    expect(COMPUTER_ARGUMENTS.click.safeParse({ app: 'x', elementIndex: 1, x: 1, y: 2 }).success).toBe(false)
    expect(COMPUTER_ARGUMENTS.click.safeParse({ app: 'x', x: 1 }).success).toBe(false)
    expect(COMPUTER_ARGUMENTS.drag.safeParse({ app: 'x', fromElementIndex: 1 }).success).toBe(false)
    expect(COMPUTER_ARGUMENTS.wait.safeParse({ app: 'x' }).success).toBe(false)
    expect(COMPUTER_ARGUMENTS.wait.safeParse({ app: 'x', text: 'a', enabled: 'b' }).success).toBe(false)
    expect(COMPUTER_ARGUMENTS.snapshot.safeParse({ app: 'x', windowId: 1, windowIndex: 0 }).success).toBe(false)
  })
})
