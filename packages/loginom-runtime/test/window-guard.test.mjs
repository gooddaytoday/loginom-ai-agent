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
