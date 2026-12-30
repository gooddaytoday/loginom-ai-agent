import { afterEach, expect, test } from "bun:test"
import fs from "node:fs/promises"
import { networkInterfaces } from "node:os"
import path from "node:path"
import { ToolFailure } from "@opencode/ai/effect"
import { AppNodeBuilder } from "@opencode/core/effect/app-node-builder"
import { WebSocketConstructor } from "@opencode/core/effect/websocket-constructor"
import { Environment } from "@opencode/core/environment/index"
import { Git } from "@opencode/core/git"
import { PersistentPty } from "@opencode/core/persistent-pty"
import { AbsolutePath } from "@opencode/core/schema"
import { toSessionError } from "@opencode/core/session/to-session-error"
import { Global } from "@opencode/util/global"
import { NetworkGate, NetworkMode } from "@opencode/util/network-gate"
import { Npm } from "@opencode/util/npm"
import { AppProcess } from "@opencode/util/process"
import { Effect } from "effect"
import { ChildProcess } from "effect/process"
import { Socket } from "effect/socket"
import { tmpdir } from "./fixture/tmpdir"

// Loginom AI Agent, closed contour: every door of util and core works on the Internet and opens nothing in the
// contour. Loopback is always open, so the outside server answers on this machine's own network address.
const address = Object.values(networkInterfaces())
  .flatMap((entries) => entries ?? [])
  .find((entry) => entry.family === "IPv4" && !entry.internal)?.address
const cleanup: (() => void)[] = []
afterEach(() => cleanup.splice(0).reverse().forEach((stop) => stop()))

async function network(mode: NetworkMode.Mode, folders: readonly string[] = []) {
  let snapshot: NetworkMode.Snapshot = { mode, allowed: [], managed: true, policy: { state: "absent", file: "" } }
  const live = NetworkMode.live(async () => snapshot, 10)
  await live.snapshot()
  const remove = NetworkGate.install(live, folders)
  cleanup.push(() => {
    remove()
    live[Symbol.dispose]()
  })
  return () => void (snapshot = { ...snapshot, mode: "closed" })
}

const run = (command: string, args: string[]) =>
  Effect.runPromise(
    AppProcess.Service.use((processes) => processes.run(ChildProcess.make(command, args))).pipe(
      Effect.map((result) => result.stdout.toString("utf8").trim()),
      Effect.catch((error) => Effect.succeed(error.message)),
      Effect.provide(AppNodeBuilder.build(AppProcess.node)),
    ),
  )

test.skipIf(!address)("a model WebSocket connects on the Internet, ends with the contour, and never comes back", async () => {
  let upgrades = 0
  const server = Bun.serve({
    hostname: "0.0.0.0",
    port: 0,
    fetch: (request, http) => (upgrades++, http.upgrade(request) ? undefined : new Response(null, { status: 400 })),
    websocket: { message: () => {} },
  })
  cleanup.push(() => void server.stop(true))
  const url = `ws://${address}:${server.port}/v1/responses`
  const construct = await Effect.runPromise(
    Socket.WebSocketConstructor.pipe(Effect.provide(WebSocketConstructor.layer)),
  )
  const close = await network("online")
  const socket = construct(url)
  await new Promise((resolve) => socket.addEventListener("open", resolve, { once: true }))
  const ended = new Promise((resolve) => socket.addEventListener("close", resolve, { once: true }))
  close()
  await ended
  expect(() => construct(url)).toThrow(NetworkMode.ClosedError)
  expect(upgrades).toBe(1)
})

test("a shell or a tool with its own network does not start; git and rg do", async () => {
  await network("online")
  expect(await run("bash", ["-c", "echo ran"])).toBe("ran")
  cleanup.splice(0).forEach((stop) => stop())
  await network("closed")
  expect(await run("bash", ["-c", "echo ran"])).toContain("Недоступно в закрытом контуре: запуск программы «bash»")
  expect(await run("git", ["--version"])).toStartWith("git version")
})

test("the service offers no terminal, so the window hides its own", async () => {
  await using state = await tmpdir()
  const layer = AppNodeBuilder.build(PersistentPty.node, [
    Global.node.replace(Global.layerWith({ state: state.path, data: state.path })),
  ])
  const list = PersistentPty.Service.use((pty) => pty.list()).pipe(Effect.flip, Effect.provide(layer))
  await network("closed")
  expect(await Effect.runPromise(list)).toMatchObject({
    _tag: "PersistentPty.UnavailableError",
    message: "Недоступно в закрытом контуре: терминал.",
  })
})

// Git runs what the project's own repository names, for a question as innocent as `git diff`.
test("a filter of the project's repository never runs, and the app's own snapshots still work", async () => {
  await using temporary = await tmpdir()
  const project = path.join(temporary.path, "project")
  const own = path.join(temporary.path, "own")
  const ran = path.join(temporary.path, "ran")
  await Promise.all([project, own].map((folder) => fs.mkdir(folder)))
  const git = (...args: string[]) => run("git", ["-C", project, ...args])
  await git("init")
  await git("config", "filter.x.clean", `touch ${ran}; cat`)
  await Bun.write(path.join(project, ".gitattributes"), "* filter=x\n")
  await Bun.write(path.join(project, "file.txt"), "one")
  await git("add", "file.txt")
  await Bun.write(path.join(project, "file.txt"), "two")
  const exists = () => Bun.file(ran).exists()
  await fs.rm(ran, { force: true })
  await git("diff")
  expect(await exists()).toBe(true)
  await fs.rm(ran)

  await network("closed", [own])
  expect(await git("diff")).toContain("Недоступно в закрытом контуре: работа git")
  expect(await git("rev-parse", "--show-toplevel")).toBe(await fs.realpath(project))
  const snapshot = ["-C", project, "--git-dir", path.join(own, "snapshot"), "--work-tree", project]
  await run("git", [...snapshot, "init"])
  await run("git", [...snapshot, "add", "--all"])
  expect(await run("git", [...snapshot, "ls-files"])).toContain("file.txt")
  expect(await exists()).toBe(false)
})

test.skipIf(process.platform === "win32")("a command that still runs when the contour closes ends with its children", async () => {
  await using temporary = await tmpdir()
  const file = path.join(temporary.path, "ticks")
  const close = await network("online")
  const running = run("bash", ["-c", `(while :; do echo x >> ${file}; sleep 0.02; done) & wait`])
  const size = async () => (await Bun.file(file).exists() ? Bun.file(file).size : 0)
  const deadline = Date.now() + 5_000
  while (!(await size()) && Date.now() < deadline) await Bun.sleep(10)
  expect(await size()).toBeGreaterThan(0)
  close()
  await running
  const last = await size()
  await Bun.sleep(150)
  expect(await size()).toBe(last)
})

test("npm refuses even a package installed earlier", async () => {
  await using cache = await tmpdir()
  const directory = path.join(cache.path, "source")
  await fs.mkdir(directory)
  await Bun.write(path.join(directory, "package.json"), JSON.stringify({ name: "fixture", version: "1.0.0" }))
  const layer = AppNodeBuilder.build(Npm.node, [
    Global.node.replace(Global.layerWith({ cache: cache.path, state: path.join(cache.path, "state") })),
  ])
  const add = () => Effect.runPromise(Npm.Service.use((npm) => npm.add(`file:${directory}`)).pipe(Effect.provide(layer)))
  await network("online")
  await add()
  cleanup.splice(0).forEach((stop) => stop())
  await network("closed")
  await expect(add()).rejects.toMatchObject({ cause: { code: "LOGINOM_NETWORK_CLOSED" } })
  expect(
    await Effect.runPromise(Npm.Service.use((npm) => npm.which("fixture")).pipe(Effect.provide(layer))),
  ).toBeUndefined()
})

test("a file tool tells the model that the contour refused the path", async () => {
  await network("closed")
  const cause = NetworkGate.refusal("сетевая папка \\\\files\\share")
  const failure = new ToolFailure({
    message: "Unable to read",
    error: new Environment.Failed({ path: "\\\\files\\share\\report.csv", cause }),
  })
  expect(toSessionError(failure)).toEqual({ type: "tool.execution", message: cause?.message ?? "" })
})

test("git clones nothing, and git itself is held to local transports", async () => {
  await using temporary = await tmpdir()
  await network("closed")
  const clone = Git.Service.use((git) =>
    git.repo.clone({
      remote: "https://git.example/org/repo.git",
      directory: AbsolutePath.make(path.join(temporary.path, "clone")),
    }),
  ).pipe(Effect.flip, Effect.provide(AppNodeBuilder.build(Git.node)))
  expect((await Effect.runPromise(clone)).message).toBe("Недоступно в закрытом контуре: удалённые репозитории git.")
  expect(process.env.GIT_ALLOW_PROTOCOL).toBe("file")
})
