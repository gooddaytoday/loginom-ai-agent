import assert from "node:assert/strict"
import { createRequire } from "node:module"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, before, beforeEach, test } from "node:test"
import { productBrowserExecutable } from "../client/test/support/chromium-fixture.mjs"
import { createWindowGuard } from "../src/window-guard.mjs"
import { createWindowPanel } from "../src/window-panel.mjs"

// The agent acts through the browser library, a person through a second debugging session of this test: both are trusted
// events for the page, as the operating system's are, and only the library's own input is marked.
const require = createRequire(new URL("../client/package.json", import.meta.url))
const { chromium } = require("playwright-core")
const browserPath = process.env.LOGINOM_DOCK_TEST_BROWSER
const skip = !browserPath && "LOGINOM_DOCK_TEST_BROWSER is not set"
const origin = "http://loginom-guard.invalid"
const work = { state: "work", title: "Агент работает", time: "идёт 3 мин", now: "Соединяю таблицы…", done: [], button: "Остановить" }
const box = (left, top) => `position:fixed;left:${left}px;top:${top}px;width:120px;height:60px`
const html = `<!doctype html><body style="margin:0;height:3000px">
  <button id="a" style="${box(200, 200)}">A</button><button id="b" style="${box(400, 200)}">B</button>
  <input id="text" style="${box(200, 320)}"><div id="drag" style="${box(20, 20)};background:red"></div>
  <button id="under" style="position:fixed;right:0;bottom:0;width:400px;height:300px">Under</button>
  <iframe id="frame" src="/frame" style="${box(400, 320)};border:0"></iframe>
  <script>
    seen = { a: 0, b: 0, double: 0, under: 0, drag: 0, wheel: 0, over: 0, paste: 0, context: 0 }
    a.onclick = () => seen.a++; a.ondblclick = () => seen.double++; b.onclick = () => seen.b++; under.onclick = () => seen.under++
    b.onmouseover = b.onpointerover = () => seen.over++
    addEventListener("wheel", () => seen.wheel++); addEventListener("paste", () => seen.paste++); addEventListener("contextmenu", () => seen.context++)
    let held = false; drag.onmousedown = () => { held = true }; addEventListener("mousemove", () => { if (held) seen.drag++ }); addEventListener("mouseup", () => { held = false })
  </script>`
const frameHtml = `<!doctype html><body style="margin:0"><button id="f" style="width:120px;height:60px">F</button><script>clicks = 0; f.onclick = () => clicks++</script>`

const shared = {}
before(async () => {
  if (skip) return
  shared.profile = await mkdtemp(join(tmpdir(), "window-guard-"))
  shared.context = await chromium.launchPersistentContext(shared.profile, {
    executablePath: await productBrowserExecutable(browserPath, shared.profile), headless: true, viewport: { width: 1280, height: 800 },
  })
  await shared.context.route("**/*", route => route.fulfill({
    contentType: "text/html", body: route.request().url().endsWith("/frame") ? frameHtml : html,
    // The page may allow nothing but its own scripts.
    headers: { "content-security-policy": "script-src 'unsafe-inline'; style-src 'unsafe-inline'" },
  }))
})
after(async () => {
  await shared.context?.close()
  if (shared.profile) await rm(shared.profile, { recursive: true, force: true })
})
beforeEach(async () => {
  if (skip) return
  await shared.page?.close()
  const page = shared.page = await shared.context.newPage()
  await page.addInitScript(() => {
    const attach = Element.prototype.attachShadow
    Element.prototype.attachShadow = function (options) { return globalThis.panelRoot = attach.call(this, options) }
  })
  await page.goto(origin)
  shared.actions = []
  shared.guard = await createWindowGuard(page)
  shared.panel = await createWindowPanel(page, { origin, guard: shared.guard, onAction: action => shared.actions.push(action) })
  shared.person = await shared.context.newCDPSession(page)
})

const mouse = (type, x, y, extra = {}) => shared.person.send("Input.dispatchMouseEvent", { type, x, y, button: "left", buttons: type === "mouseReleased" ? 0 : 1, clickCount: 1, ...extra })
const person = {
  move: (x, y) => mouse("mouseMoved", x, y, { button: "none", buttons: 0 }),
  press: (x, y) => mouse("mousePressed", x, y),
  release: (x, y) => mouse("mouseReleased", x, y),
  async click(x, y) { await person.move(x, y); await person.press(x, y); await person.release(x, y) },
  async type(letter) {
    const key = { key: letter, code: "Key" + letter.toUpperCase(), text: letter, windowsVirtualKeyCode: letter.toUpperCase().charCodeAt(0) }
    await shared.person.send("Input.dispatchKeyEvent", { type: "keyDown", ...key })
    await shared.person.send("Input.dispatchKeyEvent", { type: "keyUp", ...key, text: undefined })
  },
}
const seen = () => shared.page.evaluate(() => ({ ...seen, text: text.value }))
const start = async (panel = work) => {
  shared.panel.update(panel)
  await shared.page.waitForFunction(title => panelRoot.querySelector(".title").textContent === title, panel.title)
}
const everythingAPersonDoes = async () => {
  await person.click(260, 230)
  await person.click(460, 230)
  await person.click(460, 350)
  await person.click(260, 350)
  await person.type("q")
  await mouse("mouseWheel", 600, 500, { button: "none", buttons: 0, deltaX: 0, deltaY: 200 })
  await mouse("mousePressed", 260, 230, { button: "right", buttons: 2 })
  await mouse("mouseReleased", 260, 230, { button: "right", buttons: 0 })
  await person.press(60, 40); await person.move(90, 60); await person.release(90, 60)
}
const nothing = { a: 0, b: 0, double: 0, under: 0, drag: 0, wheel: 0, over: 0, paste: 0, context: 0, text: "" }

test("the browser library keeps the raw input this guard marks", { skip }, () => {
  // A new version of the library that renames these or reorders their arguments must fail here, not in a person's window.
  const target = shared.page._connection.toImpl(shared.page)
  const source = (raw, method) => Function.prototype.toString.call(Object.getPrototypeOf(raw)[method])
  for (const [method, order] of [["move", /^async move\(progress\d*, x, y, button, buttons/], ["down", /^async down\(progress\d*, x, y, button, buttons/], ["up", /^async up\(progress\d*, x, y, button, buttons/], ["wheel", /^async wheel\(progress\d*, x, y, buttons/]])
    assert.match(source(target.mouse._raw, method), order)
  for (const [method, order] of [["keydown", /^async keydown\(progress\d*, modifiers, keyName, description/], ["keyup", /^async keyup\(progress\d*, modifiers, keyName, description/], ["sendText", /^async sendText\(progress\d*, text/]])
    assert.match(source(target.keyboard._raw, method), order)
})

test("without the raw input there is no guard and nothing is closed", { skip }, async () => {
  assert.equal(await createWindowGuard({ _connection: { toImpl: () => ({ mouse: {}, keyboard: {} }) } }), undefined)
  assert.equal(await createWindowGuard({}), undefined)
})

test("while the agent works a person changes nothing and the agent does everything", { skip }, async () => {
  const { page } = shared
  await everythingAPersonDoes()
  const free = await seen()
  assert.ok(free.a > 0 && free.b > 0 && free.text === "q" && free.over > 0 && free.context > 0, JSON.stringify(free))

  await page.reload()
  await page.evaluate(() => scrollTo(0, 0))
  await start()
  await everythingAPersonDoes()
  assert.deepEqual(await seen(), nothing)
  assert.equal(await page.frames()[1].evaluate(() => clicks), 0)
  assert.equal(await page.evaluate(() => scrollY), 0)

  await page.mouse.click(260, 230)
  await page.locator("#a").dblclick()
  await page.locator("#b").click()
  await page.frameLocator("#frame").locator("#f").click()
  await page.locator("#text").click()
  await page.keyboard.type("агент")
  await page.keyboard.press("Z")
  await page.mouse.move(50, 50); await page.mouse.down(); await page.mouse.move(90, 90, { steps: 5 }); await page.mouse.up()
  await page.mouse.move(600, 500)
  await page.mouse.wheel(0, 30)
  await page.waitForFunction(() => seen.wheel === 1)
  const { a, b, double, text, drag } = await seen()
  assert.deepEqual({ a, b, double, text, drag }, { a: 3, b: 1, double: 1, text: "агентZ", drag: 5 })
  assert.equal(await page.frames()[1].evaluate(() => clicks), 1)
})

test("the clipboard works for the agent and not for a person", { skip }, async () => {
  const { page } = shared
  await start()
  await page.locator("#text").click()
  await page.keyboard.type("copy")
  for (const key of ["ControlOrMeta+A", "ControlOrMeta+C", "Delete", "ControlOrMeta+V"]) await page.keyboard.press(key)
  await page.waitForFunction(() => text.value === "copy")
  await shared.person.send("Input.dispatchKeyEvent", { type: "keyDown", key: "v", code: "KeyV", modifiers: 2, commands: ["paste"], windowsVirtualKeyCode: 86 })
  await page.waitForTimeout(50)
  const { text, paste } = await seen()
  assert.deepEqual({ text, paste }, { text: "copy", paste: 1 })
})

for (const { name, meddle } of [
  { name: "a whole click", meddle: async () => { await person.press(460, 230); await person.release(460, 230) } },
  { name: "only a press", meddle: () => person.press(460, 230) },
  { name: "only a release", meddle: () => person.release(460, 230) },
])
  test(`a person's ${name} inside the agent's click does not take the click away`, { skip }, async () => {
    const { page } = shared
    await start()
    await page.mouse.move(260, 230)
    await page.mouse.down()
    await meddle()
    await page.mouse.up()
    // The same inside a double click, whose second half opens what the first one selected.
    await page.mouse.down({ clickCount: 1 }); await page.mouse.up({ clickCount: 1 })
    await page.mouse.down({ clickCount: 2 }); await meddle(); await page.mouse.up({ clickCount: 2 })
    const { a, b, double } = await seen()
    assert.deepEqual({ a, b, double }, { a: 3, b: 0, double: 1 })
  })

test("a person's click elsewhere during the agent's gesture does not pass with it", { skip }, async () => {
  const { page } = shared
  // The page is busy with the agent's press, so its pass stays open for long.
  await page.evaluate(() => a.addEventListener("mousedown", () => { const until = performance.now() + 150; while (performance.now() < until); }))
  await start()
  const gesture = page.mouse.click(260, 230)
  await person.click(460, 230)
  await gesture
  const { a, b } = await seen()
  assert.deepEqual({ a, b }, { a: 1, b: 0 })
})

test("«Остановить» hears a person once and never the agent", { skip }, async () => {
  const { page } = shared
  await start()
  const at = await page.evaluate(() => { const box = panelRoot.querySelector(".stop").getBoundingClientRect(); return [box.x + box.width / 2, box.y + box.height / 2] })
  await page.mouse.click(...at)
  assert.equal((await seen()).under, 1)
  assert.deepEqual(shared.actions, [])
  await person.click(...at)
  await person.click(...at)
  await page.waitForFunction(() => panelRoot.querySelector(".stop").disabled)
  await page.waitForTimeout(50)
  assert.deepEqual(shared.actions, ["stop"])
  assert.equal((await seen()).under, 1)
  await start({ ...work, state: "stopping", title: "Останавливаю…" })
  await person.click(...at)
  await page.waitForTimeout(50)
  assert.deepEqual(shared.actions, ["stop"])
})

test("the window is dark and closed only while the agent works", { skip }, async () => {
  const dark = () => shared.page.evaluate(() => !panelRoot.querySelector(".dim").hidden)
  let clicks = 0
  for (const [state, closed] of [["work", true], ["stopping", true], ["ask", false], ["work", true], ["stopped", false], ["work", true], ["done", false], ["work", true], ["fail", false], ["work", true], ["none", false]]) {
    if (state === "none") {
      shared.panel.update({ state, title: "", done: [] })
      await shared.page.waitForFunction(() => panelRoot.querySelector(".card").hidden)
    } else await start({ ...work, state, title: state })
    assert.equal(await dark(), closed, state)
    await person.click(260, 230)
    if (!closed) clicks++
    assert.equal((await seen()).a, clicks, state)
  }
})

test("a reload keeps the window closed", { skip }, async () => {
  await start()
  await shared.page.reload()
  await shared.page.waitForFunction(() => globalThis.panelRoot?.querySelector(".title")?.textContent === "Агент работает")
  await person.click(260, 230)
  assert.equal((await seen()).a, 0)
})

test("the window opens by itself when the agent falls silent, whatever its timers do", { skip }, async () => {
  const { page } = shared
  await start()
  await page.evaluate(() => { const now = Date.now; Date.now = () => now() + 19_000 })
  await person.click(260, 230)
  assert.equal((await seen()).a, 0)
  await page.evaluate(() => { const now = Date.now; Date.now = () => now() + 2_000 })
  await person.click(260, 230)
  assert.equal((await seen()).a, 1)
  await page.waitForFunction(() => panelRoot.querySelector(".dim").hidden && panelRoot.querySelector(".card").hidden)
})

test("a page held by a native dialog does not hold the agent's gesture for more than a second", { skip }, async () => {
  const { page } = shared
  await start()
  const opened = new Promise(resolve => page.once("dialog", resolve))
  void page.evaluate(() => setTimeout(() => alert("held"), 0))
  const dialog = await opened
  const started = Date.now()
  const move = page.mouse.move(300, 300).catch(() => undefined)
  await new Promise(resolve => setTimeout(resolve, 1_200))
  await dialog.accept()
  await move
  assert.ok(Date.now() - started < 3_500)
  await page.locator("#a").click()
  assert.equal((await seen()).a, 1)
})

test("the guard knows whether a person touched the page since the step began", { skip }, async () => {
  const { page, guard } = shared
  await start()
  const step = Date.now()
  await page.click("#a")
  await page.fill("#text", "agent")
  await everythingAPersonDoes()
  // The agent's own input and what a closed window stopped are no touch.
  assert.equal(await guard.touchedSince(step), false)
  guard.update({ active: true, until: 0 })
  await person.click(260, 230)
  assert.equal(await guard.touchedSince(step), true)
  await page.waitForTimeout(5)
  const next = Date.now()
  assert.equal(await guard.touchedSince(next), false)
  // A finger or a pen that moves something sends no mouse button.
  const cdp = await page.context().newCDPSession(page)
  for (const [type, touchPoints] of [["touchStart", [{ x: 260, y: 230 }]], ["touchMove", [{ x: 300, y: 260 }]], ["touchEnd", []]])
    await cdp.send("Input.dispatchTouchEvent", { type, touchPoints })
  await cdp.detach()
  assert.equal(await guard.touchedSince(next), true)
  await page.waitForTimeout(5)
  const later = Date.now()
  assert.equal(await guard.touchedSince(later), false)
  // What the person did in a frame stays known when the frame is gone.
  await person.click(460, 350)
  await page.evaluate(() => document.getElementById("frame").remove())
  assert.equal(await guard.touchedSince(later), true)
  await page.waitForTimeout(5)
  const last = Date.now()
  assert.equal(await guard.touchedSince(last), false)
  // After the clock steps back, a touch may carry an earlier time than the step: it cannot be told.
  const clock = Date.now
  Date.now = () => clock() - 5_000
  try { assert.equal(await guard.touchedSince(last), true) } finally { Date.now = clock }
  assert.equal(await guard.touchedSince(last), false)
  // Input of the agent that nobody marked cannot be told from a person's.
  guard.update({ active: false })
  await page.click("#b")
  assert.equal(await guard.touchedSince(last), true)
})
