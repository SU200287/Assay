import { z } from 'zod'

// Model-facing web access: search (one or more queries) and fetch (one URL). Core performs the
// requests, so every agent gets the same behavior whatever its own CLI offers, and the provider
// credential (a DeepSeek API key) never leaves the core process.

export const WEB_MAX_QUERIES = 5
export const WEB_MAX_FETCH_CHARS = 100_000

export const WebSearchParams = z.object({
  queries: z.array(z.string().trim().min(1).max(500)).min(1).max(WEB_MAX_QUERIES),
  count: z.number().int().min(1).max(10).optional()
})
export type WebSearchParams = z.infer<typeof WebSearchParams>

export const WebSource = z.object({
  url: z.string(),
  title: z.string().optional(),
  snippet: z.string().optional()
})
export type WebSource = z.infer<typeof WebSource>

export const WebSearchResult = z.object({
  sources: z.array(WebSource),
  provider: z.enum(['deepseek', 'duckduckgo']),
  truncated: z.boolean()
})
export type WebSearchResult = z.infer<typeof WebSearchResult>

export const WebFetchParams = z.object({
  url: z.string().trim().min(1).max(2048),
  maxChars: z.number().int().min(1000).max(WEB_MAX_FETCH_CHARS).optional()
})
export type WebFetchParams = z.infer<typeof WebFetchParams>

export const WebFetchResult = z.object({
  url: z.string(),
  title: z.string().nullable(),
  content: z.string(),
  truncated: z.boolean(),
  provider: z.enum(['deepseek', 'http'])
})
export type WebFetchResult = z.infer<typeof WebFetchResult>
