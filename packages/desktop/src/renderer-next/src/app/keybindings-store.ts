import { create } from 'zustand'
import {
  KEYBINDING_PLATFORM,
  keybindingLabel,
  matchesKeybinding,
  readKeybindingSettings,
  resetKeybindingOverrides,
  withKeybindingOverride,
  writeKeybindingSettings,
  type KeybindingAction,
  type KeybindingBinding,
  type KeybindingInput,
  type KeybindingPlatform,
  type KeybindingSettings
} from './keybindings'

type KeybindingStore = {
  settings: KeybindingSettings
  setSettings: (settings: KeybindingSettings) => boolean
  setOverride: (
    action: KeybindingAction,
    binding: KeybindingBinding | null | undefined
  ) => boolean
  resetAll: () => boolean
}

// 所有处理器和设置页共用同一份内存状态；写回 localStorage 成功后才更新，
// 存储被禁用时设置页能立刻显示失败，而不是界面显示已保存。
export const useKeybindings = create<KeybindingStore>((set, get) => ({
  settings: readKeybindingSettings(),
  setSettings: (settings) => {
    if (!writeKeybindingSettings(settings)) return false
    set({ settings })
    return true
  },
  setOverride: (action, binding) =>
    get().setSettings(
      withKeybindingOverride(
        get().settings,
        KEYBINDING_PLATFORM,
        action,
        binding
      )
    ),
  resetAll: () =>
    get().setSettings(
      resetKeybindingOverrides(get().settings, KEYBINDING_PLATFORM)
    )
}))

// 处理器在事件发生时读取最新覆盖值，避免闭包留着旧键位。
export function matchesKeybindingAction(
  action: KeybindingAction,
  input: KeybindingInput
): boolean {
  return matchesKeybinding(
    action,
    input,
    useKeybindings.getState().settings,
    KEYBINDING_PLATFORM
  )
}

// 设置页和发送提示要跟随覆盖值重新渲染。
export function useKeybindingLabel(action: KeybindingAction): string {
  const settings = useKeybindings((state) => state.settings)
  return keybindingLabel(settings, KEYBINDING_PLATFORM, action)
}

export function keybindingPlatform(): KeybindingPlatform {
  return KEYBINDING_PLATFORM
}
