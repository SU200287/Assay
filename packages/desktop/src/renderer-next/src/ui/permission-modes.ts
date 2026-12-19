import type { ChatPermissionMode } from '@antumi/protocol'

// 输入框下方只放这四档；规划 / 自动等仍留在经典设置与 /plan 命令里。
export const COMPOSER_PERMISSION_MODES = ['readOnly', 'ask', 'acceptEdits', 'bypass'] as const
export type ComposerPermissionMode = (typeof COMPOSER_PERMISSION_MODES)[number]

export type ComposerPermissionOption = {
  readonly value: ComposerPermissionMode
  readonly label: string
  readonly description: string
}

export const COMPOSER_PERMISSION_OPTIONS: readonly ComposerPermissionOption[] = [
  { value: 'readOnly', label: '只读', description: '只读沙箱，不修改文件' },
  { value: 'ask', label: '每次确认', description: '执行操作前都询问你' },
  { value: 'acceptEdits', label: '自动接受编辑', description: '文件编辑直接执行，其他操作仍确认' },
  { value: 'bypass', label: '全部放行', description: '不询问、不设沙箱限制' }
]

export function isComposerPermission(value: string): value is ComposerPermissionMode {
  return COMPOSER_PERMISSION_MODES.some((mode) => mode === value)
}

export function composerPermissionLabel(value: string | null | undefined): string | null {
  if (!value) return null
  return COMPOSER_PERMISSION_OPTIONS.find((option) => option.value === value)?.label ?? null
}

/** 当前选择器里可用的四档；不支持的选项保留但禁用，并带上原因，避免菜单忽多忽少。 */
export function composerPermissionChoices(offered: readonly string[]): Array<{
  value: ComposerPermissionMode
  label: string
  description: string
  disabled?: boolean
  reason?: string
}> {
  return COMPOSER_PERMISSION_OPTIONS.map((option) => {
    const available = offered.includes(option.value)
    return available
      ? { ...option }
      : { ...option, disabled: true, reason: `当前 Agent 不支持「${option.label}」` }
  })
}

export type PermissionChoiceLike = {
  value: string
  label: string
  description: string
  disabled?: boolean
  reason?: string
}

// 当前会话处于规划 / 自动等不在四档内的模式时，触发按钮仍显示真实模式名。
export function currentPermissionText(
  value: string | null,
  descriptorLabel: string | undefined
): string {
  if (!value) return '权限'
  return composerPermissionLabel(value) ?? descriptorLabel ?? value
}

export function isPermissionMode(value: string): value is ChatPermissionMode {
  return ['ask', 'acceptEdits', 'plan', 'auto', 'readOnly', 'bypass'].includes(value)
}
