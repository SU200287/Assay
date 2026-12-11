import type { Conversation, ProjectGroupInfo, Task } from '@antumi/protocol'

// The sidebar treats a multi-repo folder as one project. These helpers keep that grouping logic
// out of the component: which projects are really groups, which nested folders are members, and
// which task chats belong to their group root instead of to the repository they ran in.

// Member path -> the group root that contains it. Only real groups (two or more repositories) are
// included; a single-repo project never hides another project.
export function groupRootsByMember(groups: Iterable<ProjectGroupInfo>): Map<string, string> {
  const roots = new Map<string, string>()
  for (const group of groups) {
    if (!group.group) continue
    for (const repo of group.repos) roots.set(repo.path, group.root)
  }
  return roots
}

// A task chat belongs to a group when the task was created with at least two repositories and all
// of them are members of the same group. A free chat keeps the project it was opened in, so
// choosing one repository directly still reads as working in that repository alone.
export function groupRootForConversation(
  conversation: Pick<Conversation, 'taskId'>,
  tasks: readonly Pick<Task, 'id' | 'repos'>[],
  rootsByMember: ReadonlyMap<string, string>
): string | null {
  if (!conversation.taskId) return null
  const task = tasks.find((each) => each.id === conversation.taskId)
  if (!task) return null
  // 只读参考仓库不参与“这个任务属于哪个项目组”的判断。
  const repos = task.repos.filter((repo) => !repo.reference)
  if (repos.length < 2) return null
  const roots = new Set<string>()
  for (const repo of repos) {
    const root = rootsByMember.get(repo.path)
    // One repository outside the group (or a group elsewhere) means this is not that group's task.
    if (!root) return null
    roots.add(root)
  }
  return roots.size === 1 ? ([...roots][0] ?? null) : null
}

// A nested repository is drawn as a member row inside its group, never as a project of its own.
export function isNestedMember(path: string, rootsByMember: ReadonlyMap<string, string>): boolean {
  return rootsByMember.has(path)
}
