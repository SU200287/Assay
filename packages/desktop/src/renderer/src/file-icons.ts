import type { Manifest } from 'material-icon-theme'

// The manifest is several megabytes. Importing it eagerly put every association in the entry
// chunk, so load it the first time a file icon is drawn; until then the generic icon is enough.
let theme: Manifest | null = null
let loading: Promise<void> | null = null

export function loadFileIcons(): Promise<void> {
  loading ??= import('material-icon-theme/dist/material-icons.json').then((module) => {
    theme = module.default
  }).catch((error: unknown) => {
    // Let the next icon try again rather than caching a rejected import forever.
    loading = null
    throw error
  })
  return loading
}

// Keep the SVGs as local assets, rather than embedding the whole collection in JavaScript.
const assets: Record<string, string> = Object.fromEntries(Object.entries(import.meta.glob<string>(
  '../../../node_modules/material-icon-theme/icons/*.svg',
  { eager: true, query: '?url&no-inline', import: 'default' }
)).map(([path, url]) => [path.split('/').at(-1) ?? '', url]))

type Associations = 'fileNames' | 'fileExtensions' | 'folderNames' | 'folderNamesExpanded' | 'rootFolderNames' | 'rootFolderNamesExpanded'
type IconOptions = { directory?: boolean; expanded?: boolean; root?: boolean; dark?: boolean }

export function fileIconId(path: string, { directory = false, expanded = false, root = false, dark = false }: IconOptions = {}): string {
  if (!theme) return directory ? (root ? 'folder-root' : 'folder') : 'file'
  const current = theme
  const parts = path.toLowerCase().split(/[\\/]/).filter(Boolean)
  const name = parts.at(-1) ?? ''
  const parent = parts.at(-2)
  const light = dark ? undefined : current.light
  const association = (kind: Associations, key: string) => light?.[kind]?.[key] ?? current[kind]?.[key]
  const named = (kind: Associations) => (parent ? association(kind, `${parent}/${name}`) : undefined) ?? association(kind, name)

  if (directory) {
    if (root) return (expanded ? association('rootFolderNamesExpanded', name) : undefined)
      ?? association('rootFolderNames', name)
      ?? (expanded ? light?.rootFolderExpanded ?? current.rootFolderExpanded : undefined)
      ?? light?.rootFolder ?? current.rootFolder ?? 'folder-root'
    return (expanded ? named('folderNamesExpanded') : undefined) ?? named('folderNames')
      ?? (expanded ? light?.folderExpanded ?? current.folderExpanded : undefined)
      ?? light?.folder ?? current.folder ?? 'folder'
  }

  const exact = named('fileNames')
  if (exact) return exact
  const suffixes = name.split('.').slice(1).map((_, index, parts) => parts.slice(index).join('.'))
  // Parent-specific matches precede every plain extension; compound extensions precede short ones.
  if (parent) for (const suffix of suffixes) {
    const icon = association('fileExtensions', `${parent}/${suffix}`)
    if (icon) return icon
  }
  for (const suffix of suffixes) {
    const icon = association('fileExtensions', suffix)
    if (icon) return icon
  }
  return light?.file ?? current.file ?? 'file'
}

export function fileIconUrl(id: string): string | undefined {
  if (!theme) return assets['file.svg']
  const filename = theme.iconDefinitions?.[id]?.iconPath.split('/').at(-1)
  return (filename ? assets[filename] : undefined) ?? assets['file.svg']
}
