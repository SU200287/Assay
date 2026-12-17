import { describe, expect, it } from 'vitest'
import {
  referenceExtrasOf,
  taskImageRefsOf,
  taskReferencesOf,
  taskReposOf,
  taskTitleOf
} from './task-draft'
import { startModeFor, startRefUpdates } from './task-launch-options'

describe('task draft fields', () => {
  it('uses the explicit title or the first non-empty line', () => {
    expect(taskTitleOf('  Fix login  ', 'body')).toBe('Fix login')
    expect(taskTitleOf('', '\n\n  Fix login  \nmore')).toBe('Fix login')
    expect(taskTitleOf('', '   ')).toBe('新任务')
  })

  it('keeps the primary first and removes duplicate extras', () => {
    expect(taskReposOf('/main', ['/read', '/main', '/read', '/other'])).toEqual([
      '/main',
      '/read',
      '/other'
    ])
    expect(taskReferencesOf('/main', ['/read', '/main'])).toEqual([
      { path: '/read', reference: true }
    ])
  })

  it('marks only projects left at reference as read-only', () => {
    expect(referenceExtrasOf(['/read', '/edit', '/unset'], { '/read': 'reference', '/edit': 'edit' })).toEqual([
      '/read',
      '/unset'
    ])
    expect(referenceExtrasOf(['/edit'], { '/edit': 'edit' })).toEqual([])
  })

  it('maps uploaded image ids to names once', () => {
    expect(
      taskImageRefsOf(['a', 'b', 'a'], [
        { attachmentId: 'a', name: 'shot.png' },
        { attachmentId: 'b', name: 'diagram.jpg' }
      ])
    ).toEqual([
      { id: 'a', name: 'shot' },
      { id: 'b', name: 'diagram' }
    ])
  })
})

describe('task launch options', () => {
  it('updates only repos without a branch and whose start changed', () => {
    const repos = [
      { path: '/a', reference: false, branch: null, startRef: null },
      { path: '/b', reference: false, branch: 'done', startRef: null },
      { path: '/c', reference: true, branch: null, startRef: null }
    ]
    expect(startRefUpdates(repos, { '/a': 'refs/heads/main', '/b': 'refs/heads/x' })).toEqual([
      { path: '/a', ref: 'refs/heads/main' }
    ])
    expect(startRefUpdates(repos, { '/a': null })).toEqual([])
  })

  it('lets unfinished dependencies force planning', () => {
    expect(startModeFor('bypass', [{ status: 'running' } as never])).toEqual({
      mode: 'plan',
      planOnly: true
    })
    expect(startModeFor('bypass', [{ status: 'done' } as never])).toEqual({
      mode: 'bypass',
      planOnly: false
    })
  })
})
