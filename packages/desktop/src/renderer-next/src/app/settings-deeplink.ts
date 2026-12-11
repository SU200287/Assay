import { isCategoryId, type CategoryId } from './settings-search'

// SettingsHost 只负责打开设置；具体跳到哪个分类/哪一行通过事件与一次性的 localStorage 提示传递。
// 先写存储再派发事件：设置页已经打开时直接响应事件，尚未挂载时在挂载后读取并消费。
export const OPEN_SETTINGS_EVENT = 'assay:open-settings'
export const SETTINGS_TARGET_EVENT = 'assay:settings-target'
const SETTINGS_TARGET_KEY = 'assay.settingsTarget'

export type SettingsDeepLink = {
  readonly section: CategoryId
  readonly anchor?: string
}

export function parseSettingsDeepLink(value: unknown): SettingsDeepLink | null {
  if (typeof value !== 'object' || value === null) return null
  const section = Reflect.get(value, 'section')
  if (typeof section !== 'string' || !isCategoryId(section)) return null
  const anchor = Reflect.get(value, 'anchor')
  return {
    section,
    ...(typeof anchor === 'string' && anchor.trim() ? { anchor: anchor.trim() } : {})
  }
}

export function openSettingsAt(target: SettingsDeepLink): void {
  try {
    localStorage.setItem(SETTINGS_TARGET_KEY, JSON.stringify(target))
  } catch {
    // 存储被禁用时仍可以打开设置，只是无法跨挂载保留目标位置。
  }
  window.dispatchEvent(new Event(OPEN_SETTINGS_EVENT))
  window.dispatchEvent(new CustomEvent(SETTINGS_TARGET_EVENT, { detail: target }))
}

// 设置页挂载时读取一次并删除，避免下次打开设置还跳到旧位置。
export function consumePendingSettingsDeepLink(): SettingsDeepLink | null {
  try {
    const raw = localStorage.getItem(SETTINGS_TARGET_KEY)
    if (!raw) return null
    localStorage.removeItem(SETTINGS_TARGET_KEY)
    return parseSettingsDeepLink(JSON.parse(raw))
  } catch {
    return null
  }
}
