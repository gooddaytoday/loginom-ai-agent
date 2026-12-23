import type { OpenCodeEvent } from "@opencode/client/promise"
import { expect, test } from "@playwright/test"
import { SERVER, sessionHref } from "../utils/app"
import { idleLoginomHeaderRpc } from "../utils/loginom-windows"
import { mockWorkspace } from "../utils/workspace"

const directory = "C:/Loginom/OpenChat"

const shownID = "ses_open_chat_shown"

const askedID = "ses_open_chat_asked"

for (const { front, title } of [
  { front: "yes", title: "the window that answers shows the conversation" },
  { front: "no", title: "the other windows stay where they are" },
])
  test(`«Открыть чат» in the Loginom window: ${title}`, async ({ page }) => {
    const locales: unknown[] = []

    const workspace = await mockWorkspace(page, {
      name: "Продажи",
      directory,
      sessions: [
        { id: shownID, title: "Проверка отчёта" },
        { id: askedID, title: "Итоги по товарам" },
      ],
      onRpc(request) {
        if (request.rpcID === "loginom.windows") locales.push(request.body)

        return idleLoginomHeaderRpc(request)
      },
      seed: { locale: "ru", storage: { "opencode.e2e.loginom-navigation": "1" } },
    })
    const desktop = new URLSearchParams({
      server: SERVER,
      mode: "stopped",
      path: sessionHref(shownID, "sidecar"),
      loginomWindow: "taskbar",
      loginomFront: front,
    })
    await page.goto(`/e2e/utils/settings-wsl.html?${desktop}`)
    const header = page.locator("[data-session-title]")
    await expect(header.getByRole("heading", { name: "Проверка отчёта", exact: true })).toBeVisible()
    // The panel in the Loginom window speaks the language of the chat.
    await expect.poll(() => locales.at(-1)).toEqual({ input: { locale: "ru" } })

    workspace.push([
      {
        type: "rpc.loginom.windows.openChat",
        id: "evt_open_chat",
        created: 1,
        location: { directory },
        data: { sessionID: askedID },
      } satisfies OpenCodeEvent,
    ])
    await expect(page.getByLabel("Loginom actions")).toContainText(`front:${askedID}`)
    await expect(
      header.getByRole("heading", { name: front === "yes" ? "Итоги по товарам" : "Проверка отчёта", exact: true }),
    ).toBeVisible()
  })
