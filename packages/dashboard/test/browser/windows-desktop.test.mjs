import assert from "node:assert/strict"
import test from "node:test"
import { protocolUrls, startupUrls } from "../../../desktop/src/main/lifecycle/deep-link.ts"
import { desktopScheme } from "../../../product/src/index.ts"
import { fixture } from "./fixture.mjs"

const windows = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/152.0.0.0 Safari/537.36"
const channels = [
  ["prod", "loginom-ai-agent", "Открыть чат в Desktop"],
  ["beta", "loginom-ai-agent-beta", "Desktop Beta"],
  ["dev", "loginom-ai-agent-dev", "Desktop Dev"],
]

test("Windows Studio sends creation and editing snapshots to the selected Desktop channel", async (t) => {
  for (const [channel, scheme, label] of channels) {
    await t.test(channel, async (t) => {
      const app = await fixture(t, { userAgent: windows })
      const { page } = app
      const link = page.getByRole("link", { name: label, exact: true })
      await page.getByRole("button", { name: "Создать dashboard", exact: true }).click()
      await link.waitFor()
      assert.equal(await page.evaluate(() => window.desktopLinks.length), 0)
      await link.click()
      const [create] = await page.evaluate(() => window.desktopLinks)

      app.publish()
      await page.getByRole("button", { name: "Вернуться к сценарию", exact: true }).click()
      await page.getByRole("button", { name: "Dashboard", exact: true }).click()
      await app.settled()
      await page.getByRole("button", { name: "Изменить в чате", exact: true }).click()
      await link.waitFor()
      assert.equal(await page.evaluate(() => window.desktopOpens.length), 0)
      assert.equal(await link.getAttribute("target"), "_blank")
      assert.equal(await link.getAttribute("rel"), "noopener")
      await link.click()
      const [, edit] = await page.evaluate(() => window.desktopLinks)

      const registered = desktopScheme(channel, "win32")
      for (const [url, action, id] of [
        [create, "create", "00000000-0000-4000-8000-000000000001"],
        [edit, "edit", "00000000-0000-4000-8000-000000000002"],
      ]) {
        assert.equal(url, `${scheme}://dashboard?id=${id}&action=${action}`)
        assert.deepEqual(startupUrls(["desktop.exe", url], "win32", registered), [url])
        assert.deepEqual(protocolUrls(["desktop.exe", url], registered), [url])
        if (channel !== "prod") assert.deepEqual(protocolUrls(["desktop.exe", url], "loginom-ai-agent"), [])
      }
      assert.deepEqual(app.snapshots.map((snapshot) => snapshot.published), [false, true])
      assert.deepEqual(app.errors, [])
    })
  }
})

test("Windows Studio keeps all Desktop channel labels visible and clickable", async (t) => {
  for (const width of [1280, 390, 320]) {
    await t.test(`${width} px`, async (t) => {
      const app = await fixture(t, { userAgent: windows })
      const { page } = app
      await page.setViewportSize({ width, height: 720 })

      async function clickChannels(action) {
        for (const [, , label] of channels) {
          const link = page.getByRole("link", { name: label, exact: true })
          const { left, right, visible } = await link.evaluate((element) => {
            const range = document.createRange()
            range.selectNodeContents(element)
            const { left, right } = range.getBoundingClientRect()
            const bounds = element.getBoundingClientRect()
            return { left, right, visible: left >= bounds.left && right <= bounds.right }
          })
          assert.ok(visible && left >= 0 && right <= width && right > left, `${action} ${label} is clipped at ${width} px (${left}–${right})`)
          await link.click()
        }
        assert.deepEqual(await page.evaluate(() => [window.innerWidth, document.documentElement.scrollWidth]), [width, width])
        const urls = await page.evaluate(() => window.desktopLinks.splice(0))
        assert.deepEqual(
          urls.map((url) => [new URL(url).protocol, new URL(url).searchParams.get("action")]),
          channels.map(([, scheme]) => [`${scheme}:`, action]),
        )
      }

      await page.getByRole("button", { name: "Создать dashboard", exact: true }).click()
      await clickChannels("create")
      app.publish()
      await page.getByRole("button", { name: "Вернуться к сценарию", exact: true }).click()
      await page.getByRole("button", { name: "Dashboard", exact: true }).click()
      await app.settled()
      await page.getByRole("button", { name: "Изменить в чате", exact: true }).click()
      await clickChannels("edit")
      assert.deepEqual(app.errors, [])
    })
  }
})
