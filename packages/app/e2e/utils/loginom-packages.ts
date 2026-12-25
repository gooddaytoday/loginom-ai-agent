import { expect, type Page } from "@playwright/test"
import { provider, sessionHref } from "./app"
import { loginomProductPlugin } from "./loginom-settings"
import { MockRpcError } from "./mock-api"
import type { MockServerConfig } from "./mock-server"
import { mockWorkspace, type WorkspaceInput } from "./workspace"

// The desktop product with the Loginom field and sidebar. Every package is made up.
const file = (folder: string, name: string, modifiedAt: string) => ({
  kind: "package" as const,
  name: `${name}.lgp`,
  path: `${folder}/${name}.lgp`,
  modifiedAt,
  sizeBytes: 64_000,
})

const directory = (folder: string, name: string) => ({ kind: "folder" as const, name, path: `${folder}/${name}` })

const stored = {
  "/user": [
    directory("/user", "Архив"),
    directory("/user", "Закрытая"),
    file("/user", "Выручка", "2026-02-03T12:00:00Z"),
    file("/user", "Маржа", "2026-01-15T12:00:00Z"),
  ],
  "/user/Архив": [file("/user/Архив", "Маржа прошлого года", "2025-03-01T12:00:00Z")],
  "/common": [file("/common", "Общая маржа", "2026-01-20T12:00:00Z")],
}

/** The skills behind the package buttons, as the product's server lists them. */
export const packageSkills = ["package-review", "workflow-refactor", "loginom-dashboard", "loginom-automation"].map(
  (id) => ({ id, name: id, path: `/skills/${id}/SKILL.md`, content: id }),
)

/** Answers for Loginom's connection and its folders; a test may change `connection` while the page is open. */
export function loginomPackages(list: (folder: string) => Promise<void> | void = () => {}) {
  const connection = { state: "ready", generation: 1, username: "analyst" }

  const onRpc: NonNullable<MockServerConfig["onRpc"]> = async ({ rpcID, method, body }) => {
    if (rpcID === "loginom.connection" && method === "probe") return { output: { reachable: true } }

    if (rpcID === "loginom.connection")
      return { output: { ok: true, value: {
        revision: 1, url: "https://loginom.example/", folder: "/user", hasPassword: false, failed: false, ...connection,
      } } }

    if (rpcID !== "loginom.packages" || method !== "list") return
    const folder = String(Object(Object(body).input).folder)
    await list(folder)
    const entries = Object.entries(stored).find(([path]) => path === folder)?.[1]

    return entries
      ? { output: { folder, slow: false, entries } }
      : new MockRpcError({ type: "unavailable", message: "No access" })
  }

  return { connection, onRpc }
}

export const plus = (page: Page) => page.locator('[data-action="composer-attach"]').filter({ visible: true })

/** `window` adds parameters of the fixture page `windows-menu.html`, such as the answer of its save dialog. */
export async function openProduct(
  page: Page,
  { window, ...input }: Partial<WorkspaceInput> & { window?: Record<string, string> } = {},
) {
  const view = await mockWorkspace(page, {
    name: "Reports",
    sessions: [{ id: "ses_picker", title: "Отчёт" }],
    seed: { locale: "ru", storage: { "opencode.e2e.loginom-composer": "1", "opencode.e2e.loginom-navigation": "1" } },
    plugins: [loginomProductPlugin],
    provider: provider({ id: "sol", name: "Sol", variants: { high: {} } }),
    onFileWrite: () => {},
    onRpc: loginomPackages().onRpc,
    ...input,
  })

  await page.goto(`/e2e/utils/windows-menu.html?${new URLSearchParams({
    server: view.server, os: "macos", path: sessionHref("ses_picker", "sidecar"), ...window,
  })}`)
  await expect(plus(page)).toBeEnabled()
}

export async function openPicker(page: Page) {
  await plus(page).click()
  await page.getByRole("menuitem", { name: "Пакет из Loginom", exact: true }).click()

  return page.getByRole("dialog", { name: "Пакет из Loginom" })
}
