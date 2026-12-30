import assert from "node:assert/strict"
import { readdir } from "node:fs/promises"
import { join, relative } from "node:path"
import { expect } from "../../packages/app/node_modules/@playwright/test/index.mjs"

export async function zipCommand(...args) {
  const proc = Bun.spawn(["unzip", ...args], { stdout: "pipe", stderr: "ignore" })
  const bytes = Buffer.from(await new Response(proc.stdout).arrayBuffer())
  assert.equal(await proc.exited, 0, "unzip failed")
  return bytes
}

export async function exportDiagnostics(desktop, page, home) {
  const downloads = await desktop.evaluate(({ app }) => app.getPath("downloads"))
  assert(!relative(home, downloads).startsWith(".."), "Diagnostics destination escaped the test home")
  const archives = async () => (await readdir(downloads)).filter((file) => /-debug-.*\.zip$/.test(file))
  const before = await archives()
  await page.keyboard.press("Control+Shift+P")
  const palette = page.getByRole("dialog").filter({ has: page.getByRole("combobox") })
  const locale = await page.locator("html").getAttribute("lang")
  await palette.getByRole("combobox").fill(locale?.startsWith("ru") ? "Экспортировать журналы" : "Export logs")
  await palette.getByRole("option", { name: /^(Export logs|Экспортировать журналы)/ }).click()
  let zip
  await expect.poll(async () => {
    const added = (await archives()).filter((name) => !before.includes(name))
    if (added.length !== 1) return false
    const candidate = join(downloads, added[0])
    try {
      await zipCommand("-tq", candidate)
      zip = candidate
      return true
    } catch {
      return false
    }
  }, { timeout: 60_000 }).toBe(true)
  return zip
}
