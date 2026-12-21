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
    expect(got.text).toContain('快照 id：s1')
    expect(got.text).toContain('截图 16×9')
    expect(got.text).toContain('坐标默认按截图像素')
    expect(got.image).toEqual({ data: 'AAAA', mimeType: 'image/png' })
    expect(calls.at(-1)).toMatchObject({ method: 'computer.snapshot', params: { app: 'notepad' } })
  })

  it('sends element actions without a screenshot and keeps the element index', async () => {
    reset()
    const clicked = await tools.call('click', { app: 'notepad', elementIndex: 2, snapshotId: 's1' })
    expect(clicked.text).toContain('元素 2')
    expect(calls.at(-1)).toMatchObject({
      method: 'computer.action',
      params: { app: 'notepad', snapshotId: 's1', observe: 'none', action: { kind: 'click', elementIndex: 2 }, noScreenshot: true }
    })
    await tools.call('set_value', { app: 'notepad', elementIndex: 1, value: '新内容', snapshotId: 's1' })
    expect(calls.at(-1)).toMatchObject({
      method: 'computer.action',
      params: { snapshotId: 's1', observe: 'none', action: { kind: 'setValue', elementIndex: 1, value: '新内容' } }
    })
    await tools.call('hotkey', { app: 'notepad', key: 'Ctrl+s', restoreWindow: true })
    expect(calls.at(-1)).toMatchObject({
      method: 'computer.action',
      params: { observe: 'none', action: { kind: 'hotkey', key: 'Ctrl+s' }, restoreWindow: true }
    })
  })

  it('passes coordinate spaces and asks for a snapshot only when requested', async () => {
    reset()
    await tools.call('click', { app: 'notepad', snapshotId: 's1', x: 16, y: 9, coordinateSpace: 'screenshot', observe: 'tree' })
    expect(calls.at(-1)).toMatchObject({
      method: 'computer.action',
      params: { snapshotId: 's1', observe: 'tree', noScreenshot: true, action: { kind: 'click', x: 16, y: 9, coordinateSpace: 'screenshot' } }
    })
    await tools.call('click', { app: 'notepad', snapshotId: 's1', x: 16, y: 9, observe: 'screenshot' })
    expect(calls.at(-1)).toMatchObject({ method: 'computer.action', params: { observe: 'screenshot' } })
    expect((calls.at(-1)?.params as { noScreenshot?: boolean }).noScreenshot).toBeUndefined()
  })

  it('requires a snapshot id for element actions at the MCP boundary', async () => {
    reset()
    const handler = createMcpHandler({ preview: async () => {}, computer: tools })
    const reply = await handler(frame('tools/call', { name: 'computer_click', arguments: { app: 'notepad', elementIndex: 2 } }))
    const result = reply?.result as { content: { text: string }[]; isError: boolean }
    expect(result.isError).toBe(true)
    expect(result.content[0]?.text).toContain('snapshotId')
    expect(calls).toHaveLength(0)
  })

  it('reports a dispatched action without a fresh snapshot as unverified', async () => {
    const bare = computerToolsOverCore(<T,>(work: (connection: RpcConnection) => Promise<T>) => work({
      call: async (method: RpcMethod) => {
        if (method === 'computer.action') {
          return { action: { path: 'accessibility', actionName: 'Invoke', fallbackReason: null, delivery: 'background' } } satisfies ComputerActionResult
        }
        return {}
      }
    } as unknown as RpcConnection))
    const result = await bare.call('click', { app: 'notepad', elementIndex: 2, snapshotId: 's1' })
    expect(result.text).toContain('动作已派发，未验证')
    expect(result.image).toBeUndefined()
  })

  it('lists an element’s actions from a remembered snapshot', async () => {
    reset()
    const result = await tools.call('snapshot', { app: 'notepad' })
    expect(result.text).toContain('快照 id：s1')
    const actions = await tools.call('list_actions', { snapshotId: 's1', elementIndex: 2 })
    expect(actions.text).toContain('支持的动作：Invoke')
    const missing = await tools.call('list_actions', { snapshotId: 'nope', elementIndex: 2 })
    expect(missing.isError).toBe(true)
  })

  it('passes select_text to the matching action', async () => {
    reset()
    const result = await tools.call('select_text', {
      app: 'notepad',
      snapshotId: 's1',
      elementIndex: 1,
      text: 'hello',
      selectionType: 'cursor_after'
    })
    expect(result.isError).toBeFalsy()
    expect(calls.at(-1)).toMatchObject({
      method: 'computer.action',
      params: {
        snapshotId: 's1',
        action: { kind: 'selectText', elementIndex: 1, text: 'hello', selectionType: 'cursor_after' }
      }
    })
  })

  it('runs batch steps and forwards a fresh snapshot id to later steps', async () => {
    reset()
    const result = await tools.call('batch', {
      app: 'notepad',
      steps: [
        { kind: 'snapshot', args: {} },
        { kind: 'click', args: { elementIndex: 2 } },
        { kind: 'set_value', args: { elementIndex: 1, value: 'x' } }
      ]
    })
    expect(result.isError).toBeFalsy()
    expect(result.text).toContain('第 1 步（snapshot）')
    expect(result.text).toContain('第 3 步（set_value）')
    expect(calls.map((call) => call.method)).toEqual(['computer.snapshot', 'computer.action', 'computer.action'])
    expect(calls[1]).toMatchObject({ params: { snapshotId: 's1', action: { kind: 'click', elementIndex: 2 } } })
    expect(calls[2]).toMatchObject({ params: { snapshotId: 's1', action: { kind: 'setValue', elementIndex: 1, value: 'x' } } })
  })

  it('stops a batch at the first failing step', async () => {
    reset()
    const result = await tools.call('batch', {
      app: 'notepad',
      steps: [
        { kind: 'click', args: { elementIndex: 2 } },
        { kind: 'snapshot', args: {} }
      ]
    })
    expect(result.isError).toBe(true)
    expect(result.text).toContain('第 1 步（click）参数不对')
    expect(calls).toHaveLength(0)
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
    const failed = await tools.call('click', { app: 'notepad', elementIndex: 9, snapshotId: 's1' })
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
      'computer_list_actions',
      'computer_batch',
      'computer_click',
      'computer_move',
      'computer_secondary_action',
      'computer_scroll',
      'computer_drag',
      'computer_type',
      'computer_key',
      'computer_hotkey',
      'computer_paste',
      'computer_set_value',
      'computer_select_text',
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
      'computer_list_actions',
      'computer_wait'
    ])
    expect((await handler(frame('tools/call', { name: 'computer_click', arguments: { app: 'notepad', elementIndex: 2 } })))?.error?.code).toBe(-32602)
  })

  it('checks the arguments before asking core', () => {
    expect(COMPUTER_ARGUMENTS.click.safeParse({ app: 'x', elementIndex: 1, snapshotId: 's1' }).success).toBe(true)
    expect(COMPUTER_ARGUMENTS.click.safeParse({ app: 'x', elementIndex: 1 }).success).toBe(false)
    expect(COMPUTER_ARGUMENTS.click.safeParse({ app: 'x', elementIndex: 1, snapshotId: 's1', x: 1, y: 2 }).success).toBe(false)
    expect(COMPUTER_ARGUMENTS.click.safeParse({ app: 'x', x: 1 }).success).toBe(false)
    expect(COMPUTER_ARGUMENTS.click.safeParse({ app: 'x', x: 1, y: 2 }).success).toBe(false)
    expect(COMPUTER_ARGUMENTS.click.safeParse({ app: 'x', x: 1, y: 2, snapshotId: 's1' }).success).toBe(true)
    expect(COMPUTER_ARGUMENTS.click.safeParse({ app: 'x', x: 1, y: 2, coordinateSpace: 'relative' }).success).toBe(false)
    expect(COMPUTER_ARGUMENTS.click.safeParse({ app: 'x', x: 1, y: 2, coordinateSpace: 'relative', snapshotId: 's1' }).success).toBe(true)
    expect(COMPUTER_ARGUMENTS.click.safeParse({ app: 'x', x: 1, y: 2, coordinateSpace: 'window' }).success).toBe(true)
    expect(COMPUTER_ARGUMENTS.click.safeParse({ app: 'x', x: 1, y: 2, coordinateSpace: 'screen' }).success).toBe(false)
    expect(COMPUTER_ARGUMENTS.click.safeParse({ app: 'x', elementIndex: 1, snapshotId: 's1', holdMs: 800 }).success).toBe(true)
    expect(COMPUTER_ARGUMENTS.click.safeParse({ app: 'x', elementIndex: 1, snapshotId: 's1', holdMs: -1 }).success).toBe(false)
    expect(COMPUTER_ARGUMENTS.click.safeParse({ app: 'x', elementIndex: 1, snapshotId: 's1', holdMs: 5001 }).success).toBe(false)
    expect(COMPUTER_ARGUMENTS.move.safeParse({ app: 'x', elementIndex: 1, snapshotId: 's1' }).success).toBe(true)
    expect(COMPUTER_ARGUMENTS.move.safeParse({ app: 'x', elementIndex: 1 }).success).toBe(false)
    expect(COMPUTER_ARGUMENTS.move.safeParse({ app: 'x', x: 1, y: 2, coordinateSpace: 'window' }).success).toBe(true)
    expect(COMPUTER_ARGUMENTS.move.safeParse({ app: 'x', elementIndex: 1, x: 1, y: 2 }).success).toBe(false)
    expect(COMPUTER_ARGUMENTS.scroll.safeParse({ app: 'x', x: 1, y: 2, snapshotId: 's1', deltaLinesY: -3 }).success).toBe(true)
    expect(COMPUTER_ARGUMENTS.scroll.safeParse({ app: 'x', x: 1, y: 2, snapshotId: 's1' }).success).toBe(false)
    expect(COMPUTER_ARGUMENTS.scroll.safeParse({ app: 'x', x: 1, y: 2, snapshotId: 's1', direction: 'down', deltaLinesY: 1 }).success).toBe(false)
    expect(COMPUTER_ARGUMENTS.scroll.safeParse({ app: 'x', x: 1, y: 2, snapshotId: 's1', pages: 1 }).success).toBe(false)
    expect(COMPUTER_ARGUMENTS.drag.safeParse({ app: 'x', fromX: 1, fromY: 2, toX: 3, toY: 4, coordinateSpace: 'window', mouseButton: 'right', durationMs: 400, steps: 20 }).success).toBe(true)
    expect(COMPUTER_ARGUMENTS.drag.safeParse({ app: 'x', fromX: 1, fromY: 2, toX: 3, toY: 4, coordinateSpace: 'window', durationMs: 0 }).success).toBe(false)
    expect(COMPUTER_ARGUMENTS.drag.safeParse({ app: 'x', fromX: 1, fromY: 2, toX: 3, toY: 4, coordinateSpace: 'window', steps: 241 }).success).toBe(false)
    expect(COMPUTER_ARGUMENTS.drag.safeParse({ app: 'x', fromElementIndex: 1 }).success).toBe(false)
    expect(COMPUTER_ARGUMENTS.drag.safeParse({ app: 'x', fromElementIndex: 1, toElementIndex: 2 }).success).toBe(false)
    expect(COMPUTER_ARGUMENTS.drag.safeParse({ app: 'x', fromElementIndex: 1, toElementIndex: 2, snapshotId: 's1' }).success).toBe(true)
    expect(COMPUTER_ARGUMENTS.drag.safeParse({ app: 'x', fromX: 1, fromY: 2, toX: 3, toY: 4 }).success).toBe(false)
    expect(COMPUTER_ARGUMENTS.drag.safeParse({ app: 'x', fromX: 1, fromY: 2, toX: 3, toY: 4, coordinateSpace: 'window' }).success).toBe(true)
    expect(COMPUTER_ARGUMENTS.secondary_action.safeParse({ app: 'x', elementIndex: 1, action: 'Expand' }).success).toBe(false)
    expect(COMPUTER_ARGUMENTS.secondary_action.safeParse({ app: 'x', elementIndex: 1, action: 'Expand', snapshotId: 's1' }).success).toBe(true)
    expect(COMPUTER_ARGUMENTS.wait.safeParse({ app: 'x' }).success).toBe(false)
    expect(COMPUTER_ARGUMENTS.wait.safeParse({ app: 'x', text: 'a', enabled: 'b' }).success).toBe(false)
    expect(COMPUTER_ARGUMENTS.snapshot.safeParse({ app: 'x', windowId: 1, windowIndex: 0 }).success).toBe(false)
  })
})
