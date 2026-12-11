// A provider rejects history written by another provider (for example Claude's tool_definition
// blocks sent to an endpoint expecting tool_reference). Retrying that turn cannot help; the user
// needs a fresh session with the last message moved over.
export function needsFreshSession(text: string): boolean {
  return /tool_definition|Expected tool_reference|Failed to deserialize|API Error: 422/i.test(text)
}
