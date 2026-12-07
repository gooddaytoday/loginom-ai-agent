import assert from "node:assert/strict"
import { mkdir, writeFile } from "node:fs/promises"
import path from "node:path"
import { expect, type Locator, type Page } from "@playwright/test"
import { gateMessageContents, gateToolReceipts } from "../../../../packages/app/e2e/utils/gate-scenarios"
import type { serveLoginomConnection } from "../../../../packages/loginom-host/test/fixtures/loginom-connection"
import type { fixtureCredentials } from "./fixture-credentials"

export interface PolicyEvidence {
  wizard: { entry: "model" | "settings"; width: number; visible: boolean }[]
  credentials: { route: string; status: number; issue: string }[]
  allowedTurns: { width: number; requests: number }[]
}

interface Run {
  page: Page
  resize: (width: number) => Promise<void>
  restart: () => Promise<void>
  screenshot: (name: string, widths?: readonly number[]) => Promise<void>
  check: (name: string, action: () => Promise<void>) => Promise<void>
  api: (route: string, body?: unknown) => Promise<Response>
  rpc: (method: string, input?: unknown) => Promise<unknown>
  loginom: Awaited<ReturnType<typeof serveLoginomConnection>>
  credentials: ReturnType<typeof fixtureCredentials>
  phase: (name: string) => void
  root: string
  packagePath: string
  modelName: string
  modelServers: { allowed: string; denied: string }
  mode: string
  discoveries: string[]
  policyProbes: { address: string; outcome: "denied" | "allowed"; requests: number }[]
  policyEvidence: PolicyEvidence
  modelRequests: (prompt: string) => unknown[]
  readPackage: (prompt: string, operation: string) => void
  readSkillReference: (prompt: string) => void
  packageReceipts: { operation: string; status: "READY"; path: string }[]
  setModelFault: (prompt: string, kind: "rejected" | "http-503" | "sse-cut") => void
}

const editor = (page: Page) => page.locator('[data-component="composer-editor"]:visible')
const model = (page: Page) => page.locator('[data-action="composer-model"]:visible')
const button = (page: Page, name: string | RegExp) => page.getByRole("button", { name, exact: true })
const timeline = (page: Page) => page.locator('[data-slot="session-timeline-scroll"]')
const fixtureAnswer = "Ответ фикстуры."
const answer = (page: Page) => timeline(page).locator("[data-message-id]").getByText(fixtureAnswer, { exact: true })
const exact = (page: Page, text: string) => page.getByText(text, { exact: true })
const timeout = { timeout: 90_000 }

async function timelineTurn(page: Page, prompt: string) {
  const user = timeline(page).locator('[data-timeline-row="UserMessage"][data-message-id]').filter({ has: exact(page, prompt) })
  const id = await user.last().getAttribute("data-message-id", timeout)
  assert(id, "Expected the user message ID")
  return timeline(page).locator("[data-message-id=" + JSON.stringify(id) + "]")
}

async function send(page: Page, prompt: string, readyAttachment?: Locator) {
  await expect(editor(page)).toBeEditable(timeout)
  await editor(page).fill(prompt)
  await expect(editor(page)).toHaveText(prompt, timeout)
  if (readyAttachment) await expect(readyAttachment).toBeVisible(timeout)
  await page.locator('[data-action="composer-submit"]:visible').click(timeout)
}

async function turn(run: Run, prompt: string, approveLoginom = false) {
  await send(run.page, prompt)
  const rows = await timelineTurn(run.page, prompt)
  const reply = rows.getByText(fixtureAnswer, { exact: true }).first()
  if (approveLoginom) {
    const approve = button(run.page, "Разрешить один раз").last()
    await expect.poll(async () => {
      if (await approve.isVisible()) await approve.click()
      return reply.isVisible()
    }, timeout).toBe(true)
  } else {
    await expect(reply).toBeVisible(timeout)
  }
  assert(run.modelRequests(prompt).length > 0, "The user turn was not observed by test/test-model")
  return rows
}

async function sidebar(page: Page) {
  if ((page.viewportSize()?.width ?? 1280) >= 768) return
  const tabs = page.locator('[data-slot="mobile-tabs-trigger"]')
  await expect(tabs).toBeVisible(timeout)
  if ((await tabs.getAttribute("aria-expanded")) !== "true") await tabs.click(timeout)
}

async function leaveSettings(page: Page) {
  const back = button(page, "Назад в приложение")
  if (await back.isVisible()) {
    await back.click(timeout)
    await expect(page.getByTestId("settings-screen")).toBeHidden(timeout)
  }
}

async function newConversation(page: Page) {
  await leaveSettings(page)
  await sidebar(page)
  await button(page, "Новый разговор").first().click(timeout)
  await expect(timeline(page)).toBeHidden(timeout)
  await expect(editor(page)).toBeEditable(timeout)
  await expect(editor(page)).toHaveText("", timeout)
}

async function settings(page: Page, name: string) {
  const screen = page.getByTestId("settings-screen")
  if (!(await screen.isVisible())) {
    await sidebar(page)
    await button(page, /^(Настройки|Settings)$/).first().click(timeout)
  }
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
  const { user, password } = run.credentials
  run.phase("Проверка подключения Loginom")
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
  run.phase("Сохранение подключения Loginom")
  await panel.getByRole("button", { name: "Сохранить", exact: true }).click()
  await expect(panel.getByText("Подключён как " + user + " · папка /" + user, { exact: true })).toBeVisible(timeout)
  assert(run.loginom.logins.some((login) => login.username === user))
  run.phase("Работа с Desktop")
}

async function catalog(page: Page) {
  await leaveSettings(page)
  await sidebar(page)
  await page.getByRole("navigation").getByRole("button", { name: "Каталог", exact: true }).click(timeout)
  await expect(page.getByRole("heading", { name: "Каталог", exact: true })).toBeVisible(timeout)
}

async function packagePicker(page: Page) {
  await page.locator('[data-action="composer-attach"], [data-action="composer-attach-file"]').filter({ visible: true }).click(timeout)
  await page.getByRole("menuitem", { name: "Выбрать пакет из Loginom…", exact: true }).click(timeout)
}

async function scenario1(run: Run) {
  const { page, check, screenshot } = run
  await check("Модель на чистом профиле", async () => {
    await expect(button(page, "Новый разговор").first().or(editor(page).first()).first()).toBeVisible(timeout)
    if (!(await editor(page).isVisible())) await newConversation(page)
    await expect(model(page)).toContainText(run.modelName, timeout)
    await expect(page.locator('[data-component="startup-splash"], [data-component="first-launch-splash"]')).toBeHidden(timeout)
    await screenshot("first-launch")
  })
  await check("Вход в Loginom из настроек Desktop", async () => {
    await connect(run)
    await screenshot("connected")
  })
  await check("Первый разговор с CSV и запрос к test/test-model", async () => {
    await newConversation(page)
    const prompt = "Коротко расскажи, как начать анализ продаж."
    const filename = "sales-demo.csv"
    const ready = page.locator(
      '[data-component="composer-attachments"] [data-component="attachment-card"]:not([data-slot="composer-upload"] *)',
    ).getByText(filename, { exact: true })
    await page.locator('input[type="file"]').first().setInputFiles({
      name: filename,
      mimeType: "text/csv",
      buffer: Buffer.from("region,amount\nNorth,100\n"),
    })
    await expect(ready).toBeVisible(timeout)
    const [submission] = await Promise.all([
      page.waitForResponse(
        (response) =>
          response.request().method() === "POST" && /^\/api\/session\/[^/]+\/prompt$/.test(new URL(response.url()).pathname),
        timeout,
      ),
      send(page, prompt, ready),
    ])
    assert(submission.ok(), "The Desktop service did not accept the prompt")
    const rows = await timelineTurn(page, prompt)
    await expect(rows.getByText(fixtureAnswer, { exact: true }).first()).toBeVisible(timeout)

    const historyPath = new URL(submission.url()).pathname.replace(/\/prompt$/, "/message?type=user&limit=1")
    const response = await run.api(historyPath)
    assert(response.ok, "Could not read the retained user message")
    const history: unknown = await response.json()
    assert(history && typeof history === "object" && "data" in history && Array.isArray(history.data))
    const [message]: unknown[] = history.data
    expect(message).toMatchObject({
      type: "user",
      metadata: {
        displayText: prompt,
        attachments: [{ name: filename, path: expect.stringMatching(/\/sales-demo\.csv$/) }],
      },
    })
    assert(message && typeof message === "object" && "text" in message && typeof message.text === "string")
    assert(run.modelRequests(message.text).length > 0, "The user turn was not observed by test/test-model")
    await screenshot("first-answer")
  })
}

async function scenario4(run: Run) {
  const { check, screenshot } = run
  const rules = "Узлы называй по смыслу, по-русски. Перед расчётом выручки проверь пустые значения."
  const first = "Начни разговор о продажах."
  await connect(run)
  await newConversation(run.page)
  await check("До сохранения правил · 0/1", async () => {
    await turn(run, first)
    expect(gateMessageContents(run.modelRequests(first).at(-1), "system").join("\n")).not.toContain(rules)
    await expect(button(run.page, /^Работал .+ · учёл ваши инструкции$/)).toHaveCount(0)
  })
  await check("Холодный рестарт Desktop и службы с сохранёнными правилами", async () => {
    const panel = await settings(run.page, "Инструкции")
    const instructions = panel.getByRole("textbox", { name: "Инструкции", exact: true })
    await instructions.fill(rules)
    await panel.getByRole("button", { name: "Сохранить", exact: true }).click()
    await expect(panel.getByRole("status")).toHaveText("")
    await expect(instructions).toHaveValue(rules)
    await leaveSettings(run.page)
    await run.restart()
    run.phase("Старый разговор после холодного рестарта")
    const original = timeline(run.page).getByText(first, { exact: true })
    const row = run.page.locator('[data-component="home-session-row"]')
      .filter({ has: exact(run.page, "Ответ фикстуры.") })
    await expect.poll(async () => (await original.isVisible()) || (await row.isVisible()), timeout).toBe(true)
    if (!(await original.isVisible())) {
      await row.click(timeout)
    }
    await expect(original).toBeVisible(timeout)
  })
  const page = run.page
  for (const kind of ["existing", "new"]) {
    if (kind === "new") {
      await newConversation(page)
      await expect(timeline(page).getByText(first, { exact: true })).toHaveCount(0)
    }
    for (const index of [1, 2, 3]) {
      await check("Правила в запросе · " + kind + " · " + index, async () => {
        const readsPackage = index === 3
        const operation = "gate-rules-" + kind
        const prompt = readsPackage ? "Открой Продажи.lgp для проверки · " + kind : "Продолжи разговор · " + kind + " · " + index
        if (readsPackage) run.readPackage(prompt, operation)
        const rows = await turn(run, prompt, readsPackage)
        const requests = run.modelRequests(prompt)
        for (const request of requests) expect(gateMessageContents(request, "system").join("\n")).toContain(rules)
        if (!readsPackage) return
        expect(requests.flatMap(gateToolReceipts)).toContainEqual(expect.objectContaining({
          prepared: true,
          workspace: expect.objectContaining({
            operation_id: operation, status: "READY",
            package_ref: expect.objectContaining({ path: run.packagePath, persisted: true }),
          }),
        }))
        run.packageReceipts.push({ operation, status: "READY", path: run.packagePath })
        const summary = rows.getByRole("button", { name: /^Работал .+ · учёл ваши инструкции$/ })
        await expect(summary).toBeVisible(timeout)
        await summary.click()
        for (const width of [1280, 390]) {
          await run.resize(width)
          const label = rows.getByText("Учёл ваши инструкции", { exact: true })
          await expect(label).toBeVisible(timeout)
          await label.scrollIntoViewIfNeeded()
          await screenshot("rules-" + kind, [width])
        }
        await run.resize(1280)
      })
    }
  }
}

async function scenario7(run: Run) {
  const { check, screenshot } = run
  const name = "Проверка строк"
  const description = "При проверке полноты"
  const instructions = "Сопоставь число строк источника и результата."
  const imported = "Проверка входного порта"
  const folderSkill = "Проверка по справке"
  const conversationSkill = "Проверка из разговора"
  const importedInstructions = "Сверь имена полей."
  const folderInstructions = "Сверь поля по references/rules.md."
  const folderReference = "Для каждого узла сверь имена полей."
  const redactedAddress = "ann@example.test"
  const card = (title: string) => run.page.getByRole("article").filter({
    has: run.page.getByRole("heading", { name: title, exact: true }),
  })
  const mySkills = async () => {
    await catalog(run.page)
    await run.page.getByRole("group", { name: "Разделы каталога" }).getByRole("button", { name: "Мои", exact: true }).click(timeout)
  }
  const fillDraft = async (title: string, when = description) => {
    await button(run.page, "Создать своё").click(timeout)
    await run.page.getByLabel("Название", { exact: true }).fill(title)
    await run.page.getByLabel("Когда агент его применяет", { exact: true }).fill(when)
    await run.page.getByLabel("Что делать", { exact: true }).fill(instructions)
  }
  const openTrial = async (title: string) => {
    await expect(editor(run.page).locator('[data-mention="skill"]')).toHaveText("@" + title, timeout)
    await expect(run.page.getByRole("status").filter({ hasText: "Проба навыка «" + title + "»" })).toBeVisible(timeout)
  }
  await connect(run)
  run.phase("Выбор проекта по умолчанию")
  await leaveSettings(run.page)
  await sidebar(run.page)
  await button(run.page, "Главная").click(timeout)
  const project = run.page.locator('[data-component="home-project-row"]').filter({ has: exact(run.page, "Проект по умолчанию") })
  const projectDropdown = run.page.locator('[data-component="home-projects-dropdown"]')
  if (await projectDropdown.isVisible()) await projectDropdown.click(timeout)
  await expect(project).toBeVisible(timeout)
  if (await project.getAttribute("aria-current") !== "page") await project.click(timeout)
  if (await projectDropdown.isVisible()) await expect(projectDropdown).toContainText("Проект по умолчанию", timeout)
  else await expect(project).toHaveAttribute("aria-current", "page", timeout)

  await check("1 · Каталог и права комплектного действия", async () => {
    const { page } = run
    await catalog(page)
    await expect(page.getByRole("article").getByRole("heading")).toHaveText([
      "Построить сценарий Loginom", "Документировать", "Создать дашборд", "Проверить",
      "Улучшить",
      "Проверить на эталоне",
      "Сравнить версии",
      "Собрать пакет из SQL",
      "Внешнее обогащение данных",
    ], timeout)
    const tier = page.getByRole("group", { name: "Кто подготовил" })
    await tier.getByRole("button", { name: "Сообщество", exact: true }).click()
    await expect(page.getByRole("article")).toHaveCount(0, timeout)
    await tier.getByRole("button", { name: "Loginom", exact: true }).click()
    await card("Документировать").getByRole("button", { name: "Запустить", exact: true }).click()
    const detail = page.getByRole("dialog", { name: "Документировать", exact: true })
    await expect(detail.getByRole("heading", { name: "Что будет разрешено" })).toBeVisible(timeout)
    await expect(detail.getByText("Прочитать локальный пакет и создать документ встроенным генератором.", { exact: true })).toBeVisible(timeout)
    await screenshot("07-catalog")
    await detail.getByRole("button", { name: "Закрыть", exact: true }).last().click()
  })
  await check("2 · Черновик с нуля, автор и отправка на проверку", async () => {
    const { page } = run
    await fillDraft(name)
    await screenshot("07-new-skill")
    await button(page, "Сохранить черновик").click(timeout)
    await expect(card(name).getByText("Черновик", { exact: true })).toBeVisible(timeout)
    await expect(card(name).getByRole("button", { name: "Отправить на проверку", exact: true })).toBeDisabled()
    await expect(card(name).getByText("Скоро", { exact: true })).toBeVisible(timeout)
    await screenshot("07-saved-draft")
    await page.getByRole("group", { name: "Разделы каталога" }).getByRole("button", { name: "Каталог", exact: true }).click()
    await page.getByRole("group", { name: "Кто подготовил" }).getByRole("button", { name: "Свои", exact: true }).click()
    await expect(page.getByRole("article").getByRole("heading")).toHaveText([name], timeout)
  })
  await check("3 · Проба навыка в новом разговоре", async () => {
    const { page } = run
    await card(name).getByRole("button", { name: "Попробовать", exact: true }).click()
    await openTrial(name)
    await screenshot("07-skill-trial")
    await page.locator('[data-action="composer-submit"]:visible').click(timeout)
    await expect(answer(page)).toBeVisible(timeout)
    await expect(exact(page, "Применил навык «" + name + "»")).toBeVisible(timeout)
  })
  await check("4 · Обычный ход после пробы не получает её инструкции", async () => {
    const prompt = "Почему небо голубое?"
    await turn(run, prompt)
    const request = run.modelRequests(prompt).at(-1)
    expect(gateMessageContents(request, "user").concat(gateMessageContents(request, "system")).join("\n")).not.toContain(instructions)
    await screenshot("07-skill-trial-follow-up")
  })
  await check("5 · Включение, выключение и список навыков в новых разговорах", async () => {
    for (const enabled of [true, false]) {
      await mySkills()
      await card(name).getByRole("button", { name: enabled ? "Включить" : "Выключить", exact: true }).click()
      await expect(card(name).getByText(enabled ? "Включён" : "Выключен", { exact: true })).toBeVisible(timeout)
      await screenshot(enabled ? "07-enabled" : "07-disabled")
      await newConversation(run.page)
      const prompt = "Проверь доступность навыков · " + (enabled ? "включён" : "выключен")
      await turn(run, prompt)
      const guidance = gateMessageContents(run.modelRequests(prompt).at(-1), "system").join("\n")
      assert.equal(guidance.includes(description), enabled)
    }
  })
  await check("6 · Импорт SKILL.md и папки со справкой", async () => {
    const { page } = run
    await mySkills()
    await button(page, "Создать своё").click(timeout)
    await button(page, "Из файла").click(timeout)
    await page.getByLabel("Выбрать SKILL.md", { exact: true }).setInputFiles({
      name: "SKILL.md", mimeType: "text/markdown",
      buffer: Buffer.from("---\nname: " + imported + "\ndescription: При проверке входного порта\n---\n" + importedInstructions),
    })
    await expect(page.getByLabel("Что делать", { exact: true })).toHaveValue(importedInstructions)
    await button(page, "Сохранить черновик").click(timeout)
    await expect(card(imported).getByText("Не проверен Loginom", { exact: true })).toBeVisible(timeout)

    const folder = path.join(run.root, "skill-fixture")
    await mkdir(path.join(folder, "references"), { recursive: true })
    await writeFile(path.join(folder, "SKILL.md"), "---\nname: " + folderSkill + "\ndescription: При проверке справки\n---\n" + folderInstructions)
    await writeFile(path.join(folder, "references", "rules.md"), folderReference)
    await writeFile(path.join(folder, "run.sh"), "exit 0\n")
    await button(page, "Создать своё").click(timeout)
    await button(page, "Из файла").click(timeout)
    await page.getByLabel("Выбрать папку с навыком", { exact: true }).setInputFiles(folder)
    await expect(exact(page, "references/rules.md")).toBeVisible(timeout)
    await expect(exact(page, "Пропущенные файлы: run.sh")).toBeVisible(timeout)
    await screenshot("07-skill-import")
    await button(page, "Сохранить черновик").click(timeout)
    await card(folderSkill).getByRole("button", { name: "Попробовать", exact: true }).click()
    const consent = page.getByRole("dialog", { name: folderSkill })
    await expect(consent).toContainText("Loginom этот навык не проверял")
    await consent.getByRole("button", { name: "Понимаю, продолжить", exact: true }).click()
    await openTrial(folderSkill)
  })
  await check("7 · Включение и проба прямо из формы", async () => {
    const { page } = run
    await mySkills()
    await fillDraft("Включение из формы", "При сверке результатов")
    await button(page, "Включить").click(timeout)
    await expect(card("Включение из формы").getByText("Включён", { exact: true })).toBeVisible(timeout)
    await fillDraft("Проба из формы")
    await button(page, "Попробовать").click(timeout)
    await openTrial("Проба из формы")
    await page.locator('[data-action="composer-submit"]:visible').click(timeout)
    await expect(answer(page)).toBeVisible(timeout)
  })
  await check("8 · Из разговора, удаление личных данных и холодное чтение", async () => {
    const { page } = run
    run.phase("Черновик навыка из разговора")
    await button(page, "Сохранить как навык").click(timeout)
    await expect(page.getByRole("heading", { name: "Новый навык", exact: true })).toBeVisible(timeout)
    const personal = page.getByRole("listitem").filter({ has: exact(page, redactedAddress) })
    await personal.getByRole("button", { name: "Убрать", exact: true }).click(timeout)
    const draftInstructions = await page.getByLabel("Что делать", { exact: true }).inputValue()
    expect(draftInstructions).toContain("Сверь число строк")
    expect(draftInstructions).not.toContain(redactedAddress)
    await screenshot("07b-redacted")
    run.phase("Сохранение навыка из разговора")
    await button(page, "Сохранить черновик").click(timeout)
    await expect(card(conversationSkill).getByText("Из разговора", { exact: true })).toBeVisible(timeout)
    run.phase("Холодный рестарт после сохранения навыка")
    await run.restart()
    run.phase("Каталог своих навыков после холодного рестарта")
    await mySkills()
    for (const title of [conversationSkill, imported, folderSkill]) {
      await expect(card(title).getByText("Черновик", { exact: true })).toBeVisible(timeout)
    }
    await expect(card(name).getByText("Выключен", { exact: true })).toBeVisible(timeout)
    await screenshot("07b-own-catalog")
    for (const [title, expected] of [
      [name, instructions],
      [imported, importedInstructions],
      [folderSkill, folderInstructions],
      [conversationSkill, draftInstructions],
    ]) {
      run.phase("Проба после холодного рестарта · " + title)
      await mySkills()
      await card(title).getByRole("button", { name: "Попробовать", exact: true }).click(timeout)
      if (title === imported) {
        await run.page.getByRole("dialog", { name: title })
          .getByRole("button", { name: "Понимаю, продолжить", exact: true }).click(timeout)
      }
      await openTrial(title)
      const current = run.page
      const prompt = "@" + title + " Покажи на примере, как работает навык «" + title + "»."
      const previous = run.modelRequests(prompt).length
      if (title === folderSkill) run.readSkillReference(prompt)
      await current.locator('[data-action="composer-submit"]:visible').click(timeout)
      run.phase("Ответ на пробу после холодного рестарта · " + title)
      await expect(answer(current)).toBeVisible(timeout)
      run.phase("Инструкции в запросе после холодного рестарта · " + title)
      const requests = run.modelRequests(prompt).slice(previous)
      const header = '<skill_content name="' + title + '">\n# Skill: ' + title + "\n\n"
      const skill = gateMessageContents(requests[0], "user").find((content) => content.startsWith(header))
      assert(skill, "Missing saved skill in the new request: " + title)
      expect(skill).toContain(header + expected.trim() + "\n\nBase directory for this skill: ")
      expect(skill).not.toContain(redactedAddress)
      if (title === folderSkill) {
        run.phase("Чтение справки после холодного рестарта")
        const reference = skillReferenceURI(skill)
        assert(reference, "Missing saved skill reference")
        expect(requests.flatMap((request) => gateMessageContents(request, "tool"))).toContainEqual(
          expect.stringContaining("Read file " + reference + ", lines 1-1\n1: " + folderReference),
        )
      }
    }
  })
}

export function skillReferenceURI(text: string) {
  return /<file>(skill:\/\/file\.[a-f0-9]{32}\/references\/rules\.md)<\/file>/u.exec(text)?.[1]
}

async function scenario8(run: Run) {
  const { page, check, screenshot } = run
  await connect(run)
  await newConversation(page)
  await turn(run, "Проверка перед сбоем.")
  await check("Сбой подставной модели и следующий успешный ход", async () => {
    const prompt = "Ответь во время сбоя модели."
    run.setModelFault(prompt, "rejected")
    await send(page, prompt)
    await expect.poll(() => run.modelRequests(prompt).length, timeout).toBeGreaterThan(0)
    await expect(timeline(page).getByRole("status").getByText("Ход остановлен: запрос отклонён", { exact: true }))
      .toBeVisible(timeout)
    await screenshot("model-fault")
    await turn(run, "Ответь после восстановления модели.")
  })
  for (const kind of ["http-503", "sse-cut"] as const) {
    await check("Сбой потока модели · " + kind, async () => {
      const prompt = "Подготовь ответ во время сбоя · " + kind
      run.setModelFault(prompt, kind)
      await send(page, prompt)
      const rows = await timelineTurn(page, prompt)
      const reply = rows.getByText(fixtureAnswer, { exact: true }).first()
      const retry = rows.locator('[data-slot="session-turn-retry-info"]')
        .filter({ hasText: /Модель занята — повторю через [1-9]\d* с · попытка \d+/ })
      run.phase("Строка повтора · " + kind)
      await expect(retry).toBeVisible(timeout)
      await expect(reply).not.toBeVisible()
      await screenshot("model-" + kind + "-waiting", [1280])
      await expect(reply).toBeVisible(timeout)
      expect(run.modelRequests(prompt).length).toBeGreaterThanOrEqual(2)
      await turn(run, "Ответь в том же разговоре после сбоя · " + kind)
      await screenshot("model-" + kind + "-recovered")
    })
  }
  await check("При отключении Loginom список пакетов не показывает готовность", async () => {
    await run.loginom.close()
    await packagePicker(page)
    const picker = page.getByRole("dialog", { name: "Из Loginom", exact: true })
    await expect(picker.getByText(/Не удалось|не отвечает|недоступен|прервалась/).first()).toBeVisible(timeout)
    await screenshot("loginom-outage")
  })
}

async function scenario9(run: Run) {
  const { page, check, screenshot, mode, discoveries, policyProbes, policyEvidence } = run
  const restricted = mode !== "control"
  const canOpenWizard = mode === "control" || mode === "exception"
  await connect(run)
  const modelPicker = page.getByRole("dialog", { name: "Выбрать модель", exact: true })
  const providers = page.getByRole("dialog", { name: "Подключить провайдера", exact: true })
  const wizardName = "Свой сервер (OpenAI-совместимый)"
  for (const width of [1280, 390]) {
    await run.resize(width)
    await newConversation(page)
    await check("Выбор модели и разрешённый запрос · " + width, async () => {
      await model(page).click(timeout)
      await expect(modelPicker.getByText(run.modelName, { exact: true }).first()).toBeVisible(timeout)
      const external = modelPicker.getByText("Контрольная внешняя модель", { exact: true })
      if (restricted) await expect(external).toHaveCount(0)
      else await expect(external.first()).toBeVisible(timeout)
      await screenshot("model-picker", [width])
      await page.keyboard.press("Escape")
      const prompt = "Ответь разрешённой моделью. Ширина " + width + "."
      await turn(run, prompt)
      policyEvidence.allowedTurns.push({ width, requests: run.modelRequests(prompt).length })
    })
    for (const entry of ["model", "settings"] as const) {
      await check("Мастер своего сервера · " + entry + " · " + width, async () => {
        if (entry === "model") {
          await model(page).click(timeout)
          await button(page, "Подключить модель…").and(modelPicker.getByRole("button")).click(timeout)
        } else {
          const panel = await settings(page, "Провайдеры")
          await panel.getByRole("button", { name: "Показать больше провайдеров", exact: true }).click(timeout)
        }
        await expect(providers).toBeVisible(timeout)
        const custom = providers.getByText(wizardName, { exact: true })
        if (canOpenWizard) await expect(custom).toBeVisible(timeout)
        else await expect(custom).toHaveCount(0)
        policyEvidence.wizard.push({ entry, width, visible: await custom.isVisible() })
        await screenshot(entry + "-providers", [width])
        if (canOpenWizard) {
          await custom.click(timeout)
          const form = page.getByRole("dialog", { name: wizardName, exact: true })
          await form.getByLabel("Адрес", { exact: true }).fill(run.modelServers.allowed, timeout)
          await form.getByRole("button", { name: "Найти модели", exact: true }).click(timeout)
          await expect(form.getByRole("radio", { name: "test-model", exact: true })).toBeChecked(timeout)
          await screenshot(entry + "-wizard", [width])
          await page.keyboard.press("Escape")
          await expect(form).toBeHidden(timeout)
        }
        if (await providers.isVisible()) await page.keyboard.press("Escape")
        await expect(providers).toBeHidden(timeout)
        if (await modelPicker.isVisible()) await page.keyboard.press("Escape")
        await expect(modelPicker).toBeHidden(timeout)
      })
    }
  }
  if (!restricted) return
  await check("Запрещённые запросы не сохраняют учётные данные", async () => {
    const key = "fixture-value"
    const before = discoveries.length
    for (const [route, body] of [
      ["/api/integration/anthropic/connect/key", { key }],
      ["/api/credential", { integrationID: "anthropic", label: "Fixture", value: { type: "key", key } }],
    ] as const) {
      const response = await run.api(route, body)
      assert.equal(response.status, 400)
      const { kind } = await response.json()
      assert.equal(kind, "integration_policy")
      policyEvidence.credentials.push({ route, status: response.status, issue: kind })
    }
    assert.equal(discoveries.length, before)
    const credentials = await run.api("/api/credential")
    assert(credentials.ok)
    assert.deepEqual((await credentials.json()).data, [])
  })
  await check("Discovery соблюдает пересечение правил и точечное исключение", async () => {
    const deny = async (address: string) => {
      const before = discoveries.length
      assert.deepEqual(await run.rpc("loginom.model-server/discover", { address }), {
        ok: false, issue: "modelServerDenied",
      })
      assert.equal(discoveries.length, before)
      policyProbes.push({ address, outcome: "denied", requests: 0 })
    }
    await deny(run.modelServers.denied)
    if (mode === "overlap") await deny(run.modelServers.allowed)
    if (mode !== "exception") return
    const before = discoveries.length
    assert.deepEqual(await run.rpc("loginom.model-server/discover", { address: run.modelServers.allowed }), {
      ok: true, value: ["test-model"],
    })
    assert.deepEqual(discoveries.slice(before), [new URL(run.modelServers.allowed).pathname + "/models"])
    policyProbes.push({ address: run.modelServers.allowed, outcome: "allowed", requests: 1 })
  })
}

async function scenario10(run: Run) {
  const { page, check, screenshot } = run
  await connect(run)
  await newConversation(page)
  await check("Выбор вложения в Desktop", async () => {
    await packagePicker(page)
    const file = run.packagePath.split("/").at(-1) ?? ""
    const picker = page.getByRole("dialog", { name: "Из Loginom", exact: true })
    const row = picker.getByRole("button", { name: new RegExp(RegExp.escape(file)) })
    await row.click(timeout)
    await expect(picker).toBeHidden(timeout)
    await expect(exact(page, file).first()).toBeVisible(timeout)
    assert(run.loginom.requests.some((request) => request.path === "/package-list"))
    const actions = page.getByRole("group", { name: "Что сделать с пакетом", exact: true })
    await expect(actions.getByRole("button", { name: "Выбрать файл с компьютера", exact: true })).toBeVisible(timeout)
    await screenshot("attachment-selection")
  })
}

export const scenarios: Readonly<Record<string, (run: Run) => Promise<void>>> = {
  "1": scenario1, "4": scenario4, "7": scenario7, "8": scenario8, "9": scenario9, "10": scenario10,
}
