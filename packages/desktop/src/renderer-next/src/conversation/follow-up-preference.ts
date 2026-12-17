export type FollowUpBehavior = 'queue' | 'steer'

const KEY = 'assay.followUpBehavior'

// Orca's follow-up setting has two modes (native-chat-follow-up-behavior.ts): queueing is the
// default, and a send only steers when the user asks for it. Match that: a message typed while
// the agent works waits its turn, and the alternate chord (primary+Enter) inserts it instead.
export function readFollowUpBehavior(): FollowUpBehavior {
  try {
    return localStorage.getItem(KEY) === 'steer' ? 'steer' : 'queue'
  } catch {
    return 'queue'
  }
}

export function writeFollowUpBehavior(value: FollowUpBehavior): void {
  try {
    localStorage.setItem(KEY, value)
  } catch {
    // The next send still uses the in-memory choice; only the preference is lost.
  }
}
