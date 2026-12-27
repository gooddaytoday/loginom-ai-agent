import { describe, expect, test } from "bun:test"
import { once } from "node:events"
import { createServer } from "node:http"
import { checkHealth, createSidecarHealthCheck } from "./sidecar-health"

describe("sidecar health polling", () => {
  test("stops polling and aborts in-flight check when process exits before healthy", async () => {
    const exit = Promise.withResolvers<number>()
    const signals: AbortSignal[] = []
    const checks = { count: 0 }
    const health = createSidecarHealthCheck({
      intervalMs: 10,
      timeoutMs: 5_000,
      exit: exit.promise,
      check: (signal) => {
        checks.count += 1
        signals.push(signal)
        return new Promise<boolean>(() => undefined)
      },
    })

    await Bun.sleep(25)
    expect(checks.count).toBe(1)
    expect(signals[0]?.aborted).toBe(false)

    exit.resolve(1)
    await expect(health.wait).rejects.toThrow("Sidecar exited before health check passed with code 1")
    expect(signals[0]?.aborted).toBe(true)

    const countAtExit = checks.count
    await Bun.sleep(60)
    expect(checks.count).toBe(countAtExit)
  })

  test("stops polling and aborts in-flight check when cancelled explicitly", async () => {
    const exit = Promise.withResolvers<number>()
    const signals: AbortSignal[] = []
    const checks = { count: 0 }
    const health = createSidecarHealthCheck({
      intervalMs: 10,
      timeoutMs: 5_000,
      exit: exit.promise,
      check: (signal) => {
        checks.count += 1
        signals.push(signal)
        return new Promise<boolean>(() => undefined)
      },
    })

    await Bun.sleep(25)
    expect(checks.count).toBe(1)

    health.cancel()
    await expect(health.wait).rejects.toThrow("Sidecar health check cancelled")
    expect(signals[0]?.aborted).toBe(true)

    const countAtCancel = checks.count
    await Bun.sleep(60)
    expect(checks.count).toBe(countAtCancel)
  })

  test("stops polling and aborts in-flight check when timeout expires", async () => {
    const exit = Promise.withResolvers<number>()
    const signals: AbortSignal[] = []
    const checks = { count: 0 }
    const health = createSidecarHealthCheck({
      intervalMs: 10,
      timeoutMs: 35,
      exit: exit.promise,
      check: (signal) => {
        checks.count += 1
        signals.push(signal)
        return new Promise<boolean>(() => undefined)
      },
    })

    await expect(health.wait).rejects.toThrow("Sidecar health check timed out after 35ms")
    expect(signals[0]?.aborted).toBe(true)

    const countAtTimeout = checks.count
    await Bun.sleep(60)
    expect(checks.count).toBe(countAtTimeout)
  })

  test("resolves when healthy and ignores subsequent exit or cancel", async () => {
    const exit = Promise.withResolvers<number>()
    const checks = { count: 0 }
    const health = createSidecarHealthCheck({
      intervalMs: 5,
      timeoutMs: 5_000,
      exit: exit.promise,
      check: async () => {
        checks.count += 1
        return checks.count >= 2
      },
    })

    await health.wait
    expect(checks.count).toBe(2)

    exit.resolve(0)
    health.cancel()
    await Bun.sleep(30)
    expect(checks.count).toBe(2)
  })

  test("checkHealth returns false immediately when signal is already aborted", async () => {
    const requests: string[] = []
    const server = createServer((req, res) => {
      requests.push(req.url ?? "")
      res.writeHead(200)
      res.end("ok")
    })
    server.listen(0, "127.0.0.1")
    await once(server, "listening")
    const address = server.address()
    const port = address && typeof address !== "string" ? address.port : 0
    try {
      const controller = new AbortController()
      controller.abort()
      expect(await checkHealth(`http://127.0.0.1:${port}`, "fixture-password", controller.signal)).toBe(false)
      expect(requests).toEqual([])
    } finally {
      server.close()
    }
  })

  test("checkHealth stops before the second endpoint when aborted mid-request", async () => {
    const requests: string[] = []
    const controller = new AbortController()
    const server = createServer((req, res) => {
      requests.push(req.url ?? "")
      controller.abort()
      setTimeout(() => {
        res.writeHead(500)
        res.end("err")
      }, 20)
    })
    server.listen(0, "127.0.0.1")
    await once(server, "listening")
    const address = server.address()
    const port = address && typeof address !== "string" ? address.port : 0
    try {
      expect(await checkHealth(`http://127.0.0.1:${port}`, "fixture-password", controller.signal)).toBe(false)
      expect(requests).toEqual(["/api/health"])
    } finally {
      server.close()
    }
  })
})
