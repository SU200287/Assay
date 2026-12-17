import path from 'node:path'
import { MAX_MEMORY_CHARS, MAX_SHARED_PROJECT_MEMORY_CHARS, type ProjectMemory } from '@antumi/protocol'
import { redact } from './channel-output'
import { mainCheckout } from './git-workspaces'
import type { ProjectMemoryStore } from './project-memory-store'
import { Rejection } from './rejection'

const oneLine = (text: string) => text.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim()

export type ProjectMemoryDeps = {
  // Git 无法确认仓库时，明确报错而不是悄悄存到不同键下。
  mainCheckout?: (directory: string) => Promise<string | null>
  changed?: (project: string) => void
}

// 项目共享记忆：同一仓库下的不同 Agent、不同会话共享；条目只由用户维护，长度和容量在写入时约束。
export class ProjectMemoryService {
  private readonly checkout: (directory: string) => Promise<string | null>

  constructor(
    private readonly store: ProjectMemoryStore,
    private readonly deps: ProjectMemoryDeps = {}
  ) {
    this.checkout = deps.mainCheckout ?? mainCheckout
  }

  async projectKey(directory: string): Promise<string> {
    if (!path.isAbsolute(directory)) throw new Rejection('invalid-params', '项目路径必须是绝对路径')
    try {
      const checkout = await this.checkout(directory)
      return checkout ?? path.resolve(directory)
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error)
      throw new Rejection('memory-project-unreadable', `Git 现在读不出 ${directory} 属于哪个仓库（${reason}），这个项目的记忆暂时不能保存`)
    }
  }

  async list(directory: string): Promise<{ memories: ProjectMemory[]; enabled: boolean }> {
    const project = await this.projectKey(directory)
    return { memories: this.store.list(project), enabled: this.store.enabled(project) }
  }

  // 覆盖式写入按项目总量限制，更新已有条目时扣除自身原长度。
  async save(directory: string, text: string, id?: string): Promise<ProjectMemory> {
    const project = await this.projectKey(directory)
    const clean = this.clean(text)
    const existing = id === undefined ? null : this.store.get(id)
    if (existing && existing.project !== project) throw new Rejection('memory-not-found', '这条项目记忆不属于当前项目')
    const used = this.store.list(project).reduce((sum, memory) => sum + (memory.id === existing?.id ? 0 : memory.text.length), 0)
    if (used + clean.length > MAX_SHARED_PROJECT_MEMORY_CHARS) {
      throw new Rejection('memory-too-long', `项目共享记忆最多 ${MAX_SHARED_PROJECT_MEMORY_CHARS} 字，当前已有 ${used} 字，放不下这条`)
    }
    const saved = existing ? this.store.update(existing.id, clean) : this.store.add(project, clean)
    this.deps.changed?.(project)
    return saved
  }

  remove(id: string): void {
    const memory = this.store.get(id)
    this.store.remove(id)
    this.deps.changed?.(memory.project)
  }

  async clear(directory: string): Promise<void> {
    const project = await this.projectKey(directory)
    this.store.clear(project)
    this.deps.changed?.(project)
  }

  async configure(directory: string, enabled: boolean): Promise<void> {
    const project = await this.projectKey(directory)
    this.store.setEnabled(project, enabled)
    this.deps.changed?.(project)
  }

  // 会话启动时注入的条目；项目为 null 或关闭时没有内容。
  inUse(project: string | null): ProjectMemory[] {
    if (!project || !this.store.enabled(project)) return []
    return this.store.list(project)
  }

  private clean(text: string): string {
    const clean = oneLine(text)
    if (!/[\p{L}\p{N}]/u.test(clean)) throw new Rejection('invalid-params', '项目记忆内容不能为空')
    if (clean.length > MAX_MEMORY_CHARS) throw new Rejection('memory-too-long', `一条记忆最多 ${MAX_MEMORY_CHARS} 字，这条有 ${clean.length} 字`)
    if (redact(clean).redacted) throw new Rejection('memory-secret', '这条内容里有像密钥或令牌的文字，不能存进记忆。去掉后再保存')
    return clean
  }
}
