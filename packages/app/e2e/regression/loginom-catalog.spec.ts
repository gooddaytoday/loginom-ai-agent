import { expect, test } from "@playwright/test"
import { Schema } from "effect"
import { SERVER, draftHref, project } from "../utils/app"
import { withHubCatalog } from "../utils/hub-catalog"
import { gateScreenshot } from "../utils/loginom-gate"
import { mockWorkspace, newSessionLocation, openDraft } from "../utils/workspace"

const mockModel = {
  all: [{ id: "test", name: "Test", models: { catalog: { id: "catalog", name: "Catalog test" } } }],
  connected: ["test"],
  default: { providerID: "test", modelID: "catalog" },
}

test("the catalog filters bundled actions and skills and resets filters when switching sections", async ({ page }) => {
  await mockWorkspace(page, {
    name: "Catalog",
    seed: { locale: "ru" },
    provider: mockModel,
  })
  await page.goto("/")
  const nav = page.getByRole("navigation").getByRole("button", { name: "Каталог", exact: true })
  await nav.click()

  const cards = page.getByRole("article")
  const search = page.getByRole("searchbox", { name: "Поиск в каталоге" })
  const tiers = page.getByRole("group", { name: "Кто подготовил" })
  const types = page.getByRole("group", { name: "Тип", exact: true })

  await expect(page.getByRole("heading", { name: "Каталог", exact: true })).toBeVisible()
  await expect(cards).toHaveCount(4)
  await expect(cards.getByText("Доступно", { exact: true })).toHaveCount(4)
  await expect(page.getByRole("button", { name: "Создать своё" })).toBeEnabled()

  await tiers.getByRole("button", { name: "Сообщество" }).click()
  await expect(page.getByRole("status")).toHaveText("Ничего не нашлось")
  await tiers.getByRole("button", { name: "Loginom", exact: true }).click()
  await expect(cards).toHaveCount(4)
  await types.getByRole("button", { name: "Действия" }).click()
  await expect(page.getByText("Действие выполняет шаги с пакетом", { exact: false })).toBeVisible()
  await expect(cards.getByRole("heading")).toHaveText(["Документировать", "Проверить"])
  await expect(cards.getByRole("button", { name: "Запустить" })).toHaveCount(2)
  await search.fill("Word")
  await expect(cards.getByRole("heading")).toHaveText(["Документировать"])
  await search.clear()
  await types.getByRole("button", { name: "Навыки" }).click()
  await expect(cards.getByRole("heading")).toHaveText(["Построить сценарий Loginom", "Создать дашборд"])
  await expect(cards.getByRole("button", { name: "Начать разговор" })).toHaveCount(2)
  await search.fill("дашборд")

  await page.getByRole("button", { name: "Установленные" }).click()
  await expect(search).toBeEmpty()
  await expect(tiers.getByRole("button", { name: "Все", exact: true })).toHaveAttribute("aria-pressed", "true")
  await expect(types.getByRole("button", { name: "Все", exact: true })).toHaveAttribute("aria-pressed", "true")
  await expect(cards).toHaveCount(4)
})

test("an action opens its details and drafts the request in the selected project", async ({ page }) => {
  const directory = "C:/OpenCode/Catalog"

  await mockWorkspace(page, {
    name: "Catalog",
    directory,
    projects: [
      project({ id: "proj_other_chat", directory: "C:/OpenCode/.conversations/other", name: "Other chat" }),
      project({ id: "proj_catalog", directory, name: "Catalog" }),
    ],
    seed: {
      locale: "ru",
      storage: { "opencode.global.dat:layout": { home: { selection: { server: SERVER, directory } } } },
    },
    provider: mockModel,
  })
  await page.goto("/page/loginom-gui/catalog")
  const card = page.getByRole("article").filter({ has: page.getByRole("heading", { name: "Документировать" }) })
  await card.getByRole("button", { name: "Запустить" }).click()
  const detail = page.getByRole("dialog", { name: "Документировать" })
  await expect(detail.getByRole("heading", { name: "Что будет разрешено" })).toBeVisible()
  await expect(detail.getByRole("heading", { name: "Совместимость" })).toBeVisible()
  await expect(detail.getByRole("checkbox")).toHaveCount(0)
  await detail.getByRole("button", { name: "Закрыть", exact: true }).last().click()
  await expect(detail).toBeHidden()

  await card.getByRole("button", { name: "Запустить" }).click()
  await detail.getByRole("button", { name: "Запустить" }).click()
  await expect(page.locator('[data-component="composer-editor"]')).toHaveText("Документируй пакет Loginom.")
  await expect(newSessionLocation(page)).toContainText("Catalog")
})

test("a fresh profile can choose a folder and gets the catalog draft prompt", async ({ page }) => {
  await mockWorkspace(page, {
    name: "FirstProject",
    projects: [],
    sessions: [],
    seed: { locale: "ru", usedProjects: { local: [] } },
    provider: mockModel,
    fileList: () => [],
  })
  await page.goto("/page/loginom-gui/catalog")
  const card = page.getByRole("article").filter({ has: page.getByRole("heading", { name: "Создать дашборд" }) })
  await card.getByRole("button", { name: "Начать разговор" }).click()
  await page.getByRole("dialog", { name: "Создать дашборд" }).getByRole("button", { name: "Начать разговор" }).click()

  const picker = page.getByRole("dialog", { name: "Открыть проект", exact: true })
  await expect(picker).toBeVisible()
  await picker.getByRole("button", { name: "Выбрать папку", exact: true }).click()
  await expect(picker).toBeHidden()
  await expect(page.locator('[data-component="composer-editor"]')).toHaveText("Помоги создать дашборд Loginom.")
})

for (const width of [1440, 390]) {
  test(`Loginom Hub exposes only the verified online release at ${width}px`, async ({ page }, info) => {
    await page.setViewportSize({ width, height: width === 1440 ? 900 : 844 })
    await withHubCatalog(async (hub) => {
      const view = await openDraft(page, {
        name: "SignedHub",
        provider: mockModel,
        seed: { locale: "ru", storage: { "opencode.e2e.loginom-composer": "1" } },
        onRpc: hub.onRpc,
      })

      const bundledTitle = "Документировать"
      const skillTitle = "Проверить качество данных"
      const actionTitle = "Проверить сценарий продаж"
      const skills = page.getByRole("article").filter({ has: page.getByRole("heading", { name: skillTitle, exact: true }) })
      const actions = page.getByRole("article").filter({ has: page.getByRole("heading", { name: actionTitle, exact: true }) })

      await page.locator('[data-action="composer-attach"]').click()
      await page.getByRole("menuitem", { name: "Каталог…", exact: true }).click()
      await expect(skills.getByText("Сообщество", { exact: true })).toBeVisible()
      await expect(actions.getByText("Проверено Loginom", { exact: true })).toBeVisible()
      await expect(page.getByRole("heading", { name: bundledTitle, exact: true })).toBeVisible()
      await expect(page.getByRole("article")).toHaveCount(8)

      if (width === 1440) {
        await actions.scrollIntoViewIfNeeded()
        await gateScreenshot(page, info, "hub-catalog")
      }

      const tiers = page.getByRole("group", { name: "Кто подготовил" })
      const types = page.getByRole("group", { name: "Тип", exact: true })
      const search = page.getByRole("searchbox", { name: "Поиск в каталоге" })
      await tiers.getByRole("button", { name: "Сообщество", exact: true }).click()

      if (width === 390) {
        await expect(skills).toBeVisible()
        await skills.scrollIntoViewIfNeeded()
        await gateScreenshot(page, info, "hub-catalog")
      }

      await types.getByRole("button", { name: "Действия", exact: true }).click()
      await expect(page.getByRole("article")).toHaveCount(0)
      await page.getByRole("button", { name: "Сбросить фильтры" }).click()
      await expect(page.getByRole("article")).toHaveCount(8)
      await search.fill("группировки продаж")
      await expect(page.getByRole("article").getByRole("heading")).toHaveText([actionTitle])
      await actions.getByRole("button", { name: "Add to favorites", exact: true }).click()
      await expect(actions.getByRole("button", { name: "Remove from favorites" })).toHaveAttribute("aria-pressed", "true")
      await actions.getByRole("button", { name: "Details" }).click()
      const detail = page.getByRole("dialog", { name: actionTitle })
      await expect(detail.getByText("Проверено Loginom · Мария Соколова")).toBeVisible()
      await expect(detail.getByText("Reviewed on an example · 2026-11-18 · М. Орлова")).toBeVisible()
      await expect(detail.getByText("1.2.0", { exact: true })).toBeVisible()
      await expect(detail.getByText("Loginom >=7.4.2")).toBeVisible()
      await expect(detail.getByText("Works offline")).toBeVisible()
      await gateScreenshot(page, info, "hub-detail")
      await page.keyboard.press("Escape")
      await expect(detail).toBeHidden()

      await page.getByRole("button", { name: "Установленные", exact: true }).click()
      await expect(search).toBeEmpty()
      await expect(page.getByRole("article")).toHaveCount(4)
      await page.goto(draftHref(view.draftID))
      await expect(page.getByRole("textbox", { name: "Промпт" })).toBeEditable()
      await expect(page.getByRole("button", { name: "Подключение Loginom" })).toBeVisible()

      const nav = width === 390
        ? page.locator('[data-slot="mobile-tabs-drawer"]').getByRole("navigation")
        : page.getByRole("navigation")

      if (width === 390) await page.getByRole("button", { name: "Вкладки", exact: true }).click()
      await expect(nav.getByRole("button", { name: "Каталог", exact: true })).toBeVisible()
      await nav.getByRole("button", { name: "Каталог", exact: true }).click()
      await expect(actions.getByRole("button", { name: "Remove from favorites" })).toHaveAttribute("aria-pressed", "true")

      for (const release of ["broken", "foreign", "rollback"] as const) {
        await hub.publish(release)
        await page.reload()
        await expect(page.getByRole("alert")).toContainText("Could not verify the Loginom Hub catalog.")
        await expect(page.getByRole("article")).toHaveCount(4)
        await expect(actions).toHaveCount(0)
        await expect(skills).toHaveCount(0)
        await expect(page.getByRole("heading", { name: bundledTitle, exact: true })).toBeVisible()

        if (release === "broken") await gateScreenshot(page, info, "hub-refused")
      }

      await hub.publish("recovered")
      await page.getByRole("button", { name: "Retry", exact: true }).click()
      await expect(actions.getByRole("button", { name: "Remove from favorites" })).toBeVisible()
      await expect(page.getByRole("alert")).toHaveCount(0)
    })
  })
}

for (const width of [1440, 390]) {
  test(`installs the reviewed Hub skill and starts a conversation at ${width}px`, async ({ page }, info) => {
    await page.setViewportSize({ width, height: width === 1440 ? 900 : 844 })
    await withHubCatalog(async (hub) => {
      await openDraft(page, {
        name: "SignedHub",
        provider: mockModel,
        seed: { locale: "ru", storage: { "opencode.e2e.loginom-composer": "1" } },
        onRpc: hub.onRpc,
      })
      await page.goto("/page/loginom-gui/catalog")
      const community = "Проверить качество данных"
      const verified = "Проверить структуру таблицы"
      const start = "Начать разговор"

      const open = async (title: string) => {
        await page.getByRole("article").filter({ has: page.getByRole("heading", { name: title, exact: true }) })
          .getByRole("button", { name: start }).click()

        return page.getByRole("dialog", { name: title })
      }

      const draft = page.locator('[data-component="composer-editor"]')

      const startDraft = async (id: string, title: string) => {
        await page.getByRole("dialog", { name: "Done", exact: true }).getByRole("button", { name: start }).click()
        const folder = page.getByRole("dialog", { name: "Открыть проект", exact: true })
        await expect(draft.or(folder)).toBeVisible()

        if (await folder.isVisible()) await folder.getByRole("button", { name: "Выбрать папку", exact: true }).click()
        await expect(draft).toContainText(`Help me use the “${title}” skill.`)
        await expect(draft.locator(`[data-id="${id}"]`)).toBeVisible()
      }

      const reviewed = await open(verified)
      await expect(reviewed.getByRole("heading", { name: "SKILL.md" })).toBeVisible()
      await expect(reviewed.getByText("Проверено Loginom · Мария Соколова")).toBeVisible()
      await expect(reviewed.getByRole("checkbox")).toHaveCount(0)
      await reviewed.getByText("Check types and column names.", { exact: false }).scrollIntoViewIfNeeded()
      await gateScreenshot(page, info, "verified-preview")
      await reviewed.getByRole("button", { name: "Install", exact: true }).click()
      const done = page.getByRole("dialog", { name: "Done", exact: true })
      await expect(done.getByRole("heading", { name: verified })).toBeVisible()
      await gateScreenshot(page, info, "verified-done")
      await startDraft("verified.review-columns", verified)
      await page.goto("/page/loginom-gui/catalog")

      const detail = await open(community)
      const install = detail.getByRole("button", { name: "Install", exact: true })
      const consent = detail.getByRole("checkbox")
      const consentLabel = detail.getByText(/^I understand that Loginom did not review this skill/)

      await expect(install).toBeDisabled()
      await consentLabel.scrollIntoViewIfNeeded()
      await expect(detail.getByText("[[U+200B]]", { exact: false })).toBeInViewport()
      await expect(detail.getByText("<!-- HUB_REVIEW_COMMENT -->", { exact: false })).toBeInViewport()
      await expect(detail.getByRole("heading", { name: "references/checklist.txt" })).toBeInViewport()
      await expect(detail.getByText("HUB_REFERENCE_ORIGINAL", { exact: false })).toBeInViewport()
      await expect(install).toBeInViewport()
      await gateScreenshot(page, info, "community-before-consent")
      await consentLabel.click()
      await expect(consent).toBeChecked()
      await expect(install).toBeEnabled()
      await install.click()
      await expect(done.getByRole("heading", { name: community })).toBeVisible()
      await gateScreenshot(page, info, "community-done")
      await startDraft("community.clean-data", community)
      await gateScreenshot(page, info, "community-conversation")
      await page.goto("/page/loginom-gui/catalog")
      await page.getByRole("button", { name: "Установленные", exact: true }).click()

      for (const title of [verified, community]) {
        const card = page.getByRole("article").filter({ has: page.getByRole("heading", { name: title }) })
        await expect(card.getByText("1.2.0 · Installed")).toBeVisible()
      }
    })
  })
}

test("an open Hub preview cannot install a version withdrawn by signed metadata", async () => {
  await withHubCatalog(async (hub) => {
    const preview = Schema.decodeUnknownSync(Schema.Struct({
      output: Schema.Struct({ ticket: Schema.String }),
    }))

    const catalog = Schema.decodeUnknownSync(Schema.Struct({
      output: Schema.Struct({ status: Schema.String, cards: Schema.Array(Schema.Struct({ id: Schema.String })) }),
    }))

    const selection = { tier: "verified", id: "review-columns", version: "1.2.0" }

    const first = preview(await (await hub.request("preview", selection)).json()).output.ticket
    const second = preview(await (await hub.request("preview", selection)).json()).output.ticket

    const community = preview(await (await hub.request("preview", {
      tier: "community", id: "clean-data", version: "1.2.0",
    })).json()).output.ticket

    const official = { tier: "loginom", id: "describe-metrics", version: "1.2.0" }
    const pinned = preview(await (await hub.request("preview", official)).json()).output.ticket

    await hub.publish("revoked")
    const refreshed = catalog(await (await hub.request("list", {}, "other")).json()).output

    expect(refreshed.status).toBe("ready")
    expect(refreshed.cards.map(({ id }) => id)).not.toContain(selection.id)
    const refused = await hub.request("install", { ticket: first, accepted: false })

    expect(refused.status).not.toBe(200)
    expect(await refused.json()).toMatchObject({ type: "revoked" })
    expect(await (await hub.request("installed", {}, "other")).json()).toMatchObject({ output: { skills: [] } })

    await hub.publish("restored")
    const restored = catalog(await (await hub.request("list", {}, "other")).json()).output

    expect(restored.cards.map(({ id }) => id)).toContain(selection.id)
    expect(await (await hub.request("install", { ticket: second, accepted: false })).json()).toMatchObject({ type: "revoked" })

    await hub.publish("withdrawn-community")
    expect(await (await hub.request("install", { ticket: community, accepted: true })).json()).toMatchObject({
      type: "revoked",
    })
    await hub.publish("damaged-revocations")
    expect(await (await hub.request("install", { ticket: pinned, accepted: false })).json()).toMatchObject({
      type: "invalid",
    })
    expect(await (await hub.request("installed", {})).json()).toMatchObject({ output: { skills: [] } })

    await hub.publish("damaged-archive")
    expect(await (await hub.request("preview", official)).json()).toMatchObject({ type: "invalid" })
    expect(await (await hub.request("install", { ticket: pinned, accepted: false })).json()).toMatchObject({
      output: { skillID: "loginom.describe-metrics", status: "ready" },
    })
  })
})

const installedRevision = Schema.decodeUnknownSync(Schema.Struct({
  output: Schema.Struct({ revision: Schema.String }),
}))

test("removing an installed Hub skill records one removal and lets the user restore it", async () => {
  await withHubCatalog(async (hub) => {
    const preview = Schema.decodeUnknownSync(Schema.Struct({
      output: Schema.Struct({ ticket: Schema.String }),
    }))

    const history = Schema.decodeUnknownSync(Schema.Struct({
      output: Schema.Struct({ events: Schema.Array(Schema.Struct({ id: Schema.String, kind: Schema.String })) }),
    }))

    const selection = { tier: "verified", id: "review-columns", version: "1.2.0" }
    const ticket = preview(await (await hub.request("preview", selection)).json()).output.ticket
    const installation = await hub.request("install", { ticket, accepted: false })
    expect(installation.ok).toBe(true)
    const { revision } = installedRevision(await installation.json()).output

    for (let attempt = 0; attempt < 2; attempt++) {
      expect((await hub.request("remove", { ...selection, revision })).ok).toBe(true)
      expect(await (await hub.request("installed", {}, "other")).json()).toMatchObject({ output: { skills: [] } })
    }

    const readHistory = async () => history(await (await hub.request("history", {}, "other")).json()).output.events
    const events = await readHistory()
    expect(events.map(({ kind }) => kind)).toEqual(["remove", "install"])
    const removal = events[0]

    if (!removal) throw new Error("Missing removal")

    for (let attempt = 0; attempt < 2; attempt++) {
      expect((await hub.request("revert", { id: selection.id, event: removal.id })).ok).toBe(true)
    }

    expect(await (await hub.request("installed", {}, "other")).json()).toMatchObject({
      output: { skills: [{ skillID: "verified.review-columns", status: "ready" }] },
    })
    expect(await (await hub.request("remove", { ...selection, revision })).json()).toMatchObject({ type: "stale" })
    expect((await readHistory()).map(({ kind }) => kind)).toEqual(["revert", "remove", "install"])
  })
})

for (const width of [1440, 390]) {
  test(`reviews an update, gives fresh consent and restores a removed Hub skill at ${width}px`, async ({ page }, info) => {
    await page.setViewportSize({ width, height: width === 1440 ? 900 : 844 })
    await withHubCatalog(async (hub) => {
      const initial = { tier: "community", id: "clean-data", version: "1.2.0" }
      const preview = Schema.decodeUnknownSync(Schema.Struct({ output: Schema.Struct({ ticket: Schema.String }) }))
      const ticket = preview(await (await hub.request("preview", initial)).json()).output.ticket
      expect((await hub.request("install", { ticket, accepted: true })).ok).toBe(true)

      await openDraft(page, {
        name: "SignedHub",
        provider: mockModel,
        seed: { locale: "ru", storage: { "opencode.e2e.loginom-composer": "1" } },
        onRpc: hub.onRpc,
      })
      const title = "Проверить качество данных"
      const card = page.getByRole("article").filter({ has: page.getByRole("heading", { name: title, exact: true }) })
      const tab = (name: string) => page.getByRole("button", { name, exact: true })
      const updates = () => tab("Updates").click()
      const installed = () => tab("Установленные").click()
      const history = () => tab("History").click()

      await page.goto("/page/loginom-gui/catalog")
      await card.getByRole("button", { name: "Add to favorites", exact: true }).click()
      await updates()
      await expect(page.getByText("No updates")).toBeVisible()
      await hub.publish("update")
      await installed()
      await updates()

      await card.getByRole("button", { name: "Update", exact: true }).click()
      const dialog = page.getByRole("dialog", { name: title })
      const submit = dialog.getByRole("button", { name: "Update to 1.3.0", exact: true })
      const consent = dialog.getByRole("checkbox")
      const consentLabel = dialog.getByText(/^I understand that Loginom did not review this skill/)

      await expect(dialog.getByText("1.2.0 → 1.3.0", { exact: true })).toBeVisible()
      await expect(dialog.getByText("Сообщество → Сообщество", { exact: true })).toBeVisible()
      await expect(dialog.getByText("Changed · SKILL.md", { exact: true })).toBeVisible()
      await expect(dialog.getByText("Removed · references/checklist.txt", { exact: true })).toBeVisible()
      await expect(dialog.getByText("Optional → Required", { exact: true })).toBeVisible()
      await expect(dialog.getByText("Required → Optional", { exact: true })).toBeVisible()
      await dialog.getByRole("heading", { name: "What changed" }).scrollIntoViewIfNeeded()
      await gateScreenshot(page, info, "hub-update-difference")
      await expect(consent).not.toBeChecked()
      await expect(submit).toBeDisabled()
      await consentLabel.scrollIntoViewIfNeeded()
      await expect(consentLabel).toBeInViewport()
      await gateScreenshot(page, info, "hub-update-consent")
      await consentLabel.click()
      await expect(consent).toBeChecked()
      await submit.click()
      await expect(page.getByText("The skill was updated.", { exact: false })).toBeVisible()
      await page.keyboard.press("Escape")
      await expect(page.getByRole("dialog", { name: "Done" })).toBeHidden()
      await expect(page.getByText("No updates")).toBeVisible()

      await installed()
      await card.getByRole("button", { name: "Начать разговор", exact: true }).click()
      await dialog.getByRole("button", { name: "Remove", exact: true }).click()
      const confirmRemoval = page.getByRole("dialog", { name: "Remove the skill?" })
      await expect(confirmRemoval.getByText(/will be removed from all folders/)).toBeVisible()
      await gateScreenshot(page, info, "hub-remove-confirmation")
      await confirmRemoval.getByRole("button", { name: "Remove", exact: true }).click()
      await expect(card).toHaveCount(0)

      await history()
      await expect(page.getByRole("article").filter({ hasText: title })).toHaveCount(3)
      await expect(page.getByText("Removed", { exact: true })).toBeVisible()
      await expect(page.getByText("Updated", { exact: true })).toBeVisible()
      await expect(page.getByText("Installed", { exact: true })).toBeVisible()
      const undo = page.getByRole("button", { name: "Restore previous state", exact: true })
      await expect(undo).toHaveCount(1)
      await gateScreenshot(page, info, "hub-history")
      await undo.click()
      const confirmRestore = page.getByRole("dialog", { name: "Restore the previous state?" })
      await expect(confirmRestore.getByText(/version 1\.3\.0/)).toBeVisible()
      await gateScreenshot(page, info, "hub-restore-confirmation")
      await confirmRestore.getByRole("button", { name: "Restore", exact: true }).click()
      await expect(page.getByText("Restored", { exact: true })).toBeVisible()
      await installed()
      await expect(card.getByText(/1\.3\.0/)).toBeVisible()

      if (width === 1440) {
        await hub.publish("promotion")
        await updates()
        await expect(card.getByRole("button", { name: "Remove from favorites", exact: true })).toBeVisible()
        await card.getByRole("button", { name: "Update", exact: true }).click()
        await expect(dialog.getByText("Сообщество → Проверено Loginom", { exact: true })).toBeVisible()
        await expect(dialog.getByRole("checkbox")).toHaveCount(0)
        await dialog.getByRole("button", { name: "Update to 1.3.0", exact: true }).click()
        await expect(page.getByText("The skill was updated.", { exact: false })).toBeVisible()
        await page.keyboard.press("Escape")
        await expect(page.getByRole("dialog", { name: "Done" })).toBeHidden()
        await installed()
        await expect(card.getByRole("button", { name: "Remove from favorites", exact: true })).toBeVisible()
      }
    })
  })
}

test("a missing signed version cannot be restored and saved skill IDs follow a signed promotion across restart", async () => {
  await withHubCatalog(async (hub) => {
    const preview = Schema.decodeUnknownSync(Schema.Struct({
      output: Schema.Struct({ ticket: Schema.String, update: Schema.optionalKey(Schema.Unknown) }),
    }))

    const history = Schema.decodeUnknownSync(Schema.Struct({
      output: Schema.Struct({ events: Schema.Array(Schema.Struct({
        id: Schema.String, kind: Schema.String, canRevert: Schema.Boolean,
      })) }),
    }))

    const session = Schema.decodeUnknownSync(Schema.Struct({ data: Schema.Struct({ id: Schema.String }) }))
    const readHistory = async () => history(await (await hub.request("history", {})).json()).output.events
    const id = "clean-data"
    const original = { tier: "community", id, version: "1.2.0" }
    const next = { ...original, version: "1.3.0", update: true }
    const previous = preview(await (await hub.request("preview", original)).json()).output.ticket
    expect((await hub.request("install", { ticket: previous, accepted: true })).ok).toBe(true)

    await hub.publish("update")
    const update = preview(await (await hub.request("preview", next)).json()).output
    expect(update.update).toBeDefined()
    expect(await (await hub.request("install", { ticket: update.ticket, accepted: false })).json()).toMatchObject({
      type: "consent",
    })
    expect((await hub.request("install", { ticket: update.ticket, accepted: true })).ok).toBe(true)
    const first = (await readHistory())[0]
    expect(first).toMatchObject({ kind: "update", canRevert: true })

    if (!first) throw new Error("Missing update event")
    expect((await hub.request("revert", { id, event: first.id })).ok).toBe(true)
    expect(await (await hub.request("installed", {}, "other")).json()).toMatchObject({
      output: { skills: [{ skillID: "community.clean-data", card: { version: "1.2.0" } }] },
    })
    const reviewedAgain = preview(await (await hub.request("preview", next)).json()).output
    expect((await hub.request("install", { ticket: reviewedAgain.ticket, accepted: true })).ok).toBe(true)
    const event = (await readHistory())[0]

    if (!event) throw new Error("Missing repeated update event")

    await hub.publish("missing-previous")
    expect((await readHistory())[0]).toMatchObject({ canRevert: false })
    expect(await (await hub.request("revert", { id, event: event.id })).json()).toMatchObject({ type: "invalid" })
    expect((await readHistory()).map(({ kind }) => kind)).toEqual(["update", "revert", "update", "install"])

    const savedID = "community.clean-data"

    const response = await hub.api("/api/session", { title: "Saved skill", model: {
      providerID: "test", id: "hub",
    } })

    const body = await response.text()
    expect(response.ok, body).toBe(true)
    const created = session(JSON.parse(body)).data.id

    await hub.publish("promotion")
    const promoted = preview(await (await hub.request("preview", { ...next, tier: "verified" })).json()).output
    expect(promoted.update).toBeDefined()
    const promotion = await hub.request("install", { ticket: promoted.ticket, accepted: false })
    expect(promotion.ok).toBe(true)
    const { revision } = installedRevision(await promotion.json()).output
    await hub.restart()
    expect(await (await hub.request("installed", {}, "other")).json()).toMatchObject({
      output: { skills: [{ skillID: "verified.clean-data", card: { version: "1.3.0" } }] },
    })
    const activate = await hub.api(`/api/experimental/session/${created}/skill`, { id: savedID, resume: false })
    expect(activate.status, await activate.text()).toBe(204)

    const restoredDraft = await hub.api(`/api/session/${created}/prompt`, {
      text: "Use the saved skill", resume: false, skills: [{ id: savedID }],
    })

    expect(await restoredDraft.json()).toMatchObject({
      data: { payload: { skills: [{ id: "verified.clean-data", text: expect.stringContaining("HUB_UPDATED_SKILL") }] } },
    })
    expect(await (await hub.request("preview", original)).json()).toMatchObject({ type: "invalid" })
    expect((await readHistory())[0]).toMatchObject({ kind: "update", canRevert: false })

    const verified = { tier: "verified", id, version: "1.3.0", revision }
    expect((await hub.request("remove", verified, "other")).ok).toBe(true)
    const afterRemoval = await hub.api(`/api/experimental/session/${created}/skill`, { id: savedID, resume: false })
    expect(afterRemoval.status).toBe(404)
    const removed = (await readHistory())[0]

    if (!removed) throw new Error("Missing removal")
    expect((await hub.request("revert", { id, event: removed.id })).ok).toBe(true)
    await hub.restart()
    expect((await hub.request("revert", { id, event: removed.id }, "other")).ok).toBe(true)
    expect(await (await hub.request("installed", {}, "other")).json()).toMatchObject({
      output: { skills: [{ skillID: "verified.clean-data" }] },
    })
    expect((await readHistory()).map(({ kind }) => kind)).toEqual(["revert", "remove", "update", "update", "revert", "update", "install"])
  })
})

for (const width of [1440, 390]) {
  test(`keeps the catalog visible while history is pending at ${width}px`, async ({ page }, info) => {
    await page.setViewportSize({ width, height: width === 1440 ? 900 : 844 })
    await withHubCatalog(async (hub) => {
      const initial = { tier: "verified", id: "review-columns", version: "1.2.0" }
      const preview = Schema.decodeUnknownSync(Schema.Struct({ output: Schema.Struct({ ticket: Schema.String }) }))
      const ticket = preview(await (await hub.request("preview", initial)).json()).output.ticket
      expect((await hub.request("install", { ticket, accepted: false })).ok).toBe(true)

      const another = { tier: "loginom", id: "describe-metrics", version: "1.2.0" }
      const anotherTicket = preview(await (await hub.request("preview", another)).json()).output.ticket
      const anotherInstall = await hub.request("install", { ticket: anotherTicket, accepted: false })
      expect(anotherInstall.ok).toBe(true)
      const { revision } = installedRevision(await anotherInstall.json()).output
      expect((await hub.request("remove", { ...another, revision })).ok).toBe(true)

      const initialList = Promise.withResolvers<void>()
      let lists = 0
      const holdHistory = () => ({ requested: Promise.withResolvers<void>(), response: Promise.withResolvers<void>() })
      const opening = holdHistory()
      const refreshing = holdHistory()
      const historyCalls = [opening, refreshing]
      let nextHistory = 0
      await openDraft(page, {
        name: "SignedHub",
        provider: mockModel,
        seed: { locale: "ru", storage: { "opencode.e2e.loginom-composer": "1" } },
        async onRpc(call) {
          if (call.rpcID === "loginom.hub-catalog" && call.method === "history") {
            const current = historyCalls[nextHistory++]
            current?.requested.resolve()
            await current?.response.promise
          }

          if (call.rpcID === "loginom.hub-catalog" && call.method === "list") {
            lists++
            const result = await hub.onRpc(call)
            initialList.resolve()

            return result
          }

          return hub.onRpc(call)
        },
      })

      try {
        await page.goto("/page/loginom-gui/catalog")
        const heading = page.getByRole("heading", { name: "Каталог", exact: true })
        const sections = page.getByRole("group", { name: "Разделы каталога" })
        const tab = sections.getByRole("button", { name: "History", exact: true })
        const installed = page.getByRole("article").filter({ hasText: "Проверить структуру таблицы" })
        await tab.click()
        await opening.requested.promise
        await expect(heading).toBeVisible()
        await expect(tab).toHaveAttribute("aria-pressed", "true")
        await expect(page.getByRole("status").filter({ hasText: "Reading history…" })).toBeVisible()
        await gateScreenshot(page, info, "hub-history-loading")
        opening.response.resolve()

        const removed = page.getByRole("article").filter({ hasText: "Описать показатели" }).filter({ hasText: "Removed" })
        const restoreRemoved = removed.getByRole("button", { name: "Restore previous state", exact: true })
        await expect(restoreRemoved).toBeEnabled()
        await initialList.promise
        const requestsBeforeUndo = await hub.requests()
        const listsBeforeUndo = lists
        await installed.getByRole("button", { name: "Restore previous state", exact: true }).click()
        const confirm = page.getByRole("dialog", { name: "Restore the previous state?", exact: true })
        await expect(confirm.getByText(/will be removed/)).toBeVisible()
        await confirm.getByRole("button", { name: "Restore", exact: true }).click()
        await refreshing.requested.promise
        await expect(heading).toBeVisible()
        await expect(tab).toHaveAttribute("aria-pressed", "true")
        await expect(installed.getByText("Installed", { exact: true })).toBeVisible()
        await gateScreenshot(page, info, "hub-history-refreshing")
        refreshing.response.resolve()

        await expect(page.getByText("Restored", { exact: true })).toBeVisible()
        const location = await hub.request("installed", {}, "other")
        expect(await location.json()).toMatchObject({ output: { skills: [] } })
        expect(await hub.requests()).toBe(requestsBeforeUndo)
        expect(lists).toBe(listsBeforeUndo)
        await expect(restoreRemoved).toBeEnabled()
      } finally {
        for (const call of historyCalls) call.response.resolve()
      }
    })
  })
}

test("the catalog names the review submission for an own skill", async ({ page }) => {
  await mockWorkspace(page, {
    name: "Catalog",
    seed: { locale: "ru" },
    provider: mockModel,
    onRpc: ({ rpcID, method }) => {
      if (rpcID !== "loginom.own-skills" || method !== "list") return

      return {
        output: {
          skills: [
            {
              id: "my.0123456789abcdef0123456789abcdef",
              name: "Проверка таблицы",
              description: "Проверяет пропуски",
              origin: "scratch",
              status: "draft",
              accepted: false,
              blocked: false,
            },
          ],
          importAvailable: true,
          scratchAvailable: true,
        },
      }
    },
  })
  await page.goto("/page/loginom-gui/catalog?tab=mine")
  const card = page.getByRole("article").filter({ has: page.getByRole("heading", { name: "Проверка таблицы" }) })
  await expect(card.getByRole("button", { name: "Отправить на проверку", exact: true })).toBeVisible()
})
