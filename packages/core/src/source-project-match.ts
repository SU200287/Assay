import type { SourceProjectMapping } from '@antumi/protocol'

// How a tracker issue's project is matched to a local project. Explicit mappings win, then the
// tracker project name against the local directory name; never a fuzzy guess, so a wrong project
// cannot be opened silently.

export type SourceProjectMatch =
  | { kind: 'matched'; path: string }
  | { kind: 'unmatched'; scopeName: string | null }
  | { kind: 'ambiguous'; scopeName: string; paths: readonly string[] }

const normalize = (value: string): string => value.normalize('NFKC').trim().toLocaleLowerCase()
const folderName = (projectPath: string): string => projectPath.replace(/[\\/]+$/, '').split(/[\\/]/).pop() ?? projectPath

export function matchSourceProject(
  scope: { id: string; name: string } | undefined,
  mappings: readonly SourceProjectMapping[],
  projects: readonly string[]
): SourceProjectMatch {
  if (scope?.id) {
    const byId = mappings.find((mapping) => mapping.scopeId === scope.id)
    if (byId) return { kind: 'matched', path: byId.projectPath }
  }
  const scopeName = scope?.name.trim() ?? ''
  if (!scopeName) return { kind: 'unmatched', scopeName: null }
  const wanted = normalize(scopeName)
  const byName = mappings.find((mapping) => normalize(mapping.scopeName) === wanted)
  if (byName) return { kind: 'matched', path: byName.projectPath }
  const paths = [...new Set(projects)].filter((projectPath) => normalize(folderName(projectPath)) === wanted)
  if (paths.length === 1) return { kind: 'matched', path: paths[0]! }
  if (paths.length > 1) return { kind: 'ambiguous', scopeName, paths }
  return { kind: 'unmatched', scopeName }
}
