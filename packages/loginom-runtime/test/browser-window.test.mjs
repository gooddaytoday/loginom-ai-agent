import test from "node:test"
import assert from "node:assert/strict"
import childProcess from "node:child_process"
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

test("unchanged dimensions without a restore acknowledgement are placed once they stay unchanged", async () => {
  const window = restoreFixture({ loseReply: true, initialBounds: { windowState: "maximized", ...restoredGeometry } })
  assert.equal(await window.place(AbortSignal.timeout(100)), "layout-unavailable")
  assert.deepEqual(await window.place(), { ...restoreBounds, ...splitBounds })
  assert.deepEqual(window.writes, [restoreBounds, splitBounds])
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

test("placement accepts the target geometry without writing it after a lost restore readback", async () => {
  const window = restoreFixture({ loseReadback: true })
  for (let attempt = 0; attempt < 3; attempt++) {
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

test("placement preserves a manual resize after a second maximize while the restore reply is pending", async () => {
  const ack = Promise.withResolvers()
  const resized = { windowState: "normal", left: 200, top: 120, width: 680, height: 600 }
  const readbacks = [
    { ...restoreBounds, ...restoredGeometry },
    { ...restoredGeometry, windowState: "maximized" },
    resized,
  ]
  let bounds = { windowState: "maximized", left: 0, top: 0, width: 1600, height: 900 }
  const writes = []
  const cdp = {
    async send(method, payload) {
      if (method === "Browser.getWindowForTarget") return { windowId: 25, bounds }
      if (method === "Browser.getWindowBounds") {
        bounds = readbacks.shift() ?? bounds
        if (!readbacks.length) ack.resolve()
        return { bounds }
      }
      writes.push(payload.bounds)
      if (payload.bounds.windowState === "normal") return ack.promise
      bounds = { ...bounds, ...payload.bounds }
    },
    async detach() {},
  }
  const page = { isClosed: () => false, context: () => ({ async newCDPSession() { return cdp } }) }
  assert.equal(await placeBrowserWindow(page, split), "moved")
  assert.deepEqual(writes, [restoreBounds])
  assert.deepEqual(bounds, resized)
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

test("a lost reply about unchanged restore dimensions only delays placement", async t => {
  const keepAlive = setInterval(() => {}, 1000)
  t.after(() => clearInterval(keepAlive))
  const window = restoreFixture({ loseReadback: "pending", initialBounds: { windowState: "maximized", ...restoredGeometry } })
  for (let attempt = 0; attempt < 3; attempt++) assert.deepEqual(await window.place(), { ...restoreBounds, ...splitBounds })
  assert.deepEqual(window.writes, [restoreBounds, splitBounds])
})

const maximized = { windowState: "maximized", left: 0, top: 0, width: 1600, height: 900 }
const unchangedGeometry = { left: 0, top: 0, width: 1600, height: 900 }
const sameRect = (a, b) => ["left", "top", "width", "height"].every(key => a[key] === b[key])
const restores = {
  "restored size": { normal: restoredGeometry },
  "old size first": { normal: unchangedGeometry, later: restoredGeometry },
  "unchanged size": { normal: unchangedGeometry },
  "unchanged size elsewhere": { normal: { left: 8, top: 8, width: 1600, height: 900 } },
}
// Chromium applies the restore `command` ms after it is sent and acknowledges it `ack` ms later. Reads answer at once:
// a delayed read reply could race the 250 ms read timeout on a loaded event loop and blur which samples were seen.
const timings = {
  "no delay": {},
  "restore applied after 1450 ms": { command: 1450 },
  "restore applied after 2100 ms": { command: 2100 },
  "acknowledgement after 120 ms": { ack: 120 },
  "acknowledgement after 700 ms": { ack: 700 },
}
const manualMove = bounds => ({ ...bounds, left: bounds.left + 150 })
const manualResize = () => ({ windowState: "normal", left: 200, top: 120, width: 680, height: 600 })

// `lose` numbers the replies of the restoring request from the moment the restore takes effect: 0 is its
// acknowledgement, "target" the first window lookup. That reply is never answered or fails.
// `act` changes the window right after the `after`-th delivered normal sample of the restored window.
function scriptedWindow(restore, timing, { lose, mode, act, after } = {}) {
  const final = restore.later ?? restore.normal
  let bounds = maximized
  let calls = 0
  let restoringCall
  let restored = false
  let replies = 0
  let reads = 0
  let normalSamples = 0
  let action
  let geometryWrites = 0
  let overwritten = false
  let finalSeen = false
  let actedInRestoringCall = false
  const lost = () => mode === "never" ? new Promise(() => {}) : Promise.reject(Error("reply lost"))
  const pause = ms => ms && new Promise(resolve => setTimeout(resolve, ms))
  const sample = async isLost => {
    // The window manager applies the restored size on the third read after the restore.
    if (restore.later && ++reads === 3) bounds = { ...bounds, ...restore.later }
    if (action === "pending" && !isLost) action = "reported"
    const reply = { bounds }
    const normal = bounds.windowState === "normal"
    if (!isLost && normal && calls === restoringCall && sameRect(bounds, final)) finalSeen = true
    if (!isLost && act && !action && !geometryWrites && normal && sameRect(bounds, final) && ++normalSamples === after) {
      bounds = act(bounds)
      action = "pending"
      actedInRestoringCall = calls === restoringCall
    }
    return isLost ? lost() : reply
  }
  const cdp = {
    async send(method, payload) {
      if (method === "Browser.getWindowForTarget") {
        calls++
        return lose === "target" && calls === 1 ? lost() : { windowId: 25, bounds }
      }
      const isLost = restored && calls === restoringCall && ++replies === lose
      if (method === "Browser.getWindowBounds") return restored ? sample(isLost) : { bounds }
      if (payload.bounds.windowState === "normal") {
        restoringCall = calls
        await pause(timing.command)
        // Restoring a window that is already normal changes nothing.
        if (bounds.windowState !== "normal") bounds = { windowState: "normal", ...restore.normal }
        restored = true
        await pause(timing.ack)
        return lose === 0 ? lost() : undefined
      }
      geometryWrites++
      overwritten ||= action === "reported"
      bounds = { ...bounds, ...payload.bounds }
      return isLost ? lost() : undefined
    },
    async detach() {},
  }
  const page = { isClosed: () => false, context: () => ({ async newCDPSession() { return cdp } }) }
  const state = {}
  const place = () => placeBrowserWindow(page, split, {
    ...state,
    onBaseline: observed => { state.baseline = observed },
    onRestore: transition => { state.restoring = transition },
    onAttempt: expected => { state.attempted = expected },
  })
  return {
    async run() {
      const results = []
      while (results.length < 4 && !["placed", "moved"].includes(results.at(-1))) {
        const result = await place()
        results.push(typeof result === "string" ? result : "placed")
      }
      return results
    },
    // Without a delivered sample of the final geometry, a later request cannot tell the restore from a manual change.
    outcome: () => ({
      geometryWrites, overwritten, acted: action !== undefined, actedInRestoringCall, restoringCall,
      unseen: !finalSeen && !sameRect(final, maximized),
    }),
  }
}

function keepEventLoopAlive(t) {
  const timer = setInterval(() => {}, 1000)
  t.after(() => clearInterval(timer))
}

test("a restore applied late in the request outlives a lost reply and finishes on the next request", async t => {
  keepEventLoopAlive(t)
  for (const restore of ["unchanged size", "restored size"]) {
    const window = scriptedWindow(restores[restore], timings["restore applied after 1450 ms"], { lose: 1, mode: "never" })
    const results = await window.run()
    assert.ok(results.length <= 2 && results.at(-1) === "placed", `${restore}: ${results.join(" → ")}`)
    assert.equal(window.outcome().geometryWrites, 1)
  }
})

test("a resize after the old size was reported for several samples is never overwritten", async t => {
  keepEventLoopAlive(t)
  const window = scriptedWindow(restores["unchanged size"], timings["no delay"], { act: manualResize, after: 4 })
  assert.deepEqual(await window.run(), ["layout-unavailable", "layout-unavailable", "layout-unavailable", "layout-unavailable"])
  assert.deepEqual(window.outcome(), { geometryWrites: 0, overwritten: false, acted: true, actedInRestoringCall: true, restoringCall: 1, unseen: false })
  const late = scriptedWindow(restores["unchanged size"], timings["acknowledgement after 700 ms"], { act: manualResize, after: 20 })
  assert.deepEqual(await late.run(), ["moved"])
  assert.deepEqual(late.outcome(), { geometryWrites: 0, overwritten: false, acted: true, actedInRestoringCall: true, restoringCall: 1, unseen: false })
})

test("one lost reply or a late restore neither blocks placement nor overwrites an observed change", async t => {
  keepEventLoopAlive(t)
  const actions = [[], [manualMove, 1], [manualResize, 3], [manualResize, 4]]
  const cells = Object.keys(restores).flatMap(restore => Object.keys(timings).flatMap(timing =>
    ["target", ...Array.from({ length: 11 }, (_, lose) => lose)].flatMap(lose => ["never", "reject"].flatMap(mode =>
      actions.map(([act, after]) => ({ restore, timing, lose, mode, act, after }))))))
  const failures = []
  let next = 0
  await Promise.all(Array.from({ length: 250 }, async () => {
    while (next < cells.length) {
      const cell = cells[next++]
      const window = scriptedWindow(restores[cell.restore], timings[cell.timing], cell)
      const results = await window.run()
      const outcome = window.outcome()
      const name = `${cell.restore}, ${cell.timing}, reply ${cell.lose} ${cell.mode}, ${cell.act?.name ?? "quiet"} ${cell.after ?? ""}: ` +
        `${results.join(" → ")}, ${outcome.geometryWrites} geometry writes`
      // A resize within the first samples at the old size looks exactly like the window manager restoring the size.
      const resizeLikeRestore = cell.act === manualResize && cell.after <= 3 && outcome.actedInRestoringCall &&
        restores[cell.restore].normal.width === maximized.width && restores[cell.restore].normal.height === maximized.height
      if (outcome.overwritten && !resizeLikeRestore) failures.push(`${name}, observed change overwritten`)
      if (outcome.acted) continue
      if (results.includes("moved") || outcome.geometryWrites > 1) failures.push(name)
      // Placed at the latest by the request after the one that sent the restore.
      else if (!outcome.unseen && !(results.indexOf("placed") >= 0 && results.indexOf("placed") <= outcome.restoringCall &&
          outcome.geometryWrites === 1)) failures.push(name)
    }
  }))
  assert.deepEqual(failures, [])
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

test("X11 positioning keeps the title bar on screen and preserves the 1280 CSS pixel viewport", {
  skip: process.platform !== "linux",
}, async (t) => {
  const display = process.env.DISPLAY
  process.env.DISPLAY = ":74"
  t.after(() => {
    if (display === undefined) delete process.env.DISPLAY
    else process.env.DISPLAY = display
  })

  let frame
  t.mock.method(childProcess, "execFile", (_file, args, _options, finish) => {
    const properties = args.includes("-root")
      ? "_NET_SUPPORTING_WM_CHECK(WINDOW): window id # 0x37\n_NET_CLIENT_LIST(WINDOW): window id # 0x31, 0x42\n"
      : args.includes("0x37")
        ? "_NET_SUPPORTING_WM_CHECK(WINDOW): window id # 0x37\n"
        : args.includes("0x42")
          ? "_NET_WM_PID(CARDINAL) = 42\n_NET_FRAME_EXTENTS(CARDINAL) = " + frame.join(", ") + "\n"
          : "_NET_WM_PID(CARDINAL) = 31\n_NET_FRAME_EXTENTS(CARDINAL) = 4, 4, 30, 4\n"
    finish(null, properties, "")
  })

  const rect = { x: 312, y: 0, width: 1288, height: 900 }
  const cases = [
    { extents: [1, 1, 20, 5], browserChrome: 0 },
    { extents: [12, 12, 25, 4], browserChrome: 0 },
    { extents: [1, 1, 20, 5], browserChrome: 8 },
  ]
  for (const { extents, browserChrome } of cases) {
    frame = extents
    const [left, right, top, bottom] = frame
    const normal = { windowState: "normal", left: rect.x, top, width: 1300, height: 800 }
    let bounds = normal
    const session = {
      async send(method, params) {
        if (method === "Browser.getWindowForTarget") return { windowId: 25, bounds }
        if (method === "Browser.getWindowBounds") return { bounds }
        if (method === "Runtime.evaluate") return {
          result: { value: { x: 0, y: 0, workWidth: 1600, workHeight: 900, width: bounds.width - browserChrome, scale: 1 } },
        }
        if (method === "SystemInfo.getProcessInfo") return { processInfo: [{ type: "browser", id: 42 }] }
        assert.equal(method, "Browser.setWindowBounds")
        bounds = { ...bounds, ...params.bounds }
      },
      async detach() {},
    }
    const page = {
      isClosed: () => false,
      viewportSize: () => null,
      context: () => ({
        async newCDPSession() { return session },
        browser: () => ({ async newBrowserCDPSession() { return session } }),
      }),
    }

    assert.deepEqual(await prepareBrowserWindow(page, rect), bounds)
    assert.equal(bounds.top - top, 0, "title bar starts at the top of the work area")
    assert.equal(bounds.top + bounds.height + bottom, 900, "bottom frame stays in the work area")
    assert.ok(bounds.left - left >= 0)
    assert.equal(bounds.left + bounds.width + right, 1600, "the framed window is right-aligned")
    assert.ok(bounds.width - browserChrome >= 1280, "the usable viewport stays at least 1280 CSS pixels")
    assert.deepEqual(await placeBrowserWindow(page, rect, { baseline: bounds }), bounds)
  }
})

function decoratedWindow(t, {
  platform = "linux", width = 1288, height = 900, initial, frame = [12, 12, 31, 16], windowsFrame = 16, settle,
}) {
  t.mock.property(process, "platform", platform)
  t.mock.property(process, "env", { ...process.env, DISPLAY: ":74", WAYLAND_DISPLAY: "" })
  let manager = "live"
  let bounds = initial
  let settling
  let xpropCalls = 0
  t.mock.method(childProcess, "execFile", (_file, args, _options, finish) => {
    xpropCalls++
    const owner = "_NET_SUPPORTING_WM_CHECK(WINDOW): window id # 0x37"
    if (args.includes("-root")) {
      const root = manager === "absent" ? "_NET_SUPPORTING_WM_CHECK: not found." : owner
      return finish(null, root + "\n_NET_CLIENT_LIST(WINDOW): window id # 0x42\n", "")
    }
    if (args.includes("0x37")) {
      const child = manager === "live" ? owner : "_NET_SUPPORTING_WM_CHECK(WINDOW): window id # 0x17"
      return finish(null, child + "\n", "")
    }
    const extents = frame ? "_NET_FRAME_EXTENTS(CARDINAL) = " + frame.join(", ") : "_NET_FRAME_EXTENTS: not found."
    return finish(null, "_NET_WM_PID(CARDINAL) = 42\n" + extents + "\n", "")
  })
  const chrome = {
    async send(method, params) {
      if (method === "Browser.getWindowForTarget") return { windowId: 25, bounds }
      if (method === "Browser.getWindowBounds") {
        const observed = bounds
        if (settling) {
          bounds = settling
          settling = undefined
        }
        return { bounds: observed }
      }
      if (method === "SystemInfo.getProcessInfo") return { processInfo: [{ type: "browser", id: 42 }] }
      if (method === "Runtime.evaluate") {
        const chromeWidth = typeof windowsFrame === "function" ? windowsFrame(bounds) : windowsFrame
        return { result: { value: {
          x: 0, y: 0, workWidth: width, workHeight: height, scale: 1,
          width: bounds.windowState === "maximized" ? width : bounds.width - (platform === "win32" ? chromeWidth : 0),
        } } }
      }
      assert.equal(method, "Browser.setWindowBounds")
      if (params.bounds.windowState === "maximized") {
        bounds = platform === "win32"
          ? { windowState: "maximized", left: -8, top: -8, width: width + 16, height: height + 16 }
          : { windowState: "maximized", left: 0, top: 19, width, height: height - 19 }
      } else {
        bounds = { ...bounds, ...params.bounds }
        settling = settle?.(bounds)
      }
    },
    async detach() {},
  }
  const page = {
    isClosed: () => false,
    viewportSize: () => null,
    context: () => ({
      async newCDPSession() { return chrome },
      browser: () => ({ async newBrowserCDPSession() { return chrome } }),
    }),
  }
  return {
    page, bounds: () => bounds, xpropCalls: () => xpropCalls,
    setManager: value => { manager = value }, setBounds: value => { bounds = value },
  }
}

test("a full-width X11 slot maximizes when 12px borders leave only 1264 CSS pixels", async (t) => {
  const rect = { x: 0, y: 0, width: 1288, height: 900 }
  const win = decoratedWindow(t, { initial: { windowState: "normal", left: 12, top: 31, width: 1264, height: 853 } })
  const placed = await prepareBrowserWindow(win.page, rect)
  assert.deepEqual(placed, { windowState: "maximized", left: 0, top: 19, width: 1288, height: 881 })
  assert.deepEqual(await placeBrowserWindow(win.page, rect, { baseline: placed }), placed)
})

test("Windows maximizes the 1280px work area if the normal viewport is 1264px", async (t) => {
  const rect = { x: 0, y: 0, width: 1280, height: 752 }
  const normal = { windowState: "normal", left: 0, top: 0, width: 1280, height: 752 }
  const win = decoratedWindow(t, { platform: "win32", width: 1280, height: 752, initial: normal })
  const placed = await prepareBrowserWindow(win.page, rect)
  assert.equal(placed?.windowState, "maximized")
  assert.deepEqual(await placeBrowserWindow(win.page, rect, { baseline: placed }), placed)
  const attempted = { ...normal, windowState: "maximized" }
  assert.deepEqual(await placeBrowserWindow(win.page, rect, { baseline: normal, attempted }), placed)
  assert.equal(win.xpropCalls(), 0)
})

for (const { name, width, left, outerWidth, windowsFrame, expectedLeft } of [
  { name: "overlay", width: 1600, left: 320, outerWidth: 1280, windowsFrame: 16, expectedLeft: 304 },
  { name: "beside", width: 2560, left: 1150, outerWidth: 1280, windowsFrame: 16, expectedLeft: 1150 },
  { name: "overlay with a wider frame", width: 1600, left: 304, outerWidth: 1296, windowsFrame: 24, expectedLeft: 296 },
]) {
  test("Windows keeps an ordinary Loginom window usable in " + name, async (t) => {
    const rect = { x: left, y: 0, width: outerWidth, height: 900 }
    const normal = { windowState: "normal", left, top: 0, width: outerWidth, height: 900 }
    const win = decoratedWindow(t, { platform: "win32", width, initial: normal, windowsFrame })

    const placed = await prepareBrowserWindow(win.page, rect)
    assert.deepEqual(placed, { ...normal, left: expectedLeft, width: 1280 + windowsFrame })
    assert.deepEqual(await placeBrowserWindow(win.page, rect, { baseline: placed }), placed)
    assert.deepEqual(await placeBrowserWindow(win.page, rect, { baseline: placed, confirmed: placed }), placed)
    assert.equal(win.xpropCalls(), 0)
  })
}

test("Windows corrects the normal viewport when the frame changes during placement", async (t) => {
  const rect = { x: 1150, y: 0, width: 1296, height: 900 }
  const win = decoratedWindow(t, {
    platform: "win32",
    width: 2560,
    initial: { windowState: "normal", left: 0, top: 0, width: 1296, height: 900 },
    windowsFrame: bounds => bounds.left < rect.x ? 16 : 24,
  })
  const placed = await prepareBrowserWindow(win.page, rect)
  assert.deepEqual(placed, { windowState: "normal", left: 1150, top: 0, width: 1304, height: 900 })
  assert.deepEqual(await placeBrowserWindow(win.page, rect, { baseline: placed }), placed)
})

test("a missing or invalid EWMH owner makes retained X11 frames unusable", async (t) => {
  const rect = { x: 312, y: 0, width: 1288, height: 900 }
  const normal = { windowState: "normal", left: 312, top: 20, width: 1288, height: 875 }
  const win = decoratedWindow(t, { width: 1600, frame: [1, 1, 20, 5], initial: normal })
  for (const manager of ["absent", "stale"]) {
    win.setManager(manager)
    win.setBounds(normal)
    const placed = await prepareBrowserWindow(win.page, rect)
    assert.deepEqual(placed, { windowState: "normal", left: 312, top: 0, width: 1288, height: 900 }, manager)
  }
})

for (const { mode, width, x } of [
  { mode: "beside", width: 2560, x: 1272 },
  { mode: "overlay", width: 1600, x: 312 },
]) {
  test("X11 startup and Show use the " + mode + " slot when the live WM reports no frame", async (t) => {
    const rect = { x, y: 0, width: 1288, height: 900 }
    const initial = { windowState: "normal", left: 4, top: 21, width: 1288, height: 875 }
    const win = decoratedWindow(t, { width, frame: null, initial })
    const expected = { windowState: "normal", left: x, top: 0, width: 1288, height: 900 }

    const startup = await prepareBrowserWindow(win.page, rect)
    const shown = await placeBrowserWindow(win.page, rect, { baseline: startup })
    assert.deepEqual({ startup, shown, actual: win.bounds() }, { startup: expected, shown: expected, actual: expected })
  })
}

test("X11 Show accepts a settled startup placement when the live WM reports no frame", async (t) => {
  const rect = { x: 1272, y: 0, width: 1288, height: 900 }
  const win = decoratedWindow(t, {
    width: 2560, frame: null,
    initial: { windowState: "normal", left: 4, top: 21, width: 1288, height: 875 },
    settle: requested => ({ ...requested, top: -1 }),
  })

  const startup = await prepareBrowserWindow(win.page, rect)
  const shown = await placeBrowserWindow(win.page, rect, { baseline: startup })
  assert.deepEqual(shown, { windowState: "normal", left: 1272, top: -1, width: 1288, height: 900 })
})
