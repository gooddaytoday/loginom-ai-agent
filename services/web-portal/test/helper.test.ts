import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { connectHelper } from "../src/places"

const shared = { directory: "", requests: [] as string[], frozen: false, code: 0, stop: async () => {} }
const containers = new Map([["agent-place-2", "healthy"], ["agent-place-3", ""], ["loginom-release-server", "healthy"]])

beforeAll(async () => {
  shared.directory = await mkdtemp(join(tmpdir(), "helper-"))
  // Docker as the helper sees it. The answer to a started command ends together with the command.
  const docker = Bun.serve({
    unix: join(shared.directory, "docker.sock"),
    fetch(request) {
      const path = new URL(request.url).pathname
      shared.requests.push(`${request.method} ${path}`)
      const name = path.split("/")[2] ?? ""
      if (path === "/exec/e1/start") return shared.frozen ? new Promise(() => {}) : new Response("")
      if (path === "/exec/e1/json")
        return Response.json(shared.frozen ? { Running: true, ExitCode: null } : { Running: false, ExitCode: shared.code })
      if (!containers.has(name)) return new Response(null, { status: 404 })
      if (path.endsWith("/exec")) return Response.json({ Id: "e1" }, { status: 201 })
      if (request.method === "POST") return new Response(null, { status: 204 })
      const health = containers.get(name)
      return Response.json({ State: { Running: Boolean(health), Health: { Status: health } } })
    },
  })
  const socket = join(shared.directory, "helper.sock")
  const child = Bun.spawn([process.execPath, `${import.meta.dir}/../src/helper.ts`], {
    env: { HELPER_SOCKET: socket, DOCKER_SOCKET: join(shared.directory, "docker.sock"), PORTAL_PLACES: "2,3", HELPER_PATIENCE: "100" },
    stdout: "pipe",
    stderr: "inherit",
  })
  // It says so once it listens.
  await child.stdout.getReader().read()
  shared.stop = async () => {
    child.kill()
    await child.exited
    await docker.stop(true)
  }
})
afterAll(async () => {
  await shared.stop()
  await rm(shared.directory, { recursive: true, force: true })
})
beforeEach(() => Object.assign(shared, { requests: [], frozen: false, code: 0 }))

const helper = () => connectHelper(join(shared.directory, "helper.sock"))
const stops = () => shared.requests.filter((request) => request.startsWith("POST") && request.endsWith("/stop"))

test("tells which places answer", async () => {
  expect(await helper().states()).toEqual(new Map([[2, "running"], [3, "stopped"]]))
})

test("does not stop a place where the agent works, unless told to", async () => {
  shared.code = 3
  expect(await helper().stop(2, false)).toBe(false)
  expect(stops()).toEqual([])
  expect(await helper().stop(2, true)).toBe(true)
  expect(stops()).toEqual(["POST /containers/agent-place-2/stop"])
})

test("stops a place where the agent rests or does not answer", async () => {
  for (const code of [0, 1]) {
    shared.code = code
    expect(await helper().stop(2, false)).toBe(true)
  }
  expect(stops()).toHaveLength(2)
})

test("waits only so long for a frozen place and takes it for a working one", async () => {
  shared.frozen = true
  expect(await helper().stop(2, false)).toBe(false)
  expect(await helper().stop(2, true)).toBe(true)
})

test("knows no container but the places", async () => {
  const ask = (path: string, method = "POST") =>
    fetch(`http://helper${path}`, { unix: join(shared.directory, "helper.sock"), method })
  for (const path of [
    "/places/1/stop", "/places/loginom-release-server/stop", "/places/..%2Floginom-release-server/stop", "/places/2/exec",
    "/places/2/constructor", "/places/2.5/stop", "/containers/loginom-release-server/stop",
  ])
    expect([path, (await ask(path)).status]).toEqual([path, 404])
  expect(shared.requests).toEqual([])
})
