import { z } from 'zod'

// What a hovered link in terminal output is about: GitHub pull requests / issues, or a web page.
export const LinkPreviewGithub = z.object({
  kind: z.enum(['pull', 'issue']),
  number: z.number().int().positive(),
  state: z.enum(['open', 'closed', 'merged']),
  draft: z.boolean().optional(),
  // The summary of the pull request's checks; only for pull requests.
  checks: z.enum(['passing', 'failing', 'pending', 'none']).optional(),
  additions: z.number().int().nonnegative().nullable().optional(),
  deletions: z.number().int().nonnegative().nullable().optional(),
  comments: z.number().int().nonnegative().optional()
})
export type LinkPreviewGithub = z.infer<typeof LinkPreviewGithub>

export const LinkPreview = z.object({
  kind: z.enum(['github', 'web']),
  // The address as hovered, so a stale answer never replaces another link's card.
  url: z.string().max(2048),
  title: z.string().max(300).nullable(),
  siteName: z.string().max(120).nullable(),
  description: z.string().max(500).nullable(),
  github: LinkPreviewGithub.optional()
})
export type LinkPreview = z.infer<typeof LinkPreview>
