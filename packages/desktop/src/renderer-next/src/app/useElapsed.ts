import { useEffect, useState } from 'react'

// The live action's clock: one decimal, updated often enough to read as running, not as a spinner.
export function useElapsed(startSeconds: number): string {
  const [seconds, setSeconds] = useState(startSeconds)
  useEffect(() => {
    const timer = setInterval(() => setSeconds((value) => value + 0.1), 100)
    return () => clearInterval(timer)
  }, [])
  return `${seconds.toFixed(1)}s`
}
