import { expect, test, type Page } from "@playwright/test"
import { openLoginomProjects, restoredDraft, sales } from "../utils/loginom-projects"
import { assistantMessage, textPart, toolPart, userMessage, userText } from "../utils/timeline"
import { loginomPackages, openPicker, openProduct, packageSkills, plus } from "../utils/loginom-packages"

type Prompt = { text?: unknown; skills?: unknown; metadata?: unknown }

const skills = [{ id: "loginom-dashboard" }, { id: "loginom-automation" }]

const card = (page: Page) => page.getByRole("group", { name: "Что сделать с пакетом" })

async function open(page: Page, input: Parameters<typeof openProduct>[1] = {}) {
  const prompts: Prompt[] = []
  await openProduct(page, { skills: packageSkills, onPrompt: ({ body }) => void prompts.push(body), ...input })

  return { prompts, editor: page.locator('[data-component="composer-editor"]') }
}

async function pick(page: Page) {
  const picker = await openPicker(page)
  await picker.getByRole("option", { name: /^Маржа/ }).click()
  await expect(card(page)).toBeVisible()
}

async function attach(page: Page) {
  const chooser = page.waitForEvent("filechooser")
  await plus(page).click()
  await page.getByRole("menuitem", { name: /Файл с компьютера/ }).click()
  await (await chooser).setFiles({ name: "Склад.lgp", mimeType: "application/octet-stream", buffer: Buffer.from("demo") })
  await expect(card(page)).toBeVisible()
}

const fromLoginom = {
  text: '@loginom-dashboard @loginom-automation Построй дашборд по пакету Loginom "/user/Маржа.lgp". Исходный пакет не меняй.',
  skills,
  metadata: { shownText: "Построить дашборд по пакету «Маржа.lgp»", comments: [] },
}

for (const theme of ["light", "dark"] as const)
  for (const width of [1280, 390])
    test.describe(`at ${width} px in the ${theme} theme`, () => {
      test.use({ viewport: { width, height: 844 }, colorScheme: theme })

      test("a package from Loginom becomes a dashboard in one click", async ({ page }, info) => {
        const shot = (name: string) =>
          page.screenshot({ path: info.outputPath(`entry-${name}-${width}-${theme}.png`), animations: "disabled" })

        const { prompts, editor } = await open(page)
        await pick(page)
        const buttons = card(page).getByRole("button")
        await expect(buttons).toHaveText(["Проверить пакет", "Построить дашборд", "Улучшить", "Ещё"])
        const build = card(page).getByRole("button", { name: "Построить дашборд" })
        await expect(build).toBeInViewport({ ratio: 1 })
        // The actions take two rows at most, so the field stays in sight.
        const rows = new Set((await Promise.all((await buttons.all()).map((item) => item.boundingBox()))).map((box) => box?.y))
        expect(rows.size).toBeLessThanOrEqual(2)
        await shot("package")

        await build.click()
        await expect.poll(() => prompts).toMatchObject([fromLoginom])
        await expect(page.getByText("Построить дашборд по пакету «Маржа.lgp»", { exact: true })).toBeVisible()
        await expect(card(page)).toHaveCount(0)
        await expect(editor).toHaveText("")
        await shot("package-sent")
      })

      test("a package from this computer becomes a dashboard in one click", async ({ page }, info) => {
        const { prompts } = await open(page)
        await attach(page)
        await expect(card(page).getByRole("button")).toHaveText(["Построить дашборд", "Ещё"])
        await page.screenshot({ path: info.outputPath(`entry-file-${width}-${theme}.png`), animations: "disabled" })

        await card(page).getByRole("button", { name: "Построить дашборд" }).click()
        await expect.poll(() => prompts).toMatchObject([
          {
            text: expect.stringMatching(
              /^@loginom-dashboard @loginom-automation Построй дашборд по приложенному пакету "Склад\.lgp"\. Исходный пакет не меняй\.\nAttached file: `.*Склад\.lgp`$/,
            ),
            skills,
            metadata: { shownText: "Построить дашборд по пакету «Склад.lgp»", attachments: [{ name: "Склад.lgp" }] },
          },
        ])
        await expect(card(page)).toHaveCount(0)
      })
    })

test("the packages page builds a dashboard in the conversation it was opened from", async ({ page }, info) => {
  const { prompts } = await open(page)
  await pick(page)
  await card(page).getByRole("button", { name: "Ещё" }).click()
  await expect(page.getByRole("heading", { name: "Маржа.lgp" })).toBeVisible()
  const actions = page.getByRole("region", { name: "Что сделать с пакетом" }).getByRole("button")
  await expect(actions).toHaveText([/^Проверить пакет/, /^Построить дашборд/, /^Улучшить/])
  await page.screenshot({ path: info.outputPath("entry-packages-page-1280-light.png"), animations: "disabled" })
  await actions.nth(1).click()
  await expect.poll(() => prompts).toMatchObject([fromLoginom])
  await expect(page.getByText("Построить дашборд по пакету «Маржа.lgp»", { exact: true })).toBeVisible()
  await expect(card(page)).toHaveCount(0)
})

test("the person's unfinished words go along, and Loginom that is not ready does not stop the button", async ({ page }) => {
  const { connection, onRpc } = loginomPackages()
  const { prompts, editor } = await open(page, { onRpc })
  await pick(page)
  await editor.fill("Нужны итоги по филиалам")
  connection.state = "starting"
  await card(page).getByRole("button", { name: "Построить дашборд" }).click()
  await expect.poll(() => prompts).toMatchObject([{ text: `Нужны итоги по филиалам\n\n${fromLoginom.text}`, skills }])
  // The short line would hide the person's own words.
  expect(prompts[0]?.metadata).not.toHaveProperty("shownText")
  await expect(card(page)).toHaveCount(0)
})

test("a package already on screen goes at once, even when the connection check hangs", async ({ page }) => {
  const packages = loginomPackages()
  const hung = Promise.withResolvers<void>()
  const state = { hangs: false, asked: 0 }
  const { prompts } = await open(page, {
    onRpc: async (request) => {
      if (state.hangs && request.rpcID === "loginom.connection" && request.method === "status") {
        state.asked++
        await hung.promise
      }

      return packages.onRpc(request)
    },
  })
  await pick(page)
  state.hangs = true
  await expect.poll(() => state.asked).toBeGreaterThan(0)
  await card(page).getByRole("button", { name: "Построить дашборд" }).click()
  await expect.poll(() => prompts, { timeout: 2_000 }).toMatchObject([fromLoginom])
  hung.resolve()
})

test.describe("when the server has no dashboard skill", () => {
  const without = packageSkills.filter((skill) => skill.id !== "loginom-dashboard")

  const missing = (page: Page) =>
    page.getByText("На этом сервере нет навыка «loginom-dashboard». Перезапустите или обновите приложение.", { exact: true })

  test("a package's button says so at once and keeps the package", async ({ page }) => {
    const { prompts, editor } = await open(page, { skills: without })
    await pick(page)
    await editor.fill("Нужны итоги")
    await card(page).getByRole("button", { name: "Построить дашборд" }).click()
    await expect(missing(page)).toBeVisible({ timeout: 2_000 })
    await expect(editor).toHaveText("Нужны итоги")
    await expect(card(page)).toBeVisible()
    expect(prompts).toEqual([])
  })

  test("the button under an answer says so at once", async ({ page }) => {
    const { prompts } = await open(page, { skills: without, pageMessages: answered(totals()) })
    await page.getByRole("button", { name: "Построить дашборд", exact: true }).click()
    await expect(missing(page)).toBeVisible({ timeout: 2_000 })
    expect(prompts).toEqual([])
  })
})

test("a skill list that is still loading is waited for, not reported as missing", async ({ page }) => {
  const listed = Promise.withResolvers<void>()
  const asked: string[] = []
  const prompts = await openWithProjects(page)
  const dialog = await catalogEntry(page)
  await page.route(/\/api\/skill(?:\?|$)/, async (route) => {
    asked.push(route.request().url())
    await listed.promise
    await route.fallback()
  })
  await dialog.getByRole("button", { name: "Выбрать пакет" }).click()
  await page.getByRole("dialog", { name: "Построить дашборд: какой пакет?" }).getByRole("option", { name: /^Маржа/ }).click()
  await expect.poll(() => asked.length).toBeGreaterThan(0)
  await expect(plus(page)).toBeEnabled()
  await page.waitForTimeout(500)
  await expect(page.getByText("На этом сервере нет навыка")).toHaveCount(0)
  expect(prompts).toEqual([])
  listed.resolve()
  await expect.poll(() => prompts).toMatchObject([fromLoginom])
})

async function openWithProjects(page: Page, input: Parameters<typeof openLoginomProjects>[1] = {}) {
  const prompts: Prompt[] = []
  await openLoginomProjects(page, {
    skills: packageSkills,
    onRpc: loginomPackages().onRpc,
    onPrompt: ({ body }) => void prompts.push(body),
    ...input,
  })

  return prompts
}

const catalogEntry = async (page: Page) => {
  await page.getByRole("button", { name: "Каталог" }).first().click()
  const entry = page.getByRole("article").filter({ has: page.getByRole("heading", { name: "Построить дашборд" }) })
  await entry.getByRole("button", { name: "Начать разговор" }).click()

  return page.getByRole("dialog", { name: "Построить дашборд" })
}

test("the catalogue asks for the package first and then sends the same request", async ({ page }, info) => {
  const prompts = await openWithProjects(page)
  const dialog = await catalogEntry(page)
  await page.screenshot({ path: info.outputPath("entry-catalog-1280-light.png"), animations: "disabled" })
  await dialog.getByRole("button", { name: "Выбрать пакет" }).click()
  const picker = page.getByRole("dialog", { name: "Построить дашборд: какой пакет?" })
  await picker.getByRole("option", { name: /^Маржа/ }).click()
  await expect.poll(() => prompts).toMatchObject([fromLoginom])
})

test("the catalogue asks for the file at once and offers a dashboard of it", async ({ page }) => {
  const prompts = await openWithProjects(page, {
    onFileWrite: () => {},
    onRpc: ({ rpcID }) =>
      rpcID === "loginom.file-summary"
        ? { output: { status: "table", rows: 24, columns: [{ name: "Филиал", kind: "text" }, { name: "Сумма", kind: "number" }] } }
        : undefined,
  })
  const dialog = await catalogEntry(page)
  const chooser = page.waitForEvent("filechooser")
  await dialog.getByRole("button", { name: "Взять Excel или CSV" }).click()
  const files = await chooser
  await expect(page.getByRole("heading", { level: 1, name: "Что сделать в Loginom?" })).toBeVisible()
  expect(prompts).toEqual([])
  await files.setFiles({ name: "sales.csv", mimeType: "text/csv", buffer: Buffer.from("a;1") })
  await expect(page.locator('[data-slot="start-file"]').getByRole("button", { name: "Построить дашборд" })).toBeVisible()
  expect(prompts).toEqual([])

  // The chooser belongs to that one conversation.
  let again = 0
  page.on("filechooser", () => void again++)
  await page.keyboard.press("Control+n")
  await expect(page.locator('[data-slot="start-file"]')).toHaveCount(0)
  await page.waitForTimeout(300)
  expect(again).toBe(0)
})

// The path of the package on the card, as the model reads it.
const margin = 'The user referenced the saved package on the Loginom server {"name":"Маржа.lgp","path":"/user/Маржа.lgp"}.'

const note = { type: "note", origin: "loginom-gui", label: "Маржа.lgp" }

const totals = (label = "Итоги", guid = "g", rowCount = 24, port = 0) => ({
  v: 1, operationId: guid, state: "settled", status: "SUCCEEDED",
  node: { guid, label, type: "transform.group_data" },
  ports: [{
    index: port, guid: `${guid}-out`, rowCount, columnCount: 1,
    preview: {
      schema: [{ index: 0, name: "Филиал", label: "Филиал", type: "string" }],
      sample: [[{ type: "string", value: "Тула", is_null: false }]],
      sampleComplete: false,
    },
  }],
})

const answered = (...results: ReturnType<typeof totals>[]) => () => ({
  items: [
    userMessage([userText("Посчитай итоги")]),
    assistantMessage([
      ...results.map((loginom) =>
        toolPart(`prt_${loginom.operationId}`, "loginom_dock_node_apply", "completed", {}, { metadata: { loginom } }),
      ),
      textPart("prt_answer", "Итоги готовы."),
    ]),
  ],
})

test.describe("a request about something else takes the package on the card along", () => {
  test("from the button under an answer", async ({ page }) => {
    const { prompts } = await open(page, { pageMessages: answered(totals()) })
    await pick(page)
    await page.getByRole("button", { name: "Построить дашборд", exact: true }).first().click()
    await expect.poll(() => prompts).toMatchObject([
      { text: expect.stringMatching(/^@loginom-dashboard .* по результату узла /), metadata: { shownText: "Построить дашборд", comments: [note] } },
    ])
    expect(String(prompts[0]?.text).split("\n").at(-1)).toBe(margin)
    await expect(card(page)).toHaveCount(0)
  })

  test("from the package attached beside it", async ({ page }) => {
    const { prompts } = await open(page)
    await pick(page)
    await plus(page).click()
    const chooser = page.waitForEvent("filechooser")
    await page.getByRole("menuitem", { name: /Файл с компьютера/ }).click()
    await (await chooser).setFiles({ name: "Склад.lgp", mimeType: "application/octet-stream", buffer: Buffer.from("demo") })
    await expect(card(page)).toHaveCount(2)
    await card(page).last().getByRole("button", { name: "Построить дашборд" }).click()
    await expect.poll(() => prompts).toMatchObject([
      { text: expect.stringContaining('по приложенному пакету "Склад.lgp"'), metadata: { comments: [note] } },
    ])
    expect(String(prompts[0]?.text).split("\n").at(-1)).toBe(margin)
    await expect(card(page)).toHaveCount(0)
  })

  test("from the table on the card of a new conversation", async ({ page }) => {
    const prompts: Prompt[] = []
    const packages = loginomPackages()
    await openLoginomProjects(page, {
      ...restoredDraft("draft_table", sales.directory),
      skills: packageSkills,
      onFileWrite: () => {},
      onPrompt: ({ body }) => void prompts.push(body),
      onRpc: (request) =>
        request.rpcID === "loginom.file-summary"
          ? { output: { status: "table", rows: 24, columns: [{ name: "Филиал", kind: "text" }, { name: "Сумма", kind: "number" }] } }
          : packages.onRpc(request),
    })
    await expect(plus(page)).toBeEnabled()
    await pick(page)
    await page.locator('input[type="file"]').setInputFiles({ name: "sales.csv", mimeType: "text/csv", buffer: Buffer.from("a;1") })
    await page.locator('[data-slot="start-file"]').getByRole("button", { name: "Построить дашборд" }).click()
    await expect.poll(() => prompts).toMatchObject([
      { text: expect.stringContaining("Построй дашборд по приложенному файлу"), metadata: { comments: [note] } },
    ])
    expect(String(prompts[0]?.text).split("\n").at(-1)).toBe(margin)
    await expect(card(page)).toHaveCount(0)
  })
})

test("clicking a package's button twice sends one request", async ({ page }) => {
  const prompts: Prompt[] = []
  const starting = Promise.withResolvers<void>()
  await openLoginomProjects(page, {
    ...restoredDraft("draft_twice", sales.directory),
    skills: packageSkills,
    onRpc: loginomPackages().onRpc,
    onPrompt: ({ body }) => void prompts.push(body),
    onSessionCreate: () => starting.promise,
  })
  await expect(plus(page)).toBeEnabled()
  await pick(page)
  const build = card(page).getByRole("button", { name: "Построить дашборд" })
  await build.click()
  await build.click({ timeout: 1_000 }).catch(() => {})
  starting.resolve()
  await expect.poll(() => prompts).toMatchObject([fromLoginom])
  await expect(page.getByText("Построить дашборд по пакету «Маржа.lgp»", { exact: true })).toBeVisible()
  await expect(page.locator('[data-component="composer-editor"]')).toHaveText("")
  expect(prompts).toHaveLength(1)
})

test("a request for another package from the packages page names both", async ({ page }) => {
  const { prompts } = await open(page)
  await pick(page)
  await card(page).getByRole("button", { name: "Ещё" }).click()
  await page.getByRole("button", { name: "Из Loginom" }).click()
  await page.getByRole("dialog").getByRole("option", { name: /^Выручка/ }).click()
  await expect(page.getByRole("heading", { name: "Выручка.lgp" })).toBeVisible()
  await page.getByRole("button", { name: /^Построить дашборд/ }).click()
  await expect.poll(() => prompts).toMatchObject([
    { text: expect.stringContaining('по пакету Loginom "/user/Выручка.lgp"'), metadata: { comments: [note] } },
  ])
  await expect(card(page)).toHaveCount(0)
})
