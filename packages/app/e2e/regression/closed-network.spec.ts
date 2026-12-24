import { expect, test, type Page } from "@playwright/test"
import { NO_PROVIDER } from "../utils/app"
import { openNetworkSettings } from "../utils/loginom-settings"
import { APP_READY_TIMEOUT } from "../utils/waits"
import { mockWorkspace, openDraft } from "../utils/workspace"

// Loginom AI Agent, closed network: nothing on an open page keeps offering what the network no longer reaches. Each
// test starts on the Internet, where the offer stays, and closes the network under the open page.

const directory = "C:/OpenCode/Closed network"

function network() {
  let mode: "online" | "closed" = "online"

  return {
    onRpc: ({ rpcID, method }: { rpcID: string; method: string }) => {
      if (rpcID === "loginom.network" && method === "status")
        return { output: { network: { mode, allowed: ["https://loginom.example"] } } }

      if (rpcID === "loginom.permission" && method === "terminalPolicy")
        return { output: { disabled: mode === "closed" } }
    },
    /** As the service does: its providers reload with the network, and it says so. */
    async close(push: Awaited<ReturnType<typeof mockWorkspace>>["push"]) {
      mode = "closed"
      await push([
        { id: "evt_provider", created: 1_700_000_001_000, location: { directory }, type: "provider.updated", data: {} },
      ])
    },
  }
}

const row = (page: Page, name: string) => page.getByTestId("settings-screen").getByText(name, { exact: true })

for (const offer of [
  { tab: "appearance", name: "Terminal Font", stays: "Code Font" },
  { tab: "servers", name: "Terminal shell", stays: "Connection" },
]) {
  test(`${offer.tab} settings drop “${offer.name}” when the network closes`, async ({ page }) => {
    const service = network()
    const { push } = await mockWorkspace(page, { name: "Closed network", directory, onRpc: service.onRpc })
    await page.goto(`/settings?tab=${offer.tab}`)
    await expect(row(page, offer.name).first()).toBeVisible({ timeout: APP_READY_TIMEOUT })

    await service.close(push)
    await expect(row(page, offer.name)).toHaveCount(0)
    await expect(row(page, offer.stays).first()).toBeVisible()
  })
}

test("the shortcuts list forgets the usage and the terminal of a closed network", async ({ page }) => {
  const service = network()
  // The list knows the commands of a conversation once one was open.
  const { push } = await openDraft(page, { name: "Closed network", directory, onRpc: service.onRpc })
  await page.goto("/settings?tab=shortcuts")
  await expect(row(page, "View usage")).toBeVisible({ timeout: APP_READY_TIMEOUT })
  await expect(row(page, "Terminal")).toBeVisible()

  await service.close(push)
  await expect(row(page, "View usage")).toHaveCount(0)
  await expect(row(page, "Terminal")).toHaveCount(0)
  await expect(row(page, "Choose model")).toBeVisible()
})

test("opening websites is switched off with a reason when the network closes", async ({ page }) => {
  const service = network()
  const { push } = await mockWorkspace(page, { name: "Closed network", directory, onRpc: service.onRpc })
  await page.goto("/settings?tab=permissions")
  const websites = page.getByRole("combobox", { name: "Open websites" })
  await expect(websites).toBeEnabled({ timeout: APP_READY_TIMEOUT })

  await service.close(push)
  await expect(websites).toBeDisabled()
  await expect(websites).toHaveAccessibleDescription("Websites are unavailable in a closed network.")
  await expect(page.getByRole("combobox", { name: "Create and change project files" })).toBeEnabled()
})

test("the model picker without models offers only the company's own server in a closed network", async ({ page }) => {
  const service = network()
  const workspace = await openDraft(page, {
    name: "Closed network",
    directory,
    provider: NO_PROVIDER,
    integrations: [],
    onRpc: (request) =>
      request.rpcID === "loginom.model-server" && request.method === "catalogAvailable"
        ? { output: { ok: true, value: false, connectAllowed: true } }
        : service.onRpc(request),
  })
  await page.locator('[data-action="composer-model"]').click()
  const picker = page.getByRole("dialog")
  await expect(picker.getByText("Add more models", { exact: true })).toBeVisible()
  const promise = page.getByText("Connect to 75+ providers")
  await expect(promise).toHaveCount(1)
  await expect(picker.getByText("Free models provided by OpenCode", { exact: true })).toBeVisible()

  await service.close(workspace.push)
  await expect(picker.getByRole("button", { name: "Connect your own server", exact: true })).toBeVisible()
  for (const text of ["Free models provided by OpenCode", "Add more models", "More providers"])
    await expect(picker.getByText(text, { exact: true })).toHaveCount(0)
  await expect(promise).toHaveCount(0)
  await picker.getByRole("button", { name: "Connect your own server", exact: true }).click()
  const form = page.getByRole("dialog", { name: "Custom server (OpenAI-compatible)", exact: true })
  await expect(form.getByLabel("Address", { exact: true })).toHaveAccessibleDescription(
    "In the closed network this address becomes allowed.",
  )
})

test("the palette promises no subscription and no usage in a closed network", async ({ page }) => {
  const service = network()
  const workspace = await openDraft(page, { name: "Closed network", directory, onRpc: service.onRpc })
  await service.close(workspace.push)
  await page.keyboard.press("ControlOrMeta+Shift+P")
  const palette = page.getByRole("dialog")
  await palette.getByRole("combobox").fill("connect model")
  await expect(palette.getByText("Connect your own server.", { exact: true })).toBeVisible()
  await palette.getByRole("combobox").fill("view usage")
  await expect(palette.getByRole("option", { name: /^View usage/ })).toHaveCount(0)
})

test("the connect window calls what is left programs on this computer", async ({ page }) => {
  const service = network()
  const workspace = await openDraft(page, {
    name: "Closed network",
    directory,
    integrations: [{ id: "lmstudio", name: "LMStudio", methods: [{ type: "key" }], connections: [] }],
    onRpc: service.onRpc,
  })
  await page.keyboard.press("ControlOrMeta+Shift+P")
  await page.getByRole("dialog").getByRole("combobox").fill("connect model")
  await page.keyboard.press("Enter")
  const connect = page.getByRole("dialog")
  await expect(connect.getByText("LMStudio", { exact: true })).toBeVisible()
  await expect(connect.getByText("Services", { exact: true })).toBeVisible()

  await service.close(workspace.push)
  await expect(connect.getByText("Programs on this computer", { exact: true })).toBeVisible()
  await expect(connect.getByText("Services", { exact: true })).toHaveCount(0)
  // The company's own server is no program of this computer.
  const order = await connect.innerText()
  expect(order.indexOf("Custom server")).toBeLessThan(order.indexOf("Programs on this computer"))
})

for (const { mode, proxy, spelling } of [
  { mode: "online", proxy: 0, spelling: "Подчёркивать ошибки при вводе" },
  {
    mode: "closed",
    proxy: 1,
    spelling: "Подчёркивать ошибки при вводе. Новые словари скачиваются только в режиме «Интернет».",
  },
] as const) {
  test(`general settings explain the proxy and the spelling dictionaries (${mode})`, async ({ page }) => {
    const settings = await openNetworkSettings(page, {
      proxy: "direct",
      network: { mode, saved: mode, allowed: [], managed: false, policyFile: "/etc/loginom-ai-agent/policy.json" },
    })
    await settings.getByRole("tab", { name: "Общие", exact: true }).click()
    await expect(settings.getByText(spelling, { exact: true })).toBeVisible()
    await expect(settings.getByRole("switch", { name: "Системный прокси" })).toBeVisible()
    await expect(settings.getByText("Не используется в закрытом контуре", { exact: true })).toHaveCount(proxy)
  })
}

test("a tip that leads to a website goes away when the network closes", async ({ page }) => {
  const service = network()
  await page.clock.install()
  const { push } = await mockWorkspace(page, { name: "Closed network", directory, onRpc: service.onRpc })
  await page.goto("/")
  const tip = page.getByText("Control your browser", { exact: true })
  await expect(async () => {
    await page.clock.runFor(30_000)
    await expect(tip).toBeVisible({ timeout: 500 })
  }).toPass({ timeout: 30_000 })

  await service.close(push)
  await page.clock.runFor(5_000)
  await expect(tip).toHaveCount(0)
})
