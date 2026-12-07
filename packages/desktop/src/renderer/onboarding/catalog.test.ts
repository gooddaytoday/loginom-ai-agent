import { afterEach, beforeEach, expect, jest, test } from "bun:test"
import { OpenCode } from "@opencode/client"
import { syncOnboardingCatalogs } from "./catalog"

const directory = "/onboarding"

const pluginTimeout = {
  // oxlint-disable-next-line anti-slop-effect/no-manual-tagged-construction -- Wire response decoded by the real client.
  _tag: "ServiceUnavailableError",
  message: "Location plugins did not finish activating",
  service: "plugin",
}

beforeEach(() => jest.useFakeTimers())

afterEach(() => {
  jest.clearAllTimers()
  jest.useRealTimers()
})

const flush = () => new Promise<void>((resolve) => setImmediate(resolve))

function setup(respond: (path: string) => Response | Promise<Response>) {
  const requests: string[] = []

  const client = OpenCode.make({
    baseUrl: "http://127.0.0.1",
    fetch: Object.assign(
      async (input: RequestInfo | URL) => {
        const url = new URL(input instanceof Request ? input.url : input)
        expect(url.searchParams.get("location[directory]")).toBe(directory)
        requests.push(url.pathname)

        return respond(url.pathname)
      },
      { preconnect() {} },
    ),
  })

  const sync = () =>
    syncOnboardingCatalogs(
      [
        async () => void (await client.provider.list({ location: { directory } })),
        async () => void (await client.model.list({ location: { directory } })),
      ],
      () => {},
    )

  return { requests, sync }
}

test.each([
  ["/api/provider", { ...pluginTimeout, message: "Still activating" }],
  ["/api/model", { _tag: pluginTimeout._tag, message: pluginTimeout.message }],
])("retries the timed-out %s catalog and keeps the successful catalog", async (path, timeout) => {
  let pending = true

  const { requests, sync } = setup((request) => {
    if (pending && request === path) {
      pending = false

      return Response.json(timeout, { status: 503 })
    }

    return Response.json({ location: { directory }, data: [] })
  })

  const loaded = sync()
  await flush()
  expect(requests).toEqual(["/api/provider", "/api/model"])
  jest.advanceTimersToNextTimer()
  await loaded
  expect(requests).toEqual(["/api/provider", "/api/model", path])
})

test("rejects with the plugin timeout after 30 seconds if the catalog stays unavailable", async () => {
  const { requests, sync } = setup((request) =>
    request === "/api/provider"
      ? Response.json(pluginTimeout, { status: 503 })
      : Response.json({ location: { directory }, data: [] }),
  )

  const loaded = sync()
  let outcome: { error: unknown } | undefined

  const handled = loaded.catch((error) => {
    outcome = { error }
  })

  await flush()
  jest.advanceTimersByTime(29_999)
  await flush()
  expect(requests.filter((path) => path === "/api/provider").length).toBeGreaterThan(1)
  expect(outcome).toBeUndefined()
  const beforeDeadline = requests.length

  jest.advanceTimersByTime(1)
  await handled
  expect(outcome?.error).toMatchObject(pluginTimeout)
  jest.advanceTimersByTime(1_000)
  await flush()
  expect(requests).toHaveLength(beforeDeadline)
})

test.each([
  [503, { ...pluginTimeout, service: "storage", message: "Storage unavailable" }, "ServiceUnavailableError"],
  [500, pluginTimeout, "ClientError"],
  // oxlint-disable-next-line anti-slop-effect/no-manual-tagged-construction -- Wire response decoded by the real client.
  [401, { _tag: "UnauthorizedError", message: "Unauthorized" }, "UnauthorizedError"],
])("does not retry HTTP %i with body %o", async (status, body, name) => {
  const { requests, sync } = setup((request) =>
    request === "/api/provider"
      ? Response.json(body, { status })
      : Response.json({ location: { directory }, data: [] }),
  )

  await expect(sync()).rejects.toHaveProperty("name", name)
  jest.runOnlyPendingTimers()
  await flush()
  expect(requests).toEqual(["/api/provider", "/api/model"])
})

test("does not retry HTTP 401 even when its body describes a plugin timeout", async () => {
  let first = true

  const { requests, sync } = setup((request) => {
    if (request === "/api/provider" && first) {
      first = false

      return Response.json({ ...pluginTimeout, httpStatus: 503 }, { status: 401 })
    }

    return Response.json({ location: { directory }, data: [] })
  })

  let failure: unknown

  const outcome = sync().catch((error) => {
    failure = error
  })

  await flush()
  jest.advanceTimersToNextTimer()
  await outcome
  expect(requests).toEqual(["/api/provider", "/api/model"])
  expect(failure).toMatchObject(pluginTimeout)
  expect(failure).toHaveProperty("httpStatus", 401)
})

test("reports a delayed model authorization error after the provider request loses transport", async () => {
  const model = Promise.withResolvers<Response>()

  const { requests, sync } = setup((path) => {
    if (path === "/api/provider") throw new TypeError("Failed to fetch")

    return model.promise
  })

  const result = Promise.allSettled([sync()])
  await flush()
  // oxlint-disable-next-line anti-slop-effect/no-manual-tagged-construction -- Wire response decoded by the real client.
  model.resolve(Response.json({ _tag: "UnauthorizedError", message: "Unauthorized" }, { status: 401 }))

  expect(await result).toMatchObject([{ status: "rejected", reason: { name: "UnauthorizedError", httpStatus: 401 } }])
  expect(requests).toEqual(["/api/provider", "/api/model"])
})
