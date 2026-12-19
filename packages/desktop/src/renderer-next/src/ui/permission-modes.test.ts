import { describe, expect, it } from 'vitest'
import {
  COMPOSER_PERMISSION_OPTIONS,
  composerPermissionChoices,
  composerPermissionLabel,
  currentPermissionText,
  isComposerPermission
} from './permission-modes'

describe('composer permission modes', () => {
  it('offers exactly the four requested modes in order', () => {
    expect(COMPOSER_PERMISSION_OPTIONS.map((option) => option.label)).toEqual([
      '只读',
      '每次确认',
      '自动接受编辑',
      '全部放行'
    ])
    expect(COMPOSER_PERMISSION_OPTIONS.map((option) => option.value)).toEqual([
      'readOnly',
      'ask',
      'acceptEdits',
      'bypass'
    ])
  })

  it('keeps unsupported modes visible but disabled with a reason', () => {
    const choices = composerPermissionChoices(['ask', 'acceptEdits', 'bypass'])
    expect(choices.find((choice) => choice.value === 'readOnly')).toMatchObject({
      disabled: true,
      reason: '当前 Agent 不支持「只读」'
    })
    expect(choices.find((choice) => choice.value === 'ask')).not.toHaveProperty('disabled')
  })

  it('formats current mode text and validates composer modes', () => {
    expect(composerPermissionLabel('bypass')).toBe('全部放行')
    expect(composerPermissionLabel('plan')).toBeNull()
    expect(currentPermissionText('plan', '规划')).toBe('规划')
    expect(currentPermissionText('ask', undefined)).toBe('每次确认')
    expect(isComposerPermission('readOnly')).toBe(true)
    expect(isComposerPermission('plan')).toBe(false)
  })
})
