import { copyFile, mkdir, readFile } from "node:fs/promises"
import { basename, join } from "node:path"
import { expect, type Page } from "@playwright/test"
import { SERVER, sessionHref } from "./app"
import { mockWorkspace } from "./workspace"

const fixtures = {
  "demo.lgp": new URL("../../../loginom-host/test/fixtures/package-docs/demo.lgp", import.meta.url),
  "reference.lgp": new URL("../../../../evals/tasks/filter-active-rows/reference.lgp", import.meta.url),
}

export async function makeLocalPackage(directory: string, name: keyof typeof fixtures) {
  await mkdir(directory, { recursive: true })
  const file = join(directory, name)
  await copyFile(fixtures[name], file)

  return file
}

export async function openLocalPackages(
  page: Page,
  directory: string,
  options: { desktop?: boolean; startOnPackages?: boolean } = {},
) {
  const view = await mockWorkspace(page, {
    name: "Packages",
    seed: { locale: "ru", storage: { "opencode.e2e.loginom-composer": "1" } },
    onFileWrite: () => {},
  })

  const localDirectory = directory.replaceAll("\\", "/")
  await page.route(/\/api\/fs\/read\/(?:demo|reference)\.lgp(?:\?|$)/, async (route) => {
    const url = new URL(route.request().url())
    const location = url.searchParams.get("location[directory]")

    if (options.desktop !== false && location?.replace(/\/$/, "") !== localDirectory)
      return route.fulfill({ status: 404 })

    const content = await readFile(join(directory, basename(url.pathname))).catch(() => undefined)

    return content
      ? route.fulfill({ body: content, contentType: "application/octet-stream" })
      : route.fulfill({ status: 404 })
  })
  const session = view.sessions[0]

  if (!session) throw new Error("Missing package test session")

  const route = options.startOnPackages ? "/page/loginom-gui/packages" : sessionHref(session.id)

  if (options.desktop === false) {
    await page.goto(route)

    return
  }

  const query = new URLSearchParams({
    server: SERVER,
    direction: "ltr",
    "desktop-files": localDirectory,
  })

  await page.goto(`/e2e/utils/app-direction.html?${query}#${route}`)
}

export async function openLocalPackageDiagram(page: Page, file: string) {
  await expect(page.locator('[data-component="composer-editor"]')).toBeEditable()
  await page
    .locator('[data-action="composer-attach"], [data-action="composer-attach-file"]')
    .filter({ visible: true })
    .click()
  const chooser = page.waitForEvent("filechooser")
  await page.getByRole("menuitem", { name: /Файл с компьютера/ }).click()
  await (await chooser).setFiles(file)
  await expect(page.getByRole("button", { name: `Убрать пакет ${basename(file)}` })).toBeVisible()
  await page.getByRole("button", { name: "Схема пакета" }).click()
  await expect(page.getByRole("heading", { name: basename(file), exact: true })).toBeVisible()
}
