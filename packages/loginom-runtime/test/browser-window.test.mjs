import test from "node:test"
import assert from "node:assert/strict"
import { placeBrowserWindow, prepareBrowserWindow, readWindowBounds, showBrowserWindow } from "../src/browser-window.mjs"

test("show restores and raises the owning target and reports only confirmed focus", async () => {
  for (const outcome of ["focused", "manual", "no-window"]) {
    let closed = false
    const calls = []
    const cdp = {
      async send(method, params) {
        calls.push([method, params])
        if (method === "Browser.getWindowForTarget") return { windowId: 25, bounds: { windowState: "minimized" } }
        if (method === "Page.bringToFront" && outcome === "no-window") {
          closed = true
          throw Error("target closed")
        }
      },
      async detach() { calls.push(["detach"]) },
    }
    const page = {
      isClosed: () => closed,
      context: () => ({ async newCDPSession(target) { assert.equal(target, page); return cdp } }),
      async waitForFunction() {
        if (outcome !== "focused") throw Error("focus not observed")
        return { async dispose() {} }
      },
    }
    assert.equal(await showBrowserWindow(page, "linux"), outcome)
    assert.deepEqual(calls, [
      ["Browser.getWindowForTarget", undefined],
      ["Browser.setWindowBounds", { windowId: 25, bounds: { windowState: "normal" } }],
      ["Page.bringToFront", undefined],
      ["detach"],
    ])
  }
  assert.equal(await showBrowserWindow(undefined), "no-window")
  assert.equal(await showBrowserWindow({ isClosed: () => true }), "no-window")
})

test("explicit placement checks real CDP readback and Show does not reset a maximized window", async () => {
  const original = { windowState: "maximized", left: 0, top: 0, width: 1600, height: 900 }
  let bounds = original
  let allowPlacement = true
  const cdp = {
    async send(method, payload) {
      if (method === "Browser.getWindowForTarget") return { windowId: 25, bounds }
      if (method === "Browser.getWindowBounds") return { bounds }
      if (method === "Browser.setWindowBounds" && allowPlacement) {
        bounds = payload.bounds.windowState === "normal"
          ? { ...bounds, width: 1200, height: 800, ...payload.bounds }
          : { ...bounds, ...payload.bounds }
      }
    },
    async detach() {},
  }
  const page = {
    isClosed: () => false,
    context: () => ({ async newCDPSession() { return cdp } }),
    async waitForFunction() { return { async dispose() {} } },
  }
  const requested = { x: 800, y: -40, width: 800, height: 860 }
  assert.equal(await showBrowserWindow(page, "linux"), "focused")
  assert.deepEqual(bounds, original)
  const placed = { windowState: "normal", left: 800, top: -40, width: 800, height: 860 }
  assert.deepEqual(await placeBrowserWindow(page, requested), placed)
  assert.deepEqual(bounds, placed)
  allowPlacement = false
  const baseline = await readWindowBounds(page)
  const next = { ...requested, x: -500 }
  assert.equal(await placeBrowserWindow(page, next, { baseline }), "layout-unavailable")
  assert.equal(bounds.left, 800)
  allowPlacement = true
  const confirmed = { ...placed, left: -500 }
  assert.deepEqual(await placeBrowserWindow(page, next, { baseline }), confirmed)
  assert.equal(bounds.left, -500)
  assert.deepEqual(await placeBrowserWindow(page, next, { baseline, confirmed }), confirmed)
  bounds = { ...bounds, left: -400 }
  assert.equal(await placeBrowserWindow(page, next, { baseline, confirmed }), "moved")
  assert.equal(await placeBrowserWindow(page, { ...next, x: -400 }, { baseline, confirmed }), "moved")
  assert.equal(bounds.left, -400)
})

const split = { x: 800, y: 0, width: 800, height: 900 }
const splitBounds = { left: 800, top: 0, width: 800, height: 900 }
const restoreBounds = { windowState: "normal" }
const restoredRect = { x: 50, y: 100, width: 700, height: 600 }
const restoredGeometry = { left: 50, top: 100, width: 700, height: 600 }

function restoreFixture({
  loseReply = false, loseReadback = false, restoreDelay = 0, restoreAck, stateBeforeGeometry = false,
  initialBounds = { windowState: "maximized", left: 0, top: 0, width: 1600, height: 900 },
} = {}) {
  let bounds = initialBounds
  const restored = Promise.withResolvers()
  const normalRead = Promise.withResolvers()
  const pending = new Promise(() => {})
  const state = {}
  const writes = []
  const cdp = {
    async send(method, payload) {
      if (method === "Browser.getWindowForTarget") return { windowId: 25, bounds }
      if (method === "Browser.getWindowBounds") {
        if (loseReadback) {
          const lost = loseReadback
          loseReadback = false
          if (lost === "pending") return pending
          throw Error("readback lost")
        }
        if (bounds.windowState === "normal") normalRead.resolve()
        return { bounds }
      }
      assert.equal(method, "Browser.setWindowBounds")
      writes.push(payload.bounds)
      if (payload.bounds.windowState === "normal") {
        const restore = () => {
          bounds = { ...restoreBounds, ...restoredGeometry }
          restored.resolve()
        }
        const applyRestore = () => {
          if (restoreDelay) setTimeout(restore, restoreDelay)
          else restore()
        }
        if (stateBeforeGeometry) {
          bounds = { ...bounds, ...restoreBounds }
          void normalRead.promise.then(applyRestore)
        } else applyRestore()
        if (loseReply === "pending") return pending
        if (loseReply) throw Error("restore reply lost")
        return restoreAck
      }
      bounds = { ...bounds, ...payload.bounds }
    },
    async detach() {},
  }
  const page = { isClosed: () => false, context: () => ({ async newCDPSession() { return cdp } }) }
  return {
    restored: restored.promise,
    normalRead: normalRead.promise,
    writes,
    move: () => { bounds = { ...bounds, left: 200 } },
    prepare: async shutdown => {
      state.baseline = await prepareBrowserWindow(page, split, shutdown, transition => { state.restoring = transition })
    },
    place: (shutdown, rect = split) => placeBrowserWindow(page, rect, {
      ...state,
      shutdown,
      onBaseline: observed => { state.baseline = observed },
      onRestore: transition => { state.restoring = transition },
      onAttempt: expected => { state.attempted = expected },
    }),
  }
}

test("placement waits for Chromium to unmaximize more than 350 ms after acknowledging", async () => {
  const window = restoreFixture({ restoreDelay: 550 })
  assert.deepEqual(await window.place(), { ...restoreBounds, ...splitBounds })
})

test("placement waits for restored geometry when Chromium reports normal at the maximized size", async () => {
  const ack = Promise.withResolvers()
  const window = restoreFixture({ stateBeforeGeometry: true, restoreAck: ack.promise })
  const placing = window.place()
  await window.restored
  ack.resolve()
  assert.deepEqual(await placing, { ...restoreBounds, ...splitBounds })
  assert.deepEqual(window.writes, [restoreBounds, splitBounds])
})

test("placement can use unchanged dimensions when Chromium restores a minimized window", async () => {
  const window = restoreFixture({ initialBounds: { windowState: "minimized", ...restoredGeometry } })
  assert.deepEqual(await window.place(), { ...restoreBounds, ...splitBounds })
})

test("placement can use unchanged dimensions after a confirmed restore from maximized", async () => {
  const window = restoreFixture({ initialBounds: { windowState: "maximized", ...restoredGeometry } })
  assert.deepEqual(await window.place(), { ...restoreBounds, ...splitBounds })
  assert.deepEqual(await window.place(), { ...restoreBounds, ...splitBounds })
  assert.deepEqual(window.writes, [restoreBounds, splitBounds])
})

test("unchanged dimensions without a restore acknowledgement leave placement unavailable", async () => {
  const window = restoreFixture({ loseReply: true, initialBounds: { windowState: "maximized", ...restoredGeometry } })
  assert.equal(await window.place(AbortSignal.timeout(100)), "layout-unavailable")
  assert.equal(await window.place(), "layout-unavailable")
  assert.deepEqual(window.writes, [restoreBounds])
})

test("placement preserves a manual shift while unchanged restore dimensions are provisional", async () => {
  const ack = Promise.withResolvers()
  const window = restoreFixture({ restoreAck: ack.promise, initialBounds: { windowState: "maximized", ...restoredGeometry } })
  const placing = window.place(AbortSignal.timeout(1000))
  await window.normalRead
  window.move()
  ack.resolve()
  assert.equal(await placing, "layout-unavailable")
  assert.equal(await window.place(), "layout-unavailable")
  assert.deepEqual(window.writes, [restoreBounds])
})

test("placement waits for geometry that changes after the restore acknowledgement", async () => {
  const window = restoreFixture({ stateBeforeGeometry: true, restoreDelay: 550 })
  const placing = window.place()
  await window.restored
  assert.deepEqual(window.writes, [restoreBounds])
  assert.deepEqual(await placing, { ...restoreBounds, ...splitBounds })
  assert.deepEqual(window.writes, [restoreBounds, splitBounds])
})

test("placement accepts the target geometry on retries after a lost restore readback", async () => {
  const window = restoreFixture({ loseReadback: true })
  assert.equal(await window.place(undefined, restoredRect), "layout-unavailable")
  for (let retry = 0; retry < 2; retry++) {
    assert.deepEqual(await window.place(undefined, restoredRect), { ...restoreBounds, ...restoredGeometry })
  }
  assert.deepEqual(window.writes, [restoreBounds])
})

test("placement can retry when a delayed unmaximize is observed after lost replies", async () => {
  const window = restoreFixture({ loseReply: true, loseReadback: true, restoreDelay: 550 })
  assert.equal(await window.place(), "layout-unavailable")
  await window.restored
  assert.deepEqual(await window.place(), { ...restoreBounds, ...splitBounds })
  assert.deepEqual(window.writes, [restoreBounds, splitBounds])
})

test("placement can retry when the restore and its first readback never reply", async t => {
  const shutdown = new AbortController()
  const timer = setTimeout(() => shutdown.abort(), 2500)
  t.after(() => clearTimeout(timer))
  const window = restoreFixture({ loseReply: "pending", loseReadback: "pending", restoreDelay: 550 })
  assert.equal(await window.place(shutdown.signal), "layout-unavailable")
  assert.deepEqual(await window.place(), { ...restoreBounds, ...splitBounds })
  assert.deepEqual(window.writes, [restoreBounds, splitBounds])
})

test("a gap before the first normal readback leaves the user's position alone", async t => {
  const shutdown = new AbortController()
  const timer = setTimeout(() => shutdown.abort(), 2500)
  t.after(() => clearTimeout(timer))
  const window = restoreFixture({ loseReply: "pending", loseReadback: "pending" })
  const placing = window.place(shutdown.signal)
  await window.restored
  window.move()
  assert.equal(await placing, "layout-unavailable")
  assert.equal(await window.place(), "layout-unavailable")
  assert.deepEqual(window.writes, [restoreBounds])
})

test("placement preserves a manual move between normal readback and the restore reply", async () => {
  const ack = Promise.withResolvers()
  const window = restoreFixture({ restoreAck: ack.promise })
  const placing = window.place()
  await window.normalRead
  window.move()
  ack.resolve()
  assert.equal(await placing, "moved")
  assert.deepEqual(window.writes, [restoreBounds])
})

test("startup preserves restore bounds for detecting a manual move on the next placement", async () => {
  const ack = Promise.withResolvers()
  const window = restoreFixture({ restoreAck: ack.promise })
  const preparing = window.prepare()
  await window.normalRead
  window.move()
  ack.resolve()
  await preparing
  assert.equal(await window.place(), "moved")
  assert.deepEqual(window.writes, [restoreBounds])
})

test("unmaximize observed after the deadline without a reply remains unconfirmed", async () => {
  const window = restoreFixture({ loseReply: true, restoreDelay: 550 })
  assert.equal(await window.place(AbortSignal.timeout(100)), "layout-unavailable")
  await window.restored
  assert.equal(await window.place(), "layout-unavailable")
  assert.deepEqual(window.writes, [restoreBounds])
})

test("a restore acknowledgement without observed bounds never overwrites a manual move", async () => {
  const window = restoreFixture({ loseReadback: "pending", restoreDelay: 550 })
  assert.equal(await window.place(AbortSignal.timeout(100)), "layout-unavailable")
  await window.restored
  window.move()
  assert.equal(await window.place(), "layout-unavailable")
  assert.deepEqual(window.writes, [restoreBounds])
})

test("a lost restore reply never overwrites a manual move between placement calls", async () => {
  for (const loseReadback of [true, false]) {
    const window = restoreFixture({ loseReply: true, loseReadback, restoreDelay: 100 })
    assert.equal(await window.place(), "layout-unavailable")
    window.move()
    const result = await window.place()
    assert.deepEqual(window.writes, [restoreBounds])
    assert.equal(result, "moved")
  }
})

test("placement retries after a lost restore reply when the observed bounds are unchanged", async () => {
  const window = restoreFixture({ loseReply: true })
  assert.equal(await window.place(), "layout-unavailable")
  assert.deepEqual(await window.place(), { ...restoreBounds, ...splitBounds })
  assert.deepEqual(window.writes, [restoreBounds, splitBounds])
})

test("placement recovers when the original maximized bounds are seen after a readback loss", async () => {
  const window = restoreFixture({ loseReadback: true, restoreDelay: 100 })
  assert.deepEqual(await window.place(), { ...restoreBounds, ...splitBounds })
  assert.deepEqual(window.writes, [restoreBounds, splitBounds])
})

test("cancelling a hung CDP placement requests detach without waiting for its reply", async () => {
  const shutdown = new AbortController()
  const commands = []
  const pending = new Promise(() => {})
  const cdp = {
    async send(method) {
      commands.push(method)
      if (method === "Browser.getWindowForTarget") {
        return { windowId: 8, bounds: { windowState: "normal", left: 0, top: 0, width: 900, height: 900 } }
      }
      queueMicrotask(() => shutdown.abort())
      return pending
    },
    async detach() { commands.push("detached"); return pending },
  }
  const page = { isClosed: () => false, context: () => ({ async newCDPSession() { return cdp } }) }
  const result = await placeBrowserWindow(page, { x: 800, y: 0, width: 800, height: 900 }, { shutdown: shutdown.signal })
  assert.equal(result, "layout-unavailable")
  assert.deepEqual(commands, ["Browser.getWindowForTarget", "Browser.setWindowBounds", "detached"])
})

test("startup preserves right alignment if Chromium enforces a wider minimum than requested", async () => {
  const bounds = { windowState: "normal", left: 516, top: 0, width: 508, height: 900 }
  const writes = []
  const cdp = {
    async send(method, payload) {
      if (method === "Browser.getWindowForTarget") return { windowId: 25, bounds }
      if (method === "Browser.getWindowBounds") return { bounds }
      writes.push(payload)
    },
    async detach() {},
  }
  const page = { isClosed: () => false, context: () => ({ async newCDPSession() { return cdp } }) }
  assert.deepEqual(await prepareBrowserWindow(page, { x: 563, y: 0, width: 461, height: 900 }), bounds)
  assert.deepEqual(writes, [])
})
