import { expect, test } from "bun:test"

test("service exit observation reads the real child exit code even when the child has already exited", () => {
  const module = new URL("./service-exits.ts", import.meta.url).href

  const script = `
    import { spawn } from "node:child_process"
    import { once } from "node:events"
    import { observeServiceExits } from ${JSON.stringify(module)}
    const observer = observeServiceExits()
    const child = spawn(process.execPath, ["-e", "process.exit(27)", "--", "serve", "--service"])
    await once(child, "exit")
    const status = await new Promise((resolve) => {
      const cleanup = observer.watch(child.pid, (result) => {
        cleanup()
        resolve(result)
      })
    })
    observer.close()
    process.stdout.write(JSON.stringify({ pid: child.pid, status }))
  `

  const child = Bun.spawnSync([process.env.LOGINOM_AI_AGENT_TEST_NODE ?? "node", "--input-type=module", "-e", script])
  expect(child.stderr.toString()).toBe("")
  expect(child.exitCode).toBe(0)
  const { pid, status } = JSON.parse(child.stdout.toString())
  expect(status).toEqual({ pid, exitCode: 27, signal: null })
})
