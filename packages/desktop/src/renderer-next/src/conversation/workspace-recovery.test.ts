import { describe, expect, it } from 'vitest'
import { isMissingWorkspaceError } from './workspace-recovery'

describe('isMissingWorkspaceError', () => {
  it('recognizes the reasons core uses for a missing project or workspace', () => {
    expect(isMissingWorkspaceError('missing-repo')).toBe(true)
    expect(isMissingWorkspaceError('invalid-workspace: project must be an existing directory')).toBe(true)
    expect(isMissingWorkspaceError('项目不存在：E:\\repo\\app')).toBe(true)
    expect(isMissingWorkspaceError('工作目录不存在：E:\\repo\\app')).toBe(true)
    expect(isMissingWorkspaceError('工作区不存在，请重新选择文件夹')).toBe(true)
    expect(isMissingWorkspaceError('这个目录不是 Git 工作区。')).toBe(true)
    expect(isMissingWorkspaceError("fatal: not a git repository (or any of the parent directories)")).toBe(true)
  })

  it('recognizes filesystem errors only when a directory operation failed', () => {
    expect(isMissingWorkspaceError("ENOENT: no such file or directory, scandir 'E:\\repo'")).toBe(true)
    expect(isMissingWorkspaceError('spawn claude ENOENT')).toBe(true)
    // 普通文件缺失不该弹出工作区恢复条。
    expect(isMissingWorkspaceError("ENOENT: no such file or directory, open 'E:\\repo\\src\\a.ts'")).toBe(false)
    expect(isMissingWorkspaceError('文件不存在：src/a.ts')).toBe(false)
  })

  it('leaves unrelated failures alone', () => {
    expect(isMissingWorkspaceError(null)).toBe(false)
    expect(isMissingWorkspaceError('')).toBe(false)
    expect(isMissingWorkspaceError('unrecognized_model: the model does not exist')).toBe(false)
    expect(isMissingWorkspaceError('API Error: 500 internal server error')).toBe(false)
  })
})
