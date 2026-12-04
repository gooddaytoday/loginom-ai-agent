import { expect, test, type Locator, type Page } from "@playwright/test"
import { mkdir, writeFile } from "node:fs/promises"
import path from "node:path"
import { Schema } from "effect"
import {
  catalogSkill,
  gatePrompts,
  gateRestart,
  gateSkill,
  packagePath,
  salesCsv,
  salesFile,
  uploadPath,
} from "../../../server/test/fixture/loginom-gate-scenarios"
import { gateScreenshot, withLoginomGate } from "../utils/loginom-gate"
import { recordNotifications } from "../utils/notifications"

const savedSkill = Schema.decodeUnknownSync(
  Schema.Struct({
    output: Schema.Struct({ id: Schema.String }),
  }),
)

async function openCatalog(page: Page, title: string) {
  const tabs = page.locator('[data-slot="mobile-tabs-trigger"]')

  if (await tabs.isVisible()) await tabs.click()
  await page.getByRole("navigation").getByRole("button", { name: title, exact: true }).click()
  await expect(page.getByRole("heading", { name: title, exact: true })).toBeVisible()
}

async function startOrdinaryConversation(page: Page) {
  const tabs = page.locator('[data-slot="mobile-tabs-trigger"]')

  if (await tabs.isVisible()) await tabs.click()
  await page.getByRole("button", { name: "Новый разговор", exact: true }).first().click()
  await expect(page).toHaveURL(/\/new-session\?draftId=/)
}

async function openTrial(page: Page, editor: Locator) {
  const picker = page.getByRole("dialog", { name: "Открыть проект", exact: true })
  await expect(picker.or(editor).first()).toBeVisible()

  if (await picker.isVisible()) {
    await picker.getByRole("treeitem", { name: "workspace", exact: true }).click()
    await picker.getByRole("button", { name: "Выбрать папку", exact: true }).click()
  }

  await expect(page).toHaveURL(/\/new-session\?draftId=/)
}

test("E9 · Черновик из каталога сохраняет сообщения разговора", async ({ page, baseURL }, info) => {
  test.setTimeout(120_000)
  if (!baseURL) throw new Error("Missing Playwright app URL")
  if ((page.viewportSize()?.width ?? 0) > 390) await page.setViewportSize({ width: 1440, height: 900 })

  await withLoginomGate({ page, baseURL, scenario: "e9", info }, async (gate) => {
    const conversation = page.url()
    const button = (name: string) => page.getByRole("button", { name, exact: true })
    const instructions = page.getByRole("textbox", { name: "Что делать", exact: true })
    const openPicker = async () => {
      await openCatalog(page, "Каталог")
      await button("Создать своё").click()
      const fromConversation = button("Из разговора")
      await expect(fromConversation).toBeVisible()
      await fromConversation.click()
      await expect(page.getByRole("heading", { name: "Из какого разговора" })).toBeVisible()
    }

    await openPicker()
    await expect(page.getByText("Завершённых разговоров пока нет. Можно начать с нуля.")).toBeVisible()
    await gateScreenshot(page, info, "e9-empty")
    await page.goto(conversation)
    await expect(gate.editor).toBeEditable()
    await gate.editor.fill(gatePrompts.skillContext)
    await gate.submitTurn()
    await expect(page.getByText(gateSkill.answer, { exact: true })).toBeVisible()
    const before = await gate.messages()
    expect(JSON.stringify(before)).toContain(gatePrompts.skillContext)
    expect(JSON.stringify(before)).toContain(gateSkill.answer)

    await openPicker()
    const source = page.getByRole("button", { name: /Шлюз C · e9/ })
    await expect(source).toBeVisible()
    await gateScreenshot(page, info, "e9-picker")
    const visibleBefore = await gate.sessions()
    const archivedBefore = await gate.sessions("?archived=true")
    const prompted = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    await page.route(/\/api\/session\/[^/]+\/prompt$/, async (route) => {
      prompted.resolve()
      await release.promise
      await route.continue()
    }, { times: 1 })
    await source.click()

    try {
      await prompted.promise
      expect(await gate.sessions()).toEqual(visibleBefore)
      expect(await gate.sessions("?archived=true")).toEqual(archivedBefore)
    } finally {
      release.resolve()
    }

    await expect(page.getByRole("textbox", { name: "Название", exact: true })).toHaveValue(gateSkill.draft.name)
    await expect(page.getByRole("textbox", { name: "Когда агент его применяет", exact: true })).toHaveValue(
      gateSkill.draft.description,
    )
    await expect(instructions).toHaveValue(gateSkill.draft.instructions)
    await expect(instructions).toBeEditable()
    await instructions.scrollIntoViewIfNeeded()
    await gateScreenshot(page, info, "e9-draft")
    expect(await gate.messages()).toEqual(before)

    const remove = (value: string) => page.getByRole("listitem")
      .filter({ has: page.getByText(value, { exact: true }) })
      .getByRole("button", { name: "Убрать", exact: true })
    await remove("ann@example.test").click()
    const redacted = gateSkill.draft.instructions.replace(" на ann@example.test", "")
    await expect(instructions).toHaveValue(redacted)
    await expect(remove("joann@example.test")).toBeVisible()
    await gateScreenshot(page, info, "e9-redacted")
    await instructions.fill(redacted + "\n" + gateSkill.trialInstruction)

    await button("Попробовать").click()
    await openTrial(page, gate.editor)
    await expect(page.getByText(`Проба навыка «${gateSkill.draft.name}»`, { exact: true })).toBeVisible()
    await gate.submit.click()
    await expect(page.getByText(catalogSkill.tryReply, { exact: true })).toBeVisible()
    await gateScreenshot(page, info, "e9-trial")

    await openCatalog(page, "Каталог")
    await button("Мои").click()
    const saved = page.getByRole("article").filter({ has: page.getByRole("heading", { name: gateSkill.draft.name }) })
    await expect(saved.getByText("Из разговора", { exact: true })).toBeVisible()
    await expect(saved.getByText("Черновик", { exact: true })).toBeVisible()
    await gateScreenshot(page, info, "e9-mine")
    await page.reload()
    await button("Мои").click()
    await expect(saved).toBeVisible()
    await page.goto(conversation)
    await expect(page.getByText(gateSkill.answer, { exact: true })).toBeVisible()
    expect(await gate.messages()).toEqual(before)
  })
})

test("7б · Сохранить навык из разговора", async ({ page, baseURL }, info) => {
  if (!baseURL) throw new Error("Missing Playwright app URL")
  await withLoginomGate({ page, baseURL, scenario: "7b", info }, async (gate) => {
    await gate.editor.fill(gatePrompts.skillContext)
    await gate.submit.click()
    await expect(page.getByText(gateSkill.answer, { exact: true })).toBeVisible()
    const create = page.getByRole("button", { name: "Сохранить как навык", exact: true })
    await create.click()
    await expect(page.getByText("Не удалось подготовить черновик навыка. Попробуйте ещё раз.", { exact: true })).toBeVisible()
    await create.click()

    await expect(page.getByRole("heading", { name: "Новый навык", exact: true })).toBeVisible()
    await expect(page.getByRole("button", { name: "Из разговора", exact: true })).toHaveAttribute(
      "aria-pressed",
      "true",
    )
    const name = page.getByRole("textbox", { name: "Название", exact: true })
    const description = page.getByRole("textbox", { name: "Когда агент его применяет", exact: true })
    const instructions = page.getByRole("textbox", { name: "Что делать", exact: true })
    await expect(name).toHaveValue(gateSkill.draft.name)
    await expect(description).toHaveValue(gateSkill.draft.description)
    await expect(instructions).toHaveValue(gateSkill.draft.instructions)

    const remove = (value: string) =>
      page
        .getByRole("listitem")
        .filter({ has: page.getByText(value, { exact: true }) })
        .getByRole("button", { name: "Убрать", exact: true })

    const save = page.getByRole("button", { name: "Сохранить черновик", exact: true })
    await remove("Продажи.lgp").click()
    await remove("ann@example.test").click()
    await expect(instructions).toHaveValue(
      "Задай условие и проверь оба выхода.\nОтправь отчёт и копию на joann@example.test.\n\nПример из разговора.",
    )
    await expect(remove("joann@example.test")).toBeVisible()
    await expect(save).toBeEnabled()
    await name.fill("solo@example.test")
    await remove("solo@example.test").click()
    await expect(name).toHaveValue("")
    await expect(save).toBeDisabled()

    const edited = "Проверка результатов фильтра"
    await name.fill(edited)
    const report = String.raw`C:\Program Files\Work\report.csv`
    await instructions.fill(
      "Проверь итоговую сумму и отправь отчёт на ann@example.test:\n" +
      `Сверь число строк в ${report}, затем сравни колонки.`,
    )
    await remove("ann@example.test").click()
    await expect(instructions).toHaveValue(
      "Проверь итоговую сумму и отправь отчёт:\n" +
      `Сверь число строк в ${report}, затем сравни колонки.`,
    )
    await remove(report).click()
    const remaining = "Проверь итоговую сумму и отправь отчёт:\nСверь число строк, затем сравни колонки."
    await expect(instructions).toHaveValue(remaining)

    const archive = String.raw`C:\Work\archive`
    const programFiles = String.raw`C:\Program Files`
    await instructions.fill(`${remaining}\nОткрой ${archive} и сравни с backup.csv.\nПроверь каталог ${programFiles}.`)
    await expect(remove("backup.csv")).toBeVisible()
    await remove(archive).click()
    await expect(remove("backup.csv")).toBeVisible()
    await remove(programFiles).click()

    const savedInstructions = `${remaining}\nОткрой и сравни с backup.csv.\nПроверь каталог.`
    await expect(instructions).toHaveValue(savedInstructions)

    const created = page.waitForResponse(
      (response) => new URL(response.url()).pathname === "/api/rpc/loginom.own-skills/create" && response.ok(),
    )

    await expect(save).toBeEnabled()
    await instructions.scrollIntoViewIfNeeded()
    await gateScreenshot(page, info, "07b-redacted")
    await save.click()

    expect((await created).request().postDataJSON()).toMatchObject({ input: { draft: { instructions: savedInstructions } } })

    await expect(page.getByRole("heading", { name: "Каталог", exact: true })).toBeVisible()
    const saved = page.getByRole("article").filter({ has: page.getByRole("heading", { name: edited, exact: true }) })
    await expect(saved.getByText("Из разговора", { exact: true })).toBeVisible()
    await expect(saved.getByText("Черновик", { exact: true })).toBeVisible()
    await expect(page.getByRole("heading", { name: gateSkill.draft.name, exact: true })).toHaveCount(0)
    await page.reload()
    await expect(saved).toBeVisible()

    await saved.getByRole("button", { name: "Изменить", exact: true }).click()
    await expect(instructions).toHaveValue(savedInstructions)
    const revisedInstructions = savedInstructions + "\nСверь типы колонок."
    await instructions.fill(revisedInstructions)
    await page.getByRole("button", { name: "Сохранить", exact: true }).click()
    await expect(saved.getByText("Из разговора", { exact: true })).toBeVisible()
    await saved.getByRole("button", { name: "Изменить", exact: true }).click()
    await expect(instructions).toHaveValue(revisedInstructions)
    await page.getByRole("main").getByRole("button", { name: "Мои", exact: true }).click()
    expect((await gate.status()).calls).toEqual([])
    await gateScreenshot(page, info, "07b-own-catalog")
  })
})

test("7б · В разговоре дашборда нет действия сохранения навыка", async ({ page, baseURL }, info) => {
  if (!baseURL) throw new Error("Missing Playwright app URL")
  await withLoginomGate({ page, baseURL, scenario: "7b", info, dashboard: true }, async (gate) => {
    await gate.editor.fill(gatePrompts.skillContext)
    await gate.submit.click()
    await expect(page.getByText(gateSkill.answer, { exact: true })).toBeVisible()
    await expect(gate.submit).toBeDisabled()
    await page.reload()
    await expect(page.getByText(gateSkill.answer, { exact: true })).toBeVisible()
    await expect(page.getByRole("button", { name: "Сохранить как навык", exact: true })).toHaveCount(0)
    await gateScreenshot(page, info, "07b-dashboard")
  })
})

test("7 · Каталог и своё", async ({ page, baseURL }, info) => {
  test.setTimeout(120_000)

  if (!baseURL) throw new Error("Missing Playwright app URL")
  await withLoginomGate({ page, baseURL, scenario: "7", info }, async (gate) => {
    await test.step("Открыть каталог и карточку комплектного действия", async () => {
      await openCatalog(page, "Каталог")
      const cards = page.getByRole("article")

      for (const name of ["Построить сценарий Loginom", "Документировать", "Создать дашборд", "Проверить"]) {
        await expect(cards.getByRole("heading", { name, exact: true })).toBeVisible()
      }

      await expect(page.getByRole("button", { name: "Создать своё", exact: true })).toBeEnabled()
      await gateScreenshot(page, info, "07-catalog")

      const tier = page.getByRole("group", { name: "Кто подготовил" })
      await tier.getByRole("button", { name: "Сообщество", exact: true }).click()
      await expect(cards).toHaveCount(0)
      await expect(page.getByText("Ничего не нашлось", { exact: true })).toBeVisible()
      await tier.getByRole("button", { name: "Loginom", exact: true }).click()

      const card = cards.filter({ has: page.getByRole("heading", { name: "Документировать", exact: true }) })
      await card.getByRole("button", { name: "Запустить", exact: true }).click()
      const detail = page.getByRole("dialog", { name: "Документировать", exact: true })
      await expect(detail.getByRole("heading", { name: "Что будет разрешено" })).toBeVisible()
      await expect(detail.getByText("Подготовлено и поддерживается Loginom.", { exact: true })).toBeVisible()
      await expect(
        detail.getByText("Прочитать локальный пакет и создать документ встроенным генератором.", { exact: true }),
      ).toBeVisible()
      await detail.getByRole("button", { name: "Закрыть", exact: true }).last().click()
    })
    await test.step.skip("В-49, этап E (контекст LAB-2181) · подтвердить установку элемента сообщества", async () => {})

    const skillCard = (name = catalogSkill.name) =>
      page.getByRole("article").filter({ has: page.getByRole("heading", { name, exact: true }) })

    const button = (name: string) => page.getByRole("button", { name, exact: true })

    await test.step("Создать черновик с нуля и найти его по автору", async () => {
      await button("Создать своё").click()
      await expect(page.getByRole("heading", { name: "Новый навык", exact: true })).toBeVisible()
      await page.getByLabel("Название", { exact: true }).fill(catalogSkill.name)
      await page.getByLabel("Когда агент его применяет", { exact: true }).fill(catalogSkill.description)
      await page.getByLabel("Что делать", { exact: true }).fill(catalogSkill.instructions)
      await expect(button("Попробовать")).toBeEnabled()
      await expect(button("Включить")).toBeEnabled()
      await gateScreenshot(page, info, "07-new-skill")
      await button("Сохранить черновик").click()
      await expect(skillCard().getByText("Черновик", { exact: true })).toBeVisible()
      await expect(
        page.getByRole("group", { name: "Разделы каталога" }).getByRole("button", { name: "Мои", exact: true }),
      ).toHaveAttribute("aria-pressed", "true")
      await expect(skillCard().getByRole("button", { name: "Отправить на проверку" })).toBeDisabled()
      await expect(skillCard().getByText("Скоро")).toBeVisible()
      await gateScreenshot(page, info, "07-saved-draft")
      await page.getByRole("group", { name: "Разделы каталога" }).getByRole("button", { name: "Каталог" }).click()
      await page.getByRole("group", { name: "Кто подготовил" }).getByRole("button", { name: "Свои" }).click()
      await expect(page.getByRole("article").getByRole("heading")).toHaveText([catalogSkill.name])
    })

    await test.step("Попробовать черновик в отдельном разговоре", async () => {
      await skillCard().getByRole("button", { name: "Попробовать" }).click()
      await openTrial(page, gate.editor)
      await expect(gate.editor.locator('[data-mention="skill"]')).toHaveText(`@${catalogSkill.name}`)
      await expect(gate.editor).toContainText("Покажи на примере, как работает навык")
      await expect(page.getByRole("status").filter({ hasText: `Проба навыка «${catalogSkill.name}»` })).toBeVisible()
      await gateScreenshot(page, info, "07-skill-trial")
      await gate.submit.click()
      await expect(page.getByText(catalogSkill.tryReply, { exact: true })).toBeVisible()
      await expect(page.getByText(`Применил навык «${catalogSkill.name}»`, { exact: true })).toBeVisible()
      await expect(page.getByText(`Проба навыка «${catalogSkill.name}»`, { exact: true })).toHaveCount(0)
    })

    await test.step("Задать обычный вопрос в том же разговоре после пробы", async () => {
      await gate.editor.fill(catalogSkill.followUp)
      await gate.submit.click()
      await expect(page.getByText(catalogSkill.followUpReply, { exact: true })).toBeVisible()
      await gateScreenshot(page, info, "07-skill-trial-follow-up")
    })

    await test.step("Сверить доступность навыка в новых разговорах после включения и выключения", async () => {
      await openCatalog(page, "Каталог")
      const enable = skillCard().getByRole("button", { name: "Включить" })

      await expect(enable).toBeEnabled()
      const release = Promise.withResolvers<void>()
      const requested = Promise.withResolvers<void>()

      await page.route(
        (url) => url.pathname === "/api/rpc/loginom.own-skills/list",
        async (route) => {
          requested.resolve()
          await release.promise
          await route.continue()
        },
        { times: 1 },
      )

      try {
        await enable.click()
        await requested.promise
        await expect(page.getByRole("heading", { name: "Каталог", exact: true })).toBeVisible()
        await expect(skillCard().getByText("Черновик", { exact: true })).toBeVisible()
      } finally {
        release.resolve()
      }

      await expect(skillCard().getByText("Включён", { exact: true })).toBeVisible()
      await gateScreenshot(page, info, "07-own-enabled")
      await startOrdinaryConversation(page)
      await gate.editor.fill(catalogSkill.enabled)
      await gate.submit.click()
      await expect(page.getByText(catalogSkill.enabledReply, { exact: true })).toBeVisible()

      await openCatalog(page, "Каталог")
      await skillCard().getByRole("button", { name: "Выключить" }).click()
      await expect(skillCard().getByText("Выключен", { exact: true })).toBeVisible()
      await page.reload()
      await expect(skillCard().getByText("Выключен", { exact: true })).toBeVisible()
      await startOrdinaryConversation(page)
      await gate.editor.fill(catalogSkill.disabled)
      await gate.submit.click()
      await expect(page.getByText(catalogSkill.disabledReply, { exact: true })).toBeVisible()
    })

    await test.step("Импортировать SKILL.md и папку со справкой", async () => {
      await openCatalog(page, "Каталог")
      await button("Создать своё").click()
      await button("Из файла").click()
      const input = page.getByLabel("Выбрать SKILL.md", { exact: true })
      await input.setInputFiles({
        name: "SKILL.md",
        mimeType: "text/markdown",
        buffer: Buffer.from("# Нет метаданных"),
      })
      await expect(page.getByRole("alert")).toContainText("Не удалось прочитать навык")
      await input.setInputFiles({
        name: "SKILL.md",
        mimeType: "text/markdown",
        buffer: Buffer.from(
          "---\nname: Проверка входа\ndescription: При проверке входного порта\n---\nСверь имена полей.",
        ),
      })
      await expect(page.getByLabel("Что делать", { exact: true })).toHaveValue("Сверь имена полей.")
      await button("Сохранить черновик").click()
      await expect(skillCard("Проверка входа").getByText("Не проверен Loginom", { exact: true })).toBeVisible()

      await button("Создать своё").click()
      await button("Из файла").click()
      const folder = info.outputPath("skill-folder")
      await mkdir(path.join(folder, "references"), { recursive: true })
      await Promise.all([
        writeFile(
          path.join(folder, "SKILL.md"),
          `---\nname: ${catalogSkill.imported}\ndescription: При проверке сценария\n---\n${catalogSkill.importedInstructions}`,
        ),
        writeFile(path.join(folder, "references", "rules.md"), catalogSkill.folderReference),
        writeFile(path.join(folder, "run.sh"), "exit 0"),
      ])
      await page.getByLabel("Выбрать папку с навыком", { exact: true }).setInputFiles(folder)
      await expect(page.getByText("references/rules.md", { exact: true })).toBeVisible()
      await expect(page.getByText("Пропущенные файлы: run.sh", { exact: true })).toBeVisible()
      await gateScreenshot(page, info, "07-skill-import")
      await button("Сохранить черновик").click()
      await skillCard(catalogSkill.imported).getByRole("button", { name: "Попробовать" }).click()
      const consent = page.getByRole("dialog", { name: catalogSkill.imported })
      await expect(consent).toContainText("Loginom этот навык не проверял")
      await consent.getByRole("button", { name: "Понимаю, продолжить" }).click()
      await openTrial(page, gate.editor)
      await expect(gate.editor.locator('[data-mention="skill"]')).toHaveText(`@${catalogSkill.imported}`)
      await gate.submit.click()
      await expect(page.getByText(catalogSkill.folderReply, { exact: true })).toBeVisible()
      await expect(page.getByText(`Применил навык «${catalogSkill.imported}»`, { exact: true })).toBeVisible()

      await startOrdinaryConversation(page)
      await gate.editor.fill(catalogSkill.unrelatedRead)
      await gate.submit.click()
      await expect(page.getByText(catalogSkill.unrelatedReadReply, { exact: true })).toBeVisible()
    })
    await test.step("Запустить действия прямо из формы", async () => {
      await openCatalog(page, "Каталог")
      await button("Создать своё").click()
      await page.getByLabel("Название", { exact: true }).fill("Enable from the form")
      await page.getByLabel("Когда агент его применяет", { exact: true }).fill("During validation")
      await page.getByLabel("Что делать", { exact: true }).fill("Check the field names.")
      await button("Включить").click()
      await expect(skillCard("Enable from the form").getByText("Включён", { exact: true })).toBeVisible()

      await button("Создать своё").click()
      await page.getByLabel("Название", { exact: true }).fill("Try from the form")
      await page.getByLabel("Когда агент его применяет", { exact: true }).fill("During validation")
      await page.getByLabel("Что делать", { exact: true }).fill("Check the field types.")
      await button("Попробовать").click()
      await openTrial(page, gate.editor)
      await expect(page.getByText("Проба навыка «Try from the form»", { exact: true })).toBeVisible()
    })
  })
})

test("7 · В-76 hides a saved scratch skill and disables its actions", async ({ page, baseURL }, info) => {
  if (!baseURL) throw new Error("Missing Playwright app URL")

  await withLoginomGate({ page, baseURL, scenario: "7", info, denyOwnSkills: true }, async (gate) => {
    await openCatalog(page, "Каталог")
    await page.getByRole("button", { name: "Создать своё", exact: true }).click()
    await page.getByLabel("Название", { exact: true }).fill(catalogSkill.name)
    await page.getByLabel("Когда агент его применяет", { exact: true }).fill(catalogSkill.description)
    await page.getByLabel("Что делать", { exact: true }).fill(catalogSkill.instructions)
    await expect(page.getByRole("button", { name: "Сохранить черновик", exact: true })).toBeEnabled()
    await expect(page.getByRole("button", { name: "Включить", exact: true })).toBeDisabled()
    await expect(page.getByRole("button", { name: "Попробовать", exact: true })).toBeDisabled()

    const created = page.waitForResponse(
      (response) => new URL(response.url()).pathname === "/api/rpc/loginom.own-skills/create" && response.ok(),
    )

    await page.getByRole("button", { name: "Сохранить черновик", exact: true }).click()

    const response = await created
    const { output } = savedSkill(await response.json())
    const use = new URL(response.url())
    use.pathname = "/api/rpc/loginom.own-skills/use"

    for (const action of ["enable", "try"]) {
      const result = await page.request.post(use.href, { data: { input: { id: output.id, action, accept: false } } })
      expect(result.status()).toBe(400)
      expect(await result.json()).toMatchObject({ type: "blocked" })
    }

    const card = page.getByRole("article").filter({ has: page.getByRole("heading", { name: catalogSkill.name }) })
    await expect(card.getByText("Выключен администратором", { exact: true })).toBeVisible()
    await expect(card.getByRole("button", { name: "Включить", exact: true })).toBeDisabled()
    await expect(card.getByRole("button", { name: "Попробовать", exact: true })).toBeDisabled()
    await gateScreenshot(page, info, "07-skill-policy")
    await startOrdinaryConversation(page)
    await gate.editor.fill(catalogSkill.disabled)
    await gate.submit.click()
    await expect(page.getByText(catalogSkill.disabledReply, { exact: true })).toBeVisible()
  })
})

test("7 · a lost save response can be retried with edits and enable", async ({ page, baseURL }, info) => {
  if (!baseURL) throw new Error("Missing Playwright app URL")

  await withLoginomGate({ page, baseURL, scenario: "7", info }, async () => {
    await openCatalog(page, "Каталог")
    await page.getByRole("button", { name: "Создать своё", exact: true }).click()
    await page.getByLabel("Название", { exact: true }).fill("Skill with a lost response")
    const description = page.getByLabel("Когда агент его применяет", { exact: true })
    await description.fill("Before validating the data.")
    await page.getByLabel("Что делать", { exact: true }).fill("Check the field types.")

    const endpoint = (url: URL) => url.pathname === "/api/rpc/loginom.own-skills/create"

    async function dropNextSave() {
      const lost = Promise.withResolvers<{ url: string; body: string; id: string }>()
      await page.route(
        endpoint,
        async (route) => {
          const result = await route.fetch()
          expect(result.status()).toBe(200)
          const { output } = savedSkill(await result.json())
          const body = route.request().postData()

          if (!body) throw new Error("Missing save request body")
          lost.resolve({ url: result.url(), body, id: output.id })
          await route.abort()
        },
        { times: 1 },
      )

      return { result: lost.promise }
    }

    const lost = await dropNextSave()
    const save = page.getByRole("button", { name: "Сохранить черновик", exact: true })
    await save.click()
    const first = await lost.result
    await expect(page.getByRole("alert")).toContainText("Не удалось сохранить навык")

    const repeated = page.waitForResponse((response) => endpoint(new URL(response.url())) && response.ok())
    await save.click()
    expect(savedSkill(await (await repeated).json()).output.id).toBe(first.id)

    const card = page
      .getByRole("article")
      .filter({ has: page.getByRole("heading", { name: "Skill with a lost response" }) })

    await expect(card).toHaveCount(1)
    await expect(card.getByText("Черновик", { exact: true })).toBeVisible()

    await page.getByRole("button", { name: "Создать своё", exact: true }).click()
    await page.getByLabel("Название", { exact: true }).fill("Edited after a lost response")
    await description.fill("Before checking column names.")
    await page.getByLabel("Что делать", { exact: true }).fill("Check the field names.")
    const lostEdit = await dropNextSave()
    await save.click()
    const earlier = await lostEdit.result
    await expect(page.getByRole("alert")).toContainText("Не удалось сохранить навык")

    await description.fill("When validating the output columns.")
    const enabled = page.waitForResponse((response) => endpoint(new URL(response.url())) && response.ok())
    await page.getByRole("button", { name: "Включить", exact: true }).click()
    expect(savedSkill(await (await enabled).json()).output.id).toBe(earlier.id)

    const edited = page
      .getByRole("article")
      .filter({ has: page.getByRole("heading", { name: "Edited after a lost response" }) })

    await expect(edited).toHaveCount(1)
    await expect(edited.getByText("When validating the output columns.", { exact: true })).toBeVisible()
    await expect(edited.getByText("Включён", { exact: true })).toBeVisible()

    const replay = await page.request.post(earlier.url, {
      data: earlier.body,
      headers: { "content-type": "application/json" },
    })

    expect(replay.status()).toBe(400)
    expect(await replay.json()).toMatchObject({ type: "stale" })
    await page.reload()
    await expect(edited).toHaveCount(1)
    await expect(edited.getByText("When validating the output columns.", { exact: true })).toBeVisible()
    await expect(edited.getByText("Включён", { exact: true })).toBeVisible()
    await gateScreenshot(page, info, "07-skill-retry")
  })
})

test("E8 · локальный цикл навыка в «Моих»", async ({ page, baseURL }, info) => {
  test.setTimeout(120_000)
  if (!baseURL) throw new Error("Missing Playwright app URL")
  if (page.viewportSize()?.width === 1280) await page.setViewportSize({ width: 1440, height: 900 })

  await withLoginomGate({ page, baseURL, scenario: "7", info }, async (gate) => {
    const button = (name: string) => page.getByRole("button", { name, exact: true })
    const card = (name: string) =>
      page.getByRole("article").filter({ has: page.getByRole("heading", { name, exact: true }) })
    const instructions = page.getByLabel("Что делать", { exact: true })
    const name = catalogSkill.name
    const updatedName = "Сверка: столбцы #1"
    const updatedInstructions = "Сначала проверь заголовки. Затем сравни типы столбцов."
    const versionLabel = page.getByText(/^Сохранённая версия [a-f0-9]{12}$/)
    const backToMine = page.getByRole("main").getByRole("button", { name: "Мои", exact: true })

    await openCatalog(page, "Каталог")
    await button("Создать своё").click()
    await page.getByLabel("Название", { exact: true }).fill(name)
    await page.getByLabel("Когда агент его применяет", { exact: true }).fill(catalogSkill.description)
    await instructions.fill(catalogSkill.instructions)
    await button("Сохранить черновик").click()
    await expect(card(name).getByText("Черновик", { exact: true })).toBeVisible()

    await card(name).getByRole("button", { name: "Попробовать" }).click()
    await openTrial(page, gate.editor)
    await gate.submit.click()
    await expect(page.getByText(catalogSkill.tryReply, { exact: true })).toBeVisible()
    await expect(page.getByText(`Применил навык «${name}»`, { exact: true })).toBeVisible()

    await openCatalog(page, "Каталог")
    await button("Мои").click()
    await card(name).getByRole("button", { name: "Включить" }).click()
    await expect(card(name).getByText("Включён", { exact: true })).toBeVisible()
    await card(name).getByRole("button", { name: "Изменить" }).click()
    await expect(instructions).toHaveValue(catalogSkill.instructions)
    await expect(versionLabel).toBeVisible()
    const previousVersion = await versionLabel.getAttribute("title")
    const editUrl = page.url()
    await page.getByLabel("Название", { exact: true }).fill(updatedName)
    await instructions.fill(updatedInstructions)
    await button("Сохранить").click()
    await expect(card(updatedName).getByText("Включён", { exact: true })).toBeVisible()

    await card(updatedName).getByRole("button", { name: "Выключить" }).click()
    await expect(card(updatedName).getByText("Выключен", { exact: true })).toBeVisible()
    await page.reload()
    await expect(card(updatedName).getByText("Выключен", { exact: true })).toBeVisible()
    await card(updatedName).scrollIntoViewIfNeeded()
    await gateScreenshot(page, info, "e8-mine")

    await card(updatedName).getByRole("button", { name: "Изменить" }).click()
    await expect(page).toHaveURL(editUrl)
    await expect(instructions).toHaveValue(updatedInstructions)
    await expect(versionLabel).toHaveAttribute("title", /^[a-f0-9]{64}$/)
    expect(await versionLabel.getAttribute("title")).not.toBe(previousVersion)
    await gateScreenshot(page, info, "e8-edit")
    await backToMine.click()

    const [download] = await Promise.all([
      page.waitForEvent("download"),
      card(updatedName).getByRole("button", { name: "Сохранить в файл" }).click(),
    ])
    expect(download.suggestedFilename()).toMatch(/\.loginom-skill$/)
    const file = info.outputPath(download.suggestedFilename())
    await download.saveAs(file)

    await card(updatedName).getByRole("button", { name: "Удалить" }).click()
    const confirmation = page.getByRole("dialog", { name: `Удалить «${updatedName}»?` })
    await confirmation.getByRole("button", { name: "Отмена" }).click()
    await expect(card(updatedName)).toBeVisible()
    await card(updatedName).getByRole("button", { name: "Удалить" }).click()
    await confirmation.getByRole("button", { name: "Удалить", exact: true }).click()
    await expect(card(updatedName)).toHaveCount(0)
    await page.reload()
    await expect(page.getByText("В этом разделе пока ничего нет")).toBeVisible()

    await button("Создать своё").click()
    await button("Из файла").click()
    await page.getByLabel("Выбрать SKILL.md", { exact: true }).setInputFiles(file)
    await expect(page.getByLabel("Название", { exact: true })).toHaveValue(updatedName)
    await expect(instructions).toHaveValue(updatedInstructions)
    await expect(button("Включить")).toBeDisabled()
    await button("Сохранить черновик").click()
    await expect(card(updatedName).getByText("Из файла", { exact: true })).toBeVisible()
    await card(updatedName).getByRole("button", { name: "Изменить" }).click()
    await expect(button("Включить")).toBeDisabled()
    const importedInstructions = "Сначала проверь типы столбцов."
    await instructions.fill(importedInstructions)
    await button("Сохранить").click()
    await expect(card(updatedName).getByText("Не проверен Loginom", { exact: true })).toBeVisible()
    await page.reload()
    await card(updatedName).getByRole("button", { name: "Изменить" }).click()
    await expect(instructions).toHaveValue(importedInstructions)
    await backToMine.click()
    await expect(card(updatedName).getByText("Не проверен Loginom", { exact: true })).toBeVisible()
    await card(updatedName).getByRole("button", { name: "Включить" }).click()
    const consent = page.getByRole("dialog", { name: updatedName })
    await expect(consent).toContainText("Loginom этот навык не проверял")
    await consent.getByRole("button", { name: "Понимаю, продолжить" }).click()
    await expect(card(updatedName).getByText("Включён", { exact: true })).toBeVisible()
    await expect(card(updatedName).getByText("Из файла", { exact: true })).toBeVisible()
  })
})

test("E8 · экспорт требует исправить секреты и локальные пути", async ({ page, baseURL }, info) => {
  if (!baseURL) throw new Error("Missing Playwright app URL")

  if (page.viewportSize()?.width === 1280) await page.setViewportSize({ width: 1440, height: 900 })

  await withLoginomGate({ page, baseURL, scenario: "7", info }, async () => {
    const button = (name: string) => page.getByRole("button", { name, exact: true })
    const name = "Проверка содержимого файла навыка"
    const card = page.getByRole("article").filter({ has: page.getByRole("heading", { name, exact: true }) })
    const placeholder = ["e8", "fictional", "451"].join("-")
    const unixPath = "/srv/e8-fixture/input.csv"
    const windowsPath = String.raw`D:\E8-fixture\report.txt`
    const powerShellInstructions = String.raw`Прочти ~\Documents\review-fixture\input.csv.`
    const description = page.getByLabel("Когда агент его применяет", { exact: true })
    const instructions = page.getByLabel("Что делать", { exact: true })
    const folder = info.outputPath("skill")
    const reference = "references/rules.txt"
    const exportButton = card.getByRole("button", { name: "Сохранить в файл" })
    const editButton = card.getByRole("button", { name: "Изменить" })
    const requestExport = async () => {
      const [response] = await Promise.all([
        page.waitForResponse((response) => new URL(response.url()).pathname === "/api/rpc/loginom.own-skills/export"),
        exportButton.click(),
      ])
      return response
    }

    await mkdir(path.join(folder, "references"), { recursive: true })
    await Promise.all([
      writeFile(
        path.join(folder, "SKILL.md"),
        `---\nname: ${name}\ndescription: ${JSON.stringify("Пароль: " + placeholder)}\n---\nПрочти ${unixPath}.`,
      ),
      writeFile(path.join(folder, reference), `Возьми образец из ${windowsPath}.`),
    ])
    await openCatalog(page, "Каталог")
    await button("Создать своё").click()
    await button("Из файла").click()
    await page.getByLabel("Выбрать папку с навыком").setInputFiles(folder)
    await expect(instructions).toHaveValue(`Прочти ${unixPath}.`)
    await button("Сохранить черновик").click()

    const rejected = await requestExport()
    expect(rejected.status()).toBe(400)
    expect(await rejected.json()).toEqual({
      _tag: "RpcError",
      type: "sensitive",
      message: expect.any(String),
      data: { locations: [{ part: "description" }, { part: "instructions" }, { part: "reference", number: 1 }] },
    })
    const warning = card.getByRole("alert")
    await expect(warning).toContainText("Файл не сохранён")
    await expect(warning.getByRole("listitem")).toHaveText([
      "Когда агент его применяет",
      "Что делать",
      "Справочный файл 1",
    ])

    await editButton.click()
    await description.fill("Когда сверяешь типы полей")
    await instructions.fill(powerShellInstructions)
    await page.getByText(`1. ${reference}`, { exact: true }).click()
    await page.getByLabel(`Содержимое файла ${reference}`).fill("Типы перечислены в справке: https://example.invalid/docs/types")
    await button("Сохранить").click()

    const powerShellExport = await requestExport()
    expect(powerShellExport.status()).toBe(400)
    expect(await powerShellExport.json()).toEqual({
      _tag: "RpcError",
      type: "sensitive",
      message: expect.any(String),
      data: { locations: [{ part: "instructions" }] },
    })
    await expect(warning.getByRole("listitem")).toHaveText(["Что делать"])
    await editButton.click()
    await expect(instructions).toHaveValue(powerShellInstructions)
    await instructions.fill("Сверь типы по текстовой справке.")
    await button("Сохранить").click()
    await expect(card.getByText("Из файла", { exact: true })).toBeVisible()

    const [download] = await Promise.all([
      page.waitForEvent("download"),
      exportButton.click(),
    ])
    const file = info.outputPath(download.suggestedFilename())
    await download.saveAs(file)
    await button("Создать своё").click()
    await button("Из файла").click()
    await page.getByLabel("Выбрать SKILL.md", { exact: true }).setInputFiles(file)
    await expect(instructions).toHaveValue("Сверь типы по текстовой справке.")
    await page.getByText(reference, { exact: true }).click()
    await expect(page.getByText("Типы перечислены в справке: https://example.invalid/docs/types")).toBeVisible()
  })
})

test("8 · Сбои", async ({ page, baseURL }, info) => {
  if (!baseURL) throw new Error("Missing Playwright app URL")
  const recorded = await recordNotifications(page)
  await withLoginomGate({ page, baseURL, scenario: "8", info }, async (gate) => {
    const retry = page.getByRole("button", { name: "Повторить шаг", exact: true })
    const initialCalls = ["dock_prepare", "dock_workspace_observe"]
    await test.step("Поставить поправку в очередь, пока Loginom читает пакет", async () => {
      await gate.editor.fill(gatePrompts.read)
      await gate.submit.click()
      await gate.waitForHostStep()
      expect((await gate.status()).calls).toEqual(initialCalls)
      await gate.editor.fill(gatePrompts.queue)
      await page.getByRole("button", { name: "В очередь: после хода", exact: true }).click()
      const queued = page.locator('[data-component="session-queue-row"]')
      const correction = queued.getByRole("button", { name: gatePrompts.queue, exact: true })
      await expect(correction).toBeInViewport({ ratio: 1 })
      await expect(page.locator("[data-moving]").filter({ has: correction })).toHaveCount(0)
      await gateScreenshot(page, info, "08-queued-during-read")
    })
    await test.step("Дождаться успешного чтения и отправки поправки из очереди", async () => {
      await gate.releaseHostStep()
      await expect(page.getByText("В пакете Продажи.lgp найден узел «Фильтр».", { exact: true })).toBeVisible()
      await expect(page.getByText("Путь пакета — /gate/Продажи.lgp.", { exact: true })).toBeVisible()
      await expect(page.locator('[data-component="session-queue-row"]')).toHaveCount(0)
      expect(await gate.status()).toMatchObject({ calls: ["dock_prepare", "dock_workspace_observe"] })
    })
    await test.step("После обрыва записи запросить проверку и увидеть подтверждение сохранения", async () => {
      await gate.editor.fill(gatePrompts.write)
      await gate.submit.click()
      await expect(
        page.getByText("Исход записи не подтверждён. Нужно проверить состояние пакета.", { exact: true }),
      ).toBeVisible()
      await gateScreenshot(page, info, "08-write-unconfirmed")
      expect(await gate.status()).toMatchObject({
        calls: ["dock_prepare", "dock_workspace_observe", "dock_action_run"],
        saveBrowserCalls: ["prepare:gate-write", "apply:gate-write"],
      })
      await expect(page.getByRole("heading", { name: "Нужно проверить состояние", exact: true })).toBeVisible()
      await expect(page.getByText("Loginom отвечает.", { exact: true })).toBeVisible()
      await expect(retry).toBeDisabled()
      await page.getByRole("button", { name: "Проверить состояние", exact: true }).click()
      await expect(page.getByRole("heading", { name: "Шаг применён", exact: true })).toBeVisible()
      expect((await gate.status()).saveBrowserCalls).toEqual(["prepare:gate-write", "apply:gate-write", "receipt:gate-write"])
      await gateScreenshot(page, info, "08-write-checked")
      await gate.editor.fill(gatePrompts.check)
      await gate.submit.click()
      await expect(page.getByText("Проверка подтвердила сохранение пакета Продажи.lgp.", { exact: true })).toBeVisible()
      expect(await gate.status()).toMatchObject({
        calls: ["dock_prepare", "dock_workspace_observe", "dock_action_run", "dock_operation_inspect"],
        saveBrowserCalls: ["prepare:gate-write", "apply:gate-write", "receipt:gate-write"],
      })
    })
    await test.step("LAB-2235 · свернуть повторы в одну строку и остановить третий вызов", async () => {
      const question = page.locator('[data-component="dock-prompt"][data-kind="question"]')
      const repeats = page.locator('[data-component="tool-group-row"]')
      await expect(repeats).toHaveCount(0)
      await gate.editor.fill(gatePrompts.repeat)
      await gate.submit.click()
      await expect(
        question.getByText(
          "Агент собирается в третий раз вызвать применение настроек узла Loginom с теми же параметрами.",
          { exact: true },
        ),
      ).toBeVisible()
      await expect(repeats).toHaveCount(1)
      await expect(repeats).toHaveText("Агент дважды вызвал применение настроек узла Loginom с теми же параметрами")
      const before = ["dock_prepare", "dock_workspace_observe", "dock_action_run", "dock_operation_inspect"]
      const stoppedCalls = [...before, "dock_action_describe", "dock_node_apply", "dock_node_apply"]
      expect((await gate.status()).calls).toEqual(stoppedCalls)
      await gateScreenshot(page, info, "08-repeat-question")
      await question.getByRole("button", { name: "Остановить", exact: true }).click()
      await expect(question).toHaveCount(0)
      await expect(gate.editor).toBeEditable()
      await expect(gate.submit).toBeDisabled()
      await expect(repeats).toHaveCount(1)
      expect((await gate.status()).calls).toEqual(stoppedCalls)
    })
    await test.step(
      "LAB-2228 · модель повторяет чтение один раз, приложение останавливает ход после второго отказа",
      async () => {
        await gate.editor.fill(gatePrompts.outage)
        await gate.submitTurn()

        const trace = [
          "dock_prepare",
          "dock_workspace_observe",
          "dock_action_run",
          "dock_operation_inspect",
          "dock_action_describe",
          "dock_node_apply",
          "dock_node_apply",
          "dock_workspace_observe",
          "dock_workspace_observe",
        ]

        await expect(page.getByRole("heading", { name: "Шаг не выполнен", exact: true })).toBeVisible()
        await expect(page.getByText("Loginom не завершил чтение после двух попыток.", { exact: true })).toBeVisible()
        await expect(retry).toBeDisabled()
        expect(await gate.status()).toMatchObject({ calls: trace, outageModelRequests: 3 })
        await gateScreenshot(page, info, "08-read-retry-exhausted")
      },
    )
    await test.step("LAB-2196 · пакет, занятый другой сессией Loginom, помечен как доступный только для чтения", async () => {
      const packageStatus = page.getByRole("status", { name: "Рабочий пакет" })
      await expect(packageStatus.getByText("Продажи.lgp", { exact: true })).toBeVisible()
      await expect(packageStatus.getByText("только чтение", { exact: true })).toBeVisible()
      await gateScreenshot(page, info, "08-package-access")
    })
    await test.step("Б4 · UI «Ход прерван» и «Продолжить» после перезапуска", async () => {
      const heading = page.getByRole("heading", { name: "Ход прерван", exact: true })
      await expect(heading).toHaveCount(0)
      await gate.editor.fill(gateRestart.prompt)
      await gate.submit.click()
      await expect.poll(gate.status).toMatchObject({ waitingWrite: true })

      const sessionURL = page.url()
      await gate.restart()
      await expect(page).toHaveURL(sessionURL)
      const notice = page.getByRole("status").filter({ has: heading })
      await expect(notice.getByText("Причина — перезапуск.", { exact: false })).toBeVisible()
      await expect(notice.getByText(/^Последняя активность — /)).toBeVisible()
      await expect(
        notice.getByText("Последний завершённый шаг — сохранил «Продажи.lgp» в /gate", { exact: true }),
      ).toBeVisible()
      const recovered = await gate.status()
      expect(recovered).toMatchObject({ continuationChecks: 0, continuations: 0 })
      const resume = page.getByRole("button", { name: "Продолжить", exact: true })
      await expect(resume).toBeEnabled()
      await resume.scrollIntoViewIfNeeded()
      await gateScreenshot(page, info, "08-turn-interrupted")

      await resume.click()
      await expect(notice.getByText("Не удалось подтвердить исход записи в Loginom.", { exact: true })).toBeVisible()
      await expect(page.getByText("Продолжить прерванный ход", { exact: true })).toHaveCount(0)
      expect(await gate.status()).toMatchObject({ continuationChecks: 1, continuations: 0, calls: recovered.calls })
      await gateScreenshot(page, info, "08-turn-check-needed")

      await resume.click()
      await expect(page.getByText("Продолжить прерванный ход", { exact: true })).toHaveCount(1)
      const reply = page.getByText(gateRestart.reply, { exact: true })
      await expect(reply).toBeVisible()
      await expect(page).toHaveURL(sessionURL)
      await expect(heading).toHaveCount(0)
      await expect(resume).toHaveCount(0)
      expect(await gate.status()).toMatchObject({
        continuationChecks: 2,
        continuations: 1,
        calls: recovered.calls,
        saveBrowserCalls: [...recovered.saveBrowserCalls, `receipt:${gateRestart.pending}`],
      })
      await reply.scrollIntoViewIfNeeded()
      await gateScreenshot(page, info, "08-turn-continued")
    })
    await test.step("Лимит модели останавливает ход, приложение отправляет системное уведомление", async () => {
      await expect.poll(() => recorded.notifications).toContainEqual({ title: "Ход закончен", body: "Шлюз C · 8" })
      await gate.editor.fill(gatePrompts.limit)
      await gate.submitTurn()
      await expect(page.getByText("Агент остановился: дневной лимит исчерпан", { exact: true })).toBeVisible()
      await expect.poll(() => recorded.notifications).toContainEqual({ title: "Ошибка разговора", body: "Шлюз C · 8" })
      await gateScreenshot(page, info, "08-model-limit")
    })
  })
})

test("9 · Закрытый контур", async ({ page, baseURL }, info) => {
  if (!baseURL) throw new Error("Missing Playwright app URL")
  await withLoginomGate({ page, baseURL, scenario: "9", info }, async (gate) => {
    await test.step("Увидеть разрешённую модель в выборе и получить ответ", async () => {
      await gate.model.click()
      const picker = page.getByRole("dialog", { name: "Select model", exact: true })

      const allowed = picker
        .getByRole("option", { name: /^Модель организации/ })
        .or(picker.getByRole("button", { name: "Модель организации", exact: true, pressed: true }))

      const denied = picker
        .getByRole("option", { name: /^Модель из интернета/ })
        .or(picker.getByRole("button", { name: "Модель из интернета", exact: true }))

      await expect(allowed).toBeVisible()
      await expect(denied).toHaveCount(0)
      await gateScreenshot(page, info, "09-allowed-model")
      await page.keyboard.press("Escape")
      await expect(picker).toBeHidden()

      await gate.editor.fill(gatePrompts.closed)
      await gate.submitTurn()
      await expect(page.getByText("Отвечаю моделью организации.", { exact: true })).toBeVisible()
    })
    await test.step.skip(
      "LAB-2207 · режим сети и пометка «Задано администратором» (политика закрытого контура — этап F)",
      async () => {},
    )
    await test.step("Открыть каталог из приложения", async () => {
      await openCatalog(page, "Catalog")
    })
    await test.step.skip("Этап E, В-51 · импортировать файл «Контроль полноты загрузок» из каталога", async () => {})
    await test.step.skip(
      "Этап E, В-51 · скачать дополнение с сайта Hub и передать файл в закрытый контур",
      async () => {},
    )
  })
})

test("10 · Собрать вместе с Loginom", async ({ page, baseURL }, info) => {
  if (!baseURL) throw new Error("Missing Playwright app URL")
  await withLoginomGate({ page, baseURL, scenario: "10", info }, async (gate) => {
    const packageStatus = page.getByRole("status", { name: "Working package" })
    const retry = page.getByRole("button", { name: "Retry step", exact: true })
    const saveAnswer = page.getByText(`Пакет сохранён в Loginom по пути ${packagePath}.`, { exact: true })
    await test.step("Приложить sales-demo.csv и разрешить разовую доставку в Loginom", async () => {
      await page.locator('input[type="file"]').setInputFiles({
        name: salesFile,
        mimeType: "text/csv",
        buffer: Buffer.from(salesCsv),
      })
      await expect(
        page.locator('[data-component="composer-attachments"]').getByText(salesFile, { exact: true }),
      ).toBeVisible()
      await gate.editor.fill(gatePrompts.import)
      await gate.submit.click()
      const permission = page.locator('[data-component="dock-prompt"][data-kind="permission"]')
      await expect(permission.getByText(`Upload to Loginom «${salesFile}»?`, { exact: true })).toBeVisible()
      await expect(permission.getByText(uploadPath, { exact: true })).toBeInViewport({ ratio: 1 })
      await expect(permission.getByRole("button", { name: /Allow always|Allow in this conversation/ })).toHaveCount(0)
      expect((await gate.status()).calls).toEqual(["dock_prepare"])
      await gateScreenshot(page, info, "10-upload-permission")
      await permission.getByRole("button", { name: "Allow once", exact: true }).click()
    })
    await test.step("LAB-2188 · пока шаг защищён, строка пакета предупреждает о работе в окне", async () => {
      await gate.waitForHostStep()
      await expect(packageStatus.getByText("The agent is working in the window", { exact: true })).toBeVisible()
      await gateScreenshot(page, info, "10-protected-step")
      await gate.releaseHostStep()
      await expect(packageStatus.getByText("The agent is working in the window", { exact: true })).toHaveCount(0)
    })
    await test.step("Связать «Импорт» и «Результат» и проверить 12 строк", async () => {
      await expect(
        page.getByText("Узел «Импорт» подключён к узлу «Результат». В узле «Результат» 12 строк.", { exact: true }),
      ).toBeVisible()
      expect(await gate.status()).toMatchObject({ graph: { links: ["import→result"], resultRows: 12 } })
      await gateScreenshot(page, info, "10-import-12-rows")
    })
    await test.step("LAB-2189 · ручное переименование останавливает переподключение до записи", async () => {
      await gate.editor.fill(gatePrompts.filter)
      await gate.submit.click()
      await expect(page.getByText("Схема изменилась во время шага. Подключение узла «Результат» не менялось.", { exact: true })).toBeVisible()
      await expect(page.getByRole("heading", { name: "Check the package state", exact: true })).toBeVisible()
      await expect(page.getByRole("button", { name: "Loginom step Учёл ваши правки в Loginom", exact: true })).toBeVisible()
      await expect(page.getByText("Loginom is responding.", { exact: true })).toBeVisible()
      await expect(retry).toBeDisabled()
      expect((await gate.status()).graph).toEqual({
        links: ["import→result", "import→filter"], resultRows: 12, importLabel: "Импорт вручную",
      })
      await gateScreenshot(page, info, "10-graph-conflict")
      await page.getByRole("button", { name: "Check state", exact: true }).click()
      await expect(page.getByText("The check found that the step was not applied.", { exact: true })).toBeVisible()
      await expect(retry).toBeEnabled()
      await gateScreenshot(page, info, "10-graph-retry")
    })
    await test.step("Перечитать схему, повторить только конфликтный шаг и проверить 8 строк", async () => {
      await retry.click()
      await expect(page.getByText("You retried the step", { exact: true })).toBeVisible()
      await expect(
        page.getByText(
          "Связь «Импорт → Результат» заменена на «Импорт → Фильтр → Результат». В узле «Результат» 8 строк за 2026 год.",
          {
            exact: true,
          },
        ),
      ).toBeVisible()
      expect(await gate.status()).toMatchObject({
        graph: {
          links: ["import→filter", "filter→result"],
          resultRows: 8,
          importLabel: "Импорт вручную",
        },
      })
      await gateScreenshot(page, info, "10-filter-8-rows")
    })

    const savePromptID = await test.step("Попросить сохранить и увидеть путь из квитанции", async () => {
      await gate.editor.fill(gatePrompts.save)
      const promptID = await gate.submitTurn()
      await expect(saveAnswer).toBeVisible()
      expect(await gate.status()).toMatchObject({
        calls: [
          "dock_prepare",
          "dock_artifact_deliver",
          "dock_action_describe",
          "dock_node_apply",
          "dock_node_wait",
          "dock_action_describe",
          "dock_node_apply",
          "dock_node_wait",
          "dock_action_describe",
          "dock_node_apply",
          "dock_node_wait",
          "dock_node_apply",
          "dock_node_wait",
          "dock_workspace_observe",
          "dock_node_apply",
          "dock_node_wait",
          "dock_action_run",
          "dock_node_read",
          "dock_node_wait",
        ],
      })
      await gateScreenshot(page, info, "10-save")

      return promptID
    })

    await test.step("LAB-2190 · подтверждение перечитывания сохранённого файла относится к этому Save", async () => {
      const summary = await gate.rpc("loginom.appVerified/summary", { promptID: savePromptID })

      expect(summary).toMatchObject({
        output: {
          facts: expect.arrayContaining([
            expect.objectContaining({ evidence: { kind: "saved", path: packagePath } }),
            expect.objectContaining({
              evidence: expect.objectContaining({ kind: "savedFileRead", nodeCount: 3, workflowGuidMatch: true }),
              source: expect.objectContaining({ operationId: "gate-save" }),
            }),
          ]),
        },
      })
    })
    await test.step("S10-9 · под ответом о сохранении видны подтверждённые факты и границы проверки", async () => {
      const summary = await gate.rpc("loginom.appVerified/summary", { promptID: savePromptID })

      const saveSource = expect.objectContaining({
        operationId: "gate-save",
        messageID: expect.any(String),
        toolCallID: expect.any(String),
      })

      const runSource = expect.objectContaining({
        operationId: "gate-verify-saved-result",
        messageID: expect.any(String),
        toolCallID: expect.any(String),
        nodeGuid: "result",
      })

      const executionId = "gate-verify-saved-result:execution"
      expect(summary).toMatchObject({
        output: {
          facts: expect.arrayContaining([
            expect.objectContaining({ evidence: { kind: "saved", path: packagePath }, source: saveSource }),
            expect.objectContaining({
              evidence: { kind: "executed", executionId, scope: "activeWorkflow" },
              source: runSource,
              relativeToSave: { timing: "after", source: saveSource },
            }),
            expect.objectContaining({
              evidence: { kind: "tableRead", executionId, port: 0, portGuid: "result-out", rowsRead: 8, rowCount: 8 },
              source: runSource,
            }),
          ]),
        },
      })
      expect(summary).not.toMatchObject({
        output: {
          notVerified: expect.arrayContaining([expect.objectContaining({ status: "unconfirmed" })]),
        },
      })

      const card = page.getByRole("region", { name: "Verified by the app", exact: true }).filter({
        has: page.getByRole("button", { name: `Package saved to ${packagePath}`, exact: true }),
      })

      await expect(card).toBeVisible()
      await expect(card.getByRole("listitem")).toHaveText([
        `Package saved to ${packagePath}`,
        "Active workflow graph read after reopening · 3 nodes",
        "Saved package file found",
        "Saved package file read · 3 nodes",
        "Run in the working package completed · after saving",
        "Result rows read · 8 of 8",
      ])
      const limits = card.getByText("Not verified", { exact: true })
      await expect(limits).toBeVisible()
      await expect(card.getByRole("button", { name: "after saving", exact: true })).toBeVisible()
      await expect.poll(async () => {
        const [answer, verification] = await Promise.all([saveAnswer.boundingBox(), card.boundingBox()])

        return !!answer && !!verification && verification.y >= answer.y + answer.height
      }).toBe(true)
      await expect(packageStatus.getByText("saved", { exact: true })).toBeVisible()
      await card.scrollIntoViewIfNeeded()
      await saveAnswer.evaluate((element) => element.scrollIntoView({ block: "nearest" }))
      await expect(saveAnswer).toBeInViewport({ ratio: 1 })
      await expect(card).toBeInViewport({ ratio: 1 })
      await gateScreenshot(page, info, "10-app-verified")
    })
    await test.step("LAB-2229 · показать сохранённый пакет в строке пакета и в списке окон", async () => {
      await expect(packageStatus.getByText("Продажи.lgp", { exact: true })).toBeVisible()
      await expect(packageStatus.getByText("saved", { exact: true })).toBeVisible()
      await page.getByRole("button", { name: "Loginom", exact: true }).click()
      const menu = page.getByRole("menu")
      await expect(menu.getByText("Open Loginom windows", { exact: true })).toBeVisible()
      const item = menu.getByRole("menuitem", { name: /Шлюз C · 10/ })
      await expect(item.getByText("Продажи.lgp · window open · saved", { exact: true })).toBeVisible()
      await gateScreenshot(page, info, "10-window-list")
    })
  })
})
