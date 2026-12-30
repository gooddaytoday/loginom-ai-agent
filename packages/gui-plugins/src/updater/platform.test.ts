import { expect, mock, test } from "bun:test"
import { EventEmitter } from "node:events"
import { Effect, Exit, Scope } from "effect"
import type { UpdateSource } from "../update-feed"

// Owner decision policy-feed-redirects, the wiring half: signed-feed.test.ts covers `updateTargetAllowed` itself; these
// tests fail when platform.ts stops filtering the updater session or update-request.ts stops refusing redirects.
// Electron's session and net are replaced by in-memory fakes; electron-updater stays real and reaches them through
// `require("electron")`, so the filter is observed on the session its own installer download uses.

type Reply = { location: string } | { status: number; body?: string }

type Filter = (details: { url: string }, callback: (response: { cancel?: boolean }) => void) => void

const requests: FakeRequest[] = []

const network = { reply: (_url: string): Reply => ({ status: 404 }) }

class FakeRequest extends EventEmitter {
  readonly followed: string[] = []
  pending = ""

  constructor(readonly options: { url: string; session: unknown; redirect: string }) {
    super()
  }

  setHeader() {}

  abort() {}

  end() {
    this.respond(this.options.url)
  }

  followRedirect() {
    this.followed.push(this.pending)
    this.respond(this.pending)
  }

  respond(url: string) {
    const reply = network.reply(url)

    if ("location" in reply) {
      this.pending = reply.location
      this.emit("redirect", 302, "GET", reply.location, {})

      return
    }

    const response = Object.assign(new EventEmitter(), { statusCode: reply.status })
    this.emit("response", response)

    if (reply.body) response.emit("data", Buffer.from(reply.body))
    response.emit("end")
  }
}

class FakeSession {
  filter: Filter | null | undefined

  readonly webRequest = {
    onBeforeRequest: (_urls: { urls: string[] } | null, filter: Filter | null = null) => {
      this.filter = filter
    },
    onCompleted: () => undefined,
    onErrorOccurred: () => undefined,
  }

  constructor(readonly partition: string) {}

  async setProxy() {}

  async closeAllConnections() {}
}

const electron = {
  app: { getVersion: () => "0.5.0", getName: () => "loginom-ai-agent", isPackaged: false },
  autoUpdater: new EventEmitter(),
  shell: {},
  net: {
    request: (options: { url: string; session: unknown; redirect: string }) => {
      const request = new FakeRequest(options)
      requests.push(request)

      return request
    },
  },
  session: {
    partitions: new Map<string, FakeSession>(),
    fromPartition(partition: string) {
      const existing = this.partitions.get(partition)

      if (existing) return existing

      const created = new FakeSession(partition)
      this.partitions.set(partition, created)

      return created
    },
  },
}

mock.module("electron", () => ({ ...electron, default: electron }))

const { make } = await import("./platform")

const { updateRequest } = await import("../update-request")

const { session } = await import("electron")

const policy = {
  kind: "policy",
  feed: "https://corp.example.test/loginom/stable/",
  base: "https://corp.example.test/loginom/",
} satisfies UpdateSource

const github = {
  kind: "github",
  api: "https://api.github.example.test/repos/loginom/agent/releases",
  download: "https://github.example.test/loginom/agent/releases/download/",
  channel: "stable",
} satisfies UpdateSource

const cdn = "https://release-assets.githubusercontent.example.test/1/latest.yml?sig=fixture"

const inside = [`${policy.feed}latest.yml`, `${policy.base}releases/0.5.1/loginom-ai-agent-0.5.1-win-x64.exe`]

const outside = [
  "https://other.example.test/files/loginom-ai-agent-0.5.1-win-x64.exe",
  "https://corp.example.test/outside/loginom-ai-agent-0.5.1-win-x64.exe",
  "https://corp.example.test/loginom-x/stable/latest.yml",
]

// Chromium calls the filter before every request of the session, the target of each redirect hop included.
function cancelled(target: FakeSession | undefined, urls: string[]) {
  return urls.filter((url) => {
    const responses: Array<{ cancel?: boolean }> = []
    target?.filter?.({ url }, (response) => responses.push(response))

    return responses.some((response) => response.cancel)
  })
}

test("UPDATE-01: the updater session refuses requests and redirects outside a machine-policy feed", async () => {
  const scope = Scope.makeUnsafe()
  let source: UpdateSource = policy

  const platform = await Effect.runPromise(
    make(
      async () => ({
        channel: "stable",
        feed: source.kind === "policy" ? source.feed : undefined,
        network: "online",
        blocked: undefined,
        enabled: true,
        sources: [source],
      }),
      "prod",
      () => false,
    ).pipe(Scope.provide(scope)),
  )

  requests.length = 0
  network.reply = (url) => (url.startsWith(policy.feed) ? { location: outside[0] } : { status: 404 })

  expect((await Effect.runPromise(Effect.flip(platform.checkForUpdate))).message).toBe(
    "LOGINOM_UPDATE_REDIRECT_INVALID",
  )
  // electron-updater's own `netSession`, which also carries its installer download.
  const updater = electron.session.partitions.get("electron-updater")
  expect(requests.map((request) => [request.options.session, request.options.redirect, request.followed])).toEqual([
    [updater, "manual", []],
  ])
  expect(cancelled(updater, [...inside, ...outside])).toEqual(outside)

  source = github
  requests.length = 0
  network.reply = (url) => {
    if (url === `${github.api}/latest`)
      return { status: 200, body: JSON.stringify({ tag_name: "v0.5.1", draft: false, prerelease: false }) }

    if (url.startsWith(github.download)) return { location: cdn }

    return { status: 404 }
  }

  expect(await Effect.runPromise(platform.checkForUpdate)).toBeUndefined()
  expect(requests.map((request) => request.followed)).toEqual([[], [cdn]])
  expect(cancelled(updater, [cdn, ...outside])).toEqual([])

  await Effect.runPromise(Scope.close(scope, Exit.void))
  expect(updater?.filter).toBeNull()
})

test.each([
  {
    name: "a machine-policy feed refuses a redirect outside it",
    source: policy,
    location: outside[1],
    followed: false,
  },
  { name: "a machine-policy feed follows a redirect inside it", source: policy, location: inside[1], followed: true },
  {
    name: "GitHub without a machine policy follows a redirect to its CDN",
    source: github,
    location: cdn,
    followed: true,
  },
] satisfies Array<{ name: string; source: UpdateSource; location: string; followed: boolean }>)(
  "UPDATE-01: on a session without the filter (WSL archive), $name",
  (scenario) => {
    const errors: string[] = []
    network.reply = (url) => (url === scenario.location ? { status: 404 } : { location: scenario.location })

    const request = updateRequest(
      `${scenario.source.kind === "github" ? scenario.source.download : scenario.source.feed}asset`,
      session.fromPartition("loginom-wsl-downloads"),
      scenario.source,
      () => undefined,
    )

    request.on("error", (error) => errors.push(error.message))
    request.end()

    expect(electron.session.partitions.get("loginom-wsl-downloads")?.filter).toBeUndefined()
    expect(errors).toEqual(scenario.followed ? [] : ["LOGINOM_UPDATE_REDIRECT_INVALID"])
    expect(requests.at(-1)?.followed).toEqual(scenario.followed ? [scenario.location] : [])
  },
)
