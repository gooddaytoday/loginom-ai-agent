import assert from "node:assert/strict"
import { createRequire } from "node:module"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, before, beforeEach, test } from "node:test"
import { productBrowserExecutable } from "../client/test/support/chromium-fixture.mjs"
import { createWindowPanel } from "../src/window-panel.mjs"

// A real page with a real closed shadow tree. The test keeps the tree's root to read what a person sees there.
const require = createRequire(new URL("../client/package.json", import.meta.url))
const { chromium } = require("playwright-core")
const browserPath = process.env.LOGINOM_DOCK_TEST_BROWSER
const skip = !browserPath && "LOGINOM_DOCK_TEST_BROWSER is not set"
const origin = "http://loginom-panel.invalid"
const work = { state: "work", title: "Агент работает", time: "идёт 3 мин", now: "Соединяю таблицы…", done: ["Загрузил данные из «Продажи»"], button: "Остановить" }
const ask = { state: "ask", title: "Агент спрашивает вас в чате", done: [], button: "Открыть чат" }
const done = { state: "done", title: "Готово в 14:05", time: "работал 6 мин", done: ["Посчитал итоги по группам", "Сохранил «Продажи.lgp»"], button: "Открыть чат", close: "Закрыть" }
const corner = `position:fixed;right:0;bottom:0;width:400px;height:300px`
const html = `<!doctype html><body style="margin:0"><button id="under" style="${corner}">Under</button><iframe src="/frame"></iframe>
  <script>clicks=0;under.onclick=()=>clicks++</script>`

const shared = {}
before(async () => {
  if (skip) return
  shared.profile = await mkdtemp(join(tmpdir(), "window-panel-"))
  shared.context = await chromium.launchPersistentContext(shared.profile, {
    executablePath: await productBrowserExecutable(browserPath, shared.profile), headless: true, viewport: { width: 1280, height: 800 },
  })
  await shared.context.route("**/*", route => route.fulfill({ contentType: "text/html", body: route.request().url().endsWith("/frame") ? "<p>frame" : html }))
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
    Element.prototype.attachShadow = function (options) {
      const root = attach.call(this, options)
      globalThis.panelRoot = root
      return root
    }
  })
  await page.goto(origin)
  shared.actions = []
  shared.panel = await createWindowPanel(page, { origin, onAction: action => shared.actions.push(action) })
})

const card = () => shared.page.evaluate(() => {
  const card = panelRoot.querySelector(".card"), box = card.getBoundingClientRect()
  return { visible: !card.hidden, text: card.innerText.split("\n").map(line => line.trim()).filter(Boolean), left: box.left, right: innerWidth - box.right, bottom: innerHeight - box.bottom, width: box.width }
})
const shows = async state => {
  shared.panel.update(state)
  await shared.page.waitForFunction(title => panelRoot.querySelector(".title").textContent === title, state.title)
}

test("the panel tells the current step, the finished ones and the time in the lower right corner", { skip }, async () => {
  assert.equal((await card()).visible, false)
  await shows(work)
  const { visible, text, right, bottom } = await card()
  assert.equal(visible, true)
  assert.deepEqual(text, ["Агент работает", "идёт 3 мин", "Загрузил данные из «Продажи»", "Соединяю таблицы…"])
  assert.deepEqual([right, bottom], [12, 12])
})

test("no change of the panel is a change of the document the agent watches", { skip }, async () => {
  await shared.page.evaluate(() => {
    records = 0
    new MutationObserver(list => { records += list.length }).observe(document.documentElement, {
      subtree: true, childList: true, attributes: true, characterData: true,
    })
  })
  for (const state of [work, { ...work, now: "Считаю итоги…" }, ask, work, { ...work, state: "stopping", title: "Останавливаю…" }, done, { state: "none", title: "", done: [] }]) {
    shared.panel.update(state)
    await shared.page.waitForTimeout(20)
  }
  await shared.page.screenshot({ caret: "initial" })
  assert.equal(await shared.page.evaluate(() => records), 0)
  assert.equal(await shared.page.evaluate(() => [...document.documentElement.children].filter(node => node.localName === "div").length), 1)
})

test("the agent clicks through the panel while it works; a person clicks the button when the agent waits", { skip }, async () => {
  await shows(work)
  const { page } = shared
  const hit = () => page.evaluate(() => document.elementFromPoint(innerWidth - 40, innerHeight - 30).id)
  assert.equal(await hit(), "under")
  await page.mouse.click(1280 - 40, 800 - 30)
  assert.equal(await page.evaluate(() => clicks), 1)
  assert.deepEqual(shared.actions, [])

  await shows(ask)
  assert.notEqual(await hit(), "under")
  const button = await page.evaluate(() => {
    const box = panelRoot.querySelector("button").getBoundingClientRect()
    panelRoot.querySelector("button").click()
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
  })
  assert.deepEqual(shared.actions, [], "a click of the page's own script opens nothing")
  await page.mouse.click(button.x, button.y)
  for (let index = 0; index < 50 && !shared.actions.length; index++) await page.waitForTimeout(10)
  assert.deepEqual(shared.actions, ["chat"])
  assert.equal((await card()).visible, true, "a question stays until its answer")
})

test("another frame cannot report a click", { skip }, async () => {
  const frame = shared.page.frames().find(item => item.url().endsWith("/frame"))
  await frame.evaluate(() => globalThis.__loginomAgentPanelAction("chat"))
  await shared.page.evaluate(() => globalThis.__loginomAgentPanelAction("other"))
  assert.deepEqual(shared.actions, [])
})

const press = async selector => {
  const { x, y } = await shared.page.evaluate(selector => {
    const box = panelRoot.querySelector(selector).getBoundingClientRect()
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
  }, selector)
  await shared.page.mouse.click(x, y)
}

test("what has ended stays for a person who was away, whatever they click in the window", { skip }, async () => {
  for (const state of [done, { ...done, state: "stopped", title: "Остановлено в 14:05", note: "Сделанные шаги на месте" }, { ...done, state: "fail", title: "Агент остановился в 14:05", note: "Подробности в чате" }]) {
    await shows(state)
    await shared.page.mouse.click(600, 300)
    await shared.page.keyboard.press("Escape")
    const { visible, text } = await card()
    assert.equal(visible, true, state.state)
    assert.deepEqual(text, [state.title, "работал 6 мин", ...state.done, ...(state.note ? [state.note] : []), "Открыть чат", "×"])
    await press(".close")
    assert.equal((await card()).visible, false, state.state)
  }
  await shared.page.waitForTimeout(50)
  assert.deepEqual(shared.actions, [], "closing the panel tells the application nothing")
})

test("a closed account does not come back with the page, an open one does", { skip }, async () => {
  const { page } = shared
  await shows(done)
  await page.reload()
  await page.waitForFunction(() => globalThis.panelRoot?.querySelector(".title")?.textContent === "Готово в 14:05")
  await press(".chat")
  for (let index = 0; index < 50 && !shared.actions.length; index++) await page.waitForTimeout(10)
  assert.deepEqual(shared.actions, ["chat"])
  assert.equal((await card()).visible, false)
  await page.reload()
  await page.waitForTimeout(200)
  assert.equal((await card()).visible, false)
})

test("the panel survives a reload of the page", { skip }, async () => {
  await shows(work)
  await shared.page.reload()
  await shared.page.waitForFunction(() => globalThis.panelRoot?.querySelector(".title")?.textContent === "Агент работает")
  assert.equal((await card()).visible, true)
})

test("a finished turn waits for hours, and a silent agent does not stay on the screen", { skip }, async () => {
  const page = await shared.context.newPage()
  await page.clock.install()
  await page.goto(origin)
  await page.evaluate(() => { const attach = Element.prototype.attachShadow; Element.prototype.attachShadow = function (options) { return globalThis.panelRoot = attach.call(this, options) } })
  const panel = await createWindowPanel(page, { origin, onAction() {} })
  const visible = () => page.evaluate(() => !panelRoot.querySelector(".card").hidden)
  const show = async state => {
    panel.update(state)
    await page.waitForFunction(title => panelRoot.querySelector(".title").textContent === title, state.title)
  }
  await show(done)
  await page.clock.fastForward("03:00:00")
  assert.equal(await visible(), true)
  await show(work)
  await page.clock.runFor(18_000)
  assert.equal(await visible(), true)
  await page.clock.runFor(4_000)
  assert.equal(await visible(), false)
  await page.close()
})

test("names are text, and long ones stay inside a narrow window", { skip }, async () => {
  const { page } = shared
  await page.setViewportSize({ width: 800, height: 600 })
  await shows({ ...work, now: `<img src=x onerror="hacked=1">${"Очень длинное имя ".repeat(20)}`, done: ["<b>Узел</b>".repeat(30)] })
  assert.equal(await page.evaluate(() => panelRoot.querySelectorAll(".card img, .card b").length + (globalThis.hacked ?? 0)), 0)
  const { left, width } = await card()
  assert.equal(width, 340)
  assert.ok(left > 0)
  await page.setViewportSize({ width: 320, height: 600 })
  assert.equal((await card()).left, 12)
})

test("the model's screenshots have no panel", { skip }, async () => {
  const { page } = shared
  const clean = await page.screenshot(), element = await page.locator("#under").screenshot()
  await shows({ ...done, state: "fail" })
  assert.ok(clean.equals(await page.screenshot()))
  assert.ok(element.equals(await page.locator("#under").screenshot()))
  assert.equal((await card()).visible, true)
})
