import { afterAll, beforeAll, expect, test } from "bun:test"
import { chmod, copyFile, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { parseRunnerAuthStatus } from "../src/runner-auth"

const directory = await mkdtemp(path.join(tmpdir(), "multica-auth-"))
const wrapper = path.join(directory, "multica-codex-auth")

beforeAll(async () => {
  await copyFile(path.join(import.meta.dir, "../ops/multica-codex-auth"), wrapper)
  await chmod(wrapper, 0o755)
  const command = path.join(directory, "runner-auth")
  await writeFile(command, `#!/usr/bin/python3
import json, os, sys
if any(name.startswith("RUNNER_AUTH_") for name in os.environ):
    sys.exit(78)
print(json.dumps(sys.argv[1:], separators=(",", ":")), flush=True)
print(sys.stdin.read(), end="")
print("fixture stderr", file=sys.stderr)
sys.exit(23)
`)
  await chmod(command, 0o755)
})

afterAll(() => rm(directory, { recursive: true, force: true }))

test("Multica app-server forwards the exact stdio protocol, flags and exit status to the selected binding", () => {
  const args = ["app-server", "--listen", "stdio://", "-c", "example.value='two words'", "--enable", "fast_mode"]
  const child = Bun.spawnSync([wrapper, "fixture-runtime", ...args], { stdin: Buffer.from("RPC frame\n") })
  expect(child.exitCode).toBe(23)
  expect(child.stdout.toString()).toBe(JSON.stringify(["run", "--role", "runtime", "--binding", "fixture-runtime", "--", ...args]) + "\nRPC frame\n")
  expect(child.stderr.toString()).toBe("fixture stderr\n")
})

test("exact help and version use the pinned binary before authentication", () => {
  for (const arg of ["--help", "--version"]) {
    const child = Bun.spawnSync([wrapper, "fixture-runtime", arg])
    expect(JSON.parse(child.stdout.toString())).toEqual(["inspect", "--role", "runtime", "--binding", "fixture-runtime", "--", arg])
  }
})

test("login status delegates to the noninteractive check", () => {
  const child = Bun.spawnSync([wrapper, "fixture-runtime", "login", "status"])
  expect(JSON.parse(child.stdout.toString())).toEqual(["check", "--role", "runtime", "--binding", "fixture-runtime"])
})

test("the native adapter only admits Multica protocol and discovery commands", () => {
  for (const args of [["debug", "models"], ["debug", "models", "--bundled"]]) {
    const child = Bun.spawnSync([wrapper, "fixture-runtime", ...args])
    expect(JSON.parse(child.stdout.toString())).toEqual(["run", "--role", "runtime", "--binding", "fixture-runtime", "--", ...args])
  }
  for (const args of [[], ["login"], ["login", "--device-auth"], ["logout"], ["--version", "unexpected-fixture"],
    ["exec", "unexpected-fixture"], ["app-server", "--listen", "ws://localhost:3000"]]) {
    const child = Bun.spawnSync([wrapper, "fixture-runtime", ...args])
    expect(child.exitCode).toBe(64)
    expect(child.stdout.toString()).toBe("")
    expect(child.stderr.toString()).toBe("Multica Codex invocation is unsupported\n")
  }
})

test("a task cannot select another policy registry through its custom environment", () => {
  const child = Bun.spawnSync([wrapper, "fixture-runtime", "--version"], {
    env: { ...process.env, RUNNER_AUTH_REGISTRY: "/fixture/task-policy", RUNNER_AUTH_DEBUG: "fixture" },
  })
  expect(child.exitCode).toBe(23)
})

test("a missing or invalid fixed binding is refused without printing its value", () => {
  for (const args of [[], ["--version"], ["fixture/bad", "--help"]]) {
    const child = Bun.spawnSync([wrapper, ...args])
    expect(child.exitCode).toBe(64)
    expect(child.stderr.toString()).toBe("Multica Codex binding is required\n")
  }
})

test("SIGTERM reaches the same process after admission", async () => {
  const child = Bun.spawn([wrapper, "fixture-runtime", "app-server", "--listen", "stdio://"], {
    stdin: "pipe", stdout: "pipe", stderr: "pipe",
  })
  const reader = child.stdout.getReader()
  try {
    const first = await reader.read()
    expect(first.done).toBe(false)
    child.kill("SIGTERM")
    await child.exited
    expect(child.signalCode).toBe("SIGTERM")
  } finally {
    child.stdin.end()
    reader.releaseLock()
    child.kill()
  }
})

test("an incomplete installation fails without printing local paths or starting Codex directly", async () => {
  const incomplete = await mkdtemp(path.join(directory, "incomplete-"))
  await copyFile(wrapper, path.join(incomplete, "multica-codex-auth"))
  const child = Bun.spawnSync([path.join(incomplete, "multica-codex-auth"), "fixture-runtime", "--version"])
  expect(child.exitCode).toBe(75)
  expect(child.stderr.toString()).toBe("runner-auth (unverified)\n")
})

test.each([
  ["busy", 75],
  ["enrolling", 75],
  ["unverified", 75],
  ["blocked", 2],
  ["enrollment_required", 2],
] as const)("the eval probe accepts %s in both stderr formats", (status, exitCode) => {
  expect(parseRunnerAuthStatus(`runner-auth (${status})\n`, exitCode)).toBe(status)
  expect(parseRunnerAuthStatus(`runner-auth: ${status}\n`, exitCode)).toBe(status)
  expect(parseRunnerAuthStatus(`runner-auth (${status}\n`, exitCode)).toBeUndefined()
  expect(parseRunnerAuthStatus(`runner-auth (${status})\n`, 1)).toBeUndefined()
})
