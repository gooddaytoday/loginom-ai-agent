import assert from "node:assert/strict"
import test from "node:test"
import { protocolUrls, startupUrls } from "../../../desktop/src/main/lifecycle/deep-link.ts"
import { desktopScheme } from "../../../product/src/index.ts"
import { fixture } from "./fixture.mjs"

const windows = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/152.0.0.0 Safari/537.36"

test("Windows Studio sends creation and editing snapshots to the selected Desktop channel", async (t) => {
  for (const [channel, scheme, label] of [
    ["prod", "loginom-ai-agent", "Открыть чат в Desktop"],
    ["beta", "loginom-ai-agent-beta", "Desktop Beta"],
    ["dev", "loginom-ai-agent-dev", "Desktop Dev"],
  ]) {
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
