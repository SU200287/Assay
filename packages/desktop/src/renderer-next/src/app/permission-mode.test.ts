import { describe, expect, it } from 'vitest'
import { CHAT_PERMISSION_MODES } from '@antumi/protocol'
import {
  PERMISSION_LABEL,
  PERMISSION_SELECT_OPTIONS,
  permissionModeFromValue
} from './permission-mode'

describe('permission mode selection', () => {
  it('maps the follow-default choice and unknown values back to null', () => {
    expect(permissionModeFromValue('')).toBeNull()
    expect(permissionModeFromValue('not-a-mode')).toBeNull()
  })

  it('keeps every mode the protocol offers', () => {
    for (const mode of CHAT_PERMISSION_MODES) {
      expect(permissionModeFromValue(mode)).toBe(mode)
    }
  })

  it('offers follow-default before every mode, each with a label and description', () => {
    expect(PERMISSION_SELECT_OPTIONS).toHaveLength(CHAT_PERMISSION_MODES.length + 1)
    expect(PERMISSION_SELECT_OPTIONS[0]).toMatchObject({ value: '', label: '跟随 Agent 默认' })
    for (const option of PERMISSION_SELECT_OPTIONS) {
      expect(option.label.trim()).not.toBe('')
      expect(option.description.trim()).not.toBe('')
    }
    for (const mode of CHAT_PERMISSION_MODES) {
      expect(
        PERMISSION_SELECT_OPTIONS.some(
          (option) => option.value === mode && option.label === PERMISSION_LABEL[mode]
        )
      ).toBe(true)
    }
  })
})
