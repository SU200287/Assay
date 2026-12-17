import { describe, expect, it } from 'vitest'
import { quickTaskProject } from './task-board-quick'

describe('board quick add project', () => {
  it('prefers the current filter, then board repos, then recent projects', () => {
    expect(quickTaskProject('/filtered', ['/board'], ['/recent'])).toBe('/filtered')
    expect(quickTaskProject(null, ['/board'], ['/recent'])).toBe('/board')
    expect(quickTaskProject(null, [], ['/recent'])).toBe('/recent')
    expect(quickTaskProject(null, [], [])).toBeNull()
  })
})
