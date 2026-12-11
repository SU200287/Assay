import { describe, expect, it } from 'vitest'
import { ChatItems } from './chat-items'
import { StageState } from './chat-stage-state'

const step = (content: string, status: 'pending' | 'in_progress' | 'completed') => ({ content, status, activeForm: null })

describe('a stage checklist', () => {
  it('keeps each change of the turn, so activity can be grouped under the step that ran it', () => {
    const items = new ChatItems('stage-1')
    const state = new StageState(items)
    state.setTodos([step('read the project', 'in_progress'), step('run tests', 'pending')], 'ref-1', 10)
    state.setTodos([step('read the project', 'completed'), step('run tests', 'in_progress')], 'ref-1', 20)
    const todos = items.list().find((item) => item.kind === 'todos')
    expect(todos?.kind === 'todos' ? todos.history : null).toEqual([
      { at: 10, todos: [step('read the project', 'in_progress'), step('run tests', 'pending')] },
      { at: 20, todos: [step('read the project', 'completed'), step('run tests', 'in_progress')] }
    ])
  })

  it('keeps turns apart and ignores a checklist that did not change', () => {
    const items = new ChatItems('stage-1')
    const state = new StageState(items)
    state.setTodos([step('one', 'in_progress')], 'ref-1', 10)
    state.setTodos([step('one', 'in_progress')], 'ref-1', 15)
    state.setTodos([step('two', 'in_progress')], 'ref-2', 30)
    const todos = items.list().filter((item) => item.kind === 'todos')
    expect(todos).toHaveLength(2)
    expect(todos[0]?.kind === 'todos' ? todos[0].history?.map((entry) => entry.at) : null).toEqual([10])
    expect(todos[1]?.kind === 'todos' ? todos[1].history?.map((entry) => entry.at) : null).toEqual([30])
  })

  it('keeps the same plan on the turn that introduced it when a later turn advances it', () => {
    const items = new ChatItems('stage-1')
    const state = new StageState(items)
    state.setTodos([step('read the project', 'in_progress'), step('run tests', 'pending')], 'ref-1', 10)
    state.setTodos([step('read the project', 'completed'), step('run tests', 'completed')], 'ref-2', 30)
    const todos = items.list().filter((item) => item.kind === 'todos')
    expect(todos).toHaveLength(1)
    expect(todos[0]?.id).toBe('todos:ref-1')
    expect(todos[0]?.kind === 'todos' ? todos[0].todos.map((todo) => todo.status) : null).toEqual(['completed', 'completed'])
  })

  it('does not empty the checklist when a new turn lists no steps of its own', () => {
    const items = new ChatItems('stage-1')
    const state = new StageState(items)
    state.setTodos([step('one', 'completed')], 'ref-1', 10)
    state.setTodos([], 'ref-2', 30)
    expect(state.current.todos).toEqual([step('one', 'completed')])
    expect(items.list().filter((item) => item.kind === 'todos')).toHaveLength(1)
  })
})
