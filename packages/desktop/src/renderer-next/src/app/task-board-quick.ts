/** The project a board quick-add task belongs to: the current filter, else the busiest known repo. */
export function quickTaskProject(
  filterProject: string | null,
  projects: readonly string[],
  recentProjects: readonly string[]
): string | null {
  return filterProject ?? projects[0] ?? recentProjects[0] ?? null
}
