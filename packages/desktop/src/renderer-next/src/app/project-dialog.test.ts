import { describe, expect, it } from 'vitest'
import {
  getProjectDialogs,
  isKnownProjectPath,
  openProjectDialog,
  projectDialogNote,
  settleProjectDialog,
  type ProjectDialogResult
} from './project-dialog'

describe('isKnownProjectPath', () => {
  it('matches recent projects regardless of separators, trailing slash and Windows drive case', () => {
    expect(isKnownProjectPath('D:\\Code\\App\\', ['d:/code/app'], [], [])).toBe(true)
    expect(isKnownProjectPath('/Users/Me/App/', ['/Users/Me/app'], [], [])).toBe(false)
  })

  it('finds a project through conversations and task repositories', () => {
    const conversations = [
      { projectPaths: ['/repo/app'], projectGroupPath: undefined, workspacePath: '/repo/app' }
    ]
    expect(isKnownProjectPath('/repo/app', [], conversations, [])).toBe(true)
    const tasks = [{ repos: [{ path: '/repo/other' }] }]
    expect(isKnownProjectPath('/repo/other', [], [], tasks)).toBe(true)
    expect(isKnownProjectPath('/repo/missing', [], conversations, tasks)).toBe(false)
  })
})

describe('projectDialogNote', () => {
  it('only warns when local storage could not be written', () => {
    expect(projectDialogNote({ persisted: true })).toBe('')
    expect(projectDialogNote({ persisted: false })).toContain('重启后可能无法保留')
  })
})

describe('openProjectDialog queue', () => {
  it('shows one dialog at a time and resolves each caller', async () => {
    const first = openProjectDialog({ path: '/repo/a', allowStartChat: true })
    const second = openProjectDialog({ path: '/repo/b' })
    expect(getProjectDialogs()).toHaveLength(2)

    const result: ProjectDialogResult = {
      path: '/repo/a',
      name: 'A 项目',
      color: 'var(--ok)',
      branch: 'refs/heads/main',
      startChat: true,
      existing: false,
      persisted: true
    }
    settleProjectDialog(getProjectDialogs()[0]!.id, result)
    await expect(first).resolves.toEqual(result)
    expect(getProjectDialogs().map((each) => each.path)).toEqual(['/repo/b'])

    settleProjectDialog(getProjectDialogs()[0]!.id, null)
    await expect(second).resolves.toBeNull()
    expect(getProjectDialogs()).toHaveLength(0)
  })
})
