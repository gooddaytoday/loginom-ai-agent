import { afterEach, describe, expect, test } from "bun:test"
import { get } from "node:http"
import { connect } from "node:net"
import { networkInterfaces } from "node:os"
import path from "node:path"
import { NetworkGate } from "../src/network-gate"
import { NetworkMode } from "../src/network-mode"

// Loopback is always open, so the servers answer on this machine's own network address.
const address = Object.values(networkInterfaces())
  .flatMap((entries) => entries ?? [])
  .find((entry) => entry.family === "IPv4" && !entry.internal)?.address
const cleanup: (() => void)[] = []
afterEach(() => cleanup.splice(0).reverse().forEach((stop) => stop()))

function server(answer: (request: Request) => Response | Promise<Response>) {
  const seen: { method: string; path: string; authorization: string | null; body: string }[] = []
  const http = Bun.serve({
    hostname: "0.0.0.0",
    port: 0,
    async fetch(request) {
      seen.push({
        method: request.method,
        path: new URL(request.url).pathname,
        authorization: request.headers.get("authorization"),
        body: await request.clone().text(),
      })
      return answer(request)
    },
  })
  cleanup.push(() => void http.stop(true))
  return { origin: `http://${address}:${http.port}`, seen }
}

async function gate(mode: NetworkMode.Mode, allowed: readonly string[] = [], folders: readonly string[] = []) {
  let snapshot: NetworkMode.Snapshot = { mode, allowed, managed: true, policy: { state: "absent", file: "" } }
  const live = NetworkMode.live(async () => snapshot, 10)
  await live.snapshot()
  const remove = NetworkGate.install(live, folders)
  cleanup.push(() => {
    remove()
    live[Symbol.dispose]()
  })
  return (next: Partial<NetworkMode.Snapshot>) => void (snapshot = { ...snapshot, ...next })
}

describe.skipIf(!address)("requests of the process", () => {
  test("the contour reaches the list and this computer, and nothing else sees a connection", async () => {
    const company = server(() => new Response("company"))
    const cloud = server(() => new Response("cloud"))
    const local = server(() => new Response("local"))
    await gate("closed", [company.origin])
    expect(await (await fetch(company.origin)).text()).toBe("company")
    expect(await (await fetch(local.origin.replace(address!, "127.0.0.1"))).text()).toBe("local")
    await expect(fetch(`${cloud.origin}/v1?key=secret`)).rejects.toThrow(cloud.origin)
    await expect(fetch(new Request(cloud.origin, { method: "POST", body: "x" }))).rejects.toBeInstanceOf(
      NetworkMode.ClosedError,
    )
    expect(() => fetch.preconnect(cloud.origin)).toThrow()
    expect(cloud.seen).toEqual([])
  })

  test("the Internet follows redirects as before", async () => {
    const cloud = server(() => new Response("cloud"))
    const start = server(() => Response.redirect(cloud.origin))
    await gate("online")
    expect(await (await fetch(start.origin)).text()).toBe("cloud")
  })

  test("a redirect inside the list passes; one that leaves it is stopped before the connection", async () => {
    const cloud = server(() => new Response("cloud"))
    const second = server(() => new Response("second"))
    const company = server((request) => {
      const { pathname } = new URL(request.url)
      if (pathname === "/out") return Response.redirect(cloud.origin)
      return new Response(null, { status: pathname === "/keep" ? 307 : 302, headers: { location: second.origin } })
    })
    await gate("closed", [company.origin, second.origin])
    const init = { method: "POST", body: "question", headers: { authorization: "Bearer key" } }
    expect(await (await fetch(`${company.origin}/in`, init)).text()).toBe("second")
    expect(await (await fetch(`${company.origin}/keep`, init)).text()).toBe("second")
    // The key belongs to the first server only; 302 turns a POST into a GET, 307 repeats it.
    expect(second.seen).toEqual([
      { method: "GET", path: "/", authorization: null, body: "" },
      { method: "POST", path: "/", authorization: null, body: "question" },
    ])
    await expect(fetch(`${company.origin}/out`)).rejects.toBeInstanceOf(NetworkMode.ClosedError)
    expect((await fetch(`${company.origin}/out`, { redirect: "manual" })).status).toBe(302)
    expect(cloud.seen).toEqual([])
  })

  test("closing the contour ends an answer that is still arriving", async () => {
    const cloud = server(
      () => new Response(new ReadableStream({ start: (stream) => stream.enqueue(new TextEncoder().encode("first")) })),
    )
    const change = await gate("online")
    const reader = (await fetch(cloud.origin)).body!.getReader()
    expect(new TextDecoder().decode((await reader.read()).value)).toBe("first")
    change({ mode: "closed" })
    await expect(reader.read()).rejects.toBeInstanceOf(NetworkMode.ClosedError)
    await expect(fetch(cloud.origin)).rejects.toBeInstanceOf(NetworkMode.ClosedError)
    expect(cloud.seen).toHaveLength(1)
  })

  test("an answer that came through a redirect ends with the server that sends it", async () => {
    const cloud = server(
      () => new Response(new ReadableStream({ start: (stream) => stream.enqueue(new TextEncoder().encode("first")) })),
    )
    const company = server(() => Response.redirect(cloud.origin))
    const change = await gate("online")
    const reader = (await fetch(company.origin)).body!.getReader()
    await reader.read()
    change({ mode: "closed", allowed: [company.origin] })
    await expect(reader.read()).rejects.toBeInstanceOf(NetworkMode.ClosedError)
  })

  test("Node's own connections stand behind the same gate", async () => {
    const company = server(() => new Response("company"))
    const cloud = server(() => new Response("cloud"))
    const change = await gate("online", [])
    const status = (origin: string) =>
      new Promise((resolve) => get(origin, (answer) => resolve(answer.statusCode)).once("error", resolve))
    const port = Number(new URL(cloud.origin).port)
    expect(await status(cloud.origin)).toBe(200)
    const open = connect({ host: address, port })
    await new Promise((resolve) => open.once("connect", resolve))
    const ended = new Promise((resolve) => open.once("error", resolve))
    change({ mode: "closed", allowed: [company.origin] })
    expect(await ended).toBeInstanceOf(NetworkMode.ClosedError)
    expect(await status(company.origin)).toBe(200)
    expect(await status(cloud.origin)).toBeInstanceOf(NetworkMode.ClosedError)
    expect(await new Promise((resolve) => connect(port, address).once("error", resolve))).toBeInstanceOf(
      NetworkMode.ClosedError,
    )
    expect(cloud.seen).toHaveLength(1)
  })

  test("the contour ignores a proxy from the environment", async () => {
    const proxy = server(() => new Response("proxy"))
    const company = server(() => new Response("company"))
    const names = ["HTTP_PROXY", "http_proxy"]
    const before = names.map((name) => process.env[name])
    for (const name of names) process.env[name] = proxy.origin
    cleanup.push(() =>
      names.forEach((name, index) => {
        if (before[index] === undefined) delete process.env[name]
        else process.env[name] = before[index]
      }),
    )
    await gate("closed", [company.origin])
    expect(await (await fetch(company.origin)).text()).toBe("company")
    expect(proxy.seen).toEqual([])
  })
})

test("a WebSocket is refused before it connects and gets a signal that ends it", async () => {
  const change = await gate("online")
  const signal = NetworkGate.admitNow("wss://api.example/v1")!
  change({ mode: "closed" })
  const deadline = Date.now() + 2_000
  while (!signal.aborted && Date.now() < deadline) await Bun.sleep(5)
  expect(signal.aborted).toBe(true)
  expect(() => NetworkGate.admitNow("wss://api.example/v1")).toThrow(NetworkMode.ClosedError)
})

test("the contour starts only the local programs the service needs", async () => {
  await gate("closed", [], ["/app/data"])
  const folder = (process.env.PATH ?? "").split(path.delimiter).find((entry) => path.isAbsolute(entry))!
  for (const allowed of ["rg", path.join(folder, "rg"), "/app/data/bin/rg", process.execPath])
    expect(NetworkGate.programRefusal(allowed)).toBeUndefined()
  for (const refused of ["bash", "/bin/sh", "powershell.exe", "curl", "npx", "az", "claude", "ssh", "/project/rg"])
    expect(NetworkGate.programRefusal(refused)).toBeInstanceOf(NetworkGate.FeatureClosedError)
  expect(NetworkGate.refusal("npm")?.message).toBe("Недоступно в закрытом контуре: npm.")
})

// Reading or writing a project's files, git starts the filters and hooks the project names.
test.each([
  ["--version", true],
  ["rev-parse --git-dir", true],
  ["--no-optional-locks -c core.fsmonitor=false symbolic-ref HEAD", true],
  ["remote get-url origin", true],
  ["worktree list --porcelain", true],
  ["--git-dir /app/data/snapshot/1 --work-tree /project add --all", true],
  ["--git-dir /app/data/snapshot/1 --work-tree /project checkout -- file", true],
  ["--git-dir /project/.git --work-tree /project check-ignore --no-index file", true],
  ["--no-optional-locks -c core.fsmonitor=false diff --no-ext-diff HEAD", false],
  ["status --porcelain=v1", false],
  ["worktree add ../copy", false],
  ["reset --hard HEAD", false],
  ["--git-dir /project/.git --work-tree /project diff-files", false],
  ["--git-dir /app/database/.git status", false],
  ["--git-dir /app/data/snapshot/1 fetch --all", false],
  ["remote update", false],
  ["clone https://git.example/x", false],
  ["lfs pull", false],
])("git %s is allowed in the contour: %p", async (line, allowed) => {
  await gate("closed", [], ["/app/data"])
  expect(NetworkGate.programRefusal("git", line.split(" ")) === undefined).toBe(allowed)
})

test.each([
  ["\\\\files.example\\share\\a.txt", "C:\\project", true],
  ["//files.example/share/a.txt", "C:\\project", true],
  ["\\\\?\\UNC\\files.example\\share\\a.txt", "C:\\project", true],
  ["\\\\files.example@SSL\\DavWWWRoot\\a.txt", "C:\\project", true],
  ["\\\\FILES.example\\Share\\a.txt", "\\\\files.example\\share\\project", false],
  ["\\\\other.example\\share\\a.txt", "\\\\files.example\\share\\project", true],
  ["C:\\project\\a.txt", "C:\\project", false],
  ["\\\\?\\C:\\project\\a.txt", "C:\\project", false],
])("a network folder %s of the project %s is refused: %p", async (target, project, refused) => {
  await gate("closed")
  expect(NetworkGate.shareRefusal(target, project, "win32") instanceof NetworkGate.FeatureClosedError).toBe(refused)
  expect(NetworkGate.shareRefusal(target, project, "linux")).toBeUndefined()
})

test("back on the Internet, the process gets its proxy and its git back", async () => {
  const names = ["NO_PROXY", "GIT_ALLOW_PROTOCOL", "GIT_CONFIG_GLOBAL"]
  const values = () => names.map((name) => process.env[name])
  const before = values()
  const change = await gate("online")
  const settled = async (expected: string) => {
    const deadline = Date.now() + 2_000
    while (JSON.stringify(values()) !== expected && Date.now() < deadline) await Bun.sleep(5)
    expect(JSON.stringify(values())).toBe(expected)
  }
  change({ mode: "closed" })
  await settled(JSON.stringify(["*", "file", "/dev/null"]))
  change({ mode: "online" })
  await settled(JSON.stringify(before))
})

test("only a provider with an allowed address stays", async () => {
  await gate("closed", ["http://model.example:8000", "https://chatgpt.com"])
  const provider = (id: string, baseURL?: string) => NetworkGate.providerClosed({ id, settings: { baseURL } })
  expect(provider("company", "http://model.example:8000/v1")).toBe(false)
  expect(provider("local", "http://127.0.0.1:11434/v1")).toBe(false)
  expect(provider("openai")).toBe(false)
  expect(provider("openai", "https://proxy.example/v1")).toBe(true)
  expect(provider("anthropic")).toBe(true)
  expect(provider("amazon-bedrock")).toBe(true)
  // Their sign-in goes to other servers, even when the address itself is allowed.
  expect(provider("amazon-bedrock", "http://model.example:8000")).toBe(true)
  expect(
    NetworkGate.providerClosed({
      id: "own",
      package: "@opencode/ai/providers/google-vertex",
      settings: { baseURL: "http://model.example:8000" },
    }),
  ).toBe(true)
  expect(provider("azure", "https://${AZURE}.example/v1")).toBe(true)
})

test("a later gate takes the place of the first, whose environment does not stay", async () => {
  const before = process.env.NO_PROXY
  await gate("closed")
  expect(process.env.NO_PROXY).toBe("*")
  await gate("online")
  expect(process.env.NO_PROXY).toBe(before)
  expect(NetworkGate.closed()).toBe(false)
  cleanup.shift()!()
  // The first owner leaves after it was replaced: the second gate stays.
  expect(NetworkGate.admitNow("https://api.example")).toBeInstanceOf(AbortSignal)
})

test("without a gate nothing changes", () => {
  expect(NetworkGate.closed()).toBe(false)
  expect(NetworkGate.refusal("npm")).toBeUndefined()
  expect(NetworkGate.programRefusal("bash")).toBeUndefined()
  expect(NetworkGate.providerClosed({ id: "anthropic" })).toBe(false)
  expect(NetworkGate.admitNow("https://api.example")).toBeUndefined()
})
