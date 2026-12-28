import { describe, expect, it } from 'vitest'
import type { SourceProjectMapping } from '@antumi/protocol'
import { matchSourceProject } from './source-project-match'

const mapping = (value: Partial<SourceProjectMapping>): SourceProjectMapping => ({ scopeName: '项目', projectPath: 'C:/work/app', ...value })

describe('source project matching', () => {
  it('matches the tracker project name against the local folder name, ignoring case, width and spacing', () => {
    expect(matchSourceProject({ id: '1', name: 'Orca' }, [], ['C:/work/orca', 'C:/work/other'])).toEqual({ kind: 'matched', path: 'C:/work/orca' })
    expect(matchSourceProject({ id: '1', name: '　ＯＲＣＡ  ' }, [], ['C:/work/orca'])).toEqual({ kind: 'matched', path: 'C:/work/orca' })
    expect(matchSourceProject({ id: '1', name: '工作台' }, [], ['D:/code/工作台'])).toEqual({ kind: 'matched', path: 'D:/code/工作台' })
  })

  it('prefers an explicit mapping by scope id, then by name, over the folder name', () => {
    const mappings = [mapping({ scopeName: 'Orca', projectPath: 'C:/work/mapped' })]
    expect(matchSourceProject({ id: '9', name: 'Orca' }, mappings, ['C:/work/orca'])).toEqual({ kind: 'matched', path: 'C:/work/mapped' })
    const byId = [mapping({ scopeName: 'Renamed', projectPath: 'C:/work/id' }), mapping({ scopeId: '42', scopeName: 'Anything', projectPath: 'C:/work/orca' })]
    expect(matchSourceProject({ id: '42', name: 'Orca' }, byId, [])).toEqual({ kind: 'matched', path: 'C:/work/orca' })
  })

  it('reports unmatched and ambiguous projects instead of guessing', () => {
    expect(matchSourceProject({ id: '1', name: 'Missing' }, [], ['C:/work/orca'])).toEqual({ kind: 'unmatched', scopeName: 'Missing' })
    expect(matchSourceProject(undefined, [], ['C:/work/orca'])).toEqual({ kind: 'unmatched', scopeName: null })
    expect(matchSourceProject({ id: '1', name: 'Orca' }, [], ['C:/a/orca', 'D:/b/Orca'])).toEqual({ kind: 'ambiguous', scopeName: 'Orca', paths: ['C:/a/orca', 'D:/b/Orca'] })
  })
})
