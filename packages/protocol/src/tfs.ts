import { z } from 'zod'

// A folder Antumi may manage as TFVC. Detection asks tf for the workspace mapping rather than a
// marker file: a TFVC workspace has none, and the same folder may be a plain folder on another
// machine. tfPath is null when the VS client is missing, which the panel explains.
export const TfsDetection = z.object({
  tfs: z.boolean(),
  project: z.string(),
  workspace: z.string().nullable(),
  workspaceRoot: z.string().nullable(),
  serverPath: z.string().nullable(),
  collection: z.string().nullable(),
  tfPath: z.string().nullable()
})
export type TfsDetection = z.infer<typeof TfsDetection>

// The first word of what tf calls the change; the raw flags ("Add Edit Encoding") stay for display.
// conflict: tf get left the file conflicting with the server; it must be resolved before check-in.
export const TfsChangeKind = z.enum(['add', 'edit', 'delete', 'rename', 'merge', 'branch', 'lock', 'conflict', 'other'])
export type TfsChangeKind = z.infer<typeof TfsChangeKind>

// path is relative to the project and uses forward slashes, so the client never depends on the
// server's path form. localPath is what tf takes for add and check-in.
export const TfsChange = z.object({
  path: z.string(),
  localPath: z.string(),
  serverPath: z.string(),
  kind: TfsChangeKind,
  raw: z.string(),
  date: z.number().nullable(),
  // A conflict from tf get or another client, found by tf resolve /preview; it cannot be checked in.
  conflict: z.boolean().default(false),
  // An ignore rule hides it from the default check-in selection; the user may still pick it.
  ignored: z.boolean()
})
export type TfsChange = z.infer<typeof TfsChange>

// rules: the project's own ignore lines (the built-in defaults are applied by core and not listed).
// busy: a tf command holds the workspace, so the client waits rather than starting another.
export const TfsStatus = z.object({
  detection: TfsDetection,
  changes: z.array(TfsChange),
  rules: z.array(z.string()),
  busy: z.boolean()
})
export type TfsStatus = z.infer<typeof TfsStatus>

export const TfsAddResult = z.object({
  added: z.array(z.string()),
  failed: z.array(z.object({ path: z.string(), message: z.string() }))
})
export type TfsAddResult = z.infer<typeof TfsAddResult>

export const TfsCheckinResult = z.object({
  // Null when tf checked in but its output did not name the changeset; the files still went in.
  changeset: z.number().int().nullable(),
  checkedIn: z.array(z.string())
})
export type TfsCheckinResult = z.infer<typeof TfsCheckinResult>

// How a conflict is settled: let tf merge, keep the local file, or take the server's.
export const TfsResolveMode = z.enum(['auto', 'keep-yours', 'take-theirs'])
export type TfsResolveMode = z.infer<typeof TfsResolveMode>

// The project's .tfignore, TFVC's .gitignore-like shared ignore file. exists is false before the
// user creates it; text is what the panel edits.
export const TfsIgnoreFile = z.object({
  path: z.string(),
  exists: z.boolean(),
  text: z.string()
})
export type TfsIgnoreFile = z.infer<typeof TfsIgnoreFile>

// A right-click's rule appended to .tfignore. added is false when the same rule was already there.
export const TfsAddIgnoreResult = z.object({
  file: TfsIgnoreFile,
  rule: z.string(),
  added: z.boolean()
})
export type TfsAddIgnoreResult = z.infer<typeof TfsAddIgnoreResult>

// 一次签入在 TFVC 历史里对应一个变更集；date 为毫秒时间戳，tf 输出无法解析时为 null。
export const TfsChangeset = z.object({
  id: z.number().int().positive(),
  author: z.string(),
  date: z.number().nullable(),
  comment: z.string()
})
export type TfsChangeset = z.infer<typeof TfsChangeset>

// 历史分页：next 是下一页的 offset，null 表示已到末尾。
export const TfsHistory = z.object({
  changesets: z.array(TfsChangeset),
  next: z.number().int().nullable()
})
export type TfsHistory = z.infer<typeof TfsHistory>

// 变更集里的一个项。path 在项目映射内时是相对路径，否则保留服务器路径用于展示；
// serverPath 用于按版本比较差异（tf diff <serverPath>;C{prev}~C{id}）。
export const TfsChangesetFile = z.object({
  path: z.string(),
  serverPath: z.string(),
  kind: TfsChangeKind,
  raw: z.string()
})
export type TfsChangesetFile = z.infer<typeof TfsChangesetFile>

export const TfsChangesetDetail = z.object({
  changeset: TfsChangeset,
  files: z.array(TfsChangesetFile)
})
export type TfsChangesetDetail = z.infer<typeof TfsChangesetDetail>
