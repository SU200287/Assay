import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  EMPTY_KEYBINDING_SETTINGS,
  KEYBINDING_ACTIONS,
  KEYBINDING_GROUPS,
  KEYBINDINGS,
  KEYBINDING_PLATFORMS,
  KEYBINDING_STORAGE_KEY,
  bindingFromEvent,
  bindingsFor,
  formatKeybinding,
  isKeybindingBinding,
  isReservedKeybinding,
  keybindingConflict,
  keybindingLabel,
  keybindingScopesOverlap,
  matchesKeybinding,
  parseKeybindingSettings,
  readKeybindingSettings,
  resetKeybindingOverrides,
  sameKeybinding,
  withKeybindingOverride,
  writeKeybindingSettings,
  type KeybindingBinding,
  type KeybindingInput,
  type KeybindingPlatform,
  type KeybindingSettings
} from './keybindings'

const empty = (): KeybindingSettings => ({ version: 1 })

const input = (
  binding: KeybindingBinding,
  patch: Partial<KeybindingInput> = {}
): KeybindingInput => ({
  key: binding.key,
  ctrlKey: binding.ctrl,
  metaKey: binding.meta,
  altKey: binding.alt,
  shiftKey: binding.shift,
  ...patch
})

const customF6: KeybindingBinding = {
  key: 'F6',
  ctrl: false,
  meta: false,
  alt: false,
  shift: false
}

const plain = (key: string): KeybindingBinding => ({
  key,
  ctrl: false,
  meta: false,
  alt: false,
  shift: false
})

const primary = (
  key: string,
  platform: KeybindingPlatform,
  shift = false
): KeybindingBinding => ({
  key,
  ctrl: platform !== 'darwin',
  meta: platform === 'darwin',
  alt: false,
  shift
})

// Node 没有浏览器存储；只补快捷键存储用到的最小接口。
function storageStub(): Storage {
  const values = new Map<string, string>()
  return {
    get length() {
      return values.size
    },
    clear: () => values.clear(),
    getItem: (key) => values.get(key) ?? null,
    key: (index) => [...values.keys()][index] ?? null,
    removeItem: (key) => {
      values.delete(key)
    },
    setItem: (key, value) => {
      values.set(key, value)
    }
  }
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe.each(KEYBINDING_PLATFORMS)('keybinding defaults on %s', (platform) => {
  it('keeps every default usable and free of conflicts', () => {
    for (const action of KEYBINDING_ACTIONS) {
      const bindings = bindingsFor(empty(), platform, action)
      expect(bindings.length, action).toBeGreaterThan(0)
      for (const binding of bindings) {
        expect(keybindingConflict(empty(), platform, action, [binding]), action).toBeNull()
        expect(matchesKeybinding(action, input(binding), empty(), platform), action).toBe(true)
        expect(matchesKeybinding(action, input(binding, { isComposing: true }), empty(), platform), action).toBe(false)
        expect(matchesKeybinding(action, input(binding, { keyCode: 229 }), empty(), platform), action).toBe(false)
        expect(matchesKeybinding(action, input(binding, { defaultPrevented: true }), empty(), platform), action).toBe(false)
      }
    }
  })

  it('renders mod as ⌘ on macOS and Ctrl elsewhere', () => {
    expect(keybindingLabel(empty(), platform, 'command-palette')).toBe(
      platform === 'darwin' ? '⌘K / ⌘J' : 'Ctrl+K / Ctrl+J'
    )
    expect(keybindingLabel(empty(), platform, 'send-message')).toBe('Enter')
    expect(keybindingLabel(empty(), platform, 'find-in-diff')).toBe(
      platform === 'darwin' ? '⌘F' : 'Ctrl+F'
    )
    expect(keybindingLabel(empty(), platform, 'save-file')).toBe(
      platform === 'darwin' ? '⌘S' : 'Ctrl+S'
    )
    expect(keybindingLabel(empty(), platform, 'submit-form')).toBe(
      platform === 'darwin' ? '⌘Enter' : 'Ctrl+Enter'
    )
    expect(formatKeybinding(primary('Enter', platform), platform)).toBe(
      platform === 'darwin' ? '⌘Enter' : 'Ctrl+Enter'
    )
  })

  it('lists every action once in the settings groups', () => {
    const grouped = KEYBINDING_GROUPS.flatMap((group) => group.actions)
    expect(grouped).toHaveLength(KEYBINDING_ACTIONS.length)
    expect([...grouped].sort()).toEqual([...KEYBINDING_ACTIONS].sort())
  })
})

describe('matching and overrides', () => {
  it('replaces every alias with a custom binding, disables, then restores the defaults', () => {
    const custom = withKeybindingOverride(
      empty(),
      'win32',
      'command-palette',
      customF6
    )
    expect(bindingsFor(custom, 'win32', 'command-palette')).toEqual([customF6])
    expect(matchesKeybinding('command-palette', input(customF6), custom, 'win32')).toBe(true)
    for (const old of KEYBINDINGS['command-palette'].defaults('win32')) {
      expect(matchesKeybinding('command-palette', input(old), custom, 'win32')).toBe(false)
    }

    const disabled = withKeybindingOverride(
      custom,
      'win32',
      'command-palette',
      null
    )
    expect(bindingsFor(disabled, 'win32', 'command-palette')).toEqual([])
    expect(matchesKeybinding('command-palette', input(customF6), disabled, 'win32')).toBe(false)

    const restored = withKeybindingOverride(
      disabled,
      'win32',
      'command-palette',
      undefined
    )
    expect(bindingsFor(restored, 'win32', 'command-palette')).toEqual(
      KEYBINDINGS['command-palette'].defaults('win32')
    )
  })

  it('keeps overrides apart per platform and resets only the current one', () => {
    const custom = withKeybindingOverride(empty(), 'win32', 'new-chat', customF6)
    expect(bindingsFor(custom, 'win32', 'new-chat')).toEqual([customF6])
    expect(bindingsFor(custom, 'linux', 'new-chat')).toEqual(
      KEYBINDINGS['new-chat'].defaults('linux')
    )

    const reset = resetKeybindingOverrides(custom, 'win32')
    expect(reset.win32).toBeUndefined()
    expect(bindingsFor(reset, 'win32', 'new-chat')).toEqual(
      KEYBINDINGS['new-chat'].defaults('win32')
    )
  })

  it('uses exact modifiers for send, alternate send and steering the queue', () => {
    const settings = empty()
    const alternate = KEYBINDINGS['send-alternate'].defaults('darwin')[0]!
    expect(matchesKeybinding('send-message', input(alternate), settings, 'darwin')).toBe(false)
    expect(
      matchesKeybinding('send-alternate', input(alternate, { shiftKey: true }), settings, 'darwin')
    ).toBe(false)
    expect(
      matchesKeybinding('steer-queued', input(alternate, { shiftKey: true }), settings, 'darwin')
    ).toBe(true)
  })

  it('ignores IME, AltGraph and already handled events', () => {
    const binding = KEYBINDINGS['new-chat'].defaults('win32')[0]!
    expect(
      matchesKeybinding(
        'new-chat',
        { ...input(binding), getModifierState: (key) => key === 'AltGraph' },
        empty(),
        'win32'
      )
    ).toBe(false)
  })

  it('normalizes the physical backquote on every layout', () => {
    for (const key of ['~', '`', '²']) {
      const binding = bindingFromEvent({
        key,
        code: 'Backquote',
        ctrlKey: true,
        metaKey: false,
        altKey: false,
        shiftKey: false
      })
      expect(binding?.key).toBe('Backquote')
    }
  })
})

describe('conflicts and reserved keys', () => {
  it('reports only actions whose scopes can fire together', () => {
    const enter = plain('Enter')
    expect(keybindingConflict(empty(), 'win32', 'send-message', [enter])).toBeNull()
    expect(keybindingConflict(empty(), 'win32', 'send-alternate', [enter])).toBe(
      'send-message'
    )

    const find = primary('f', 'win32')
    expect(keybindingConflict(empty(), 'win32', 'send-message', [find])).toBe(
      'find-in-chat'
    )
    expect(keybindingConflict(empty(), 'win32', 'new-chat', [find])).toBe(
      'find-in-chat'
    )
  })

  it('does not fire a saved binding that would collide with another action', () => {
    const find = primary('f', 'win32')
    const settings = withKeybindingOverride(
      empty(),
      'win32',
      'send-message',
      find
    )
    expect(matchesKeybinding('send-message', input(find), settings, 'win32')).toBe(false)
  })

  it('reserves native editing keys while accepting contextual defaults', () => {
    for (const platform of ['darwin', 'win32'] as const) {
      const mod = platform === 'darwin' ? { meta: true, ctrl: false } : { meta: false, ctrl: true }
      for (const key of ['c', 'v', 'x', 'z', 'a', 'w', 'q']) {
        expect(
          isReservedKeybinding('new-chat', { key, ...mod, alt: false, shift: false }, platform),
          key
        ).toBe(true)
      }
      expect(isReservedKeybinding('new-chat', plain('j'), platform)).toBe(true)
      expect(isReservedKeybinding('new-chat', plain('F6'), platform)).toBe(false)
      expect(isReservedKeybinding('send-message', plain('Enter'), platform)).toBe(false)
      expect(isReservedKeybinding('open-settings', primary(',', platform), platform)).toBe(false)
    }
  })
})

describe('contextual panel bindings', () => {
  it('keeps diff find and file save independent from chat and composer', () => {
    for (const platform of KEYBINDING_PLATFORMS) {
      const find = primary('f', platform)
      expect(matchesKeybinding('find-in-diff', input(find), empty(), platform)).toBe(true)
      expect(matchesKeybinding('find-in-chat', input(find), empty(), platform)).toBe(true)
      expect(keybindingConflict(empty(), platform, 'find-in-diff', [find])).toBeNull()

      const save = primary('s', platform)
      expect(matchesKeybinding('save-file', input(save), empty(), platform)).toBe(true)
      expect(keybindingConflict(empty(), platform, 'save-file', [save])).toBeNull()
      expect(isReservedKeybinding('save-file', save, platform)).toBe(false)
    }
  })

  it('shares the submit combo with alternate send only where the composer is hidden', () => {
    for (const platform of KEYBINDING_PLATFORMS) {
      const enter = primary('Enter', platform)
      expect(matchesKeybinding('submit-form', input(enter), empty(), platform)).toBe(true)
      expect(matchesKeybinding('send-alternate', input(enter), empty(), platform)).toBe(true)
      expect(keybindingConflict(empty(), platform, 'submit-form', [enter])).toBeNull()
      expect(keybindingConflict(empty(), platform, 'send-alternate', [enter])).toBeNull()
    }
  })

  it('leaves plain Enter to typing and form navigation', () => {
    for (const platform of KEYBINDING_PLATFORMS) {
      // send-message 的默认值仍是普通 Enter；submit-form 只接受配置里的修饰键组合。
      expect(matchesKeybinding('send-message', input(plain('Enter')), empty(), platform)).toBe(true)
      expect(matchesKeybinding('submit-form', input(plain('Enter')), empty(), platform)).toBe(false)
    }
  })

  it('only reports conflicts between scopes that can be active together', () => {
    expect(keybindingScopesOverlap('form', 'content')).toBe(true)
    expect(keybindingScopesOverlap('form', 'composer')).toBe(false)
    expect(keybindingScopesOverlap('diff', 'content')).toBe(false)
    expect(keybindingScopesOverlap('diff', 'file')).toBe(false)
    expect(keybindingScopesOverlap('app', 'file')).toBe(true)

    const find = primary('f', 'win32')
    expect(keybindingConflict(empty(), 'win32', 'submit-form', [find])).toBe('find-in-chat')
    expect(keybindingConflict(empty(), 'win32', 'find-in-diff', [find])).toBeNull()
  })
})

describe('storage parsing', () => {
  it('keeps valid overrides and drops unknown actions and malformed entries', () => {
    const parsed = parseKeybindingSettings(
      JSON.stringify({
        version: 1,
        win32: {
          'new-chat': customF6,
          'command-palette': null,
          'removed-action': customF6,
          'open-settings': { key: 'not-a-key' }
        },
        linux: 'bad'
      })
    )
    expect(bindingsFor(parsed, 'win32', 'new-chat')).toEqual([customF6])
    expect(bindingsFor(parsed, 'win32', 'command-palette')).toEqual([])
    expect(bindingsFor(parsed, 'win32', 'open-settings')).toEqual(
      KEYBINDINGS['open-settings'].defaults('win32')
    )
    expect(parsed.linux).toEqual({})
  })

  it('treats malformed JSON and unknown versions as no customization', () => {
    expect(parseKeybindingSettings('{not json')).toEqual(EMPTY_KEYBINDING_SETTINGS)
    expect(parseKeybindingSettings({ version: 2, win32: {} })).toEqual(
      EMPTY_KEYBINDING_SETTINGS
    )
    expect(parseKeybindingSettings(null)).toEqual(EMPTY_KEYBINDING_SETTINGS)
  })

  it('persists and restores settings when storage is available', () => {
    vi.stubGlobal('localStorage', storageStub())
    const settings = withKeybindingOverride(
      empty(),
      'win32',
      'new-chat',
      customF6
    )
    expect(writeKeybindingSettings(settings)).toBe(true)
    expect(localStorage.getItem(KEYBINDING_STORAGE_KEY)).not.toBeNull()
    expect(readKeybindingSettings()).toEqual(settings)
  })

  it('reports a failed write instead of pretending it saved', () => {
    vi.stubGlobal('localStorage', {
      ...storageStub(),
      setItem: () => {
        throw new Error('storage disabled')
      }
    })
    expect(writeKeybindingSettings(empty())).toBe(false)
  })
})

describe('binding primitives', () => {
  it('compares modifiers and keys exactly', () => {
    expect(sameKeybinding(plain('Enter'), plain('Enter'))).toBe(true)
    expect(sameKeybinding(plain('Enter'), primary('Enter', 'win32'))).toBe(false)
    expect(
      isKeybindingBinding({ key: 'F6', ctrl: false, meta: false, alt: false, shift: false })
    ).toBe(true)
    expect(isKeybindingBinding({ key: 'no', ctrl: false, meta: false, alt: false, shift: false })).toBe(
      false
    )
    expect(isKeybindingBinding({ key: 'F6', ctrl: false })).toBe(false)
  })
})
