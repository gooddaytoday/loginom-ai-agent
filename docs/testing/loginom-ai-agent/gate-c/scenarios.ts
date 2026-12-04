import assert from "node:assert/strict"
import { mkdir } from "node:fs/promises"
import { join } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"
import { expect, type Page } from "../../../../packages/app/node_modules/@playwright/test"
import { gateMessageContents } from "../../../../packages/app/e2e/utils/gate-scenarios"
import type { serveLoginomConnection } from "../../../../packages/loginom-host/test/fixtures/loginom-connection"

interface Run {
  page: Page
  screenshot: (name: string) => Promise<void>
  check: (name: string, action: () => Promise<void>) => Promise<void>
  api: (route: string, body?: unknown) => Promise<Response>
  rpc: (method: string, input?: unknown) => Promise<unknown>
  loginom: Awaited<ReturnType<typeof serveLoginomConnection>>
  packagePath: string
  modelName: string
  modelServers: { allowed: string; denied: string }
  mode: string
  discoveries: string[]
  modelRequests: (prompt: string) => unknown[]
  setFault: (value: "unavailable" | undefined) => void
}

const editor = (page: Page) => page.locator('[data-component="composer-editor"]:visible')
const model = (page: Page) => page.locator('[data-action="composer-model"]:visible')
const button = (page: Page, name: string | RegExp) => page.getByRole("button", { name, exact: true })
const timeline = (page: Page) => page.locator('[data-slot="session-timeline-scroll"]')
const answer = (page: Page) => timeline(page).locator("[data-message-id]").getByText("Ответ фикстуры.", { exact: true })
const exact = (page: Page, text: string) => page.getByText(text, { exact: true })
const timeout = { timeout: 90_000 }

async function send(page: Page, prompt: string) {
  await expect(editor(page)).toBeEditable(timeout)
  await editor(page).fill(prompt)
  await page.locator('[data-action="composer-submit"]:visible').click(timeout)
}

async function turn(run: Run, prompt: string) {
  const previous = await answer(run.page).count()
  await send(run.page, prompt)
  await expect(answer(run.page)).toHaveCount(previous + 1, timeout)
  assert(run.modelRequests(prompt).length > 0, "The user turn was not observed by test/test-model")
}

async function sidebar(page: Page) {
  const tabs = page.locator('[data-slot="mobile-tabs-trigger"]')
  if (await tabs.isVisible()) await tabs.click()
}

async function leaveSettings(page: Page) {
  const back = button(page, "Назад в приложение")
  if (await back.isVisible()) await back.click(timeout)
}

async function newConversation(page: Page) {
  await leaveSettings(page)
  await sidebar(page)
  await button(page, "Новый разговор").first().click(timeout)
  await expect(editor(page)).toBeEditable(timeout)
}

async function settings(page: Page, name: string) {
  await sidebar(page)
  const screen = page.getByTestId("settings-screen")
  if (!(await screen.isVisible())) await button(page, /^(Настройки|Settings)$/).first().click(timeout)
  const tab = screen.getByRole("tab", { name, exact: true })
  const menu = screen.getByRole("button", { name: /^(Общие|Модели|Провайдеры|Loginom|Инструкции)$/ })
  await expect(tab.or(menu).first()).toBeVisible(timeout)
  if (await tab.isVisible()) await tab.click(timeout)
  else {
    await menu.click(timeout)
    await page.getByRole("menuitemradio", { name, exact: true }).click(timeout)
  }
  return screen.getByRole("tabpanel", { name, exact: true })
}

async function connect(run: Run) {
  const { GATE_C_FIXTURE_USER: user, GATE_C_FIXTURE_PASSWORD: password } = process.env
  assert(user && password, "Set the Loginom fixture credentials")
  const panel = await settings(run.page, "Loginom")
  await expect(panel.getByText("Не подключён", { exact: true })).toBeVisible(timeout)
  await panel.getByRole("textbox", { name: "Адрес", exact: true }).fill(run.loginom.url)
  await panel.getByRole("textbox", { name: "Пользователь", exact: true }).fill(user)
  const noPassword = panel.getByRole("checkbox", { name: "Пароль не нужен", exact: true })
  if (await noPassword.isChecked()) await noPassword.press("Space")
  await expect(noPassword).not.toBeChecked()
  await panel.getByLabel("Пароль", { exact: true }).fill(password)
  await panel.getByRole("button", { name: "Проверить", exact: true }).click()
  await expect(panel.getByText("Проверено, ещё не сохранено", { exact: true })).toBeVisible(timeout)
  await panel.getByRole("button", { name: "Сохранить", exact: true }).click()
  await expect(panel.getByText("Подключён как " + user + " · папка /" + user, { exact: true })).toBeVisible(timeout)
  assert(run.loginom.logins.some((login) => login.username === user))
}

async function catalog(page: Page) {
  await leaveSettings(page)
  await sidebar(page)
  await page.getByRole("navigation").getByRole("button", { name: "Каталог", exact: true }).click(timeout)
  await expect(page.getByRole("heading", { name: "Каталог", exact: true })).toBeVisible(timeout)
}

async function packagePicker(page: Page) {
  await page.locator('[data-action="composer-attach"], [data-action="composer-attach-file"]').filter({ visible: true }).click(timeout)
  await page.getByRole("menuitem", { name: "Пакет из Loginom…", exact: true }).click(timeout)
}

async function scenario1(run: Run) {
  const { page, check, screenshot } = run
  await check("Модель на чистом профиле", async () => {
    await expect(button(page, "Новый разговор").first().or(editor(page).first()).first()).toBeVisible(timeout)
    await screenshot("first-launch")
    if (!(await editor(page).isVisible())) await newConversation(page)
    await expect(model(page)).toContainText(run.modelName, timeout)
  })
  await check("Вход в Loginom из настроек Desktop", async () => {
    await connect(run)
    await screenshot("connected")
  })
  await check("Первый разговор и запрос к test/test-model", async () => {
    await newConversation(page)
    await turn(run, "Коротко расскажи, как начать анализ продаж.")
    await screenshot("first-answer")
  })
}

async function scenario4(run: Run) {
  const { page, check, screenshot } = run
  const rules = "Узлы называй по смыслу, по-русски. Перед расчётом выручки проверь пустые значения."
  const first = "Начни разговор о продажах."
  await connect(run)
  await newConversation(page)
  await turn(run, first)
  assert(!gateMessageContents(run.modelRequests(first).at(-1), "system").join("\n").includes(rules))
  const panel = await settings(page, "Инструкции")
  const input = panel.getByRole("textbox", { name: "Инструкции", exact: true })
  await input.fill(rules)
  await panel.getByRole("button", { name: "Сохранить", exact: true }).click()
  await expect(panel.getByRole("status")).toHaveText("")
  await expect(input).toHaveValue(rules)
  await leaveSettings(page)
  await expect(timeline(page).getByText(first, { exact: true })).toBeVisible(timeout)
  for (const [kind, prompt] of [["existing", "Продолжи в этом разговоре."], ["new", "Начни новый разговор по правилам."]]) {
    await check("Правила в запросе и метка · " + kind, async () => {
      if (kind === "new") {
        await newConversation(page)
        await expect(timeline(page).getByText(first, { exact: true })).toHaveCount(0)
      }
      await turn(run, prompt)
      const request = run.modelRequests(prompt).at(-1)
      expect(gateMessageContents(request, "system").join("\n")).toContain(rules)
      const summary = button(page, /^Работал .+ · учёл ваши инструкции$/).last()
      await expect(summary).toBeVisible(timeout)
      await summary.click()
      await expect(exact(page, "Учёл ваши инструкции").last()).toBeVisible(timeout)
      await screenshot("rules-" + kind)
    })
  }
}

async function selectTrialFolder(page: Page) {
  const root = process.env.GATE_C_ROOT
  assert(root)
  const directory = join(root, "trial")
  await mkdir(directory)
  const x = (...args: string[]) => Bun.spawnSync(["xdotool", ...args], { timeout: 5000 })
  const folderWindow = () => x("search", "--onlyvisible", "--name", "^(Выберите папку|Choose a folder)$")
    .stdout.toString().trim()
  await expect.poll(async () => !!folderWindow() || await editor(page).isVisible(), timeout).toBe(true)
  const window = folderWindow()
  if (!window) return
  assert.match(window, /^\d+$/, "Expected one native folder picker")
  // Switch GTK from Recent to the filesystem before entering the directory.
  assert.equal(x(
    "windowfocus", "--sync", window, "sleep", "0.3", "key", "--clearmodifiers", "alt+Home",
    "sleep", "0.5", "key", "--clearmodifiers", "ctrl+l",
    "sleep", "0.25", "type", "--clearmodifiers", "--delay", "20", directory,
  ).exitCode, 0)
  await sleep(250)
  assert.equal(x("key", "Return").exitCode, 0)
}

async function scenario7(run: Run) {
  const { page, check, screenshot } = run
  const name = "Проверка строк"
  const card = (title: string) => page.getByRole("article").filter({ has: page.getByRole("heading", { name: title, exact: true }) })
  const mySkills = async () => {
    await catalog(page)
    await page.getByRole("group", { name: "Разделы каталога" }).getByRole("button", { name: "Мои", exact: true }).click(timeout)
  }
  await connect(run)
  await check("Каталог и условия комплектного действия", async () => {
    await catalog(page)
    await expect(page.getByRole("article").getByRole("heading")).toHaveText([
      "Построить сценарий Loginom", "Документировать", "Создать дашборд", "Проверить",
    ], timeout)
    await card("Документировать").getByRole("button", { name: "Запустить", exact: true }).click()
    const detail = page.getByRole("dialog", { name: "Документировать", exact: true })
    await expect(detail.getByRole("heading", { name: "Что будет разрешено" })).toBeVisible(timeout)
    await detail.getByRole("button", { name: "Закрыть", exact: true }).last().click()
    await screenshot("catalog")
  })
  await check("Создание, проба, включение и выключение своего навыка", async () => {
    await button(page, "Создать своё").click(timeout)
    await page.getByLabel("Название", { exact: true }).fill(name)
    await page.getByLabel("Когда агент его применяет", { exact: true }).fill("При проверке полноты")
    await page.getByLabel("Что делать", { exact: true }).fill("Сопоставь число строк источника и результата.")
    await button(page, "Сохранить черновик").click(timeout)
    await expect(card(name).getByText("Черновик", { exact: true })).toBeVisible(timeout)
    await card(name).getByRole("button", { name: "Попробовать", exact: true }).click()
    await selectTrialFolder(page)
    await expect(editor(page).locator('[data-mention="skill"]')).toHaveText("@" + name, timeout)
    await screenshot("trial")
    await page.locator('[data-action="composer-submit"]:visible').click(timeout)
    await expect(answer(page)).toBeVisible(timeout)
    await mySkills()
    await card(name).getByRole("button", { name: "Включить", exact: true }).click()
    await expect(card(name).getByText("Включён", { exact: true })).toBeVisible(timeout)
    await card(name).getByRole("button", { name: "Выключить", exact: true }).click()
    await expect(card(name).getByText("Выключен", { exact: true })).toBeVisible(timeout)
    await page.reload()
    await mySkills()
    await expect(card(name).getByText("Выключен", { exact: true })).toBeVisible(timeout)
    await screenshot("skill-disabled")
  })
  await check("Импорт SKILL.md как своего черновика", async () => {
    const imported = "Проверка входного порта"
    await button(page, "Создать своё").click(timeout)
    await button(page, "Из файла").click(timeout)
    await page.getByLabel("Выбрать SKILL.md", { exact: true }).setInputFiles({
      name: "SKILL.md", mimeType: "text/markdown",
      buffer: Buffer.from("---\nname: " + imported + "\ndescription: При проверке входного порта\n---\nСверь имена полей."),
    })
    await expect(page.getByLabel("Что делать", { exact: true })).toHaveValue("Сверь имена полей.")
    await button(page, "Сохранить черновик").click(timeout)
    await expect(card(imported).getByText("Не проверен Loginom", { exact: true })).toBeVisible(timeout)
    await screenshot("import")
  })
}

async function scenario8(run: Run) {
  const { page, check, screenshot } = run
  await connect(run)
  await newConversation(page)
  await turn(run, "Проверка перед сбоем.")
  await check("Сбой подставной модели и следующий успешный ход", async () => {
    run.setFault("unavailable")
    const prompt = "Ответь во время сбоя модели."
    await send(page, prompt)
    await expect.poll(() => run.modelRequests(prompt).length, timeout).toBeGreaterThan(0)
    await expect(timeline(page).getByRole("status").getByText("Агент остановился: запрос отклонён", { exact: true }))
      .toBeVisible(timeout)
    await screenshot("model-fault")
    run.setFault(undefined)
    await turn(run, "Ответь после восстановления модели.")
  })
  await check("При отключении Loginom список пакетов не показывает готовность", async () => {
    await run.loginom.close()
    await packagePicker(page)
    const picker = page.getByRole("dialog", { name: "Из Loginom", exact: true })
    await expect(picker.getByText(/Не удалось|не отвечает|недоступен|прервалась/).first()).toBeVisible(timeout)
    await screenshot("loginom-outage")
  })
}

async function scenario9(run: Run) {
  const { page, check, screenshot, mode, discoveries } = run
  const restricted = mode !== "control"
  await connect(run)
  await newConversation(page)
  await check("В каталоге моделей соблюдается машинная политика", async () => {
    await model(page).click(timeout)
    const picker = page.getByRole("dialog", { name: "Выбрать модель", exact: true })
    await expect(picker.getByText(run.modelName, { exact: true }).first()).toBeVisible(timeout)
    const external = picker.getByText("Контрольная внешняя модель", { exact: true })
    if (restricted) await expect(external).toHaveCount(0)
    else await expect(external.first()).toBeVisible(timeout)
    await screenshot("model-picker")
    await page.keyboard.press("Escape")
    await turn(run, "Ответь разрешённой моделью.")
  })
  await check("Провайдеры и мастер учитывают доступность своего сервера", async () => {
    const panel = await settings(page, "Провайдеры")
    await panel.getByRole("button", { name: "Показать больше провайдеров", exact: true }).click(timeout)
    const picker = page.getByRole("dialog", { name: "Подключить провайдера", exact: true })
    await expect(picker).toBeVisible(timeout)
    const custom = picker.getByText("Свой сервер (OpenAI-совместимый)", { exact: true })
    if (mode !== "control" && mode !== "exception") await expect(custom).toHaveCount(0)
    await screenshot("providers")
    if (mode === "control" || mode === "exception") {
      await custom.click(timeout)
      const form = page.getByRole("dialog", { name: "Свой сервер (OpenAI-совместимый)", exact: true })
      await expect(form.getByLabel("Адрес", { exact: true })).toBeVisible(timeout)
      await screenshot("provider-wizard")
    }
  })
  if (!restricted) return
  await check("Запрещённые запросы не сохраняют учётные данные", async () => {
    const key = "fixture-value"
    for (const response of [
      await run.api("/api/integration/anthropic/connect/key", { key }),
      await run.api("/api/credential", { integrationID: "anthropic", label: "Fixture", value: { type: "key", key } }),
    ]) {
      assert.equal(response.status, 400)
      assert.equal((await response.json()).kind, "integration_policy")
    }
    const credentials = await run.api("/api/credential")
    assert(credentials.ok)
    assert.deepEqual((await credentials.json()).data, [])
  })
  await check("Запрещённый адрес не достигает сервера моделей", async () => {
    const before = discoveries.length
    assert.deepEqual(await run.rpc("loginom.model-server/discover", { address: run.modelServers.denied }), {
      ok: false, issue: "modelServerDenied",
    })
    assert.equal(discoveries.length, before)
    if (mode !== "exception") return
    assert.deepEqual(await run.rpc("loginom.model-server/discover", { address: run.modelServers.allowed }), {
      ok: true, value: ["test-model"],
    })
    assert.deepEqual(discoveries.slice(before), [new URL(run.modelServers.allowed).pathname + "/models"])
  })
}

async function scenario10(run: Run) {
  const { page, check, screenshot } = run
  await connect(run)
  await newConversation(page)
  await turn(run, "Начнём собирать сценарий вместе с Loginom.")
  await check("Пакет из Loginom появился в разговоре", async () => {
    await packagePicker(page)
    const file = run.packagePath.split("/").at(-1) ?? ""
    const picker = page.getByRole("dialog", { name: "Из Loginom", exact: true })
    const row = picker.getByRole("button", { name: new RegExp(RegExp.escape(file)) })
    await row.click(timeout)
    await expect(picker).toBeHidden(timeout)
    await expect(exact(page, file).first()).toBeVisible(timeout)
    assert(run.loginom.requests.some((request) => request.path === "/package-list"))
    await screenshot("working-package")
  })
}

export const scenarios: Readonly<Record<string, (run: Run) => Promise<void>>> = {
  "1": scenario1, "4": scenario4, "7": scenario7, "8": scenario8, "9": scenario9, "10": scenario10,
}
