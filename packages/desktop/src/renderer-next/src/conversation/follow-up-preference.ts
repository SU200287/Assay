export type FollowUpBehavior = 'queue' | 'steer'

const KEY = 'assay.followUpBehavior'

// Orca's follow-up setting has two modes. Assay starts on steer so a message typed while a command
// runs reaches the running turn by default; the composer still offers queue for one send.
export function readFollowUpBehavior(): FollowUpBehavior {
  try {
    return localStorage.getItem(KEY) === 'queue' ? 'queue' : 'steer'
  } catch {
    return 'steer'
  }
}

export function writeFollowUpBehavior(value: FollowUpBehavior): void {
  try {
    localStorage.setItem(KEY, value)
  } catch {
    // The next send still uses the in-memory choice; only the preference is lost.
  }
}
