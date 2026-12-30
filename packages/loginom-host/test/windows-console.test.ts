import { expect, test } from "bun:test"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

// Windows opens a console for a program the service starts, and closing that window ends the program. Only Windows
// shows it, so this asks what the service requests, in a process of its own: `fork` is replaced there.
test("the Host and its workers ask Windows for no console window", async () => {
  const directory = await mkdtemp(join(tmpdir(), "windows-console-"))
  try {
    const source = (name: string) => JSON.stringify(fileURLToPath(new URL(`../src/${name}.ts`, import.meta.url)))
    const script = `
      import { mock } from "bun:test"
      import * as real from "node:child_process"
      const asked = []
      mock.module("node:child_process", () => ({
        ...real,
        fork: (entry, _args, options) => {
          asked.push([entry, options.windowsHide])
          throw new Error("not started")
        },
      }))
      const root = ${JSON.stringify(directory)}
      const { launchNodeHost } = await import(${source("node-client")})
      const { superviseKnowledge } = await import(${source("supervisor")})
      await launchNodeHost({ node: "/node", entry: "/host", root, resources: root, headless: true }).catch(() => {})
      await superviseKnowledge({ node: "/node", entry: "/worker", stateDir: root, generation: 1, helpRoot: root }).catch(() => {})
      console.log(JSON.stringify(asked))
    `
    const child = Bun.spawn([process.execPath, "-e", script], {
      cwd: fileURLToPath(new URL("..", import.meta.url)),
      stderr: "inherit",
    })
    expect(JSON.parse(await new Response(child.stdout).text())).toEqual([
      ["/host", true],
      ["/worker", true],
    ])
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})
