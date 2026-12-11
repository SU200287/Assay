import { z } from 'zod'
import { RpcError, type RpcConnection } from '@antumi/protocol'
import type { ToolOutcome } from './mcp-browser-tools'

// Tools for driving Antumi's own window: a semantic snapshot and commands for the common steps,
// plus the app-level computer use (screenshot, click, drag, type, key) for everything else. They
// act on whatever the desktop shows, so they name no conversation and no browser tab.

export type DesktopToolKind =
  | 'snapshot'
  | 'screenshot'
  | 'click'
  | 'drag'
  | 'type'
  | 'key'
  | 'set_dock_width'
  | 'open_settings'
  | 'new_chat'
  | 'select_conversation'
  | 'open_dock_tab'

export type DesktopTools = {
  call(kind: DesktopToolKind, args: Record<string, unknown>): Promise<ToolOutcome>
}

const Button = z.enum(['left', 'right', 'middle'])
const DockTab = z.enum(['turn', 'trace', 'explorer', 'files', 'git', 'check', 'terminal', 'browser', 'agents', 'accept'])
const ClickArgs = z.object({ x: z.number().finite(), y: z.number().finite(), button: Button.optional() })
const DragArgs = z.object({ fromX: z.number().finite(), fromY: z.number().finite(), toX: z.number().finite(), toY: z.number().finite() })
const TypeArgs = z.object({ text: z.string().min(1).max(10_000) })
const KeyArgs = z.object({ key: z.string().min(1).max(100) })
const WidthArgs = z.object({ width: z.number().finite().min(200).max(2000) })
const SelectArgs = z.object({ conversationId: z.string().uuid() })
const TabArgs = z.object({ tab: DockTab })

// Each tool's arguments; checked before anything is asked of core, so a mistake comes back as
// text the model can act on.
export const DESKTOP_ARGUMENTS: Record<DesktopToolKind, z.ZodType<Record<string, unknown>>> = {
  snapshot: z.object({}),
  screenshot: z.object({}),
  click: ClickArgs,
  drag: DragArgs,
  type: TypeArgs,
  key: KeyArgs,
  set_dock_width: WidthArgs,
  open_settings: z.object({}),
  new_chat: z.object({}),
  select_conversation: SelectArgs,
  open_dock_tab: TabArgs
}

type ToolSpec = {
  name: string
  title: string
  description: string
  inputSchema: { type: 'object'; properties: Record<string, unknown>; required?: string[]; additionalProperties: false }
  annotations: { readOnlyHint: boolean; destructiveHint: boolean; idempotentHint: boolean; openWorldHint: boolean }
}

const readOnly = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const
const acts = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false } as const

const screenshotsNote = '坐标以最新 desktop_snapshot 或 desktop_screenshot 为准；没有最新快照/截图时不要凭记忆盲点。'

export const DESKTOP_TOOL_SPECS: ReadonlyArray<ToolSpec & { kind: DesktopToolKind }> = [
  {
    kind: 'snapshot',
    name: 'desktop_snapshot',
    title: '读取桌面窗口',
    description:
      '读取 Antumi 主窗口里当前可见的可交互元素（按钮、输入框、链接、页签等），返回带索引和坐标的文字列表。' +
      '优先用它了解界面，然后尽量用 desktop_set_dock_width、desktop_open_settings、desktop_new_chat、' +
      'desktop_select_conversation、desktop_open_dock_tab 这些语义工具操作；只有语义工具覆盖不到时才用坐标点击。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: readOnly
  },
  {
    kind: 'screenshot',
    name: 'desktop_screenshot',
    title: '截取桌面窗口',
    description: `截取 Antumi 主窗口的当前画面（JPEG）给你看。${screenshotsNote}需要确认布局、遮挡或坐标位置时先截图。`,
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: readOnly
  },
  {
    kind: 'click',
    name: 'desktop_click',
    title: '点击桌面窗口',
    description: `按坐标点击 Antumi 主窗口里的界面元素。x、y 是窗口页面内的 CSS 像素，必须来自最新的 desktop_snapshot 或 desktop_screenshot。${screenshotsNote}`,
    inputSchema: {
      type: 'object',
      properties: {
        x: { type: 'number', description: '横坐标（CSS 像素），来自最新快照或截图' },
        y: { type: 'number', description: '纵坐标（CSS 像素），来自最新快照或截图' },
        button: { type: 'string', enum: ['left', 'right', 'middle'], description: '默认左键' }
      },
      required: ['x', 'y'],
      additionalProperties: false
    },
    annotations: acts
  },
  {
    kind: 'drag',
    name: 'desktop_drag',
    title: '拖动桌面窗口',
    description: `从一组坐标拖到另一组坐标，例如拖动右栏分隔条。坐标来自最新的 desktop_snapshot 或 desktop_screenshot。${screenshotsNote}`,
    inputSchema: {
      type: 'object',
      properties: {
        fromX: { type: 'number', description: '起点横坐标' },
        fromY: { type: 'number', description: '起点纵坐标' },
        toX: { type: 'number', description: '终点横坐标' },
        toY: { type: 'number', description: '终点纵坐标' }
      },
      required: ['fromX', 'fromY', 'toX', 'toY'],
      additionalProperties: false
    },
    annotations: acts
  },
  {
    kind: 'type',
    name: 'desktop_type',
    title: '输入文字到桌面窗口',
    description: '向 Antumi 主窗口里当前获得焦点的输入框输入文字。先用 desktop_click 点中目标输入框，再用它输入。',
    inputSchema: {
      type: 'object',
      properties: { text: { type: 'string', description: '要输入的文字' } },
      required: ['text'],
      additionalProperties: false
    },
    annotations: acts
  },
  {
    kind: 'key',
    name: 'desktop_key',
    title: '在桌面窗口按键',
    description: '在 Antumi 主窗口按一个键或组合键，如 Enter、Escape、Tab、ArrowDown、Backspace、Delete、ctrl+n、ctrl+,。',
    inputSchema: {
      type: 'object',
      properties: { key: { type: 'string', description: '键名或组合键' } },
      required: ['key'],
      additionalProperties: false
    },
    annotations: acts
  },
  {
    kind: 'set_dock_width',
    name: 'desktop_set_dock_width',
    title: '设置右栏宽度',
    description: '设置 Antumi 右栏的宽度（像素），等价于拖动右栏分隔条；界面会按窗口大小收敛到合适范围。语义操作优先，不必用坐标拖拽。',
    inputSchema: {
      type: 'object',
      properties: { width: { type: 'number', minimum: 200, maximum: 2000, description: '右栏宽度（像素）' } },
      required: ['width'],
      additionalProperties: false
    },
    annotations: acts
  },
  {
    kind: 'open_settings',
    name: 'desktop_open_settings',
    title: '打开设置',
    description: '打开 Antumi 的设置面板。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: acts
  },
  {
    kind: 'new_chat',
    name: 'desktop_new_chat',
    title: '新建聊天',
    description: '打开 Antumi 的新聊天草稿页。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: acts
  },
  {
    kind: 'select_conversation',
    name: 'desktop_select_conversation',
    title: '切换会话',
    description: '按会话 id 切换到 Antumi 的某个会话。id 可以从界面快照或已有工具里取得；id 不存在时界面不会变化。',
    inputSchema: {
      type: 'object',
      properties: { conversationId: { type: 'string', description: '会话 id（UUID）' } },
      required: ['conversationId'],
      additionalProperties: false
    },
    annotations: acts
  },
  {
    kind: 'open_dock_tab',
    name: 'desktop_open_dock_tab',
    title: '打开右栏页签',
    description: '打开 Antumi 右栏的某个页签：turn、trace、explorer、files、git、check、terminal、browser、agents、accept（验收仅任务会话有）。',
    inputSchema: {
      type: 'object',
      properties: { tab: { type: 'string', enum: ['turn', 'trace', 'explorer', 'files', 'git', 'check', 'terminal', 'browser', 'agents', 'accept'] } },
      required: ['tab'],
      additionalProperties: false
    },
    annotations: acts
  }
]

// What core's refusals mean to the model, as something it can do about them.
function failureText(error: unknown): string {
  if (error instanceof RpcError && error.reason) {
    switch (error.reason) {
      case 'browser-app-closed':
        return 'Antumi 应用没有打开，桌面操作只能用应用自己的窗口。请用户打开 Antumi 应用后再试。'
      case 'browser-app-outdated':
        return `${error.message}。`
      case 'app-window-closed':
        return 'Antumi 主窗口已关闭。请用户打开应用窗口后再试。'
      case 'app-window-loading':
        return 'Antumi 主窗口正在加载，等一会儿再试。'
      case 'app-key-unknown':
      case 'app-no-input':
        return error.message
      case 'app-unavailable':
      case 'daemon-unavailable':
      case 'browser-unavailable':
      case 'browser-start-failed':
        return `桌面操作现在用不了：${error.message}`
    }
  }
  return `桌面操作失败：${error instanceof Error ? error.message : String(error)}`
}

// The tools over core's RPC, for one conversation. The desktop is the app's, not a conversation's,
// but only a conversation's agent is given these tools. 桌面操作是应用级能力，不绑定会话。
export function desktopToolsOverCore(withCore: <T>(work: (rpc: RpcConnection) => Promise<T>) => Promise<T>): DesktopTools {
  async function run(kind: DesktopToolKind, args: Record<string, unknown>, rpc: RpcConnection): Promise<ToolOutcome> {
    switch (kind) {
      case 'snapshot': {
        const snapshot = await rpc.call('desktop.snapshot', {})
        const count = snapshot.elements.length
        return { text: `${snapshot.text}\n\n共 ${count} 个可交互元素。坐标是 Antumi 窗口页面内的 CSS 像素；${screenshotsNote}` }
      }
      case 'screenshot': {
        const shot = await rpc.call('desktop.screenshot', {})
        return { text: `Antumi 主窗口的截图已附上。${screenshotsNote}`, image: { data: shot.jpeg, mimeType: 'image/jpeg' } }
      }
      case 'click': {
        const { x, y, button } = ClickArgs.parse(args)
        await rpc.call('desktop.click', { x, y, ...(button ? { button } : {}) })
        return { text: `已点击 (${x}, ${y})${button && button !== 'left' ? `（${button}）` : ''}。` }
      }
      case 'drag': {
        const { fromX, fromY, toX, toY } = DragArgs.parse(args)
        await rpc.call('desktop.drag', { fromX, fromY, toX, toY })
        return { text: `已从 (${fromX}, ${fromY}) 拖到 (${toX}, ${toY})。` }
      }
      case 'type': {
        const { text } = TypeArgs.parse(args)
        await rpc.call('desktop.type', { text })
        return { text: `已向当前获得焦点的输入框输入 ${text.length} 个字符。` }
      }
      case 'key': {
        const { key } = KeyArgs.parse(args)
        await rpc.call('desktop.key', { key })
        return { text: `已按键 ${key}。` }
      }
      case 'set_dock_width': {
        const { width } = WidthArgs.parse(args)
        await rpc.call('desktop.command', { command: 'setDockWidth', width })
        return { text: `已设置右栏宽度为 ${width} 像素（界面会按窗口大小收敛到合适范围）。` }
      }
      case 'open_settings':
        await rpc.call('desktop.command', { command: 'openSettings' })
        return { text: '已打开设置面板。' }
      case 'new_chat':
        await rpc.call('desktop.command', { command: 'newChat' })
        return { text: '已打开新聊天草稿页。' }
      case 'select_conversation': {
        const { conversationId } = SelectArgs.parse(args)
        await rpc.call('desktop.command', { command: 'selectConversation', conversationId })
        return { text: `已请求切换到会话 ${conversationId}；如果 id 不存在，界面不会变化。` }
      }
      case 'open_dock_tab': {
        const { tab } = TabArgs.parse(args)
        await rpc.call('desktop.command', { command: 'openDockTab', tab })
        return { text: `已打开右栏页签：${tab}。` }
      }
    }
  }

  return {
    call: (kind, args) => withCore((rpc) => run(kind, args, rpc)).catch((error: unknown) => ({ text: failureText(error), isError: true }))
  }
}
