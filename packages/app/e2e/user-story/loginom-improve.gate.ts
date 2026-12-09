import { expect, test, type Page, type TestInfo } from "@playwright/test"
import { writeFile } from "node:fs/promises"
import { Schema } from "effect"
import { gateScreenshot, useGateModel, withLoginomGate } from "../utils/loginom-gate"

test.beforeEach(async ({ page }, info) => {
  if (info.project.name !== "390") await page.setViewportSize({ width: 1440, height: 900 })
})

const source = "/user/Продажи.lgp"

const copyQuestion = "Сделать копию «Продажи.lgp» в «Копии агента»?"

const copyFolder = "/user/Копии агента"

const copyName = "Продажи — правка агента.lgp"

const success = "Внёс правки в рабочую копию."

const exactPath = JSON.stringify(source)

const once = "Разрешить один раз"

const readAdmitted = Schema.decodeUnknownSync(Schema.Struct({
  data: Schema.Struct({ id: Schema.String, delivery: Schema.String }),
}))

const composer = (page: Page) => page.locator('[data-component="composer"]')

const editor = (page: Page) => composer(page).locator('[data-component="composer-editor"]')

const permission = (page: Page) => page.locator('[data-component="dock-prompt"][data-kind="permission"]')

const copyDock = (page: Page) => permission(page).filter({ hasText: copyQuestion })

const sales = (page: Page) => page.getByRole("dialog")
  .getByRole("group", { name: "Содержимое папки", exact: true })
  .getByRole("button", { name: /Продажи\.lgp/ })

async function openPage(page: Page, id: "packages" | "catalog") {
  await page.goto(new URL("/page/loginom-gui/" + id, page.url()).href)
}

async function fromPackage(page: Page, info?: TestInfo) {
  await openPage(page, "packages")
  await page.getByRole("button", { name: "Из Loginom", exact: true }).click()
  await sales(page).click()
  await expect(page.getByRole("heading", { name: "Продажи.lgp", exact: true })).toBeVisible()
  const improve = page.getByRole("button", { name: "Открыть в чате", exact: true })
  await expect(improve).toBeEnabled()
  await expect(page.getByRole("region", { name: "Схема пакета" }).getByRole("button", { name: /Строки продаж/ })).toBeVisible()

  if (info) {
    await improve.scrollIntoViewIfNeeded()
    await screenshot(page, info, "02-package")
  }

  await improve.click()
  await expect(editor(page)).toContainText(exactPath)
  await expect(page.getByRole("button", { name: "Убрать пакет Продажи.lgp", exact: true })).toBeVisible()
  await expect(page).toHaveURL(/\/session\//)
  await editor(page).fill("Улучши пакет Loginom по исходному пути " + exactPath + ". Внеси правки в рабочую копию.")
}

async function screenshot(page: Page, info: TestInfo, name: string) {
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(page.viewportSize()?.width)
  await gateScreenshot(page, info, name)
}

async function turnWithReply(page: Page, promptID: string, text: string) {
  const turn = page.locator(`[data-message-id=${JSON.stringify(promptID)}]`)
  const answer = turn.getByText(text, { exact: true })
  const latest = page.getByRole("button", { name: "Перейти к последнему", exact: true })

  await expect(answer.or(latest).first()).toBeVisible()

  if (!(await answer.isVisible())) await latest.press("Enter")
  await expect(answer).toBeVisible()

  return turn
}

async function finishTurn(page: Page, promptID: string, allowSave: boolean) {
  if (allowSave) {
    await permission(page).filter({ hasNotText: copyQuestion }).getByRole("button", { name: once, exact: true }).click()
  }

  const turn = await turnWithReply(page, promptID, success)
  const card = turn.getByRole("region", { name: "Изменения пакета" })
  await expect(card).toContainText("/user/Копии агента/Продажи — правка агента.lgp")
  await card.getByRole("button", { name: /^Изменённые узлы/ }).click()
  await expect(card).toContainText("Выручка по городам")
  await expect(copyDock(page)).toHaveCount(0)
}

async function startTurn(page: Page) {
  const submitted = page.waitForResponse(
    (response) => response.request().method() === "POST" && /^\/api\/session\/[^/]+\/prompt$/.test(new URL(response.url()).pathname),
  )

  await page.locator('[data-action="composer-submit"]:visible').click()

  const response = await submitted

  expect(response.status()).toBe(200)

  return readAdmitted(await response.json()).data.id
}

test("one package review entry is available from the catalog, package and composer", async ({ page, baseURL }, info) => {
  if (!baseURL) throw Error("Missing Playwright app URL")
  await withLoginomGate({ page, baseURL, scenario: "check", info }, async (gate) => {
    await openPage(page, "packages")
    await page.getByRole("button", { name: "Из Loginom", exact: true }).click()
    await sales(page).click()
    await expect(page.getByRole("button", { name: /^Проверить и улучшить/ })).toBeEnabled()
    await page.getByRole("button", { name: "Открыть в чате", exact: true }).click()
    await expect(editor(page)).toContainText(exactPath)
    const actions = page.getByRole("group", { name: "Что сделать с пакетом" })
    await expect(actions.getByRole("button", { name: "Улучшить", exact: true })).toHaveCount(0)
    await actions.getByRole("button", { name: "Проверить и улучшить", exact: true }).click()
    await expect(page.getByRole("heading", { name: "Проверить и улучшить", exact: true })).toBeVisible()
    await openPage(page, "catalog")
    await expect(page.getByRole("heading", { name: "Улучшить", exact: true })).toHaveCount(0)
    await expect(page.getByRole("heading", { name: "Проверить и улучшить", exact: true })).toBeVisible()
    expect((await gate.status()).improve).toBeUndefined()
  })
})

async function startCheck(page: Page) {
  await openPage(page, "catalog")
  const card = page.getByRole("article").filter({ has: page.getByRole("heading", { name: "Проверить и улучшить", exact: true }) })
  await card.getByRole("button", { name: "Запустить", exact: true }).click()
  await page.getByRole("dialog", { name: "Проверить и улучшить" }).getByRole("button", { name: "Запустить", exact: true }).click()
  await page.getByRole("button", { name: "Из Loginom", exact: true }).click()
  await sales(page).click()

  return authorizeCheck(page)
}

async function authorizeCheck(page: Page) {
  await page.getByRole("button", { name: "Далее", exact: true }).click()
  await useGateModel(page)
  const check = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/rpc/loginom.runner/startCheck")
  await page.getByRole("button", { name: "Разрешить и запустить" }).click()
  const started = await check
  expect(started.status()).toBe(200)
  expect(await started.json()).toMatchObject({ output: { granted: true } })

  return Schema.decodeUnknownSync(Schema.Struct({ input: Schema.Struct({ sessionID: Schema.String }) }))(
    started.request().postDataJSON(),
  ).input.sessionID
}

async function openReport(page: Page, running = false) {
  if (running) await page.getByRole("button", { name: "Открыть полный разговор" }).click()
  const report = page.getByRole("region", { name: "Результат", exact: true })
  await expect(report.getByRole("rowheader")).toHaveCount(3)

  return report
}

test("Make improvements sends a new turn for the exact checked path and Allow once asks again", async ({ page, baseURL }, info) => {
  if (!baseURL) throw Error("Missing Playwright app URL")
  test.setTimeout(120_000)

  const viewport = info.project.use.viewport

  if (viewport) await page.setViewportSize(viewport)

  await withLoginomGate({ page, baseURL, scenario: "check", info }, async (gate) => {
    const original = (await gate.status()).check?.remote
    await gate.controlCheck("hold")
    const checkedSession = await startCheck(page)
    await gate.waitForHostStep()
    const report = await openReport(page, true)
    await expect(report.getByText("Переименовать «Узел14» в «Выручка по городам»")).toBeVisible()
    await screenshot(page, info, "03-actionable-report")

    const admitted = page.waitForResponse((response) => new URL(response.url()).pathname === `/api/session/${checkedSession}/prompt`)
    await report.getByRole("button", { name: "Внести улучшения", exact: true }).click()
    const requested = await admitted
    expect(requested.status()).toBe(200)

    const prompt = Schema.decodeUnknownSync(Schema.Struct({ text: Schema.String, delivery: Schema.String }))(
      requested.request().postDataJSON(),
    )

    expect(prompt.text).toContain(exactPath)
    expect(prompt.delivery).toBe("queue")
    const improvement = readAdmitted(await requested.json()).data
    expect(improvement.delivery).toBe("queue")
    await expect(copyDock(page)).toHaveCount(0)
    await gate.releaseHostStep()

    const question = copyDock(page)
    await expect(question).toContainText("Пакет")
    await expect(question).toContainText(source)
    await expect(question.getByText("Папка", { exact: true })).toBeVisible()
    await expect(question.getByText(copyFolder, { exact: true })).toBeVisible()
    await expect(question.getByText(copyName, { exact: true })).toBeVisible()
    const allow = question.getByRole("button", { name: once, exact: true })

    await allow.click({ trial: true })
    await screenshot(page, info, "04-question")
    await allow.click()
    await finishTurn(page, improvement.id, true)
    await expect(page.getByText("Сохранение пакета завершено", { exact: true })).toBeVisible()
    await expect(page.getByText("Файл сохранённого пакета найден", { exact: true })).toBeVisible()
    await expect(page.getByText("сохранение пакета (нет подтверждения)", { exact: true })).toHaveCount(0)
    await screenshot(page, info, "05-changes")

    await editor(page).fill("Улучши ещё раз пакет Loginom по исходному пути " + exactPath)
    const repeated = await startTurn(page)
    await question.getByRole("button", { name: once, exact: true }).click()
    await finishTurn(page, repeated, true)
    const status = (await gate.status()).improve
    expect(status?.calls).toEqual(["begin", "rename", "verify", "checkpoint", "begin", "checkpoint"])
    expect(status?.original).toBe(original)
    expect(status?.copy).toMatch(/^[a-f0-9]{64}$/)
    expect(status?.copy).not.toBe(original)
    const evidence = info.outputPath(`copy-evidence-${page.viewportSize()?.width}.json`)
    await writeFile(evidence, JSON.stringify({ sessionID: checkedSession, original, status }, null, 2) + "\n")
    await info.attach("copy evidence", { path: evidence, contentType: "application/json" })
  })
})

test("An approved review saves its verified edits independently of the dirty diagnostic copy", async ({ page, baseURL }, info) => {
  if (!baseURL) throw Error("Missing Playwright app URL")
  test.setTimeout(120_000)

  if (info.project.use.viewport) await page.setViewportSize(info.project.use.viewport)

  await withLoginomGate({ page, baseURL, scenario: "check", info }, async (gate) => {
    await gate.controlCheck("branch-trial")
    const original = (await gate.status()).check?.remote
    const sessionID = await startCheck(page)
    const report = await openReport(page)
    await expect(report.getByText("Замечаний — 3 · Правок в плане — 2")).toBeVisible()
    await expect(report.getByText(/пробный расчёт на копии .*диагностика\.lgp · строк на выходе — 4/)).toBeVisible()
    await expect(report.getByRole("listitem").filter({ hasText: "Добавить ветвь «Отдельный контроль числа продаж»" })).toBeVisible()
    await expect(report.getByText("Данные из «Строки продаж» · выход 1 → вход 1", { exact: true })).toBeVisible()
    await expect(report.getByText("Переменные из «Подсчёт записей» · выход 1 → вход 1", { exact: true })).toBeVisible()
    await expect(report.getByText("Рассчитать «Контрольная строка», сверить число строк (1) и поля (Price).", { exact: true }))
      .toBeVisible()
    await expect(report.getByText("Переименовать «Узел14» в «Выручка по городам»")).toBeVisible()
    await report.getByRole("heading", { name: "Правки по результатам проверки", exact: true }).scrollIntoViewIfNeeded()
    await screenshot(page, info, "branch-review-plan")
    const before = await gate.status()
    expect(before.calls).toEqual(["dock_prepare", "dock_node_read"])
    expect(before.check?.copyExists).toBe(false)

    const admitted = page.waitForResponse((response) =>
      new URL(response.url()).pathname === `/api/session/${sessionID}/prompt` && response.request().method() === "POST",
    )

    await report.getByRole("button", { name: "Внести улучшения", exact: true }).click()
    const response = await admitted
    expect(response.status()).toBe(200)
    const { id } = readAdmitted(await response.json()).data
    await turnWithReply(page, id, "Проверены и сохранены обе правки.")
    await expect(permission(page)).toHaveCount(0)

    const after = await gate.status()
    expect(after.workspaces).toEqual({
      diagnostic: { owner: "diagnostic:" + sessionID, modified: true },
      approvedOwner: sessionID,
    })
    expect(after.check?.remote).toBe(original)
    expect(after.improve?.original).toBe(original)
    expect(after.improve?.copy).toMatch(/^[a-f0-9]{64}$/)
    expect(after.improve?.copy).not.toBe(original)
    expect(after.improve?.calls).toEqual(["begin", "rename", "node:count", "node:summary", "verify:summary", "checkpoint"])
  })
})

test("Structural edits stop at copy admission when the reviewed source changes", async ({ page, baseURL }, info) => {
  if (!baseURL) throw Error("Missing Playwright app URL")
  test.setTimeout(120_000)

  await withLoginomGate({ page, baseURL, scenario: "check", info }, async (gate) => {
    await gate.controlCheck("branch")
    const original = (await gate.status()).check?.remote
    const sessionID = await startCheck(page)
    const report = await openReport(page)
    await expect(report.getByText("Замечаний — 3 · Правок в плане — 2")).toBeVisible()
    await gate.controlCheck("change-package")
    const replacement = (await gate.status()).check?.remote
    expect(replacement).not.toBe(original)

    const admitted = page.waitForResponse((response) =>
      new URL(response.url()).pathname === `/api/session/${sessionID}/prompt` && response.request().method() === "POST",
    )

    await report.getByRole("button", { name: "Внести улучшения", exact: true }).click()
    const response = await admitted
    expect(response.status()).toBe(200)
    const { id } = readAdmitted(await response.json()).data
    await turnWithReply(page, id, "Исходный пакет изменился. План не применён.")

    const after = await gate.status()
    expect(after.check?.remote).toBe(replacement)
    expect(after.check?.copyExists).toBe(false)
    expect(after.improve).toBeUndefined()
    expect(after.calls).toEqual(["dock_prepare"])
  })
})

test("Replacing the queued approval revokes structural edit authorization", async ({ page, baseURL }, info) => {
  if (!baseURL) throw Error("Missing Playwright app URL")
  test.setTimeout(120_000)

  await withLoginomGate({ page, baseURL, scenario: "check", info }, async (gate) => {
    await gate.controlCheck("branch")
    await gate.controlCheck("hold")
    const original = (await gate.status()).check?.remote
    const sessionID = await startCheck(page)
    await gate.waitForHostStep()
    const report = await openReport(page, true)

    const promptPath = `/api/session/${sessionID}/prompt`

    const improving = (request: { url(): string; method(): string }) =>
      new URL(request.url()).pathname === promptPath && request.method() === "POST"

    let submissions = 0
    page.on("request", (request) => { if (improving(request)) submissions += 1 })
    const admitted = page.waitForResponse((response) => improving(response.request()))

    await report.getByRole("button", { name: "Внести улучшения", exact: true }).click()
    const response = await admitted
    expect(response.status()).toBe(200)
    const queued = readAdmitted(await response.json()).data
    expect(queued.delivery).toBe("queue")

    const approval = Schema.decodeUnknownSync(Schema.Struct({
      id: Schema.String,
      metadata: Schema.Record(Schema.String, Schema.Json),
    }))(response.request().postDataJSON())

    expect(approval.id).toBe(queued.id)
    expect(approval.metadata["loginom.improveCheck"]).toEqual(expect.stringMatching(/^[a-f0-9]{64}$/))

    // Re-submit the previous plan reference with the edited text. The server must discard it on edit.
    const url = new URL(`./inbox/${queued.id}`, response.url())

    const edited = await page.request.put(url.href, {
      data: { text: "Объясни план без изменений.", delivery: "queue", metadata: approval.metadata },
    })

    expect(edited.status()).toBe(204)
    const inbox = await page.request.get(new URL("./inbox", response.url()).href)
    expect(inbox.status()).toBe(200)
    expect(await inbox.json()).toMatchObject({ data: [{ id: queued.id, payload: { text: "Объясни план без изменений." } }] })

    await gate.releaseHostStep()
    await gate.waitForConversation(sessionID)

    const answer = page.locator(`[data-message-id=${JSON.stringify(queued.id)}]`)
      .getByText("Объяснил план. Пакет остался прежним.", { exact: true })

    await expect(answer).toBeAttached()
    expect(submissions).toBe(1)

    const after = await gate.status()
    expect(after.check?.remote).toBe(original)
    expect(after.check?.copyExists).toBe(false)
    expect(after.calls).toEqual([])
  })
})

for (const change of ["change-package", "change-connection"] as const) {
  test(`Improvement refuses a checked source after ${change}`, async ({ page, baseURL }, info) => {
    if (!baseURL) throw Error("Missing Playwright app URL")
    test.setTimeout(120_000)

    await withLoginomGate({ page, baseURL, scenario: "check", info }, async (gate) => {
      const sessionID = await startCheck(page)
      const report = await openReport(page)
      const original = (await gate.status()).check?.remote

      const admitted = page.waitForResponse((response) =>
        new URL(response.url()).pathname === `/api/session/${sessionID}/prompt` && response.request().method() === "POST",
      )

      await report.getByRole("button", { name: "Внести улучшения", exact: true }).click()
      const response = await admitted
      expect(response.status()).toBe(200)
      const { id } = readAdmitted(await response.json()).data
      const allow = copyDock(page).getByRole("button", { name: once, exact: true })
      await expect(allow).toBeVisible()
      await gate.controlCheck(change)
      await allow.click()

      const turn = await turnWithReply(page, id, "Проверьте пакет заново.")
      await expect(turn.getByRole("region", { name: "Изменения пакета" })).toHaveCount(0)
      const after = await gate.status()
      expect(after.improve).toBeUndefined()

      if (change === "change-package") {
        expect(after.check?.remote).not.toBe(original)
        expect(after.calls).toEqual(["dock_prepare"])
      } else {
        expect(after.check?.remote).toBe(original)
        expect(after.calls).toEqual([])
      }
    })
  })
}

test("An open copy cannot be saved from an improvement after the checked source changes", async ({ page, baseURL }, info) => {
  if (!baseURL) throw Error("Missing Playwright app URL")
  test.setTimeout(120_000)

  await withLoginomGate({ page, baseURL, scenario: "check", info }, async (gate) => {
    const sessionID = await startCheck(page)
    const report = await openReport(page)

    const submitted = page.waitForResponse((response) =>
      new URL(response.url()).pathname === `/api/session/${sessionID}/prompt` && response.request().method() === "POST",
    )

    await report.getByRole("button", { name: "Внести улучшения", exact: true }).click()
    const first = await submitted
    expect(first.status()).toBe(200)
    const original = readAdmitted(await first.json()).data.id

    await copyDock(page).getByRole("button", { name: once, exact: true }).click()
    await finishTurn(page, original, true)
    const before = (await gate.status()).improve

    expect(before?.calls).toEqual(["begin", "rename", "verify", "checkpoint"])
    await gate.controlCheck("change-package")
    await gate.controlCheck("reuse-copy")

    const prompt = Schema.decodeUnknownSync(Schema.Struct({
      text: Schema.String,
      metadata: Schema.Record(Schema.String, Schema.Json),
    }))(first.request().postDataJSON())

    const repeated = await page.request.post(first.url(), { data: { ...prompt, delivery: "queue" } })

    expect(repeated.status()).toBe(200)
    const { id } = readAdmitted(await repeated.json()).data

    await permission(page).filter({ hasNotText: copyQuestion }).getByRole("button", { name: once, exact: true }).click()
    const turn = await turnWithReply(page, id, "Проверьте пакет заново.")
    await expect(turn.getByRole("region", { name: "Изменения пакета" })).toHaveCount(0)
    await expect(copyDock(page)).toHaveCount(0)

    const after = await gate.status()

    expect(after.calls).toEqual(["dock_prepare", "dock_node_apply", "dock_node_wait", "dock_action_run", "dock_action_run"])
    expect(after.improve?.calls).toEqual(["begin", "rename", "verify", "checkpoint"])
    expect(after.improve?.copy).toBe(before?.copy)
    expect(after.improve?.original).not.toBe(before?.original)
  })
})

const refusedCopy = {
  declined: "Вы отклонили создание копии.",
  settings: "Запрещено в «Разрешениях». Чтобы изменить настройку, откройте «Разрешения».",
  policy: "Политика администратора запрещает создание копии.",
}

function conversationID(page: Page) {
  const session = new URL(page.url()).pathname.split("/").at(-1)

  if (!session) throw Error("Missing conversation ID")

  return session
}

for (const mode of ["declined", "settings", "policy"] as const) {
  test(`Improve offers a read-only check after the ${mode} copy refusal`, async ({ page, baseURL }, info) => {
    if (!baseURL) throw Error("Missing Playwright app URL")
    test.setTimeout(120_000)

    await withLoginomGate({ page, baseURL, scenario: "check", info, denyCopy: mode === "policy" }, async (gate) => {
      if (mode === "settings") {
        await page.goto(new URL("/settings?tab=permissions", page.url()).href)
        const setting = page.getByRole("combobox", { name: "Сохранять пакеты в Loginom", exact: true })
        await expect(setting).toHaveValue("ask")
        await setting.selectOption({ label: "Запрещено" })
        await expect(setting).toBeEnabled()
        await expect(setting).toHaveValue("deny")
      }

      await fromPackage(page)
      const before = (await gate.status()).check
      expect(before).toMatchObject({ copyExists: false })
      const prompt = await startTurn(page)

      if (mode === "declined") {
        const decline = copyDock(page).getByRole("button", { name: "Отклонить", exact: true })
        await decline.click({ trial: true })
        await screenshot(page, info, "copy-question")
        await decline.click()
      }

      const session = conversationID(page)
      await gate.waitForConversation(session)

      const turn = await turnWithReply(page, prompt, refusedCopy[mode] + " Могу проверить исходный пакет без правок.")
      await expect(turn.getByRole("region", { name: "Изменения пакета" })).toHaveCount(0)
      await expect(copyDock(page)).toHaveCount(0)
      const openPermissions = turn.getByRole("button", { name: "Открыть «Разрешения»", exact: true })
      await expect(openPermissions).toHaveCount(mode === "settings" ? 1 : 0)
      await screenshot(page, info, "copy-" + mode)

      if (mode === "settings") {
        const conversation = page.url()
        await openPermissions.click()
        await expect(page).toHaveURL(/\/settings\?tab=permissions$/)
        await expect(page.getByRole("combobox", { name: "Сохранять пакеты в Loginom", exact: true })).toHaveValue("deny")
        await page.goBack()
        await expect(page).toHaveURL(conversation)
      }

      const after = await gate.status()
      expect(after.calls).toEqual([])
      expect(after.check).toMatchObject({
        remote: before?.remote,
        copyExists: false,
        storageCalls: before?.storageCalls,
      })
      await info.attach("copy-refusal.json", {
        body: JSON.stringify({
          session,
          prompt,
          originalBefore: before?.remote,
          originalAfter: after.check?.remote,
          copyExists: after.check?.copyExists,
        }),
        contentType: "application/json",
      })

      const actions = page.getByRole("group", { name: "Что сделать с пакетом" })
      await actions.getByRole("button", { name: "Проверить и улучшить", exact: true }).click()
      expect(await authorizeCheck(page)).toBe(session)
      await expect(page.getByRole("heading", { name: "Проверка завершена", exact: true })).toBeVisible()
      await openReport(page)
      expect((await gate.status()).check).toMatchObject({
        remote: before?.remote,
        copyExists: false,
        storageCalls: ["packages.download"],
      })
    })
  })
}

test("Check refuses a different package or a conversation with a write after the copy refusal", async ({ page, baseURL }, info) => {
  if (!baseURL) throw Error("Missing Playwright app URL")
  test.setTimeout(120_000)

  await withLoginomGate({ page, baseURL, scenario: "check", info }, async (gate) => {
    await fromPackage(page)
    await startTurn(page)
    await copyDock(page).getByRole("button", { name: "Отклонить", exact: true }).click()
    const session = conversationID(page)
    await gate.waitForConversation(session)

    expect(await gate.checkConversation(session, "/user/Контроль.lgp")).toBe(false)

    await editor(page).fill("Запиши примечание в рабочую папку.")
    const written = await startTurn(page)
    await permission(page).getByRole("button", { name: once, exact: true }).click()
    await gate.waitForConversation(session)
    await turnWithReply(page, written, "Примечание записано.")
    expect((await gate.status()).check?.memoWritten).toBe(true)
    expect(await gate.checkConversation(session, source)).toBe(false)
    expect((await gate.status()).check?.storageCalls).toEqual([])
  })
})

for (const mode of ["declined", "approved", "settings", "policy"] as const) {
  test(`Comparison handles the ${mode} export decision`, async ({ page, baseURL }, info) => {
    if (!baseURL) throw Error("Missing Playwright app URL")
    test.setTimeout(120_000)

    await withLoginomGate({ page, baseURL, scenario: "check", info, denyExports: mode === "policy" }, async (gate) => {
      if (mode !== "policy") {
        await page.goto(new URL("/settings?tab=permissions", page.url()).href)
        const setting = page.getByRole("combobox", { name: "Запускать сценарии с выгрузками", exact: true })
        const value = mode === "settings" ? "deny" : "allow"
        await setting.selectOption(value)
        await expect(setting).toBeEnabled()
        await expect(setting).toHaveValue(value)
      }

      await gate.controlCheck("compare-exports")
      await fromPackage(page)
      const prompt = await startTurn(page)
      await copyDock(page).getByRole("button", { name: once, exact: true }).click()

      await expect(copyDock(page)).toHaveCount(0)

      const questionText = "Запускать сценарии с выгрузками?"
      const question = permission(page).filter({ hasText: questionText })
      const checkpoint = permission(page).filter({ hasNotText: questionText })
      const allow = mode === "approved"

      if (mode === "approved" || mode === "declined") {
        await expect(question.or(checkpoint)).toBeVisible()
        const before = await gate.status()
        expect(before.check?.comparisonExport).toBe(false)
        expect(before.calls).toEqual(["dock_prepare"])
        await expect(question.getByRole("listitem")).toHaveText(["Выгрузка городов", "Выгрузка регионов"])
        await expect(question.getByRole("button", { name: "Разрешать в этом разговоре" })).toHaveCount(0)
        const decision = question.getByRole("button", { name: allow ? once : "Отклонить", exact: true })
        await decision.click({ trial: true })
        await screenshot(page, info, "export-question-" + mode)
        await decision.click()
      }

      await checkpoint.getByRole("button", { name: once, exact: true }).click()
      await expect(question).toHaveCount(0)
      await gate.waitForConversation(conversationID(page))
      const after = await gate.status()
      expect(after.check?.comparisonExport).toBe(allow)
      expect(after.calls).toEqual(allow
        ? ["dock_prepare", "dock_node_read", "dock_action_run"]
        : ["dock_prepare", "dock_action_run"])
      const turn = await turnWithReply(page, prompt, allow ? success : "Сверка запуском не выполнена.")
      const card = turn.getByRole("region", { name: "Изменения пакета" })
      await expect(card).toBeVisible()

      if (!allow) await expect(card.getByText("Проверено приложением", { exact: true })).toHaveCount(0)
    })
  })
}

for (const mode of ["conversation", "allowed"] as const) {
  test(`Improve honors the ${mode} copy permission`, async ({ page, baseURL }, info) => {
    if (!baseURL) throw Error("Missing Playwright app URL")
    test.setTimeout(120_000)

    await withLoginomGate({ page, baseURL, scenario: "check", info }, async (gate) => {
      if (mode === "allowed") {
        await page.goto(new URL("/settings?tab=permissions", page.url()).href)
        const setting = page.getByRole("combobox", { name: "Сохранять пакеты в Loginom", exact: true })
        await expect(setting).toHaveValue("ask")
        await setting.selectOption({ label: "Разрешено" })
        await expect(setting).toBeEnabled()
        await expect(setting).toHaveValue("allow")
      }

      await fromPackage(page)
      const first = await startTurn(page)

      if (mode === "conversation") {
        await copyDock(page).getByRole("button", { name: "Разрешать в этом разговоре", exact: true }).click()
      }

      await finishTurn(page, first, mode === "conversation")

      await editor(page).fill("Улучши ещё раз пакет Loginom по исходному пути " + exactPath)
      const repeated = await startTurn(page)
      await finishTurn(page, repeated, mode === "conversation")
      expect((await gate.status()).improve?.calls).toEqual(["begin", "checkpoint", "begin", "checkpoint"])
    })
  })
}
