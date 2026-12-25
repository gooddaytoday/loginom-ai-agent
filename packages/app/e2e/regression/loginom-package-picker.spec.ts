import { expect, test, type Page } from "@playwright/test"
import { pageMessagesFrom, T0 } from "../utils/app"
import { loginomPackages, openPicker, openProduct, packageSkills, plus } from "../utils/loginom-packages"
import { openLoginomProjects, restoredDraft, sales } from "../utils/loginom-projects"

test("the product's «+» menu says what each entry is for and shows the model", async ({ page }, testInfo) => {
  await openProduct(page)
  await plus(page).click()
  const menu = page.getByRole("menu")
  await expect(menu.getByRole("menuitem", { name: "Пакет из Loginom", exact: true })).toContainText("Проверить, исправить")
  await expect(menu.getByRole("menuitem", { name: "Файл с компьютера", exact: true })).toContainText("Excel, CSV")
  await expect(menu.getByRole("menuitem", { name: "Каталог", exact: true })).toContainText("Готовые задачи")
  await expect(menu.getByRole("menuitem", { name: "Быстрые команды", exact: true })).toBeVisible()
  await expect(menu.getByRole("menuitem", { name: "Упомянуть файл или разговор", exact: true })).toBeVisible()
  await expect(menu.getByRole("menuitem", { name: /^Модель/ })).toContainText("Sol")
  await page.screenshot({ path: testInfo.outputPath("menu.png"), animations: "disabled" })
  const effort = menu.getByRole("menuitem", { name: /^Усилие/ })
  await expect(effort).toContainText("По умолчанию")
  await effort.hover()
  await expect(page.getByRole("menuitemradio")).toHaveText(["По умолчанию", "high"])
  await page.getByRole("menuitemradio", { name: /high/i }).click()
  await plus(page).click()
  await expect(effort).toContainText(/high/i)
})

test("with the terminal on, the shell row lines up with the rows above it", async ({ page }) => {
  await openProduct(page, {
    configEntries: [{ type: "document", info: { permissions: [{ action: "shell", resource: "*", effect: "ask" }] } }],
  })
  await plus(page).click()
  const rows = page.getByRole("menu").getByRole("menuitem")
  const left = async (name: string) => (await rows.getByText(name, { exact: true }).boundingBox())?.x
  await expect(rows.filter({ hasText: "Команда оболочки" })).toContainText("!")
  expect(await left("Команда оболочки")).toBe(await left("Быстрые команды"))
  await rows.getByText("Команда оболочки", { exact: true }).click()
  await expect(page.locator('[data-action="composer-exit-shell"]')).toBeVisible()
})

test("one search finds packages in every folder and the keyboard picks one", async ({ page }) => {
  await openProduct(page)
  const picker = await openPicker(page)
  const search = picker.getByRole("combobox", { name: "Найти пакет во всех папках" })
  const rows = picker.getByRole("option")
  await expect(rows).toHaveText([/^Выручка/, /^Маржа/])
  await expect(search).toBeFocused()
  await page.keyboard.type("маржа")
  await expect(rows).toHaveText([/^Общая маржаОбщие папки/, /^МаржаМоя папка/, /^Маржа прошлого годаМоя папка \/ Архив/])
  // A folder without access does not hide what the others gave, and the search says it is not complete.
  await expect(picker.getByRole("alert")).toHaveCount(0)
  await expect(picker.getByRole("status")).toHaveText("Найдено: 3 · не прочитано папок: 1")
  await page.keyboard.press("ArrowDown")
  await page.keyboard.press("ArrowDown")
  await page.keyboard.press("Enter")
  await expect(picker).toHaveCount(0)
  await expect(page.getByText("Маржа прошлого года.lgp", { exact: true })).toBeVisible()
})

test("a folder without access says so and leaves the rest of the picker working", async ({ page }) => {
  await openProduct(page)
  const picker = await openPicker(page)
  const folders = picker.getByRole("navigation", { name: "Папки Loginom" })
  await folders.getByRole("button", { name: "Закрытая" }).click()
  await expect(picker.getByRole("alert")).toHaveText("Не удалось прочитать папку Loginom. Проверьте подключение и права доступа.")
  await folders.getByRole("button", { name: "Архив" }).click()
  await expect(picker.getByRole("option")).toHaveText([/^Маржа прошлого года/])
  await expect(picker.getByRole("alert")).toHaveCount(0)
})

test("the picker opens with the folders it saw last while Loginom signs in again", async ({ page }) => {
  let held: Promise<void> | undefined
  await openProduct(page, { onRpc: loginomPackages(() => held).onRpc })
  const picker = await openPicker(page)
  await expect(picker.getByRole("option")).toHaveCount(2)
  await expect(picker.getByRole("button", { name: "Архив" })).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(picker).toHaveCount(0)

  const signIn = Promise.withResolvers<void>()
  held = signIn.promise
  await openPicker(page)
  await expect(picker.getByRole("option")).toHaveText([/^Выручка/, /^Маржа/])
  await expect(picker.getByRole("status")).toContainText("обновляем…")
  signIn.resolve()
  await expect(picker.getByRole("status")).not.toContainText("обновляем…")
})

test("the product's «/» list names what each command does, and an empty «@» says what to type", async ({ page }) => {
  await openProduct(page)
  await plus(page).click()
  await page.getByRole("menuitem", { name: "Быстрые команды", exact: true }).click()
  const suggestions = page.locator('[data-component="composer-suggestions"]')
  await expect(suggestions.getByRole("button", { name: "Новый разговор /new" })).toBeVisible()
  await page.keyboard.press("Escape")
  await plus(page).click()
  await page.getByRole("menuitem", { name: "Упомянуть файл или разговор", exact: true }).click()
  await expect(suggestions).toHaveText("Начните вводить имя файла или разговора")
})

for (const from of ["the field", "the packages page"])
  test(`«Проверить пакет» on ${from} sends the request at once`, async ({ page }) => {
    const prompts: unknown[] = []
    await openProduct(page, { skills: packageSkills, onPrompt: ({ body }) => void prompts.push(body) })
    const picker = await openPicker(page)
    await picker.getByRole("option", { name: /^Маржа/ }).click()
    const actions = page.getByRole("group", { name: "Что сделать с пакетом" })
    await expect(actions).toBeVisible()

    if (from === "the packages page") {
      await actions.getByRole("button", { name: "Ещё" }).click()
      await expect(page.getByRole("heading", { name: "Маржа.lgp" })).toBeVisible()
    }

    await page.getByRole("button", { name: /^Проверить пакет/ }).click()
    await expect.poll(() => prompts).toMatchObject([
      {
        text: '@package-review Проверь пакет по пути "/user/Маржа.lgp". В пакете ничего не меняй.',
        skills: [{ id: "package-review" }],
        metadata: { shownText: "Проверить пакет «Маржа.lgp»", comments: [] },
      },
    ])
    await expect(page.getByText("Проверить пакет «Маржа.lgp»", { exact: true })).toBeVisible()
    await expect(actions).toHaveCount(0)
    await expect(page.locator('[data-component="composer-editor"]')).toHaveText("")
  })

for (const theme of ["light", "dark"] as const)
  for (const width of [1280, 390])
    test.describe(`at ${width} px in the ${theme} theme`, () => {
      test.use({ viewport: { width, height: 844 }, colorScheme: theme })

      test("a selected package goes with the person's own message, once", async ({ page }, info) => {
        const prompts: { text?: unknown; metadata?: unknown }[] = []
        await openProduct(page, { onPrompt: ({ body }) => void prompts.push(body) })
        const picker = await openPicker(page)
        await picker.getByRole("button", { name: "Архив" }).click()
        await picker.getByRole("option", { name: /^Маржа прошлого года/ }).click()
        const card = page.getByRole("group", { name: "Что сделать с пакетом" })
        await expect(card).toBeVisible()

        const editor = page.locator('[data-component="composer-editor"]')
        await editor.fill("Сколько здесь филиалов?")
        await editor.press("Enter")
        await expect.poll(() => prompts).toHaveLength(1)
        expect(prompts[0]?.text).toBe(
          'Сколько здесь филиалов?\nThe user referenced the saved package on the Loginom server {"name":"Маржа прошлого года.lgp","path":"/user/Архив/Маржа прошлого года.lgp"}.',
        )
        const [note, ...rest] = (prompts[0]?.metadata as { comments: object[] }).comments
        expect(rest).toEqual([])
        expect(note).toMatchObject({ type: "note", origin: "loginom-gui", label: "Маржа прошлого года.lgp" })
        // The server cancels a note of this plugin whose data is not a node of the conversation.
        expect(note).not.toHaveProperty("data")

        // The package is on the message now, not in the field.
        await expect(card).toHaveCount(0)
        await expect(page.locator('[data-component="composer-attachments"]')).toHaveCount(0)
        await expect(page.getByText("Маржа прошлого года.lgp", { exact: true })).toBeVisible()
        await page.screenshot({ path: info.outputPath(`entry-own-message-${width}-${theme}.png`), animations: "disabled" })

        await editor.fill("А по регионам?")
        await editor.press("Enter")
        await expect.poll(() => prompts).toHaveLength(2)
        expect(prompts[1]?.text).toBe("А по регионам?")
      })
    })

const checked = (page: Page) =>
  page.waitForResponse((response) => /\/api\/rpc\/loginom\.connection\/status(?:\?|$)/.test(response.url()))

const margin = 'The user referenced the saved package on the Loginom server {"name":"Маржа.lgp","path":"/user/Маржа.lgp"}.'

test("a selected package stays and goes with the message while Loginom is not ready", async ({ page }) => {
  const { connection, onRpc } = loginomPackages()
  const prompts: { text?: unknown }[] = []
  await openProduct(page, { onRpc, onPrompt: ({ body }) => void prompts.push(body) })
  const picker = await openPicker(page)
  await picker.getByRole("option", { name: /^Маржа/ }).click()
  const card = page.getByRole("group", { name: "Что сделать с пакетом" })
  await expect(card).toBeVisible()

  connection.state = "starting"
  // The answer to the second check has been applied by the time the third one goes out.

  for (let index = 0; index < 3; index++) await checked(page)
  await expect(card).toBeVisible()

  // The field is mounted again on return, and Loginom is still not ready.
  await page.getByRole("button", { name: "Схема пакета" }).click()
  await expect(page.getByRole("heading", { name: "Пакеты", exact: true })).toBeVisible()
  await page.getByRole("navigation", { name: "Навигация по разговорам" }).getByText("Отчёт", { exact: true }).click()
  await expect(card).toBeVisible()

  const editor = page.locator('[data-component="composer-editor"]')
  await editor.fill("Проверь остатки")
  await editor.press("Enter")
  await expect.poll(() => prompts).toHaveLength(1)
  expect(prompts[0]?.text).toBe(`Проверь остатки\n${margin}`)
  await expect(card).toHaveCount(0)
})

test("a selected package leaves the field once Loginom is ready under another account", async ({ page }) => {
  const { connection, onRpc } = loginomPackages()
  const prompts: { text?: unknown }[] = []
  await openProduct(page, { onRpc, onPrompt: ({ body }) => void prompts.push(body) })
  const picker = await openPicker(page)
  await picker.getByRole("option", { name: /^Маржа/ }).click()
  const card = page.getByRole("group", { name: "Что сделать с пакетом" })
  await expect(card).toBeVisible()

  Object.assign(connection, { username: "another-user", generation: 2, state: "starting" })

  for (let index = 0; index < 2; index++) await checked(page)
  await expect(card).toBeVisible()
  connection.state = "ready"
  await expect(card).toHaveCount(0, { timeout: 10_000 })

  const editor = page.locator('[data-component="composer-editor"]')
  await editor.fill("Проверь остатки")
  await editor.press("Enter")
  await expect.poll(() => prompts).toHaveLength(1)
  expect(prompts[0]?.text).toBe("Проверь остатки")
})

test("«Улучшить» names the package once", async ({ page }) => {
  const prompts: { text?: unknown }[] = []
  await openProduct(page, { skills: packageSkills, onPrompt: ({ body }) => void prompts.push(body) })
  const picker = await openPicker(page)
  await picker.getByRole("option", { name: /^Маржа/ }).click()
  const card = page.getByRole("group", { name: "Что сделать с пакетом" })
  await card.getByRole("button", { name: "Улучшить" }).click()
  const editor = page.locator('[data-component="composer-editor"]')
  await expect(editor).toContainText("/user/Маржа.lgp")
  await editor.press("Enter")
  await expect.poll(() => prompts).toMatchObject([
    {
      text: '@workflow-refactor Улучши пакет Loginom по исходному пути "/user/Маржа.lgp". Внеси правки в рабочую копию.',
      metadata: { comments: [] },
    },
  ])
  await expect(card).toHaveCount(0)
})

test("a message that failed to send comes back with its package", async ({ page }) => {
  const prompts: { text?: unknown }[] = []
  const network = { fails: true }
  await openProduct(page, { onPrompt: ({ body }) => void prompts.push(body) })
  await page.route(/\/api\/session\/ses_picker\/prompt(?:\?|$)/, (route) =>
    network.fails && route.request().method() === "POST" ? route.abort() : route.fallback(),
  )
  const picker = await openPicker(page)
  await picker.getByRole("option", { name: /^Маржа/ }).click()
  await expect(page.getByRole("group", { name: "Что сделать с пакетом" })).toBeVisible()
  const editor = page.locator('[data-component="composer-editor"]')
  await editor.fill("Проверь остатки")
  await editor.press("Enter")
  const chip = page.locator('[data-component="composer-attachments"]').getByText("Маржа.lgp", { exact: true })
  await expect(chip).toBeVisible()
  await expect(editor).toHaveText("Проверь остатки")

  network.fails = false
  await editor.press("Enter")
  await expect.poll(() => prompts).toHaveLength(1)
  expect(prompts[0]?.text).toBe(`Проверь остатки\n${margin}`)
  await expect(chip).toHaveCount(0)
})

test("changing a sent question brings its package back", async ({ page }) => {
  const prompts: { text?: unknown }[] = []

  const comment = {
    type: "note",
    origin: "loginom-gui",
    label: "Маржа.lgp",
    subtitle: "Пакет из Loginom",
    icon: "cube",
    subject: 'the saved package on the Loginom server {"name":"Маржа.lgp","path":"/user/Маржа.lgp"}',
    comment: "",
  }

  await openProduct(page, {
    onPrompt: ({ body }) => void prompts.push(body),
    pageMessages: pageMessagesFrom({
      ses_picker: [
        {
          id: "msg_1",
          type: "user",
          text: `Проверь остатки\n${margin}`,
          metadata: { displayText: "Проверь остатки", comments: [comment], attachments: [] },
          time: { created: T0 },
        },
        { id: "msg_1_idle", type: "idle", outcome: "succeeded", time: { created: T0 + 1 } },
      ],
    }),
  })
  // The message shows its package beside the person's words, without the line for the model.
  await expect(page.getByText("Пакет из Loginom", { exact: true })).toBeVisible()
  await expect(page.getByText("The user referenced")).toHaveCount(0)

  const editor = page.locator('[data-component="composer-editor"]')
  await editor.fill("/undo")
  await page.keyboard.press("Enter")
  await expect(editor).toHaveText("Проверь остатки")
  await expect(page.locator('[data-component="composer-attachments"]').getByText("Маржа.lgp", { exact: true })).toBeVisible()
  await editor.press("Enter")
  await expect.poll(() => prompts).toHaveLength(1)
  expect(prompts[0]?.text).toBe(`Проверь остатки\n${margin}`)
})

test.describe("in a new conversation", () => {
  test.use({ storageState: { cookies: [], origins: [] } })

  async function openNew(page: Page) {
    const sessions: { agent?: unknown }[] = []
    const prompts: { text?: unknown }[] = []
    await openLoginomProjects(page, {
      ...restoredDraft("draft_package", sales.directory),
      onRpc: loginomPackages().onRpc,
      onFileWrite: () => {},
      onSessionCreate: (body) => void sessions.push(body),
      onPrompt: ({ body }) => void prompts.push(body),
    })
    await expect(plus(page)).toBeEnabled()
    const picker = await openPicker(page)
    await picker.getByRole("option", { name: /^Маржа/ }).click()
    const card = page.getByRole("group", { name: "Что сделать с пакетом" })
    await expect(card).toBeVisible()
    const plan = page.getByRole("button", { name: "Сначала план", exact: true })
    await plan.click()
    await expect(plan).toHaveAttribute("aria-pressed", "true")
    const editor = page.locator('[data-component="composer-editor"]')
    await editor.fill("Проверь остатки")

    return { sessions, prompts, card, plan, editor }
  }

  test("a selected package goes with a file under «Сначала план»", async ({ page }) => {
    const { sessions, prompts, card, editor } = await openNew(page)
    await page.locator('input[type="file"]').setInputFiles({
      name: "sales.csv",
      mimeType: "text/csv",
      buffer: Buffer.from("a;b\n1;2"),
    })
    await expect(page.getByRole("heading", { name: "sales.csv" })).toBeVisible()
    await editor.press("Enter")
    await expect.poll(() => prompts).toHaveLength(1)
    expect(sessions).toMatchObject([{ agent: "plan" }])
    const lines = String(prompts[0]?.text).split("\n")
    expect(lines).toEqual(["Проверь остатки", expect.stringMatching(/^Attached file: `.*sales\.csv`$/), margin])
    await expect(page.getByText("Маржа.lgp", { exact: true })).toBeVisible()
    await expect(card).toHaveCount(0)
    await expect(page.locator('[data-component="composer-attachments"]')).toHaveCount(0)
  })

  test("a restarted window keeps the words, not the package, and does not send its path", async ({ page }) => {
    const { prompts, card, plan, editor } = await openNew(page)
    await page.reload()
    await expect(editor).toHaveText("Проверь остатки")
    await expect(plan).toHaveAttribute("aria-pressed", "true")
    await expect(card).toHaveCount(0)
    await editor.press("Enter")
    await expect.poll(() => prompts).toHaveLength(1)
    expect(prompts[0]?.text).toBe("Проверь остатки")
  })
})

test("settings saved again for the same account keep the selected package", async ({ page }) => {
  const { connection, onRpc } = loginomPackages()
  const prompts: { text?: unknown }[] = []
  const viewed: unknown[] = []
  await openProduct(page, {
    onPrompt: ({ body }) => void prompts.push(body),
    onRpc: (request) => {
      if (request.rpcID !== "loginom.window" || request.method !== "openPackage") return onRpc(request)
      viewed.push(Object(request.body).input)

      return { output: "opened" }
    },
  })
  const picker = await openPicker(page)
  await picker.getByRole("option", { name: /^Маржа/ }).click()
  const card = page.getByRole("group", { name: "Что сделать с пакетом" })
  await expect(card).toBeVisible()

  connection.generation = 2
  for (let index = 0; index < 3; index++) await checked(page)
  await expect(card).toBeVisible()

  // What reads the package next must name the connection it is open under now.
  await page.getByRole("button", { name: "Схема пакета" }).click()
  await page.getByRole("button", { name: "Посмотреть в Loginom" }).click()
  await expect.poll(() => viewed).toEqual([{ path: "/user/Маржа.lgp", generation: 2 }])
  connection.generation = 3
  for (let index = 0; index < 3; index++) await checked(page)
  await expect(page.getByRole("heading", { name: "Маржа.lgp" })).toBeVisible()
  await page.getByRole("button", { name: "Посмотреть в Loginom" }).click()
  await expect.poll(() => viewed).toEqual([{ path: "/user/Маржа.lgp", generation: 2 }, { path: "/user/Маржа.lgp", generation: 3 }])

  await page.getByRole("navigation", { name: "Навигация по разговорам" }).getByText("Отчёт", { exact: true }).click()
  const editor = page.locator('[data-component="composer-editor"]')
  await editor.fill("Проверь остатки")
  await editor.press("Enter")
  await expect.poll(() => prompts).toHaveLength(1)
  expect(prompts[0]?.text).toBe(`Проверь остатки\n${margin}`)
  await expect(card).toHaveCount(0)
})
