import { expect, test, type Locator, type Page } from "@playwright/test"
import { mkdir, writeFile } from "node:fs/promises"
import path from "node:path"
import { Schema } from "effect"
import { catalogSkill, gatePrompts, gateSkill, salesCsv, salesFile } from "../../../server/test/fixture/loginom-gate-scenarios"
import { gateScreenshot, withLoginomGate } from "../utils/loginom-gate"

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

test("7б · Сохранить навык из разговора", async ({ page, baseURL }, info) => {
  if (!baseURL) throw new Error("Missing Playwright app URL")
  await withLoginomGate({ page, baseURL, scenario: "7b", info }, async (gate) => {
    await gate.editor.fill(gatePrompts.skillContext)
    await gate.submit.click()
    await expect(page.getByText(gateSkill.answer, { exact: true })).toBeVisible()
    const create = page.getByRole("button", { name: "Save as skill", exact: true })
    await create.click()
    await expect(page.getByText("Could not prepare a skill draft. Try again.", { exact: true })).toBeVisible()
    await create.click()

    await expect(page.getByRole("heading", { name: "New skill", exact: true })).toBeVisible()
    await expect(page.getByRole("button", { name: "From conversation", exact: true })).toHaveAttribute(
      "aria-pressed",
      "true",
    )
    const name = page.getByRole("textbox", { name: "Name", exact: true })
    const description = page.getByRole("textbox", { name: "When the agent should use it", exact: true })
    const instructions = page.getByRole("textbox", { name: "What to do", exact: true })
    await expect(name).toHaveValue(gateSkill.draft.name)
    await expect(description).toHaveValue(gateSkill.draft.description)
    await expect(instructions).toHaveValue(gateSkill.draft.instructions)

    const remove = (value: string) =>
      page
        .getByRole("listitem")
        .filter({ has: page.getByText(value, { exact: true }) })
        .getByRole("button", { name: "Remove", exact: true })

    const save = page.getByRole("button", { name: "Save draft", exact: true })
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
    await expect(instructions).toHaveValue(
      "Проверь итоговую сумму и отправь отчёт:\nСверь число строк, затем сравни колонки.",
    )
    await expect(save).toBeEnabled()
    await instructions.scrollIntoViewIfNeeded()
    await gateScreenshot(page, info, "07b-redacted")
    await save.click()

    await expect(page.getByRole("heading", { name: "Каталог", exact: true })).toBeVisible()
    const saved = page.getByRole("article").filter({ has: page.getByRole("heading", { name: edited, exact: true }) })
    await expect(saved.getByText("From conversation", { exact: true })).toBeVisible()
    await expect(saved.getByText("Draft", { exact: true })).toBeVisible()
    await expect(page.getByRole("heading", { name: gateSkill.draft.name, exact: true })).toHaveCount(0)
    await page.reload()
    await expect(saved).toBeVisible()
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
    await expect(page.getByRole("button", { name: "Save as skill", exact: true })).toHaveCount(0)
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
      await expect(cards.getByRole("heading")).toHaveText([
        "Построить сценарий Loginom",
        "Документировать",
        "Создать дашборд",
        "Проверить",
      ])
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
      await expect(page.getByRole("heading", { name: "New skill", exact: true })).toBeVisible()
      await page.getByLabel("Name", { exact: true }).fill(catalogSkill.name)
      await page.getByLabel("When the agent should use it", { exact: true }).fill(catalogSkill.description)
      await page.getByLabel("What to do", { exact: true }).fill(catalogSkill.instructions)
      await expect(button("Try")).toBeEnabled()
      await expect(button("Enable")).toBeEnabled()
      await gateScreenshot(page, info, "07-new-skill")
      await button("Save draft").click()
      await expect(skillCard().getByText("Draft", { exact: true })).toBeVisible()
      await expect(skillCard().getByRole("button", { name: "Submit for review" })).toBeDisabled()
      await expect(skillCard().getByText("Coming soon")).toBeVisible()
      await page.getByRole("group", { name: "Разделы каталога" }).getByRole("button", { name: "Каталог" }).click()
      await page.getByRole("group", { name: "Кто подготовил" }).getByRole("button", { name: "Yours" }).click()
      await expect(page.getByRole("article").getByRole("heading")).toHaveText([catalogSkill.name])
    })

    await test.step("Попробовать черновик в отдельном разговоре", async () => {
      await skillCard().getByRole("button", { name: "Try" }).click()
      await openTrial(page, gate.editor)
      await expect(gate.editor.locator('[data-mention="skill"]')).toHaveText(`@${catalogSkill.name}`)
      await expect(gate.editor).toContainText("Show me how")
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
      const enable = skillCard().getByRole("button", { name: "Enable" })

      await expect(enable).toBeEnabled()
      const release = Promise.withResolvers<void>()
      let waiting = false

      await page.route(
        (url) => url.pathname === "/api/rpc/loginom.own-skills/list",
        async (route) => {
          waiting = true
          await release.promise
          await route.continue()
        },
        { times: 1 },
      )

      try {
        await enable.click()
        await expect.poll(() => waiting).toBe(true)
        await expect(page.getByRole("heading", { name: "Каталог", exact: true })).toBeVisible()
        await expect(skillCard().getByText("Draft", { exact: true })).toBeVisible()
      } finally {
        release.resolve()
      }

      await expect(skillCard().getByText("Enabled", { exact: true })).toBeVisible()
      await gateScreenshot(page, info, "07-own-enabled")
      await startOrdinaryConversation(page)
      await gate.editor.fill(catalogSkill.enabled)
      await gate.submit.click()
      await expect(page.getByText(catalogSkill.enabledReply, { exact: true })).toBeVisible()

      await openCatalog(page, "Каталог")
      await skillCard().getByRole("button", { name: "Disable" }).click()
      await expect(skillCard().getByText("Disabled", { exact: true })).toBeVisible()
      await page.reload()
      await expect(skillCard().getByText("Disabled", { exact: true })).toBeVisible()
      await startOrdinaryConversation(page)
      await gate.editor.fill(catalogSkill.disabled)
      await gate.submit.click()
      await expect(page.getByText(catalogSkill.disabledReply, { exact: true })).toBeVisible()
    })

    await test.step("Импортировать SKILL.md и папку со справкой", async () => {
      await openCatalog(page, "Каталог")
      await button("Создать своё").click()
      await button("From a file").click()
      const input = page.getByLabel("Choose SKILL.md", { exact: true })
      await input.setInputFiles({
        name: "SKILL.md",
        mimeType: "text/markdown",
        buffer: Buffer.from("# Нет метаданных"),
      })
      await expect(page.getByRole("alert")).toContainText("Could not read the skill")
      await input.setInputFiles({
        name: "SKILL.md",
        mimeType: "text/markdown",
        buffer: Buffer.from(
          "---\nname: Проверка входа\ndescription: При проверке входного порта\n---\nСверь имена полей.",
        ),
      })
      await expect(page.getByLabel("What to do", { exact: true })).toHaveValue("Сверь имена полей.")
      await button("Save draft").click()
      await expect(skillCard("Проверка входа").getByText("Not verified by Loginom", { exact: true })).toBeVisible()

      await button("Создать своё").click()
      await button("From a file").click()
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
      await page.getByLabel("Choose a skill folder", { exact: true }).setInputFiles(folder)
      await expect(page.getByText("references/rules.md", { exact: true })).toBeVisible()
      await expect(page.getByText("Skipped files: run.sh", { exact: true })).toBeVisible()
      await gateScreenshot(page, info, "07-skill-import")
      await button("Save draft").click()
      await skillCard(catalogSkill.imported).getByRole("button", { name: "Try" }).click()
      const consent = page.getByRole("dialog", { name: catalogSkill.imported })
      await expect(consent).toContainText("Loginom has not verified this skill")
      await consent.getByRole("button", { name: "I understand, continue" }).click()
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
      await page.getByLabel("Name", { exact: true }).fill("Enable from the form")
      await page.getByLabel("When the agent should use it", { exact: true }).fill("During validation")
      await page.getByLabel("What to do", { exact: true }).fill("Check the field names.")
      await button("Enable").click()
      await expect(skillCard("Enable from the form").getByText("Enabled", { exact: true })).toBeVisible()

      await button("Создать своё").click()
      await page.getByLabel("Name", { exact: true }).fill("Try from the form")
      await page.getByLabel("When the agent should use it", { exact: true }).fill("During validation")
      await page.getByLabel("What to do", { exact: true }).fill("Check the field types.")
      await button("Try").click()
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
    await page.getByLabel("Name", { exact: true }).fill(catalogSkill.name)
    await page.getByLabel("When the agent should use it", { exact: true }).fill(catalogSkill.description)
    await page.getByLabel("What to do", { exact: true }).fill(catalogSkill.instructions)
    await expect(page.getByRole("button", { name: "Save draft", exact: true })).toBeEnabled()
    await expect(page.getByRole("button", { name: "Enable", exact: true })).toBeDisabled()
    await expect(page.getByRole("button", { name: "Try", exact: true })).toBeDisabled()

    const created = page.waitForResponse(
      (response) => new URL(response.url()).pathname === "/api/rpc/loginom.own-skills/create" && response.ok(),
    )

    await page.getByRole("button", { name: "Save draft", exact: true }).click()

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
    await expect(card.getByText("Disabled by policy", { exact: true })).toBeVisible()
    await expect(card.getByRole("button", { name: "Enable", exact: true })).toBeDisabled()
    await expect(card.getByRole("button", { name: "Try", exact: true })).toBeDisabled()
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
    await page.getByLabel("Name", { exact: true }).fill("Skill with a lost response")
    const description = page.getByLabel("When the agent should use it", { exact: true })
    await description.fill("Before validating the data.")
    await page.getByLabel("What to do", { exact: true }).fill("Check the field types.")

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
    const save = page.getByRole("button", { name: "Save draft", exact: true })
    await save.click()
    const first = await lost.result
    await expect(page.getByRole("alert")).toContainText("Could not save this skill")

    const repeated = page.waitForResponse((response) => endpoint(new URL(response.url())) && response.ok())
    await save.click()
    expect(savedSkill(await (await repeated).json()).output.id).toBe(first.id)

    const card = page
      .getByRole("article")
      .filter({ has: page.getByRole("heading", { name: "Skill with a lost response" }) })

    await expect(card).toHaveCount(1)
    await expect(card.getByText("Draft", { exact: true })).toBeVisible()

    await page.getByRole("button", { name: "Создать своё", exact: true }).click()
    await page.getByLabel("Name", { exact: true }).fill("Edited after a lost response")
    await description.fill("Before checking column names.")
    await page.getByLabel("What to do", { exact: true }).fill("Check the field names.")
    const lostEdit = await dropNextSave()
    await save.click()
    const earlier = await lostEdit.result
    await expect(page.getByRole("alert")).toContainText("Could not save this skill")

    await description.fill("When validating the output columns.")
    const enabled = page.waitForResponse((response) => endpoint(new URL(response.url())) && response.ok())
    await page.getByRole("button", { name: "Enable", exact: true }).click()
    expect(savedSkill(await (await enabled).json()).output.id).toBe(earlier.id)

    const edited = page
      .getByRole("article")
      .filter({ has: page.getByRole("heading", { name: "Edited after a lost response" }) })

    await expect(edited).toHaveCount(1)
    await expect(edited.getByText("When validating the output columns.", { exact: true })).toBeVisible()
    await expect(edited.getByText("Enabled", { exact: true })).toBeVisible()

    const replay = await page.request.post(earlier.url, {
      data: earlier.body,
      headers: { "content-type": "application/json" },
    })

    expect(replay.status()).toBe(400)
    expect(await replay.json()).toMatchObject({ type: "stale" })
    await page.reload()
    await expect(edited).toHaveCount(1)
    await expect(edited.getByText("When validating the output columns.", { exact: true })).toBeVisible()
    await expect(edited.getByText("Enabled", { exact: true })).toBeVisible()
    await gateScreenshot(page, info, "07-skill-retry")
  })
})

test("8 · Сбои", async ({ page, baseURL }, info) => {
  if (!baseURL) throw new Error("Missing Playwright app URL")
  await withLoginomGate({ page, baseURL, scenario: "8", info }, async (gate) => {
    await test.step("Поставить поправку в очередь, пока Loginom читает пакет", async () => {
      await gate.editor.fill(gatePrompts.read)
      await gate.submit.click()
      await expect
        .poll(gate.status)
        .toMatchObject({ waitingRead: true, calls: ["dock_prepare", "dock_workspace_observe"] })
      await gate.editor.fill(gatePrompts.queue)
      await gate.editor.press("Alt+Enter")
      const queued = page.locator('[data-component="session-queue-row"]')
      const correction = queued.getByRole("button", { name: gatePrompts.queue, exact: true })
      await expect(correction).toBeInViewport({ ratio: 1 })
      await expect(page.locator("[data-moving]").filter({ has: correction })).toHaveCount(0)
      await gateScreenshot(page, info, "08-queued-during-read")
    })
    await test.step("Дождаться успешного чтения и отправки поправки из очереди", async () => {
      await gate.releaseRead()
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
    await test.step.skip(
      "LAB-2216, LAB-2234, LAB-2225 · таймеры долгого шага, подсказка задержки и «После хода»",
      async () => {},
    )
    await test.step.skip(
      "LAB-2199, LAB-2228 · кнопки проверки, блокировка повтора записи и повтор чтения",
      async () => {},
    )
    await test.step.skip("Б4 · UI «Ход прерван» и «Продолжить» (ядро LAB-2208 уже в базе)", async () => {})
    await test.step.skip(
      "LAB-2216, LAB-2228 · один автоповтор чтения, затем остановка после второго отказа",
      async () => {
        await gate.editor.fill(gatePrompts.outage)
        await gate.submit.click()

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

        await expect.poll(async () => (await gate.status()).calls).toEqual(trace)
        await expect(page.getByText("Шаг не выполнен", { exact: true })).toBeVisible()
        await expect(page.getByRole("button", { name: "Повторить шаг", exact: true })).toBeDisabled()
        expect((await gate.status()).calls).toEqual(trace)
      },
    )
    await test.step.skip("LAB-2196 · пакет в другом разговоре, Studio или осиротевшей сессии", async () => {})
    await test.step.skip("LAB-2165, LAB-2200 · лимит модели и уведомления", async () => {})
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
      await gate.submit.click()
      await expect(page.getByText("Отвечаю моделью организации.", { exact: true })).toBeVisible()
    })
    await test.step.skip(
      "LAB-2207 · режим сети и пометка «Задано администратором» (политика закрытого контура — этап F)",
      async () => {},
    )
    await test.step("Открыть каталог из приложения", async () => {
      await openCatalog(page, "Catalog")
    })
    await test.step.skip("В-51 · импортировать файл «Контроль полноты загрузок» из каталога", async () => {})
    await test.step.skip(
      "Этап E, В-51 · скачать дополнение с сайта Hub и передать файл в закрытый контур",
      async () => {},
    )
  })
})

test("10 · Собрать вместе с Loginom", async ({ page, baseURL }, info) => {
  if (!baseURL) throw new Error("Missing Playwright app URL")
  await withLoginomGate({ page, baseURL, scenario: "10", info }, async (gate) => {
    await test.step("Приложить sales-demo.csv и импортировать 12 строк", async () => {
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
      await expect(
        page.getByText("Узел «Импорт» подключён к узлу «Результат». В узле «Результат» 12 строк.", { exact: true }),
      ).toBeVisible()
      expect(await gate.status()).toMatchObject({ graph: { links: ["import→result"], resultRows: 12 } })
      await gateScreenshot(page, info, "10-import-12-rows")
    })
    await test.step.skip(
      "LAB-2185, LAB-2188, LAB-2234 · показать окно рядом с чатом и предупреждение о правках во время шага",
      async () => {},
    )
    await test.step.skip("LAB-2189, LAB-2226 · ручная правка графа, конфликт и повтор с текущей схемой", async () => {})
    await test.step("Вставить фильтр перед «Результат» и проверить 8 строк у «Результат»", async () => {
      await gate.editor.fill(gatePrompts.filter)
      await gate.submit.click()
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
        },
      })
      await gateScreenshot(page, info, "10-filter-8-rows")
    })
    await test.step("Попросить сохранить и увидеть путь из квитанции", async () => {
      await gate.editor.fill(gatePrompts.save)
      await gate.submit.click()
      await expect(page.getByText("Пакет сохранён в Loginom по пути /gate/Продажи.lgp.", { exact: true })).toBeVisible()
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
          "dock_action_run",
        ],
      })
      await gateScreenshot(page, info, "10-save")
    })
    await test.step.skip(
      "LAB-2190, LAB-2226, LAB-2224 · перечитать сохранённый пакет, показать переименование и «Проверено приложением»",
      async () => {},
    )
    await test.step.skip(
      "LAB-2229, LAB-2222 · строка пакета, список окон и диалог закрытия с несохранёнными изменениями",
      async () => {},
    )
  })
})
