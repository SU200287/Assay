import { z } from 'zod'

export const MAX_FILE_MATCHES = 50
// Content matches are shown in the explorer's second search section; more than this is noise.
export const MAX_CONTENT_MATCHES = 80

// A file or folder in one of a conversation's projects, as the composer's @ menu offers it.
export const ProjectFileMatch = z.object({
  // Absolute.
  path: z.string(),
  // The project folder it was found under, and its path inside it.
  root: z.string(),
  relative: z.string(),
  kind: z.enum(['file', 'directory'])
})
export type ProjectFileMatch = z.infer<typeof ProjectFileMatch>

// One line of a project file whose text contains the search query. Only plain text is searched;
// binary and very large files are left out before they are read.
export const ProjectContentMatch = z.object({
  // Absolute path of the file, and the project folder plus path it was found under.
  path: z.string(),
  root: z.string(),
  relative: z.string(),
  // 1-based line number in the file.
  lineNumber: z.number().int().positive(),
  // The line with surrounding whitespace removed, shortened for the result row.
  preview: z.string()
})
export type ProjectContentMatch = z.infer<typeof ProjectContentMatch>

// What conversations.searchContent answers: matches best first, and whether it stopped short of
// every match (more matches, a buffer limit, or per-file/overall caps).
export const ProjectContentSearchResult = z.object({
  matches: z.array(ProjectContentMatch),
  truncated: z.boolean()
})
export type ProjectContentSearchResult = z.infer<typeof ProjectContentSearchResult>
