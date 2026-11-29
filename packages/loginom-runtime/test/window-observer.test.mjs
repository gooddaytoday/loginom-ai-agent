import assert from "node:assert/strict"
import { EventEmitter, once } from "node:events"
import test from "node:test"
import { observeLoginomWindow } from "../src/window-observer.mjs"

test("a headed window reports package, minimize, busy and native close on the same opening", async (t) => {
  const controller = new AbortController()
  const deadline = setTimeout(() => controller.abort(Error("Window observation timed out")), 5000)
  t.after(() => {
    clearTimeout(deadline)
    controller.abort()
  })
  const events = new EventEmitter()
  const openedAt = 123
  const packageInfo = { name: "Sales", path: "/user/Sales.lgp" }
  const detach = t.mock.fn(async () => {})
  let windowState = "normal"
  let busy = false
  const blockedRead = Promise.withResolvers()
  const readStarted = Promise.withResolvers()
  const page = new EventEmitter()
  page.isClosed = () => false
  page.context = () => ({
    async newCDPSession() {
      return {
        async send(method) {
          assert.equal(method, "Browser.getWindowForTarget")
          return { bounds: { windowState } }
        },
        detach,
      }
    },
  })
  const snapshots = []
  const update = observeLoginomWindow({
    page,
    openedAt,
    busy: () => busy,
    async readPackage() {
      if (windowState === "normal") return packageInfo
      readStarted.resolve()
      return blockedRead.promise
    },
    publish(snapshot) {
      snapshots.push(snapshot)
      events.emit("snapshot", snapshot)
    },
    signal: controller.signal,
  }, 1)
  const next = () => once(events, "snapshot", { signal: controller.signal })
  const open = { openedAt, state: "open", package: packageInfo }
  assert.deepEqual(snapshots, [{ ...open, package: null }])
  assert.deepEqual(await next(), [open])

  windowState = "minimized"
  const minimized = { ...open, state: "minimized" }
  assert.deepEqual(await next(), [minimized])
  await readStarted.promise
  busy = true
  update()
  assert.deepEqual(snapshots.at(-1), { ...open, state: "busy" })
  busy = false
  update()
  assert.deepEqual(snapshots.at(-1), minimized)
  page.emit("close")
  assert.equal(snapshots.at(-1), null)
  const count = snapshots.length
  blockedRead.resolve(null)
  await blockedRead.promise
  await Promise.resolve()
  assert.equal(snapshots.length, count)
  assert.equal(detach.mock.callCount(), 1)
})

test("an unreadable package keeps its last name and path until closure is confirmed", async (t) => {
  const controller = new AbortController()
  const deadline = setTimeout(() => controller.abort(Error("Package observation timed out")), 5000)
  t.after(() => {
    clearTimeout(deadline)
    controller.abort()
  })
  const page = new EventEmitter()
  page.isClosed = () => false
  page.context = () => ({
    async newCDPSession() {
      return { send: async () => ({ bounds: { windowState: "normal" } }), detach: async () => {} }
    },
  })
  const events = new EventEmitter()
  const next = (event) => once(events, event, { signal: controller.signal })
  const packageInfo = { name: "Sales", path: "/user/Sales.lgp" }
  const confirmation = Promise.withResolvers()
  const reads = [
    async () => packageInfo,
    async () => undefined,
    async () => { throw Error("Browser read failed") },
    async () => {
      events.emit("waitingForClose")
      return confirmation.promise
    },
  ]
  const snapshots = []
  const waitingForClose = next("waitingForClose")
  observeLoginomWindow({
    page,
    openedAt: 123,
    busy: () => false,
    readPackage: () => reads.shift()?.() ?? Promise.resolve(undefined),
    publish(snapshot) {
      snapshots.push(snapshot)
      events.emit("snapshot", snapshot)
    },
    signal: controller.signal,
  }, 1)
  await waitingForClose
  const empty = { openedAt: 123, state: "open", package: null }
  assert.deepEqual(snapshots, [empty, { ...empty, package: packageInfo }])

  const closed = next("snapshot")
  confirmation.resolve(null)
  assert.deepEqual(await closed, [empty])
})

for (const hang of ["session creation", "bounds request"]) {
  test(`package updates continue during stalled CDP ${hang}`, async (t) => {
    const controller = new AbortController()
    const deadline = setTimeout(() => controller.abort(Error("Package observation timed out")), 5000)
    t.after(() => {
      clearTimeout(deadline)
      controller.abort()
    })
    const cdpResponse = Promise.withResolvers()
    const detach = t.mock.fn(async () => {})
    const send = t.mock.fn(() => cdpResponse.promise)
    const cdp = { send, detach }
    const newCDPSession = t.mock.fn(async () => hang === "session creation" ? cdpResponse.promise : cdp)
    const page = new EventEmitter()
    page.isClosed = () => false
    page.context = () => ({ newCDPSession })
    const events = new EventEmitter()
    const packageInfo = { name: "Sales", path: "/user/Sales.lgp" }
    let observedPackage = packageInfo
    const next = () => once(events, "snapshot", { signal: controller.signal })
    observeLoginomWindow({
      page,
      openedAt: 123,
      busy: () => false,
      readPackage: async () => observedPackage,
      publish: (snapshot) => events.emit("snapshot", snapshot),
      signal: controller.signal,
    }, 1)
    assert.deepEqual(await next(), [{ openedAt: 123, state: "open", package: packageInfo }])
    observedPackage = null
    assert.deepEqual(await next(), [{ openedAt: 123, state: "open", package: null }])
    assert.equal(newCDPSession.mock.callCount(), 1)
    assert.equal(send.mock.callCount(), hang === "bounds request" ? 1 : 0)
    const closed = next()
    page.emit("close")
    assert.deepEqual(await closed, [null])
    cdpResponse.resolve(hang === "session creation" ? cdp : { bounds: { windowState: "minimized" } })
    await new Promise((resolve) => setImmediate(resolve))
    assert.equal(detach.mock.callCount(), 1)
  })
}
