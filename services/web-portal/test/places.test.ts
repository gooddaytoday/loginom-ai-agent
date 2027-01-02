import { expect, test } from "bun:test"
import { createPlaces, type State } from "../src/places"

function setup(capacity: number, numbers = [1, 2, 3]) {
  const clock = { now: 0 }
  const docker = new Map<number, State>(numbers.map((place) => [place, "stopped"]))
  const busy = new Set<number>()
  const places = createPlaces(
    {
      states: async () => new Map(docker),
      start: async (place) => void docker.set(place, "starting"),
      stop: async (place, force) => {
        if (busy.has(place) && !force) return false
        docker.set(place, "stopped")
        return true
      },
    },
    { capacity, idle: 60_000 },
    () => clock.now,
  )
  return { clock, docker, busy, places }
}

test("a place opens once its container answers", async () => {
  const { docker, places } = setup(1)
  await places.refresh()
  expect(await places.open(1)).toEqual({ state: "starting" })
  expect(places.ready(1)).toBe(false)
  docker.set(1, "running")
  await places.refresh()
  expect(await places.open(1)).toEqual({ state: "ready" })
  expect(places.ready(1)).toBe(true)
})

test("two people never take the last room together", async () => {
  const { docker, places } = setup(1)
  await places.refresh()
  const opened = await Promise.all([places.open(1), places.open(2)])
  expect(opened).toEqual([{ state: "starting" }, { state: "waiting", before: 0 }])
  expect([...docker.values()]).toEqual(["starting", "stopped", "stopped"])
})

test("the line keeps its order and forgets those who closed the page", async () => {
  const { clock, docker, places } = setup(1)
  docker.set(1, "running")
  await places.refresh()
  expect(await places.open(2)).toEqual({ state: "waiting", before: 0 })
  expect(await places.open(3)).toEqual({ state: "waiting", before: 1 })

  await places.close(1, true)
  expect(await places.open(3)).toEqual({ state: "waiting", before: 1 })
  clock.now += 151_000
  await places.open(3)
  await places.sweep()
  expect(await places.open(3)).toEqual({ state: "starting" })
})

test("an idle place stops, one where the agent works does not", async () => {
  const { clock, docker, busy, places } = setup(3)
  for (const place of [1, 2, 3]) docker.set(place, "running")
  await places.refresh()
  busy.add(2)
  clock.now += 40_000
  places.touch(3)
  clock.now += 40_000
  await places.sweep()
  expect([...docker.values()]).toEqual(["stopped", "running", "running"])

  await places.close(2, true)
  expect(docker.get(2)).toBe("stopped")
})

test("a container that stopped answering does not hold its room forever", async () => {
  const { clock, docker, busy, places } = setup(1)
  docker.set(1, "starting")
  busy.add(1)
  await places.refresh()
  for (const minutes of [6, 20]) {
    clock.now += minutes * 60_000
    await places.open(1)
    await places.sweep()
    expect(docker.get(1)).toBe("starting")
  }
  clock.now += 6 * 60_000
  await places.sweep()
  expect(docker.get(1)).toBe("stopped")
})

test("one place that cannot be closed does not keep the others open", async () => {
  const stopped: number[] = []
  const clock = { now: 0 }
  const places = createPlaces(
    {
      states: async () => new Map<number, State>([[1, "running"], [2, "running"]]),
      start: async () => {},
      stop: async (place) => {
        if (place === 1) throw new Error("no answer")
        return Boolean(stopped.push(place))
      },
    },
    { capacity: 2, idle: 60_000 },
    () => clock.now,
  )
  await places.refresh()
  clock.now += 61_000
  await places.sweep()
  expect(stopped).toEqual([2])
})

test("a person who comes back while a neighbour is being closed keeps the place", async () => {
  const clock = { now: 0 }
  const stopped: number[] = []
  const places = createPlaces(
    {
      states: async () => new Map<number, State>([[1, "running"], [2, "running"]]),
      start: async () => {},
      stop: async (place) => {
        places.touch(2)
        return Boolean(stopped.push(place))
      },
    },
    { capacity: 2, idle: 60_000 },
    () => clock.now,
  )
  await places.refresh()
  clock.now += 61_000
  await places.sweep()
  expect(stopped).toEqual([1])
})

test("a container that did not start gives its room back", async () => {
  const places = createPlaces(
    { states: async () => new Map([[1, "stopped"]]), start: () => Promise.reject(new Error("no")), stop: async () => true },
    { capacity: 1, idle: 60_000 },
  )
  await places.refresh()
  await expect(places.open(1)).rejects.toThrow("no")
  await expect(places.open(1)).rejects.toThrow("no")
})
