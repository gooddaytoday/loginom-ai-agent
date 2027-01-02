import assert from "node:assert/strict"
import { createRequire } from "node:module"
import { once } from "node:events"
import { mkdtemp, readFile, rm } from "node:fs/promises"
import { createServer } from "node:http"
import { createServer as createSocketServer } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, before, beforeEach, test } from "node:test"
import { productBrowserExecutable } from "../client/test/support/chromium-fixture.mjs"
import { sendDownloadsOut, sendLinksOut } from "../src/window-links.mjs"

const require = createRequire(new URL("../client/package.json", import.meta.url))
const { chromium } = require("playwright-core")
const browserPath = process.env.LOGINOM_DOCK_TEST_BROWSER
const skip = !browserPath && "LOGINOM_DOCK_TEST_BROWSER is not set"

const listen = async server => {
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  return `http://127.0.0.1:${server.address().port}`
}
const shared = { links: [], files: [], busy: false }
before(async () => {
  if (skip) return
  // Accepts the connection and never answers, as a site that is blocked on the way.
  shared.silent = createSocketServer(() => {})
  shared.site = createServer((_, response) => response.end("site"))
  shared.loginom = createServer((request, response) => {
    if (request.url === "/file")
      return response.writeHead(200, { "content-type": "text/csv", "content-disposition": "attachment; filename=a.csv" }).end("a")
    response.writeHead(200, { "content-type": "text/html" }).end(`
      <a id="help" target="_blank" href="${shared.siteOrigin}/help">help</a>
      <a id="silent" target="_blank" href="${shared.silentOrigin}/video">silent</a>
      <a id="file" target="_blank" href="/file">file</a>
      <a id="report" href="/report">report</a>
      <button id="late" onclick="const tab = window.open(); setTimeout(() => { tab.location = '${shared.siteOrigin}/late' }, 200)">late</button>`)
  })
  shared.silentOrigin = await listen(shared.silent)
  shared.siteOrigin = await listen(shared.site)
  shared.origin = await listen(shared.loginom)
  shared.profile = await mkdtemp(join(tmpdir(), "window-links-"))
  shared.context = await chromium.launchPersistentContext(shared.profile, {
    executablePath: await productBrowserExecutable(browserPath, shared.profile), headless: true, chromiumSandbox: true,
  })
  shared.page = shared.context.pages()[0]
  await shared.page.goto(shared.origin)
  await sendLinksOut(shared.context, shared.page, shared.origin, link => shared.links.push(link))
  sendDownloadsOut(shared.page, () => shared.busy, file => shared.files.push(file))
  shared.browser = await shared.context.newCDPSession(shared.page)
})
after(async () => {
  await shared.context?.close()
  for (const server of [shared.site, shared.loginom]) server?.close()
  shared.silent?.close()
  if (shared.profile) await rm(shared.profile, { recursive: true, force: true })
})
beforeEach(() => Object.assign(shared, { links: [], files: [], busy: false }))

const until = async (ready, limit = 7_000) => {
  const end = Date.now() + limit
  while (!await ready()) {
    assert(Date.now() < end, "the state did not come")
    await new Promise(resolve => setTimeout(resolve, 20))
  }
}
const alone = async () => (await shared.browser.send("Target.getTargets")).targetInfos.filter(target => target.type === "page").length === 1
const sent = async link => {
  await until(async () => shared.links.length > 0 && await alone())
  assert.deepEqual(shared.links, [link])
}

test("a link to another site leaves the window", { skip }, async () => {
  await shared.page.click("#help")
  await sent(`${shared.siteOrigin}/help`)
})

test("a site that never answers does not leave its blank tab", { skip }, async () => {
  const started = Date.now()
  await shared.page.click("#silent")
  await sent(`${shared.silentOrigin}/video`)
  assert(Date.now() - started < 3_000)
})

test("a tab the browser opens itself leaves too", { skip }, async () => {
  await shared.page.click("#report", { modifiers: ["Control"] })
  await sent(`${shared.origin}/report`)
})

test("a tab that gets its address later leaves with it", { skip }, async () => {
  await shared.page.click("#late")
  await sent(`${shared.siteOrigin}/late`)
})

test("an empty tab is closed without a link", { skip }, async () => {
  await shared.page.evaluate(() => void open())
  await until(async () => !await alone())
  await until(alone)
  assert.deepEqual(shared.links, [])
})

test("a file the person downloads in the window is handed over whole", { skip }, async () => {
  await shared.page.click("#file")
  await until(async () => shared.files.length > 0 && await alone())
  assert.deepEqual(shared.files.map(file => file.name), ["a.csv"])
  assert.equal(await readFile(shared.files[0].path, "utf8"), "a")
  assert.deepEqual(shared.links, [])
})

test("a file the agent downloads stays with the agent", { skip }, async () => {
  shared.busy = true
  const download = shared.page.waitForEvent("download")
  await shared.page.click("#file")
  assert.equal(await (await download).failure(), null)
  await until(alone)
  assert.deepEqual(shared.files, [])
})
