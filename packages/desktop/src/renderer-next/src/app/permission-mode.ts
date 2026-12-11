import { CHAT_PERMISSION_MODES, type ChatPermissionMode } from '@antumi/protocol'

// 权限模式在设置页与首次引导里共用同一套中文文案，避免两处标签逐渐不一致。
export const PERMISSION_LABEL: Record<ChatPermissionMode, string> = {
  ask: '每次确认',
  acceptEdits: '自动接受编辑',
  plan: '规划',
  auto: '自动',
  readOnly: '只读',
  bypass: '全部放行'
}

// 设置页下拉里每个模式的一句话说明：说清它实际会做什么，不重复模式名。
export const PERMISSION_DESCRIPTION: Record<ChatPermissionMode, string> = {
  ask: '每次执行操作前都询问你',
  acceptEdits: '文件编辑直接执行，其他操作仍确认',
  plan: '只读取和规划，不改文件',
  auto: '由 Agent 自行判断',
  readOnly: '只读沙箱，不写入',
  bypass: '不询问、不设沙箱'
}

export type PermissionSelectOption = {
  readonly value: '' | ChatPermissionMode
  readonly label: string
  readonly description: string
}

// 空字符串表示「跟随 Agent 默认」；业务层负责把它解析回 null，而不是当成未知模式。
export const PERMISSION_SELECT_OPTIONS: readonly PermissionSelectOption[] = [
  { value: '', label: '跟随 Agent 默认', description: '使用各 Agent 自己的默认模式' },
  ...CHAT_PERMISSION_MODES.map((mode) => ({
    value: mode,
    label: PERMISSION_LABEL[mode],
    description: PERMISSION_DESCRIPTION[mode]
  }))
]

export function permissionModeFromValue(value: string): ChatPermissionMode | null {
  return CHAT_PERMISSION_MODES.find((mode) => mode === value) ?? null
}
