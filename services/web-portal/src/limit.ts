/** At most `max` tries for a key within `window`. Lives in memory: the portal is one process. */
export function createLimit(max: number, window: number, now = Date.now) {
  const tries = new Map<string, number[]>()
  return {
    allow(key: string) {
      const recent = (tries.get(key) ?? []).filter((time) => time > now() - window)
      if (recent.length >= max) return false
      tries.set(key, [...recent, now()])
      return true
    },
    forget: (key: string) => void tries.delete(key),
    sweep() {
      for (const [key, times] of tries) if (!times.some((time) => time > now() - window)) tries.delete(key)
    },
  }
}
