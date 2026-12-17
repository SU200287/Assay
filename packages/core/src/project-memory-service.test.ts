import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { MAX_MEMORY_CHARS, MAX_SHARED_PROJECT_MEMORY_CHARS } from '@antumi/protocol'
import { AgentMemoryNotes } from './agent-memory-note'
import type { AgentMemoryNote } from './agent-memory-store'
import { ProjectMemoryService } from './project-memory-service'
import { ProjectMemoryStore } from './project-memory-store'

describe('ProjectMemoryService', () => {
  let root: string
  let store: ProjectMemoryStore
  let service: ProjectMemoryService
  let changed: string[]

  beforeEach(() => {
    root = mkdtempSync(path.join(os.tmpdir(), 'antumi-project-memory-'))
    store = new ProjectMemoryStore(path.join(root, 'db.sqlite'))
    changed = []
    service = new ProjectMemoryService(store, {
      mainCheckout: async (dir) => dir.includes('worktree') ? path.join(root, 'repo') : null,
      changed: (project) => changed.push(project)
    })
  })

  afterEach(() => {
    store.close()
    rmSync(root, { recursive: true, force: true })
  })

  it('normalises worktrees to the repository key and injects entries only while enabled', async () => {
    const repo = path.join(root, 'repo')
    const worktree = path.join(root, 'worktree-a')
    const saved = await service.save(worktree, '集成测试前先启动 docker compose')
    expect(saved.project).toBe(repo)
    expect((await service.list(path.join(root, 'repo'))).memories.map((memory) => memory.text)).toEqual(['集成测试前先启动 docker compose'])
    expect(changed).toContain(repo)
    expect(service.inUse(repo)).toHaveLength(1)
    await service.configure(repo, false)
    expect(service.inUse(repo)).toEqual([])
    await service.configure(repo, true)
    expect(service.inUse(repo)).toHaveLength(1)

    const updated = await service.save(repo, '集成测试前先启动 docker compose 并等待健康检查', saved.id)
    expect(updated.id).toBe(saved.id)
    expect(updated.text).toContain('健康检查')
    await service.remove(saved.id)
    expect((await service.list(repo)).memories).toEqual([])
    await service.save(repo, '重新添加')
    await service.clear(repo)
    expect((await service.list(repo)).memories).toEqual([])
  })

  it('rejects secrets, oversized entries and total capacity overflow', async () => {
    const repo = path.join(root, 'repo')
    await expect(service.save(repo, 'api_key = sk-1234567890abcdefghijklmnopqrstuvwxyz')).rejects.toMatchObject({ reason: 'memory-secret' })
    await expect(service.save(repo, 'x'.repeat(MAX_MEMORY_CHARS + 1))).rejects.toMatchObject({ reason: 'memory-too-long' })
    const chunks = Math.floor(MAX_SHARED_PROJECT_MEMORY_CHARS / MAX_MEMORY_CHARS)
    for (let index = 0; index < chunks; index += 1) {
      await service.save(repo, String(index).padEnd(MAX_MEMORY_CHARS, 'x'))
    }
    await expect(service.save(repo, 'one more')).rejects.toMatchObject({ reason: 'memory-too-long' })
  })

  it('injects project entries into the start note even when the agent has no profile memory', async () => {
    const repo = path.join(root, 'repo')
    await service.save(repo, '这个仓库用 pnpm')
    let frozen: AgentMemoryNote | null = null
    const notes = new AgentMemoryNotes(
      {
        of: async () => null,
        inUse: () => [],
        frozenNote: () => frozen,
        freezeNote: (note) => { frozen = note },
        dropNote: () => { frozen = null }
      },
      () => 1000,
      { inUse: async () => service.inUse(repo) }
    )
    const note = await notes.prepare('conversation-1', { providerSessionId: null, resume: false }, 2000)
    expect(note).toContain('<project_memory>')
    expect(note).toContain('这个仓库用 pnpm')
    expect(note).toContain('共享给所有 Agent')
    expect(notes.given('conversation-1')).toBe(note)
  })
})
