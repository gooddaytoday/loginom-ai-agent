import { execFile } from "node:child_process"
import { readFileSync } from "node:fs"
import { copyFile, cp, glob, mkdir, mkdtemp, readFile, rename, rm, symlink, writeFile } from "node:fs/promises"
import { createServer } from "node:http"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { dirname, join, resolve, sep } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { after, before, test } from "node:test"
import { promisify } from "node:util"
import { TextWriter, Uint8ArrayReader, ZipReader } from "@zip.js/zip.js"
import { _electron, expect } from "@playwright/test"

const desktop = resolve(import.meta.dirname, "../..")

const cli = resolve(desktop, "../cli")

const version = "2.3.0-test"

const startupFailure = "Test service could not initialize storage"

const timeout = 60_000
const homeTitle = /^(Create a session to get started|Создайте (сессию|разговор), чтобы начать)$/
const settingsLabel = /^(Settings|Настройки)$/
const desktopSidebar = "#vertical-tabs-sidebar"

const expectWindow = expect.configure({ timeout })

const require = createRequire(import.meta.url)

function alive(pid) {
  try {
    if (process.platform === "linux") {
      // Signal 0 still succeeds after the process has exited but before it is reaped.
      const stat = readFileSync(`/proc/${pid}/stat`, "utf8")
      const state = stat[stat.lastIndexOf(")") + 2]

      return state !== "Z" && state !== "X"
    }

    process.kill(pid, 0)

    return true
  } catch (error) {
    if (error.code !== "ESRCH" && error.code !== "ENOENT") throw error

    return false
  }
}

let build
let modelUrl
const model = createServer((_request, response) => response.writeHead(204).end())

before(async () => {
  await new Promise((resolve) => model.listen(0, "127.0.0.1", resolve))
  modelUrl = `http://127.0.0.1:${model.address().port}/v1`
  expect((await fetch(`${modelUrl}/models`)).status).toBe(204)
  build = await mkdtemp(join(tmpdir(), "ld-"))
  await symlink(join(desktop, "node_modules"), join(build, "node_modules"), "dir")
  await mkdir(join(build, "cli", "src"), { recursive: true })
  await symlink(join(cli, "node_modules"), join(build, "cli/node_modules"), "dir")
  await copyFile(join(cli, "bunfig.toml"), join(build, "cli/bunfig.toml"))
  await writeFile(join(build, "cli/tsconfig.json"), JSON.stringify({ extends: join(cli, "tsconfig.json") }))
  await copyFile(join(import.meta.dirname, "fixtures/desktop-window-service.mjs"), join(build, "cli/src/index.ts"))
  await writeFile(join(build, "package.json"), JSON.stringify({ type: "module", main: "out/main/index.js", version }))

  try {
    await promisify(execFile)("bun", ["run", "electron-vite", "build", "--outDir", join(build, "out")], {
      cwd: desktop,
      env: {
        PATH: process.env.PATH,
        HOME: build,
        TMPDIR: build,
        LOGINOM_AI_AGENT_CHANNEL: "local",
        LOGINOM_AI_AGENT_VERSION: version,
      },
      timeout: 180_000,
      maxBuffer: 4 * 1024 * 1024,
    })
  } catch (error) {
    throw new Error(`Desktop test build failed\n${error.stdout ?? ""}\n${error.stderr ?? ""}`, { cause: error })
  }
})

after(async () => {
  model.close()
  if (build) await rm(build, { recursive: true, force: true })
})

async function launch(
  t,
  { failStartup = false, missingCli = false, prepareProfile, existingProfile, firstLaunch = false } = {},
) {
  const profile = existingProfile ?? await mkdtemp(join(build, "p-"))
  const home = join(profile, "home")
  // Chromium places a Unix-domain socket below TMPDIR, so keep the path short.
  const tmp = join(profile, "t")
  const runtime = join(profile, "runtime")
  const userData = join(profile, "desktop")
  const servicePids = join(profile, "service-pids")
  if (!existingProfile) {
    await Promise.all([home, tmp, runtime, userData].map((directory) => mkdir(directory, { mode: 0o700 })))
    // By default an existing Desktop profile starts at Home instead of creating an onboarding draft.
    if (!firstLaunch) await writeFile(join(userData, "loginom-ai-agent.settings"), "{}")
    await prepareProfile?.(profile)
  }

  const app = await _electron.launch({
    executablePath: require("electron"),
    args: ["--disable-background-networking", build],
    cwd: home,
    env: {
      PATH: process.env.PATH,
      DISPLAY: process.env.DISPLAY,
      XAUTHORITY: process.env.XAUTHORITY,
      LANG: "C.UTF-8",
      // Sourcing a login shell can replace the isolated HOME and XDG paths.
      SHELL: "/bin/false",
      HOME: home,
      TMPDIR: tmp,
      XDG_RUNTIME_DIR: runtime,
      XDG_CONFIG_HOME: join(profile, "config"),
      XDG_DATA_HOME: join(profile, "data"),
      XDG_CACHE_HOME: join(profile, "cache"),
      XDG_STATE_HOME: join(home, ".local/state"),
      LOGINOM_AI_AGENT_DESKTOP_TEST_ROOT: profile,
      LOGINOM_AI_AGENT_DESKTOP_DISABLE_PROTOCOL_REGISTRATION: "1",
      LOGINOM_AI_AGENT_DESKTOP_REMOTE_DEBUGGING_PORT: "0",
      ...(missingCli ? {} : { LOGINOM_AI_AGENT_DESKTOP_CLI_DEV: join(build, "cli") }),
      LOGINOM_AI_AGENT_VERSION: version,
      LOGINOM_AI_AGENT_DISABLE_CHANNEL_DB: "1",
      LOGINOM_AI_AGENT_DISABLE_MODELS_FETCH: "1",
      LOGINOM_AI_AGENT_DISABLE_FREE_MODELS: "1",
      LOGINOM_AI_AGENT_CONFIG_CONTENT: JSON.stringify({
        update: "disable",
        enabled_providers: ["test"],
        model: "test/test-model",
        provider: {
          test: {
            npm: "@ai-sdk/openai-compatible",
            options: { baseURL: modelUrl },
            models: { "test-model": { name: "test-model" } },
          },
        },
      }),
      DESKTOP_WINDOW_CLI_SOURCE: join(cli, "src/index.ts"),
      DESKTOP_WINDOW_SERVICE_PIDS: servicePids,
      DESKTOP_WINDOW_STARTUP_FAILURE: failStartup ? startupFailure : "",
      ...(firstLaunch ? { DESKTOP_WINDOW_SERVICE_GATE: join(profile, "start-service") } : {}),
    },
    timeout,
  })

  t.after(() => app.close())
  const page = await app.firstWindow({ timeout })
  page.setDefaultTimeout(timeout)

  return { app, page, home, servicePids, profile }
}

async function launchWithProviderTimeout(t, { times } = {}) {
  const { app, page, profile } = await launch(t, { firstLaunch: true })
  const documents = await app.evaluate(({ app }) => app.getPath("documents"))
  expect(documents.startsWith(profile + sep)).toBe(true)

  const isOnboardingProvider = (url) =>
    url.pathname === "/api/provider" && dirname(url.searchParams.get("location[directory]") ?? "") === documents

  await page.route(
    isOnboardingProvider,
    (route) =>
      route.fulfill({
        status: 503,
        json: {
          // oxlint-disable-next-line anti-slop-effect/no-manual-tagged-construction -- Wire response decoded by the real client.
          _tag: "ServiceUnavailableError",
          message: "Location plugins did not finish activating",
          service: "plugin",
        },
        headers: { "access-control-allow-origin": "*" },
      }),
    { times },
  )

  const statuses = []
  page.on("response", (response) => {
    if (isOnboardingProvider(new URL(response.url()))) statuses.push(response.status())
  })

  return { page, statuses, start: () => writeFile(join(profile, "start-service"), "") }
}

test("first launch opens the draft after the provider catalog returns a plugin activation timeout", async (t) => {
  const { page, statuses, start } = await launchWithProviderTimeout(t, { times: 1 })

  await start()
  const editor = page.locator('[data-component="composer-editor"]')
  const error = page.getByRole("heading", { name: /^(Something went wrong|Что-то пошло не так)$/ })
  await expectWindow(editor.or(error)).toBeVisible()
  await expectWindow(page.locator('[data-component="startup-overlay"]')).toBeHidden()
  expect(statuses[0]).toBe(503)
  expect(await error.isVisible()).toBe(false)
  await expectWindow(editor).toBeEditable()
  expect(statuses.slice(0, 2)).toEqual([503, 200])
})

test("first launch offers Restart after the provider catalog keeps timing out", async (t) => {
  const { page, statuses, start } = await launchWithProviderTimeout(t)
  await page.clock.install()
  await start()

  const project = page.locator('[data-component="home-project-row"]').filter({
    hasText: /Default Project|Проект по умолчанию/,
  })

  await expectWindow(project).toBeVisible()
  await expect.poll(() => statuses.length).toBeGreaterThan(1)
  expect(statuses.every((status) => status === 503)).toBe(true)
  await page.clock.fastForward(30_000)

  await expect(page.getByRole("button", { name: /^(Restart|Перезапустить)$/ })).toBeVisible({ timeout: 8_000 })
  await expectWindow(page.locator('[data-component="startup-overlay"]')).toBeHidden()
})

test("first launch replaces a service while its model catalog request is still pending", async (t) => {
  const { app, page, profile, servicePids } = await launch(t, { firstLaunch: true })
  const documents = await app.evaluate(({ app }) => app.getPath("documents"))
  expect(documents.startsWith(profile + sep)).toBe(true)

  const isCatalog = (url) =>
    (url.pathname === "/api/provider" || url.pathname === "/api/model") &&
    dirname(url.searchParams.get("location[directory]") ?? "") === documents

  const releaseModel = Promise.withResolvers()
  let provider
  let model

  await page.route(isCatalog, async (route) => {
    const request = route.request()

    if (new URL(request.url()).pathname === "/api/provider" && !provider) {
      provider = request

      return route.abort("connectionreset")
    }

    if (new URL(request.url()).pathname === "/api/model" && !model) {
      model = request
      await releaseModel.promise

      return route.abort("connectionreset").catch(() => undefined)
    }

    return route.continue()
  })

  try {
    const failed = page.waitForEvent("requestfailed", { predicate: (request) => request === provider, timeout })
    await writeFile(join(profile, "start-service"), "")
    await failed
    await expect.poll(() => model?.url(), { timeout }).toBeDefined()

    const pid = Number((await readFile(servicePids, "utf8")).trim())
    expect(Number.isSafeInteger(pid) && pid > 1).toBe(true)

    const cancelled = page.waitForEvent("requestfailed", { predicate: (request) => request === model, timeout })

    const retried = page.waitForResponse(
      (response) => {
        const url = new URL(response.url())
        const original = new URL(provider.url())

        return (
          url.pathname === original.pathname &&
          url.search === original.search &&
          url.origin !== original.origin &&
          response.ok()
        )
      },
      { timeout },
    )

    process.kill(pid, "SIGKILL")
    await Promise.all([cancelled, retried])
    await expectWindow(page.locator('[data-component="composer-editor"]')).toBeEditable()
    await expectWindow(page.locator('[data-component="startup-overlay"]')).toBeHidden()
  } finally {
    releaseModel.resolve()
  }
})

test("settings-ux: open Loginom from the sidebar, check and save settings", async (t) => {
  const { page } = await launch(t)
  const url = "https://loginom.example.invalid/"
  const rpc = "**/api/rpc/loginom.connection/*"
  let username = "user"
  let revision = 0

  const status = () => ({
    url,
    username,
    folder: `/${username}`,
    revision,
    generation: revision,
    state: revision ? "ready" : "unconfigured",
    hasPassword: false,
    failed: false,
  })

  await page.route(rpc, async (route) => {
    const request = route.request()

    if (request.method() !== "POST") return route.continue()
    const method = new URL(request.url()).pathname.split("/").at(-1)
    let value

    if (method === "status") value = status()
    else if (method === "check") {
      expect(request.postDataJSON()).toMatchObject({ input: { url, username: "analyst", revision: 0 } })
      value = { validationId: "checked", expiresAt: Date.now() + timeout }
    } else if (method === "save") {
      expect(request.postDataJSON()).toMatchObject({ input: { revision: 0, validationId: "checked" } })
      username = "analyst"
      revision = 1
      value = status()
    } else return route.abort()
    await route.fulfill({
      headers: { "access-control-allow-origin": "*" },
      json: { output: { ok: true, value } },
    })
  })

  const openSettings = async (sidebar) => {
    const entry = sidebar.getByRole("button", { name: settingsLabel })
    await expectWindow(entry).toBeVisible()
    const gap = await entry.evaluate((button) => innerHeight - button.getBoundingClientRect().bottom)
    expect(gap).toBeLessThan(40)
    await entry.click()
  }

  await openSettings(page.locator(desktopSidebar))
  await page.getByRole("tab", { name: "Loginom", exact: true }).click()
  const settings = page.getByRole("tabpanel", { name: "Loginom", exact: true })
  const user = settings.getByRole("textbox", { name: /^(Username|Пользователь)$/ })
  await expectWindow(user).toHaveValue("user")
  await user.fill("analyst")
  await settings.getByRole("button", { name: /^(Check|Проверить)$/ }).click()
  await expectWindow(settings.getByText(/^(Checked, not yet saved|Проверено, ещё не сохранено)$/)).toBeVisible()
  await settings.getByRole("button", { name: /^(Save|Сохранить)$/ }).click()
  await expectWindow(
    settings.getByText(/^(Connected as analyst · folder|Подключён как analyst · папка) \/analyst$/),
  ).toBeVisible()
  await page.getByRole("button", { name: /^(Back to app|Назад в приложение)$/ }).click()
  await page.setViewportSize({ width: 640, height: 800 })
  const tabsLabel = /^(Tabs|Вкладки)$/
  await page.getByRole("button", { name: tabsLabel }).click()
  await openSettings(page.getByRole("dialog", { name: tabsLabel }))
  await page.getByTestId("settings-screen").getByRole("button", { name: /^(General|Общие)$/ }).click()
  await page.getByRole("menuitemradio", { name: "Loginom", exact: true }).click()
  await expectWindow(user).toHaveValue("analyst")
})

test("recovery-ui: Desktop logs an unexpected transport loss and reconnects in the same window", async (t) => {
  const { page, profile, servicePids } = await launch(t)
  const ready = page.getByText(homeTitle)
  await expectWindow(ready).toBeVisible()
  expect(await transportErrors(profile)).toEqual([])
  const pid = Number((await readFile(servicePids, "utf8")).trim().split("\n").at(-1))
  expect(Number.isSafeInteger(pid) && pid > 1).toBe(true)

  const reconnected = page.waitForResponse(
    async (response) => {
      const url = new URL(response.url())

      if (url.hostname !== "127.0.0.1" || url.pathname !== "/api/info" || !response.ok()) return false
      const info = await response.json()

      if (info.pid === pid) return false
      const owned = (await readFile(servicePids, "utf8")).trim().split("\n").map(Number)

      return owned.includes(info.pid)
    },
    { timeout },
  )

  await Promise.all([reconnected, Promise.resolve().then(() => process.kill(pid, "SIGKILL"))])
  await expect.poll(() => transportErrors(profile), { timeout }).not.toHaveLength(0)
  const sidebar = page.locator(desktopSidebar)
  await sidebar.getByRole("button", { name: settingsLabel }).click({ timeout })
  await expectWindow(page.getByTestId("settings-screen")).toBeVisible()
  await sidebar.getByRole("button", { name: /^(Home|Главная)$/ }).click()
  await expectWindow(ready).toBeVisible()
})

test("startup-failure: the window explains why the local service did not start", async (t) => {
  const { page } = await launch(t, { failStartup: true })
  await expectWindow(
    page.getByText(/^(An error occurred while starting the local server|Произошла ошибка при запуске локального сервера)\.$/),
  ).toBeVisible()
  await expectWindow(page.getByRole("textbox", { name: /^(Error Details|Детали ошибки)$/ })).toHaveValue(
    new RegExp(startupFailure),
  )
})

for (const copy of [
  {
    locale: "ru",
    heading: "Не удалось перенести данные из прежней версии",
    preserved: "Данные прежней версии не изменены.",
    guide: "Как вернуться на 0.4.x",
    anchor: "если-нужно-вернуться-на-04x",
    buttons: ["Выгрузить диагностику", "Открыть папку данных", "Закрыть"],
    exported: "Диагностика сохранена",
    recent: "Недавние разговоры",
  },
  {
    locale: "en",
    heading: "Could not transfer data from the previous version",
    preserved: "The data from the previous version is unchanged.",
    guide: "Guide to returning to version 0.4.x",
    anchor: "how-to-return-to-version-04x",
    buttons: ["Export diagnostics", "Open data folder", "Close"],
    exported: "Diagnostics saved to",
    recent: "Recent sessions",
  },
]) {
  test(`legacy migration recovery opens the ${copy.locale} guide and allows a deliberate retry`, (t) =>
    checkLegacyMigrationRecovery(t, copy),
  )
}

async function checkLegacyMigrationRecovery(t, copy) {
  let directory
  let source
  let original
  let saved

  const { app, page, home, servicePids, profile } = await launch(t, {
    async prepareProfile(profile) {
      await writeFile(
        join(profile, "desktop", "opencode.global.dat"),
        JSON.stringify({ language: { locale: copy.locale } }),
      )
      directory = join(profile, "data", "loginom-ai-agent-dev")
      source = join(directory, "loginom-ai-agent.db")
      await mkdir(directory, { recursive: true })
      const fixture = await readFile(join(cli, "../server/test/fixture/legacy/0.4.sql"), "utf8")
      saved = join(profile, "saved-0.4.db")
      const db = new DatabaseSync(saved)
      try {
        db.exec(fixture)
      } finally {
        db.close()
      }

      await copyFile(saved, source)
      const broken = new DatabaseSync(source)
      try {
        broken.exec("ALTER TABLE session DROP COLUMN title")
      } finally {
        broken.close()
      }

      original = await readFile(source)
    },
  })

  const heading = page.getByRole("heading", { name: copy.heading })
  await expectWindow(heading).toBeVisible()
  await expectWindow(page.getByText(copy.preserved)).toBeVisible()
  await expectWindow(page.getByText(source, { exact: true })).toBeVisible()
  const guide = page.getByRole("link", { name: copy.guide })
  await expectWindow(guide).toBeVisible()
  const guideUrl = new URL(await guide.getAttribute("href"))
  expect(guideUrl.pathname).toMatch(/\/docs\/release\/upgrade-from-0\.4\.md$/)
  expect(decodeURIComponent(guideUrl.hash)).toBe(`#${copy.anchor}`)
  const buttons = page.getByRole("button")
  await expectWindow(buttons).toHaveText(copy.buttons)

  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 800 })
    await expectWindow(buttons.last()).toBeInViewport()
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width)
  }

  const [exportLabel, openLabel, closeLabel] = copy.buttons
  await app.evaluate(({ app, shell }, home) => {
    app.setPath("downloads", home)
    // Observe the OS handoff on the test display.
    shell.openExternal = async (target) => {
      globalThis.migrationOpenedGuide = target
    }
    shell.openPath = async (target) => {
      globalThis.migrationOpenedFolder = target

      return ""
    }

    shell.showItemInFolder = (target) => {
      globalThis.migrationExportedArchive = target
    }
  }, home)

  await guide.click()
  await expect.poll(() => app.evaluate(() => globalThis.migrationOpenedGuide)).toBe(guideUrl.href)

  await page.getByRole("button", { name: openLabel }).click()
  await expect.poll(() => app.evaluate(() => globalThis.migrationOpenedFolder)).toBe(directory)

  await page.getByRole("button", { name: exportLabel }).click()
  await expectWindow(page.getByRole("status")).toContainText(copy.exported)
  const archive = await app.evaluate(() => globalThis.migrationExportedArchive)
  const zip = new ZipReader(new Uint8ArrayReader(Uint8Array.from(await readFile(archive))))

  try {
    const logs = (await zip.getEntries()).filter((entry) => !entry.directory && entry.filename.endsWith(".log"))
    const contents = await Promise.all(logs.map((entry) => entry.getData(new TextWriter())))
    expect(contents.join("\n")).toContain("no such column: title")
  } finally {
    await zip.close()
  }

  // Reload requests startup again through IPC but must only show the previous failure.
  await page.reload()
  await expectWindow(heading).toBeVisible()
  expect((await readFile(servicePids, "utf8")).trim().split("\n")).toHaveLength(1)
  expect(await readFile(source)).toEqual(original)
  const desktop = app.process()
  await page.getByRole("button", { name: closeLabel, exact: true }).click()
  await expect.poll(() => desktop.exitCode, { timeout: 20_000 }).toBe(0)

  const { app: restartedApp, page: restarted } = await launch(t, { existingProfile: profile })
  await expectWindow(restarted.getByRole("heading", { name: copy.heading })).toBeVisible()
  await expectWindow(restarted.getByText(copy.preserved)).toBeVisible()
  expect((await readFile(servicePids, "utf8")).trim().split("\n")).toHaveLength(2)
  expect(await readFile(source)).toEqual(original)
  const crashes = []
  for await (const file of glob("desktop/logs/**/crash.log", { cwd: profile }))
    crashes.push(await readFile(join(profile, file), "utf8"))

  expect(crashes.join("\n")).toContain("The previous migration did not finish")
  expect(crashes.join("\n")).toContain("no such column: title")

  await restartedApp.close()

  const failed = join(profile, "failed-migration")
  await cp(directory, failed, { recursive: true })
  await copyFile(saved, source)
  const restored = new DatabaseSync(source)
  let conversations
  try {
    restored.exec("UPDATE session SET title = 'Updated in 0.4 ' || id")
    conversations = restored.prepare("SELECT id, title FROM session ORDER BY id").all()
  } finally {
    restored.close()
  }
  expect(conversations).toHaveLength(4)

  const backup = join(directory, "loginom-ai-agent.v1-backup.db")
  const attempt = source + ".migration-attempt.json"
  const { app: blockedApp, page: blocked } = await launch(t, { existingProfile: profile })
  await expectWindow(blocked.getByRole("heading", { name: copy.heading })).toBeVisible()
  await expectWindow(blocked.getByText(copy.preserved)).toHaveCount(0)
  await expect(readFile(backup)).rejects.toMatchObject({ code: "ENOENT" })
  await blockedApp.close()

  const beforeRetry = join(profile, "before-retry")
  await cp(directory, beforeRetry, { recursive: true })
  await rename(attempt, join(failed, "archived-migration-attempt.json"))
  const { page: recovered } = await launch(t, { existingProfile: profile })
  const recent = recovered.getByRole("region", { name: copy.recent })
  for (const { title } of conversations) {
    await expectWindow(recent.getByText(title, { exact: true })).toBeVisible()
  }

  const migrated = new DatabaseSync(source, { readOnly: true })
  try {
    expect(migrated.prepare("SELECT id, title FROM session_v2 ORDER BY id").all()).toEqual(conversations)
  } finally {
    migrated.close()
  }
  expect(await readFile(backup)).toEqual(await readFile(join(beforeRetry, "loginom-ai-agent.db")))
  await expect(readFile(attempt)).rejects.toMatchObject({ code: "ENOENT" })
}

test("legacy migration failure lists split SQLite files and asks to save the profile", async (t) => {
  const { page } = await launch(t, {
    async prepareProfile(profile) {
      const directory = join(profile, "data", "loginom-ai-agent-dev")
      const donor = join(profile, "donor.db")
      const source = join(directory, "loginom-ai-agent.db")
      await mkdir(directory, { recursive: true })
      const fixture = await readFile(join(cli, "../server/test/fixture/legacy/0.4.sql"), "utf8")
      const db = new DatabaseSync(donor)

      try {
        db.exec(fixture)
        db.exec("PRAGMA journal_mode = WAL; UPDATE session SET slug = 'only-in-wal'")
        await copyFile(donor, source)
        await copyFile(donor + "-shm", source + "-shm")
        await copyFile(donor + "-wal", source + "-wal")
      } finally {
        db.close()
      }

      await rename(source + "-wal", join(directory, "loginom-ai-agent.v1-backup.db-wal"))
    },
  })

  await expectWindow(page.getByRole("heading", { name: "Не удалось перенести данные из прежней версии" })).toBeVisible()
  await expectWindow(page.getByText("Данные прежней версии не изменены.")).toHaveCount(0)
  await expectWindow(page.getByText(/сохраните копию всей папки данных/)).toBeVisible()
  await expectWindow(page.getByRole("link", { name: "Как вернуться на 0.4.x" })).toHaveAttribute(
    "href",
    /\/docs\/release\/upgrade-from-0\.4\.md#если-нужно-вернуться-на-04x$/,
  )
  await expectWindow(page.getByRole("listitem")).toHaveText([
    "loginom-ai-agent.db",
    "loginom-ai-agent.db-shm",
    "loginom-ai-agent.v1-backup.db-wal",
  ])
})

test("unreadable SQLite shows its path and advice to save the profile", async (t) => {
  let source
  const { page } = await launch(t, {
    async prepareProfile(profile) {
      const directory = join(profile, "data", "loginom-ai-agent-dev")
      source = join(directory, "loginom-ai-agent.db")
      await mkdir(directory, { recursive: true })
      await writeFile(source, "not a database")
    },
  })

  await expectWindow(page.getByRole("heading", { name: "Не удалось прочитать файл базы данных" })).toBeVisible()
  await expectWindow(page.getByText(source, { exact: true })).toBeVisible()
  await expectWindow(page.getByText(/сохраните копию всей папки данных/)).toBeVisible()
  await expectWindow(page.getByRole("button", { name: "Выгрузить диагностику" })).toBeVisible()
  expect(await readFile(source, "utf8")).toBe("not a database")
})

async function checkQuit(t, exercise) {
  const { app, page, home, profile, servicePids } = await launch(t)
  const desktop = app.process()
  try {
    await expectWindow(page.getByText(homeTitle)).toBeVisible()
    const service = Number((await readFile(servicePids, "utf8")).trim().split("\n").at(-1))
    expect(Number.isSafeInteger(service) && service > 1 && alive(service)).toBe(true)
    const window = await app.browserWindow(page)
    await exercise({ app, page, home, profile, service, close: () => window.evaluate((win) => win.close()) })
    await expect.poll(() => desktop.exitCode, { timeout: 20_000 }).toBe(0)
    expect(alive(service)).toBe(false)

    return profile
  } finally {
    if (desktop.exitCode === null && desktop.signalCode === null) desktop.kill("SIGTERM")
  }
}

test("LIFE-01: closing Desktop without packages stops its service without transport errors", async (t) => {
  let errorsBeforeClose

  const profile = await checkQuit(t, async ({ page, profile, close }) => {
    await page.addInitScript(() => {
      const fetch = window.fetch
      const streams = new Set()
      window.fetch = (input, options) => {
        if (input instanceof Request && new URL(input.url).pathname === "/api/event") streams.add(input.signal)

        return fetch(input, options)
      }

      // Observe after the renderer's pagehide handler and before Chromium drops the connection.
      window.addEventListener("load", () => {
        window.addEventListener("pagehide", () => {
          if (streams.size && [...streams].every((signal) => signal.aborted)) console.info("Fixture: SSE aborted on pagehide")
        })
      })
    })
    const stream = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/event" && response.ok())
    await page.reload()
    await stream
    await expectWindow(page.getByText(homeTitle)).toBeVisible()
    errorsBeforeClose = await transportErrors(profile)
    await close()
  })

  const lines = await desktopLogLines(profile)
  expect(lines.filter(isTransportError)).toEqual(errorsBeforeClose)
  expect(lines.some((line) => line.includes("Fixture: SSE aborted on pagehide"))).toBe(true)
})

async function desktopLogLines(profile) {
  const lines = []

  for await (const file of glob("desktop/logs/*/{main,renderer}.log", { cwd: profile })) {
    lines.push(...(await readFile(join(profile, file), "utf8")).split("\n"))
  }

  return lines
}

const isTransportError = (line) => /"level":"error".*ClientError: Transport\b/.test(line)

const transportErrors = async (profile) => (await desktopLogLines(profile)).filter(isTransportError)

test("LIFE-01: Desktop prompts for known unsaved changes and offers a choice when inventory fails", (t) =>
  checkQuit(t, async ({ app, page, home, service, close }) => {
    await app.evaluate((_electron, directory) => {
      const fetchFromMain = globalThis.fetch
      globalThis.failPackageInventory = false
      globalThis.fetch = async (input, options) => {
        if (new URL(input).pathname !== "/api/rpc/loginom.package-state/active") return fetchFromMain(input, options)
        if (globalThis.failPackageInventory) {
          return Response.json({ _tag: "RpcInternalError", type: "rpc.internal", message: "Inventory failed" }, { status: 500 })
        }
        return Response.json({
          output: [{
            sessionID: "ses_fixture",
            directory,
            workspaceID: null,
            title: "Quit fixture",
            state: { open: true, path: "/user/fixture.lgp", modified: true, targetId: "fixture" },
          }],
        })
      }
    }, home)

    async function prompt() {
      const next = app.waitForEvent("window")
      await close()
      return next
    }

    async function choose(dialog, name) {
      const button = dialog.getByRole("button", { name })
      await expectWindow(button).toBeEnabled()
      const box = await button.boundingBox()
      expect(box).not.toBeNull()
      const modal = await app.browserWindow(dialog)
      // The click closes the dialog. Send it from the main process so its reply survives the modal.
      await Promise.all([
        dialog.waitForEvent("close", { timeout }),
        modal.evaluate((win, { x, y, width, height }) => {
          const click = {
            x: Math.round(x + width / 2),
            y: Math.round(y + height / 2),
            button: "left",
            clickCount: 1,
          }
          win.webContents.sendInputEvent({ ...click, type: "mouseDown" })
          win.webContents.sendInputEvent({ ...click, type: "mouseUp" })
        }, box),
      ])
    }

    const cancel = /^(Cancel|Отмена)$/
    const dirty = await prompt()
    await expectWindow(dirty.getByText(/fixture\.lgp.*Quit fixture/)).toBeVisible()
    await expectWindow(dirty.getByRole("button")).toHaveText([
      /^(Save in Loginom|Сохранить в Loginom)$/,
      /^(Close Without Saving|Закрыть без сохранения)$/,
      cancel,
    ])
    await choose(dirty, cancel)
    await expectWindow(page.getByText(homeTitle)).toBeVisible()
    expect(alive(service)).toBe(true)

    await app.evaluate(() => { globalThis.failPackageInventory = true })
    const unknown = await prompt()
    const quitUnchecked = /^(Quit Without Checking|Выйти без проверки)$/
    await expectWindow(unknown.getByRole("button")).toHaveText([quitUnchecked, cancel])
    await expectWindow(unknown.getByRole("button", { name: cancel })).toBeFocused()
    await choose(unknown, quitUnchecked)
  }),
)

test("the conversation command reaches Loginom through the Desktop window IPC", async (t) => {
  const { app, page, home } = await launch(t)
  const info = page.waitForRequest((request) => new URL(request.url()).pathname === "/api/info")
  await page.reload()
  const request = await info
  const authorization = await request.headerValue("authorization")
  const title = "Loginom window IPC fixture"
  const response = await page.request.post(new URL("/api/session", request.url()).href, {
    headers: authorization ? { authorization } : {},
    data: { title, agent: "build", location: { directory: home } },
  })
  expect(response.ok()).toBe(true)
  const { data: conversation } = await response.json()

  await app.evaluate(() => {
    const fetchFromMain = globalThis.fetch
    globalThis.loginomWindowShows = []
    globalThis.fetch = async (input, options) => {
      const response = await fetchFromMain(input, options)
      const url = new URL(input instanceof Request ? input.url : input)
      if (url.pathname === "/api/rpc/loginom.window/show") {
        globalThis.loginomWindowShows.push({
          directory: url.searchParams.get("location[directory]"),
          input: JSON.parse(options.body).input,
          status: response.status,
        })
      }

      return response
    }
  })

  await page.getByRole("button", { name: title }).click()
  await expectWindow(page.getByRole("heading", { name: title })).toBeVisible()
  await page.keyboard.press("ControlOrMeta+Shift+P")
  const palette = page.getByRole("dialog")
  await palette.getByRole("combobox").fill("Loginom")
  await palette.getByRole("option", { name: /Show Loginom Window|Показать окно Loginom/ }).click()

  await expectWindow(
    page.getByText(/There is no Loginom window for this conversation yet|Для этого разговора пока нет окна Loginom/),
  ).toBeVisible()
  expect(await app.evaluate(() => globalThis.loginomWindowShows)).toEqual([
    { directory: home, input: { sessionID: conversation.id, location: { directory: home } }, status: 200 },
  ])
})

for (const width of [1280, 390]) {
  for (const outcome of ["save", "discard", "cancel", "refused"]) {
    test(`Loginom window close: ${outcome} at ${width}px`, (t) => checkLoginomWindowClose(t, width, outcome))
  }
}

async function checkLoginomWindowClose(t, width, outcome) {
  const { app, page, home, profile } = await launch(t, {
    prepareProfile: (directory) => writeFile(
      join(directory, "desktop", "opencode.global.dat"),
      JSON.stringify({ language: { locale: "ru" } }),
    ),
  })
  const browserWindow = await app.browserWindow(page)
  await browserWindow.evaluate((window, width) => {
    window.setMinimumSize(width, 600)
    window.setContentSize(width, 740)
  }, width)
  await expectWindow.poll(() => page.evaluate(() => innerWidth)).toBe(width)

  const info = page.waitForRequest((request) => new URL(request.url()).pathname === "/api/info")
  await page.reload()
  const request = await info
  const authorization = await request.headerValue("authorization")
  const title = "Проверка закрытия"
  const response = await page.request.post(new URL("/api/session", request.url()).href, {
    headers: authorization ? { authorization } : {},
    data: { title, agent: "build", location: { directory: home } },
  })
  expect(response.ok(), `session fixture returned ${response.status()}`).toBe(true)
  const { data: conversation } = await response.json()

  const path = "/test/fixture.lgp"
  const targetId = "fixture-target"
  const identity = { generation: 1, openedAt: 1 }
  const stored = join(profile, "fixture.lgp")
  const editedAt = Date.UTC(2026, 11, 5, 14)
  await writeFile(stored, "saved version")
  let open = true
  let modified = true
  const calls = []
  const confirmSave = Promise.withResolvers()
  t.after(() => confirmSave.resolve())

  await page.route("**/api/rpc/loginom.windows/list**", (route) => route.fulfill({
    json: { output: open ? [{
      sessionID: conversation.id, ...identity, state: "open",
      package: { name: "fixture.lgp", path },
    }] : [] },
  }))
  await page.route("**/api/rpc/loginom.package-state/snapshot**", (route) => route.fulfill({
    json: { output: {
      open, modified, path: open ? path : null, modifiedDetectedAt: modified ? editedAt : null,
      lastSave: null, targetId: open ? targetId : null, staleForSeconds: null,
    } },
  }))
  await page.route("**/api/rpc/loginom.package-state/close**", async (route) => {
    const { input } = route.request().postDataJSON()
    calls.push(input)
    if (input.sessionID !== conversation.id || input.path !== path || input.targetId !== targetId
      || input.identity?.generation !== identity.generation || input.identity?.openedAt !== identity.openedAt
      || outcome === "refused") {
      await route.fulfill({ json: { output: { status: "not_attempted" } } })
      return
    }
    if (input.decision === "save") {
      await confirmSave.promise
      await writeFile(stored, "unsaved edit")
    }
    open = false
    modified = false
    await route.fulfill({ json: { output: {
      status: "closed",
      ...(input.decision === "save" && { lastSave: { path, confirmedAt: 2 } }),
    } } })
  })

  await page.getByRole("button", { name: title }).click()
  const currentConversation = width === 390
    ? page.getByRole("button", { name: "Вкладки", exact: true })
    : page.getByRole("heading", { name: title })
  await expectWindow(currentConversation).toContainText(title)
  const windows = page.getByRole("button", { name: "Loginom", exact: true })
  await windows.click()
  const menu = page.getByRole("menu")
  await expectWindow(menu.getByText("Окна приложения", { exact: true })).toBeVisible()
  await expectWindow(menu.getByText(path, { exact: true })).toBeVisible()
  await menu.getByRole("menuitem", { name: `Закрыть окно Loginom для разговора «${title}»` }).click({ timeout: 5000 })

  const dialog = page.getByRole("dialog", { name: "Закрыть окно Loginom?" })
  await expectWindow(dialog.getByText(`Пакет «fixture.lgp» в разговоре «${title}» не сохранён.`)).toBeVisible()
  const button = {
    save: "Сохранить в Loginom",
    discard: "Закрыть без сохранения",
    cancel: "Отмена",
    refused: "Сохранить в Loginom",
  }[outcome]
  if (outcome === "save" && process.env.LOGINOM_AI_AGENT_DESKTOP_TEST_SCREENSHOTS)
    await page.screenshot({ path: join(process.env.LOGINOM_AI_AGENT_DESKTOP_TEST_SCREENSHOTS, `loginom-close-${width}.png`) })
  await dialog.getByRole("button", { name: button }).click()
  if (outcome === "save") {
    await expectWindow.poll(() => calls.length).toBe(1)
    await expectWindow(dialog.getByRole("status")).toBeVisible()
    expect(await readFile(stored, "utf8")).toBe("saved version")
    confirmSave.resolve()
  }
  await expectWindow(dialog).toBeHidden()
  if (outcome === "refused") {
    await expectWindow(page.getByText("Окно Loginom остаётся открытым.", { exact: true })).toBeVisible()
    await page.keyboard.press("Escape")
  }
  await expectWindow(currentConversation).toContainText(title)
  await windows.click()
  if (outcome === "save" || outcome === "discard") {
    await expectWindow(menu.getByText("Открытых окон Loginom нет")).toBeVisible()
  } else {
    await expectWindow(menu.getByText("не сохранено", { exact: false })).toBeVisible()
  }
  const decision = outcome === "refused" ? "save" : outcome
  expect(calls).toEqual(outcome === "cancel" ? [] : [{ sessionID: conversation.id, path, targetId, identity, decision }])
  expect(await readFile(stored, "utf8")).toBe(outcome === "save" ? "unsaved edit" : "saved version")
}

test("plugin inventory is available even when the local CLI cannot start", async (t) => {
  const { page } = await launch(t, { missingCli: true })
  await page.addInitScript(() => {
    window.pluginListReply = new Promise((resolve) => {
      window.addEventListener("message", ({ source, data, ports }) => {
        if (source !== window || data !== "desktop-rpc-port" || !ports[0]) return
        const port = ports[0]
        const id = "2147483647"
        port.addEventListener("message", ({ data: reply }) => {
          if (reply._tag === "Exit" && String(reply.requestId) === id) resolve(reply.exit)
        })
        port.start()
        port.postMessage({ _tag: "Request", id, tag: "PluginList", payload: null, headers: [] })
      })
    })
  })
  await page.reload()

  const reply = await page.evaluate(() =>
    Promise.race([
      window.pluginListReply,
      new Promise((_, reject) => setTimeout(() => reject(new Error("No PluginList reply")), 10_000)),
    ]),
  )
  expect(reply).toEqual({
    _tag: "Success",
    value: expect.arrayContaining([expect.objectContaining({ builtin: true, enabled: true })]),
  })
})
