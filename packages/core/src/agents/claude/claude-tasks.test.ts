import { describe, expect, it } from 'vitest'
import { ClaudeTasks } from './claude-tasks'

describe('ClaudeTasks', () => {
  it('takes a whole list from TodoWrite, as older Claude Code versions keep it', () => {
    const tasks = new ClaudeTasks()
    tasks.call('TodoWrite', 'toolu_1', { todos: [{ content: 'Parse', status: 'completed' }, { content: 'Test', status: 'in_progress', activeForm: 'Testing' }] }, 'turn-1')
    expect(tasks.list('turn-1')).toEqual([
      { content: 'Parse', status: 'completed', activeForm: null },
      { content: 'Test', status: 'in_progress', activeForm: 'Testing' }
    ])
  })

  it('keys a created task by the id its result names, and updates it by that id', () => {
    const tasks = new ClaudeTasks()
    tasks.call('TaskCreate', 'toolu_1', { subject: 'Write docs', activeForm: 'Writing docs' }, 'turn-1')
    tasks.result('toolu_1', { task: { id: '7', subject: 'Write docs' } }, 'turn-1')
    tasks.call('TaskUpdate', 'toolu_2', { taskId: '7', status: 'in_progress' }, 'turn-1')
    tasks.result('toolu_2', { success: true, taskId: '7' }, 'turn-1')
    expect(tasks.list('turn-1')).toEqual([{ content: 'Write docs', status: 'in_progress', activeForm: 'Writing docs' }])
  })

  it('takes a listing as the whole truth, keeping how each step reads under way', () => {
    const tasks = new ClaudeTasks()
    tasks.call('TaskCreate', 'toolu_1', { subject: 'Old', activeForm: 'Doing old' }, 'turn-1')
    tasks.result('toolu_1', { task: { id: '1', subject: 'Old' } }, 'turn-1')
    tasks.call('TaskList', 'toolu_2', {}, 'turn-1')
    tasks.result('toolu_2', { tasks: [{ id: '1', subject: 'Old', status: 'completed' }, { id: '2', subject: 'New', status: 'pending' }] }, 'turn-1')
    expect(tasks.list('turn-1')).toEqual([
      { content: 'Old', status: 'completed', activeForm: 'Doing old' },
      { content: 'New', status: 'pending', activeForm: null }
    ])
  })

  it('does not carry a previous turn’s steps into a new turn when the agent relists them', () => {
    const tasks = new ClaudeTasks()
    tasks.call('TaskCreate', 'toolu_1', { subject: 'Old step' }, 'turn-1')
    tasks.result('toolu_1', { task: { id: '1', subject: 'Old step', status: 'completed' } }, 'turn-1')
    tasks.call('TaskList', 'toolu_2', {}, 'turn-2')
    tasks.result('toolu_2', { tasks: [{ id: '1', subject: 'Old step', status: 'completed' }] }, 'turn-2')
    expect(tasks.list('turn-2')).toEqual([])
    tasks.call('TaskUpdate', 'toolu_3', { taskId: '1', status: 'in_progress' }, 'turn-2')
    tasks.result('toolu_3', { success: true, taskId: '1' }, 'turn-2')
    expect(tasks.list('turn-2')).toEqual([{ content: 'Old step', status: 'in_progress', activeForm: null }])
  })

  it('keeps a restated TodoWrite step on the turn that introduced it', () => {
    const tasks = new ClaudeTasks()
    tasks.call('TodoWrite', 'toolu_1', { todos: [
      { content: 'Parse', status: 'completed' },
      { content: 'Test', status: 'in_progress' }
    ] }, 'turn-1')
    // A later turn rewrites the whole list, finishing the old step and adding one of its own.
    tasks.call('TodoWrite', 'toolu_2', { todos: [
      { content: 'Parse', status: 'completed' },
      { content: 'Test', status: 'completed' },
      { content: 'Ship', status: 'pending' }
    ] }, 'turn-2')
    expect(tasks.list('turn-2')).toEqual([{ content: 'Ship', status: 'pending', activeForm: null }])
    // The restated steps keep their original turn; their current status is still what the list says.
    expect(tasks.list('turn-1')).toEqual([
      { content: 'Parse', status: 'completed', activeForm: null },
      { content: 'Test', status: 'completed', activeForm: null }
    ])
  })
})
