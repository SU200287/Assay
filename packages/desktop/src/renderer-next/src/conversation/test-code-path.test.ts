import { describe, expect, it } from 'vitest'
import { isTestCodePath } from './test-code-path'

describe('isTestCodePath', () => {
  it('matches test directories and filenames across ecosystems', () => {
    expect(isTestCodePath('polls/tests.py')).toBe(true)
    expect(isTestCodePath('apps\\billing\\tests.py')).toBe(true)
    expect(isTestCodePath('src/__tests__/panel.tsx')).toBe(true)
    expect(isTestCodePath('cypress/e2e/login.cy.ts')).toBe(true)
    expect(isTestCodePath('src/foo.test.ts')).toBe(true)
    expect(isTestCodePath('src/foo.spec.js')).toBe(true)
    expect(isTestCodePath('handler_test.go')).toBe(true)
    expect(isTestCodePath('user_spec.rb')).toBe(true)
    expect(isTestCodePath('OrderTest.cs')).toBe(true)
    expect(isTestCodePath('snapshots/panel.snap')).toBe(true)
  })

  it('hides regression SQL under a Tests directory but keeps delivered SQL and web files', () => {
    expect(isTestCodePath('Code/Tests/Regression/20261217-WSTInventoryDetail-ProcessTime/seed.sql')).toBe(true)
    expect(isTestCodePath('Code/Tests/Regression/20261217-WSTInventoryDetail-ProcessTime/Verify_sp.sql')).toBe(true)
    expect(isTestCodePath('Scripts/2026-12-17/20261217_WSTInventoryDetailList_TimeFilter.sql')).toBe(false)
    expect(isTestCodePath('Code/Web/WSTInventoryManage/WSTInventoryDetailList.aspx')).toBe(false)
    expect(isTestCodePath('Code/Web/WSTInventoryManage/WSTInventoryDetailList.aspx.cs')).toBe(false)
  })

  it('does not treat ordinary names or production spec folders as tests', () => {
    expect(isTestCodePath('contests.py')).toBe(false)
    expect(isTestCodePath('Latest.kt')).toBe(false)
    expect(isTestCodePath('specs/detail.md')).toBe(false)
    expect(isTestCodePath('src/index.ts')).toBe(false)
  })
})
