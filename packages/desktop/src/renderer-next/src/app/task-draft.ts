export type TaskImageDraft = {
  id: string
  name: string
}

/** Task title: the explicit title, else the first non-empty line of the description, else a fallback. */
export function taskTitleOf(title: string, body: string): string {
  const explicit = title.trim()
  if (explicit) return explicit.slice(0, 120)
  const first = body
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find(Boolean)
  return first ? first.slice(0, 80) : '新任务'
}

/** Primary first, then unique additional projects; the primary is never repeated as a reference. */
export function taskReposOf(primary: string, extras: readonly string[]): string[] {
  const seen = new Set([primary])
  const repos = [primary]
  for (const path of extras) {
    if (!path || seen.has(path)) continue
    seen.add(path)
    repos.push(path)
  }
  return repos
}

/** Turn the extras chosen as references into task repo markers; editable extras stay out. */
export function taskReferencesOf(
  primary: string,
  extras: readonly string[]
): { path: string; reference: true }[] {
  return taskReposOf(primary, extras)
    .slice(1)
    .map((path) => ({ path, reference: true as const }))
}

/** Image refs in the order the composer uploaded them, one per attachment, with display names. */
export function taskImageRefsOf(
  ids: readonly string[],
  images: readonly { attachmentId: string | null; name: string }[]
): TaskImageDraft[] {
  const names = new Map<string, string>()
  for (const image of images) {
    if (!image.attachmentId || names.has(image.attachmentId)) continue
    names.set(image.attachmentId, image.name.replace(/\.[^.]+$/, '').slice(0, 80))
  }
  return [...new Set(ids)].map((id) => ({ id, name: names.get(id) ?? '' }))
}

/** Extras the agent may edit; the rest are read-only context. */
export function referenceExtrasOf(
  extras: readonly string[],
  modes: Readonly<Record<string, 'edit' | 'reference' | undefined>>
): string[] {
  return extras.filter((path) => (modes[path] ?? 'reference') !== 'edit')
}
