import type { NetworkConnections } from "@loginom-ai-agent/loginom-host/network-connections-rpc"
import type { Network } from "@loginom-ai-agent/loginom-host/network-settings-rpc"
import { expect, test, type Page } from "@playwright/test"
import { NO_PROVIDER, T0, provider } from "../utils/app"
import {
  connectionsReply,
  loginomProductPlugin,
  loginomSettingsFixture,
  openNetworkSettings,
} from "../utils/loginom-settings"
import type { MockServerConfig } from "../utils/mock-server"
import { APP_READY_TIMEOUT } from "../utils/waits"
import { mockWorkspace, openSession } from "../utils/workspace"

// Closed contour: what the forms «Loginom» and «Свой сервер», the page «Провайдеры» and a conversation say about it.
const providerID = `loginom-model-server-${"1".repeat(64)}`

const employee: Network = {
  mode: "closed",
  saved: "closed",
  allowed: ["http://model.example:8000"],
  managed: false,
  policyFile: "/etc/loginom-ai-agent/policy.json",
}

const administrator: Network = { ...employee, managed: true }

const model = { id: "qwen3-32b", name: "qwen3-32b" }

const server = {
  all: [
    {
      id: providerID,
      name: "model.example:8000/v1",
      settings: { baseURL: "http://model.example:8000/v1" },
      models: { [model.id]: model },
    },
  ],
  connected: [providerID],
  default: {},
} satisfies MockServerConfig["provider"]

const connections = (input: Partial<NetworkConnections["models"][number]> = {}): NetworkConnections => ({
  models: [
    {
      providerID,
      name: "model.example:8000/v1",
      address: "http://model.example:8000/v1",
      local: false,
      contour: "stays",
      administrator: false,
      ...input,
    },
  ],
})

type Rpc = NonNullable<MockServerConfig["onRpc"]>

async function openPage(
  page: Page,
  tab: string,
  input: Pick<Partial<MockServerConfig>, "provider" | "onRpc"> & {
    network: () => Network
    connections?: () => NetworkConnections
  },
) {
  await mockWorkspace(page, {
    name: "Закрытый контур",
    directory: "/repo",
    provider: input.provider ?? NO_PROVIDER,
    plugins: [loginomProductPlugin],
    seed: { locale: "ru" },
    onRpc: (request) => {
      if (request.rpcID === "loginom.model-server" && request.method === "catalogAvailable")
        // As the service does: with the administrator's models nothing offers to connect another server.
        return { output: { ok: true, value: false, connectAllowed: !input.connections?.().administrator?.models.length } }

      if (request.rpcID === "loginom.network")
        return { output: { proxy: { source: "none", hosts: [] }, network: input.network() } }

      if (request.rpcID === "loginom.network-connections") return connectionsReply(input.connections)

      return input.onRpc?.(request)
    },
  })
  await page.goto(`/settings?tab=${tab}`)
  const settings = page.getByTestId("settings-screen")
  await expect(settings.getByRole("tabpanel")).toBeVisible({ timeout: APP_READY_TIMEOUT })

  return settings
}

for (const width of [1440, 390]) {
  test(`a new server says that its address becomes allowed, and each refusal says what to do (${width}px)`, async ({
    page,
  }, info) => {
    await page.setViewportSize({ width, height: 900 })
    let network = employee
    let reply: Awaited<ReturnType<Rpc>> = { output: { ok: false, issue: "modelServerUnreachable" } }

    const settings = await openPage(page, "providers", {
      network: () => network,
      connections: () => ({ models: [] }),
      onRpc: ({ rpcID, method }) =>
        rpcID === "loginom.model-server" && method === "discover" ? reply : undefined,
    })

    await settings
      .locator(".settings-provider-row", { hasText: "Свой сервер" })
      .getByRole("button", { name: "Подключить", exact: true })
      .click()
    const form = page.getByRole("dialog", { name: "Свой сервер (OpenAI-совместимый)", exact: true })
    const address = form.getByLabel("Адрес", { exact: true })
    await expect(address).toHaveAccessibleDescription("В закрытом контуре этот адрес станет разрешённым.")
    await address.fill("http://model.example:8000/v1")
    const find = form.getByRole("button", { name: "Найти модели", exact: true })
    await find.click()
    const alert = form.getByRole("alert")
    await expect(alert).toHaveText("Адрес разрешён, но сервер не отвечает. Закрытый контур ни при чём.")
    await page.screenshot({ path: info.outputPath(`server-unreachable-${width}.png`), animations: "disabled" })

    // The administrator closed the network while the form was open.
    network = administrator
    reply = { output: { ok: false, issue: "modelServerAddressNotAllowed", allowed: administrator.allowed } }
    await address.fill("http://other.example/v1")
    await find.click()
    await expect(alert).toHaveText(
      "Закрытый контур не пускает к http://other.example. Разрешены: http://model.example:8000. Изменить список может администратор.",
    )
    await expect(address).toHaveAccessibleDescription("")
    await page.screenshot({ path: info.outputPath(`server-refused-${width}.png`), animations: "disabled" })

    network = { ...administrator, allowed: [], issue: { file: "/etc/loginom-ai-agent/policy.json", reason: "syntax" } }
    reply = { output: { ok: false, issue: "modelServerAddressNotAllowed", allowed: [] } }
    await find.click()
    await expect(alert).toHaveText(
      "Настройка администратора повреждена, сеть закрыта. В файле политики ошибка синтаксиса JSON. Файл: /etc/loginom-ai-agent/policy.json",
    )
  })

  test(`a connected server is changed in place and keeps its key (${width}px)`, async ({ page }, info) => {
    await page.setViewportSize({ width, height: 900 })
    const saves: unknown[] = []

    const settings = await openPage(page, "providers", {
      provider: server,
      network: () => employee,
      connections,
      onRpc: ({ rpcID, method, body }) => {
        if (rpcID !== "loginom.model-server" || method !== "save") return
        saves.push(body)

        return { output: { ok: true, value: { providerID } } }
      },
    })

    const row = settings.getByRole("group", { name: "model.example:8000/v1", exact: true })
    await expect(row.getByRole("button", { name: "Удалить сервер", exact: true })).toBeVisible()
    await page.screenshot({ path: info.outputPath(`providers-own-${width}.png`), animations: "disabled" })
    await row.getByRole("button", { name: "Изменить", exact: true }).click()
    const form = page.getByRole("dialog", { name: "Свой сервер моделей", exact: true })
    const address = form.getByLabel("Адрес", { exact: true })
    await expect(address).toHaveValue("http://model.example:8000/v1")
    const key = form.getByLabel("Ключ API (необязательно)", { exact: true })
    await expect(key).toHaveValue("")
    await expect(key).toHaveAccessibleDescription("Оставьте поле пустым, чтобы не менять сохранённый ключ.")
    await address.fill("http://next.example:8000/v1")
    await page.screenshot({ path: info.outputPath(`server-edit-${width}.png`), animations: "disabled" })
    await form.getByRole("button", { name: "Сохранить", exact: true }).click()
    await expect(form).toBeHidden()
    expect(saves).toEqual([
      { input: { address: "http://next.example:8000/v1", models: [model.id], replaces: providerID } },
    ])
  })

  test(`the administrator's model asks an employee only for a key (${width}px)`, async ({ page }, info) => {
    await page.setViewportSize({ width, height: 900 })
    const saves: unknown[] = []

    const settings = await openPage(page, "providers", {
      provider: server,
      network: () => administrator,
      connections: () => ({
        ...connections({ administrator: true, ...(!saves.length && { withoutKey: true }) }),
        administrator: { models: [{ address: "http://model.example:8000/v1", ids: [model.id] }], allowed: [] },
      }),
      onRpc: ({ rpcID, method, body }) => {
        if (rpcID !== "loginom.model-server" || method !== "save") return
        saves.push(body)

        return { output: { ok: true, value: { providerID } } }
      },
    })

    const row = settings.getByRole("group", { name: "model.example:8000/v1", exact: true })
    await expect(row).toContainText("Настроил администратор")
    await expect(row.getByRole("button")).toHaveText(["Ввести ключ"])
    await expect(settings.getByRole("button", { name: "Подключить", exact: true })).toHaveCount(0)
    await expect(
      settings.getByText("Модели указал администратор. Нужна другая? Обратитесь к нему.", { exact: true }),
    ).toBeVisible()
    await page.screenshot({ path: info.outputPath(`providers-administrator-${width}.png`), animations: "disabled" })
    await row.getByRole("button", { name: "Ввести ключ", exact: true }).click()
    const form = page.getByRole("dialog", { name: "Ключ модели компании", exact: true })
    const address = form.getByLabel("Адрес", { exact: true })
    await expect(address).toHaveValue("http://model.example:8000/v1")
    await expect(address).toBeDisabled()
    await expect(address).toHaveAccessibleDescription("Адрес указал администратор этого компьютера.")
    await expect(form.getByRole("button", { name: "Найти модели", exact: true })).toHaveCount(0)
    const save = form.getByRole("button", { name: "Сохранить ключ", exact: true })
    await expect(save).toBeDisabled()
    await form.getByLabel("Ключ API", { exact: true }).fill("fixture-company-key")
    await page.screenshot({ path: info.outputPath(`server-key-${width}.png`), animations: "disabled" })
    await save.click()
    await expect(form).toBeHidden()
    expect(saves).toEqual([
      { input: { address: "http://model.example:8000/v1", key: "fixture-company-key", models: [model.id] } },
    ])
  })

  test(`the administrator's Loginom asks only for the sign-in (${width}px)`, async ({ page }, info) => {
    await page.setViewportSize({ width, height: 900 })
    const fixture = loginomSettingsFixture()
    const administratorAddress = "https://loginom.company.example/app/"
    // Nobody has connected Loginom on this computer yet.
    Object.assign(fixture.status, {
      generation: 0,
      url: "https://app.loginom.ai/",
      username: "user",
      folder: "/user",
      hasPassword: false,
      state: "unconfigured",
      publicStandDisabled: true,
      allowedAddresses: ["https://loginom.company.example"],
      administratorAddress,
    })

    const settings = await openPage(page, "loginom", {
      network: () => administrator,
      onRpc: fixture.onRpc,
    })

    const form = settings.locator("form")
    const address = form.getByLabel("Адрес", { exact: true })
    await expect(address).toHaveValue(administratorAddress)
    await expect(address).toBeDisabled()
    await expect(address).toHaveAccessibleDescription("Адрес указал администратор этого компьютера.")
    await expect(form.getByLabel("Пользователь", { exact: true })).toHaveValue("")
    await expect(form.getByRole("button")).toHaveText(["Войти"])
    await form.getByLabel("Пользователь", { exact: true }).fill("analyst")
    await form.getByLabel("Пароль", { exact: true }).fill("fixture-password")
    await page.screenshot({ path: info.outputPath(`loginom-sign-in-${width}.png`), animations: "disabled" })
    await form.getByRole("button", { name: "Войти", exact: true }).click()
    await expect.poll(() => fixture.saves.length).toBe(1)
    expect(fixture.checks).toEqual([
      {
        input: {
          revision: 7,
          url: administratorAddress,
          username: "analyst",
          password: { operation: "replace", value: "fixture-password" },
        },
      },
    ])
  })
}

test("the page «Сеть» opens the form of the very server, of a key, and of a new one", async ({ page }) => {
  let known = connections()
  let network = employee

  const screen = await openNetworkSettings(page, {
    proxy: "direct",
    network,
    onStatus: () => network,
    connections: () => known,
  })

  await screen.getByRole("tab", { name: "Сеть", exact: true }).press("Enter")
  const panel = screen.getByRole("tabpanel")
  await panel.getByRole("button", { name: "Подключить ещё модель", exact: true }).click()
  const added = page.getByRole("dialog", { name: "Свой сервер (OpenAI-совместимый)", exact: true })
  await expect(added.getByLabel("Адрес", { exact: true })).toHaveValue("")
  await page.keyboard.press("Escape")

  await panel
    .locator('[data-component="settings-row"]', { hasText: "model.example:8000/v1" })
    .getByRole("button", { name: "Изменить", exact: true })
    .click()
  const changed = page.getByRole("dialog", { name: "Свой сервер моделей", exact: true })
  await expect(changed.getByLabel("Адрес", { exact: true })).toHaveValue("http://model.example:8000/v1")
  await page.keyboard.press("Escape")

  network = administrator
  known = {
    ...connections({ administrator: true, withoutKey: true }),
    administrator: { models: [{ address: "http://model.example:8000/v1", ids: [model.id] }], allowed: [] },
  }
  await panel.getByRole("button", { name: "Ввести ключ", exact: true }).click()
  const key = page.getByRole("dialog", { name: "Ключ модели компании", exact: true })
  await expect(key.getByLabel("Адрес", { exact: true })).toHaveValue("http://model.example:8000/v1")
  await expect(key.getByLabel("Адрес", { exact: true })).toBeDisabled()
  await key.getByLabel("Ключ API", { exact: true }).fill("fixture-company-key")
  // Its models come from the administrator's file: the catalog lists none before the key.
  await expect(key.getByRole("button", { name: "Сохранить ключ", exact: true })).toBeEnabled()
})

test("a server that moved although its old key stayed behind is not connected again", async ({ page }) => {
  const nextID = `loginom-model-server-${"2".repeat(64)}`
  const next = { ...server.all[0], id: nextID, name: "next.example:8000/v1", settings: { baseURL: "http://next.example:8000/v1" } }
  let moved = false

  const settings = await openPage(page, "providers", {
    provider: () => (moved ? { all: [next], connected: [nextID], default: {} } : server),
    network: () => employee,
    connections,
    onRpc: ({ rpcID, method }) => {
      if (rpcID !== "loginom.model-server" || method !== "save") return
      moved = true

      return { output: { ok: false, issue: "modelServerSaveFailed" } }
    },
  })

  await settings
    .getByRole("group", { name: "model.example:8000/v1", exact: true })
    .getByRole("button", { name: "Изменить", exact: true })
    .click()
  const form = page.getByRole("dialog", { name: "Свой сервер моделей", exact: true })
  const address = form.getByLabel("Адрес", { exact: true })
  await expect(address).toHaveValue("http://model.example:8000/v1")
  await address.fill("http://next.example:8000/v1/")
  await form.getByRole("button", { name: "Сохранить", exact: true }).click()
  await expect(form.getByRole("alert")).toHaveText(
    "Сервер уже работает по новому адресу. Не удалось только удалить прежний ключ.",
  )
})

test("the sign-in shows the address the administrator changed under the open form", async ({ page }) => {
  const fixture = loginomSettingsFixture("addressNotAllowed")
  Object.assign(fixture.status, {
    url: "https://loginom.company.example/app/",
    administratorAddress: "https://loginom.company.example/app/",
    allowedAddresses: ["https://loginom.company.example"],
  })

  const settings = await openPage(page, "loginom", {
    network: () => administrator,
    onRpc: fixture.onRpc,
  })

  const form = settings.locator("form")
  const address = form.getByLabel("Адрес", { exact: true })
  await expect(address).toHaveValue("https://loginom.company.example/app/")
  await form.getByLabel("Пароль", { exact: true }).fill("fixture-password")
  fixture.status.administratorAddress = "https://next.company.example/app/"
  await form.getByRole("button", { name: "Войти", exact: true }).click()
  await expect(
    form.getByText("Администратор изменил адрес Loginom. Проверьте новый адрес и войдите ещё раз.", { exact: true }),
  ).toBeVisible()
  await expect(address).toHaveValue("https://next.company.example/app/")
  await expect(form.getByLabel("Пароль", { exact: true })).toHaveValue("fixture-password")
})

test("the employee's own closed network offers no public stand and says that Loginom's address becomes allowed", async ({
  page,
}) => {
  const fixture = loginomSettingsFixture("loginUnavailable")
  Object.assign(fixture.status, {
    generation: 0,
    url: "https://app.loginom.ai/",
    username: "user",
    hasPassword: false,
    state: "unconfigured",
    publicStandDisabled: true,
  })

  const settings = await openPage(page, "loginom", {
    network: () => employee,
    onRpc: fixture.onRpc,
  })

  const form = settings.locator("form")
  const address = form.getByLabel("Адрес", { exact: true })
  await expect(address).toHaveAccessibleDescription("В закрытом контуре этот адрес станет разрешённым.")
  await expect(address).toHaveValue("")
  await expect(settings.getByText("app.loginom.ai", { exact: false })).toHaveCount(0)
  await address.fill("https://loginom.example/app/")
  await form.getByLabel("Пользователь", { exact: true }).fill("analyst")
  await form.getByLabel("Пароль", { exact: true }).fill("fixture-password")
  await form.getByRole("button", { name: "Сохранить", exact: true }).click()
  await expect(form.getByText("Адрес разрешён, но сервер не отвечает. Закрытый контур ни при чём.")).toBeVisible()
})

test("a conversation whose model the closed network took away leads to the network page", async ({ page }) => {
  const sessionID = "ses_closed_model"
  const alpha = { id: "alpha", name: "Alpha" }
  const catalog = { current: provider(alpha) }

  const view = await openSession(page, {
    name: "ClosedModel",
    sessions: [{ id: sessionID, agent: "build", model: { id: "alpha", providerID: "opencode" } }],
    provider: () => catalog.current,
    plugins: [loginomProductPlugin],
    seed: { locale: "ru" },
    onRpc: ({ rpcID }) =>
      rpcID === "loginom.network"
        ? { output: { proxy: { source: "none", hosts: [] }, network: employee } }
        : undefined,
  })

  await view.editor.fill("Посчитай итоги")
  catalog.current = provider({ id: "beta", name: "Beta" })
  await view.push([
    { id: "evt_closed", created: T0 + 1, type: "model.updated", location: { directory: view.directory }, data: {} },
  ])
  await expect(page.locator('[data-action="composer-model"]')).toHaveText("alpha (недоступна)")
  await view.editor.press("Enter")
  await expect(page.getByText("Модель недоступна в закрытом контуре", { exact: true })).toBeVisible()
  await expect(view.editor).toHaveText("Посчитай итоги")
  await page.getByRole("button", { name: "Открыть «Сеть»", exact: true }).click()
  await expect(page).toHaveURL(/\/settings\?tab=network/)
  await expect(page.getByRole("tabpanel", { name: "Сеть", exact: true })).toBeVisible()
})
