import type { ChatDiff } from '@antumi/protocol'

// 改动列表共用的变更类型：工具 diff、工作区快照和证据里的取值一致。
export type ChangeKind = ChatDiff['change']

// 与 IDE 改动列表一致的单字母标记和中文说明；颜色之外再给一个可读提示。
export const CHANGE_LETTER: Record<ChangeKind, string> = {
  add: 'A',
  update: 'M',
  delete: 'D'
}

export const CHANGE_LABEL: Record<ChangeKind, string> = {
  add: '新增',
  update: '修改',
  delete: '删除'
}
