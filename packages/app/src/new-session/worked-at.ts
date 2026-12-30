/**
 * When a conversation was last worked in: the start or end of its latest turn. Opening it moves `updated`, which is
 * only the fallback for a conversation that records no turn.
 */
export function workedAt(time: { created: number; updated?: number; busy?: number; idle?: number }) {
  return Math.max(time.busy ?? 0, time.idle ?? 0) || (time.updated ?? time.created)
}
