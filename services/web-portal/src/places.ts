export type State = "running" | "starting" | "stopped"

/** What the helper with access to Docker can do, and nothing more. */
export type Helper = {
  states: () => Promise<ReadonlyMap<number, State>>
  start: (place: number) => Promise<void>
  /** Refuses with `false` while the agent of this place works, unless forced. */
  stop: (place: number, force: boolean) => Promise<boolean>
}

export type Opening = { state: "ready" | "starting" } | { state: "waiting"; before: number }

// A page of somebody who waits asks every few seconds.
const patience = 30_000

/** Decides which places work now: no more than `capacity` at once, the others wait in line. */
export function createPlaces(helper: Helper, input: { capacity: number; idle: number }, now = Date.now) {
  const states = new Map<number, State>()
  const seen = new Map<number, number>()
  const line = new Map<number, number>()
  // Docker still calls a place stopped while the order to start it is on its way.
  const ordered = new Set<number>()

  const working = () => [...states.values()].filter((state) => state !== "stopped").length

  async function refresh() {
    for (const [place, state] of await helper.states()) {
      if (ordered.has(place)) continue
      states.set(place, state)
      if (state !== "stopped" && !seen.has(place)) seen.set(place, now())
    }
  }

  async function open(place: number): Promise<Opening> {
    const state = states.get(place)
    if (state === "running" || state === "starting") {
      seen.set(place, now())
      return { state: state === "running" ? "ready" : "starting" }
    }

    line.set(place, now())
    const before = [...line.keys()].indexOf(place)
    if (before >= input.capacity - working()) return { state: "waiting", before }

    line.delete(place)
    // Marked before the helper answers, or two people would take the last room together.
    states.set(place, "starting")
    seen.set(place, now())
    ordered.add(place)
    await helper
      .start(place)
      .catch((error: unknown) => {
        states.set(place, "stopped")
        throw error
      })
      .finally(() => ordered.delete(place))
    return { state: "starting" }
  }

  async function close(place: number, force: boolean) {
    if ((states.get(place) ?? "stopped") === "stopped") return true
    if (!(await helper.stop(place, force))) {
      seen.set(place, now())
      return false
    }
    states.set(place, "stopped")
    seen.delete(place)
    return true
  }

  return {
    open,
    close,
    refresh,
    ready: (place: number) => states.get(place) === "running",
    touch: (place: number) => void (states.has(place) && seen.set(place, now())),
    /** Frees the rooms of those who left, and the line of those who closed the page. */
    async sweep() {
      await refresh()
      for (const [place, asked] of line) if (asked < now() - patience) line.delete(place)
      const left = [...seen].filter(([place, time]) => states.get(place) === "running" && time < now() - input.idle)
      for (const [place] of left) await close(place, false)
    },
  }
}

export type Places = ReturnType<typeof createPlaces>

/** The helper on the other end of a Unix socket. */
export function connectHelper(unix: string): Helper {
  const ask = async (path: string, method: string) => {
    const response = await fetch(`http://helper${path}`, { unix, method, signal: AbortSignal.timeout(60_000) })
    if (!response.ok && response.status !== 409) throw new Error(`HELPER_${response.status}`)
    return response
  }
  return {
    async states() {
      const body = (await (await ask("/places", "GET")).json()) as Record<string, State>
      return new Map(Object.entries(body).map(([place, state]) => [Number(place), state]))
    },
    start: async (place) => void (await ask(`/places/${place}/start`, "POST")),
    stop: async (place, force) => (await ask(`/places/${place}/${force ? "kill" : "stop"}`, "POST")).status !== 409,
  }
}
