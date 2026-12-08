import { SESSION_DESKTOP_MIN_WIDTH } from "@opencode/plugin/gui/builtin"
import { expectTargetSize, narrowViewports } from "../utils/narrow-layout"
import { permissionAutoApproveEnabled } from "../../src/settings/pages"
import { readFile, unlink } from "node:fs/promises"
import { expect, test, type Page, type TestInfo, type ViewportSize } from "@playwright/test"
import { fileURLToPath } from "node:url"
import type { OpenCodeEvent, SessionMessageInfo } from "@opencode/client/promise"
import { Schema } from "effect"
import {
  NO_PROVIDER,
  REMOTE_SERVER,
  SERVER,
  T0,
  draftHref,
  expectPath,
  holdRoute,
  holdSessionAndDraftModules,
  pageMessagesFrom,
  project,
  seed,
  session,
  sessionHref,
} from "../utils/app"
import { openFileLauncher, reviewTabs } from "../utils/side-panel"
import { mockServers, type MockSession } from "../utils/mock-server"
import { idleLoginomHeaderRpc, openLoginomWindowFixture } from "../utils/loginom-windows"
import { fixture, mockStressTimeline } from "../utils/session-fixture"
import { fileNode, mockWorkspace, newSessionLocation, openSession } from "../utils/workspace"
import { expectSessionTitle } from "../utils/waits"
import { openWithDirection } from "../utils/direction"
import { packageNodeGuids, savedPackageFixture } from "../utils/loginom-schema"
import {
  makeLocalPackage,
  makeLocalPackageReplacement,
  openLocalPackageDiagram,
  openLocalPackages,
  withLocalPackageServer,
} from "../utils/loginom-local-packages"
import { loginomProductPlugin, loginomSettingsFixture } from "../utils/loginom-settings"

const a = { id: "ses_tab_a", title: "Tab A session" }

const b = { id: "ses_tab_b", title: "Tab B session" }

const c = { id: "ses_tab_c", title: "Tab C session" }

test.use({ serviceWorkers: "block" })

const isNarrowViewport = (viewport: ViewportSize | null) => (viewport?.width ?? 1280) < SESSION_DESKTOP_MIN_WIDTH

const RpcError = Schema.TaggedStruct("RpcError", { type: Schema.String, message: Schema.String })

// Packages attached in the tests below, served back by file name from the folder the composer uploaded them to.
const attachedPackages = new Map([
  ["reference.lgp", new URL("../../../../evals/tasks/filter-active-rows/reference.lgp", import.meta.url)],
  ["demo.lgp", new URL("../../../loginom-host/test/fixtures/package-docs/demo.lgp", import.meta.url)],
  [
    "cohort.lgp",
    new URL(
      "../../../../evals/tasks/analytic-business/observed-purchase-cohort-retention-business/reference.lgp",
      import.meta.url,
    ),
  ],
])

async function attachedPackage(path: string) {
  const file = attachedPackages.get(path)

  return file && { content: (await readFile(file)).toString("base64"), encoding: "base64" }
}

async function attachPackages(page: Page, ...names: string[]) {
  const files = await packageFiles(names)
  await page
    .locator('[data-action="composer-attach"], [data-action="composer-attach-file"]')
    .filter({ visible: true })
    .click()
  const chooser = page.waitForEvent("filechooser")
  await page.getByRole("menuitem", { name: /Файл с компьютера/ }).click()
  await (await chooser).setFiles(files)
  await Promise.all(names.map((name) => expect(page.getByRole("button", { name: `Убрать пакет ${name}` })).toBeVisible()))
}

// The innermost element that holds the package's remove button is its card row.
function packageDiagram(page: Page, name: string) {
  return page
    .locator("div")
    .filter({ has: page.getByRole("button", { name: `Убрать пакет ${name}`, exact: true }) })
    .last()
    .getByRole("button", { name: "Схема пакета" })
}

test("a late read of an attached package never replaces the diagram opened after it", async ({ page }) => {
  await openSession(page, {
    name: "Packages",
    seed: { locale: "ru", storage: { "opencode.e2e.loginom-composer": "1" } },
    onFileWrite: () => {},
    fileContent: attachedPackage,
  })
  await attachPackages(page, "reference.lgp", "demo.lgp")
  const referenceRead = await holdRoute(page, /\/api\/fs\/read\/reference\.lgp(?:\?|$)/)
  const demoRead = await holdRoute(page, /\/api\/fs\/read\/demo\.lgp(?:\?|$)/)

  await packageDiagram(page, "reference.lgp").click()
  const reference = await referenceRead.arrived
  await packageDiagram(page, "demo.lgp").click()
  await demoRead.arrived
  // The new read must cancel the old one before navigation can cancel it.
  await expect.poll(() => reference.failure()?.errorText).toBe("net::ERR_ABORTED")

  demoRead.release()
  await expect(page.getByRole("heading", { name: "demo.lgp", exact: true })).toBeVisible()
  referenceRead.release()
  await expect(page.getByRole("heading", { name: "reference.lgp", exact: true })).toHaveCount(0)
  await expect(page.getByRole("region", { name: "Схема пакета" }).getByRole("button", { name: "Калькулятор" })).toBeVisible()
})

test("leaving a conversation cancels an attached package read even when the conversation is reopened", async ({
  page,
  viewport,
}) => {
  const narrow = isNarrowViewport(viewport)

  const visit = async (sessionID: string) => {
    if (narrow) await page.getByRole("button", { name: "Вкладки", exact: true }).click()
    const navigation = narrow ? page.locator('[data-slot="mobile-tabs-drawer"]') : page
    await navigation.locator(`a[data-titlebar-tab-link][href="${sessionHref(sessionID)}"]`).click()
  }

  await openSession(page, {
    name: "Packages",
    sessions: [a, b],
    seed: { locale: "ru", storage: { "opencode.e2e.loginom-composer": "1" } },
    onFileWrite: () => {},
    fileContent: attachedPackage,
  })
  await attachPackages(page, "reference.lgp")
  const held = await holdRoute(page, /\/api\/fs\/read\/reference\.lgp(?:\?|$)/)

  await packageDiagram(page, "reference.lgp").click()
  const request = await held.arrived
  await visit(b.id)
  await expectPath(page, sessionHref(b.id))
  await expect.poll(() => request.failure()?.errorText).toBe("net::ERR_ABORTED")

  await visit(a.id)
  await expectPath(page, sessionHref(a.id))
  held.release()
  await expect(packageDiagram(page, "reference.lgp")).toBeVisible()

  await packageDiagram(page, "reference.lgp").click()
  await expect(page.getByRole("heading", { name: "reference.lgp", exact: true })).toBeVisible()
})

test("a package attached to a new draft on another server opens its diagram from that server", async ({ page }) => {
  const directory = "/remote/packages"
  const reads: string[] = []

  await mockServers(page, {
    [SERVER]: {
      directory: "C:/OpenCode/Local",
      project: project({ id: "proj_local", directory: "C:/OpenCode/Local" }),
      provider: NO_PROVIDER,
      sessions: [],
      pageMessages: () => ({ items: [] }),
      fileContent: (path) => void reads.push(`local:${path}`),
    },
    [REMOTE_SERVER]: {
      directory,
      project: project({ id: "proj_remote", directory, name: "remote-packages" }),
      provider: {
        all: [{ id: "remote", name: "Remote", models: { remote: { id: "remote", name: "Remote model" } } }],
        connected: ["remote"],
        default: { providerID: "remote", modelID: "remote" },
      },
      sessions: [],
      pageMessages: () => ({ items: [] }),
      onFileWrite: () => {},
      fileContent: (path) => {
        reads.push(`remote:${path}`)

        return attachedPackage(path)
      },
    },
  })
  await seed(page, {
    locale: "ru",
    servers: [REMOTE_SERVER],
    tabs: [{ draft: "draft_remote_package", directory, server: REMOTE_SERVER }],
    storage: { "opencode.e2e.loginom-composer": "1" },
  })
  await page.goto(draftHref("draft_remote_package"))
  await expect(page.locator('[data-component="composer-editor"]')).toBeEditable()
  await attachPackages(page, "cohort.lgp")
  await packageDiagram(page, "cohort.lgp").click()
  await expect(page.getByRole("heading", { name: "cohort.lgp", exact: true })).toBeVisible()
  await page.getByRole("region", { name: "Схема пакета" }).getByRole("button", { name: "Полностью наблюдаемые периоды" }).click()
  await expect(page.getByText("Условие", { exact: true }).locator("..")).toContainText(
    "observed = 1 И age_month в интервале от 0 до 2",
  )
  expect(reads).toEqual(["remote:cohort.lgp"])
})

function packageFiles(names: string[]) {
  return Promise.all(
    names.map(async (name) => {
      const file = attachedPackages.get(name)

      if (!file) throw new Error(`Unknown package fixture: ${name}`)

      return { name, mimeType: "application/octet-stream", buffer: await readFile(file) }
    }),
  )
}

for (const viewport of [
  { width: 1440, height: 900 },
  { width: 390, height: 844 },
]) {
  test(`Loginom attached package cards open their diagrams at ${viewport.width}px`, async ({ page }, testInfo) => {
    await page.setViewportSize(viewport)

    const writes: string[] = []
    const packageRequests: string[] = []
    const rpc: string[] = []
    const prompts: string[] = []

    const workspace = await openSession(page, {
      name: "Packages",
      seed: { locale: "ru", storage: { "opencode.e2e.loginom-composer": "1" } },
      onFileWrite: (write) => void writes.push(write.path),
      fileContent: attachedPackage,
      onRpc: ({ rpcID, method }) => {
        rpc.push(`${rpcID}/${method}`)
      },
      onPrompt: ({ sessionID }) => {
        prompts.push(sessionID)
      },
    })

    await page.route(/\/api\/rpc\/loginom\.(?:package|package-upload)\//, (route) => {
      packageRequests.push(new URL(route.request().url()).pathname)

      return route.abort()
    })
    await expect(workspace.editor).toBeEditable()
    const plus = page.locator('[data-action="composer-attach"], [data-action="composer-attach-file"]').filter({ visible: true })
    const graph = page.getByRole("region", { name: "Схема пакета" })

    await plus.click()
    await page.getByRole("menuitem", { name: "Выбрать пакет из Loginom…", exact: true }).click()
    const picker = page.getByRole("dialog", { name: "Из Loginom" })
    await picker.locator('input[accept=".lgp"]').setInputFiles(fileURLToPath(attachedPackages.get("reference.lgp")!))
    await expect(page.getByRole("button", { name: "Убрать пакет reference.lgp" })).toBeVisible()
    await page.getByRole("button", { name: "Схема пакета" }).click()
    await expect(page).toHaveURL((url) => url.pathname === "/page/loginom-gui/packages")
    await expect(page.getByRole("heading", { name: "reference.lgp", exact: true })).toBeVisible()
    const exporter = graph.getByRole("button", { name: "Export", exact: true })

    await expect(exporter).toContainText("Экспорт в текстовый файл")
    await graph.getByRole("button", { name: "Filter", exact: false }).click()
    await expect(page.getByRole("heading", { name: "Filter", exact: true })).toBeVisible()
    await expect(page.getByText("Условие", { exact: true }).locator("..")).toContainText("Active")
    await expect(page.getByRole("button", { name: "Загрузить копию и открыть" })).toBeVisible()
    await page.screenshot({ path: testInfo.outputPath("local-package.png") })

    await page.goBack()
    await page.getByRole("button", { name: "Убрать пакет reference.lgp" }).click()
    await plus.click()
    const chooser = page.waitForEvent("filechooser")
    await page.getByRole("menuitem", { name: /Файл с компьютера/ }).click()
    await (await chooser).setFiles(fileURLToPath(attachedPackages.get("demo.lgp")!))
    await expect(page.getByRole("button", { name: "Убрать пакет demo.lgp" })).toBeVisible()
    await page.getByRole("button", { name: "Схема пакета" }).click()
    await expect(page.getByRole("heading", { name: "demo.lgp", exact: true })).toBeVisible()
    await expect(graph.getByRole("button", { name: "Источник" }).locator("small")).toHaveText("Импорт из LGD-файла")
    await expect(graph.getByRole("button", { name: "Калькулятор" }).locator("small")).toHaveText("Калькулятор")
    await expect(graph).not.toContainText("TBG")
    const actions = page.getByRole("region", { name: "Что сделать с пакетом", exact: true })
    rpc.length = 0

    const compare = actions.getByRole("button", { name: "Сравнить Скоро", exact: true })
    await expect(compare).toBeDisabled()
    await compare.evaluate((element: HTMLButtonElement) => element.click())

    await expect(page.getByRole("heading", { name: "demo.lgp", exact: true })).toBeVisible()
    await expect(page.getByRole("dialog")).toHaveCount(0)
    expect(rpc).toEqual([])
    expect(prompts).toEqual([])
    expect(writes.map((path) => path.split("/").at(-1))).toEqual(["reference.lgp", "demo.lgp"])
    expect(packageRequests).toEqual([])
    await actions.scrollIntoViewIfNeeded()
    await page.screenshot({ path: testInfo.outputPath("attached-package.png") })
    await actions.getByRole("button", { name: /^Проверить / }).click()
    await expect(page.getByRole("heading", { name: "Проверить и улучшить", exact: true })).toBeVisible()
    await expect(page.getByText("demo.lgp · С компьютера", { exact: true })).toBeVisible()
    expect(prompts).toEqual([])
  })

  test(`reload restores the local package and its diagram at ${viewport.width}px`, async ({ page }, testInfo) => {
    await page.setViewportSize(viewport)
    const directory = testInfo.outputPath("packages")
    const file = await makeLocalPackage(directory, "demo.lgp")
    await openLocalPackages(page, directory)
    await openLocalPackageDiagram(page, file)
    const node = page.getByRole("region", { name: "Схема пакета" }).getByRole("button", { name: "Калькулятор", exact: true })
    await expect(node).toBeVisible()

    await page.reload()

    await expect(page.getByRole("heading", { name: "Пакеты", exact: true })).toBeVisible()
    await expect(page.getByRole("heading", { name: "demo.lgp", exact: true })).toBeVisible()
    await expect(node).toBeVisible()
    await page.screenshot({ path: testInfo.outputPath("restored-package.png") })
  })

  test(`reload reads a replaced local package with the same size and mtime at ${viewport.width}px`, async ({ page, baseURL }, testInfo) => {
    if (!baseURL) throw new Error("Missing package test renderer URL")
    await page.setViewportSize(viewport)
    await withLocalPackageServer({ page, renderer: baseURL, root: testInfo.outputPath("profile") }, async ({ directory, origin }) => {
      const { file, replace } = await makeLocalPackageReplacement(directory)
      const graph = page.getByRole("region", { name: "Схема пакета" })

      await page.getByRole("button", { name: "Из Loginom", exact: true }).click()
      await page.getByRole("dialog", { name: "Из Loginom" }).locator('input[accept=".lgp"]').setInputFiles(file)
      await expect(graph.getByRole("button", { name: "Калькулятор", exact: true })).toBeVisible()

      const url = new URL("/api/fs/read/demo.lgp", origin)
      url.searchParams.set("location[directory]", directory.replaceAll("\\", "/") + "/")

      const cachedBytes = () => page.evaluate(async (url) => {
        const response = await fetch(url)

        if (!response.ok) throw new Error(`Package read returned ${response.status}`)

        return new Uint8Array(await response.arrayBuffer()).toBase64()
      }, url.href)

      const original = (await readFile(file)).toString("base64")
      expect(await cachedBytes()).toEqual(original)
      await replace()

      await page.reload()
      await expect(page.getByRole("heading", { name: "demo.lgp", exact: true })).toBeVisible()
      await expect(graph.getByRole("button", { name: "Export", exact: true })).toBeVisible()
      expect(await cachedBytes()).toEqual(original)
      await page.screenshot({ path: testInfo.outputPath(`replaced-package-${viewport.width}.png`) })
    })
  })

  test(`reload explains a missing local package at ${viewport.width}px`, async ({ page }, testInfo) => {
    await page.setViewportSize(viewport)
    const directory = testInfo.outputPath("packages")
    const file = await makeLocalPackage(directory, "demo.lgp")
    await openLocalPackages(page, directory)
    await openLocalPackageDiagram(page, file)
    await expect(page.getByRole("region", { name: "Схема пакета" }).getByRole("button", { name: "Калькулятор", exact: true })).toBeVisible()
    await unlink(file)

    const restore = await holdRoute(page, /\/api\/fs\/read\/demo\.lgp\?/)

    try {
      await page.reload()
      await restore.arrived
      await expect(page.getByText("Открываем пакет с компьютера…", { exact: true })).toBeVisible()
    } finally {
      restore.release()
    }

    await expect(page.getByText("Не удалось открыть пакет с компьютера. Выберите файл ещё раз.", { exact: true })).toBeVisible()
    await expect(page.getByRole("heading", { name: "demo.lgp", exact: true })).toHaveCount(0)
    await expect(page.getByRole("region", { name: "Схема пакета" })).toHaveCount(0)
    await expect(page.getByRole("alert")).toHaveCount(0)
    await page.screenshot({ path: testInfo.outputPath("missing-package.png") })
  })

  test(`reload distinguishes same-name packages when a folder contains a literal backslash at ${viewport.width}px`, async ({ page, baseURL }, testInfo) => {
    test.skip(process.platform === "win32", "A literal backslash in a folder name requires a POSIX filesystem")

    if (!baseURL) throw new Error("Missing package test renderer URL")
    await page.setViewportSize(viewport)

    const root = testInfo.outputPath("profile")
    await makeLocalPackage(testInfo.outputPath("profile", "Sales", "West"), "reference.lgp", "demo.lgp")
    await withLocalPackageServer(
      { page, renderer: baseURL, root, directoryName: "Sales\\West" },
      async ({ directory }) => {
        const file = await makeLocalPackage(directory, "demo.lgp")
        const graph = page.getByRole("region", { name: "Схема пакета" })

        await page.getByRole("button", { name: "Из Loginom", exact: true }).click()
        await page.getByRole("dialog", { name: "Из Loginom" }).locator('input[accept=".lgp"]').setInputFiles(file)
        const calculator = graph.getByRole("button", { name: "Калькулятор", exact: true })
        await expect(calculator).toBeVisible()

        await page.reload()
        await expect(page.getByRole("heading", { name: "demo.lgp", exact: true })).toBeVisible()
        await expect(calculator).toBeVisible()
        await expect(graph.getByRole("button", { name: "Export", exact: true })).toHaveCount(0)
        await page.screenshot({ path: testInfo.outputPath(`literal-backslash-${viewport.width}.png`) })
      },
    )
  })

  test(`reload keeps the local package selection in each window at ${viewport.width}px`, async ({ page, context }, testInfo) => {
    const second = await context.newPage()
    await page.setViewportSize(viewport)
    await second.setViewportSize(viewport)
    const directory = testInfo.outputPath("packages")
    const demo = await makeLocalPackage(directory, "demo.lgp")
    const reference = await makeLocalPackage(directory, "reference.lgp")
    await openLocalPackages(page, directory)
    await openLocalPackageDiagram(page, demo)
    await openLocalPackages(second, directory, { startOnPackages: true })
    await second.getByRole("button", { name: "Из Loginom", exact: true }).click()
    await second.getByRole("dialog", { name: "Из Loginom" }).locator('input[accept=".lgp"]').setInputFiles(reference)
    await expect(second.getByRole("heading", { name: "reference.lgp", exact: true })).toBeVisible()
    await expect(second.getByRole("region", { name: "Схема пакета" }).getByRole("button", { name: "Export", exact: true })).toBeVisible()

    await Promise.all([page.reload(), second.reload()])

    await expect(page.getByRole("heading", { name: "demo.lgp", exact: true })).toBeVisible()
    await expect(page.getByRole("region", { name: "Схема пакета" }).getByRole("button", { name: "Калькулятор", exact: true })).toBeVisible()
    await expect(second.getByRole("heading", { name: "reference.lgp", exact: true })).toBeVisible()
    await expect(second.getByRole("region", { name: "Схема пакета" }).getByRole("button", { name: "Export", exact: true })).toBeVisible()
  })

  test(`web reload shows the empty Packages page at ${viewport.width}px`, async ({ page }, testInfo) => {
    await page.setViewportSize(viewport)
    const directory = testInfo.outputPath("packages")
    const file = await makeLocalPackage(directory, "demo.lgp")
    await openLocalPackages(page, directory, { desktop: false })
    await openLocalPackageDiagram(page, file)
    await expect(page.getByRole("region", { name: "Схема пакета" }).getByRole("button", { name: "Калькулятор", exact: true })).toBeVisible()

    await page.reload()

    await expect(page.getByRole("heading", { name: "Пакеты", exact: true })).toBeVisible()
    await expect(page.getByText("Откройте пакет из Loginom или загрузите копию с компьютера.")).toBeVisible()
    await expect(page.getByRole("heading", { name: "demo.lgp", exact: true })).toHaveCount(0)
    await expect(page.getByRole("alert")).toHaveCount(0)
  })

  test.describe(() => {
    test.use({ hasTouch: viewport.width === 390 })
    test(`Loginom package picker and page at ${viewport.width}px`, checkPackagePicker)

    for (const [locale, labels] of [
      [
        "ru",
        {
          pick: "Пакет из Loginom…",
          open: "Открыть страницу «Пакеты»",
          fromComputer: "С компьютера",
          upload: "Загрузить копию и открыть",
          cancel: "Отмена",
          dismiss: "Закрыть предупреждение о загрузке",
          warning:
            "Не удалось подтвердить загрузку или удаление временного файла. Перед повтором проверьте «Мою папку» в Loginom.",
        },
      ],
      [
        "en",
        {
          pick: "Package from Loginom…",
          open: "Open Packages",
          fromComputer: "From this computer",
          upload: "Upload a copy and open",
          cancel: "Cancel",
          dismiss: "Dismiss upload warning",
          warning: "Could not confirm the upload or temporary file cleanup. Check My Folder in Loginom before retrying.",
        },
      ],
    ] as const) {
      async function interruptedUpload(page: Page) {
        await page.setViewportSize(viewport)

        const connection = loginomSettingsFixture()

        const workspace = await openSession(page, {
          name: "Packages",
          sessions: [a, b],
          seed: { locale, storage: { "opencode.e2e.page-plugin": "packages", "opencode.e2e.loginom-composer": "1" } },
          plugins: [loginomProductPlugin],
          onRpc: (request) => connection.onRpc?.(request) ?? idleLoginomHeaderRpc(request),
        })

        const narrow = isNarrowViewport(viewport)
        const plus = page.locator('[data-action="composer-attach"], [data-action="composer-attach-file"]').filter({ visible: true })
        const pick = page.getByRole("menuitem", { name: labels.pick })
        const composerBounds = async () => ({ plus: await plus.boundingBox(), editor: await workspace.editor.boundingBox() })
        const fromComputer = page.getByRole("button", { name: labels.fromComputer })
        const dialog = page.getByRole("dialog", { name: labels.fromComputer })

        async function openPackages() {
          if (narrow) await plus.tap()
          else await plus.click()

          await pick.click()
          await page.getByRole("dialog").getByRole("button", { name: labels.open }).click()
          await expect(fromComputer).toBeVisible()
        }

        async function switchTo(session: typeof a) {
          if (narrow) await page.locator('[data-slot="mobile-tabs-trigger"]').click()
          const navigation = narrow ? page.locator('[data-slot="mobile-tabs-drawer"]') : page
          await navigation.locator(`a[data-titlebar-tab-link][href="${sessionHref(session.id)}"]`).click()
          await expectSessionTitle(page, session.title)
          await expect(plus).toBeVisible()
        }

        async function interrupt() {
          await openPackages()
          await fromComputer.click()

          await dialog.locator('input[type="file"]').setInputFiles({
            name: "copy.lgp",
            mimeType: "application/octet-stream",
            buffer: Buffer.from("demo"),
          })
          const pending = await holdRoute(page, /\/api\/rpc\/loginom\.package-upload\/upload(?:\?|$)/)
          await dialog.getByRole("button", { name: labels.upload }).click()
          await pending.arrived
          await page.goBack()
          await expectPath(page, sessionHref(a.id))
          await dialog.getByRole("button", { name: labels.cancel }).click()
          await expect(dialog).toBeHidden()
          pending.release()
          await expect(warning).toBeVisible()
        }

        const warning = page.getByRole("alert").filter({ hasText: labels.warning })

        return { workspace, narrow, plus, composerBounds, fromComputer, dialog, openPackages, switchTo, interrupt, warning }
      }

      test(`interrupted upload dismissal restores composer focus at ${viewport.width}px (${locale})`, async ({
        page,
      }, testInfo) => {
        const { workspace, narrow, plus, composerBounds, openPackages, switchTo, interrupt, warning } =
          await interruptedUpload(page)

        await expect(plus).toBeVisible()
        const before = await composerBounds()
        await page.screenshot({ path: testInfo.outputPath("before-cancel.png") })
        await interrupt()
        await page.screenshot({ path: testInfo.outputPath("after-cancel.png") })
        expect.soft(await composerBounds()).toEqual(before)

        const dismiss = page.getByRole("button", { name: labels.dismiss })

        if (locale === "ru") {
          await workspace.editor.focus()
          await page.keyboard.press("Shift+Tab")
          await expect(dismiss).toBeFocused()
          await page.keyboard.press(narrow ? "Space" : "Enter")
        } else if (narrow) await dismiss.tap()
        else await dismiss.click()

        await expect(warning).toHaveCount(0)
        await expect(workspace.editor).toBeFocused()
        await page.keyboard.type("Keep typing")
        await page.screenshot({ path: testInfo.outputPath("after-dismissing-and-typing.png") })
        await expect(workspace.editor).toHaveText("Keep typing")
        await switchTo(b)
        await switchTo(a)
        await expect(warning).toHaveCount(0)
        await page.screenshot({ path: testInfo.outputPath("warning-dismissed.png") })
        await openPackages()
        await expect(warning).toHaveCount(0)
      })

      test(`interrupted upload warning follows the Packages history entry at ${viewport.width}px (${locale})`, async ({
        page,
      }, testInfo) => {
        const { narrow, fromComputer, dialog, openPackages, switchTo, interrupt, warning } = await interruptedUpload(page)
        await interrupt()

        await openPackages()
        await expect(warning).toBeVisible()
        await switchTo(b)
        await expect(warning).toHaveCount(0)
        await page.goBack()
        await expect(fromComputer).toBeVisible()
        await page.screenshot({ path: testInfo.outputPath("history-packages-a.png") })
        await expect.soft(warning).toBeVisible()

        await page.goForward()
        await expectPath(page, sessionHref(b.id))
        await openPackages()
        await expect(warning).toHaveCount(0)
        await switchTo(a)
        await expect(warning).toBeVisible()
        await page.goBack()
        await expect(fromComputer).toBeVisible()
        await page.screenshot({ path: testInfo.outputPath("history-packages-b.png") })
        await expect.soft(warning).toHaveCount(0)

        if (narrow) await fromComputer.tap()
        else await fromComputer.click()
        await expect(dialog).toBeVisible()
        await dialog.getByRole("button", { name: labels.cancel }).click()
        await expect(dialog).toBeHidden()
        await page.goForward()
        await expectPath(page, sessionHref(a.id))
        await expect(warning).toBeVisible()
      })
    }
  })

  async function checkPackagePicker({ page }: { page: Page }, testInfo: TestInfo) {
    await page.setViewportSize(viewport)

    const sales = {
      name: "Продажи.lgp",
      folder: "/user",
      path: "/user/Продажи.lgp",
      size: 24576,
      modified: "2026-11-25T12:00:00Z",
    }

    const archive = {
      name: "Архив.lgp",
      folder: "/user/Архив",
      path: "/user/Архив/Архив.lgp",
      size: 4096,
      modified: "2026-11-24T12:00:00Z",
    }

    const first = { ...sales, name: "Баланс.lgp", path: "/user/Баланс.lgp", modified: "2026-11-21T12:00:00Z" }
    const copy = { ...first, name: "Копия.lgp", path: "/user/Копия.lgp", size: 4 }
    const replacement = { ...first, name: "Другой аккаунт.lgp", path: "/user/Другой аккаунт.lgp" }

    const entry = (item: typeof sales) => ({
      kind: "package",
      name: item.name,
      path: item.path,
      modifiedAt: item.modified,
      sizeBytes: item.size,
    })

    const calls: Schema.Json[] = []
    const viewerCalls: Schema.Json[] = []
    let status: "ready" | "unconfigured" | "recoverable-error" | "error" = "ready"
    let statusUnavailable = false
    let generation = 1
    let username = "analyst"
    let holdStatus: Promise<void> | undefined
    let holdVariables: Promise<void> | undefined
    let packageSchemaAvailable = false

    let nextSearchPage = Promise.withResolvers<void>()
    const searchCursor = "380e21c6-581f-48d7-8dbd-978650e8c285"
    const directory = "C:/OpenCode/Packages"
    const payload = Schema.decodeUnknownSync(Schema.Struct({ input: Schema.Json }))
    const statusRoute = /\/api\/rpc\/loginom\.connection\/status(?:\?|$)/

    const filter = Schema.decodeUnknownSync(
      Schema.Struct({ folder: Schema.String, generation: Schema.Number, cursor: Schema.optionalKey(Schema.String) }),
    )

    const workspace = await openSession(page, {
      name: "Packages",
      directory,
      seed: { locale: "ru", storage: { "opencode.e2e.page-plugin": "packages", "opencode.e2e.loginom-composer": "1" } },
      plugins: [loginomProductPlugin],
      skills: [{ id: "package-linter", name: "package-linter", path: "skill://package-linter/SKILL.md", content: "fixture" }],
      onFileWrite: () => {},
      provider: {
        all: [
          {
            id: "test",
            name: "Test",
            models: { "test-model": { id: "test-model", name: "Test model", limit: { context: 200000 } } },
          },
        ],
        connected: ["test"],
        default: { providerID: "test", modelID: "test-model" },
      },
    })

    await page.route(/\/api\/rpc\/loginom\.(?:connection|packages|package-upload|package-variables|package|window)\//, async (route) => {
      const url = new URL(route.request().url())
      expect(url.searchParams.get("location[directory]")).toBe(directory)
      const method = url.pathname.split("/").at(-1)
      const answer = (output: Schema.Json) => route.fulfill({ json: { output } })

      if (url.pathname.includes("/loginom.window/") && method !== "openPackage") return route.fallback()

      if (method === "status") {
        await holdStatus

        if (statusUnavailable) return route.fulfill({ status: 503 })

        if (status === "error")
          return route.fulfill({ status: 400, json: RpcError.make({ type: "unavailable", message: "Unavailable" }) })

        return answer({
          ok: true,
          value: {
            revision: generation,
            generation,
            url: "https://loginom.test/",
            username,
            folder: "/user",
            hasPassword: false,
            state: status,
            failed: status === "recoverable-error",
          },
        })
      }

      // The connection probe takes no input, unlike the generation-bound package requests below.
      if (method === "probe") return answer({ reachable: true })

      const { input } = payload(route.request().postDataJSON())

      if (method !== "storedSchema" && method !== "openPackage") calls.push(input)

      const { generation: openedGeneration } = Schema.decodeUnknownSync(Schema.Struct({ generation: Schema.Number }))(input)

      if (openedGeneration !== generation) {
        return route.fulfill({
          status: 400,
          json: RpcError.make({ type: "connection_changed", message: "Connection changed" }),
        })
      }

      if (method === "openPackage") {
        viewerCalls.push(input)

        return answer("opened")
      }

      if (method === "storedSchema") {
        const selected = Schema.decodeUnknownSync(Schema.Struct({ path: Schema.String }))(input)

        if (selected.path === archive.path && !packageSchemaAvailable)
          return route.fulfill({ status: 400, json: RpcError.make({ type: "session_limit", message: "Sessions busy" }) })

        return answer(Schema.decodeUnknownSync(Schema.Json)({
          snapshot: selected.path === archive.path
            ? { ...savedPackageFixture, package: { ...savedPackageFixture.package, name: archive.name } }
            : null,
        }))
      }

      if (method === "upload") return answer(entry(copy))

      if (method === "stored") {
        await holdVariables
        const { path } = Schema.decodeUnknownSync(Schema.Struct({ path: Schema.String }))(input)
        const populated = path === archive.path
        const usage = { name: "Дата отчёта", kind: "binding", module: "Unit1", branch: [] }

        return answer({ snapshot: {
          source: "saved",
          definitionsCoverage: "complete",
          defaultsCoverage: "complete",
          usagesCoverage: "partial",
          truncated: false,
          definitions: populated ? [{ name: "Дата отчёта", type: "dtDateTime" }, { name: "Режим", type: "dtString" }] : [],
          defaults: populated ? [{ name: "Дата отчёта", value: "2026-11-27" }] : [],
          usages: populated
            ? [
                { ...usage, scope: "package", nodeId: packageNodeGuids.filter, nodeLabel: "Фильтр продаж", parameter: "Filter.Expression" },
                { ...usage, branch: ["Контроль качества"], kind: "template", scope: "package", nodeId: `{${packageNodeGuids.nested.toUpperCase()}}`, nodeLabel: "Внутренняя проверка", parameter: "FileName" },
                { ...usage, kind: "template", scope: "package", nodeId: "ee221b5e-2903-4f3d-af0b-e6b338107beb", nodeLabel: "Импорт продаж", parameter: "TableName" },
                { ...usage, scope: "control", nodeId: "8deb7b05-81a9-4d50-a516-30bcea43125f", nodeLabel: "Локальный тёзка", parameter: "Порог" },
              ]
            : [],
        } })
      }

      const { folder, cursor } = filter(input)

      if (method === "search") {
        const found = username === "analyst" ? archive : replacement

        if (cursor) {
          await nextSearchPage.promise

          return answer({ folder: found.folder, entries: [entry(found)], slow: false })
        }

        return answer({ folder: found.folder, entries: [entry(found)], slow: false, cursor: searchCursor })
      }

      if (method !== "list") return route.fallback()

      if (folder === "/common") return answer({ folder, entries: [], slow: false })

      if (username === "another-user") return answer({ folder, entries: [entry(replacement)], slow: false })

      return answer({
        folder: "/user",
        entries: [{ kind: "folder", name: "Архив", path: "/user/Архив" }, entry(first), entry(sales)],
        slow: false,
      })
    })
    await expect(workspace.editor).toBeEditable()
    const conversationUrl = page.url()
    await page
      .locator('[data-action="composer-attach"], [data-action="composer-attach-file"]')
      .filter({ visible: true })
      .click()
    await page.getByRole("menuitem", { name: "Выбрать пакет из Loginom…", exact: true }).click()
    const picker = page.getByRole("dialog", { name: "Из Loginom" })
    const rows = picker.getByRole("group", { name: "Содержимое папки" }).getByRole("button")
    await expect(rows).toHaveText(["Архив", /Продажи\.lgp/, /Баланс\.lgp/])
    await page.screenshot({ path: testInfo.outputPath("picker.png") })
    await picker.getByRole("button", { name: "Сначала новые" }).click()
    await expect(rows).toHaveText(["Архив", /Баланс\.lgp/, /Продажи\.lgp/])

    await picker.getByRole("button", { name: "Общие папки" }).click()
    await expect(picker.getByText("В этой папке ничего нет.")).toBeVisible()
    await picker.getByRole("button", { name: "Моя папка" }).click()
    const search = picker.getByRole("textbox", { name: "Найти пакет по имени" })
    await search.fill("Архив")
    await expect(picker.getByRole("button", { name: "Архив", exact: true })).toBeVisible()
    expect(JSON.stringify(calls)).not.toContain("/user/Архив")
    await picker.getByRole("button", { name: "Искать и во вложенных папках" }).click()
    const result = picker.getByRole("button", { name: /Архив\.lgp/ })
    await expect(result).toContainText("/user/Архив")
    await expect.poll(() => calls).toContainEqual({
      folder: "/user",
      text: "Архив",
      recursive: true,
      cursor: searchCursor,
      generation: 1,
    })
    await picker.getByRole("button", { name: "Остановить" }).click()
    nextSearchPage.resolve()
    await expect(picker.getByText("Поиск остановлен.", { exact: false })).toBeVisible()
    await expect(result).toBeVisible()
    await result.click()
    await expect(page).toHaveURL(conversationUrl)
    await expect(page.getByText("Архив.lgp", { exact: true })).toBeVisible()
    const actions = page.getByRole("group", { name: "Что сделать с пакетом" })
    const cardAction = actions.getByRole("button", { name: "Example package action" })
    await expect(actions.getByRole("button", { name: "Выбрать файл с компьютера" })).toBeEnabled()
    await expect(actions.getByRole("button", { name: "Проверить и улучшить", exact: true })).toBeEnabled()
    await expect(workspace.editor).toHaveText("")
    await page.screenshot({ path: testInfo.outputPath("composer-card.png") })
    await cardAction.click()
    await expect(page.getByText("Package action 1: /user/Архив/Архив.lgp")).toBeVisible()
    await expect(workspace.editor).toHaveText("")
    const chooser = page.waitForEvent("filechooser")
    await actions.getByRole("button", { name: "Выбрать файл с компьютера" }).click()
    const localName = "Архив с компьютера.lgp"
    await (await chooser).setFiles({ name: localName, mimeType: "application/octet-stream", buffer: Buffer.from("demo") })
    const removeLocal = page.getByRole("button", { name: `Убрать пакет ${localName}`, exact: true })
    await expect(removeLocal).toBeVisible()
    await expect(page.getByRole("button", { name: "Проверить и улучшить", exact: true })).toHaveCount(2)

    for (const check of await page.getByRole("button", { name: "Проверить и улучшить", exact: true }).all()) {
      await expect(check).toBeEnabled()
    }

    await expect(cardAction).toHaveCount(2)
    await removeLocal.click()
    await expect(cardAction).toHaveCount(1)
    await page.getByRole("button", { name: "Схема пакета" }).click()
    await expect(page).toHaveURL((url) => url.pathname === "/page/loginom-gui/packages")
    await expect(page.getByRole("heading", { name: "Архив.lgp" })).toBeVisible()
    await page.getByRole("button", { name: "Посмотреть в Loginom" }).click()
    await expect.poll(() => viewerCalls).toEqual([{ path: archive.path, generation }])
    const graph = page.getByRole("region", { name: "Схема пакета" })

    await expect(page.getByText("Не удалось загрузить схему пакета.")).toBeVisible()
    await expect(page.getByText("Для этого сохранённого пакета нет доступной схемы.")).toHaveCount(0)
    await page.screenshot({ path: testInfo.outputPath("retry-package.png") })
    packageSchemaAvailable = true
    await page.getByRole("button", { name: "Повторить" }).click()
    await expect(page).toHaveURL((url) => url.pathname === "/page/loginom-gui/packages")
    await graph.getByRole("button", { name: "Фильтр продаж" }).click()
    await expect(page.getByRole("heading", { name: "Фильтр продаж" })).toBeVisible()
    await expect(page.getByText("← «CSV продаж»", { exact: true })).toBeVisible()
    const packageActions = page.getByRole("region", { name: "Что сделать с пакетом", exact: true })
    await packageActions.scrollIntoViewIfNeeded()
    await page.screenshot({ path: testInfo.outputPath("packages.png") })
    const variableWidth = viewport.width === 390 ? 390 : 1280
    await page.setViewportSize({ ...viewport, width: variableWidth })
    const variables = page.getByText("Переменные", { exact: true })
    const table = page.getByRole("table", { name: "Переменные" })
    const savedSelection = { path: archive.path, generation: 1 }
    expect(calls).not.toContainEqual(savedSelection)
    const reading = Promise.withResolvers<void>()
    holdVariables = reading.promise
    const loadingVariables = page.getByRole("status").filter({ hasText: "Читаем переменные…" })

    await variables.click()
    await expect(loadingVariables).toBeVisible()
    await expect.poll(() => calls).toContainEqual(savedSelection)
    await variables.click()
    await expect(loadingVariables).toHaveCount(0)
    await expect(table).toHaveCount(0)
    holdVariables = undefined
    reading.resolve()

    await variables.click()
    await expect(page.getByText("Из сохранённого файла · список может быть неполным")).toBeVisible()
    await expect(table.getByRole("columnheader")).toHaveText(["Имя", "Тип", "Значение", "Где используется"])
    const reportDate = table.getByRole("row", { name: /Дата отчёта/ })
    await expect(reportDate.getByText("Дата/время", { exact: true })).toBeVisible()
    await expect(reportDate.getByText("Фильтр продаж · Filter.Expression")).toBeVisible()
    await expect(reportDate.getByText("Внутренняя проверка · Имя файла")).toBeVisible()
    await expect(reportDate.getByText("Импорт продаж · Имя таблицы")).toBeVisible()
    await expect(reportDate.getByRole("button")).toHaveCount(2)
    await expect(reportDate.getByText("Локальный тёзка", { exact: false })).toHaveCount(0)
    const mode = table.getByRole("row", { name: /Режим/ })
    await expect(mode.getByText("Строковый", { exact: true })).toBeVisible()
    await expect(mode.getByRole("cell", { name: "—", exact: true })).toHaveCount(2)
    const name = await reportDate.getByText("Дата отчёта", { exact: true }).boundingBox()
    const value = await reportDate.getByText("2026-11-27", { exact: true }).boundingBox()

    if (!name || !value) throw Error("Visible variable cells are missing")

    if (variableWidth === 390) expect(value.y).toBeGreaterThan(name.y + name.height)
    else expect(value.y).toBeLessThan(name.y + name.height)
    expect(calls).toContainEqual(savedSelection)
    await page.screenshot({ path: testInfo.outputPath(`package-variables-${variableWidth}.png`) })
    await reportDate.getByRole("button", { name: "Внутренняя проверка · Имя файла" }).click()
    await expect(graph.getByRole("button", { name: "Внутренняя проверка" })).toHaveAttribute("aria-pressed", "true")
    await expect(page.getByRole("heading", { name: "Внутренняя проверка", exact: true })).toBeVisible()
    await reportDate.getByRole("button", { name: "Фильтр продаж · Filter.Expression" }).click()
    await expect(graph.getByRole("button", { name: "Фильтр продаж" })).toHaveAttribute("aria-pressed", "true")
    await variables.click()
    await expect(table).toHaveCount(0)
    // The background connection check can consume a one-shot response before the variables read.
    statusUnavailable = true
    const failedStatus = page.waitForResponse((response) => statusRoute.test(response.url()) && response.status() === 503)
    const error = page.getByRole("alert").filter({ hasText: "Не удалось прочитать переменные пакета." })
    const retry = page.getByRole("button", { name: "Повторить", exact: true })

    await variables.click()
    await failedStatus
    await expect(page.getByRole("heading", { name: "Архив.lgp" })).toBeVisible()
    await expect(error).toBeVisible()
    statusUnavailable = false
    await retry.click()
    await expect(table).toBeVisible()
    await expect(error).toHaveCount(0)

    await variables.click()
    await expect(table).toHaveCount(0)
    const variablesRoute = /\/api\/rpc\/loginom\.package-variables\/stored(?:\?|$)/
    await page.route(variablesRoute, (route) => route.fulfill({ status: 503 }), { times: 1 })
    const failedRead = page.waitForResponse((response) => variablesRoute.test(response.url()) && response.status() === 503)

    await variables.click()
    await failedRead
    await expect(page.getByRole("heading", { name: "Архив.lgp" })).toBeVisible()
    await expect(error).toBeVisible()
    await retry.click()
    await expect(table).toBeVisible()
    await expect(error).toHaveCount(0)
    await page.setViewportSize(viewport)

    await packageActions.locator("..").getByRole("link", { name: "Открыть действия в каталоге" }).click()
    await expect(page).toHaveURL(/\/page\/loginom-gui\/catalog$/)
    await page.goBack()
    await expect(page.getByRole("heading", { name: "Архив.lgp" })).toBeVisible()
    await expect(graph.getByRole("button", { name: "Фильтр продаж" })).toBeVisible()
    await page.goBack()
    await expect(page).toHaveURL(conversationUrl)
    await expect(page.getByText("Архив.lgp", { exact: true })).toBeVisible()
    // Another account behind the same Loginom address drops the package chosen under the first one.
    username = "another-user"
    generation = 2
    await expect(page.getByText("Архив.lgp", { exact: true })).toHaveCount(0, { timeout: 15_000 })
    await expect(cardAction).toHaveCount(0)
    username = "analyst"
    generation = 1
    await page.goForward()
    await expect(page.getByRole("heading", { name: "Архив.lgp" })).toBeVisible()

    await page.getByRole("button", { name: "Из Loginom" }).click()
    await expect(
      picker.getByRole("region", { name: "Недавние" }).getByRole("button", { name: /Архив\.lgp/ }),
    ).toBeVisible()

    const localPackage = await readFile(new URL(
      "../../../../evals/tasks/node-evals/crosstable-local-variable-bindings/reference.lgp", import.meta.url,
    ))

    await picker
      .locator('input[type="file"]')
      .setInputFiles({ name: "Локальный.lgp", mimeType: "application/octet-stream", buffer: localPackage })
    await expect(page.getByRole("heading", { name: "Локальный.lgp" })).toBeVisible()
    await expect(page.getByRole("heading", { name: "Архив.lgp" })).toHaveCount(0)
    const beforeLocalRead = calls.length
    status = "unconfigured"

    await variables.click()
    await expect(page.getByText("Из сохранённого файла · список может быть неполным")).toBeVisible()
    await expect(page.getByText("В пакете нет переменных", { exact: true })).toBeVisible()
    expect(calls).toHaveLength(beforeLocalRead)
    status = "ready"
    const packageAction = page.getByRole("button", { name: "Example package action" })

    await expect(packageAction).toHaveCount(0)
    const fromComputer = page.getByRole("button", { name: "С компьютера", exact: true })
    const copyFromPage = page.getByRole("button", { name: "Загрузить копию и открыть" })

    // Opening the upload dialog can scroll Packages back to its header.
    const copyBoundsInContent = () =>
      copyFromPage.evaluate((button) => {
        const packages = button.closest("main")

        if (!packages) throw new Error("Missing Packages scroll container")

        const bounds = button.getBoundingClientRect()
        const viewport = packages.getBoundingClientRect()

        return {
          x: bounds.x - viewport.x + packages.scrollLeft,
          y: bounds.y - viewport.y + packages.scrollTop,
          width: bounds.width,
          height: bounds.height,
        }
      })

    await expect(copyFromPage).toBeVisible()
    const copyBounds = await copyBoundsInContent()

    await fromComputer.click()
    const upload = page.getByRole("dialog", { name: "С компьютера" })
    await upload
      .locator('input[type="file"]')
      .setInputFiles({ name: "Копия.lgp", mimeType: "application/octet-stream", buffer: Buffer.from("demo") })
    const uploadRoute = /\/api\/rpc\/loginom\.package-upload\/upload(?:\?|$)/
    const uploadButton = upload.getByRole("button", { name: "Загрузить копию и открыть" })
    const cancelUpload = upload.getByRole("button", { name: "Отмена" })
    const uncertainUpload = "Не удалось подтвердить загрузку или удаление временного файла."
    const uploadWarning = `${uncertainUpload} Перед повтором проверьте «Мою папку» в Loginom.`
    const pageWarning = page.getByRole("main").getByRole("alert").filter({ hasText: uploadWarning })
    const changed = "Подключение изменилось. Обновите его перед новой попыткой."

    for (const [type, message] of [
      ["name_taken", "В «Моей папке» уже есть пакет с таким именем."],
      ["session_limit", "Сейчас заняты все сессии Loginom вашей организации."],
      ["uncertain", uncertainUpload],
    ]) {
      await page.route(uploadRoute, (route) => route.fulfill({ status: 400, json: RpcError.make({ type, message }) }), { times: 1 })
      await uploadButton.click()
      await expect(upload.getByRole("alert")).toContainText(message)
    }

    const pendingUpload = await holdRoute(page, uploadRoute)

    await uploadButton.click()
    await pendingUpload.arrived
    await cancelUpload.click()
    await expect(upload).toBeHidden()
    await expect(pageWarning).toBeVisible()
    expect(await copyBoundsInContent()).toEqual(copyBounds)
    pendingUpload.release()

    async function reopenUpload() {
      const bounds = await fromComputer.boundingBox()

      if (!bounds) throw new Error("The From this computer button is missing")

      const x = bounds.x + bounds.width / 2
      const y = bounds.y + bounds.height / 2

      // Send one pointer action so the test cannot wait out an overlay.
      if (viewport.width === 390) await page.touchscreen.tap(x, y)
      else await page.mouse.click(x, y)
      await expect(upload).toBeVisible()
    }

    await reopenUpload()
    const pendingAfterBack = await holdRoute(page, uploadRoute)

    await uploadButton.click()
    await pendingAfterBack.arrived
    await page.goBack()
    await expect(page).toHaveURL(conversationUrl)
    await expect(page.getByRole("heading", { name: "Пакеты", exact: true })).toHaveCount(0)
    await cancelUpload.click()
    await expect(upload).toBeHidden()
    await expect(page.getByText(uploadWarning, { exact: true })).toBeVisible()
    pendingAfterBack.release()

    await page.goForward()
    await expect(pageWarning).toBeVisible()
    await reopenUpload()
    await expect(pageWarning).toHaveCount(0)
    await upload
      .locator('input[type="file"]')
      .setInputFiles({ name: "Копия.lgp", mimeType: "application/octet-stream", buffer: Buffer.from("demo") })
    await expect(uploadButton).toBeEnabled()
    generation = 2
    await uploadButton.click()
    await expect(upload.getByRole("alert")).toHaveText(changed)
    await expect(uploadButton).toHaveCount(0)
    await upload.getByRole("button", { name: "Повторить" }).click()
    await uploadButton.click()
    await expect(page.getByRole("heading", { name: "Копия.lgp" })).toBeVisible()
    expect(calls).toContainEqual({ content: "ZGVtbw==", name: "Копия.lgp", generation: 1 })
    expect(calls).toContainEqual({ content: "ZGVtbw==", name: "Копия.lgp", generation: 2 })
    await variables.click()
    await expect(page.getByText("В пакете нет переменных", { exact: true })).toBeVisible()
    await expect(table).toHaveCount(0)
    const listRoute = /\/api\/rpc\/loginom\.packages\/list(?:\?|$)/
    const statusResponse = await holdRoute(page, statusRoute)
    const folderResponse = await holdRoute(page, listRoute)

    await page.clock.install()
    await page.reload()
    await page.getByRole("button", { name: "Из Loginom" }).click()
    const recents = picker.getByRole("region", { name: "Недавние" })
    const recentCopy = recents.getByRole("button", { name: /Копия\.lgp/ })

    await statusResponse.arrived
    await expect(recents).toHaveCount(0)
    statusResponse.release()
    await folderResponse.arrived
    await expect(recents.getByRole("button")).toHaveText([/Копия\.lgp/, /Архив\.lgp/])
    const searchBox = await search.boundingBox()
    const recentBox = await recents.boundingBox()

    expect(searchBox?.y ?? Infinity).toBeLessThan(recentBox?.y ?? -Infinity)
    await page.screenshot({ path: testInfo.outputPath("picker-recents.png") })
    folderResponse.release()
    await recentCopy.click()
    const oldPackage = page.getByRole("heading", { name: "Копия.lgp" })

    await expect(oldPackage).toBeVisible()
    await page.getByRole("button", { name: "Из Loginom" }).click()
    await expect(rows).toHaveText(["Архив", /Продажи\.lgp/, /Баланс\.lgp/])
    await expect(recentCopy).toBeVisible()
    const previousRead = await holdRoute(page, listRoute)

    await picker.getByRole("button", { name: "Общие папки" }).click()
    await previousRead.arrived
    username = "another-user"
    generation = 3
    await page.clock.fastForward(5_000)
    await expect(picker.getByRole("alert")).toHaveText(changed)
    await expect(recents).toHaveCount(0)
    await expect(rows).toHaveCount(0)
    previousRead.release()
    const newAccountStatus = await holdRoute(page, statusRoute)

    await picker.getByRole("button", { name: "Повторить" }).click()
    await newAccountStatus.arrived
    await expect(recents).toHaveCount(0)
    newAccountStatus.release()
    await expect(rows).toHaveText([/Другой аккаунт\.lgp/])
    await expect(recents).toHaveCount(0)
    await picker.getByRole("button", { name: "Закрыть" }).click()
    await expect(picker).toBeHidden()
    await expect(page.getByRole("heading", { name: "Пакеты", exact: true })).toBeVisible()
    await expect(oldPackage).toHaveCount(0)
    await expect(page.getByText("Откройте пакет из Loginom или загрузите копию с компьютера.")).toBeVisible()
    await expect(packageAction).toHaveCount(0)

    await page.getByRole("button", { name: "Из Loginom" }).click()
    await rows.getByText("Другой аккаунт.lgp").click()
    await packageAction.click()
    await expect(page.getByText("Package action 1: /user/Другой аккаунт.lgp")).toBeVisible()

    const actionStatus = Promise.withResolvers<void>()
    holdStatus = actionStatus.promise
    generation = 4
    await packageAction.click()
    actionStatus.resolve()
    await expect(packageAction).toHaveCount(0)
    await expect(page.getByText("Package action 2: /user/Другой аккаунт.lgp")).toHaveCount(0)

    await page.getByRole("button", { name: "Из Loginom" }).click()
    await expect(recents.getByRole("button")).toHaveText([/Другой аккаунт\.lgp/])
    nextSearchPage = Promise.withResolvers<void>()
    await search.fill("Другой")
    await picker.getByRole("button", { name: "Искать и во вложенных папках" }).click()
    await expect(rows).toHaveText([/Другой аккаунт\.lgp/])
    await expect.poll(() => calls).toContainEqual({
      folder: "/user", text: "Другой", recursive: true, cursor: searchCursor, generation: 4,
    })
    username = "analyst"
    generation = 5
    await page.clock.fastForward(5_000)
    await expect(picker.getByRole("alert")).toHaveText(changed)
    await expect(rows).toHaveCount(0)
    await expect(recents).toHaveCount(0)
    nextSearchPage.resolve()
    await picker.getByRole("button", { name: "Повторить" }).click()
    await expect(recents.getByRole("button")).toHaveText([/Копия\.lgp/, /Архив\.lgp/])
    await expect(rows).toHaveText(["Архив", /Продажи\.lgp/, /Баланс\.lgp/])
    await picker.getByRole("button", { name: "Закрыть" }).click()
    await expect(picker).toBeHidden()

    status = "error"
    await page.getByRole("button", { name: "Из Loginom" }).click()
    await expect(picker.getByRole("alert")).toHaveText("Не удалось проверить подключение к Loginom.")
    await expect(picker.getByRole("button", { name: "Подключить Loginom" })).toHaveCount(0)
    status = "recoverable-error"
    await picker.getByRole("button", { name: "Повторить" }).click()
    const connection = picker.getByRole("region", { name: "Подключиться к Loginom" })
    await expect(connection).toBeVisible()
    await picker.getByRole("button", { name: "Закрыть" }).click()
    status = "unconfigured"
    await page.getByRole("button", { name: "Из Loginom" }).click()
    await expect(connection).toBeVisible()
    await expect(picker.getByRole("button", { name: "Выбрать файл .lgp с компьютера", exact: true })).toBeVisible()
    await expect(picker.getByRole("textbox")).toHaveCount(0)
    await expect(picker.getByRole("region", { name: "Недавние" })).toHaveCount(0)

    await picker.getByRole("button", { name: "Закрыть" }).click()
    status = "ready"
    await page.getByRole("button", { name: "Из Loginom" }).click()
    await rows.filter({ hasText: "Продажи.lgp" }).click()
    await packageActions.getByRole("button", { name: /^Документировать / }).click()
    await expect(page.getByRole("heading", { name: "Документировать пакет", exact: true })).toBeVisible()
    await expect(page.getByText("«Продажи.lgp» · Loginom · /user")).toBeVisible()
  }
}

for (const layout of ["horizontal", "vertical", "narrow"] as const) {
  test(`a plugin page can open a new session in the ${layout} tab layout`, async ({ page }) => {
    const narrow = layout === "narrow"
    await page.setViewportSize(narrow ? { width: 390, height: 844 } : { width: 1440, height: 900 })
    await mockWorkspace(page, {
      name: "PluginPage",
      provider: NO_PROVIDER,
      seed: {
        settings: { appearance: { tabLayout: narrow ? "horizontal" : layout } },
        storage: { "opencode.e2e.page-plugin": "1" },
      },
    })
    await page.goto("/")
    const recent = page.getByRole("region", { name: "Recent sessions" })
    await expect(recent.getByRole("button", { name: /PluginPage/ })).toBeVisible()

    const titlebar = page.locator('[data-slot="titlebar-v2"]')
    const tabDrawer = titlebar.getByRole("button", { name: "Tabs", exact: true })

    const surface =
      layout === "vertical"
        ? page.locator('[data-slot="vertical-tabs-sidebar"]')
        : narrow
          ? page.locator('[data-slot="mobile-tabs-drawer"]')
          : titlebar

    const entry = surface
      .getByRole("navigation", { name: "Plugin pages" })
      .getByRole("button", { name: "Example plugin page" })

    const heading = page.getByRole("heading", { name: "Example plugin page" })
    const href = "/page/%40acme%2Fopencode-gui/overview"

    if (narrow) await tabDrawer.click()
    await entry.click()
    await expectPath(page, href)
    await expect(heading).toBeVisible()

    if (narrow) await expect(surface).toBeHidden()

    await page.reload()
    await expect(heading).toBeVisible()

    if (narrow) await tabDrawer.click()
    await expect(entry).toHaveAttribute("aria-current", "page")
    await surface.getByRole("button", { name: "New session", exact: true }).click()
    await expect(page).toHaveURL(/\/new-session\?draftId=[^&]+$/)
    await expect(newSessionLocation(page)).toContainText("PluginPage")
  })
}

test("recently closed shows ten sessions and searches older closures in close order", async ({ page, viewport }) => {
  test.skip(isNarrowViewport(viewport), "The Recently closed context menu belongs to the desktop New session button")

  const sessions = Array.from({ length: 100 }, (_, index) => ({
    id: `ses_closed_${index}`,
    title: `Closed session ${index}`,
  }))

  await mockWorkspace(page, {
    name: "ClosedTabs",
    sessions,
    seed: {
      servers: [SERVER],
      tabs: [sessions[0]!.id],
      storage: {
        "opencode.window.browser.dat:tabs.closed": sessions.slice(1).map((session, index) => ({
          tab: { type: "session", server: SERVER, sessionId: session.id },
          index,
          info: { title: session.title, directory: "C:/OpenCode/ClosedTabs", prompted: true },
        })),
      },
    },
  })
  await page.goto(sessionHref(sessions[0]!.id))
  await expect(page.locator("[data-titlebar-tab-title]")).toHaveText("Closed session 0")
  const trigger = page.getByRole("button", { name: "New session", exact: true })
  await trigger.click({ button: "right" })
  const menu = page.getByRole("menu")
  const items = menu.getByRole("menuitem")
  const search = menu.getByRole("searchbox", { name: "Search recently closed" })
  await expect(search).toBeFocused()
  await expect(items).toHaveText(Array.from({ length: 10 }, (_, index) => `CClosed session ${99 - index}`))
  await search.pressSequentially("SESSION 2")
  await expect(search).toHaveValue("SESSION 2")
  await expect(items).toHaveText(Array.from({ length: 10 }, (_, index) => `CClosed session ${29 - index}`))
  await search.fill("not found")
  await expect(menu.getByRole("status")).toHaveText("No matches")
  await expect(items).toHaveCount(0)
  await menu.getByRole("button", { name: "Clear", exact: true }).click()
  await expect(search).toHaveValue("")
  await expect(search).toBeFocused()
  await expect(items).toHaveCount(10)
  await search.fill("session 1")
  await expect(items).toHaveText(Array.from({ length: 10 }, (_, index) => `CClosed session ${19 - index}`))
  await search.press("ArrowDown")
  await expect(menu.getByRole("menuitem", { name: "C Closed session 19", exact: true })).toBeFocused()
  await page.keyboard.press("Enter")
  await expectPath(page, sessionHref("ses_closed_19"))
  await expect(menu).toBeHidden()
  await trigger.click({ button: "right" })
  await expect(search).toHaveValue("")
  await expect(items).toHaveCount(10)
  await search.press("Escape")
  await expect(menu).toBeHidden()
})

test("recently closed keeps the keyboard-focused session in view when the menu overflows", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 360 })

  const sessions = Array.from({ length: 11 }, (_, index) => ({
    id: `ses_overflow_${index}`,
    title: `Overflow session ${index}`,
  }))

  await mockWorkspace(page, {
    name: "ClosedOverflow",
    sessions,
    seed: {
      servers: [SERVER],
      tabs: [sessions[0]!.id],
      storage: {
        "opencode.window.browser.dat:tabs.closed": sessions.slice(1).map((item, index) => ({
          tab: { type: "session", server: SERVER, sessionId: item.id },
          index,
          info: { title: item.title, directory: "C:/OpenCode/ClosedOverflow", prompted: true },
        })),
      },
    },
  })
  await page.goto(sessionHref(sessions[0]!.id))
  await expect(page.locator("[data-titlebar-tab-title]")).toHaveText("Overflow session 0")
  await page.getByRole("button", { name: "New session", exact: true }).click({ button: "right" })
  const menu = page.getByRole("menu")
  const last = menu.getByRole("menuitem", { name: "C Overflow session 1", exact: true })

  await expect(menu.getByRole("menuitem")).toHaveCount(10)
  await menu.getByRole("searchbox", { name: "Search recently closed" }).press("ArrowDown")
  await page.keyboard.press("End")
  await expect(last).toBeFocused()
  await expect(last).toBeInViewport({ ratio: 1 })
})

test("recently closed fills remaining slots in Home order without open or duplicate sessions", async ({
  page,
  viewport,
}) => {
  test.skip(isNarrowViewport(viewport), "The Recently closed context menu belongs to the desktop New session button")

  const sessions = Array.from({ length: 12 }, (_, index) => ({
    id: `ses_other_${index}`,
    title: `Other session ${index}`,
    time: { created: 1700000000000, updated: 1700000000000 + (12 - index) * 1000 },
  }))

  await mockWorkspace(page, {
    name: "OtherTabs",
    sessions: [
      ...sessions,
      { id: "ses_other_archived", title: "Archived session", time: { created: Date.now(), archived: Date.now() } },
      { id: "ses_other_child", title: "Child session", parentID: sessions[0]!.id },
    ],
    seed: {
      servers: [SERVER],
      tabs: [sessions[0]!.id, sessions[2]!.id],
      storage: {
        "opencode.window.browser.dat:tabs.closed": sessions.slice(10).map((session, index) => ({
          tab: { type: "session", server: SERVER, sessionId: session.id },
          index,
          info: { title: session.title, directory: "C:/OpenCode/OtherTabs", prompted: true },
        })),
      },
    },
  })
  await page.goto(sessionHref(sessions[0]!.id))
  await expect(page.locator("[data-titlebar-tab-title]")).toHaveText(["Other session 0", "Other session 2"])
  const trigger = page.getByRole("button", { name: "New session", exact: true })
  await trigger.click({ button: "right" })
  const menu = page.getByRole("menu")
  const items = menu.getByRole("menuitem")
  await expect(items).toHaveText([11, 10, 1, 3, 4, 5, 6, 7, 8, 9].map((index) => `OOther session ${index}`))
  await expect(menu.getByRole("group", { name: "Recently closed", exact: true }).getByRole("menuitem")).toHaveText([
    "OOther session 11",
    "OOther session 10",
  ])
  await expect(menu.getByRole("group", { name: "Recent sessions", exact: true }).getByRole("menuitem")).toHaveCount(8)
  await menu.getByRole("menuitem", { name: "O Other session 1", exact: true }).click()
  await expectPath(page, sessionHref("ses_other_1"))
  await expect(menu).toBeHidden()
  await trigger.click({ button: "right" })
  await expect(items).toHaveText([11, 10, 3, 4, 5, 6, 7, 8, 9].map((index) => `OOther session ${index}`))
  await menu.getByRole("searchbox", { name: "Search recently closed" }).fill("session 9")
  await expect(items).toHaveText(["OOther session 9"])
})

test("Ctrl+N opens a draft while the restored session is still loading", async ({ page }) => {
  const workspace = await openSession(page, { name: "Restored composer" })
  const modules = await holdSessionAndDraftModules(page)

  const metadata = page.waitForResponse(
    (response) => response.ok() && new URL(response.url()).pathname === `/api/session/${workspace.session.id}`,
  )

  try {
    await page.reload({ waitUntil: "domcontentloaded" })
    await Promise.all([modules.session.arrived, metadata])
    await expect(workspace.editor).toHaveCount(0)
    await page.keyboard.press("ControlOrMeta+n")
    await modules.draft.arrived
    modules.session.release()
    await expectSessionTitle(page, workspace.session.title)
  } finally {
    modules.session.release()
    modules.draft.release()
  }

  await expect(page).toHaveURL(/\/new-session\?draftId=[^&]+$/)
  await expect(newSessionLocation(page)).toContainText("Restored composer")
  await expect(workspace.editor).toBeEditable()
})

test("tab strip keeps draft tabs as wide as session tabs and navigates on mouse down", async ({ page, viewport }) => {
  test.skip(isNarrowViewport(viewport), "Checks equal widths and mouse-down navigation in the desktop tab strip")

  const workspace = await mockWorkspace(page, {
    name: "Tabs",
    sessions: [a, b],
    seed: { tabs: [a.id, { draft: "draft_tab_width", directory: "C:/OpenCode/Tabs" }, b.id] },
  })

  await page.goto(sessionHref(a.id))

  const tabs = page.locator("[data-titlebar-tab-slot]")
  await expect(tabs.locator("[data-titlebar-tab-title]")).toHaveText([a.title, "Session", b.title])
  await expect
    .poll(() =>
      tabs.evaluateAll((tabs) => {
        const widths = tabs.map((tab) => tab.getBoundingClientRect().width)

        return Math.max(...widths) - Math.min(...widths)
      }),
    )
    .toBeLessThan(1)

  const link = page.locator(`a[data-titlebar-tab-link][href="${sessionHref(b.id, workspace.server)}"]`)
  const box = await link.boundingBox()

  if (!box) throw new Error("tab link has no bounding box")
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.mouse.down()
  await expectPath(page, sessionHref(b.id))
  await page.mouse.up()
  await expectPath(page, sessionHref(b.id))
})

test("inactive session attention dots share the close control without marking the avatar or active tab", async ({
  page,
  viewport,
}) => {
  test.skip(isNarrowViewport(viewport), "Checks the hover overlay and attention dot geometry in desktop tabs")

  await mockWorkspace(page, {
    name: "Tabs",
    sessions: [a, b],
    sessionPermissions: {
      [b.id]: [
        { id: "permission-tab-b", sessionID: b.id, action: "shell", resources: ["git status"], metadata: {}, save: [] },
      ],
    },
  })

  await page.goto(sessionHref(a.id))
  const tabA = page.locator(`[data-titlebar-tab-slot]:has(a[href="${sessionHref(a.id)}"])`)
  const tabB = page.locator(`[data-titlebar-tab-slot]:has(a[href="${sessionHref(b.id)}"])`)
  const dot = tabB.locator('[data-mark="attention"]')
  const status = tabB.locator('[data-slot="tab-status"]')
  const close = tabB.getByRole("button", { name: "Close tab", exact: true })
  await expect(tabA.locator('[data-slot="tab-title"]')).toHaveText(a.title)
  await expect(tabB.locator('[data-slot="tab-title"]')).toHaveText(b.title)
  await page.mouse.move(0, 0)
  await expect(dot).toBeVisible()
  await expect(tabB.locator('[data-slot="tab-avatar-unread-dot"]')).toBeHidden()
  await expect(close).toHaveCSS("opacity", "0")
  await expect(tabB.locator('[data-slot="project-avatar-unread-dot"]')).toHaveCount(0)
  await expect
    .poll(() =>
      dot.evaluate((element) => {
        const dot = element.getBoundingClientRect()
        const slot = element.parentElement!.getBoundingClientRect()

        return (
          Math.abs(dot.x + dot.width / 2 - slot.x - slot.width / 2) +
          Math.abs(dot.y + dot.height / 2 - slot.y - slot.height / 2)
        )
      }),
    )
    .toBeLessThan(1)

  await tabB.hover()
  await expect(status).toHaveCSS("opacity", "0")
  await expect(close).toHaveCSS("opacity", "1")
  await page.mouse.move(0, 0)
  await tabB.locator("[data-titlebar-tab-link]").focus()
  await page.keyboard.press("Tab")
  await expect(close).toBeFocused()
  await expect(status).toHaveCSS("opacity", "0")
  await expect(close).toHaveCSS("opacity", "1")
  await close.blur()
  await expect(status).toHaveCSS("opacity", "1")

  await tabB.locator("[data-titlebar-tab-link]").click()
  await expectPath(page, sessionHref(b.id))
  await expect(tabB).toHaveAttribute("data-active", "true")
  await expect(dot).toBeHidden()
  await tabA.locator("[data-titlebar-tab-link]").click()
  await expectPath(page, sessionHref(a.id))
  await page.mouse.move(0, 0)
  await expect(dot).toBeVisible()
  await tabB.hover()
  await close.click()
  await expect(tabB).toHaveCount(0)
  await expectPath(page, sessionHref(a.id))
})

test("the browser title names the open session and resets after leaving it", async ({ page, viewport }) => {
  const narrow = isNarrowViewport(viewport)
  const navigation = narrow ? page.locator('[data-slot="mobile-tabs-drawer"]') : page

  await mockWorkspace(page, { name: "Tabs", sessions: [a, b] })
  await page.goto(sessionHref(a.id))
  await expect(page).toHaveTitle(`${a.title} · Loginom AI Agent`)

  const showTabs = async () => {
    if (narrow) await page.locator('[data-slot="mobile-tabs-trigger"]').click()
  }

  await showTabs()
  const tabB = navigation.locator(`[data-titlebar-tab-slot]:has(a[href="${sessionHref(b.id)}"])`)
  await tabB.locator("[data-titlebar-tab-link]").click()
  await expectPath(page, sessionHref(b.id))
  await expect(page).toHaveTitle(`${b.title} · Loginom AI Agent`)

  await showTabs()
  await navigation.getByRole("button", { name: "Home", exact: true }).click()
  await expectPath(page, "/")
  await expect(page).toHaveTitle("Loginom AI Agent")
})

for (const [tabLayout, direction, label] of [
  ["horizontal", "ltr", "Close tabs to the right"],
  ["horizontal", "rtl", "Close tabs to the left"],
  ["vertical", "ltr", "Close tabs below"],
] as const) {
  test(`${tabLayout} ${direction} tab menus bulk close in visible order and reopen sessions`, async ({
    page,
    viewport,
  }) => {
    test.skip(
      isNarrowViewport(viewport),
      "Checks contextual actions in the desktop strip's horizontal and vertical order",
    )

    await mockWorkspace(page, {
      name: "Tabs",
      sessions: [a, b, c],
      seed: {
        tabs: [a.id, { draft: "draft_bulk_close", directory: "C:/OpenCode/Tabs" }, b.id, c.id],
        settings: { appearance: { tabLayout } },
      },
    })
    await openWithDirection(page, sessionHref(a.id), direction)

    const titles = page.locator("[data-titlebar-tab-slot] [data-titlebar-tab-title]")

    const draft = page.locator(`a[data-titlebar-tab-link][href="${draftHref("draft_bulk_close")}"]`)

    const tabB = page.locator(`a[data-titlebar-tab-link][href="${sessionHref(b.id)}"]`)

    const menu = page.getByRole("menu")

    const active = page.locator('[data-titlebar-tab-slot][data-active="true"] [data-titlebar-tab-title]')

    const modifier = await page.evaluate(() => (/Mac/.test(navigator.platform) ? "Meta" : "Control"))

    await expect(titles).toHaveText([a.title, "Session", b.title, c.title])
    await draft.click({ button: "right" })
    await expect(menu.getByRole("menuitem")).toHaveText(["Close tab", "Close other tabs", label])
    await menu.getByRole("menuitem", { name: label, exact: true }).click()
    await expect(titles).toHaveText([a.title, "Session"])
    await expect(active).toHaveText(a.title)

    for (const expected of [
      [a.title, "Session", b.title],
      [a.title, "Session", b.title, c.title],
    ]) {
      await page.keyboard.press(`${modifier}+Shift+t`)
      await expect(titles).toHaveText(expected)
    }

    await page.locator(`a[data-titlebar-tab-link][href="${sessionHref(a.id)}"]`).click()
    await expect(active).toHaveText(a.title)
    await tabB.click({ button: "right" })
    await menu.getByRole("menuitem", { name: label, exact: true }).click()
    await expect(titles).toHaveText([a.title, "Session", b.title])
    await expect(active).toHaveText(a.title)
    await page.keyboard.press(`${modifier}+Shift+t`)
    await expect(titles).toHaveText([a.title, "Session", b.title, c.title])

    await tabB.click({ button: "right" })
    await expect(menu.getByRole("menuitem")).toHaveText([
      "Rename",
      "Export…",
      "Close tab",
      "Close other tabs",
      label,
      "Delete…",
    ])
    await menu.getByRole("menuitem", { name: "Close other tabs", exact: true }).click()
    await expect(titles).toHaveText([b.title])
    await expect(active).toHaveText(b.title)
    await tabB.click({ button: "right" })
    await expect(menu.getByRole("menuitem", { name: "Close other tabs", exact: true })).toBeDisabled()
    await expect(menu.getByRole("menuitem", { name: label, exact: true })).toBeDisabled()
    await page.keyboard.press("Escape")

    for (const expected of [
      [a.title, b.title],
      [a.title, b.title, c.title],
    ]) {
      await page.keyboard.press(`${modifier}+Shift+t`)
      await expect(titles).toHaveText(expected)
    }

    await expect(draft).toHaveCount(0)
  })
}

for (const tabLayout of ["horizontal", "vertical"] as const) {
  test(`a ${tabLayout} tab can be renamed again while its previous rename is still saving`, async ({
    page,
    viewport,
  }) => {
    test.skip(isNarrowViewport(viewport), "Checks inline editing on the horizontal and vertical desktop tab strips")

    await mockWorkspace(page, { name: "Tabs", sessions: [a, b], seed: { settings: { appearance: { tabLayout } } } })
    await page.goto(sessionHref(a.id))
    const title = page.locator(`[data-titlebar-tab-slot]:has(a[href="${sessionHref(a.id)}"]) [data-slot="tab-title"]`)
    const editor = page.locator('[data-slot="tab-title"][contenteditable="plaintext-only"]')
    await expect(title).toHaveText(a.title)
    const save = await holdRoute(page, (url) => url.pathname === `/api/session/${a.id}`, { method: "PATCH" })

    await title.dblclick()
    await expect(editor).toBeFocused()
    await editor.fill("First name")
    await editor.press("Enter")
    expect((await save.arrived).postDataJSON()).toEqual({ title: "First name" })
    await expect(editor).toHaveCount(0)

    await title.dblclick()
    await expect(editor).toBeFocused()
    await editor.fill("Second name")
    await editor.press("Enter")
    await expect(title).toHaveText("Second name")

    await title.click({ button: "right" })
    await page.getByRole("menuitem", { name: "Rename", exact: true }).click()
    await expect(editor).toBeFocused()
    await editor.fill("Third name")
    await editor.press("Enter")
    await expect(title).toHaveText("Third name")

    save.release()
    await expect
      .poll(() => save.requests.map((request) => request.postDataJSON()))
      .toEqual([{ title: "First name" }, { title: "Second name" }, { title: "Third name" }])
    await expect(title).toHaveText("Third name")
  })
}

test("a tab whose overlapping renames both fail shows its saved title again", async ({ page, viewport }) => {
  test.skip(isNarrowViewport(viewport), "Checks overlapping saves from the inline editor on the desktop tab strip")

  await mockWorkspace(page, { name: "Tabs", sessions: [a, b] })
  await page.goto(sessionHref(a.id))
  const title = page.locator(`[data-titlebar-tab-slot]:has(a[href="${sessionHref(a.id)}"]) [data-slot="tab-title"]`)
  const editor = page.locator('[data-slot="tab-title"][contenteditable="plaintext-only"]')
  await expect(title).toHaveText(a.title)
  const released = Promise.withResolvers<void>()
  const saves: string[] = []
  await page.route(new RegExp(`/api/session/${a.id}(\\?|$)`), async (route) => {
    if (route.request().method() !== "PATCH") return route.fallback()
    saves.push(route.request().postDataJSON().title)
    await released.promise
    await route.fulfill({ status: 500, json: { message: "Rename failed" } })
  })

  for (const name of ["First name", "Second name"]) {
    await title.dblclick()
    await expect(editor).toBeFocused()
    await editor.fill(name)
    await editor.press("Enter")
    await expect(title).toHaveText(name)
  }

  await expect.poll(() => saves).toEqual(["First name", "Second name"])
  released.resolve()
  // The rollback restores the title the server holds, never the first rename that was never saved.
  await expect(title).toHaveText(a.title)
  await expect(page.locator('[data-testid^="toast-v2-"]').filter({ hasText: "Request failed" })).toHaveCount(1)
})

for (const tabLayout of ["horizontal", "vertical"] as const) {
  test(`a ${tabLayout} tab deletes its session after confirmation`, async ({ page, viewport }) => {
    test.skip(isNarrowViewport(viewport), "Checks deletion from the desktop horizontal and vertical tab menus")

    await mockWorkspace(page, { name: "Tabs", sessions: [a, b], seed: { settings: { appearance: { tabLayout } } } })
    await page.goto(sessionHref(a.id))
    const title = page.locator(`[data-titlebar-tab-slot]:has(a[href="${sessionHref(a.id)}"]) [data-slot="tab-title"]`)

    const remove = page.waitForRequest(
      (request) => request.method() === "DELETE" && request.url().endsWith(`/api/session/${a.id}`),
    )

    await expect(title).toHaveText(a.title)

    await title.click({ button: "right" })
    await page.getByRole("menuitem", { name: "Delete…", exact: true }).click()

    const dialog = page.getByRole("dialog")
    await dialog.getByRole("button", { name: "Cancel", exact: true }).click()
    await expect(dialog).toHaveCount(0)
    await expect(title).toHaveText(a.title)

    await title.click({ button: "right" })
    await page.getByRole("menuitem", { name: "Delete…", exact: true }).click()
    await dialog.getByRole("button", { name: "Delete session", exact: true }).click()
    await remove
    await expect(title).toHaveCount(0)
    await expectPath(page, sessionHref(b.id))
  })
}

test("keyboard navigation and numbered shortcuts follow the visible tab order and skip unresolved tabs", async ({
  page,
  viewport,
}) => {
  const narrow = isNarrowViewport(viewport)
  const drawer = page.getByRole("dialog", { name: "Tabs", exact: true })
  const navigation = narrow ? drawer : page
  // Keep the unresolved tab loading. After timing out it legitimately gains a row and a shortcut.
  await page.clock.install({ time: T0 })
  await page.clock.pauseAt(T0 + 10_000)
  await mockWorkspace(page, { name: "Tabs", sessions: [a, c], seed: { tabs: [a.id, "ses_tab_unresolved", c.id] } })
  await page.route(
    (url) => url.pathname === "/api/session/ses_tab_unresolved",
    () => new Promise(() => {}),
  )
  await page.goto(sessionHref(a.id))

  if (narrow) await page.locator('[data-slot="mobile-tabs-trigger"]').click()
  await expect(navigation.locator("[data-titlebar-tab-slot]:visible")).toHaveCount(2)
  await expect(navigation.locator(`[data-titlebar-tab-slot]:has(a[href="${sessionHref(c.id)}"])`)).toBeVisible()

  if (narrow) {
    await page.keyboard.press("Escape")
    // Advance the drawer's closing transition while the session load timer is paused.
    await page.clock.runFor(250)
    await expect(drawer).toBeHidden()
  }

  await page.keyboard.press("Control+Alt+ArrowRight")

  await expectPath(page, sessionHref(c.id))

  await page.keyboard.press("ControlOrMeta+1")
  await expectPath(page, sessionHref(a.id))
  await page.keyboard.press("ControlOrMeta+2")
  await expectPath(page, sessionHref(c.id))
})

test("option arrows move to the previous or next tab, and with shift to the next unread one", async ({
  page,
  viewport,
}) => {
  const narrow = isNarrowViewport(viewport)
  const drawer = page.getByRole("dialog", { name: "Tabs", exact: true })
  const navigation = narrow ? drawer : page
  await mockWorkspace(page, {
    name: "Tabs",
    sessions: [a, b, c],
    sessionPermissions: {
      [c.id]: [
        { id: "permission-tab-c", sessionID: c.id, action: "shell", resources: ["git status"], metadata: {}, save: [] },
      ],
    },
  })
  await page.goto(sessionHref(a.id))
  await page.mouse.move(0, 0)

  if (narrow) await page.locator('[data-slot="mobile-tabs-trigger"]').click()
  await expect(
    navigation.locator(`[data-titlebar-tab-slot]:has(a[href="${sessionHref(c.id)}"]) [data-mark="attention"]`),
  ).toBeVisible()

  if (narrow) {
    await page.keyboard.press("Escape")
    await expect(drawer).toBeHidden()
  }

  await page.keyboard.press("Alt+ArrowDown")
  await expectPath(page, sessionHref(b.id))

  await page.keyboard.press("Alt+ArrowUp")
  await expectPath(page, sessionHref(a.id))

  await page.keyboard.press("Shift+Alt+ArrowDown")
  await expectPath(page, sessionHref(c.id))
})

for (const navigation of ["horizontal", "vertical", "keyboard"] as const) {
  test(`switching session tabs restores the caret and pastes into the destination draft (${navigation})`, async ({
    page,
    context,
    viewport,
  }) => {
    const narrow = isNarrowViewport(viewport)

    const tabLayout = navigation === "vertical" ? "vertical" : "horizontal"

    const strip = page.locator(
      tabLayout === "vertical" ? '[data-slot="vertical-tabs-sidebar"]' : '[data-slot="titlebar-tabs"]',
    )

    await context.grantPermissions(["clipboard-read", "clipboard-write"])
    await openSession(page, {
      name: "TabFocus",
      sessions: [a, b],
      seed: { settings: { appearance: { tabLayout } } },
    })
    const editor = page.locator('[data-component="composer-editor"]')
    const tabB = `[data-titlebar-tab-link][href="${sessionHref(b.id)}"]`

    const selectTabB = async () => {
      if (!narrow) return strip.locator(tabB).click()

      await page.locator('[data-slot="mobile-tabs-trigger"]').click()
      const drawer = page.getByRole("dialog", { name: "Tabs", exact: true })
      await drawer.locator(tabB).click()
      await expect(drawer).toBeHidden()
    }

    await editor.fill("Draft A")

    if (navigation === "keyboard") await page.keyboard.press("Control+Alt+ArrowRight")
    else await selectTabB()
    await expectPath(page, sessionHref(b.id))
    await expect(editor).toBeFocused()
    await page.evaluate(() => navigator.clipboard.writeText("Draft B"))
    await page.keyboard.press("ControlOrMeta+V")
    await expect(editor).toHaveText("Draft B")

    await page.keyboard.press("Control+Alt+ArrowLeft")
    await expectPath(page, sessionHref(a.id))
    await expect(editor).toBeFocused()
    await expect(editor).toHaveText("Draft A")
    await page.evaluate(() => navigator.clipboard.writeText(" appended"))
    await page.keyboard.press("ControlOrMeta+V")
    await expect(editor).toHaveText("Draft A appended")

    if (narrow && navigation === "keyboard") await page.keyboard.press("Control+Alt+ArrowRight")
    else await selectTabB()
    await expectPath(page, sessionHref(b.id))
    await expect(editor).toBeFocused()
    await expect(editor).toHaveText("Draft B")
  })
}

test("switching conversations through narrow Loginom navigation pastes into the destination draft", async ({
  page,
  context,
}) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await context.grantPermissions(["clipboard-read", "clipboard-write"])
  await seed(page, { usedProjects: { local: [fixture.project.id] }, storage: { "opencode.e2e.loginom-navigation": "1" } })
  await openLoginomWindowFixture(page)

  const editor = page.locator('[data-component="composer-editor"]')
  const trigger = page.getByRole("button", { name: "Вкладки", exact: true })
  const navigation = page.getByRole("navigation", { name: "Навигация по разговорам" })
  await editor.fill("Draft A")
  await trigger.click()
  await navigation.getByTitle("Проверка импорта", { exact: true }).click()
  await expectSessionTitle(page, "Проверка импорта")
  await expect(navigation).toBeHidden()
  await expect(editor).toBeFocused()
  await page.evaluate(() => navigator.clipboard.writeText("Draft B"))
  await page.keyboard.press("ControlOrMeta+V")
  await expect(editor).toHaveText("Draft B")

  await trigger.click()
  await navigation.getByTitle("Продажи по регионам", { exact: true }).click()
  await expectSessionTitle(page, "Продажи по регионам")
  await expect(navigation).toBeHidden()
  await expect(editor).toBeFocused()
  await expect(editor).toHaveText("Draft A")
})

for (const row of [
  { tabLayout: "horizontal", width: 360, hasTouch: false, direction: "ltr" },
  { tabLayout: "vertical", width: 390, hasTouch: true, direction: "rtl" },
]) {
  test.describe(`mobile drawer (${row.tabLayout})`, () => {
    test.use({ hasTouch: row.hasTouch })
    test(`mobile drawer exposes close controls and navigates between tabs (${row.tabLayout})`, async ({ page }) => {
      await page.setViewportSize({ width: row.width, height: 720 })
      await mockWorkspace(page, {
        name: "Tabs",
        sessions: [a, b, c],
        sessionPermissions: {
          [b.id]: [
            {
              id: "permission-mobile-b",
              sessionID: b.id,
              action: "shell",
              resources: ["git status"],
              metadata: {},
              save: [],
            },
          ],
        },
        seed: { settings: { appearance: { tabLayout: row.tabLayout } } },
      })
      await page.goto(sessionHref(a.id))
      await page.locator("html").evaluate((element, direction) => element.setAttribute("dir", direction), row.direction)
      // The session location bar also names the "Tabs" project, so scope to the titlebar.
      await page.locator('[data-slot="titlebar-v2"]').getByRole("button", { name: "Tabs", exact: true }).click()

      const drawer = page.locator('[data-slot="mobile-tabs-drawer"]')
      const tabA = drawer.locator(`[data-titlebar-tab-slot]:has(a[href="${sessionHref(a.id)}"])`)
      const tabB = drawer.locator(`[data-titlebar-tab-slot]:has(a[href="${sessionHref(b.id)}"])`)
      await expect(tabA).toHaveAttribute("data-active", "true")
      await expect(tabA.locator('[data-slot="tab-close"]')).toBeVisible()
      await expect(tabB.locator('[data-slot="tab-close"]')).toBeVisible()
      await expect(tabB.locator('[data-mark="attention"]')).toBeVisible()
      await expect(tabB.locator('[data-slot="tab-status"]')).toHaveCSS("width", "20px")
      await expect(tabB.locator('[data-slot="tab-status"]')).toHaveCSS("height", "20px")
      await expect
        .poll(() =>
          tabB.evaluate((element) => {
            const dot = element.querySelector('[data-slot="tab-status"]')!.getBoundingClientRect()
            const close = element.querySelector('[data-slot="tab-close"]')!.getBoundingClientRect()

            return dot.right <= close.left || dot.left >= close.right
          }),
        )
        .toBe(true)
      await expect(tabB.locator('[data-slot="tab-avatar-unread-dot"]')).toBeHidden()
      await expect(tabB.getByRole("button", { name: "Close tab", exact: true })).toHaveCSS("opacity", "1")
      await expect(page.locator('[data-slot="vertical-tabs-sidebar"]')).toHaveCount(0)

      await tabB.locator(`a[href="${sessionHref(b.id)}"]`).click()

      await expectPath(page, sessionHref(b.id))
      await expect(page.getByRole("dialog", { name: "Tabs", exact: true })).toBeHidden()

      if (row.tabLayout !== "vertical") return
      await page.setViewportSize({ width: 1280, height: 720 })
      await expect(
        page
          .locator('[data-slot="vertical-tabs-sidebar"]')
          .locator(`[data-titlebar-tab-link][href="${sessionHref(b.id)}"]`),
      ).toBeVisible()
      await expect(page.locator('[data-slot="titlebar-tabs"]')).toHaveCount(0)
    })
  })
}

test("icon-only inactive tabs retain their avatar and attention badge instead of showing a close overlay", async ({
  page,
  viewport,
}) => {
  test.skip(isNarrowViewport(viewport), "Checks the icon-only desktop strip and its hover overlay")

  await mockWorkspace(page, {
    name: "CompactTabs",
    sessions: [
      a,
      b,
      ...Array.from({ length: 30 }, (_, index) => ({ id: `ses_compact_${index}`, title: `Compact ${index}` })),
    ],
    sessionPermissions: {
      [b.id]: [
        {
          id: "permission-compact-b",
          sessionID: b.id,
          action: "shell",
          resources: ["git status"],
          metadata: {},
          save: [],
        },
      ],
    },
  })
  await page.goto(sessionHref(a.id))
  const tabB = page.locator(`[data-titlebar-tab-slot]:has(a[href="${sessionHref(b.id)}"])`)
  await expect(tabB.locator('[data-slot="tab-title"]')).toBeHidden()
  await expect(tabB.locator('[data-component="project-avatar-v2"]')).toBeVisible()
  await expect(tabB.locator('[data-slot="tab-avatar-unread-dot"]')).toBeVisible()
  await expect(tabB.locator('[data-slot="tab-avatar-unread-dot"]')).toHaveCSS("width", "6px")
  await expect(tabB.locator('[data-slot="tab-avatar-unread-dot"]')).toHaveCSS("height", "6px")
  await expect(tabB.locator('[data-slot="tab-close"]')).toBeHidden()
  await tabB.hover()
  await expect(tabB.locator('[data-slot="tab-close"]')).toBeHidden()
  await tabB.locator("[data-titlebar-tab-link]").click()
  await expectPath(page, sessionHref(b.id))
  await expect(tabB.locator('[data-slot="tab-avatar-unread-dot"]')).toHaveCount(0)
})

test("an unread tab whose run failed shows the failed dot, as the inbox does", async ({ page, viewport }) => {
  test.skip(isNarrowViewport(viewport), "Compares the failed dot across the desktop tab strip and inbox sidebar")

  const time = { created: T0, updated: T0, idle: T0 + 1 }

  await mockWorkspace(page, {
    name: "FailedTabs",
    sessions: [a, { ...b, outcome: "failed", time }, { ...c, outcome: "succeeded", time }],
  })
  await page.goto(sessionHref(a.id))
  const tab = (id: string) => page.locator(`[data-titlebar-tab-slot]:has(a[href="${sessionHref(id)}"])`)

  await expect(tab(b.id).locator('[data-mark="failed"]')).toBeVisible()
  await expect(tab(b.id).locator('[data-mark="unread"]')).toBeHidden()
  await expect(tab(c.id).locator('[data-mark="unread"]')).toBeVisible()
  await expect(tab(c.id).locator('[data-mark="failed"]')).toBeHidden()

  await tab(c.id).locator("[data-titlebar-tab-link]").click({ button: "right" })
  await page.getByRole("menuitem", { name: "Mark as read", exact: true }).click()
  await expect(tab(c.id).locator('[data-mark="unread"]')).toBeHidden()
  await tab(c.id).locator("[data-titlebar-tab-link]").click({ button: "right" })
  await expect(page.getByRole("menu").getByRole("menuitem")).toHaveText([
    "Rename",
    "Export…",
    "Mark as unread",
    "Close tab",
    "Close other tabs",
    "Close tabs to the right",
    "Delete…",
  ])
  await page.getByRole("menuitem", { name: "Mark as unread", exact: true }).click()
  await expect(tab(c.id).locator('[data-mark="unread"]')).toBeVisible()
  await tab(c.id).locator("[data-titlebar-tab-link]").click()
  await expectPath(page, sessionHref(c.id))
  await tab(c.id).locator("[data-titlebar-tab-link]").click({ button: "right" })
  await page.getByRole("menuitem", { name: "Mark as unread", exact: true }).click()
  await page.mouse.move(0, 0)
  await expect(tab(c.id).locator('[data-mark="unread"]')).toBeVisible()
  await expect(tab(c.id).locator('[data-slot="tab-status"]')).toHaveCSS("opacity", "1")
  await tab(a.id).locator("[data-titlebar-tab-link]").click()
  await expectPath(page, sessionHref(a.id))
  await expect(tab(c.id).locator('[data-mark="unread"]')).toBeVisible()
  await tab(c.id).locator("[data-titlebar-tab-link]").click()
  await expectPath(page, sessionHref(c.id))
  await expect(tab(c.id).locator('[data-mark="unread"]')).toBeHidden()
  await tab(a.id).locator("[data-titlebar-tab-link]").click()
  await expectPath(page, sessionHref(a.id))
  await expect(tab(c.id).locator('[data-mark="unread"]')).toBeHidden()
})

test("Recent and Pinned rows show the side tabs' status dots and shortcuts for sessions that aren't open as tabs", async ({
  page,
  viewport,
}) => {
  test.skip(isNarrowViewport(viewport), "Checks status and shortcuts in the desktop Recent and Pinned sidebar")

  const d = { id: "ses_tab_d", title: "Tab D session" }
  // Recent lists only the last 7 days.
  const t = Date.now() - 60_000

  await mockWorkspace(page, {
    name: "RecentUnread",
    sessions: [
      { ...a, time: { created: t + 3, updated: t + 3 } },
      { ...b, outcome: "failed", time: { created: t + 1, updated: t + 1, idle: t + 1 } },
      { ...c, outcome: "succeeded", time: { created: t + 2, updated: t + 2, idle: t + 2 } },
      { ...d, time: { created: t, updated: t } },
    ],
    sessionStatus: { [d.id]: { type: "running" } },
    sessionPermissions: {
      [d.id]: [
        { id: "permission-recent-d", sessionID: d.id, action: "shell", resources: ["ls"], metadata: {}, save: [] },
      ],
    },
    seed: {
      tabs: [],
      settings: { appearance: { tabLayout: "vertical" }, general: { sidebarOrganize: "recent" } },
    },
  })
  // Recent is offered only on desktop, whose fixture names the server "sidecar".
  const href = (id: string) => sessionHref(id, "sidecar")
  await page.goto(`/e2e/utils/windows-menu.html?${new URLSearchParams({ server: SERVER, path: href(a.id) })}`)
  const sidebar = page.locator('[data-slot="sidebar-recent"]')
  const row = (id: string) => sidebar.locator(`[data-titlebar-tab-slot]:has(a[href="${href(id)}"])`)
  const link = (id: string) => row(id).locator("[data-titlebar-tab-link]")

  await expect(link(a.id)).toHaveAttribute("aria-current", "page")
  await expect(row(c.id).locator('[data-mark="unread"]')).toBeVisible()
  await expect(row(c.id).locator('[data-mark="failed"]')).toBeHidden()
  // A permission asked before the window connected marks the running session, as on an unselected side tab.
  await expect(row(d.id).locator('[data-mark="attention"]')).toBeVisible()

  await link(b.id).click({ button: "right" })
  await page.getByRole("menuitem", { name: "Pin", exact: true }).click()
  const pinned = page.getByRole("group", { name: "Pinned", exact: true })
  await expect(pinned.locator(`a[href="${href(b.id)}"]`)).toHaveCount(1)
  await expect(row(b.id).locator('[data-mark="failed"]')).toBeVisible()
  await expect(row(b.id).locator('[data-mark="unread"]')).toBeHidden()

  // The next-unread shortcut steps through Recent rows like side tabs; opening the finished session clears its dot.
  const viewed = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" && new URL(response.url()).pathname === `/api/session/${c.id}/view`,
  )

  await page.keyboard.press("Shift+Alt+ArrowDown")
  await expect(link(c.id)).toHaveAttribute("aria-current", "page")
  await expect(row(c.id).locator('[data-mark="unread"]')).toBeHidden()
  // The active row hides its unread dot before the server confirms the view.
  expect((await viewed).ok()).toBe(true)
  await link(a.id).click()
  await expect(link(a.id)).toHaveAttribute("aria-current", "page")
  await expect(row(c.id).locator('[data-mark="unread"]')).toBeHidden()
  await expect(row(b.id).locator('[data-mark="failed"]')).toBeVisible()

  // The hover preview sits level with the hovered row, as on side tabs, rather than clamped inside the row.
  const preview = page.locator('[data-component="session-tab-popover"]')

  for (const id of [b.id, c.id]) {
    await row(id).hover()
    await expect(preview).toBeVisible()
    await expect
      .poll(async () => {
        const card = await preview.boundingBox()
        const box = await row(id).boundingBox()

        return card && box ? Math.round(card.y - box.y) : undefined
      })
      .toBe(0)
  }
})

test("Recent shows the last 7 days, and Show more reveals 30 more rows, fetching pages on demand", async ({
  page,
  viewport,
}) => {
  test.skip(isNarrowViewport(viewport), "Checks pagination in the desktop Recent sidebar")

  const day = 24 * 60 * 60 * 1000
  const now = Date.now()

  // The mock lists sessions newest last; 10 are from today and 55 are over a week old.
  const sessions = Array.from({ length: 65 }, (_, index) => {
    const updated = index < 55 ? now - 8 * day - (55 - index) * 60_000 : now - (65 - index) * 60_000

    return { id: `ses_cap_${index}`, title: `Cap session ${index}`, time: { created: updated, updated } }
  })

  await mockWorkspace(page, {
    name: "RecentCap",
    sessions,
    seed: {
      tabs: [],
      settings: { appearance: { tabLayout: "vertical" }, general: { sidebarOrganize: "recent" } },
    },
  })
  await page.goto(
    `/e2e/utils/windows-menu.html?${new URLSearchParams({ server: SERVER, path: sessionHref("ses_cap_64", "sidecar") })}`,
  )
  const recent = page.locator('[data-slot="sidebar-recent"]').getByRole("group", { name: "Recent", exact: true })
  const rows = recent.locator("[data-titlebar-tab-slot]")
  const more = recent.getByRole("button", { name: "Show more", exact: true })

  await expect(rows).toHaveCount(10)
  await expect(rows.first()).toContainText("Cap session 64")
  await expect(rows.last()).toContainText("Cap session 55")
  await more.click()
  await expect(rows).toHaveCount(40)
  await expect(rows.last()).toContainText("Cap session 25")
  // The first page held 50 sessions, so the next 30 need the server's second page.
  await more.click()
  await expect(rows).toHaveCount(65)
  await expect(rows.last()).toContainText("Cap session 0")
  await expect(more).toBeHidden()
})

test("Recent keeps the server's order from its last reload, which a run end or window focus triggers", async ({
  page,
  viewport,
}) => {
  test.skip(isNarrowViewport(viewport), "Checks sort order in the desktop Recent sidebar")

  const t = Date.now() - 60_000

  const workspace = await mockWorkspace(page, {
    name: "RecentOrder",
    sessions: [
      { ...a, time: { created: t, updated: t, idle: t } },
      { ...b, time: { created: t + 1, updated: t + 1, idle: t + 1 } },
    ],
    seed: {
      tabs: [],
      settings: { appearance: { tabLayout: "vertical" }, general: { sidebarOrganize: "recent" } },
    },
  })

  await page.goto(
    `/e2e/utils/windows-menu.html?${new URLSearchParams({ server: SERVER, path: sessionHref(a.id, "sidecar") })}`,
  )

  const recent = page.locator('[data-slot="sidebar-recent"]').getByRole("group", { name: "Recent", exact: true })
  const rows = recent.locator("[data-titlebar-tab-slot]")

  // The mock serves these records, so changing one changes what the next list reload returns.
  const advance = (id: string, time: { updated: number; idle?: number }, title?: string) => {
    const session = workspace.sessions.find((item) => item.id === id)

    if (!session) throw new Error(`Unknown session ${id}`)

    Object.assign(session, { title: title ?? session.title, time: { ...session.time, ...time } })
  }

  await expect(rows).toHaveText([/Tab B session/, /Tab A session/])

  // Renaming advances the server's time, but the row stays where the last reload put it.
  advance(a.id, { updated: t + 2 }, "Renamed A session")
  await workspace.push([
    {
      id: "evt_recent_order_rename",
      created: t + 2,
      type: "session.renamed",
      location: { directory: workspace.directory },
      durable: { aggregateID: a.id, seq: 1, version: 1 },
      data: { sessionID: a.id, title: "Renamed A session" },
    } satisfies Extract<OpenCodeEvent, { type: "session.renamed" }>,
  ])
  await expect(rows.first()).toContainText("Tab B session")
  await expect(rows.last()).toContainText("Renamed A session")

  // The window coming back reloads the list, as the iOS app does when it returns to the foreground.
  await page.evaluate(() => window.dispatchEvent(new Event("focus")))
  await expect(rows).toHaveText([/Renamed A session/, /Tab B session/])

  advance(b.id, { updated: t + 3, idle: t + 3 })
  await workspace.push([
    {
      id: "evt_recent_order_run_end",
      created: t + 3,
      type: "session.execution.succeeded",
      location: { directory: workspace.directory },
      durable: { aggregateID: b.id, seq: 1, version: 1 },
      data: { sessionID: b.id },
    } satisfies Extract<OpenCodeEvent, { type: "session.execution.succeeded" }>,
  ])
  await expect(rows).toHaveText([/Tab B session/, /Renamed A session/])
})

test("an unfocused window preserves a restored manual unread reminder", async ({ page, viewport }) => {
  // Playwright emulates focus for each page, so model a background window explicitly.
  test.skip(isNarrowViewport(viewport), "Reads the unread reminder from the permanent desktop tab strip")

  await page.addInitScript(() => {
    document.hasFocus = () => false
  })
  await mockWorkspace(page, {
    name: "BackgroundUnread",
    sessions: [a, { ...c, time: { created: T0, updated: T0, idle: T0, viewed: T0 } }],
    seed: { storage: { "opencode.global.dat:notification.manual-unread": { sessions: [c.id] } } },
  })
  await page.goto(sessionHref(c.id))
  await expectSessionTitle(page, c.title)
  const tab = page.locator(`[data-titlebar-tab-slot]:has(a[href="${sessionHref(c.id)}"])`)

  await expect(tab.locator('[data-mark="unread"]')).toBeVisible()
  await page.evaluate(() => {
    document.hasFocus = Document.prototype.hasFocus.bind(document)
    window.dispatchEvent(new Event("focus"))
  })
  await expect(tab.locator('[data-mark="unread"]')).toBeHidden()
})

test("vertical tabs resize, scroll, show shortcut hints, and navigate", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 480 })
  const directory = "C:/OpenCode/Tabs"
  await mockWorkspace(page, {
    name: "Tabs",
    sessions: [a, b],
    seed: {
      settings: {
        appearance: { tabLayout: "vertical" },
        keybinds: { "home.toggle": "ctrl+alt+h", "tab.new": "ctrl+shift+n" },
      },
      tabs: [
        a.id,
        ...Array.from({ length: 24 }, (_, index) => ({ draft: `draft_vertical_${index}`, directory })),
        b.id,
      ],
    },
  })
  await page.goto(sessionHref(a.id))

  const sidebar = page.locator('[data-slot="vertical-tabs-sidebar"]')
  const tabB = sidebar.locator(`[data-titlebar-tab-link][href="${sessionHref(b.id)}"]`)
  await expect(sidebar.locator("[data-titlebar-tab-slot]")).toHaveCount(26)
  await expect(sidebar).toHaveCSS("width", "240px")
  await expect(page.locator('[data-slot="titlebar-tabs"]')).toHaveCount(0)

  // Actions and session rows share one icon lane, and the resize handle fills only the gap after the rows.
  const [homeIcon, avatar, row, gutter, chat] = await Promise.all([
    sidebar.locator('[data-action="vertical-tabs-home"] svg').boundingBox(),
    sidebar.locator('[data-slot="project-avatar-slot"]').first().boundingBox(),
    sidebar.locator("[data-titlebar-tab]").first().boundingBox(),
    sidebar.locator('[data-component="resize-handle"]').boundingBox(),
    page.locator('[data-slot="session-chat-panel"]').boundingBox(),
  ])

  if (!homeIcon || !avatar || !row || !gutter || !chat) throw new Error("vertical tabs layout is not rendered")
  expect(avatar.x).toBe(homeIcon.x)
  expect(gutter.x).toBe(row.x + row.width)
  expect(gutter.x + gutter.width).toBe(chat.x)

  const actions = await Promise.all(
    ["vertical-tabs-home", "vertical-tabs-new-session"].map(async (action) => {
      const box = await sidebar.locator(`[data-action="${action}"]`).boundingBox()

      if (!box) throw new Error(`${action} is not rendered`)

      return box
    }),
  )

  const gaps = actions.slice(1).map((box, index) => box.y - (actions[index].y + actions[index].height))
  expect(gaps).toEqual([3])

  const handle = sidebar.locator('[data-component="resize-handle"]')

  const resize = async (offset: number, width: string) => {
    const box = await handle.boundingBox()

    if (!box) throw new Error("vertical tab resize handle has no bounding box")
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    await page.mouse.down()
    await page.mouse.move(box.x + box.width / 2 + offset, box.y + box.height / 2)
    await page.mouse.up()
    await expect(sidebar).toHaveCSS("width", width)
  }

  await resize(-44, "196px")
  await resize(-40, "156px")

  for (const name of ["Home", "New session"]) {
    const label = sidebar.getByRole("button", { name, exact: true }).getByText(name, { exact: true })
    await expect(label).toBeVisible()
    await expect
      .poll(() => label.evaluate((element) => element.scrollWidth - element.clientWidth), { message: name })
      .toBeLessThanOrEqual(1)
  }

  await resize(-200, "136px")
  const homeLabel = sidebar.getByRole("button", { name: "Home", exact: true }).getByText("Home", { exact: true })
  await expect
    .poll(() => homeLabel.evaluate((element) => element.scrollWidth - element.clientWidth))
    .toBeLessThanOrEqual(1)
  await resize(800, "640px")
  await resize(-380, "260px")

  const scroll = sidebar.locator('[data-slot="vertical-tabs-scroll"]')

  // The list feathers only the edges with more rows past them.
  const feather = () =>
    scroll.evaluate((element) => {
      const style = getComputedStyle(element)

      return [style.getPropertyValue("--vertical-tabs-fade-top"), style.getPropertyValue("--vertical-tabs-fade-bottom")]
    })

  await expect.poll(feather).toEqual(["0px", "16px"])
  await scroll.evaluate((element) => element.scrollTo(0, element.scrollHeight))
  await expect(tabB).toBeInViewport({ ratio: 1 })
  await expect.poll(feather).toEqual(["16px", "0px"])

  await page.locator("html").evaluate((element) => element.setAttribute("dir", "rtl"))
  const home = sidebar.locator('[data-action="vertical-tabs-home"]')

  const hint = home.locator('div[aria-hidden="true"]')
  await expect(hint.locator('[data-slot="keybind-v2-label"]')).toHaveText(["Ctrl", "Alt", "H"])
  await expect(hint.locator('[data-component="keybind-v2"]')).toHaveCSS("direction", "ltr")
  await expect(hint).toBeHidden()
  await home.focus()
  await expect(hint).toBeVisible()

  await tabB.click()
  await expectPath(page, sessionHref(b.id))
})

test.describe("vertical tabs on a touch desktop", () => {
  test.use({ hasTouch: true })

  test("long titles fade out before the always-visible close button", async ({ page, viewport }) => {
    test.skip(isNarrowViewport(viewport), "Checks title fading in the vertical desktop tab strip")

    const long = {
      id: "ses_tab_long",
      title: "A long session title that would otherwise run underneath the close button",
    }

    await mockWorkspace(page, {
      name: "Tabs",
      sessions: [long],
      seed: { settings: { appearance: { tabLayout: "vertical" } } },
    })
    await page.goto(sessionHref(long.id))

    const tab = page.locator('[data-slot="vertical-tabs-sidebar"] [data-titlebar-tab]')
    await expect(tab).toHaveAttribute("data-title-overflow", "true")
    await expect(tab.getByRole("button", { name: "Close tab", exact: true })).toHaveCSS("opacity", "1")
    await expect
      .poll(() =>
        tab.evaluate((element) => {
          const link = element.querySelector('[data-slot="tab-link"]')!.getBoundingClientRect()

          const close = element.querySelector('[data-slot="tab-close"]')!.getBoundingClientRect()

          const stops = [
            ...getComputedStyle(element.querySelector('[data-slot="tab-link"]')!).maskImage.matchAll(
              /calc\(100% - ([\d.]+)px\)/g,
            ),
          ].map((match) => Number(match[1]))

          return link.right - Math.min(...stops) <= close.left
        }),
      )
      .toBe(true)
  })
})

for (const [screen, href] of [
  ["home", "/"],
  ["new session", draftHref("draft_collapsed_sidebar")],
  ["settings", "/settings"],
  ["session", sessionHref(a.id)],
] as const) {
  test(`collapsed vertical tabs sidebar reopens from the ${screen} screen`, async ({ page, viewport }) => {
    test.skip(isNarrowViewport(viewport), "Checks the desktop sidebar toggle on each screen")

    await mockWorkspace(page, {
      name: "Tabs",
      sessions: [a],
      seed: {
        settings: { appearance: { tabLayout: "vertical", sidebarOpen: false } },
        tabs: [a.id, { draft: "draft_collapsed_sidebar", directory: "C:/OpenCode/Tabs" }],
      },
    })
    await page.goto(href)

    const sidebar = page.locator('[data-slot="vertical-tabs-sidebar"]')
    await expect(sidebar).toHaveAttribute("data-state", "closed")
    await page
      .locator('[data-slot="collapsed-sidebar-toggle"]')
      .getByRole("button", { name: "Toggle sidebar", exact: true })
      .click()
    await expect(sidebar).toHaveAttribute("data-state", "open")
    await expect(sidebar.getByRole("button", { name: "Toggle sidebar", exact: true })).toHaveAttribute(
      "aria-expanded",
      "true",
    )
  })
}

test("the collapsed sidebar peeks from a resting toggle, Escape cancels a pending peek, and a click docks it", async ({
  page,
  viewport,
}) => {
  test.skip(isNarrowViewport(viewport), "Checks peeking and docking in the vertical desktop sidebar")

  await mockWorkspace(page, {
    name: "Tabs",
    sessions: [a],
    seed: { settings: { appearance: { tabLayout: "vertical", sidebarOpen: false } } },
  })
  await page.goto(sessionHref(a.id))

  const sidebar = page.locator('[data-slot="vertical-tabs-sidebar"]')

  const toggle = page
    .locator('[data-slot="collapsed-sidebar-toggle"]')
    .getByRole("button", { name: "Toggle sidebar", exact: true })

  await expect(sidebar).toHaveAttribute("data-state", "closed")
  await expect(toggle).toBeVisible()
  // See "tab preview opens cold": pause at a fixed offset from an explicit install time.
  const start = Date.now()
  await page.clock.install({ time: start })
  await page.clock.pauseAt(start + 10_000)

  // The toggle's 500ms dwell, cut short by Escape, never peeks.
  await toggle.hover()
  await page.keyboard.press("Escape")
  await page.clock.runFor(600)
  await expect(sidebar).not.toHaveAttribute("data-peek")

  await page.mouse.move(600, 400)
  await toggle.hover()
  await page.clock.runFor(600)
  await expect(sidebar).toHaveAttribute("data-peek", "")

  // Docking from the peek hands the sidebar over, and the peek ends once the dock lands.
  await toggle.click()
  await page.clock.runFor(2000)
  await expect(sidebar).toHaveAttribute("data-state", "open")
  await expect(sidebar).not.toHaveAttribute("data-peek")
})

test("vertical tab gaps hover and select the nearest row", async ({ page, viewport }) => {
  test.skip(isNarrowViewport(viewport), "Checks pointer movement in gaps between desktop sidebar rows")

  await mockWorkspace(page, {
    name: "Tabs",
    sessions: [a, b, c],
    seed: { settings: { appearance: { tabLayout: "vertical" } } },
  })
  await page.goto(sessionHref(a.id))

  const sidebar = page.locator('[data-slot="vertical-tabs-sidebar"]')
  const rows = sidebar.locator("[data-titlebar-tab]")
  const tabB = rows.filter({ has: page.locator(`a[href="${sessionHref(b.id)}"]`) })
  const tabC = rows.filter({ has: page.locator(`a[href="${sessionHref(c.id)}"]`) })
  await expect(rows.locator("[data-titlebar-tab-title]")).toHaveText([a.title, b.title, c.title])
  const upper = await tabB.boundingBox()
  const lower = await tabC.boundingBox()

  if (!upper || !lower) throw new Error("vertical tabs have no bounding boxes")
  expect(lower.y - upper.y - upper.height).toBe(3)

  const middle = upper.y + upper.height + 1.5

  // The two halves belong to their nearest row; an exact tie belongs to the next row.
  for (const [offset, id] of [
    [-1, b.id],
    [0, c.id],
  ] as const) {
    await page.mouse.move(upper.x + upper.width / 2, middle + offset)
    await expect(sidebar.locator("[data-titlebar-tab]:hover [data-titlebar-tab-link]")).toHaveAttribute(
      "href",
      sessionHref(id),
    )
  }

  await page.mouse.click(upper.x + upper.width / 2, middle)
  await expectPath(page, sessionHref(c.id))

  await page.mouse.move(upper.x + upper.width / 2, middle - 1)
  await page.mouse.down()
  await page.mouse.move(upper.x + upper.width / 2, lower.y + lower.height - 2, { steps: 8 })
  await page.mouse.up()
  await expect(rows.locator("[data-titlebar-tab-title]")).toHaveText([a.title, c.title, b.title])

  await tabB.getByRole("button", { name: "Close tab", exact: true }).click()
  await expect(rows.locator("[data-titlebar-tab-title]")).toHaveText([a.title, c.title])
  await expectPath(page, sessionHref(c.id))

  const list = await sidebar.locator("[data-titlebar-tab-list]").boundingBox()

  if (!list) throw new Error("vertical tab list has no bounding box")

  for (const [x, y] of [
    [list.x + list.width / 2, list.y - 1],
    [list.x + list.width / 2, list.y + list.height + 1],
    [list.x - 1, list.y + list.height / 2],
    [list.x + list.width + 1, list.y + list.height / 2],
  ]) {
    await page.mouse.move(x, y)
    await expect(sidebar.locator("[data-titlebar-tab]:hover")).toHaveCount(0)
  }
})

test("tab preview opens cold, switches immediately between tabs, and closes outside the strip", async ({
  page,
  viewport,
}) => {
  test.skip(isNarrowViewport(viewport), "Checks hover previews in the vertical desktop sidebar")

  const d = { id: "ses_tab_d", title: "Library" }
  await mockWorkspace(page, {
    name: "Tabs",
    sessions: [a, b, c, d],
    seed: { settings: { appearance: { tabLayout: "vertical" } } },
  })
  await page.goto(sessionHref(a.id))
  const sidebar = page.locator('[data-slot="vertical-tabs-sidebar"]')
  const rows = sidebar.locator("[data-titlebar-tab]")
  const tabB = rows.filter({ has: page.locator(`a[href="${sessionHref(b.id)}"]`) })
  const tabC = rows.filter({ has: page.locator(`a[href="${sessionHref(c.id)}"]`) })
  const preview = page.locator('[data-component="session-tab-popover"]')
  await expect(rows.locator("[data-titlebar-tab-title]")).toHaveText([a.title, b.title, c.title, d.title])
  // Until it is paused the installed clock follows real time, and it starts slightly ahead of the runner's wall clock,
  // so `pauseAt(new Date())` can name an instant the page has already passed. Pause at a fixed offset from an explicit
  // install time instead; the offset only has to outlast the real time between the two calls.
  const start = Date.now()
  await page.clock.install({ time: start })
  await page.clock.pauseAt(start + 10_000)
  await tabB.hover()
  await page.clock.runFor(700)
  await expect(preview).toHaveCount(0)
  await page.clock.runFor(50)
  await expect(preview).toContainText(b.title)
  await page.clock.runFor(10_000)
  await expect(preview).toContainText(b.title)

  const box = await tabB.boundingBox()

  if (!box) throw new Error("vertical tab has no bounding box")
  // The 3px gap cannot split evenly into whole pixels; the upper row keeps the first one.
  await page.mouse.move(box.x + box.width / 2, box.y + box.height + 0.5)
  await page.clock.runFor(1000)
  await expect(preview).toContainText(b.title)
  await tabB.getByRole("button", { name: "Close tab", exact: true }).hover()
  await page.clock.runFor(1000)
  await expect(preview).toContainText(b.title)
  await tabC.hover({ position: { x: box.width - 1, y: box.height / 2 } })
  await page.clock.runFor(20)
  await expect(preview).toHaveCount(1)
  await expect(preview).toContainText(c.title)

  await expect(preview).toHaveCSS("pointer-events", "none")
  await rows.filter({ has: page.locator(`a[href="${sessionHref(d.id)}"]`) }).hover()
  await page.clock.runFor(20)
  await expect(preview).toHaveCount(1)
  await expect(preview).toContainText(d.title)
  const card = await preview.boundingBox()

  if (!card) throw new Error("tab preview has no bounding box")
  // The card is informational: entering its painted area leaves the tab strip.
  await page.mouse.move(card.x + card.width / 2, card.y + card.height / 2)
  await page.clock.runFor(20)
  await expect(preview).toHaveCount(0)

  await tabB.hover()
  await page.clock.runFor(800)
  await expect(preview).toContainText(b.title)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width / 2, box.y + box.height + 20, { steps: 8 })
  await page.clock.runFor(1000)
  await expect(preview).toHaveCount(0)
  await page.mouse.up()

  // Removing an open tab must not leave the shared preview state permanently warm.
  await tabB.hover()
  await page.clock.runFor(800)
  await expect(preview).toContainText(b.title)
  await tabB.getByRole("button", { name: "Close tab", exact: true }).click()
  await page.mouse.move(900, 500)
  await page.clock.runFor(600)
  await tabC.hover()
  await page.clock.runFor(700)
  await expect(preview).toHaveCount(0)
  await page.clock.runFor(50)
  await expect(preview).toContainText(c.title)
})

test("closing the active server's last tab opens the remaining server tab", async ({ page, viewport }) => {
  const sessionA = session({ id: "ses_server_a", directory: "C:/server-a", title: "Server A session" })
  const sessionB = session({ id: "ses_server_b", directory: "/home/server-b", title: "Server B session" })
  const requests: string[] = []
  page.on("request", (request) => {
    if (request.method() !== "OPTIONS") requests.push(request.url())
  })
  await twoServers(page, { a: [sessionA], b: [sessionB] })
  await page.goto(sessionHref(sessionA.id))
  await expectSessionTitle(page, sessionA.title)

  const narrow = isNarrowViewport(viewport)

  if (narrow) await page.locator('[data-slot="mobile-tabs-trigger"]').click()
  const navigation = narrow ? page.locator('[data-slot="mobile-tabs-drawer"]') : page
  await navigation
    .locator(`[data-titlebar-tab-slot]:has(a[href="${sessionHref(sessionA.id)}"])`)
    .getByRole("button", { name: "Close tab", exact: true })
    .click()

  await expectPath(page, sessionHref(sessionB.id, REMOTE_SERVER))
  await expectSessionTitle(page, sessionB.title)
  const reads = requests.filter((url) => url.includes(`/session/${sessionB.id}`))
  expect(reads.length).toBeGreaterThan(0)
  expect(reads.filter((url) => !url.startsWith(REMOTE_SERVER))).toEqual([])
})

test("a remote tab stays busy while a child session runs", async ({ page, viewport }) => {
  test.skip(isNarrowViewport(viewport), "Compares rings across permanently visible tabs in the desktop strip")

  const sessionA = session({ id: "ses_server_a", directory: "C:/server-a", title: "Server A session" })
  const sessionB = session({ id: "ses_server_b", directory: "/home/server-b", title: "Server B session" })
  const child = session({ id: "ses_server_b_child", directory: sessionB.directory, parentID: sessionB.id })
  await twoServers(page, { a: [sessionA], b: [sessionB, child], running: child.id })
  await page.goto(sessionHref(sessionB.id, REMOTE_SERVER))
  await expectSessionTitle(page, sessionB.title)

  const tabB = page.locator(`[data-titlebar-tab-slot]:has(a[href="${sessionHref(sessionB.id, REMOTE_SERVER)}"])`)
  const tabA = page.locator(`[data-titlebar-tab-slot]:has(a[href="${sessionHref(sessionA.id)}"])`)
  await expect(tabB.locator('[data-component="activity-ring"]')).toBeVisible()
  await expect(tabA.locator("[data-titlebar-tab-title]")).toHaveText(sessionA.title)
  await expect(tabA.locator('[data-component="activity-ring"]')).toBeHidden()
})

test("inactive tabs stay busy while work waits in their inbox, and pulse on a new prompt, as in the TUI", async ({
  page,
  viewport,
}) => {
  // An inactive tab reads its inbox after a delay. The mock's inbox never gains pushed items, so a prompt pushed
  // before that read starts would be replaced by the older snapshot.
  test.skip(isNarrowViewport(viewport), "Checks busy rings and animations in the permanent desktop tab strip")

  const inboxC = page.waitForResponse(new RegExp(`/api/session/${c.id}/inbox(\\?|$)`))

  const workspace = await openSession(page, {
    name: "TabInbox",
    sessions: [a, b, c],
    inbox: [
      {
        id: "inb_tab_b",
        sessionID: b.id,
        time: { created: 1 },
        type: "user",
        payload: { text: "Queued follow-up" },
        delivery: "queue",
      },
      // Parked synthetic context, such as a user shell's output, waits without work.
      {
        id: "inb_tab_c",
        sessionID: c.id,
        time: { created: 1 },
        type: "synthetic",
        payload: { text: "Shell output", description: "Shell finished" },
        delivery: "steer",
      },
    ],
  })

  const tab = (id: string) => page.locator(`[data-titlebar-tab-slot]:has(a[href="${sessionHref(id)}"])`)
  const progress = '[data-component="activity-ring"]'

  await expect(tab(b.id).locator(progress)).toBeVisible()
  await inboxC
  await expect(tab(c.id).locator("[data-titlebar-tab-title]")).toHaveText(c.title)
  await expect(tab(c.id).locator(progress)).toBeHidden()
  await expect(tab(c.id).locator('[data-slot="tab-prompt-pulse"]')).toHaveCount(0)
  // The pulse lasts one animation, so record that it appeared rather than racing its removal.
  await tab(c.id).evaluate((element) => {
    const observer = new MutationObserver(() => {
      if (!element.querySelector('[data-slot="tab-prompt-pulse"]')) return
      element.setAttribute("data-test-pulsed", "")
      observer.disconnect()
    })

    observer.observe(element, { childList: true, subtree: true })
  })

  await workspace.push([
    {
      id: "evt_tab_c_prompt",
      created: 2,
      type: "session.inbox.enqueued",
      durable: { aggregateID: c.id, seq: 1, version: 1 },
      data: {
        sessionID: c.id,
        inboxID: "inb_tab_c_prompt",
        item: { type: "user", payload: { text: "Another client's prompt" }, delivery: "queue" },
      },
    } satisfies Extract<OpenCodeEvent, { type: "session.inbox.enqueued" }>,
  ])

  await expect(tab(c.id)).toHaveAttribute("data-test-pulsed", "")
  await expect(tab(c.id).locator('[data-slot="tab-prompt-pulse"]')).toHaveCount(0)
  await expect(tab(c.id).locator(progress)).toBeVisible()
  await expect(tab(a.id).locator('[data-slot="tab-prompt-pulse"]')).toHaveCount(0)
})

test("switching between busy sessions keeps the busy indicators and the activity capsule at rest", async ({
  page,
  viewport,
}) => {
  test.skip(isNarrowViewport(viewport), "Measures the desktop sidebar's busy rings alongside the activity capsule")

  const children = [
    { id: "ses_tab_a_child", title: "Map the orchard", parentID: a.id },
    { id: "ses_tab_b_child", title: "Chart the harbor", parentID: b.id },
  ]

  await mockWorkspace(page, {
    name: "TabActivity",
    sessions: [a, b, ...children],
    sessionStatus: Object.fromEntries(children.map((child) => [child.id, { type: "running" as const }])),
    seed: { settings: { appearance: { tabLayout: "vertical" } }, tabs: [a.id, b.id] },
  })
  await page.goto(sessionHref(a.id))
  await expectSessionTitle(page, a.title)

  const sidebar = page.locator('[data-slot="vertical-tabs-sidebar"]')
  const indicators = sidebar.locator('[data-component="activity-ring"]')
  const capsule = page.locator('[data-slot="session-activity-chip"]')
  await expect(indicators).toHaveCount(2)
  await expect(capsule).toHaveText("1 subagent")
  await expect(capsule).toHaveCSS("opacity", "1")

  // Record any capsule animation or any moment without a capsule, and mark the indicators to compare them later. The
  // capsule's spinner always runs its own phase-synced loop, so only an animation of the capsule itself counts.
  await page.evaluate(() => {
    const record = document.documentElement
    document.addEventListener("animationstart", (event) => {
      if (event.target instanceof Element && event.target.matches('[data-slot="session-activity-chip"]'))
        record.setAttribute("data-test-capsule-animated", "")
    })
    new MutationObserver(() => {
      if (!document.querySelector('[data-slot="session-activity-chip"]'))
        record.setAttribute("data-test-capsule-missing", "")
    }).observe(document.body, { childList: true, subtree: true })
    document
      .querySelectorAll('[data-slot="vertical-tabs-sidebar"] [data-component="activity-ring"]')
      .forEach((element) => element.setAttribute("data-test-before-switch", ""))
  })

  await sidebar.locator(`[data-titlebar-tab-link][href="${sessionHref(b.id)}"]`).click()
  await expectSessionTitle(page, b.title)
  await expect(page.locator('[data-component="session-activity-chips"]')).toHaveCount(1)
  await expect(capsule).toHaveText("1 subagent")
  await capsule.click()
  await expect(page.locator('[data-slot="session-activity-panel"]')).toContainText(children[1]!.title)

  await expect(indicators.and(page.locator("[data-test-before-switch]"))).toHaveCount(2)
  await expect(page.locator("html")).not.toHaveAttribute("data-test-capsule-missing")
  await expect(page.locator("html")).not.toHaveAttribute("data-test-capsule-animated")
})

test("selecting a tab with waiting work waits for its transcript instead of showing only the inbox", async ({
  page,
  viewport,
}) => {
  test.skip(isNarrowViewport(viewport), "Starts from the busy marker on an inactive tab in the desktop strip")

  await openSession(page, {
    name: "TabInboxTranscript",
    sessions: [a, b],
    pageMessages: (id) => ({
      items:
        id === b.id ? [{ id: "msg_tab_b_history", type: "user", text: "Earlier prompt", time: { created: 1 } }] : [],
    }),
    inbox: [
      {
        id: "inb_tab_b_steer",
        sessionID: b.id,
        time: { created: 2 },
        type: "user",
        payload: { text: "Pending steer" },
        delivery: "steer",
      },
    ],
  })
  const tabB = page.locator(`[data-titlebar-tab-slot]:has(a[href="${sessionHref(b.id)}"])`)
  // The inactive tab read its inbox, which materializes the pending steer as a transcript row.
  await expect(tabB.locator('[data-component="activity-ring"]')).toBeVisible()

  const transcript = await holdRoute(page, (url) => url.pathname === `/api/session/${b.id}/message`)
  await page.locator(`[data-titlebar-tab-link][href="${sessionHref(b.id)}"]`).click()
  await transcript.arrived
  await expect(page.locator("[data-timeline-virtual-content]")).toHaveCount(0)

  transcript.release()
  await expect(page.locator('[data-timeline-row="UserMessage"][data-message-id="msg_tab_b_history"]')).toContainText(
    "Earlier prompt",
  )
  await expect(page.locator('[data-timeline-row="UserMessage"][data-message-id="inb_tab_b_steer"]')).toContainText(
    "Pending steer",
  )
})

test("inactive tabs load attention and inbox, but read the transcript only on selection", async ({
  page,
  viewport,
}) => {
  test.skip(isNarrowViewport(viewport), "Checks hover and selection of tabs in the permanent desktop strip")

  const reads: string[] = []
  const mutations: string[] = []
  const errors: string[] = []
  page.on("pageerror", (error) => errors.push(error.message))
  page.on("response", (response) => {
    if (new URL(response.url()).pathname.startsWith("/api/") && !response.ok())
      errors.push(`HTTP ${response.status()}: ${response.url()}`)
  })
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname

    if (!path.startsWith("/api/")) return

    if (request.method() === "GET") reads.push(path)

    if (request.method() === "DELETE" || /\/(interrupt|prompt)$/.test(path)) mutations.push(path)
  })
  const state = { text: "Original fixture answer" }
  await mockStressTimeline(page, {
    onRpc: idleLoginomHeaderRpc,
    sessionStatus: { [fixture.childID]: { type: "running" } },
    pageMessages: (id) => ({
      items: [
        { id: `msg_${id}_user`, type: "user", text: "Review the renderer change", time: { created: 1 } },
        {
          id: `msg_${id}_assistant`,
          type: "assistant",
          agent: "build",
          model: { id: "claude-opus-4-6", providerID: "opencode" },
          content: [{ type: "text", text: state.text }],
          time: { created: 2, completed: 3 },
        },
      ],
    }),
  })
  await seed(page, {
    tabs: [fixture.sourceID, fixture.targetID, fixture.childID],
  })

  const attention = Promise.all([
    ...["permission", "form", "inbox"].map((kind) =>
      page.waitForResponse(
        (response) => new URL(response.url()).pathname === `/api/session/${fixture.childID}/${kind}`,
      ),
    ),
    page.waitForResponse((response) => new URL(response.url()).pathname === `/api/session/${fixture.targetID}/inbox`),
  ])

  await page.clock.install()
  await page.goto(sessionHref(fixture.sourceID))
  await expectSessionTitle(page, fixture.expected.sourceTitle)
  await expect(page.locator(`[data-timeline-part-id="msg_${fixture.sourceID}_assistant:text:0"]`)).toContainText(
    state.text,
  )
  await attention
  expect(reads.filter((path) => path === `/api/session/${fixture.targetID}/permission`)).toEqual([])
  expect(reads.filter((path) => path === `/api/session/${fixture.targetID}/form`)).toEqual([])

  const child = page.locator(`[data-titlebar-tab-slot]:has(a[href="${sessionHref(fixture.childID)}"])`)
  const closeChild = child.getByRole("button", { name: "Close tab", exact: true })
  await holdClock(page)
  await closeChild.hover()
  // A full dwell over the close button must leave the child's transcript unread.
  await page.clock.runFor(150)
  await page.clock.resume()
  await closeChild.click()
  await expect(child).toHaveCount(0)
  await expectPath(page, sessionHref(fixture.sourceID))

  state.text = "Latest fixture answer after tab restoration"
  await page.locator(`[data-slot="titlebar-tabs"] a[href="${sessionHref(fixture.targetID)}"]`).click()
  await expectSessionTitle(page, fixture.expected.targetTitle)
  await expect(page.locator(`[data-timeline-part-id="msg_${fixture.targetID}_assistant:text:0"]`)).toContainText(
    state.text,
  )

  // Every tab reads its inbox once, since waiting work keeps a tab busy; selection reuses that read.
  for (const id of [fixture.sourceID, fixture.targetID, fixture.childID])
    expect(reads.filter((path) => path === `/api/session/${id}/inbox`)).toHaveLength(1)

  for (const id of [fixture.sourceID, fixture.targetID])
    expect(reads.filter((path) => path === `/api/session/${id}/message`)).toHaveLength(1)

  expect(reads.filter((path) => path === `/api/session/${fixture.childID}/message`)).toEqual([])
  expect(mutations).toEqual([])
  expect(errors).toEqual([])
})

test("five loaded workspace tabs stay rendered and reactive through repeated switches", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })

  const sessions = Array.from({ length: 5 }, (_, index) => ({
    ...fixture.sessions[0]!,
    id: `ses_workspace_cycle_${index}`,
    directory: `${fixture.directory}/worktree-${index}`,
    title: `Workspace session ${index}`,
  }))

  const mock = await mockStressTimeline(page, {
    sessions,
    pageMessages: (id) => ({
      items: [
        { id: `msg_user_${id}`, type: "user", text: `Prompt for ${id}`, time: { created: 1 } },
        {
          id: `msg_assistant_${id}`,
          type: "assistant",
          agent: "build",
          model: { id: "claude-opus-4-6", providerID: "opencode" },
          time: { created: 2, completed: 3 },
          content: [{ type: "text", text: `Answer for ${id}` }],
        },
      ] satisfies SessionMessageInfo[],
    }),
  })

  // Each worktree session resolves to its own location in the shared project (the mock echoes the requested one).
  await seed(page, {
    tabs: sessions.map((item) => item.id),
  })
  await page.goto(sessionHref(sessions[0]!.id))
  await expect(page.getByText(`Answer for ${sessions[0]!.id}`, { exact: true })).toBeVisible()

  for (const item of [...sessions.slice(1), ...sessions, ...sessions.toReversed()]) {
    await page.locator(`[data-titlebar-tab-link][href="${sessionHref(item.id)}"]`).click()
    await expect(page.locator(`[data-timeline-part-id="msg_assistant_${item.id}:text:0"]`)).toBeVisible()
    await expect(page.locator("[data-timeline-virtual-content]")).toHaveCSS("visibility", "visible")
  }

  // A completed answer ignores late fragments, so the live update is the next step of the active session.
  const active = sessions[0]!
  const assistantMessageID = `msg_assistant_live_${active.id}`

  const event = (seq: number) => ({
    id: `evt_workspace_cycle_${seq}`,
    created: 3 + seq,
    location: { directory: active.directory },
    durable: { aggregateID: active.id, seq, version: 1 as const },
  })

  await mock.push([
    {
      ...event(1),
      type: "session.step.started",
      data: {
        sessionID: active.id,
        assistantMessageID,
        agent: "build",
        model: { id: "claude-opus-4-6", providerID: "opencode" },
        started: 4,
      },
    },
    { ...event(2), type: "session.text.started", data: { sessionID: active.id, assistantMessageID, ordinal: 0 } },
    {
      ...event(3),
      type: "session.text.ended",
      data: { sessionID: active.id, assistantMessageID, ordinal: 0, text: "Still receiving updates" },
    },
  ] satisfies OpenCodeEvent[])
  await expect(
    page
      .locator(`[data-timeline-part-id="${assistantMessageID}:text:0"]`)
      .getByText("Still receiving updates", { exact: true }),
  ).toBeVisible()
})

test("each session tab shows its own file tab after a switch to a session in another folder", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const directory = "C:/OpenCode/FolderSwitch"
  const alpha = { id: "ses_folderswitch_alpha", title: "Folder switch alpha" }
  const beta = { id: "ses_folderswitch_beta", title: "Folder switch beta" }
  const other = { id: "ses_folderswitch_other", title: "Folder switch other", directory: "C:/OpenCode/FolderOther" }
  await openSession(page, {
    name: "FolderSwitch",
    sessions: [alpha, beta, other],
    fileList: (path) => (path ? [] : ["greet.ts", "guide.md", "notes.txt"].map((file) => fileNode(directory, file))),
    fileContent: (path) => ({ type: "text", content: `contents:${path}` }),
    seed: { panes: Object.fromEntries([alpha, beta, other].map((item) => [item.id, { review: true }])) },
  })
  const panel = page.locator("#review-panel")

  const shows = async (file: string) => {
    await expect(panel.getByRole("tab", { name: file, exact: true })).toHaveAttribute("aria-selected", "true")
    await expect(panel.getByText(`contents:${file}`, { exact: true })).toBeVisible()
  }

  const visit = async (target: { id: string; title: string }) => {
    await page.locator(`[data-titlebar-tab-link][href="${sessionHref(target.id)}"]`).click()
    await expectSessionTitle(page, target.title)
  }

  const open = async (file: string) => {
    await openFileLauncher(panel)
    await panel.getByRole("treeitem", { name: file, exact: true }).click()
    await shows(file)
  }

  await open("greet.ts")
  await visit(other)
  await open("notes.txt")
  await visit(beta)
  await open("guide.md")

  // The session screen stays mounted while the route moves between folders, and each tab reads its own folder.
  for (const [target, file] of [
    [alpha, "greet.ts"],
    [other, "notes.txt"],
    [beta, "guide.md"],
    [other, "notes.txt"],
    [alpha, "greet.ts"],
  ] as const) {
    await visit(target)
    await shows(file)
  }
})

test("tab shortcuts cycle side-panel tabs when the side panel is focused with multiple tabs", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const directory = "C:/OpenCode/SidePanelTabs"
  const alpha = { id: "ses_side_tabs_alpha", title: "Side tabs alpha" }
  const beta = { id: "ses_side_tabs_beta", title: "Side tabs beta" }
  await openSession(page, {
    name: "SidePanelTabs",
    sessions: [alpha, beta],
    fileList: (path) => (path ? [] : ["README.md"].map((file) => fileNode(directory, file))),
    fileContent: (path) => ({ type: "text", content: `contents:${path}` }),
    seed: {
      panes: { [alpha.id]: { review: true }, [beta.id]: { review: true } },
      storage: reviewTabs(directory, alpha.id),
    },
  })

  const panel = page.locator("#review-panel")
  const reviewTab = panel.getByRole("tab", { name: "Review", exact: true })
  const fileTab = panel.getByRole("tab", { name: "README.md", exact: true })
  const composer = page.getByRole("textbox", { name: "Prompt", exact: true })

  await openFileLauncher(panel)
  await panel.getByRole("treeitem", { name: "README.md", exact: true }).click()
  await expect(fileTab).toHaveAttribute("aria-selected", "true")
  await expect(panel.getByText("contents:README.md", { exact: true })).toBeVisible()

  // Focus outside the side panel still cycles session tabs even when multiple side-panel tabs are open.
  await composer.click()
  await page.keyboard.press("Control+Tab")
  await expectPath(page, sessionHref(beta.id))
  await page.keyboard.press("ControlOrMeta+Alt+ArrowLeft")
  await expectPath(page, sessionHref(alpha.id))
  await expect(fileTab).toHaveAttribute("aria-selected", "true")

  // Focus inside the side panel cycles the drawn side-panel tabs and keeps focus inside the side panel.
  await panel.getByText("contents:README.md", { exact: true }).click()
  await page.keyboard.press("Control+Tab")
  await expect(reviewTab).toHaveAttribute("aria-selected", "true")
  await expectPath(page, sessionHref(alpha.id))

  await page.keyboard.press("Control+Tab")
  await expect(fileTab).toHaveAttribute("aria-selected", "true")
  await expectPath(page, sessionHref(alpha.id))

  await page.keyboard.press("Control+Shift+Tab")
  await expect(reviewTab).toHaveAttribute("aria-selected", "true")
  await expectPath(page, sessionHref(alpha.id))

  await page.keyboard.press("ControlOrMeta+Alt+ArrowRight")
  await expect(fileTab).toHaveAttribute("aria-selected", "true")
  await expectPath(page, sessionHref(alpha.id))

  await page.keyboard.press("ControlOrMeta+Alt+ArrowLeft")
  await expect(reviewTab).toHaveAttribute("aria-selected", "true")
  await expectPath(page, sessionHref(alpha.id))

  // Once only one side-panel tab remains, the shortcut returns to cycling session tabs.
  await page.keyboard.press("Control+Tab")
  await expect(fileTab).toHaveAttribute("aria-selected", "true")
  await page.keyboard.press("ControlOrMeta+w")
  await expect(fileTab).toHaveCount(0)
  await expect(reviewTab).toHaveAttribute("aria-selected", "true")
  await reviewTab.click()
  await page.keyboard.press("Control+Tab")
  await expectPath(page, sessionHref(beta.id))
})

test("⌘W past the side panel's last tab keeps the session tab", async ({ page }) => {
  await page.clock.install()
  const sessions = await emptySidePanel(page, () => holdClock(page))
  await page.keyboard.press("ControlOrMeta+w")
  await page.clock.resume()

  // From the composer ⌘W closes the session tab, so only a swallowed press above leaves Beta to land on.
  await page.getByRole("textbox", { name: "Prompt", exact: true }).click()
  await page.keyboard.press("ControlOrMeta+w")
  await expectPath(page, sessionHref(sessions.beta.id))
  await expect(sessions.alphaTab).toHaveCount(0)
})

test("⌘W past the side panel's last tab closes the session tab once ⌘W has rested", async ({ page }) => {
  await page.clock.install()
  const sessions = await emptySidePanel(page, () => holdClock(page))

  // Each ⌘W within the rest is swallowed and restarts it, so the third lands 800ms after the panel closed.
  await page.keyboard.press("ControlOrMeta+w")
  await page.clock.runFor(400)
  await page.keyboard.press("ControlOrMeta+w")
  await page.clock.runFor(400)
  await page.keyboard.press("ControlOrMeta+w")
  await expect(sessions.alphaTab).toHaveCount(1)

  await page.clock.runFor(600)
  await page.clock.resume()
  await page.keyboard.press("ControlOrMeta+w")
  await expectPath(page, sessionHref(sessions.beta.id))
  await expect(sessions.alphaTab).toHaveCount(0)
})

test("⌘⇧T brings back a side tab and opens the side panel it closed with", async ({ page }) => {
  await emptySidePanel(page)
  const panel = page.locator("#review-panel")

  await page.getByRole("textbox", { name: "Prompt", exact: true }).click()
  await page.keyboard.press("ControlOrMeta+Shift+t")
  await expect(panel).toHaveAttribute("aria-hidden", "false")
  await expect(panel.getByRole("tab", { selected: true })).toHaveCount(1)
})

test("⌘W past the side panel's last tab keeps the session tab when focus leaves the panel just after", async ({
  page,
}) => {
  // Stands in for a panel that hands focus back after its close rather than during it.
  await page.addInitScript(() => {
    const observer = new MutationObserver((records) => {
      const hidden = records.some(
        (record) =>
          record.target instanceof Element &&
          record.target.id === "review-panel" &&
          record.target.getAttribute("aria-hidden") === "true",
      )

      if (!hidden) return
      observer.disconnect()
      document.querySelector<HTMLElement>('[data-component="composer-editor"]')?.focus()
    })

    observer.observe(document, { subtree: true, attributes: true, attributeFilter: ["aria-hidden"] })
  })

  await page.clock.install()
  const sessions = await emptySidePanel(page, () => holdClock(page))
  const composer = page.getByRole("textbox", { name: "Prompt", exact: true })
  await expect(composer).toBeFocused()
  await page.keyboard.press("ControlOrMeta+w")
  await page.clock.resume()

  // Only a swallowed press above leaves Beta for this one to land on.
  await composer.click()
  await page.keyboard.press("ControlOrMeta+w")
  await expectPath(page, sessionHref(sessions.beta.id))
  await expect(sessions.alphaTab).toHaveCount(0)
})

test("⌘W closes the session tab again once the window loses focus after the side panel empties", async ({ page }) => {
  const sessions = await emptySidePanel(page)
  // ⌘Tab away and back sends no click or key the page sees.
  await page.evaluate(() => window.dispatchEvent(new Event("blur")))
  await page.keyboard.press("ControlOrMeta+w")
  await expectPath(page, sessionHref(sessions.beta.id))
  await expect(sessions.alphaTab).toHaveCount(0)
})

test("⌘W in the side panel closes its last New tab with the panel, and only then the session tab", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.clock.install()
  const alpha = { id: "ses_side_new_alpha", title: "Side new alpha" }
  const beta = { id: "ses_side_new_beta", title: "Side new beta" }
  await openSession(page, { name: "SideCloseNewTab", sessions: [alpha, beta] })

  const panel = page.locator("#review-panel")
  const toggle = page.getByRole("button", { name: "Toggle review", exact: true })
  const newTab = panel.getByRole("tab", { name: "New tab", exact: true })
  const composer = page.getByRole("textbox", { name: "Prompt", exact: true })
  const alphaTab = page.locator(`[data-titlebar-tab-slot]:has(a[href="${sessionHref(alpha.id)}"])`)

  await composer.click()
  await page.keyboard.press("ControlOrMeta+Shift+R")
  await expect(newTab).toHaveAttribute("aria-selected", "true")
  await expect.poll(() => panel.evaluate((element) => element.contains(document.activeElement))).toBe(true)
  // A launcher row in the New tab view holds focus as ⌘W removes it.
  await panel.getByRole("button", { name: /^Open file/ }).focus()

  // The New tab was the panel's last tab, so closing it closes the panel too, and focus goes back.
  await holdClock(page)
  await page.keyboard.press("ControlOrMeta+w")
  await expect(newTab).toHaveCount(0)
  await expect(toggle).toHaveAttribute("aria-expanded", "false")
  await expect(composer).toBeFocused()

  // One press too many closes nothing rather than the session.
  await page.keyboard.press("ControlOrMeta+w")
  await expect(alphaTab).toHaveCount(1)
  await page.clock.resume()
  await expectPath(page, sessionHref(alpha.id))

  // With no panel open, ⌘W from the composer closes the session tab.
  await composer.click()
  await page.keyboard.press("ControlOrMeta+w")
  await expectPath(page, sessionHref(beta.id))
  await expect(alphaTab).toHaveCount(0)
})

// Windows has no native menu bar: the titlebar menu owns Paste, which only the desktop edit action can perform.
test("the Windows titlebar menu pastes through the desktop edit action", async ({ page }) => {
  await mockWorkspace(page, { name: "WindowsMenu", sessions: [] })
  await page.goto(`/e2e/utils/windows-menu.html?${new URLSearchParams({ server: SERVER })}`)
  await page.getByRole("button", { name: "Loginom AI Agent menu", exact: true }).click()
  await expect(page.getByRole("group", { name: "Loginom AI Agent", exact: true })).toBeVisible()
  await page.getByRole("menuitem", { name: "Edit", exact: true }).click()
  const paste = page.getByRole("menuitem", { name: /^Paste/ })
  await expect(paste).toHaveText("PasteCtrl+V")
  await paste.click()
  await expect(page.getByRole("status", { name: "Desktop menu actions" })).toHaveText("edit.paste")
})

test("the Windows menu shares the vertical sidebar's icon lane", async ({ page, viewport }) => {
  test.skip(isNarrowViewport(viewport), "Checks icon alignment in the vertical desktop sidebar")

  await mockWorkspace(page, {
    name: "WindowsMenu",
    sessions: [],
    seed: { settings: { appearance: { tabLayout: "vertical" } } },
  })
  await page.goto(`/e2e/utils/windows-menu.html?${new URLSearchParams({ server: SERVER })}`)

  const menu = page.getByRole("button", { name: "Loginom AI Agent menu", exact: true }).locator("svg")

  const home = page.locator('[data-action="vertical-tabs-home"] svg')
  await expect(home).toBeVisible()
  await expect.poll(async () => [(await menu.boundingBox())?.x, (await home.boundingBox())?.x]).toEqual([19, 19])
})

for (const row of [
  { name: "left tabs", width: 1280, settings: { appearance: { tabLayout: "vertical" } }, position: { x: 20, y: 25 } },
  { name: "top tabs", width: 1280, settings: { appearance: { tabLayout: "horizontal" } }, position: { x: 14, y: 15 } },
  {
    name: "a bottom titlebar",
    width: 700,
    settings: { general: { mobileTitlebarPosition: "bottom" } },
    position: { x: 14, y: 14 },
  },
]) {
  test(`macOS traffic lights center on the header line with ${row.name}`, async ({ page }) => {
    await page.setViewportSize({ width: row.width, height: 720 })
    await mockWorkspace(page, { name: "TrafficLights", sessions: [], seed: { settings: row.settings } })
    await page.goto(`/e2e/utils/windows-menu.html?${new URLSearchParams({ server: SERVER, os: "macos" })}`)
    await expect(page.getByRole("status", { name: "Traffic lights" })).toHaveText(JSON.stringify(row.position))
  })
}

// Server A is the default origin; B is a remote that answers only for its own directories.
async function twoServers(
  page: Page,
  input: {
    a: ReturnType<typeof session>[]
    b: ReturnType<typeof session>[]
    running?: string
  },
) {
  const config = (sessions: ReturnType<typeof session>[], id: string) => {
    const directory = String(sessions[0]!.directory)

    return {
      directory,
      project: project({ id, directory }),
      provider: NO_PROVIDER,
      sessions,
      pageMessages: () => ({ items: [] }),
      strictDirectory: true,
    }
  }

  await mockServers(page, {
    [SERVER]: config(input.a, "proj_server_a"),
    [REMOTE_SERVER]: {
      ...config(input.b, "proj_server_b"),
      sessionStatus: input.running ? { [input.running]: { type: "running" } } : {},
    },
  })
  await seed(page, {
    servers: [REMOTE_SERVER],
    tabs: [input.a[0]!.id, { session: input.b[0]!.id, server: REMOTE_SERVER }],
  })
}

test("loads a tab's transcript while the pointer rests on it, and not when it passes over", async ({
  page,
  viewport,
}) => {
  test.skip(isNarrowViewport(viewport), "Checks hover dwell on the permanent desktop tab strip")

  const requested: string[] = []
  page.on("request", (request) => {
    const id = new URL(request.url()).pathname.match(/^\/api\/session\/([^/]+)\/message$/)?.[1]

    if (id && request.method() === "GET") requested.push(id)
  })

  await mockWorkspace(page, {
    name: "HoverPrefetch",
    sessions: [a, b, c],
    pageMessages: pageMessagesFrom(
      Object.fromEntries(
        [a, b, c].map((item): [string, SessionMessageInfo[]] => [
          item.id,
          [{ id: `msg_${item.id}`, type: "user", time: { created: 1700000000000 }, text: item.title }],
        ]),
      ),
    ),
    seed: { settings: { appearance: { tabLayout: "vertical" } } },
  })
  await page.clock.install()
  await page.goto(sessionHref(a.id))
  await expectSessionTitle(page, a.title)
  const tab = (id: string) => page.locator(`[data-slot="vertical-tabs"] a[href="${sessionHref(id, SERVER)}"]`)
  const message = (id: string) => page.locator(`[data-timeline-virtual-content] [data-message-id="msg_${id}"]`)
  await expect(message(a.id)).toBeVisible()

  // Pause the browser clock so delays between Playwright actions cannot turn a pass into a dwell.
  await page.clock.pauseAt(await page.evaluate(() => Date.now() + 10_000))
  await tab(c.id).hover()
  await page.clock.runFor(50)
  await tab(b.id).hover()
  await page.clock.runFor(100)
  await expect.poll(() => requested.includes(b.id)).toBe(true)
  // An uncancelled dwell on C would have expired before the one on B.
  expect(requested).not.toContain(c.id)

  await page.clock.resume()
  await tab(b.id).click()
  await expect(message(b.id)).toBeVisible()
  expect(requested.filter((id) => id === b.id)).toHaveLength(1)
})

test("⌘W in a focused Context tab closes it, then the panel, and keeps the session tab", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const alpha = { id: "ses_side_context_alpha", title: "Side context alpha" }
  const beta = { id: "ses_side_context_beta", title: "Side context beta" }
  await openSession(page, { name: "SideCloseContext", sessions: [alpha, beta] })

  const panel = page.locator("#review-panel")
  const toggle = page.getByRole("button", { name: "Toggle review", exact: true })
  const context = panel.getByRole("tab", { name: "Context", exact: true })
  const alphaTab = page.locator(`[data-titlebar-tab-slot]:has(a[href="${sessionHref(alpha.id)}"])`)

  await page.getByRole("button", { name: "Toggle session context" }).click()
  await expect(context).toHaveAttribute("aria-selected", "true")
  await panel.click({ position: { x: 100, y: 300 } })
  await page.keyboard.press("ControlOrMeta+w")
  await expect(context).toHaveCount(0)
  await expect(toggle).toHaveAttribute("aria-expanded", "false")
  await expect(alphaTab).toHaveCount(1)
  await expectPath(page, sessionHref(alpha.id))
})

test("with the side panel open, ⌘W closes its tabs from anywhere, ⌥⌘W the session tab, and ⌘⇧T undoes them newest first", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const directory = "C:/OpenCode/SideCloseAnywhere"
  const alpha = { id: "ses_side_anywhere_alpha", title: "Side anywhere alpha" }
  const beta = { id: "ses_side_anywhere_beta", title: "Side anywhere beta" }
  await openSession(page, {
    name: "SideCloseAnywhere",
    sessions: [alpha, beta],
    fileList: (path) => (path ? [] : ["README.md"].map((file) => fileNode(directory, file))),
    fileContent: (path) => ({ type: "text", content: `contents:${path}` }),
    seed: {
      panes: { [alpha.id]: { review: true }, [beta.id]: { review: true } },
      storage: reviewTabs(directory, alpha.id),
    },
  })

  const panel = page.locator("#review-panel")
  const fileTab = panel.getByRole("tab", { name: "README.md", exact: true })
  const composer = page.getByRole("textbox", { name: "Prompt", exact: true })
  const sessionTab = (id: string) => page.locator(`[data-titlebar-tab-slot]:has(a[href="${sessionHref(id)}"])`)

  // ⌥⌘W closes Beta's session tab although its side panel holds a tab that ⌘W would close.
  await sessionTab(beta.id).locator("a").click()
  await expectPath(page, sessionHref(beta.id))
  await expect(panel.getByRole("tab", { name: "New tab", exact: true })).toHaveAttribute("aria-selected", "true")
  await composer.click()
  await page.keyboard.press("ControlOrMeta+Alt+w")
  await expect(sessionTab(beta.id)).toHaveCount(0)
  await expectPath(page, sessionHref(alpha.id))

  await openFileLauncher(panel)
  await panel.getByRole("treeitem", { name: "README.md", exact: true }).click()
  await expect(fileTab).toHaveAttribute("aria-selected", "true")

  // From the composer, ⌘W closes the side tab, not the session tab.
  await composer.click()
  await page.keyboard.press("ControlOrMeta+w")
  await expect(fileTab).toHaveCount(0)
  await expect(sessionTab(alpha.id)).toHaveCount(1)
  await expectPath(page, sessionHref(alpha.id))

  // The side tab closed after Beta, so it comes back first, then Beta.
  await page.keyboard.press("ControlOrMeta+Shift+t")
  await expect(fileTab).toHaveAttribute("aria-selected", "true")
  await expect(sessionTab(beta.id)).toHaveCount(0)
  await page.keyboard.press("ControlOrMeta+Shift+t")
  await expect(sessionTab(beta.id)).toHaveCount(1)
  await expectPath(page, sessionHref(beta.id))
})

// Pause the installed clock after the UI is ready so the runner's timing cannot affect the gesture under test.
const holdClock = (page: Page) => page.evaluate(() => Date.now()).then((now) => page.clock.pauseAt(now + 1_000))

// Closes Alpha's side tabs with ⌘W until the side panel empties and collapses, as an overshooting hand would.
async function emptySidePanel(page: Page, beforeLastClose?: () => Promise<void>) {
  await page.setViewportSize({ width: 1440, height: 900 })
  const directory = "C:/OpenCode/SideCloseOvershoot"
  const alpha = { id: "ses_side_close_alpha", title: "Side close alpha" }
  const beta = { id: "ses_side_close_beta", title: "Side close beta" }
  await openSession(page, {
    name: "SideCloseOvershoot",
    sessions: [alpha, beta],
    fileList: (path) => (path ? [] : ["README.md"].map((file) => fileNode(directory, file))),
    fileContent: (path) => ({ type: "text", content: `contents:${path}` }),
    seed: {
      panes: { [alpha.id]: { review: true }, [beta.id]: { review: true } },
      storage: reviewTabs(directory, alpha.id),
    },
  })

  const panel = page.locator("#review-panel")
  const reviewTab = panel.getByRole("tab", { name: "Review", exact: true })
  const fileTab = panel.getByRole("tab", { name: "README.md", exact: true })

  await openFileLauncher(panel)
  await panel.getByRole("treeitem", { name: "README.md", exact: true }).click()
  await expect(fileTab).toHaveAttribute("aria-selected", "true")
  await panel.getByText("contents:README.md", { exact: true }).click()
  await page.keyboard.press("ControlOrMeta+w")
  await expect(fileTab).toHaveCount(0)
  await expect(reviewTab).toHaveAttribute("aria-selected", "true")
  await beforeLastClose?.()
  await page.keyboard.press("ControlOrMeta+w")
  await expect(panel).toHaveAttribute("aria-hidden", "true")

  return { beta, alphaTab: page.locator(`[data-titlebar-tab-slot]:has(a[href="${sessionHref(alpha.id)}"])`) }
}

test("opening a session from the inbox keeps the list's scroll position and rows", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 480 })

  const sessions = Array.from({ length: 24 }, (_, index) => ({
    id: `ses_inbox_${String(index).padStart(2, "0")}`,
    title: `Inbox session ${index}`,
    directory: index === 14 ? "C:/OpenCode/Inbox/worktrees/unopened" : "C:/OpenCode/Inbox",
    time: { created: T0, updated: T0 + 100 - index, idle: T0 + index, viewed: T0 + 100 },
  }))

  await mockWorkspace(page, {
    name: "Inbox",
    sessions,
    vcs: { current: "dev", default: "dev" },
    seed: {
      settings: { appearance: { tabLayout: "inbox" } },
      tabs: [],
      storage: { "opencode.global.dat:sidebar.inbox": { workingExpanded: true } },
    },
  })
  await page.goto("/")

  const list = page.locator('[data-slot="sidebar-inbox-scroll"]')
  const items = list.locator('[data-slot="sidebar-inbox-item"]')
  const target = items.filter({ hasText: "Inbox session 14" })
  await expect(items).toHaveCount(10)
  await expect(items).toContainText(Array.from({ length: 10 }, (_, index) => `Inbox session ${23 - index}`))
  await expect(list.getByText("Recent", { exact: true })).toBeVisible()
  await list.evaluate((element) => element.scrollTo(0, element.scrollHeight))
  await expect(target).toBeInViewport({ ratio: 1 })
  // Git metadata must load for an unopened worktree, not only after selecting its session.
  await target.locator('[data-component="tooltip-v2-trigger"]:has(use[href="#opencode-v2-icon-branch"])').hover()
  await expect(page.getByRole("tooltip")).toHaveText("dev")
  const offset = await list.evaluate((element) => element.scrollTop)
  expect(offset).toBeGreaterThan(0)
  const row = await target.elementHandle()

  await target.click()
  await expectPath(page, sessionHref("ses_inbox_14"))
  await expect(target).toHaveAttribute("data-state", "active")
  // Opening a session loads it into the client, which updates every section.
  await expect(page.locator('[data-component="composer-editor"]')).toBeEditable()
  expect(await target.evaluate((element, before) => element === before, row)).toBe(true)
  expect(await list.evaluate((element) => element.scrollTop)).toBe(offset)
})

test("renaming an inbox card updates the same session on Home", async ({ page, viewport }) => {
  test.skip(isNarrowViewport(viewport), "Edits a card in the desktop inbox sidebar")

  await mockWorkspace(page, {
    name: "RenameInbox",
    sessions: [
      { id: "ses_rename_inbox", title: "Original inbox title" },
      { id: "ses_rename_kept", title: "Unchanged title" },
    ],
    seed: { settings: { appearance: { tabLayout: "inbox" } }, tabs: [] },
  })
  await page.goto("/")
  const inbox = page.locator('[data-slot="sidebar-inbox"]')

  const home = page.locator('[data-component="home-session-row-container"][data-session-id="ses_rename_inbox"]')

  await expect(home).toContainText("Original inbox title")
  await inbox
    .locator('[data-slot="sidebar-inbox-item"]')
    .filter({ hasText: "Original inbox title" })
    .click({ button: "right" })
  await page.getByRole("menuitem", { name: "Rename", exact: true }).click()
  const dialog = page.getByRole("dialog")

  await dialog.getByRole("textbox").fill("Renamed inbox title")
  await dialog.getByRole("button", { name: "Save", exact: true }).click()
  await expect(dialog).toBeHidden()
  await expect(
    inbox.locator('[data-slot="sidebar-inbox-item"]').filter({ hasText: "Renamed inbox title" }),
  ).toHaveCount(1)
  await expect(inbox.getByText("Original inbox title", { exact: true })).toHaveCount(0)
  await expect(inbox.getByText("Unchanged title", { exact: true })).toBeVisible()
  await expect(home).toContainText("Renamed inbox title")
})

test("the inbox Archived dialog searches only archived sessions and restores the selected session", async ({
  page,
  viewport,
}) => {
  test.skip(isNarrowViewport(viewport), "Opens the Archived section of the desktop inbox sidebar")

  await page.clock.install({ time: T0 + 41 * 60_000 })
  await mockWorkspace(page, {
    name: "ArchivedInbox",
    sessions: [
      { id: "ses_archive_active", title: "Active inbox session", time: { created: T0, updated: T0, idle: T0 } },
      ...["First archived session", "Second archived session"].map((title, index) => ({
        id: `ses_archive_${index}`,
        title,
        time: { created: T0 - 100, updated: T0 + index, idle: index ? T0 - 100 : T0, archived: T0 + 10 },
      })),
    ],
    seed: {
      settings: { appearance: { tabLayout: "inbox" } },
      tabs: [],
      storage: { "opencode.global.dat:sidebar.inbox": { workingExpanded: true } },
    },
  })
  await page.goto("/")

  const inbox = page.locator('[data-slot="sidebar-inbox"]')

  const archived = inbox.getByRole("button", { name: "Archived", exact: true })

  const rows = inbox.locator('[data-slot="sidebar-inbox-item"]')

  await expect(rows).toHaveCount(1)
  await expect(rows).toContainText("Active inbox session")
  await expect(archived).toBeVisible()
  await archived.focus()
  await archived.press("Enter")

  const dialog = page.getByRole("dialog")

  const search = dialog.getByRole("combobox")

  await expect(search).toBeFocused()
  await expect(search).toHaveAttribute("placeholder", "Search sessions")
  await expect(dialog.getByText("Archived sessions", { exact: true })).toBeVisible()
  await expect(dialog.getByRole("option")).toHaveCount(2)
  await expect(dialog.getByRole("option", { name: /First archived session/ })).toBeVisible()
  await expect(dialog.getByRole("option", { name: /Second archived session/ })).toBeVisible()
  await search.fill("Active inbox session")
  await expect(dialog.getByText("No results found", { exact: true })).toBeVisible()
  await search.fill("First archived")
  await expect(dialog.getByRole("option")).toHaveCount(1)
  const option = dialog.getByRole("option", { name: /First archived session/ })
  await expect(option).toHaveAttribute("aria-selected", "true")

  // A second Enter while the restore is in flight restores and opens the session once.
  const restore = await holdRoute(page, /\/api\/session\/ses_archive_0(\?|$)/, { method: "PATCH" })
  await search.press("Enter")
  await restore.arrived
  await expect(option).toHaveAttribute("aria-busy", "true")
  await expect(option.getByRole("img", { name: "Loading", exact: true })).toBeVisible()
  await search.press("Enter")
  await expect(dialog).toBeVisible()
  restore.release()
  await expect(dialog).toHaveCount(0)
  expect(restore.requests).toHaveLength(1)
  await expectPath(page, sessionHref("ses_archive_0"))
  await expect(page.locator('[data-component="composer-editor"]')).toBeEditable()
  await expect(rows.filter({ hasText: "First archived session" })).toHaveAttribute("data-state", "active")
})

test("deleting from the inbox closes its dialog at once and a slow delete leaves the next dialog open", async ({
  page,
  viewport,
}) => {
  test.skip(isNarrowViewport(viewport), "Checks two actions in the desktop inbox sidebar")

  await mockWorkspace(page, {
    name: "DeleteInbox",
    sessions: [
      { id: "ses_delete_kept", title: "Kept inbox session", time: { created: T0, updated: T0, idle: T0, viewed: T0 } },
      {
        id: "ses_delete_target",
        title: "Deleted inbox session",
        time: { created: T0, updated: T0 + 1, idle: T0 + 1, viewed: T0 + 1 },
      },
    ],
    seed: { settings: { appearance: { tabLayout: "inbox" } }, tabs: [] },
  })
  const remove = await holdRoute(page, /\/api\/session\/ses_delete_target(\?|$)/, { method: "DELETE" })
  await page.goto("/")

  const rows = page.locator('[data-slot="sidebar-inbox"] [data-slot="sidebar-inbox-item"]')
  await expect(rows).toHaveCount(2)
  await rows.filter({ hasText: "Deleted inbox session" }).click({ button: "right" })
  await page.getByRole("menuitem", { name: "Delete…", exact: true }).click()

  const confirm = page.getByRole("dialog", { name: "Delete session" })
  await confirm.getByRole("button", { name: "Delete session", exact: true }).click()
  await remove.arrived
  await expect(confirm).toHaveCount(0)
  await expect(rows).toHaveCount(1)
  await expect(rows).toContainText("Kept inbox session")

  await page.getByRole("button", { name: "Search", exact: true }).click()
  const search = page.getByRole("dialog")
  await expect(search.getByRole("combobox")).toBeFocused()

  const removed = page.waitForResponse(
    (response) => response.request().method() === "DELETE" && response.url().includes("/api/session/ses_delete_target"),
  )

  remove.release()
  await removed
  await expect(search.getByRole("combobox")).toBeFocused()
  expect(remove.requests).toHaveLength(1)
})

test("opening a working session expands its shelf and still allows manual collapse", async ({ page, viewport }) => {
  test.skip(isNarrowViewport(viewport), "Checks the collapsible working section of the desktop inbox sidebar")

  await openSession(page, {
    name: "WorkingInbox",
    sessions: [{ id: "ses_working_selected", title: "Selected working session" }],
    sessionStatus: { ses_working_selected: { type: "running" } },
    seed: {
      settings: { appearance: { tabLayout: "inbox" } },
      storage: { "opencode.global.dat:sidebar.inbox": { workingExpanded: false } },
    },
  })

  const inbox = page.locator('[data-slot="sidebar-inbox"]')

  const shelf = inbox.locator('[data-slot="sidebar-inbox-working"]')

  const toggle = shelf.getByRole("button", { name: "Working", exact: true })

  const row = shelf.locator('[data-slot="sidebar-inbox-item"]')

  await expect(toggle).toHaveAttribute("aria-expanded", "true")
  await expect(row).toHaveAttribute("data-state", "active")
  await expect(toggle.locator('[data-component="text-shimmer"]')).toHaveCount(0)
  await toggle.click()
  await expect(toggle).toHaveAttribute("aria-expanded", "false")
  await expect(row).toHaveCount(0)
  await expect(toggle.locator('[data-component="text-shimmer"]')).toHaveAttribute("data-active", "true")
  await expectPath(page, sessionHref("ses_working_selected"))
  await expect(page.locator('[data-component="composer-editor"]')).toBeEditable()
  await toggle.press("Enter")
  await expect(toggle).toHaveAttribute("aria-expanded", "true")
  await expect(row).toHaveAttribute("data-state", "active")
  await expect(toggle.locator('[data-component="text-shimmer"]')).toHaveCount(0)
})

test("sessions opened from Home and Search get a temporary Current session row without duplicating Recent", async ({
  page,
  viewport,
}) => {
  test.skip(isNarrowViewport(viewport), "Checks the Current row in the desktop inbox sidebar")

  await mockWorkspace(page, {
    name: "CurrentInbox",
    sessions: [
      { id: "ses_current_home", title: "Older Home session", time: { created: T0, updated: T0, idle: T0, viewed: T0 } },
      {
        id: "ses_current_search",
        title: "Older Search session",
        time: { created: T0, updated: T0, idle: T0, viewed: T0 },
      },
      {
        id: "ses_current_recent",
        title: "Recent inbox session",
        time: { created: T0, updated: T0 + 2, idle: T0 + 2, viewed: T0 + 2 },
      },
      ...Array.from({ length: 9 }, (_, index) => ({
        id: `ses_current_extra_${index}`,
        title: `Other recent session ${index}`,
        time: { created: T0, updated: T0 + 3 + index, idle: T0 + 3 + index, viewed: T0 + 3 + index },
      })),
    ],
    seed: {
      settings: { appearance: { tabLayout: "inbox" } },
      tabs: [],
      storage: { "opencode.global.dat:sidebar.inbox": { workingExpanded: true } },
    },
  })
  await page.goto("/")

  const inbox = page.locator('[data-slot="sidebar-inbox"]')

  const rows = inbox.locator('[data-slot="sidebar-inbox-item"]')

  await expect(rows).toHaveCount(10)
  await page.locator('[data-component="home-session-row"]').filter({ hasText: "Older Home session" }).click()
  await expectPath(page, sessionHref("ses_current_home"))
  await expect(rows.filter({ hasText: "Older Home session" })).toHaveAttribute("data-state", "active")
  await expect(inbox.getByText("Current session", { exact: true })).toHaveCount(0)
  await expect(rows).toHaveCount(11)
  await rows.filter({ hasText: "Recent inbox session" }).click()
  await expectPath(page, sessionHref("ses_current_recent"))
  await expect(rows).toHaveCount(10)
  await expect(rows.filter({ hasText: "Recent inbox session" })).toHaveAttribute("data-state", "active")
  await page.getByRole("button", { name: "Search", exact: true }).click()

  const dialog = page.getByRole("dialog")

  const search = dialog.getByRole("combobox")

  await expect(search).toBeFocused()
  await search.fill("Older Search session")
  await expect(dialog.getByRole("option")).toHaveCount(1)
  await search.press("Enter")
  await expectPath(page, sessionHref("ses_current_search"))
  await expect(rows.filter({ hasText: "Older Search session" })).toHaveAttribute("data-state", "active")
  await expect(rows.filter({ hasText: "Older Home session" })).toHaveCount(0)
  await expect(rows).toHaveCount(11)
  await page.getByRole("button", { name: "Home", exact: true }).click()
  await expectPath(page, "/")
  await expect(rows).toHaveCount(10)
})

test("the inbox keeps every unread result separate from expandable Recent, including never-run sessions", async ({
  page,
  viewport,
}) => {
  test.skip(isNarrowViewport(viewport), "Checks the desktop inbox sidebar's sections and pagination")

  await mockWorkspace(page, {
    name: "InboxSections",
    sessions: [
      ...Array.from(
        { length: 12 },
        (_, index): MockSession => ({
          id: `ses_unread_${index}`,
          title: `Unread result ${index}`,
          outcome: index === 0 ? "failed" : "succeeded",
          time: { created: T0, updated: T0 + index, idle: T0 + index },
        }),
      ),
      ...Array.from({ length: 12 }, (_, index) => ({
        id: `ses_read_${index}`,
        title: index === 0 ? "Never-run session" : `Read session ${index}`,
        time: { created: T0, updated: T0 + 100 - index, idle: index ? T0 + 100 - index : undefined, viewed: T0 + 200 },
      })),
    ],
    seed: { settings: { appearance: { tabLayout: "inbox" } }, tabs: [] },
  })
  await page.goto("/")

  const inbox = page.locator('[data-slot="sidebar-inbox"]')

  const unread = inbox.getByRole("group", { name: "Unread", exact: true }).locator('[data-slot="sidebar-inbox-item"]')

  const recent = inbox.getByRole("group", { name: "Recent", exact: true }).locator('[data-slot="sidebar-inbox-item"]')

  await expect(unread).toContainText(Array.from({ length: 12 }, (_, index) => `Unread result ${11 - index}`))
  await expect(unread.filter({ hasText: "Unread result 0" })).toHaveAttribute("data-status", "failed")
  await expect(recent).toContainText([
    "Never-run session",
    ...Array.from({ length: 9 }, (_, index) => `Read session ${index + 1}`),
  ])
  await expect(recent).toHaveCount(10)
  await expect(inbox.locator('[data-slot="sidebar-inbox-item"][tabindex="0"]')).toHaveCount(1)

  await unread.filter({ hasText: "Unread result 11" }).focus()
  await page.keyboard.press("ArrowDown")
  await expect(unread.filter({ hasText: "Unread result 10" })).toBeFocused()
  await page.keyboard.press("End")
  await expect(recent.filter({ hasText: "Read session 9" })).toBeFocused()
  await page.keyboard.press("Home")
  await expect(unread.filter({ hasText: "Unread result 11" })).toBeFocused()

  await inbox.getByRole("button", { name: "Show more", exact: true }).click()
  await expect(recent).toHaveCount(12)
  await expect(recent.filter({ hasText: "Read session 11" })).toHaveCount(1)
  await expect(unread).toHaveCount(12)
  await page.reload()
  await expect(recent).toHaveCount(12)
  await inbox.getByRole("button", { name: "Show less", exact: true }).click()
  await expect(recent).toHaveCount(10)
  await expect(unread).toHaveCount(12)

  const marked = page.getByText("Read session 1", { exact: true })

  await recent.filter({ has: marked }).click({ button: "right" })
  await page.getByRole("menuitem", { name: "Mark as unread", exact: true }).click()
  await expect(unread.filter({ has: marked })).toHaveCount(1)
  await expect(recent.filter({ has: marked })).toHaveCount(0)
  await unread.filter({ has: marked }).click({ button: "right" })
  await page.getByRole("menuitem", { name: "Mark as read", exact: true }).click()
  await expect(recent.filter({ has: marked })).toHaveCount(1)
  await expect(unread.filter({ has: marked })).toHaveCount(0)
})

test("the inbox waits for initial requests and orders attention by waiting age rather than last update", async ({
  page,
  viewport,
}) => {
  test.skip(isNarrowViewport(viewport), "Checks requests and ordering for the desktop inbox sidebar")

  await page.clock.install({ time: T0 + 10 * 60_000 })

  const workspace = await mockWorkspace(page, {
    name: "InboxWaiting",
    sessions: [
      {
        id: "ses_waiting_old",
        title: "Oldest waiting session",
        time: { created: T0, updated: T0 + 60_000, busy: T0 },
      },
      {
        id: "ses_waiting_new",
        title: "Newer waiting session",
        time: { created: T0, updated: T0 + 9 * 60_000, busy: T0 + 5 * 60_000 },
      },
      {
        id: "ses_waiting_live",
        title: "New live question",
        time: { created: T0, updated: T0 + 2 * 60_000, busy: T0 + 60_000 },
      },
    ],
    sessionStatus: {
      ses_waiting_old: { type: "running" },
      ses_waiting_new: { type: "running" },
      ses_waiting_live: { type: "running" },
    },
    sessionPermissions: {
      ses_waiting_old: [{ id: "perm_inbox_old", sessionID: "ses_waiting_old", action: "shell", resources: ["build"] }],
      ses_waiting_new: [{ id: "perm_inbox_new", sessionID: "ses_waiting_new", action: "shell", resources: ["test"] }],
    },
    seed: { settings: { appearance: { tabLayout: "inbox" } }, tabs: [] },
  })

  const pending = await holdRoute(page, /\/api\/session\/ses_waiting_old\/permission(?:\?|$)/)
  // Running sessions join Working only once this snapshot loads, which can be after the inbox shows; runs it reveals
  // had already started, so they are not announced.
  const running = await holdRoute(page, /\/api\/session\/active(?:\?|$)/)

  await page.goto("/")
  await Promise.all([pending.arrived, running.arrived])

  const inbox = page.locator('[data-slot="sidebar-inbox"]')

  await expect(inbox).toHaveAttribute("aria-busy", "true")
  await expect(inbox.getByText("Sessions you work on will appear here", { exact: true })).toHaveCount(0)
  const checked = page.waitForResponse(/\/api\/session\/ses_waiting_old\/permission(?:\?|$)/)
  pending.release()
  await checked
  running.release()

  const needs = inbox
    .getByRole("group", { name: "Needs attention", exact: true })
    .locator('[data-slot="sidebar-inbox-item"]')

  await expect(needs).toContainText(["Oldest waiting session", "Newer waiting session"])
  await expect(inbox).toHaveAttribute("aria-busy", "false")
  await expect(inbox.getByRole("status")).toBeEmpty()
  workspace.push([
    {
      id: "evt_inbox_question",
      type: "form.created",
      created: T0 + 8 * 60_000,
      location: { directory: workspace.directory },
      data: {
        form: {
          id: "form_inbox_question",
          sessionID: "ses_waiting_live",
          title: "Choose a library",
          metadata: { kind: "question" },
          fields: [{ key: "library", type: "string", title: "Library" }],
        },
      },
    } satisfies Extract<OpenCodeEvent, { type: "form.created" }>,
  ])
  await expect(needs).toContainText(["Oldest waiting session", "Newer waiting session", "New live question"])
  await expect(needs.filter({ hasText: "New live question" })).toContainText("2m")
  await expect(inbox.getByRole("status")).toHaveText("New live question has a question.")
  await expect(inbox.getByRole("status")).toHaveCount(1)
})

test("an inactive tab shows attention once auto-accept gives up on its permission", async ({ page }) => {
  test.skip(!permissionAutoApproveEnabled, "C1.2 disables automatic permission approval")
  const reply = await mockGaveUpPermission(page, "horizontal")
  await page.goto(sessionHref(a.id))
  const tab = page.locator(`[data-titlebar-tab-slot]:has(a[href="${sessionHref(b.id)}"])`)
  const dot = tab.locator('[data-mark="attention"]')

  // The first reply proves the client holds the request; auto-accept still owns it, so the tab only shows work.
  await reply.arrived
  await expect(tab.locator('[data-mark="busy"]')).toBeVisible()
  await expect(dot).toBeHidden()

  reply.release()
  await expect(dot).toBeVisible()
  await expect(tab.locator('[data-mark="busy"]')).toBeHidden()
  expect(reply.attempts()).toBe(3)
})

test("the inbox moves a session to Needs attention once auto-accept gives up on its permission", async ({ page }) => {
  test.skip(!permissionAutoApproveEnabled, "C1.2 disables automatic permission approval")
  const reply = await mockGaveUpPermission(page, "inbox")
  await page.goto(sessionHref(a.id))

  const inbox = page.locator('[data-slot="sidebar-inbox"]')

  const row = inbox.locator('[data-slot="sidebar-inbox-item"]').filter({ hasText: b.title })

  const needs = inbox
    .getByRole("group", { name: "Needs attention", exact: true })
    .locator('[data-slot="sidebar-inbox-item"]')

  await reply.arrived
  await expect(row).toHaveAttribute("data-status", "working")
  await expect(needs).toHaveCount(0)

  reply.release()
  await expect(needs).toHaveCount(1)
  await expect(needs).toContainText(b.title)
  await expect(needs).toHaveAttribute("data-status", "approval")
  expect(reply.attempts()).toBe(3)
})

// Auto-accept is on and every reply to session B's permission fails. The first reply waits for `release()`; then it
// and both retries fail, and auto-accept gives up.
async function mockGaveUpPermission(page: Page, tabLayout: "horizontal" | "inbox") {
  const permissionID = "permission-gave-up"
  const released = Promise.withResolvers<void>()
  const arrived = Promise.withResolvers<void>()
  const attempts = { count: 0 }

  await mockWorkspace(page, {
    name: "GaveUp",
    sessions: [a, b],
    sessionPermissions: {
      [b.id]: [
        { id: permissionID, sessionID: b.id, action: "read", resources: ["notes.md"], metadata: {}, save: [] },
      ],
    },
    seed: {
      settings: { appearance: { tabLayout }, permissions: { autoApprove: true } },
      storage: { "opencode.global.dat:sidebar.inbox": { workingExpanded: true } },
    },
  })
  await page.route(new RegExp(`/api/session/${b.id}/permission/${permissionID}/reply(\\?|$)`), async (route) => {
    if (route.request().method() !== "POST") return route.fallback()
    attempts.count++
    arrived.resolve()

    if (attempts.count === 1) await released.promise
    await route.fulfill({ status: 500, json: { message: "Reply failed" } })
  })

  return {
    arrived: arrived.promise,
    release: () => released.resolve(),
    attempts: () => attempts.count,
  }
}

for (const viewport of narrowViewports) {
  test(`narrow layout: the sidebar project link has a full-size target at ${viewport.width}px`, async ({ page }) => {
    await page.setViewportSize(viewport)
    await seed(page, { usedProjects: { local: [fixture.project.id] }, storage: { "opencode.e2e.loginom-navigation": "1" } })
    await openLoginomWindowFixture(page)
    await page.getByRole("button", { name: "Вкладки", exact: true }).click()
    const sidebar = page.getByRole("navigation", { name: "Навигация по разговорам" })
    const project = sidebar.getByRole("button", { name: fixture.project.name, exact: true })
    await project.hover()
    await expectTargetSize(sidebar.getByRole("button", { name: "Открыть страницу проекта", exact: true }))
  })
}
