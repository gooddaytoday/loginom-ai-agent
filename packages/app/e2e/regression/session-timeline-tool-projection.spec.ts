import { decodeLoginomMetadata, type LoginomMetadata } from "@loginom-ai-agent/loginom-agent/loginom-metadata"
import { expect, test, type Page } from "@playwright/test"
import type { JsonValue, OpenCodeEvent, SessionMessageInfo } from "@opencode/client/promise"
import { timelinePresets } from "@opencode/session-ui/timeline/detail"
import { Schema } from "effect"
import { execFileSync, spawn } from "node:child_process"
import { once } from "node:events"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { isolatedEnv } from "../../../cli/test/fixture/environment"
import { graphSteps } from "../../../loginom-host/src/manual-edits"
import { unknownWriteStep } from "../../../loginom-host/src/step-state"
import { windowPackageSchema } from "../../../loginom-host/src/package-schema"
import receipts from "../fixtures/loginom-feed-receipts.json" with { type: "json" }
import nodeOutput from "../fixtures/loginom-node-output.json" with { type: "json" }
// Captured from the projection functions in #1471 (c67339391b) and #1504 (e887158b27).
import loginomReceipts from "../utils/loginom-feed-receipts.json" with { type: "json" }
import { holdRoute, SERVER, seed, sessionHref } from "../utils/app"
import {
  comparedAgain,
  connectedCopy,
  copyAutosaved,
  copyPrepared,
  finalMessageID,
  finalPartID,
  packageChangesState,
  packageSaved,
  savedSince,
  setupCopyTurns,
  setupPackageChanges,
} from "../utils/loginom-package-changes"
import { openConversationDiagram, openLoginomNodeConversation, savedPackageFixture } from "../utils/loginom-schema"
import { loginomSettingsFixture } from "../utils/loginom-settings"
import {
  assistantMessage,
  inboxDelivered,
  inboxEnqueued,
  messageUpdated,
  partUpdated,
  reasoningPart,
  renderedPartID,
  session,
  sessionID,
  setupTimeline,
  status,
  stepStarted,
  textPart,
  toolPart,
  userMessage,
  userText,
} from "../utils/timeline"

/** The card names a package by its file name without the extension. */
function copyName(path: string) {
  return path.slice(path.lastIndexOf("/") + 1).replace(/\.lgp$/i, "")
}

for (const width of [1440, 390]) {
  test(`D4c keeps an open conversation diagram when the connection changes at ${width}px`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height: 900 })
    const connection = loginomSettingsFixture()
    let generation = 4
    let observed = 0

    await openLoginomNodeConversation(page, {
      packageState: "saved",
      onRpc(request) {
        if (request.rpcID === "loginom.connection" && request.method === "status") {
          observed = generation

          return { output: { ok: true, value: { ...connection.status, generation,
            username: generation === 4 ? "analyst" : "another-user" } } }
        }

        return connection.onRpc?.(request)
      },
    })
    await expect.poll(() => observed).toBe(4)
    await openConversationDiagram(page)
    const graph = page.getByRole("region", { name: "Схема пакета" })
    await expect(graph).toBeVisible()

    generation = 5
    await expect.poll(() => observed).toBe(5)
    await expect(graph).toBeVisible()
    await page.screenshot({ path: testInfo.outputPath(`diagram-${width}.png`) })
  })

  test(`D4c opens the selected Loginom revision at ${width}px`, async ({ page }, testInfo) => {
    const connection = loginomSettingsFixture()
    const requests: unknown[] = []
    const release = Promise.withResolvers<void>()
    let statusReads = 0

    const { card, copy } = await setupPackageChanges(page, {
      width,
      async onRpc(request) {
        if (request.rpcID === "loginom.connection" && request.method === "status") statusReads++

        if (request.rpcID === "loginom.window" && request.method === "openPackage") {
          requests.push(request.body)
          await release.promise

          return { output: requests.length === 2 ? "opened" : "session-limit" }
        }

        if (request.rpcID === "loginom.package" && request.method === "storedSchema")
          return { output: { snapshot: savedPackageFixture } }

        return connection.onRpc?.(request)
      },
    })

    const open = card.getByRole("button", { name: "Посмотреть в Loginom" })
    await expect(open).toBeVisible()
    await open.scrollIntoViewIfNeeded()
    await page.screenshot({ path: testInfo.outputPath("view-card.png") })
    const progress = card.getByText("Открываем окно Loginom…", { exact: false })
    await open.click()

    try {
      await expect(progress).toBeVisible()
      await expect.poll(() => requests).toEqual([{ input: { path: copy, generation: 4 } }])
      const observed = statusReads
      await expect.poll(() => statusReads).toBeGreaterThan(observed)
      await expect(progress).toBeVisible()
      await progress.scrollIntoViewIfNeeded()
      await page.screenshot({ path: testInfo.outputPath("view-loading.png") })
    } finally {
      release.resolve()
    }

    const busy = card.getByRole("alert")
    await expect(busy).toContainText("Сейчас заняты все сессии Loginom вашей организации")
    await expect(busy).toContainText(copy)
    await busy.scrollIntoViewIfNeeded()
    await page.screenshot({ path: testInfo.outputPath("view-session-limit.png") })
    await open.click()
    await expect.poll(() => requests).toHaveLength(2)
    await expect(busy).toHaveCount(0)
    await expect(progress).toHaveCount(0)
    await expect(open).toBeEnabled()
    await card.getByRole("button", { name: "Посмотреть на схеме" }).click()
    await expect(page.getByRole("button", { name: "Фильтр продаж" })).toBeVisible()
    const scheme = page.getByRole("button", { name: "Посмотреть в Loginom" })
    await expect(scheme).toBeVisible()
    await page.screenshot({ path: testInfo.outputPath("view-scheme.png") })
    await scheme.click()
    await expect(page.getByRole("alert")).toContainText(copy)
    expect(requests).toEqual([
      { input: { path: copy, generation: 4 } },
      { input: { path: copy, generation: 4 } },
      { input: { path: copy, generation: 4 } },
    ])
  })

  test(`D4c keeps keyboard focus while verifying the Loginom viewer at ${width}px`, async ({ page }, testInfo) => {
    const connection = loginomSettingsFixture()
    const releaseConnection = Promise.withResolvers<void>()
    const releaseVerification = Promise.withResolvers<void>()
    const verificationStarted = Promise.withResolvers<void>()
    const isReviewRead = Schema.is(Schema.Struct({ input: Schema.Struct({ generation: Schema.Number }) }))
    const requests: unknown[] = []
    let connectionReleased = false

    const { card, calls, copy } = await setupPackageChanges(page, {
      width,
      async onRpc(request) {
        if (request.rpcID === "loginom.connection" && request.method === "status") {
          await releaseConnection.promise
        }

        if (request.rpcID === "loginom.package-copy" && request.method === "status" && connectionReleased &&
            !isReviewRead(request.body)) {
          verificationStarted.resolve()
          await releaseVerification.promise
        }

        if (request.rpcID === "loginom.window" && request.method === "openPackage") {
          requests.push(request.body)

          return { output: "opened" }
        }

        return connection.onRpc?.(request)
      },
    })

    const save = card.getByRole("button", { name: "Сохранить новой версией" })
    const open = card.getByRole("button", { name: "Посмотреть в Loginom" })

    try {
      await expect(save).toBeEnabled()
      await save.focus()
      await page.keyboard.press("Tab")
      await expect(open).toBeFocused()
      const opener = await open.elementHandle()

      if (!opener) throw new Error("Missing Loginom viewer button")

      const position = () => card.evaluate((region, button) => {
        const bounds = button.getBoundingClientRect()
        const cardBounds = region.getBoundingClientRect()

        return { left: Math.round(bounds.left - cardBounds.left), top: Math.round(bounds.top - cardBounds.top) }
      }, opener)

      const before = await position()
      connectionReleased = true
      releaseConnection.resolve()
      await verificationStarted.promise
      await expect(open).toBeFocused()
      await expect(open).toBeDisabled()
      await expect(open).toHaveAttribute("aria-busy", "true")
      await expect(open).toHaveAccessibleDescription("Проверяется сохранённая версия пакета.")
      expect(await position()).toEqual(before)
      await open.press("Enter")
      expect(requests).toEqual([])
      expect(calls).toEqual([])
      await page.screenshot({ path: testInfo.outputPath("viewer-verifying.png") })

      releaseVerification.resolve()
      await expect(open).toBeEnabled()
      await expect(open).toBeFocused()
      await expect(open).not.toHaveAttribute("aria-busy", "true")
      await expect(open).toHaveAccessibleDescription("")
      expect(await open.evaluate((button, original) => button === original, opener)).toBe(true)
      expect(await position()).toEqual(before)
      await page.screenshot({ path: testInfo.outputPath("viewer-verified.png") })
      await open.press("Enter")
      await expect.poll(() => requests).toEqual([{ input: { path: copy, generation: 4 } }])
      expect(calls).toEqual([])
    } finally {
      releaseConnection.resolve()
      releaseVerification.resolve()
    }
  })
}

import { mockWorkspace } from "../utils/workspace"

test("D4c refreshes a manual Save comparison and recovers publication after reload", async ({ page }, testInfo) => {
  const connection = loginomSettingsFixture()
  const fingerprint = "6".repeat(64)
  const review = Schema.is(Schema.Struct({ input: Schema.Struct({ generation: Schema.Number }) }))
  let saved = false

  const { card, calls, copy, original, revision, version, savedFingerprint, savedRecordID } = await setupPackageChanges(page, {
    interrupted: "saved",
    onRpc(request) {
      if (request.rpcID === "loginom.package-copy" && request.method === "status" && saved && review(request.body)) {
        return { output: { kind: "draft", review: { kind: "changed", value: {
          packageName: "Продажи.lgp", copyPath: copy, originalPath: original, revision: fingerprint,
          edits: [{ kind: "node_renamed", guid: "summary", from: "Группировка", to: "Итоги после ручного Save" }],
        } } } }
      }

      if (request.rpcID === "loginom.window" && request.method === "openPackage") return { output: "opened" }

      return connection.onRpc?.(request)
    },
  })

  const check = card.getByRole("region", { name: "Проверено приложением" })
  await expect(check).toBeVisible()
  await card.getByRole("button", { name: "Посмотреть в Loginom" }).click()
  saved = true
  await page.evaluate(() => window.dispatchEvent(new Event("focus")))
  await expect(card.getByText(/Прежняя сверка запуском устарела/)).toBeVisible()
  await expect(check).toHaveCount(0)
  await card.getByRole("button", { name: "Изменённые узлы (1)", exact: true }).click()
  await expect(card.getByText("Итоги после ручного Save", { exact: true })).toBeVisible()
  await expect(card.getByText("Итоги продаж", { exact: true })).toHaveCount(0)
  await card.getByText("Настройки и связи", { exact: true }).click()
  const comparison = card.getByRole("table", { name: "Настройки и связи" })
  await expect(comparison).toContainText("Группировка")
  await expect(comparison).toContainText("Итоги после ручного Save")
  await page.screenshot({ path: testInfo.outputPath("manual-save.png") })
  await card.getByRole("button", { name: "Сохранить новой версией" }).click()
  await expect.poll(() => calls).toContainEqual({ method: "save-version", input: { sessionID, revision, fingerprint } })
  const checkSave = card.getByRole("button", { name: "Проверить сохранение" })
  await expect(checkSave).toBeVisible()
  await page.reload()
  await checkSave.click()
  await expect.poll(() => calls).toContainEqual({ method: "check-save", input: { sessionID, copyPath: copy, revision, fingerprint } })
  await expect(card.getByRole("status")).toContainText("Сохранено новой версией")
  // The line names the file; its full place on the server is the tooltip.
  await expect(card.getByRole("status")).toHaveAttribute("title", version)
  await card.getByRole("button", { name: "Заменить исходный…" }).click()
  await page
    .getByRole("dialog", { name: "Заменить исходный пакет?" })
    .getByRole("button", { name: "Заменить", exact: true })
    .click()
  await expect.poll(() => calls).toContainEqual({
    method: "replace-original",
    input: { sessionID, sourcePath: version, fingerprint: savedFingerprint, recordID: savedRecordID, confirmed: true },
  })
})

test("D4c saves the confirmed draft if the separate review cannot be refreshed", async ({ page }) => {
  const connection = loginomSettingsFixture()
  const review = Schema.is(Schema.Struct({ input: Schema.Struct({ generation: Schema.Number }) }))
  const state = packageChangesState()
  let confirmedReview = false

  const { card, calls, revision } = await setupPackageChanges(page, {
    state,
    onRpc(request) {
      if (request.rpcID === "loginom.package-copy" && request.method === "status" && review(request.body)) {
        if (state.outcome.kind === "saved") {
          confirmedReview = true

          return
        }

        return { output: { kind: "draft", review: { kind: "unavailable" } } }
      }

      return connection.onRpc?.(request)
    },
  })

  const warning = card.getByText(/Не удалось проверить сохранённую копию/)
  await expect(warning).toBeVisible()
  await card.getByRole("button", { name: "Сохранить новой версией" }).click()
  await expect.poll(() => calls).toContainEqual({ method: "save-version", input: { sessionID, revision } })
  await expect(card.getByText("Продажи — v2.lgp", { exact: true })).toBeVisible()
  await expect(warning).toHaveCount(0)
  await expect.poll(() => confirmedReview).toBe(true)
})

for (const kind of ["replaced", "restored"]) {
  test(`D4c clears the unavailable review after the journal confirms ${kind}`, async ({ page }) => {
    const connection = loginomSettingsFixture()
    const review = Schema.is(Schema.Struct({ input: Schema.Struct({ generation: Schema.Number }) }))
    const state = packageChangesState()
    const started = Promise.withResolvers<void>()
    const lateRead = Promise.withResolvers<void>()
    let holdDraftRead = false
    let confirmedReview = false

    const { card, original, backup, backupRecordID } = await setupPackageChanges(page, {
      state,
      async onRpc(request) {
        if (request.rpcID === "loginom.package-copy" && request.method === "status" && review(request.body)) {
          if (state.outcome.kind !== "draft") {
            confirmedReview = true

            return
          }

          if (holdDraftRead) {
            started.resolve()
            await lateRead.promise
          }

          return { output: { kind: "draft", review: { kind: "unavailable" } } }
        }

        return connection.onRpc?.(request)
      },
    })

    const warning = card.getByText(/Не удалось проверить сохранённую копию/)
    await expect(warning).toBeVisible()
    holdDraftRead = true

    const staleRequest = page.waitForRequest((request) =>
      new URL(request.url()).pathname.endsWith("/loginom.package-copy/status") && review(request.postDataJSON()),
    )

    await page.evaluate(() => window.dispatchEvent(new Event("focus")))
    await started.promise

    try {
      state.outcome = kind === "replaced"
        ? { kind, path: original, backupPath: backup, recordID: backupRecordID }
        : { kind, path: original }
      await page.evaluate(() => window.dispatchEvent(new Event("focus")))
      await expect(card.getByText(kind === "replaced" ? /Исходный пакет заменён/ : /Прежняя версия восстановлена/)).toBeVisible()
      await expect(warning).toHaveCount(0)
      await expect.poll(() => confirmedReview).toBe(true)
      lateRead.resolve()
      const response = await (await staleRequest).response()
      await response?.finished()
    } finally {
      lateRead.resolve()
    }

    await expect(warning).toHaveCount(0)
  })
}

test("D4c retries the background review as well as the journal", async ({ page }) => {
  const connection = loginomSettingsFixture()
  const review = Schema.is(Schema.Struct({ input: Schema.Struct({ generation: Schema.Number }) }))
  let reviewAvailable = false

  const { card, calls, statusReads } = await setupPackageChanges(page, {
    onRpc(request) {
      if (request.rpcID === "loginom.package-copy" && request.method === "status" && review(request.body) && !reviewAvailable)
        return { output: { kind: "draft", review: { kind: "unavailable" } } }

      return connection.onRpc?.(request)
    },
  })

  const warning = card.getByText(/Не удалось проверить сохранённую копию/)
  await expect(warning).toBeVisible()
  const beforeRetry = statusReads()
  reviewAvailable = true
  await card.getByRole("button", { name: "Повторить проверку" }).click()
  await expect(warning).toHaveCount(0)
  expect(statusReads() - beforeRetry).toBeGreaterThanOrEqual(2)
  expect(calls).toEqual([])
})

function waitForDraftStatus(page: Page, generation: number) {
  const matches = Schema.is(Schema.Struct({ input: Schema.Struct({ generation: Schema.Literal(generation) }) }))

  return page.waitForResponse((response) =>
    new URL(response.url()).pathname.endsWith("/loginom.package-copy/status") &&
    matches(response.request().postDataJSON()),
  )
}

test("D4c saves an open draft after reconnecting the same account", async ({ page }) => {
  const connection = loginomSettingsFixture()
  let generation = 4
  const originalDraft = waitForDraftStatus(page, generation)

  const { card, calls, revision } = await setupPackageChanges(page, {
    onRpc(request) {
      if (request.rpcID === "loginom.connection" && request.method === "status")
        return { output: { ok: true, value: { ...connection.status, generation } } }

      return connection.onRpc?.(request)
    },
  })

  const viewer = card.getByRole("button", { name: "Посмотреть в Loginom" })
  const save = card.getByRole("button", { name: "Сохранить новой версией" })
  // The fallback viewer has the same label while the connection is still loading.
  expect(await (await originalDraft).json()).toEqual({ output: { kind: "draft" } })
  await expect(viewer).toBeVisible()
  await expect(save).toBeEnabled()

  const reconnectedDraft = waitForDraftStatus(page, 5)
  generation = 5
  await page.evaluate(() => window.dispatchEvent(new Event("focus")))
  expect(await (await reconnectedDraft).json()).toEqual({ output: { kind: "draft" } })
  await expect(viewer).toHaveCount(0)
  await expect(save).toBeEnabled()

  await save.click()
  await expect.poll(() => calls).toEqual([{ method: "save-version", input: { sessionID, revision } }])
  await expect(card.getByText("Продажи — v2.lgp", { exact: true })).toBeVisible()
  await expect(viewer).toHaveCount(0)
})

for (const newTimeline of [false, true]) {
  const timeline = newTimeline ? "new timeline" : "original timeline"

  for (const width of [1440, 390]) {
    const connections = [
      { name: "same account and server", changes: {} },
      { name: "different account", changes: { username: "another-user" } },
      { name: "different server", changes: { url: "https://another-loginom.example/app/" } },
    ]

    for (const { name, changes } of connections) {
      test(`D4c reconnects during the save check (${name}, ${timeline}, ${width}px)`, async ({ page }, testInfo) => {
        const connection = loginomSettingsFixture()
        const atNewGeneration = Schema.is(Schema.Struct({ input: Schema.Struct({ generation: Schema.Literal(5) }) }))
        const releaseMessages = Promise.withResolvers<void>()
        let connected = connection.status
        let checkingMessages = false

        const { card, calls, revision, sessionID } = await setupPackageChanges(page, {
          width,
          newTimeline,
          onRpc(request) {
            if (request.rpcID === "loginom.connection" && request.method === "status")
              return { output: { ok: true, value: connected } }

            return connection.onRpc?.(request)
          },
        })

        const viewer = card.getByRole("button", { name: "Посмотреть в Loginom" })
        const save = card.getByRole("button", { name: "Сохранить новой версией" })
        const wrongConnection = changes.username !== undefined || changes.url !== undefined
        const reason = card.getByRole("alert").getByText("Подключитесь к серверу Loginom под учётной записью, в которой создан черновик.")
        await expect(viewer).toBeVisible()
        await expect(save).toBeEnabled()
        await page.route(
          (url) => url.pathname === `/api/session/${sessionID}/message` &&
            url.searchParams.get("limit") === "20" && url.searchParams.get("order") === "desc",
          async (route) => {
            checkingMessages = true
            await releaseMessages.promise
            await route.fallback()
          },
          { times: 1 },
        )

        try {
          await save.click()
          await expect.poll(() => checkingMessages).toBe(true)

          const status = wrongConnection ? undefined : page.waitForResponse((response) =>
            new URL(response.url()).pathname.endsWith("/loginom.package-copy/status") &&
            atNewGeneration(response.request().postDataJSON()),
          )

          connected = { ...connected, ...changes, generation: 5 }
          await page.evaluate(() => window.dispatchEvent(new Event("focus")))

          if (status) expect((await status).ok()).toBe(true)
          else await expect(reason).toBeVisible()
          await expect(viewer).toHaveCount(0)
        } finally {
          releaseMessages.resolve()
        }

        await expect(card).toHaveAttribute("aria-busy", "false")
        expect(calls).toEqual([])

        if (wrongConnection) {
          await expect(reason).toBeVisible()
          await expect(save).toBeDisabled()

          return
        }

        await expect(save).toBeEnabled()
        // The first press sent nothing, and the card says so.
        await expect(card.getByRole("alert")).toHaveText("Не удалось подготовить запись. Повторите действие.")
        await save.click()
        await expect(card.getByRole("status")).toHaveText(`Сохранено новой версией: Продажи — v2`)
        await expect(card.getByRole("alert")).toHaveCount(0)
        expect(calls).toEqual([{ method: "save-version", input: { sessionID, revision } }])
        await card.scrollIntoViewIfNeeded()
        await page.screenshot({ path: testInfo.outputPath("saved-after-reconnect.png"), animations: "disabled" })
      })
    }
  }
}

for (const width of [1440, 390]) {
  test(`D4c explains an unconfirmed draft after reconnecting and checks the next connection at ${width}px`, async ({ page }, testInfo) => {
    const connection = loginomSettingsFixture()
    const atGeneration = Schema.is(Schema.Struct({ input: Schema.Struct({ generation: Schema.Literal(5) }) }))
    let generation = 4

    const { card, calls, revision } = await setupPackageChanges(page, {
      width,
      onRpc(request) {
        if (request.rpcID === "loginom.connection" && request.method === "status")
          return { output: { ok: true, value: { ...connection.status, generation } } }

        if (request.rpcID === "loginom.package-copy" && request.method === "status" && atGeneration(request.body))
          return { output: { kind: "stale" } }

        return connection.onRpc?.(request)
      },
    })

    const viewer = card.getByRole("button", { name: "Посмотреть в Loginom" })
    const save = card.getByRole("button", { name: "Сохранить новой версией" })
    await expect(viewer).toBeVisible()
    await expect(save).toBeEnabled()

    generation = 5
    await page.evaluate(() => window.dispatchEvent(new Event("focus")))
    const reason = card.getByRole("alert").getByText("Не удалось подтвердить, что черновик принадлежит текущему подключению Loginom.")
    await expect(reason).toBeVisible()
    await expect(save).toBeDisabled()
    await expect(viewer).toHaveCount(0)
    expect(calls).toEqual([])
    await reason.scrollIntoViewIfNeeded()
    await page.screenshot({ path: testInfo.outputPath(`draft-unconfirmed-${width}.png`) })

    generation = 6
    await page.evaluate(() => window.dispatchEvent(new Event("focus")))
    await expect(reason).toHaveCount(0)
    await save.click()
    await expect.poll(() => calls).toEqual([{ method: "save-version", input: { sessionID, revision } }])
    await expect(viewer).toHaveCount(0)
  })
}

test("D4c never pairs a rendered card with a replacement connection", async ({ page }) => {
  const connection = loginomSettingsFixture()
  let generation = 4
  let observed = 0
  const calls: unknown[] = []

  const { card, calls: writes } = await setupPackageChanges(page, {
    onRpc(request) {
      if (request.rpcID === "loginom.connection" && request.method === "status") {
        observed = generation

        return { output: { ok: true, value: { ...connection.status, generation,
          username: generation === 4 ? "analyst" : "another-user" } } }
      }

      if (request.rpcID === "loginom.window" || request.method === "storedSchema") calls.push(request.body)

      return connection.onRpc?.(request)
    },
  })

  const viewer = card.getByRole("button", { name: "Посмотреть в Loginom" })
  const scheme = card.getByRole("button", { name: "Посмотреть на схеме" })
  await expect(viewer).toBeVisible()
  await expect(scheme).toBeVisible()
  generation = 5
  await expect.poll(() => observed).toBe(5)
  await expect(viewer).toHaveCount(0)
  await expect(scheme).toHaveCount(0)
  await expect(card.getByRole("alert")).toContainText("Подключитесь к серверу Loginom под учётной записью, в которой создан черновик.")
  await expect(card.getByRole("button", { name: "Сохранить новой версией" })).toBeDisabled()
  expect(calls).toEqual([])
  expect(writes).toEqual([])
})

test("keeps shell and question failures in their Used group", async ({ page }) => {
  const shellID = "prt_transition_error_shell"
  const questionID = "prt_transition_error_question"

  const timeline = await setupTimeline(page, {
    settings: { timelineDetail: timelinePresets[2].value },
    messages: [
      userMessage(),
      assistantMessage(
        [
          toolPart(shellID, "shell", "streaming", { command: "exit 1" }),
          toolPart(questionID, "question", "streaming", questionInput()),
        ],
        { completed: false },
      ),
    ],
  })

  const group = page.locator('[data-component="collapsed-tool-group"]')
  const used = group.locator(':scope > [data-component="collapsible"] > [data-slot="collapsible-trigger"]')
  await used.click()
  await expect(page.locator(`[data-timeline-part-id="${questionID}"]`)).toHaveCount(0)
  await timeline.send(partUpdated(toolPart(shellID, "shell", "running", { command: "exit 1" })))
  await expect(page.locator(`[data-timeline-part-id="${shellID}"]`)).toContainText("exit 1")
  await timeline.send(partUpdated(toolPart(questionID, "question", "running", questionInput())))
  await expect(page.locator(`[data-timeline-part-id="${questionID}"]`)).toHaveCount(0)
  await timeline.send(
    partUpdated(
      toolPart(
        shellID,
        "shell",
        "completed",
        { command: "exit 1" },
        { output: "Command exited 1", metadata: { exit: 1 } },
      ),
    ),
  )
  await timeline.send(
    partUpdated(
      toolPart(questionID, "question", "error", questionInput(), { error: "The user dismissed this question" }),
    ),
  )

  await expect(group).toHaveAttribute("data-timeline-part-ids", `${shellID},${questionID}`)
  await expect(used).toHaveAttribute("aria-expanded", "true")
  const shell = group.locator(`[data-timeline-part-id="${shellID}"]`)
  await expect(shell.locator('[data-slot="collapsible-trigger"]')).toHaveAttribute("aria-expanded", "false")
  await shell.locator('[data-slot="collapsible-trigger"]').click()
  await expect(shell).toContainText("Command exited 1")
  const question = group.locator(`[data-timeline-part-id="${questionID}"]`)
  await expect(question).toContainText(/dismissed/i)
})

test("keeps rendering when a plugin tool reports progress metadata that is not an object", async ({ page }) => {
  const toolID = "prt_plugin_progress"
  const input = { prompt: "a cat" }

  const timeline = await setupTimeline(page, {
    messages: [
      userMessage(),
      assistantMessage([toolPart(toolID, "plugin_imagegen", "running", input)], { completed: false }),
    ],
  })

  await page
    .locator(
      '[data-component="collapsed-tool-group"] > [data-component="collapsible"] > [data-slot="collapsible-trigger"]',
    )
    .click()
  await timeline.waitForPart(toolID)

  const progress = partUpdated(
    toolPart(toolID, "plugin_imagegen", "running", input, { metadata: { status: "x" } }),
  ).find((event) => event.type === "session.tool.progress")!

  // Plugin tools are untyped at runtime, and the server forwards progress metadata as sent, so the
  // frame is written raw to skip the harness's event validation.
  await timeline.transport.writeRaw(
    `data: ${JSON.stringify({ ...progress, data: { ...progress.data, metadata: "polling" } })}\n\n`,
  )
  await timeline.send(partUpdated(textPart("prt_plugin_progress_text", "Still polling the image task.")))

  await expect(page.getByText("Still polling the image task.")).toBeVisible()
  await expect(page.locator(`[data-timeline-part-id="${toolID}"]`)).toBeVisible()
  await expect(page.getByRole("heading", { name: "Something went wrong" })).toHaveCount(0)
})

test("shows a package changes result and saves and undoes a version", async ({ page }, testInfo) => {
  const { card, calls, sessionID, version, copy, revision, savedRecordID } = await setupPackageChanges(page)
  await expect(card.getByText("Копия агента", { exact: true })).toBeVisible()
  const finalReply = page.getByText("Внёс изменения в копию пакета.", { exact: true })
  await expect(finalReply).toBeVisible()
  await page.getByText("Внеси улучшения в сценарий продаж.", { exact: true }).hover()
  await page.getByRole("button", { name: "Другие действия", exact: true }).click()
  const fork = page.getByRole("menuitem", { name: "Ответвить", exact: true })
  await expect(fork).toHaveAccessibleDescription("Новый разговор с историей до этого места")
  await expect(fork.getByText("Новый разговор с историей до этого места", { exact: true })).toBeVisible()
  await expect(fork).not.toHaveAttribute("title", /.+/)
  await page.keyboard.press("Escape")
  await expect(fork).toHaveCount(0)

  await expect
    .poll(async () =>
      finalReply.evaluate((reply) => {
        const result = document.querySelector('section[aria-label="Изменения пакета"]')

        return !!result && Boolean(reply.compareDocumentPosition(result) & Node.DOCUMENT_POSITION_FOLLOWING)
      }),
    )
    .toBe(true)
  await expect(card.getByRole("list", { name: "Итоги изменений" }).getByRole("listitem")).toHaveText([
    "+1 добавлено",
    "~3 изменено",
    "−1 удалено",
  ])
  const comparison = card.getByRole("region", { name: "Проверено приложением" })
  await expect(comparison.getByText("На одном и том же выходе: 120 строк в исходнике, 120 в копии.")).toBeVisible()
  await expect(comparison.getByText("Равное число строк не доказывает равенства значений.")).toBeVisible()
  await expect(card.getByRole("status")).toHaveText(copyName(copy))
  const loginom = card.getByRole("button", { name: "Посмотреть в Loginom" })
  await expect(loginom).toBeEnabled()
  await expect(card.getByRole("button", { name: "Посмотреть на схеме" })).toHaveCount(0)
  const disclosure = card.getByRole("button", { name: "Изменённые узлы (5)", exact: true })
  await expect(disclosure).toHaveAttribute("aria-expanded", "false")
  await card.scrollIntoViewIfNeeded()
  await page.screenshot({ path: testInfo.outputPath("package-changes-1280.png"), animations: "disabled" })
  await disclosure.click()
  const nodes = card.getByRole("list", { name: "Изменённые узлы" })
  await expect(nodes.getByRole("listitem")).toHaveCount(5)
  await expect(nodes.getByText("Импорт продаж — изменены связи", { exact: true })).toBeVisible()
  await expect(nodes.getByText(/Фильтр по дате — .*изменены связи/)).toBeVisible()
  await expect(nodes.getByText(/Итоги продаж — раньше назывался «Группировка»/)).toBeVisible()
  await expect(nodes.locator("del")).toHaveText("Промежуточная выгрузка")
  const filter = nodes.getByRole("listitem").filter({ has: page.getByText("Фильтр по дате", { exact: true }) })
  await filter.getByText("Настройки и связи", { exact: true }).click()
  await expect(filter.getByRole("list", { name: "Изменения связей" }).getByRole("listitem")).toHaveText([
    "Вход · удалена связь ← «Импорт продаж»",
    "Вход · добавлена связь ← «Импорт продаж»",
  ])
  await loginom.click()
  await expect.poll(() => calls.slice()).toEqual([{ method: "open", input: { sessionID, path: copy } }])

  const save = card.getByRole("button", { name: "Сохранить новой версией" })
  await save.click()
  await expect(card.getByRole("status")).toHaveText("Сохранено новой версией: Продажи — v2")
  await page.reload()
  await expect(card.getByRole("status")).toHaveText("Сохранено новой версией: Продажи — v2")
  await expect(card.getByRole("button", { name: "Открыть", exact: true })).toBeEnabled()
  await expect(card.getByRole("button", { name: "Посмотреть в Loginom" })).toHaveCount(0)
  await card.getByRole("button", { name: "Отменить сохранение" }).click()
  await expect(save).toBeEnabled()
  expect(calls).toEqual([
    { method: "open", input: { sessionID, path: copy } },
    { method: "save-version", input: { sessionID, revision } },
    { method: "undo-save", input: { sessionID, path: version, recordID: savedRecordID } },
  ])
  await card.getByRole("button", { name: "Отменить изменения" }).click()
  await expect(card.getByRole("status")).toHaveText("Изменения отменены.")
  await expect(save).toHaveCount(0)
  expect(calls.at(-1)).toEqual({ method: "discard", input: { sessionID, revision } })
})

test("keeps a confirmed save when a journal read predates the write", async ({ page }) => {
  const saving = Promise.withResolvers<void>()
  const saveReply = Promise.withResolvers<void>()
  const reading = Promise.withResolvers<void>()
  const statusReply = Promise.withResolvers<void>()
  let holdDraftRead = false

  const { card, calls, failNextStatus } = await setupPackageChanges(page, {
    async beforeSaveResponse() {
      saving.resolve()
      await saveReply.promise
    },
    async beforeStatusResponse(outcome) {
      if (!holdDraftRead || outcome.kind !== "draft") return

      reading.resolve()
      await statusReply.promise
    },
  })

  const status = card.getByRole("status")
  const receipt = "Сохранено новой версией: Продажи — v2"
  const focus = () => page.evaluate(() => window.dispatchEvent(new FocusEvent("focus")))

  try {
    await card.getByRole("button", { name: "Сохранить новой версией" }).click()
    await saving.promise
    holdDraftRead = true
    await focus()
    await reading.promise
    saveReply.resolve()
    await expect(status).toContainText(receipt)
    await expect(card).toHaveAttribute("aria-busy", "true")
  } finally {
    saveReply.resolve()
    statusReply.resolve()
  }

  await expect(card).toHaveAttribute("aria-busy", "false")
  await expect(status).toContainText(receipt)
  await failNextStatus()
  await focus()
  await expect(card.getByRole("button", { name: "Повторить проверку" })).toBeVisible()
  await expect(status).toContainText(receipt)
  expect(calls.map(({ method }) => method)).toEqual(["save-version"])
})

test("an older tab cannot undo a publication saved again at the same path", async ({ page, context }) => {
  const state = packageChangesState()
  const first = await setupPackageChanges(page, { state })
  const saved = `Сохранено новой версией: Продажи — v2`
  const save = "Сохранить новой версией"
  const undo = "Отменить сохранение"
  await first.card.getByRole("button", { name: save }).click()
  await expect(first.card.getByRole("status")).toHaveText(saved)

  const nextPage = await context.newPage()
  const second = await setupPackageChanges(nextPage, { state })
  await expect(second.card.getByRole("status")).toHaveText(saved)
  await second.card.getByRole("button", { name: undo, exact: true }).click()
  await second.card.getByRole("button", { name: save }).click()
  await expect(second.card.getByRole("status")).toHaveText(saved)

  await first.card.getByRole("button", { name: undo, exact: true }).click()
  await expect(first.card.getByRole("alert")).toHaveText("Карточка больше не соответствует текущему пакету. Пакет не изменён.")
  expect(first.calls.at(-1)).toEqual({
    method: "undo-save",
    input: { sessionID: first.sessionID, path: first.version, recordID: first.savedRecordID },
  })
  await nextPage.reload()
  await expect(second.card.getByRole("status")).toHaveText(saved)
  await second.card.getByRole("button", { name: undo, exact: true }).click()
  await expect(second.card.getByRole("button", { name: save })).toBeEnabled()
})

test("confirms replacement on a narrow screen and restores the previous version", async ({ page }, testInfo) => {
  const { card, calls, sessionID, backup, revision, copy, backupRecordID } = await setupPackageChanges(page, {
    width: 390,
    legacySchemaUrl: true,
  })

  const replace = card.getByRole("button", { name: "Заменить исходный…" })
  await expect(replace).toBeEnabled()
  await page.getByText("Внёс изменения в копию пакета.", { exact: true })
    .evaluate((reply) => reply.scrollIntoView({ block: "start" }))
  await page.screenshot({ path: testInfo.outputPath("package-changes-390.png"), animations: "disabled" })
  await expect(card.getByRole("button", { name: "Посмотреть на схеме" })).toHaveCount(0)

  await replace.click()
  const dialog = page.getByRole("dialog", { name: "Заменить исходный пакет?" })
  await expect(dialog).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(dialog).toHaveCount(0)
  await expect(replace).toBeFocused()
  expect(calls).toEqual([])

  await replace.click()
  await dialog.getByRole("button", { name: "Заменить", exact: true }).click()
  await expect(card.getByRole("status")).toHaveText(`Исходный пакет заменён. Резервная копия: ${copyName(backup)}`)
  await page.reload()
  await expect(card.getByRole("status")).toHaveText(`Исходный пакет заменён. Резервная копия: ${copyName(backup)}`)
  const restore = card.getByRole("button", { name: "Вернуть прежнюю версию" })
  const restoreDialog = page.getByRole("dialog", { name: "Вернуть прежнюю версию?" })
  await restore.click()
  await expect(
    restoreDialog.getByText("Текущая версия исходного пакета «Продажи.lgp» будет перезаписана резервной копией."),
  ).toBeVisible()
  await expect(page.getByRole("region", { name: "Изменения пакета", includeHidden: true })).toHaveAttribute("aria-busy", "true")
  await page.screenshot({ path: testInfo.outputPath("restore-390.png"), animations: "disabled" })
  await page.keyboard.press("Escape")
  await expect(restoreDialog).toHaveCount(0)
  await expect(restore).toBeFocused()
  await expect(card).toHaveAttribute("aria-busy", "false")
  expect(calls.map(({ method }) => method)).toEqual(["replace-original"])

  await restore.click()
  await restoreDialog.getByRole("button", { name: "Вернуть прежнюю версию", exact: true }).click()
  await expect(card.getByRole("status")).toHaveText("Прежняя версия восстановлена.")
  expect(calls).toEqual([
    { method: "replace-original", input: { sessionID, sourcePath: copy, fingerprint: revision, confirmed: true } },
    { method: "restore-previous", input: { sessionID, backupPath: backup, recordID: backupRecordID } },
  ])
})

async function focusedAXNode(page: Page) {
  const devtools = await page.context().newCDPSession(page)

  try {
    const { root } = await devtools.send("DOM.getDocument")
    const { nodeId } = await devtools.send("DOM.querySelector", { nodeId: root.nodeId, selector: ":focus" })

    if (!nodeId) return

    const { nodes: [focused] } = await devtools.send("Accessibility.getPartialAXTree", { nodeId, fetchRelatives: false })

    return { role: focused?.role?.value, name: focused?.name?.value }
  } finally {
    await devtools.detach()
  }
}

for (const width of [1440, 390]) {
  test(`focus after actions: holds focus while opening the changed package at ${width}px`, async ({ page }, testInfo) => {
    const open = Promise.withResolvers<void>()
    const { card } = await setupPackageChanges(page, { width, openPackageReply: open.promise })
    const button = card.getByRole("button", { name: "Посмотреть в Loginom", exact: true })
    await expect(button).toBeEnabled()

    try {
      await button.press("Enter")
      await expect(button).toBeDisabled()
      expect.soft(await card.evaluate((element) => element === document.activeElement)).toBe(true)
      expect.soft(await focusedAXNode(page)).toEqual({ role: "region", name: "Изменения пакета" })
      await page.screenshot({ path: testInfo.outputPath(`open-package-focus-${width}.png`), animations: "disabled" })

      open.resolve()
      await expect(button).toBeEnabled()
      await expect(button).toBeFocused()
      expect(await focusedAXNode(page)).toEqual({ role: "button", name: "Посмотреть в Loginom" })
    } finally {
      open.resolve()
    }
  })

  test(`focus after actions: restores the open button after returning to the window at ${width}px`, async ({ page }, testInfo) => {
    const { card } = await setupPackageChanges(page, { width })
    const button = card.getByRole("button", { name: "Посмотреть в Loginom", exact: true })
    await expect(button).toBeEnabled()

    const opened = page.waitForResponse((response) =>
      new URL(response.url()).pathname.endsWith("/loginom.package-copy/open"),
    )

    await button.press("Enter")
    expect((await opened).ok()).toBe(true)
    await expect(button).toBeFocused()

    const journal = await holdRoute(page, /\/loginom\.package-copy\/status(?:\?|$)/)

    try {
      await page.evaluate(() => window.dispatchEvent(new Event("focus")))
      await journal.arrived
      await expect(button).toBeDisabled()

      const wrongTarget = await card.evaluate((element) =>
        element === document.activeElement ? null : document.activeElement?.tagName,
      )

      expect.soft(wrongTarget).toBeNull()
      expect.soft(await focusedAXNode(page)).toEqual({ role: "region", name: "Изменения пакета" })
      await page.screenshot({ path: testInfo.outputPath(`window-journal-focus-${width}.png`), animations: "disabled" })

      journal.release()
      await expect(button).toBeEnabled()
      await expect(button).toBeFocused()
      expect(await focusedAXNode(page)).toEqual({ role: "button", name: "Посмотреть в Loginom" })
    } finally {
      journal.release()
    }
  })

  test(`focus after actions: restores the open button after a concurrent journal refresh at ${width}px`, async ({ page }, testInfo) => {
    const { card } = await setupPackageChanges(page, { width })
    const button = card.getByRole("button", { name: "Посмотреть в Loginom", exact: true })
    await expect(button).toBeEnabled()

    const refusal = Promise.withResolvers<void>()
    const opened = Promise.withResolvers<void>()
    await page.route(/\/loginom\.package-copy\/open(?:\?|$)/, async (route) => {
      opened.resolve()
      await refusal.promise
      await route.fulfill({ status: 503, json: { message: "Open refused" } })
    })
    const journal = await holdRoute(page, /\/loginom\.package-copy\/status(?:\?|$)/)

    try {
      await button.press("Enter")
      await opened.promise
      await expect(card).toBeFocused()

      await page.evaluate(() => window.dispatchEvent(new Event("focus")))
      await journal.arrived
      refusal.resolve()
      await expect(card.getByRole("alert")).toHaveText("Не удалось открыть пакет в Loginom.")
      await expect(button).toBeDisabled()
      await expect(card).toBeFocused()
      expect(await focusedAXNode(page)).toEqual({ role: "region", name: "Изменения пакета" })
      await page.screenshot({ path: testInfo.outputPath(`open-journal-focus-${width}.png`), animations: "disabled" })

      journal.release()
      await expect(button).toBeEnabled()
      await expect(button).toBeFocused()
      expect(await focusedAXNode(page)).toEqual({ role: "button", name: "Посмотреть в Loginom" })
    } finally {
      refusal.resolve()
      journal.release()
    }
  })

  test(`focus after actions: holds focus while retrying the package journal at ${width}px`, async ({ page }, testInfo) => {
    const { card, failNextStatus } = await setupPackageChanges(page, { width })
    await expect(card.getByRole("button", { name: "Посмотреть в Loginom", exact: true })).toBeEnabled()
    await failNextStatus()
    await page.evaluate(() => window.dispatchEvent(new Event("focus")))
    const retry = card.getByRole("button", { name: "Повторить проверку", exact: true })
    await expect(retry).toBeEnabled()
    const journal = await holdRoute(page, /\/loginom\.package-copy\/status(?:\?|$)/)

    try {
      await retry.press("Enter")
      await journal.arrived
      await expect(retry).toHaveCount(0)
      expect.soft(await card.evaluate((element) => element === document.activeElement)).toBe(true)
      expect.soft(await focusedAXNode(page)).toEqual({ role: "region", name: "Изменения пакета" })
      await page.screenshot({ path: testInfo.outputPath(`retry-journal-focus-${width}.png`), animations: "disabled" })

      journal.release()
      await expect(card.getByRole("button", { name: "Сохранить новой версией", exact: true })).toBeFocused()
      expect(await focusedAXNode(page)).toEqual({ role: "button", name: "Сохранить новой версией" })
    } finally {
      journal.release()
    }
  })

  test(`focus after actions: restoring the previous version moves focus to the new action at ${width}px`, async ({ page }) => {
    const { card } = await setupPackageChanges(page, { width })
    await card.getByRole("button", { name: "Заменить исходный…" }).click()
    await page.getByRole("dialog", { name: "Заменить исходный пакет?" })
      .getByRole("button", { name: "Заменить", exact: true }).click()
    const restore = card.getByRole("button", { name: "Вернуть прежнюю версию", exact: true })
    await expect(restore).toBeEnabled()
    await restore.press("Enter")
    await page.getByRole("dialog", { name: "Вернуть прежнюю версию?" })
      .getByRole("button", { name: "Вернуть прежнюю версию", exact: true }).press("Enter")
    await expect(card.getByRole("status")).toHaveText("Прежняя версия восстановлена.")
    await expect(card.getByRole("button", { name: "Посмотреть в Loginom", exact: true })).toBeFocused()
  })
}

for (const newTimeline of [false, true]) {
  for (const width of [1440, 390]) {
    const viewport = `${newTimeline ? "new" : "original"} timeline at ${width}px`

    test(`focus after actions: moves from the unavailable schema to retry in the ${viewport}`, async ({ page }, testInfo) => {
      const { card, failNextStatus } = await setupPackageChanges(page, { width, newTimeline, review: "changes" })
      const save = card.getByRole("button", { name: "Сохранить новой версией", exact: true })
      const schema = card.getByRole("button", { name: "Посмотреть на схеме", exact: true })
      await expect(save).toBeEnabled()
      await save.focus()
      await page.keyboard.press("Tab")
      await expect(schema).toBeFocused()

      await failNextStatus()
      await page.evaluate(() => window.dispatchEvent(new Event("focus")))
      const retry = card.getByRole("button", { name: "Повторить проверку", exact: true })
      await expect(retry).toBeVisible()
      await expect(schema).toHaveCount(0)
      await expect(retry).toBeFocused()
      expect(await focusedAXNode(page)).toEqual({ role: "button", name: "Повторить проверку" })
      await page.screenshot({ path: testInfo.outputPath("schema-journal-retry-focus.png"), animations: "disabled" })
    })

    test(`focus after actions: restores focus after cancelling restore during a journal read in the ${viewport}`, async ({
      page,
    }, testInfo) => {
      const { card, calls } = await setupPackageChanges(page, { width, newTimeline })
      await card.getByRole("button", { name: "Заменить исходный…" }).press("Enter")
      await page.getByRole("dialog", { name: "Заменить исходный пакет?" })
        .getByRole("button", { name: "Заменить", exact: true }).press("Enter")
      const restore = card.getByRole("button", { name: "Вернуть прежнюю версию", exact: true })
      await expect(restore).toBeEnabled()
      await restore.press("Enter")
      const dialog = page.getByRole("dialog", { name: "Вернуть прежнюю версию?" })
      await expect(dialog).toBeVisible()
      const journal = await holdRoute(page, /\/loginom\.package-copy\/status(?:\?|$)/)

      try {
        await page.evaluate(() => window.dispatchEvent(new Event("focus")))
        await journal.arrived
        await page.keyboard.press("Escape")
        await expect(dialog).toHaveCount(0)
        const active = await card.evaluate((element) => element === document.activeElement ? null : document.activeElement?.tagName)

        expect.soft(active).toBeNull()
        expect.soft(await focusedAXNode(page)).toEqual({ role: "region", name: "Изменения пакета" })

        journal.release()
        await expect(restore).toBeEnabled()
        await expect(restore).toBeFocused()
        expect(await focusedAXNode(page)).toEqual({ role: "button", name: "Вернуть прежнюю версию" })
        expect(calls.map(({ method }) => method)).toEqual(["replace-original"])
        await page.screenshot({ path: testInfo.outputPath("restore-journal-opener-focus.png"), animations: "disabled" })
      } finally {
        journal.release()
      }
    })
  }
}

for (const newTimeline of [false, true]) {
  for (const width of [1440, 390]) {
    const viewport = `${newTimeline ? "new" : "original"} timeline at ${width}px`

    test(`focus after actions: stays on the card when discard removes the focused schema in the ${viewport}`, async ({ page }) => {
      const { card } = await setupPackageChanges(page, { width, newTimeline, review: "changes" })
      const discard = card.getByRole("button", { name: "Отменить изменения", exact: true })
      const schema = card.getByRole("button", { name: "Посмотреть на схеме", exact: true })
      await expect(discard).toBeEnabled()
      const reply = await holdRoute(page, /\/loginom\.package-copy\/discard(?:\?|$)/)

      try {
        await discard.press("Enter")
        await reply.arrived
        await page.keyboard.press("Tab")
        await expect(schema).toBeFocused()

        reply.release()
        await expect(card.getByRole("status")).toHaveText("Изменения отменены.")
        await expect(schema).toHaveCount(0)
        await expect(card).toBeFocused()
        expect(await focusedAXNode(page)).toEqual({ role: "region", name: "Изменения пакета" })
      } finally {
        reply.release()
      }
    })

    test(`focus after actions: stays on the card when another tab discards focused details in the ${viewport}`, async ({ page }) => {
      const state = packageChangesState()
      const options = { width, newTimeline, review: "changes", state } as const
      const { card } = await setupPackageChanges(page, options)
      const details = card.getByRole("button", { name: /^Изменённые узлы/ })
      const otherTab = await page.context().newPage()

      try {
        const other = await setupPackageChanges(otherTab, options)
        await details.focus()
        await expect(details).toBeFocused()
        await other.card.getByRole("button", { name: "Отменить изменения", exact: true }).press("Enter")
        await expect(other.card.getByRole("status")).toHaveText("Изменения отменены.")

        await page.evaluate(() => window.dispatchEvent(new Event("focus")))
        await expect(card.getByRole("status")).toHaveText("Изменения отменены.")
        await expect(details).toHaveCount(0)
        await expect(card).toBeFocused()
        expect(await focusedAXNode(page)).toEqual({ role: "region", name: "Изменения пакета" })
      } finally {
        await otherTab.close()
      }
    })

    test(`focus after actions: stays on the comparison card when execution hides Open in the ${viewport}`, async ({ page }) => {
      const { card, timeline } = await setupPackageChanges(page, { width, newTimeline, review: "changes" })
      await expect(card).toHaveAttribute("aria-busy", "false")
      await card.getByRole("button", { name: "Посмотреть на схеме", exact: true }).press("Enter")
      const comparison = page.getByRole("main", { name: "Изменения в «Продажи.lgp»" })
      const controls = comparison.getByRole("region", { name: "Изменения пакета", exact: true })
      const open = controls.getByRole("button", { name: "Посмотреть в Loginom", exact: true })
      await expect(open).toBeEnabled()
      await open.focus()
      await expect(open).toBeFocused()

      await timeline.send(status("busy"))
      await expect(open).toHaveCount(0)
      await expect(controls).toBeFocused()
      expect(await focusedAXNode(page)).toEqual({ role: "region", name: "Изменения пакета" })

      await timeline.send(status("idle"))
      await expect(open).toBeEnabled()
      await expect(controls).toBeFocused()
    })

    test(`focus after actions: moves to the timeline when execution removes the focused card in the ${viewport}`, async ({ page }) => {
      const { card, timeline } = await setupPackageChanges(page, { width, newTimeline, review: "changes" })
      const transcript = page.getByRole("region", { name: "Прокручиваемое содержимое", exact: true })
      const schema = card.getByRole("button", { name: "Посмотреть на схеме", exact: true })
      await expect(card).toHaveAttribute("aria-busy", "false")
      await schema.focus()
      await expect(schema).toBeFocused()

      await timeline.send(status("busy"))
      await expect(card).toHaveCount(0)
      await expect(transcript).toBeFocused()
      expect(await focusedAXNode(page)).toEqual({ role: "region", name: "Прокручиваемое содержимое" })

      const prompt = page.getByRole("textbox", { name: "Промпт" })
      await prompt.focus()
      await page.keyboard.type("Сохранить фокус")
      await timeline.send(status("idle"))
      await expect(schema).toBeVisible()
      await expect(prompt).toBeFocused()

      await timeline.send(status("busy"))
      await expect(card).toHaveCount(0)
      await expect(prompt).toBeFocused()
      await expect(prompt).toHaveText("Сохранить фокус")
    })

    test(`focus after actions: moves to the timeline when late text invalidates confirmation in the ${viewport}`, async ({
      page,
    }, testInfo) => {
      const { card, calls, timeline } = await setupPackageChanges(page, { width, newTimeline, openReply: "new-text" })
      const replace = card.getByRole("button", { name: "Заменить исходный…" })
      const transcript = page.getByRole("region", { name: "Прокручиваемое содержимое" })
      await expect(replace).toBeEnabled()
      await replace.press("Enter")
      const dialog = page.getByRole("dialog", { name: "Заменить исходный пакет?" })
      await expect(dialog).toBeVisible()

      await timeline.send(partUpdated(textPart(finalPartID, "Сценарий продаж обновлён.", finalMessageID)))
      await expect(dialog).toHaveCount(0)
      await expect(replace).toBeEnabled()
      await expect(transcript).toBeFocused()
      expect(await focusedAXNode(page)).toEqual({ role: "region", name: "Прокручиваемое содержимое" })
      expect(calls).toEqual([])
      await page.screenshot({ path: testInfo.outputPath("late-reply-timeline-focus.png"), animations: "disabled" })
    })
  }
}

/** What a person reads when a saved copy has no «было → стало»: the reason and, if there is one, what to do. */
const copyGaps = {
  ru: {
    original_changed: "Не могу показать «было → стало»: исходный пакет изменился после создания копии. Откройте копию в Loginom и проверьте правки.",
    original_missing: "Не могу показать «было → стало»: исходного пакета больше нет на прежнем месте. Откройте копию в Loginom и проверьте правки.",
    copy_missing: "Не могу показать «было → стало»: файла копии больше нет на прежнем месте. Посмотрите в Loginom, не переместили ли его.",
    copy_unsaved: "Не могу показать «было → стало»: Loginom считает копию несохранённой. Попросите агента сохранить её ещё раз.",
    copy_not_open: "Не могу показать «было → стало»: после сохранения копия не была открыта у агента. Откройте её в Loginom и проверьте правки.",
    too_large: "Не могу показать «было → стало»: файл больше 2 МБ. Откройте копию в Loginom и проверьте правки.",
    busy: "Не могу показать «было → стало»: копия была занята другим действием. Откройте её в Loginom и проверьте правки.",
    closed: "Не могу показать «было → стало»: с этой копией работа закончена. Её отменили, ею заменили исходный пакет или агент перешёл к новой копии.",
    other_connection: "Не могу показать «было → стало»: в этом разговоре нет записи о копии. Так бывает в ответвлении разговора и под другим пользователем Loginom. Откройте копию в Loginom и проверьте правки.",
    unreadable: "Не могу показать «было → стало»: сравнить копию с исходным пакетом не получилось. Откройте её в Loginom и проверьте правки.",
    failed: "Не могу показать «было → стало»: сравнить копию с исходным пакетом не получилось. Откройте её в Loginom и проверьте правки.",
    deferred: "Не могу показать «было → стало»: сравнение не закончилось. Сравните ещё раз.",
    unchanged: "Сравнение не нашло правок в узлах, связях и настройках сценария. Подключения не сравниваются.",
    unrecorded: "Сравнения нет, причина не записана. Откройте копию в Loginom и проверьте правки.",
  },
  en: {
    original_changed: "Can't show before → after: the original package changed after the copy was made. Open the copy in Loginom and check the edits.",
    original_missing: "Can't show before → after: the original package is no longer where it was. Open the copy in Loginom and check the edits.",
    copy_missing: "Can't show before → after: the copy's file is no longer where it was. Look in Loginom whether it was moved.",
    copy_unsaved: "Can't show before → after: Loginom calls the copy unsaved. Ask the agent to save it again.",
    copy_not_open: "Can't show before → after: the agent did not have the copy open after saving it. Open it in Loginom and check the edits.",
    too_large: "Can't show before → after: the file is larger than 2 MB. Open the copy in Loginom and check the edits.",
    busy: "Can't show before → after: the copy was busy with another action. Open it in Loginom and check the edits.",
    closed: "Can't show before → after: the work on this copy is over. It was discarded, it replaced the original package, or the agent moved on to a new copy.",
    other_connection: "Can't show before → after: this conversation has no record of the copy. That happens in a fork of the conversation and under another Loginom user. Open the copy in Loginom and check the edits.",
    unreadable: "Can't show before → after: the copy could not be compared with the original package. Open it in Loginom and check the edits.",
    failed: "Can't show before → after: the copy could not be compared with the original package. Open it in Loginom and check the edits.",
    deferred: "Can't show before → after: the comparison did not finish. Compare again.",
    unchanged: "The comparison found no edits in the nodes, links and settings of the scenario. Connections are not compared.",
    unrecorded: "There is no comparison, and the reason was not recorded. Open the copy in Loginom and check the edits.",
  },
}

function savedOutcome(reason: string) {
  if (reason === "deferred") return { loginomCopyReviewDeferred: true }

  if (reason === "unchanged") return { loginomPackageUnchanged: true }

  return reason === "unrecorded" ? {} : { loginomCopyReviewSkipped: reason }
}

const again = "Сравнить ещё раз"

const comparing = "Сравниваю копию с исходным пакетом. Это может занять несколько минут."

const unsavedLeft = "Loginom считал копию несохранённой. Если в ней остались новые правки, здесь их нет. Попросите агента сохранить её ещё раз."

const gapLine = /«было → стало»|before → after|^Сравнения нет|^There is no comparison|Подключения не сравниваются|Connections are not/

for (const locale of ["ru", "en"] as const) {
  test(`every reason why a saved copy has no comparison is told in words (${locale})`, async ({ page }, testInfo) => {
    const lines = Object.entries(copyGaps[locale])

    await setupCopyTurns(page, {
      locale,
      // Tall enough for the timeline to render every turn at once.
      height: 5_000,
      turns: Object.fromEntries(lines.map(([reason]) => {
        const path = `/analyst/${reason} — правка агента.lgp`

        return [reason, [copyPrepared(reason, path), packageSaved(reason, savedOutcome(reason), path)]]
      })),
    })

    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 5_000 })
      const shown = page.getByRole("status").filter({ hasText: gapLine })
      await expect(shown).toHaveText(lines.map(([, text]) => text))

      // Whole on the screen, and clear of the answer's own buttons.
      expect(await shown.evaluateAll((items) => {
        const buttons = Array.from(document.querySelectorAll("button"), (button) => button.getBoundingClientRect())

        return items.filter((item) => {
          const { left, right, top, bottom } = item.getBoundingClientRect()

          return item.scrollWidth > item.clientWidth || left < 0 || right > document.documentElement.clientWidth ||
            buttons.some((box) => box.width > 0 && box.right > left && box.left < right && box.bottom > top && box.top < bottom)
        }).length
      })).toBe(0)
      // Comparing again cannot help with the other reasons, and equal files need no second look.
      await expect(page.getByRole("button", { name: locale === "ru" ? "Сравнить ещё раз" : "Compare again" }))
        .toHaveCount(lines.length - ["too_large", "closed", "unchanged"].length)

      for (const [reason, text] of lines) {
        const prompt = await page.getByText(`Правка ${reason}`, { exact: true }).boundingBox()
        // The line together with its button.
        const line = await shown.filter({ hasText: text }).nth(reason === "failed" ? 1 : 0).locator("xpath=..").boundingBox()

        if (!prompt || !line) throw Error("Expected the turn and its line on the page")
        const top = Math.max(0, prompt.y - 24)
        await page.screenshot({
          path: testInfo.outputPath(`${reason}-${width}.png`), animations: "disabled",
          clip: { x: 0, y: top, width, height: line.y + line.height + 24 - top },
        })
      }
    }
  })
}

test("a save without a word about the comparison is no missing one when it has its reason", async ({ page }) => {
  await setupCopyTurns(page, {
    height: 2_400,
    turns: {
      autosaved: [copyPrepared("autosaved"), copyAutosaved("autosaved")],
      own: [packageSaved("own", {}, "/analyst/Итоги.lgp")],
      // The line of the last turn proves that the turns above it had their chance.
      lost: [copyPrepared("lost"), packageSaved("lost")],
    },
  })

  for (const turn of ["autosaved", "own", "lost"]) await expect(page.getByText(`Готово: ${turn}.`)).toBeVisible()
  await expect(page.getByRole("status").filter({ hasText: gapLine })).toHaveText([copyGaps.ru.unrecorded])
})

test("after an undone save the card before it stands without a word about a missing comparison", async ({ page }) => {
  const { card } = await setupPackageChanges(page, { review: "changes", prepared: true, laterSave: {}, newTimeline: true })

  await expect(card.getByRole("button", { name: "Сохранить новой версией" })).toBeEnabled()
  await expect(page.getByRole("status").filter({ hasText: gapLine })).toHaveCount(0)
})

test("a long conversation is read back before a missing comparison is named", async ({ page }) => {
  const other = "/analyst/Склад — правка агента.lgp"

  await setupCopyTurns(page, {
    height: 2_400,
    earlier: {
      before: [copyPrepared("before"), packageSaved("before", { loginomPackageUnchanged: true })],
      made: [copyPrepared("made", other)],
    },
    turns: {
      kept: [copyPrepared("kept"), packageSaved("kept")],
      // Only its name looks like a copy.
      own: [packageSaved("own", {}, "/analyst/Склад — правка агента 2.lgp")],
      lost: [packageSaved("lost", {}, other)],
    },
  })

  // All of them wait for the same history: the line of the last one proves that the others had their answer.
  await expect(page.getByText("Готово: kept.")).toBeVisible()
  await expect(page.getByText("Готово: before.")).toHaveCount(0)
  await expect(page.getByRole("status").filter({ hasText: gapLine })).toHaveText([copyGaps.ru.unrecorded])
  const lost = await page.getByText("Правка lost", { exact: true }).boundingBox()
  const line = await page.getByText(copyGaps.ru.unrecorded, { exact: true }).boundingBox()
  expect(line!.y).toBeGreaterThan(lost!.y)
})

for (const width of [1440, 390]) {
  test(`a later save that was not compared puts its reason above the package card at ${width}px`, async ({ page }, testInfo) => {
    const state = packageChangesState()

    const { card } = await setupPackageChanges(page, {
      width, state, review: "changes", laterSave: { loginomCopyReviewSkipped: "original_changed" }, newTimeline: true,
    })

    const reason = page.getByText("Последнее сохранение копии сравнить не удалось. Ниже показано прежнее сравнение.", { exact: true })
    await expect(reason).toBeVisible()
    const publish = card.getByRole("button", { name: "Сохранить новой версией" })
    const replace = card.getByRole("button", { name: "Заменить исходный…" })
    // What cannot be done and why is told once, beside the buttons: the runtime refuses all three.
    await expect(card.getByRole("note")).toHaveText(otherOriginal.original_changed)
    await expect(publish).toBeDisabled()
    await expect(replace).toBeDisabled()
    await expect(card.getByRole("button", { name: "Отменить изменения" })).toBeDisabled()
    await expect(page.getByText(/исходный пакет изменился/i)).toHaveCount(1)
    const [above, below] = [await reason.boundingBox(), await card.boundingBox()]
    expect(above!.y + above!.height).toBeLessThanOrEqual(below!.y)
    await card.scrollIntoViewIfNeeded()
    await page.screenshot({ path: testInfo.outputPath(`reason-over-card-${width}.png`), animations: "disabled" })

    state.outcome = { kind: "stale" }
    await page.evaluate(() => window.dispatchEvent(new Event("focus")))
    await expect(card.getByRole("status")).toHaveText(
      "Карточка относится к прежнему состоянию пакета. Для действий нужна актуальная карточка сравнения.",
    )
    await expect(publish).toBeHidden()
    await expect(replace).toBeHidden()
  })
}

/** Why nothing can be done with a copy of another original, and what the agent still can: the runtime allows that alone. */
const otherOriginal = {
  original_changed: "Исходный пакет изменился после создания копии, поэтому сохранить, заменить исходный или отменить изменения отсюда нельзя. Попросите агента сохранить копию под новым именем.",
  original_missing: "Исходного пакета больше нет на прежнем месте, поэтому сохранить, заменить исходный или отменить изменения отсюда нельзя. Попросите агента сохранить копию под новым именем.",
}

const earlierBelow = /Ниже показано прежнее сравнение/

test("nothing is called earlier once the card has compared the saved copy itself", async ({ page }) => {
  const { onRpc, revisions } = connectedCopy(savedSince)
  const { card, revision } = await setupPackageChanges(page, { newTimeline: true, review: "changes", laterSave: { loginomCopyReviewDeferred: true }, onRpc })

  await expect(card.getByText(/^Копию сохранили после проверки агента/)).toBeVisible()
  await expect(page.getByText(earlierBelow)).toHaveCount(0)
  await expect(page.getByText(/Не могу показать «было → стало»/)).toHaveCount(0)
  await expect(page.getByRole("button", { name: again })).toHaveCount(0)

  // The journal knows the card by the revision of its own comparison, on the diagram too.
  await card.getByRole("button", { name: "Посмотреть на схеме" }).click()
  await expect(page.getByRole("region", { name: "Схема пакета с изменениями" })).toBeVisible()
  await expect(card.getByRole("button", { name: "Сохранить новой версией" })).toBeEnabled()
  expect(new Set(revisions)).toEqual(new Set([revision]))
})

test("a save that changed nothing leaves the comparison before it the present one", async ({ page }) => {
  const { onRpc, revisions } = connectedCopy(() => undefined)
  const { card } = await setupPackageChanges(page, { newTimeline: true, review: "changes", laterSave: { loginomCopyReviewDeferred: true }, onRpc })

  await expect(card.getByRole("button", { name: "Сохранить новой версией" })).toBeEnabled()
  expect(revisions.length).toBeGreaterThan(1)
  await expect(page.getByText(earlierBelow)).toHaveCount(0)
  await expect(page.getByText(/Не могу показать «было → стало»/)).toHaveCount(0)
})

test("the unsaved changes of a copy stay named over a card that compared its file itself", async ({ page }) => {
  const { onRpc } = connectedCopy(savedSince)
  const { card } = await setupPackageChanges(page, { newTimeline: true, review: "changes", laterSave: { loginomCopyReviewSkipped: "copy_unsaved" }, onRpc })

  await expect(card.getByText(/^Копию сохранили после проверки агента/)).toBeVisible()
  await expect(page.getByText(unsavedLeft, { exact: true })).toBeVisible()
  await expect(page.getByText(earlierBelow)).toHaveCount(0)
  await expect(page.getByRole("button", { name: again })).toBeEnabled()
})

for (const reason of ["original_changed", "original_missing"] as const)
  for (const files of ["the same", "unavailable"])
    test(`an original that is another one is told once, and takes the actions away: ${reason}, files ${files}`, async ({ page }) => {
      const { onRpc, revisions } = connectedCopy(() => files === "unavailable" ? { kind: files } : undefined)
      const { card } = await setupPackageChanges(page, { newTimeline: true, review: "changes", laterSave: { loginomCopyReviewSkipped: reason }, onRpc })

      const offers = async () => {
        await expect(card.getByRole("note")).toHaveText(otherOriginal[reason])

        for (const name of ["Сохранить новой версией", "Заменить исходный…", "Отменить изменения"])
          await expect(card.getByRole("button", { name })).toBeDisabled()
      }

      await expect.poll(() => revisions.length).toBeGreaterThan(1)
      await offers()
      await expect(page.getByText(earlierBelow)).toHaveCount(1)
      await expect(page.getByText(/исходн(ый пакет изменился|ого пакета больше нет)/i)).toHaveCount(1)
      await expect(card.getByText(/Не удалось проверить сохранённую копию/)).toHaveCount(0)
      await expect(page.getByRole("button", { name: again })).toBeEnabled()

      // The line stays in the conversation, and the diagram has the same buttons.
      await card.getByRole("button", { name: "Посмотреть на схеме" }).click()
      await expect(page.getByRole("region", { name: "Схема пакета с изменениями" })).toBeVisible()
      await offers()
    })

test("a version saved before the original changed can still be taken back", async ({ page }) => {
  const state = packageChangesState()
  state.outcome = { kind: "saved", path: "/analyst/Продажи — v2.lgp", name: "Продажи — v2.lgp", fingerprint: "a".repeat(64), recordID: "1".padStart(64, "0") }

  const { card } = await setupPackageChanges(page, {
    newTimeline: true, state, review: "changes", laterSave: { loginomCopyReviewSkipped: "original_changed" },
  })

  await expect(card.getByRole("note")).toHaveText("Исходный пакет уже не тот, с которого сделана копия, поэтому заменить его отсюда нельзя.")
  await expect(card.getByRole("button", { name: "Заменить исходный…" })).toBeDisabled()
  await expect(card.getByRole("button", { name: "Отменить сохранение" })).toBeEnabled()
})

test("no actions of the earlier card come back while the copy is compared once more", async ({ page }) => {
  const second = Promise.withResolvers<void>()
  let asked = 0

  const { card } = await setupPackageChanges(page, {
    newTimeline: true, review: "changes", laterSave: { loginomCopyReviewSkipped: "copy_not_open" },
    onRpc: connectedCopy(() => ({ kind: "unavailable" })).onRpc,
    async compare() {
      if (asked++) await second.promise

      return comparedAgain({ viewOnly: true })
    },
  })

  const actions = card.getByRole("button", { name: /^(Сохранить новой версией|Заменить исходный…|Отменить изменения)$/ })
  await expect(actions).toHaveCount(3)
  const button = page.getByRole("button", { name: again })
  await button.click()
  await expect(actions).toHaveCount(0)
  await button.click()
  await expect(page.getByRole("status").filter({ hasText: comparing })).toBeVisible()
  await expect(card).toHaveCount(1)
  await expect(actions).toHaveCount(0)
  second.resolve()
  await expect(page.getByRole("status").filter({ hasText: "Это сравнение только для просмотра" })).toBeVisible()
  await expect(actions).toHaveCount(0)
})

for (const [found, words] of [
  ["cannot be compared", "Действие не выполнено: не удалось сверить копию с исходным пакетом. Возможно, исходный пакет изменился: проверьте его в Loginom."],
  ["were saved again", "Действие не выполнено: копию сохранили ещё раз, и сравнение обновилось. Проверьте изменения и повторите."],
] as const)
  test(`a confirmed replacement that is given up says so: the files ${found}`, async ({ page }) => {
    let review: JsonValue | undefined
    const { onRpc } = connectedCopy(() => review)
    const { card, calls } = await setupPackageChanges(page, { newTimeline: true, review: "changes", onRpc })
    await card.getByRole("button", { name: "Заменить исходный…" }).click()
    review = found === "were saved again" ? savedSince() : { kind: "unavailable" }
    await page.getByRole("dialog").getByRole("button", { name: "Заменить", exact: true }).click()
    await expect(card.getByRole("alert")).toHaveText(words)
    await expect(card.getByRole("button", { name: "Заменить исходный…" })).toBeEnabled()
    expect(calls).toEqual([])
  })

test("a later save that made the copy the same as the package takes the card away", async ({ page }) => {
  const { card } = await setupPackageChanges(page, { review: "changes", laterSave: { loginomPackageUnchanged: true }, newTimeline: true })

  await expect(page.getByRole("status").filter({ hasText: gapLine })).toHaveText([copyGaps.ru.unchanged])
  await expect(card).toHaveCount(0)
})


for (const width of [1440, 390]) {
  test(`comparing a copy again puts its working card in place of the reason at ${width}px`, async ({ page }, testInfo) => {
    const answer = Promise.withResolvers<void>()

    const { card, calls, copy, revision, sessionID } = await setupPackageChanges(page, {
      width, newTimeline: true, lostSave: { loginomCopyReviewSkipped: "unreadable" }, onRpc: loginomSettingsFixture().onRpc,
      async compare() {
        await answer.promise

        return comparedAgain()
      },
    })

    const line = page.getByRole("status").filter({ hasText: gapLine })
    const button = page.getByRole("button", { name: again })
    await expect(line).toHaveText([copyGaps.ru.unreadable])
    await expect(button).toBeEnabled()
    await page.screenshot({ path: testInfo.outputPath(`again-reason-${width}.png`), animations: "disabled" })

    await button.press("Enter")
    await expect(page.getByRole("status").filter({ hasText: comparing })).toBeVisible()
    await expect(button).toBeDisabled()
    await expect(button).toBeFocused()
    await page.keyboard.press("Enter")
    await button.dblclick({ force: true })
    await expect(line).toHaveCount(0)
    await page.screenshot({ path: testInfo.outputPath(`again-comparing-${width}.png`), animations: "disabled" })
    answer.resolve()

    const save = card.getByRole("button", { name: "Сохранить новой версией" })
    await expect(save).toBeEnabled()
    await expect(card.getByRole("button", { name: "Заменить исходный…" })).toBeEnabled()
    await expect(card.getByRole("button", { name: "Отменить изменения" })).toBeEnabled()
    await expect(button).toHaveCount(0)
    await expect(page.getByText(comparing)).toHaveCount(0)
    await expect(page.getByRole("region", { name: "Прокручиваемое содержимое", exact: true })).toBeFocused()
    expect(calls).toEqual([{ method: "compare", input: { sessionID, copyPath: copy } }])
    await page.screenshot({ path: testInfo.outputPath(`again-card-${width}.png`), animations: "disabled" })

    await save.click()
    await expect(card.getByText(/^Сохранено новой версией/)).toBeVisible()
    expect(calls.at(-1)).toEqual({ method: "save-version", input: { sessionID, revision } })
  })
}

for (const width of [1440, 390]) {
  test(`a comparison with a changed original can only be looked at, at ${width}px`, async ({ page }, testInfo) => {
    const { card } = await setupPackageChanges(page, {
      // The journal of the fixture calls every copy a draft: the card must not go by it.
      width, newTimeline: true, review: "changes", laterSave: { loginomCopyReviewSkipped: "original_changed" },
      onRpc: loginomSettingsFixture().onRpc, compare: () => comparedAgain({ viewOnly: true, originalChanged: true }),
    })

    await page.getByRole("button", { name: again }).click()

    const warning = page.getByRole("status").filter({ hasText:
      "Среди отличий есть и правки, сделанные в исходном пакете после создания копии. Это сравнение только для просмотра: сохранить, заменить исходный или отменить изменения отсюда нельзя. Попросите агента сохранить копию под новым именем." })

    await expect(warning).toBeVisible()
    // The card before it is about files that are no longer there.
    await expect(card).toHaveCount(1)
    await expect(card).toHaveAttribute("aria-busy", "false")
    const actions = page.getByRole("button", { name: /^(Сохранить новой версией|Заменить исходный…|Отменить изменения)$/ })
    await expect(actions).toHaveCount(0)
    await card.scrollIntoViewIfNeeded()
    await page.screenshot({ path: testInfo.outputPath(`again-view-only-${width}.png`), animations: "disabled" })

    await card.getByRole("button", { name: /^Изменённые узлы/ }).click()
    await expect(card.getByRole("list", { name: "Изменённые узлы" }).getByRole("listitem").first()).toBeVisible()
    await card.getByRole("button", { name: "Посмотреть на схеме" }).click()
    await expect(page.getByRole("region", { name: "Схема пакета с изменениями" })).toBeVisible()
    await expect(page.getByRole("button", { name: "Посмотреть в Loginom" })).toBeVisible()
    await expect(actions).toHaveCount(0)

    // The comparison outlives the diagram, though nothing of it is in the conversation.
    await page.getByRole("button", { name: "Вернуться к разговору" }).click()
    await expect(warning).toBeVisible()
    await expect(card).toBeVisible()
    await expect(actions).toHaveCount(0)
  })
}

test("files that the runtime has not compared yet can only be looked at, until the agent opens the copy", async ({ page }) => {
  const answers = [comparedAgain({ viewOnly: true }), comparedAgain()]

  const { card } = await setupPackageChanges(page, {
    newTimeline: true, lostSave: { loginomCopyReviewDeferred: true }, onRpc: loginomSettingsFixture().onRpc, compare: () => answers.shift(),
  })

  const button = page.getByRole("button", { name: again })
  await button.click()
  await expect(page.getByRole("status").filter({ hasText: "Это сравнение только для просмотра" })).toHaveText(
    "Это сравнение только для просмотра: сохранить, заменить исходный или отменить изменения отсюда нельзя. Попросите агента открыть копию и сохранить её: сравнение будет под его ответом. Если сохранять окажется нечего, сравните ещё раз.",
  )
  await expect(card).toHaveAttribute("aria-busy", "false")
  await expect(card.getByRole("button", { name: /^(Сохранить новой версией|Заменить исходный…|Отменить изменения)$/ })).toHaveCount(0)
  await expect(card.getByRole("button", { name: "Посмотреть на схеме" })).toBeEnabled()

  await button.click()
  await expect(card.getByRole("button", { name: "Сохранить новой версией" })).toBeEnabled()
  await expect(button).toHaveCount(0)
})

test("a copy saved again after its comparison keeps its actions when it is compared again", async ({ page }) => {
  // The card could not read the files by itself, and the service then could.
  let files: ReturnType<typeof savedSince> | { kind: "unavailable" } = { kind: "unavailable" }
  const { onRpc, revisions } = connectedCopy(() => files)

  const { card, calls, revision, filesSince, sessionID } = await setupPackageChanges(page, {
    newTimeline: true, review: "changes", laterSave: { loginomCopyReviewDeferred: true }, onRpc,
    compare() {
      files = savedSince()

      return comparedAgain({ savedSince: true })
    },
  })

  await page.getByRole("button", { name: again }).click()
  const save = card.getByRole("button", { name: "Сохранить новой версией" })
  await expect(page.getByRole("status").filter({ hasText: gapLine })).toHaveCount(0)
  await expect(save).toBeEnabled()
  await expect(card.getByRole("button", { name: "Заменить исходный…" })).toBeEnabled()

  // The journal knows the card by the first revision; the second one binds the files that the person sees.
  await card.getByRole("button", { name: "Посмотреть на схеме" }).click()
  await expect(page.getByRole("region", { name: "Схема пакета с изменениями" })).toBeVisible()
  await expect(save).toBeEnabled()
  expect(new Set(revisions)).toEqual(new Set([revision]))
  await save.click()
  await expect(card.getByRole("status")).toHaveAttribute("title", "/analyst/Продажи — v2.lgp")
  expect(calls.at(-1)).toEqual({ method: "save-version", input: { sessionID, revision, fingerprint: filesSince } })
})

for (const [unsaved, words] of [
  [true, "Loginom считает копию несохранённой, поэтому действия с ней пока недоступны. Если в ней есть новые правки, здесь их нет. Попросите агента сохранить её: сравнение будет под его ответом."],
  [undefined, unsavedLeft],
  [false, undefined],
] as const)
  test(`unsaved changes of the copy are not lost by comparing it again: ${unsaved ?? "not known"}`, async ({ page }, testInfo) => {
    const { card } = await setupPackageChanges(page, {
      newTimeline: true, lostSave: { loginomCopyReviewSkipped: "copy_unsaved" }, onRpc: loginomSettingsFixture().onRpc,
      compare: () => comparedAgain({ ...(unsaved !== undefined && { unsaved }) }),
    })

    await page.getByRole("button", { name: again }).click()
    await expect(card.getByRole("button", { name: "Посмотреть на схеме" })).toBeEnabled()
    await expect(page.getByRole("status").filter({ hasText: /несохранённой/ })).toHaveText(words ? [words] : [])
    await expect(card.getByRole("button", { name: /^(Сохранить новой версией|Заменить исходный…|Отменить изменения)$/ })).toHaveCount(unsaved ? 0 : 3)
    await expect(page.getByRole("button", { name: again })).toHaveCount(unsaved === false ? 0 : 1)
    await page.screenshot({ path: testInfo.outputPath(`again-unsaved-${unsaved ?? "unknown"}.png`), animations: "disabled" })
  })

test("an old conversation gets the card of its copy, and what else a new comparison says", async ({ page }) => {
  const answers = [
    { output: { kind: "skipped", reason: "other_connection" } },
    { output: { kind: "unchanged" } },
  ]

  const { card, calls, revision, sessionID } = await setupPackageChanges(page, {
    newTimeline: true, lostSave: {}, followed: true, onRpc: loginomSettingsFixture().onRpc,
    compare: () => answers.shift() ?? comparedAgain(),
  })

  const line = page.getByRole("status").filter({ hasText: gapLine })
  const button = page.getByRole("button", { name: again })
  await expect(line).toHaveText([copyGaps.ru.unrecorded])
  await button.click()
  await expect(line).toHaveText([copyGaps.ru.other_connection])
  await button.click()
  await expect(line).toHaveText([copyGaps.ru.unchanged])
  await expect(button).toHaveCount(0)

  // The conversation keeps none of it: opened anew, it offers the comparison again.
  await page.reload()
  await expect(line).toHaveText([copyGaps.ru.unrecorded])
  await button.click()
  const save = card.getByRole("button", { name: "Сохранить новой версией" })
  await expect(save).toBeEnabled()
  await expect(line).toHaveCount(0)

  // The turn is not the last one, but nothing was said since the files were compared.
  await save.click()
  await expect(card.getByText(/^Сохранено новой версией/)).toBeVisible()
  expect(calls.at(-1)).toEqual({ method: "save-version", input: { sessionID, revision } })
})

test("a comparison that failed on the way can be asked for again, and leaving the conversation gives it up", async ({ page }) => {
  const { card, calls, sessionID } = await setupPackageChanges(page, {
    newTimeline: true, lostSave: { loginomCopyReviewDeferred: true }, onRpc: loginomSettingsFixture().onRpc,
    compare: () => calls.length > 1 ? comparedAgain() : new Promise(() => {}),
  })

  await page.route(/\/loginom\.package-copy\/compare/, (route) => route.abort("connectionreset"), { times: 1 })
  const button = page.getByRole("button", { name: again })
  await button.click()
  await expect(page.getByRole("status").filter({ hasText: "Не удалось узнать, чем закончилось сравнение. Проверьте связь и сравните ещё раз." }))
    .toBeVisible()
  await expect(button).toBeEnabled()

  const given = page.waitForEvent("requestfailed", (request) => request.url().includes("/loginom.package-copy/compare"))
  await button.click()
  await expect.poll(() => calls.length).toBe(1)
  await page.getByRole("button", { name: "Каталог", exact: true }).click()
  await given
  await page.goBack()
  await expect(page.getByRole("status").filter({ hasText: gapLine })).toHaveText([copyGaps.ru.deferred])
  await button.click()
  const save = card.getByRole("button", { name: "Сохранить новой версией" })
  await expect(save).toBeEnabled()

  // Another window asked the agent for more: what was compared may no longer be the copy.
  const newer = userMessage([userText("Улучши пакет ещё.", { id: "prt_newer" })], { id: "msg_newer" })
  await page.route((url) => url.pathname === `/api/session/${sessionID}/message`, (route) =>
    route.fulfill({ json: { data: [newer], cursor: {} } }))
  await save.click()
  await expect(card.getByRole("alert")).toHaveText("Карточка больше не соответствует текущему пакету. Пакет не изменён.")
  expect(calls.map(({ method }) => method)).toEqual(["compare", "compare"])
})

test("without a connection to Loginom a copy cannot be compared again", async ({ page }) => {
  await setupPackageChanges(page, { newTimeline: true, lostSave: { loginomCopyReviewSkipped: "busy" } })

  await expect(page.getByRole("status").filter({ hasText: gapLine })).toHaveText([copyGaps.ru.busy])
  await expect(page.getByRole("button", { name: again })).toBeDisabled()
})

test("a refused action can be tried again once the person comes back to the conversation", async ({ page }) => {
  const options = { newTimeline: true, review: "changes" as const, changed: true, onRpc: loginomSettingsFixture().onRpc }
  const { card, calls } = await setupPackageChanges(page, options)
  const replace = card.getByRole("button", { name: "Заменить исходный…" })
  const confirm = page.getByRole("dialog").getByRole("button", { name: "Заменить", exact: true })
  await replace.click()
  await confirm.click()
  await expect(card.getByRole("alert")).toHaveText("Карточка больше не соответствует текущему пакету. Пакет не изменён.")
  await expect(replace).toBeDisabled()

  await page.getByRole("button", { name: "Каталог", exact: true }).click()
  await expect(card).toHaveCount(0)
  // What the refusal was about is over by then.
  options.changed = false
  await page.goBack()
  await expect(replace).toBeEnabled()
  await expect(card.getByRole("alert")).toHaveCount(0)
  await replace.click()
  await confirm.click()
  await expect(card.getByText(/^Исходный пакет заменён/)).toBeVisible()
  expect(calls.map(({ method }) => method)).toEqual(["replace-original", "replace-original"])
})

test("shows settings and connections published by a confirmed package save", async ({ page }, testInfo) => {
  const { card } = await setupPackageChanges(page, { review: "changes" })
  await page.setViewportSize({ width: 1280, height: 1080 })
  const disclosure = card.getByRole("button", { name: /^Изменённые узлы/ })
  await expect(card.getByRole("button", { name: "Сохранить новой версией" })).toBeVisible()
  await expect(card.getByRole("list", { name: "Изменённые узлы" })).toBeHidden()
  await disclosure.click()
  const nodes = card.getByRole("list", { name: "Изменённые узлы" })
  await expect(nodes.getByRole("listitem")).toHaveCount(5)

  const importer = nodes.getByRole("listitem").filter({ has: page.getByText("Импорт продаж", { exact: true }) })
  await expect(importer.getByText("изменены настройки")).toBeVisible()
  await importer.getByText("Настройки и связи", { exact: true }).click()
  const settings = importer.getByRole("table", { name: "Настройки и связи" })
  await expect(settings.getByRole("columnheader")).toHaveText(["Настройка или порт", "Было", "Стало"])
  await expect(settings.getByRole("row", { name: /^Разделитель столбцов / }).getByRole("cell")).toHaveText(
    ["точка с запятой (;)", "запятая (,)"],
    { useInnerText: true },
  )
  const file = settings.getByRole("row", { name: /^Имя файла\/URL / }).getByRole("cell")
  await expect(file).toHaveText("продажи.csv|https://example.test/sales.csv · не менялось")
  await expect(file).toHaveAttribute("colspan", "2")
  await importer.getByText("Настройки и связи", { exact: true }).click()

  const added = nodes.getByRole("listitem").filter({ has: page.getByText("Проверка пустых значений", { exact: true }) })
  await added.getByText("Настройки и связи", { exact: true }).click()
  await expect(added.getByText("Узел Loginom — Фильтр строк", { exact: true })).toBeVisible()
  await expect(added.getByRole("row", { name: /^Условие / }).getByRole("cell")).toHaveText(["—", "Цена не пустое"], {
    useInnerText: true,
  })
  await expect(added.getByRole("row", { name: /^Выход «Не соответствуют условию» / }).getByRole("cell")).toHaveText(
    ["—", "не подключён"],
    { useInnerText: true },
  )
  await added.getByText("Настройки и связи", { exact: true }).click()

  const removed = nodes.getByRole("listitem").filter({ has: page.getByText("Промежуточная выгрузка", { exact: true }) })
  await removed.getByText("Настройки и связи", { exact: true }).click()
  await expect(removed.getByRole("row", { name: /^Имя / }).getByRole("cell")).toHaveText(
    ["Промежуточная выгрузка", "—"],
    { useInnerText: true },
  )
  await removed.getByText("Настройки и связи", { exact: true }).click()

  const revenue = nodes.getByRole("listitem").filter({ has: page.getByText("Выручка по регионам", { exact: true }) })
  await expect(revenue.getByText("Изменён", { exact: true })).toBeVisible()
  await expect(revenue.getByText("изменены связи")).toBeVisible()
  await revenue.getByText("Настройки и связи", { exact: true }).click()
  await expect(revenue.getByRole("row", { name: /^Показатели / }).getByRole("cell")).toHaveText(
    "Выручка — сумма · не менялось",
  )
  await expect(revenue.getByRole("row", { name: /^Вход «Входной источник данных» / }).getByRole("cell")).toHaveText(
    ["← «Фильтр по дате»", "← «Проверка пустых значений»"],
    { useInnerText: true },
  )
  await importer.getByText("Настройки и связи", { exact: true }).click()
  await card.scrollIntoViewIfNeeded()
  await page.screenshot({ path: testInfo.outputPath("settings-and-connections-1280.png"), animations: "disabled" })
})

test("stacks a setting name over its labelled values on a narrow screen", async ({ page }, testInfo) => {
  const { card } = await setupPackageChanges(page, { review: "changes", width: 390 })
  await page.setViewportSize({ width: 390, height: 1080 })
  await card.getByRole("button", { name: /^Изменённые узлы/ }).click()
  const node = card.getByRole("listitem").filter({ has: page.getByText("Выручка по регионам", { exact: true }) })
  await node.getByText("Настройки и связи", { exact: true }).click()
  const row = node.getByRole("row", { name: /^Вход «Входной источник данных» / })
  await expect(row.getByText("Было:", { exact: true })).toBeVisible()
  await expect(row.getByText("Стало:", { exact: true })).toBeVisible()
  expect(
    await row.evaluate((element) => {
      const boxes = Array.from(element.children, (cell) => cell.getBoundingClientRect())
      const [label, before, after] = boxes

      return (
        !!label &&
        !!before &&
        !!after &&
        label.bottom <= before.top &&
        label.bottom <= after.top &&
        label.width > before.width &&
        label.width > after.width &&
        after.right <= window.innerWidth
      )
    }),
  ).toBe(true)
  await card.scrollIntoViewIfNeeded()
  await page.screenshot({ path: testInfo.outputPath("settings-and-connections-390.png"), animations: "disabled" })
})

test("keeps the only changed setting in a large package and replaces from the version shown", async ({ page }) => {
  const connection = loginomSettingsFixture()
  const viewerCalls: unknown[] = []

  const { card, calls, sessionID, revision, version, savedFingerprint, savedRecordID } = await setupPackageChanges(page, {
    review: "setting",
    onRpc(request) {
      if (request.rpcID !== "loginom.window" || request.method !== "openPackage") return connection.onRpc?.(request)
      viewerCalls.push(request.body)

      return { output: "opened" }
    },
  })

  await expect(card.getByRole("list", { name: "Итоги изменений" }).getByRole("listitem")).toHaveText([
    "~1 изменено",
  ])
  await card.getByRole("button", { name: /^Изменённые узлы/ }).click()
  await card.getByText("Настройки и связи", { exact: true }).click()
  await expect(card.getByRole("row", { name: /^Разделитель столбцов / }).getByRole("cell")).toHaveText(
    ["точка с запятой (;)", "запятая (,)"],
    { useInnerText: true },
  )
  await card.getByRole("button", { name: "Сохранить новой версией" }).click()
  await expect(card.getByRole("status")).toHaveText("Сохранено новой версией: Продажи — v2")
  await card.getByRole("button", { name: "Открыть", exact: true }).click()
  await card.getByRole("button", { name: "Посмотреть в Loginom" }).click()
  await expect.poll(() => viewerCalls).toEqual([{ input: { path: version, generation: 4 } }])
  await card.getByRole("button", { name: "Заменить исходный…" }).click()
  await page
    .getByRole("dialog", { name: "Заменить исходный пакет?" })
    .getByRole("button", { name: "Заменить", exact: true })
    .click()
  await expect(card.getByRole("status")).toContainText("Исходный пакет заменён.")
  expect(calls).toEqual([
    { method: "save-version", input: { sessionID, revision } },
    { method: "open", input: { sessionID, path: version } },
    {
      method: "replace-original",
      input: { sessionID, sourcePath: version, fingerprint: savedFingerprint, recordID: savedRecordID, confirmed: true },
    },
  ])
})

test("shows a change to the hidden part of the import URL without displaying it", async ({ page }) => {
  const { card } = await setupPackageChanges(page, { review: "hidden" })
  await card.getByRole("button", { name: /^Изменённые узлы/ }).click()
  await card.getByText("Настройки и связи", { exact: true }).click()
  await expect(card.getByRole("row", { name: /^Имя файла\/URL / }).getByRole("cell")).toHaveText(
    [
      "продажи.csv|https://example.test/sales.csv",
      "продажи.csv|https://example.test/sales.csv · скрытая часть изменена",
    ],
    { useInnerText: true },
  )
  await expect(card).not.toContainText(/stub(?:Query|Changed|Fragment)/)
})

for (const width of [1280, 390]) {
  test(`compares the separator after 320 other edits (${width}px)`, async ({ page }, testInfo) => {
    const { card } = await setupPackageChanges(page, { review: "large-setting", width })
    await card.getByRole("button", { name: "Изменённые узлы (321)", exact: true }).click()
    const imported = card.getByRole("listitem").filter({ has: page.getByText("Импорт продаж", { exact: true }) })
    await imported.getByText("Настройки и связи", { exact: true }).click()
    const row = imported.getByRole("row", { name: /^Разделитель столбцов / })
    await expect(row.getByRole("cell")).toHaveText(
      width === 390 ? ["Было: точка с запятой (;)", "Стало: запятая (,)"] : ["точка с запятой (;)", "запятая (,)"],
      { useInnerText: true },
    )
    await row.scrollIntoViewIfNeeded()
    await page.screenshot({ path: testInfo.outputPath(`large-separator-${width}.png`), animations: "disabled" })
  })
}

test("explains when a changed setting itself exceeds the snapshot budget", async ({ page }) => {
  const { card } = await setupPackageChanges(page, { review: "oversize-setting" })
  await card.getByRole("button", { name: "Изменённые узлы (1)", exact: true }).click()
  await card.getByText("Настройки и связи", { exact: true }).click()
  await expect(card.getByText("Настройки этого узла здесь не показаны.", { exact: true })).toBeVisible()
  await expect(card.getByRole("table", { name: "Настройки и связи" })).toHaveCount(0)
})

for (const { review, width } of [
  { review: "replaced-import", width: 1280 },
  { review: "large-replaced-import", width: 1280 },
  { review: "large-replaced-import", width: 390 },
] as const) {
  test(`compares settings of an added and a removed import (${review}, ${width}px)`, async ({ page }, testInfo) => {
    const { card } = await setupPackageChanges(page, { review, width })
    await card.getByRole("button", { name: /^Изменённые узлы/ }).click()

    for (const [name, before, after] of [
      ["Новый импорт CSV", "—", "запятая (,)"],
      ["Прежний импорт CSV", "точка с запятой (;)", "—"],
    ]) {
      const imported = card.getByRole("listitem").filter({ has: page.getByText(name, { exact: true }) })
      await imported.getByText("Настройки и связи", { exact: true }).click()
      const row = imported.getByRole("row", { name: /^Разделитель столбцов / })
      await expect(row.getByRole("cell")).toHaveText(
        width === 390 ? [`Было: ${before}`, `Стало: ${after}`] : [before, after], { useInnerText: true },
      )

      if (review === "large-replaced-import") {
        await row.scrollIntoViewIfNeeded()
        await page.screenshot({ path: testInfo.outputPath(`replaced-import-${before === "—" ? "added" : "removed"}-${width}.png`), animations: "disabled" })
      }
    }
  })
}

test("explains when added and removed import settings exceed the snapshot budget", async ({ page }) => {
  const { card } = await setupPackageChanges(page, { review: "oversize-replaced-import" })
  await card.getByRole("button", { name: /^Изменённые узлы/ }).click()
  await card.getByText("Настройки и связи", { exact: true }).nth(0).click()
  await card.getByText("Настройки и связи", { exact: true }).nth(1).click()
  const notes = card.getByText("Настройки этого узла здесь не показаны.", { exact: true })
  await expect(notes).toHaveCount(2)
  await expect(notes.nth(0)).toBeVisible()
  await expect(notes.nth(1)).toBeVisible()
})

for (const { review, width } of [
  { review: "ports", width: 1280 },
  { review: "large-ports", width: 1280 },
  { review: "large-ports", width: 390 },
] as const) {
  test(`names both outputs in the input comparison (${review}, ${width}px)`, async ({ page }, testInfo) => {
    const { card } = await setupPackageChanges(page, { review, width })
    await card.getByRole("button", { name: /^Изменённые узлы/ }).click()
    const revenue = card.getByRole("listitem").filter({ has: page.getByText("Выручка по регионам", { exact: true }) })
    await revenue.getByText("Настройки и связи", { exact: true }).click()
    const compared = revenue.getByRole("row", { name: /^Вход «Входной источник данных» / })
    const before = "← «Фильтр по дате» · «Соответствуют условию»"
    const after = "← «Фильтр по дате» · «Не соответствуют условию»"
    await expect(compared.getByRole("cell")).toHaveText(
      width === 390 ? [`Было: ${before}`, `Стало: ${after}`] : [before, after], { useInnerText: true },
    )

    if (review === "large-ports") {
      await compared.scrollIntoViewIfNeeded()
      await page.screenshot({ path: testInfo.outputPath(`large-rewire-${width}.png`), animations: "disabled" })
    }
  })
}

test("shows both filter bounds when the upper bound changes in a saved LGP", async ({ page }) => {
  const { card } = await setupPackageChanges(page, { review: "range" })
  await card.getByRole("button", { name: /^Изменённые узлы/ }).click()
  const filter = card.getByRole("listitem").filter({ hasText: "Полностью наблюдаемые периоды" })
  await filter.getByText("Настройки и связи", { exact: true }).click()
  await expect(filter.getByRole("row", { name: /^Условие / }).getByRole("cell")).toHaveText(
    ["observed равно 1 И age_month между 0 и 2", "observed равно 1 И age_month между 0 и 3"],
    { useInnerText: true },
  )
})

test("shows the Loginom name for a Union node in a saved LGP", async ({ page }) => {
  const { card } = await setupPackageChanges(page, { review: "union" })
  await card.getByRole("button", { name: /^Изменённые узлы/ }).click()
  const union = card.getByRole("listitem").filter({ hasText: "Товарные строки" })
  await union.getByText("Настройки и связи", { exact: true }).click()
  await expect(union.getByText("Узел Loginom — Объединение", { exact: true })).toBeVisible()
})

test("shows that redacted filter values changed", async ({ page }) => {
  const { card } = await setupPackageChanges(page, { review: "credentials" })
  await card.getByRole("button", { name: /^Изменённые узлы/ }).click()
  await card.getByText("Настройки и связи", { exact: true }).click()
  const condition = card.getByRole("row", { name: /^Условие / })
  await expect(condition.getByRole("cell")).toHaveCount(2)
  await expect(condition.getByRole("cell").nth(0)).toContainText("Authorization равно [redacted]")
  await expect(condition.getByRole("cell").nth(1)).toContainText("скрытая часть изменена")
  await expect(condition).not.toContainText(/sample(?:Authorization|Password|Access|Russian|Lower|Upper)/)
})

test("shows an added link as an event when both snapshots exceed the budget", async ({ page }) => {
  const { card } = await setupPackageChanges(page, { review: "fanout" })
  await card.getByRole("button", { name: /^Изменённые узлы/ }).click()
  const source = card.getByRole("listitem").filter({ has: page.getByText("Импорт продаж", { exact: true }) })
  await source.getByText("Настройки и связи", { exact: true }).click()
  await expect(source.getByRole("list", { name: "Изменения связей" }).getByRole("listitem"))
    .toHaveText(["Выход «Выходной набор данных» · добавлена связь → «Проверка пустых значений» · «Входной источник данных»"])
  await expect(source.getByRole("table")).toHaveCount(0)
})

test("a snapshot pair without a confirmed change offers no package actions", async ({ page }) => {
  const { card, calls } = await setupPackageChanges(page, { review: "snapshot-only" })
  await expect(page.getByText("Внёс изменения в копию пакета.")).toBeVisible()
  await expect(card).toHaveCount(0)
  await expect(page.getByRole("button", { name: "Заменить исходный…" })).toHaveCount(0)
  expect(calls).toEqual([])
})

for (const reload of [false, true]) {
  test(`checks an interrupted save ${reload ? "after reloading" : "in the current card"} and offers to undo the confirmed version`, async ({ page }) => {
    const { card, calls, copy, revision, sessionID, statusReads } =
      await setupPackageChanges(page, { interrupted: "saved" })

    await card.getByRole("button", { name: "Сохранить новой версией" }).click()
    await expect(card.getByRole("alert")).toContainText("Не удалось подтвердить результат")

    if (reload) await page.reload()
    await expect(card.getByRole("status")).toHaveText("Сохранение не подтверждено.")
    await card.getByRole("button", { name: "Проверить сохранение" }).click()
    await expect(card.getByRole("status")).toHaveText("Сохранено новой версией: Продажи — v2")
    await expect(card.getByRole("button", { name: "Отменить сохранение" })).toBeEnabled()
    expect(calls).toEqual([
      { method: "save-version", input: { sessionID, revision } },
      { method: "check-save", input: { sessionID, revision, copyPath: copy } },
    ])
    expect(statusReads()).toBe(reload ? 2 : 1)
  })
}

for (const outcome of [
  { kind: "saved", path: "/analyst/Продажи — v2.lgp", name: "Продажи — v2.lgp", recordID: "1".repeat(64) },
  { kind: "replaced", path: "/analyst/Продажи.lgp", backupPath: "/analyst/Продажи — до правки.lgp", recordID: "b".repeat(64) },
]) {
  test(`D4c opens the ${outcome.kind} path shown on the card`, async ({ page }) => {
    const calls: unknown[] = []
    const connection = loginomSettingsFixture()

    const { card } = await setupPackageChanges(page, {
      state: { outcome, publications: 0 },
      onRpc(request) {
        if (request.rpcID !== "loginom.window" || request.method !== "openPackage") return connection.onRpc?.(request)
        calls.push(request.body)

        return { output: "opened" }
      },
    })

    await card.getByRole("button", { name: "Посмотреть в Loginom" }).click()
    await expect.poll(() => calls).toEqual([{ input: { path: outcome.path, generation: 4 } }])
  })
}

test("returns to the draft when the interrupted save was not applied", async ({ page }) => {
  const { card, calls, copy, revision, sessionID } = await setupPackageChanges(page, { interrupted: "draft" })
  const save = card.getByRole("button", { name: "Сохранить новой версией" })
  await save.click()
  await card.getByRole("button", { name: "Проверить сохранение" }).click()
  await expect(save).toBeEnabled()
  await expect(card.getByRole("alert")).toHaveCount(0)
  expect(calls).toEqual([
    { method: "save-version", input: { sessionID, revision } },
    { method: "check-save", input: { sessionID, revision, copyPath: copy } },
  ])
})

for (const [reason, message] of [
  ["policy", "Нет прав на это действие."],
  ["folder", "Нет прав для сохранения новой версии в папке «/analyst»."],
] as const) {
  test(`explains why saving a version was denied by ${reason}`, async ({ page }) => {
    const { card, calls, copy, revision, sessionID } = await setupPackageChanges(page, { saveDenied: reason })
    const save = card.getByRole("button", { name: "Сохранить новой версией" })
    await save.click()
    await expect(card.getByRole("alert")).toHaveText(message)
    await expect(card.getByRole("status")).toHaveText(copyName(copy))
    await expect(save).toBeEnabled()
    expect(calls).toEqual([{ method: "save-version", input: { sessionID, revision } }])
  })
}

for (const reload of [false, true]) {
  test(`finishes an interrupted discard ${reload ? "after reloading" : "in the current card"}`, async ({ page }, testInfo) => {
    const { card, calls, revision, sessionID, statusReads } = await setupPackageChanges(page, {
      interruptedDiscard: true,
      width: reload ? 1280 : 390,
    })

    await card.getByRole("button", { name: "Отменить изменения" }).click()
    await expect(card.getByRole("alert")).toHaveText("Отмена изменений не подтверждена.")

    if (reload) await page.reload()
    await expect(card.getByRole("button", { name: "Сохранить новой версией" })).toHaveCount(0)
    const resume = card.getByRole("button", { name: "Завершить отмену" })
    await expect(resume).toBeEnabled()

    if (!reload) await page.screenshot({ path: testInfo.outputPath("package-changes-discard-390.png"), animations: "disabled" })
    await resume.click()
    await expect(card.getByRole("status")).toHaveText("Изменения отменены.")
    expect(calls).toEqual([
      { method: "discard", input: { sessionID, revision } },
      { method: "discard", input: { sessionID, revision } },
    ])
    expect(statusReads()).toBe(reload ? 2 : 1)
  })
}

for (const reload of [false, true]) {
  test(`finishes an interrupted undo ${reload ? "after reloading" : "in the current card"}`, async ({ page }, testInfo) => {
    const { card, calls, revision, sessionID, statusReads, version, savedRecordID } = await setupPackageChanges(page, {
      interruptedUndo: true,
      width: reload ? 1280 : 390,
    })

    const save = card.getByRole("button", { name: "Сохранить новой версией" })
    await save.click()
    await card.getByRole("button", { name: "Отменить сохранение", exact: true }).click()
    await expect(card.getByRole("alert")).toHaveText("Отмена сохранения не подтверждена.")

    if (reload) await page.reload()
    await expect(save).toHaveCount(0)
    const resume = card.getByRole("button", { name: "Завершить отмену сохранения" })
    await expect(resume).toBeEnabled()

    if (!reload) await page.screenshot({ path: testInfo.outputPath("package-changes-undo-390.png"), animations: "disabled" })
    await resume.click()
    await expect(save).toBeEnabled()
    expect(calls).toEqual([
      { method: "save-version", input: { sessionID, revision } },
      { method: "undo-save", input: { sessionID, path: version, recordID: savedRecordID } },
      { method: "undo-save", input: { sessionID, path: version, recordID: savedRecordID } },
    ])
    expect(statusReads()).toBe(reload ? 2 : 1)
  })
}

for (const published of [false, true]) {
  for (const reload of [false, true]) {
    test(`finishes an interrupted replacement from a ${published ? "saved version" : "draft"} ${reload ? "after reloading" : "in the current card"}`, async ({ page }, testInfo) => {
      const { card, calls, revision, copy, version, savedFingerprint, savedRecordID, sessionID, statusReads, backup } =
        await setupPackageChanges(page, { interruptedReplace: true, width: reload ? 390 : 1280 })

      if (published) {
        await card.getByRole("button", { name: "Сохранить новой версией" }).click()
        await expect(card.getByRole("status")).toContainText("Сохранено новой версией")
      }

      await card.getByRole("button", { name: "Заменить исходный…" }).click()
      const dialog = page.getByRole("dialog", { name: "Заменить исходный пакет?" })
      await dialog.getByRole("button", { name: "Заменить", exact: true }).click()
      await expect(card.getByRole("alert")).toHaveText("Замена исходного пакета не подтверждена.")

      if (reload) await page.reload()
      const resume = card.getByRole("button", { name: "Завершить замену" })
      await expect(resume).toBeEnabled()
      await expect(card.getByRole("button", { name: "Заменить исходный…" })).toHaveCount(0)

      if (published && reload)
        await page.screenshot({ path: testInfo.outputPath("package-changes-replace-recovery-390.png"), animations: "disabled" })
      await resume.click()
      await expect(card.getByRole("status")).toHaveText(`Исходный пакет заменён. Резервная копия: ${copyName(backup)}`)
      await expect(card.getByRole("button", { name: "Вернуть прежнюю версию" })).toBeEnabled()

      const input = {
        sessionID, sourcePath: published ? version : copy, fingerprint: published ? savedFingerprint : revision, confirmed: true,
        ...(published && { recordID: savedRecordID }),
      }

      expect(calls).toEqual([
        ...(published ? [{ method: "save-version", input: { sessionID, revision } }] : []),
        { method: "replace-original", input },
        { method: "replace-original", input },
      ])
      expect(statusReads()).toBe(reload ? 4 : 3)
    })
  }
}

for (const reload of [false, true]) {
  test(`checks an interrupted restore ${reload ? "after reloading" : "in the current card"}`, async ({ page }, testInfo) => {
    const { card, calls, revision, copy, sessionID, statusReads, backup, backupRecordID } =
      await setupPackageChanges(page, { interruptedRestore: true, width: reload ? 390 : 1280 })

    await card.getByRole("button", { name: "Заменить исходный…" }).click()
    const dialog = page.getByRole("dialog", { name: "Заменить исходный пакет?" })
    await dialog.getByRole("button", { name: "Заменить", exact: true }).click()
    const restore = card.getByRole("button", { name: "Вернуть прежнюю версию" })
    await restore.click()
    await page.getByRole("dialog", { name: "Вернуть прежнюю версию?" })
      .getByRole("button", { name: "Вернуть прежнюю версию", exact: true }).click()
    await expect(card.getByRole("alert")).toHaveText("Восстановление прежней версии не подтверждено.")

    if (reload) await page.reload()
    const resume = card.getByRole("button", { name: "Завершить возврат" })
    await expect(resume).toBeEnabled()
    await expect(restore).toHaveCount(0)

    if (reload)
      await page.screenshot({ path: testInfo.outputPath("package-changes-restore-recovery-390.png"), animations: "disabled" })
    await resume.click()
    await expect(card.getByRole("status")).toHaveText("Прежняя версия восстановлена.")
    expect(calls).toEqual([
      { method: "replace-original", input: { sessionID, sourcePath: copy, fingerprint: revision, confirmed: true } },
      { method: "restore-previous", input: { sessionID, backupPath: backup, recordID: backupRecordID } },
      { method: "restore-previous", input: { sessionID, backupPath: backup, recordID: backupRecordID } },
    ])
    expect(statusReads()).toBeGreaterThanOrEqual(reload ? 5 : 4)
  })
}

for (const newTimeline of [false, true]) {
  for (const width of [1440, 390]) {
    for (const firstTab of ["draft", "replaced", "reload before restore", "reload after restore"] as const) {
      const beforeReturn = firstTab === "draft" ? "draft" : "replaced"
      test(`keeps the other tab's restore after a late replacement reply (${firstTab}, ${newTimeline ? "new timeline" : "original timeline"}, ${width}px)`, async ({ page, context }, testInfo) => {
        const commit = Promise.withResolvers<void>()
        const reply = Promise.withResolvers<void>()

        if (beforeReturn === "replaced") commit.resolve()

        const state = packageChangesState()
        const options = { newTimeline, width, review: "changes", state } as const

        const first = await setupPackageChanges(page, {
          ...options,
          beforeReplaceResponse: () => commit.promise,
          replaceReply: reply.promise,
        })

        const restored = "Прежняя версия восстановлена."
        const restore = "Вернуть прежнюю версию"

        try {
          await first.card.getByRole("button", { name: "Заменить исходный…" }).click()
          await page.getByRole("dialog", { name: "Заменить исходный пакет?" })
            .getByRole("button", { name: "Заменить", exact: true }).click()
          await expect.poll(() => first.calls.map((call) => call.method)).toEqual(["replace-original"])
          await expect.poll(() => state.outcome.kind).toBe(beforeReturn)
          await first.card.getByRole("button", { name: "Посмотреть на схеме" }).click()

          const journal = page.waitForResponse((response) =>
            new URL(response.url()).pathname.endsWith("/loginom.package-copy/status"))

          await page.getByRole("button", { name: "Вернуться к разговору" }).click()
          expect(await (await journal).json()).toEqual({ output: state.outcome })
          await expect(first.card.getByRole("button", { name: "Посмотреть на схеме" })).toBeVisible()
          commit.resolve()
          await expect.poll(() => state.outcome.kind).toBe("replaced")

          if (firstTab === "reload before restore") {
            await page.reload()
            await expect(first.card.getByRole("status")).toContainText(copyName(first.backup))
          }

          const other = await context.newPage()
          const second = await setupPackageChanges(other, options)
          await second.card.getByRole("button", { name: restore }).click()
          await other.getByRole("dialog", { name: `${restore}?` })
            .getByRole("button", { name: restore, exact: true }).click()
          await expect(second.card.getByRole("status")).toHaveText(restored)
          await expect(second.card.getByRole("button", { name: restore })).toHaveCount(0)
          await second.card.scrollIntoViewIfNeeded()
          await other.screenshot({ path: testInfo.outputPath("package-changes-restored-other-tab.png"), animations: "disabled" })
          expect(second.calls).toEqual([{
            method: "restore-previous",
            input: { sessionID: first.sessionID, backupPath: first.backup, recordID: first.backupRecordID },
          }])

          if (firstTab === "reload after restore") await page.reload()
          await page.bringToFront()

          // Headless Chromium keeps every tab focused and does not emit focus on bringToFront.
          if (firstTab === "reload before restore")
            await page.evaluate(() => window.dispatchEvent(new Event("focus")))

          if (firstTab === "draft" || firstTab === "replaced") {
            const response = page.waitForResponse((response) =>
              new URL(response.url()).pathname.endsWith("/loginom.package-copy/replace-original"))

            reply.resolve()
            expect(await (await response).json()).toEqual({
              output: { path: first.original, backupPath: first.backup, recordID: first.backupRecordID },
            })
          }

          await expect(first.card.getByRole("status")).toHaveText(restored)
          await expect(first.card.getByRole("button", { name: restore })).toHaveCount(0)
          expect(first.calls).toEqual([{
            method: "replace-original",
            input: { sessionID: first.sessionID, sourcePath: first.copy, fingerprint: first.revision, confirmed: true },
          }])
          await first.card.scrollIntoViewIfNeeded()
          await page.screenshot({ path: testInfo.outputPath("package-changes-restored.png"), animations: "disabled" })
        } finally {
          commit.resolve()
          reply.resolve()
        }
      })
    }
  }
}

for (const newTimeline of [false, true]) {
  for (const width of [1440, 390]) {
    test(`D4c restores the viewer when the draft journal recovers (${newTimeline ? "new timeline" : "original timeline"}, ${width}px)`, async ({ page }, testInfo) => {
      const connection = loginomSettingsFixture()
      const scoped = Schema.is(Schema.Struct({ input: Schema.Struct({ generation: Schema.Number }) }))
      const opened: unknown[] = []
      let accountJournalUnavailable = true

      const connectionReady = page.waitForResponse((response) =>
        new URL(response.url()).pathname.endsWith("/loginom.connection/status"))

      const { card, calls, copy } = await setupPackageChanges(page, {
        newTimeline,
        width,
        onRpc(request) {
          if (request.rpcID === "loginom.package-copy" && request.method === "status" &&
              accountJournalUnavailable && !scoped(request.body)) return { output: { kind: "unavailable" } }

          if (request.rpcID === "loginom.window" && request.method === "openPackage") {
            opened.push(request.body)

            return { output: "opened" }
          }

          return connection.onRpc?.(request)
        },
      })

      const retry = card.getByRole("button", { name: "Повторить проверку" })
      const viewer = card.getByRole("button", { name: "Посмотреть в Loginom" })
      const save = card.getByRole("button", { name: "Сохранить новой версией" })
      expect(await (await connectionReady).json()).toEqual({ output: { ok: true, value: connection.status } })
      await expect(retry).toBeVisible()
      await expect(viewer).toHaveCount(0)
      await expect(save).toHaveCount(0)

      accountJournalUnavailable = false
      await retry.click()
      await expect(card.getByRole("status")).toHaveText(copyName(copy))
      await expect(save).toBeEnabled()
      await expect(viewer).toBeEnabled()
      await card.scrollIntoViewIfNeeded()
      await page.screenshot({ path: testInfo.outputPath("viewer-after-journal-retry.png"), animations: "disabled" })
      await viewer.click()
      await expect.poll(() => opened).toEqual([{ input: { path: copy, generation: connection.status.generation } }])
      expect(calls).toEqual([])
    })

    test(`applies the replacement journal after returning from the diagram (${newTimeline ? "new timeline" : "original timeline"}, ${width}px)`, async ({ page }, testInfo) => {
      const connection = loginomSettingsFixture()
      const releaseJournal = Promise.withResolvers<void>()
      const state = packageChangesState()
      let checkingReplacement = false
      const originalDraft = waitForDraftStatus(page, connection.status.generation)

      const { card, calls, copy, backup, revision, sessionID } = await setupPackageChanges(page, {
        newTimeline,
        width,
        review: "changes",
        state,
        async onRpc(request) {
          if (request.rpcID === "loginom.package-copy" && request.method === "status" &&
              state.outcome.kind === "replaced" && !checkingReplacement) {
            checkingReplacement = true
            const outcome = state.outcome
            await releaseJournal.promise

            return { output: outcome }
          }

          return connection.onRpc?.(request)
        },
      })

      const viewer = card.getByRole("button", { name: "Посмотреть в Loginom" })
      const replace = card.getByRole("button", { name: "Заменить исходный…" })
      const restore = card.getByRole("button", { name: "Вернуть прежнюю версию" })
      const save = card.getByRole("button", { name: "Сохранить новой версией" })
      const request = { method: "replace-original", input: { sessionID, sourcePath: copy, fingerprint: revision, confirmed: true } }
      const schema = page.getByRole("heading", { name: "Изменения в «Продажи.lgp»" })

      try {
        expect(await (await originalDraft).json()).toEqual({ output: { kind: "draft" } })
        await expect(viewer).toBeVisible()
        await replace.click()
        await page.getByRole("dialog", { name: "Заменить исходный пакет?" })
          .getByRole("button", { name: "Заменить", exact: true }).click()
        await expect.poll(() => checkingReplacement).toBe(true)
        await expect(card).toHaveAttribute("aria-busy", "true")

        await card.getByRole("button", { name: "Посмотреть на схеме" }).click()
        await expect(schema).toBeVisible()
        await page.getByRole("button", { name: "Вернуться к разговору" }).click()
        await expect(schema).toHaveCount(0)
        await expect(card).toHaveAttribute("aria-busy", "true")
      } finally {
        releaseJournal.resolve()
      }

      await expect(card.getByRole("status")).toHaveText(`Исходный пакет заменён. Резервная копия: ${copyName(backup)}`)
      await expect(card).toHaveAttribute("aria-busy", "false")
      await expect(restore).toBeEnabled()
      await expect(save).toHaveCount(0)
      await expect(replace).toHaveCount(0)
      expect(calls).toEqual([request])
      await card.scrollIntoViewIfNeeded()
      await page.screenshot({ path: testInfo.outputPath("replacement-after-diagram.png"), animations: "disabled" })
    })

    test(`keeps a confirmed replacement when a refocus overlaps an older journal read (${newTimeline ? "new timeline" : "original timeline"}, ${width}px)`, async ({ page }, testInfo) => {
      const commit = Promise.withResolvers<void>()
      const releaseDraft = Promise.withResolvers<void>()
      const releaseReplacement = Promise.withResolvers<void>()
      const state = packageChangesState()

      const { card, calls, copy, backup, revision, sessionID } = await setupPackageChanges(page, {
        newTimeline,
        width,
        state,
        beforeReplaceResponse: () => commit.promise,
      })

      const replace = card.getByRole("button", { name: "Заменить исходный…" })
      const restore = card.getByRole("button", { name: "Вернуть прежнюю версию" })
      const save = card.getByRole("button", { name: "Сохранить новой версией" })
      const status = card.getByRole("status")
      const replaced = `Исходный пакет заменён. Резервная копия: ${copyName(backup)}`
      const request = { method: "replace-original", input: { sessionID, sourcePath: copy, fingerprint: revision, confirmed: true } }
      const journal = (url: URL) => url.pathname.endsWith("/loginom.package-copy/status")
      const refocus = () => page.evaluate(() => window.dispatchEvent(new Event("focus")))
      let draftPending = false
      let replacementPending = false

      try {
        await expect(status).toHaveText(copyName(copy))
        await replace.click()
        await page.getByRole("dialog", { name: "Заменить исходный пакет?" })
          .getByRole("button", { name: "Заменить", exact: true }).click()
        await expect.poll(() => calls).toEqual([request])

        await page.route(journal, async (route) => {
          const outcome = state.outcome

          if (outcome.kind === "draft") {
            draftPending = true
            await releaseDraft.promise
          } else if (outcome.kind === "replaced") {
            replacementPending = true
            await releaseReplacement.promise
          }

          await route.fulfill({ json: { output: outcome } })
        })

        await refocus()
        await expect.poll(() => draftPending).toBe(true)
        commit.resolve()
        await expect.poll(() => replacementPending).toBe(true)

        await refocus()
        releaseReplacement.resolve()
        await expect(status).toHaveText(replaced)
        await expect(restore).toBeEnabled()

        const oldResponse = page.waitForResponse((response) => journal(new URL(response.url())))
        releaseDraft.resolve()
        const response = await oldResponse
        expect(await response.json()).toEqual({ output: { kind: "draft" } })
        await response.finished()
        await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
        await expect(status).toHaveText(replaced)
        await expect(restore).toBeEnabled()
        await expect(save).toHaveCount(0)
        await expect(replace).toHaveCount(0)
        expect(calls).toEqual([request])
        await card.scrollIntoViewIfNeeded()
        await page.screenshot({ path: testInfo.outputPath("replacement-after-late-journal.png"), animations: "disabled" })
      } finally {
        commit.resolve()
        releaseReplacement.resolve()
        releaseDraft.resolve()
      }
    })

    test(`keeps the other tab's restore while opening a replaced package (${newTimeline ? "new timeline" : "original timeline"}, ${width}px)`, async ({ page, context }, testInfo) => {
      const openReply = Promise.withResolvers<void>()
      const state = packageChangesState()
      const options = { newTimeline, width, review: "changes", state } as const
      const first = await setupPackageChanges(page, { ...options, openPackageReply: openReply.promise })
      const open = first.card.getByRole("button", { name: "Посмотреть в Loginom" })
      const restore = "Вернуть прежнюю версию"
      const restored = "Прежняя версия восстановлена."

      try {
        await first.card.getByRole("button", { name: "Заменить исходный…" }).click()
        await page.getByRole("dialog", { name: "Заменить исходный пакет?" })
          .getByRole("button", { name: "Заменить", exact: true }).click()
        await expect(first.card.getByRole("status")).toContainText(copyName(first.backup))
        await open.click()
        await expect.poll(() => first.calls.map(({ method }) => method)).toEqual(["replace-original", "open"])
        await expect(first.card.getByRole("button", { name: restore })).toBeDisabled()

        const other = await context.newPage()
        const second = await setupPackageChanges(other, options)

        await second.card.getByRole("button", { name: restore }).click()
        await other.getByRole("dialog", { name: `${restore}?` })
          .getByRole("button", { name: restore, exact: true }).click()
        await expect(second.card.getByRole("status")).toHaveText(restored)

        const journal = page.waitForResponse((response) =>
          new URL(response.url()).pathname.endsWith("/loginom.package-copy/status"))

        await page.bringToFront()
        // Headless Chromium does not emit a focus event when switching pages.
        await page.evaluate(() => window.dispatchEvent(new Event("focus")))
        expect(await (await journal).json()).toEqual({ output: { kind: "restored", path: first.original } })
        await expect(first.card).toHaveAttribute("aria-busy", "true")
      } finally {
        openReply.resolve()
      }

      await expect(open).toBeEnabled()
      await expect(first.card.getByRole("alert")).toHaveCount(0)
      await expect(first.card.getByRole("status")).toHaveText(restored)
      await expect(first.card.getByRole("button", { name: restore })).toHaveCount(0)
      expect(first.calls.map(({ method }) => method)).toEqual(["replace-original", "open"])
      await first.card.scrollIntoViewIfNeeded()
      await page.screenshot({ path: testInfo.outputPath("restored-during-open.png"), animations: "disabled" })
    })
  }
}

for (const newTimeline of [false, true]) {
  for (const width of [1440, 390]) {
    test(`keeps the replacement receipt after a failed focus refresh (${newTimeline ? "new timeline" : "original timeline"}, ${width}px)`, async ({ page }, testInfo) => {
      const journalStarted = Promise.withResolvers<void>()
      const journalReply = Promise.withResolvers<void>()

      const { card, calls, backup, copy, revision, sessionID, failNextStatus } = await setupPackageChanges(page, {
        newTimeline,
        width,
        async beforeStatusResponse(outcome) {
          if (outcome.kind !== "replaced") return

          journalStarted.resolve()
          await journalReply.promise
        },
      })

      const retry = card.getByRole("button", { name: "Повторить проверку" })
      const receipt = `Исходный пакет заменён. Резервная копия: ${copyName(backup)}`

      try {
        await card.getByRole("button", { name: "Заменить исходный…" }).click()
        await page.getByRole("dialog", { name: "Заменить исходный пакет?" })
          .getByRole("button", { name: "Заменить", exact: true }).click()
        await journalStarted.promise

        await failNextStatus()
        await page.evaluate(() => window.dispatchEvent(new FocusEvent("focus")))
        await expect(retry).toBeVisible()
      } finally {
        journalReply.resolve()
      }

      await expect(card.getByRole("status")).toHaveText(receipt)
      await card.scrollIntoViewIfNeeded()
      await page.screenshot({ path: testInfo.outputPath("replacement-receipt-after-focus.png"), animations: "disabled" })
      await retry.click()
      await expect(retry).toHaveCount(0)
      await expect(card.getByRole("button", { name: "Вернуть прежнюю версию" })).toBeEnabled()
      await expect(card.getByRole("status")).toHaveText(receipt)
      expect(calls).toEqual([
        { method: "replace-original", input: { sessionID, sourcePath: copy, fingerprint: revision, confirmed: true } },
      ])
    })

    for (const replyOrder of [
      ["replaced", "restored", "failed"],
      ["replaced", "failed", "restored"],
      ["restored", "replaced", "failed"],
      ["restored", "failed", "replaced"],
      ["failed", "replaced", "restored"],
      ["failed", "restored", "replaced"],
    ] as const) {
      test(`keeps the external restore receipt after a failed focus refresh, ${replyOrder.join(" → ")} (${newTimeline ? "new timeline" : "original timeline"}, ${width}px)`, async ({ page }, testInfo) => {
        const state = packageChangesState()
        const replacedStarted = Promise.withResolvers<void>()
        const restoredStarted = Promise.withResolvers<void>()
        const failedStarted = Promise.withResolvers<void>()

        const replies = {
          replaced: Promise.withResolvers<void>(),
          restored: Promise.withResolvers<void>(),
          failed: Promise.withResolvers<void>(),
        }

        const { card, calls, original, statusReads } = await setupPackageChanges(page, {
          newTimeline,
          width,
          state,
          async beforeStatusResponse(outcome) {
            if (outcome.kind === "replaced") {
              replacedStarted.resolve()
              await replies.replaced.promise
            }

            if (outcome.kind === "restored") {
              restoredStarted.resolve()
              await replies.restored.promise
            }
          },
        })

        const retry = card.getByRole("button", { name: "Повторить проверку" })
        const receipt = "Прежняя версия восстановлена."
        const focus = () => page.evaluate(() => window.dispatchEvent(new FocusEvent("focus")))

        const statusPath = (url: URL) => url.pathname.endsWith("/loginom.package-copy/status")

        try {
          await card.getByRole("button", { name: "Заменить исходный…" }).click()
          await page.getByRole("dialog", { name: "Заменить исходный пакет?" })
            .getByRole("button", { name: "Заменить", exact: true }).click()
          await replacedStarted.promise

          state.outcome = { kind: "restored", path: original }
          await focus()
          await restoredStarted.promise

          await page.route(statusPath, async (route) => {
            failedStarted.resolve()
            await replies.failed.promise
            await route.fulfill({ status: 503, json: { message: "Temporary status failure" } })
          }, { times: 1 })
          await focus()
          await failedStarted.promise

          for (const reply of replyOrder) {
            const response = page.waitForResponse((response) =>
              statusPath(new URL(response.url())) && response.status() === (reply === "failed" ? 503 : 200))

            replies[reply].resolve()

            if (reply === "failed") {
              await response
              await expect(retry).toBeVisible()
            } else {
              const result = await response
              expect(await result.json()).toMatchObject({ output: { kind: reply } })
            }
          }
        } finally {
          for (const reply of Object.values(replies)) reply.resolve()
        }

        await expect(card).toHaveAttribute("aria-busy", "false")
        await expect(card.getByRole("status")).toHaveText(receipt)
        await expect(retry).toBeVisible()
        await card.scrollIntoViewIfNeeded()
        await page.screenshot({ path: testInfo.outputPath("external-restore-after-focus.png"), animations: "disabled" })

        const readsBeforeRetry = statusReads()
        await retry.click()
        await expect(retry).toHaveCount(0)
        await expect(card.getByRole("button", { name: "Вернуть прежнюю версию" })).toHaveCount(0)
        await expect(card.getByRole("status")).toHaveText(receipt)
        expect(statusReads() - readsBeforeRetry).toBe(1)
        expect(calls.map(({ method }) => method)).toEqual(["replace-original"])
      })
    }
  }
}

for (const newTimeline of [false, true]) {
  for (const failedReplaceResponse of ["disconnect", "unavailable"] as const) {
    for (const width of [1440, 390]) {
      for (const status503 of [false, true]) {
        test(`keeps the journal-confirmed replacement after a late ${failedReplaceResponse}, ${status503 ? "status 503" : "status available"} (${newTimeline ? "new timeline" : "original timeline"}, ${width}px)`, async ({ page }, testInfo) => {
          const response = Promise.withResolvers<void>()
          const state = packageChangesState()

          const { card, calls, copy, original, backup, backupRecordID, revision, sessionID, failNextStatus } = await setupPackageChanges(page, {
            newTimeline,
            width,
            review: "changes",
            failedReplaceResponse,
            beforeReplaceResponse: () => response.promise,
            state,
          })

          const schema = page.getByRole("main").filter({ has: page.getByRole("heading", { name: "Изменения в «Продажи.lgp»" }) })
          const schemaCard = schema.getByRole("region", { name: "Изменения пакета" })
          const request = { method: "replace-original", input: { sessionID, sourcePath: copy, fingerprint: revision, confirmed: true } }
          const replaced = `Исходный пакет заменён. Резервная копия: ${copyName(backup)}`

          const isPackageCopy = (url: string, method: string) =>
            new URL(url).pathname.endsWith(`/loginom.package-copy/${method}`)

          try {
            await card.getByRole("button", { name: "Заменить исходный…" }).click()
            await page.getByRole("dialog", { name: "Заменить исходный пакет?" })
              .getByRole("button", { name: "Заменить", exact: true }).click()
            await expect.poll(() => calls).toEqual([request])
            state.outcome = { kind: "replaced", path: original, backupPath: backup, recordID: backupRecordID }
            const journal = page.waitForResponse((response) => isPackageCopy(response.url(), "status"))
            await card.getByRole("button", { name: "Посмотреть на схеме" }).click()
            expect(await (await journal).json()).toEqual({ output: state.outcome })
            await expect(schemaCard).toHaveAttribute("aria-busy", "true")

            const failed = failedReplaceResponse === "disconnect"
              ? page.waitForEvent("requestfailed", (request) => isPackageCopy(request.url(), "replace-original"))
              : page.waitForResponse((response) =>
                isPackageCopy(response.url(), "replace-original") && response.status() === 503)

            if (status503) await failNextStatus()

            const statusFailure = status503
              ? page.waitForResponse((response) => isPackageCopy(response.url(), "status") && response.status() === 503)
              : undefined

            response.resolve()
            await failed
            await statusFailure
          } finally {
            response.resolve()
          }

          await expect(schemaCard).toHaveAttribute("aria-busy", "false")
          expect(await schemaCard.getByRole("alert").allTextContents()).toEqual([])
          await expect(schemaCard.getByRole("status")).toHaveText(replaced)
          await expect(schemaCard.getByRole("button", { name: "Завершить замену" })).toHaveCount(0)
          const restore = schemaCard.getByRole("button", { name: "Вернуть прежнюю версию" })

          if (status503) {
            await expect(restore).toHaveCount(0)
            await schemaCard.getByRole("button", { name: "Повторить проверку" }).click()
          }

          await expect(restore).toBeEnabled()
          await page.screenshot({ path: testInfo.outputPath("package-changes-journal-confirmed.png"), animations: "disabled" })

          await schema.getByRole("button", { name: "Вернуться к разговору" }).click()
          await expect(card.getByRole("status")).toHaveText(replaced)
          await expect(card.getByRole("button", { name: "Завершить замену" })).toHaveCount(0)
          expect(calls).toEqual([request])
        })
      }
    }
  }
}

for (const newTimeline of [false, true]) {
  test(`keeps the confirmation active when final reply text is replayed (${newTimeline ? "new timeline" : "original timeline"})`, async ({ page }) => {
    const { card, calls, copy, revision, sessionID, statusReads, timeline } = await setupPackageChanges(page, {
      newTimeline,
      width: page.viewportSize()?.width,
    })

    const replace = card.getByRole("button", { name: "Заменить исходный…" })
    const dialog = page.getByRole("dialog", { name: "Заменить исходный пакет?" })
    const backgroundCard = page.getByRole("region", { name: "Изменения пакета", includeHidden: true })

    await replace.click()
    await expect(dialog).toBeVisible()
    await expect(backgroundCard).toHaveAttribute("aria-busy", "true")
    await expect(backgroundCard.getByRole("button", { name: "Посмотреть в Loginom", includeHidden: true })).toBeDisabled()
    await page.keyboard.press("Escape")
    await expect(dialog).toHaveCount(0)
    await expect(replace).toBeFocused()
    await expect(card).toHaveAttribute("aria-busy", "false")
    expect(calls).toEqual([])

    await replace.click()
    await expect(dialog).toBeVisible()
    await expect(backgroundCard).toHaveAttribute("aria-busy", "true")
    const staleReply = "Сценарий продаж обновлён."
    await timeline.send(partUpdated(textPart(finalPartID, staleReply, finalMessageID)))
    await expect(page.getByText("Внёс изменения в копию пакета.", { exact: true })).toBeAttached()
    await expect(page.getByText(staleReply, { exact: true })).toHaveCount(0)
    await expect(backgroundCard).toHaveAttribute("aria-busy", "true")
    expect(calls).toEqual([])
    await dialog.getByRole("button", { name: "Заменить", exact: true }).click()
    await expect(card.getByRole("status")).toContainText("Исходный пакет заменён.")
    expect(statusReads()).toBe(2)
    expect(calls).toEqual([
      { method: "replace-original", input: { sessionID, sourcePath: copy, fingerprint: revision, confirmed: true } },
    ])
  })

  for (const openReply of ["empty-text", "new-text"] as const) {
    test(`closes the old confirmation when late reply text arrives (${openReply}, ${newTimeline ? "new timeline" : "original timeline"})`, async ({ page }, testInfo) => {
      const { card, calls, copy, revision, sessionID, statusReads, timeline } = await setupPackageChanges(page, {
        newTimeline,
        openReply,
        width: page.viewportSize()?.width,
      })

      const replace = card.getByRole("button", { name: "Заменить исходный…" })
      const dialog = page.getByRole("dialog", { name: "Заменить исходный пакет?" })
      const backgroundCard = page.getByRole("region", { name: "Изменения пакета", includeHidden: true })

      await replace.click()
      await expect(dialog).toBeVisible()
      await expect(backgroundCard).toHaveAttribute("aria-busy", "true")
      await expect(backgroundCard.getByRole("button", { name: "Посмотреть в Loginom", includeHidden: true })).toBeDisabled()
      await page.keyboard.press("Escape")
      await expect(dialog).toHaveCount(0)
      await expect(replace).toBeFocused()
      await expect(card).toHaveAttribute("aria-busy", "false")
      expect(calls).toEqual([])

      await replace.click()
      await expect(dialog).toBeVisible()
      await expect(backgroundCard).toHaveAttribute("aria-busy", "true")
      await timeline.send(partUpdated(textPart(finalPartID, "Сценарий продаж обновлён.", finalMessageID)))
      await expect(page.getByText("Сценарий продаж обновлён.", { exact: true })).toBeAttached()
      await expect(dialog).toHaveCount(0)
      await expect(card).toHaveAttribute("aria-busy", "false")
      expect(calls).toEqual([])
      await replace.click()
      await expect(dialog).toBeVisible()
      await page.screenshot({ path: testInfo.outputPath("package-changes-confirmation.png"), animations: "disabled" })
      await dialog.getByRole("button", { name: "Заменить", exact: true }).click()
      await expect(card.getByRole("status")).toContainText("Исходный пакет заменён.")
      expect(statusReads()).toBe(3)
      expect(calls).toEqual([
        { method: "replace-original", input: { sessionID, sourcePath: copy, fingerprint: revision, confirmed: true } },
      ])
    })
  }

  for (const width of [1440, 390]) {
    for (const openReply of ["empty-text", "new-text"] as const) {
      test(`shows the result of an in-flight replacement after late reply text (${openReply}, ${newTimeline ? "new timeline" : "original timeline"}, ${width}px)`, async ({ page }, testInfo) => {
        const response = Promise.withResolvers<void>()

        const { card, calls, copy, backup, revision, sessionID, timeline } = await setupPackageChanges(page, {
          newTimeline,
          openReply,
          width,
          beforeReplaceResponse: () => response.promise,
        })

        const disclosure = card.getByRole("button", { name: /^Изменённые узлы/ })
        const replace = card.getByRole("button", { name: "Заменить исходный…" })
        const dialog = page.getByRole("dialog", { name: "Заменить исходный пакет?" })
        const request = { method: "replace-original", input: { sessionID, sourcePath: copy, fingerprint: revision, confirmed: true } }

        try {
          await disclosure.click()
          await expect(disclosure).toHaveAttribute("aria-expanded", "true")
          await replace.click()
          await dialog.getByRole("button", { name: "Заменить", exact: true }).click()
          await expect.poll(() => calls).toEqual([request])
          await expect(dialog).toHaveCount(0)
          await timeline.send(partUpdated(textPart(finalPartID, "Сценарий продаж обновлён.", finalMessageID)))
          await expect(page.getByText("Сценарий продаж обновлён.", { exact: true })).toBeVisible()

          await expect(disclosure).toHaveAttribute("aria-expanded", "false")
          await expect(card).toHaveAttribute("aria-busy", "true")
          await expect(replace).toBeDisabled()
        } finally {
          response.resolve()
        }

        await expect(card.getByRole("status")).toHaveText(`Исходный пакет заменён. Резервная копия: ${copyName(backup)}`)
        await expect(card).toHaveAttribute("aria-busy", "false")
        await expect(replace).toHaveCount(0)
        await expect(card.getByRole("button", { name: "Вернуть прежнюю версию" })).toBeEnabled()

        expect(calls).toEqual([request])
        await card.scrollIntoViewIfNeeded()
        await page.screenshot({ path: testInfo.outputPath("package-changes-replaced.png"), animations: "disabled" })
      })
    }

    for (const failedReplaceResponse of ["disconnect", "unavailable"] as const) {
      test(`keeps an uncertain replacement after viewing the schema (${failedReplaceResponse}, ${newTimeline ? "new timeline" : "original timeline"}, ${width}px)`, async ({ page }, testInfo) => {
        const response = Promise.withResolvers<void>()
        const state = packageChangesState()

        const { card, calls, copy, original, backup, backupRecordID, revision, sessionID, statusReads, timeline } =
          await setupPackageChanges(page, {
            newTimeline,
            openReply: "new-text",
            review: "changes",
            width,
            failedReplaceResponse,
            interruptedReplace: true,
            beforeReplaceResponse: () => response.promise,
            state,
          })

        const replace = card.getByRole("button", { name: "Заменить исходный…" })
        const resume = card.getByRole("button", { name: "Завершить замену" })
        const schema = page.getByRole("main").filter({ has: page.getByRole("heading", { name: "Изменения в «Продажи.lgp»" }) })
        const schemaCard = schema.getByRole("region", { name: "Изменения пакета" })
        const returnToConversation = schema.getByRole("button", { name: "Вернуться к разговору" })
        const openSchema = card.getByRole("button", { name: "Посмотреть на схеме" })
        const request = { method: "replace-original", input: { sessionID, sourcePath: copy, fingerprint: revision, confirmed: true } }
        const journalStatus = /\/loginom\.package-copy\/status(?:\?|$)/

        try {
          await replace.click()
          await page.getByRole("dialog", { name: "Заменить исходный пакет?" })
            .getByRole("button", { name: "Заменить", exact: true }).click()
          await expect.poll(() => calls).toEqual([request])
          await timeline.send(partUpdated(textPart(finalPartID, "Сценарий продаж обновлён.", finalMessageID)))
          await expect(page.getByText("Сценарий продаж обновлён.", { exact: true })).toBeVisible()

          await expect(replace).toBeDisabled()
          await openSchema.click()
          await returnToConversation.click()
          await expect(replace).toBeDisabled()
          await page.route(journalStatus, (route) =>
            route.fulfill({ status: 503, json: { message: "Temporary status failure" } }),
          )
        } finally {
          response.resolve()
        }

        await expect(card.getByRole("status")).toHaveText("Не удалось проверить состояние пакета в Loginom.")
        await expect(resume).toHaveCount(0)
        await expect(card.getByRole("button", { name: "Вернуть прежнюю версию" })).toHaveCount(0)
        expect(calls).toEqual([request])
        await page.unroute(journalStatus)
        await card.getByRole("button", { name: "Повторить проверку" }).click()
        await expect(card.getByRole("alert")).toHaveText("Замена исходного пакета не подтверждена.")
        await expect(resume).toBeEnabled()
        const readsBeforeSchema = statusReads()

        await openSchema.click()
        await expect(schemaCard.getByRole("button", { name: "Завершить замену" })).toBeEnabled()
        await expect.poll(statusReads).toBeGreaterThan(readsBeforeSchema)
        const readsOnSchema = statusReads()

        await returnToConversation.click()
        await expect.poll(statusReads).toBeGreaterThan(readsOnSchema)
        await expect(resume).toBeEnabled()
        await expect(card.getByRole("alert")).toHaveText("Замена исходного пакета не подтверждена.")
        await expect(replace).toHaveCount(0)
        expect(calls).toEqual([request])

        await card.scrollIntoViewIfNeeded()
        await page.screenshot({ path: testInfo.outputPath("package-changes-uncertain.png"), animations: "disabled" })
        await openSchema.click()
        await expect(schemaCard.getByRole("button", { name: "Завершить замену" })).toBeEnabled()

        if (failedReplaceResponse === "disconnect") {
          await returnToConversation.click()
          state.outcome = { kind: "replaced", path: original, backupPath: backup, recordID: backupRecordID }
          await openSchema.click()
        } else {
          await schemaCard.getByRole("button", { name: "Завершить замену" }).click()
        }

        await expect(schemaCard.getByRole("status")).toContainText(copyName(backup))
        await returnToConversation.click()
        await expect(card.getByRole("status")).toHaveText(`Исходный пакет заменён. Резервная копия: ${copyName(backup)}`)
        await expect(resume).toHaveCount(0)
        expect(calls).toEqual(failedReplaceResponse === "disconnect" ? [request] : [request, request])
      })
    }
  }
}

test("keeps the full counters and actions when the diff has partial details", async ({ page }) => {
  const { card, calls, revision, sessionID } = await setupPackageChanges(page, { truncated: true })
  await expect(card.getByRole("list", { name: "Итоги изменений" })).toContainText("~148 изменено")
  await card.getByRole("button", { name: "Изменённые узлы (150)", exact: true }).click()
  await expect(card.getByRole("list", { name: "Изменённые узлы" }).getByRole("listitem")).toHaveCount(5)
  await expect(card.getByText("В списке только часть изменений. Итоги учитывают все.")).toBeVisible()
  await expect(card.getByRole("button", { name: "Отменить изменения" })).toBeEnabled()
  await card.getByRole("button", { name: "Сохранить новой версией" }).click()
  await expect(card.getByRole("status")).toHaveText("Сохранено новой версией: Продажи — v2")
  expect(calls).toEqual([{ method: "save-version", input: { sessionID, revision } }])
})

test("keeps actions above all 150 changed node rows on a narrow screen", async ({ page }, testInfo) => {
  const { card } = await setupPackageChanges(page, { width: 390, renames: 150 })
  const save = card.getByRole("button", { name: "Сохранить новой версией" })
  const disclosure = card.getByRole("button", { name: "Изменённые узлы (150)", exact: true })
  await expect(disclosure).toHaveAttribute("aria-expanded", "false")
  await expect(save).toBeInViewport()
  await expect(card.getByRole("list", { name: "Изменённые узлы" })).toHaveCount(0)
  await page.screenshot({ path: testInfo.outputPath("package-changes-390-long.png"), animations: "disabled" })
  await disclosure.click()
  const nodes = card.getByRole("list", { name: "Изменённые узлы" })
  await expect(nodes.getByRole("listitem")).toHaveCount(150)
  await expect(nodes.getByRole("listitem").last()).toContainText("Узел 150")
  await expect.poll(() => save.evaluate((button) => {
    const list = button.closest("section")?.querySelector('ul[aria-label="Изменённые узлы"]')

    return !!list && Boolean(button.compareDocumentPosition(list) & Node.DOCUMENT_POSITION_FOLLOWING)
  })).toBe(true)
  await disclosure.click()
  await expect(disclosure).toHaveAttribute("aria-expanded", "false")
  await expect(save).toBeInViewport()
})

test("keeps the draft when Loginom says the package is busy", async ({ page }) => {
  const { card, calls, sessionID, revision, copy } = await setupPackageChanges(page, { busy: true })
  await card.getByRole("button", { name: "Заменить исходный…" }).click()
  await page
    .getByRole("dialog", { name: "Заменить исходный пакет?" })
    .getByRole("button", { name: "Заменить", exact: true })
    .click()
  await expect(card.getByRole("alert")).toHaveText("Пакет занят. Закройте его в Loginom и попробуйте ещё раз.")
  await expect(card.getByRole("button", { name: "Сохранить новой версией" })).toBeEnabled()
  await expect(card.getByRole("button", { name: "Вернуть прежнюю версию" })).toHaveCount(0)
  expect(calls).toEqual([
    { method: "replace-original", input: { sessionID, sourcePath: copy, fingerprint: revision, confirmed: true } },
  ])
})

for (const newTimeline of [false, true]) {
  const name = newTimeline ? "new timeline" : "original timeline"
  test(`saves the previous card after a stopped continuation without a new card (${name})`, async ({ page }, info) => {
    const width = newTimeline ? 390 : 1280

    const { card, calls, revision, sessionID } = await setupPackageChanges(page, {
      newTimeline, stopped: newTimeline ? "idle" : "assistant", width,
    })

    await expect(page.getByText("Улучши пакет ещё.", { exact: true })).toBeVisible()
    await expect(card).toHaveCount(1)
    const save = card.getByRole("button", { name: "Сохранить новой версией" })
    await expect(save).toBeEnabled()
    await card.scrollIntoViewIfNeeded()
    await page.screenshot({ path: info.outputPath(`package-changes-after-stop-${width}.png`), animations: "disabled" })

    await save.click()
    await expect(card.getByRole("status")).toHaveText("Сохранено новой версией: Продажи — v2")
    expect(calls).toEqual([{ method: "save-version", input: { sessionID, revision } }])
  })

  test(`re-enables the previous card after a save attempt during a stopped edit (${name})`, async ({ page }, info) => {
    const width = newTimeline ? 390 : 1280

    const { card, calls, copy, interruptContinuation, revision, sessionID } = await setupPackageChanges(page, {
      newTimeline, running: true, width,
    })

    await expect(page.getByText("Улучши пакет ещё.", { exact: true })).toBeVisible()
    const save = card.getByRole("button", { name: "Сохранить новой версией" })

    const actions = [
      save,
      card.getByRole("button", { name: "Заменить исходный…" }),
      card.getByRole("button", { name: "Отменить изменения" }),
    ]

    await expect(card.getByRole("status")).toHaveText(copyName(copy))
    await card.scrollIntoViewIfNeeded()

    if (await save.isVisible() && await save.isEnabled()) {
      await save.click()
      await expect(card.getByRole("alert")).toHaveText("Карточка больше не соответствует текущему пакету. Пакет не изменён.")
      expect(calls).toEqual([])
    }

    for (const action of actions) await expect(action).toHaveCount(0)
    expect(calls).toEqual([])
    await page.screenshot({ path: info.outputPath(`package-changes-during-edit-${width}.png`), animations: "disabled" })

    await interruptContinuation()

    for (const action of actions) await expect(action).toBeEnabled()
    await expect(card.getByRole("alert")).toHaveCount(0)
    await card.scrollIntoViewIfNeeded()
    await page.screenshot({ path: info.outputPath(`package-changes-unlocked-after-stop-${width}.png`), animations: "disabled" })
    await save.click()
    await expect(card.getByRole("status")).toHaveText("Сохранено новой версией: Продажи — v2")
    expect(calls).toEqual([{ method: "save-version", input: { sessionID, revision } }])
  })
}

test("does not send a package mutation from a superseded turn", async ({ page }) => {
  const { card, calls } = await setupPackageChanges(page, { stale: true })
  const save = card.getByRole("button", { name: "Сохранить новой версией" })
  await save.click()
  await expect(card.getByRole("alert")).toHaveText(
    "Карточка больше не соответствует текущему пакету. Пакет не изменён.",
  )
  await expect(save).toBeDisabled()
  expect(calls).toEqual([])
})

test("does not report replacement when the confirmed revision has changed", async ({ page }) => {
  const { card, calls, sessionID, revision, copy } = await setupPackageChanges(page, { changed: true })
  const replace = card.getByRole("button", { name: "Заменить исходный…" })
  await replace.click()
  await page
    .getByRole("dialog", { name: "Заменить исходный пакет?" })
    .getByRole("button", { name: "Заменить", exact: true })
    .click()
  await expect(card.getByRole("alert")).toHaveText(
    "Карточка больше не соответствует текущему пакету. Пакет не изменён.",
  )
  await expect(replace).toBeDisabled()
  expect(calls).toEqual([
    { method: "replace-original", input: { sessionID, sourcePath: copy, fingerprint: revision, confirmed: true } },
  ])
})

function questionInput() {
  return { questions: [{ header: "Stability", question: "Keep it stable?", options: [] }] }
}

function at<Event extends OpenCodeEvent>(event: Event, created: number) {
  return { ...event, created }
}

const loginomPlan = [
  { content: "Прочитать таблицу", status: "completed" },
  { content: "Собрать сценарий", status: "in_progress" },
  { content: "Сохранить пакет", status: "pending" },
  { content: "Открыть результат", status: "pending" },
]

function loginomRead() {
  return toolPart(
    "prt_loginom_read",
    "loginom_dock_node_read",
    "completed",
    {},
    {
      metadata: { loginom: loginomReceipts.read },
    },
  )
}

function loginomSave() {
  return toolPart(
    "prt_loginom_save",
    "loginom_dock_action_run",
    "completed",
    {},
    {
      metadata: { loginom: Schema.decodeUnknownSync(Schema.MutableJson)(receipts.save) },
    },
  )
}

function loginomExport() {
  return toolPart(
    "prt_loginom_export",
    "loginom_dock_node_apply",
    "completed",
    {},
    {
      metadata: { loginom: loginomReceipts.export },
    },
  )
}

for (const [width, newTimeline] of [
  [1280, false],
  [390, true],
] as const) {
  test(`Loginom live plan at ${width}px`, async ({ page }, testInfo) => {
    const timeline = await setupTimeline(page, {
      locale: "ru",
      viewport: { width, height: 850 },
      settings: { newTimeline, timelineDetail: timelinePresets[2].value },
      messages: [
        userMessage([userText("Построй сценарий ABC-анализа по продажам.")]),
        assistantMessage([toolPart("prt_loginom_todo", "todowrite", "completed", { todos: loginomPlan })], {
          completed: false,
        }),
      ],
    })

    const plan = page.getByRole("list", { name: "План", exact: true })
    await expect(plan.getByRole("listitem")).toHaveText([
      /✓.*Прочитать таблицу/,
      /●.*Собрать сценарий/,
      /○.*Сохранить пакет/,
    ])
    await expect(plan.getByText("Собрать сценарий")).toHaveAttribute("aria-current", "step")
    const step = "prt_loginom_read"
    await timeline.send(partUpdated(toolPart(step, "loginom_dock_node_read", "running", {})))
    await expect(page.locator(`[data-timeline-part-ids="${step}"], [data-timeline-part-id="${step}"]`)).toHaveCount(1)
    await expect(plan.getByText("Собрать сценарий")).toHaveAttribute("aria-current", "step")
    await expect(page.getByRole("button", { name: /^Готово за / })).toHaveCount(0)
    await page.screenshot({ path: testInfo.outputPath(`loginom-plan-${width}.png`), animations: "disabled" })
  })

  test(`Loginom waits for execution to finish after a delivered correction at ${width}px`, async ({
    page,
  }, testInfo) => {
    const correctionID = "msg_loginom_correction"
    const correction = "Используй регион вместо категории."
    const initialTask = "Собрать сценарий по категориям"
    const nextTask = "Пересобрать сценарий по регионам"

    const previousIdle = {
      id: "msg_loginom_previous_idle",
      type: "idle",
      outcome: "succeeded",
      time: { created: 1699999999000 },
    } as const

    const timeline = await setupTimeline(page, {
      locale: "ru",
      viewport: { width, height: 850 },
      reducedMotion: true,
      settings: { newTimeline, timelineDetail: timelinePresets[2].value },
      sessionStatus: { [sessionID]: { type: "busy" } },
      sessions: [session({ time: { ...session().time, busy: 1700000000000 } })],
      sessionMessages: [
        ...(newTimeline ? [previousIdle] : []),
        userMessage([userText("Построй сценарий ABC-анализа по продажам.")]),
        assistantMessage(
          [
            toolPart("prt_loginom_initial_plan", "todowrite", "completed", {
              todos: [{ content: initialTask, status: "in_progress" }],
            }),
            loginomRead(),
            loginomExport(),
          ],
          { created: 1700000012000 },
        ),
      ],
    })

    const summary = page.getByRole("button", { name: /^Готово за / })
    const read = page.locator('[data-timeline-part-id="prt_loginom_read"]')
    const plan = page.getByRole("list", { name: "План", exact: true })
    const correctionMessage = page.getByText(correction, { exact: true })

    await expect(plan.getByText(initialTask)).toHaveAttribute("aria-current", "step")
    await expect(read).toBeVisible()
    await expect(summary).toHaveCount(0)

    await timeline.send(
      inboxEnqueued({
        sessionID,
        inboxID: correctionID,
        item: { type: "user", payload: { text: correction }, delivery: "steer" },
      }),
    )
    await expect(correctionMessage).toBeVisible()
    await expect(summary).toHaveCount(0)

    const next = assistantMessage([], {
      id: "msg_loginom_corrected_step",
      parentID: correctionID,
      created: 1700000034000,
    })

    await timeline.send([
      at(inboxDelivered({ sessionID, inboxID: correctionID }), 1700000020000),
      stepStarted(next),
      ...partUpdated({ ...loginomSave(), messageID: next.id }),
      at(messageUpdated(next), 1700000036000),
    ])
    await expect(page.getByText("Сохранил «ABC-анализ.lgp»", { exact: true })).toBeVisible()
    await expect(plan.getByText(initialTask)).toHaveAttribute("aria-current", "step")
    await page.screenshot({ path: testInfo.outputPath(`loginom-steer-plan-${width}.png`), animations: "disabled" })

    const updated = assistantMessage([], { id: "msg_loginom_updated_plan", parentID: correctionID, created: 1700000036000 })

    await timeline.send([
      stepStarted(updated),
      ...partUpdated({
        ...toolPart("prt_loginom_corrected_plan", "todowrite", "completed", {
          todos: [{ content: nextTask, status: "in_progress" }],
        }),
        messageID: updated.id,
      }),
      at(messageUpdated(updated), 1700000037000),
    ])

    await expect(plan.getByText(nextTask)).toHaveAttribute("aria-current", "step")
    await expect(correctionMessage).toBeInViewport()
    await expect(summary).toHaveCount(0)
    await expect(read).toBeVisible()
    await page.screenshot({ path: testInfo.outputPath(`loginom-steer-working-${width}.png`), animations: "disabled" })

    await timeline.send(at(status("idle"), 1700000037000))

    const exported = page.locator('[data-timeline-part-id="prt_loginom_export"]')
    const save = page.locator('[data-timeline-part-id="prt_loginom_save"]')

    await expect(summary).toHaveText([
      "Готово за 37 секунд",
    ])
    await expect(summary).toHaveAttribute("aria-expanded", "false")
    await expect(plan).toHaveCount(0)
    // The finished turn folds its reads with the other steps.
    await expect(read).toHaveCount(0)
    await expect(exported).toHaveCount(0)
    await expect(save).toHaveCount(0)
    await page.screenshot({ path: testInfo.outputPath(`loginom-steer-completed-${width}.png`), animations: "disabled" })

    await summary.click()
    await expect(exported).toBeVisible()
    await expect(save).toBeVisible()
    await expect(read.getByText(/0 строк/)).toBeVisible()
    await summary.click()
    await expect(read).toHaveCount(0)
    await expect(exported).toHaveCount(0)
    await expect(save).toHaveCount(0)
  })

  for (const outcome of ["succeeded", "failed"] as const) {
    test(`Loginom restores older history using a matching busy time after ${outcome} at ${width}px`, async ({
      page,
    }, testInfo) => {
      const timelineStart = 1700000000000
      const executionStart = timelineStart + 120000
      const terminalTime = executionStart + 37000

      await setupTimeline(page, {
        locale: "ru",
        viewport: { width, height: 850 },
        reducedMotion: true,
        settings: { newTimeline, timelineDetail: timelinePresets[2].value },
        sessions: [session({ time: { ...session().time, busy: executionStart } })],
        sessionMessages: [
          userMessage([userText("Прочитай результат предыдущего сценария.")]),
          assistantMessage([loginomRead()], { created: timelineStart + 12000 }),
          userMessage([userText("Сохрани пакет.")], { id: "msg_loginom_old_save", created: executionStart }),
          assistantMessage([loginomSave()], { id: "msg_loginom_old_save_step", created: terminalTime - 1000 }),
          {
            id: "msg_loginom_old_idle",
            type: "idle",
            outcome,
            error: outcome === "failed" ? { type: "provider.error", message: "Failed to settle old turn" } : undefined,
            time: { created: terminalTime },
          },
        ],
      })

      const labels = ["Готово за 13 секунд"]

      if (outcome === "succeeded") labels.push("Готово за 37 секунд")

      await expect(page.getByRole("button", { name: /^Готово за / })).toHaveText(labels)
      await page.screenshot({
        path: testInfo.outputPath(`loginom-old-marker-${outcome}-${width}.png`),
        animations: "disabled",
      })
    })

    for (const hasStart of [false, true]) {
      test(`Loginom reopens an old corrected ${outcome} execution with start=${hasStart} at ${width}px`, async ({
        page,
      }, testInfo) => {
        const startedAt = 1700000000000
        const laterStart = startedAt + 60000
        const reply = "Пакет сохранён с поправкой."
        const error = "Не удалось завершить ход после поправки."

        await setupTimeline(page, {
          locale: "ru",
          viewport: { width, height: 850 },
          reducedMotion: true,
          settings: { newTimeline, timelineDetail: timelinePresets[2].value },
          sessions: [session({ time: { ...session().time, busy: laterStart } })],
          sessionMessages: [
            userMessage([userText("Прочитай результат узла.")], { created: startedAt }),
            assistantMessage([loginomRead()], { created: startedAt + 12000 }),
            userMessage([userText("Поправка. Сохрани пакет.")], {
              id: "msg_loginom_old_steer",
              created: startedAt + 20000,
            }),
            assistantMessage(
              outcome === "succeeded" ? [loginomSave(), textPart("prt_loginom_old_reply", reply)] : [loginomSave()],
              { id: "msg_loginom_old_corrected_step", created: startedAt + 36000 },
            ),
            {
              id: "msg_loginom_old_corrected_idle",
              type: "idle",
              outcome,
              metadata: hasStart ? { executionStartedAt: startedAt } : undefined,
              error: outcome === "failed" ? { type: "provider.error", message: error } : undefined,
              time: { created: startedAt + 37000 },
            },
            userMessage([userText("Выгрузи результат.")], { id: "msg_loginom_later_export", created: laterStart }),
            assistantMessage([loginomExport()], { id: "msg_loginom_later_step", created: laterStart + 8000 }),
            {
              id: "msg_loginom_later_idle",
              type: "idle",
              outcome: "succeeded",
              metadata: { executionStartedAt: laterStart },
              time: { created: laterStart + 9000 },
            },
          ],
        })

        const summaries = page.getByRole("button", { name: /^Готово за / })
        const labels = ["Готово за 9 секунд"]
        const read = page.locator('[data-timeline-part-id="prt_loginom_read"]')
        const save = page.locator('[data-timeline-part-id="prt_loginom_save"]')

        if (hasStart && outcome === "succeeded")
          labels.unshift("Готово за 37 секунд")

        await expect(summaries).toHaveText(labels)
        await expect(page.getByText(outcome === "failed" ? error : reply, { exact: true })).toBeVisible()

        if (hasStart && outcome === "succeeded") await summaries.first().click()

        await expect(read).toBeVisible()
        await expect(save).toBeVisible()
        await page.screenshot({
          path: testInfo.outputPath(`loginom-reopened-${outcome}-${hasStart}-${width}.png`),
          animations: "disabled",
        })
      })
    }

    test(`Loginom preserves markerless history after the first ${outcome} execution at ${width}px`, async ({
      page,
    }, testInfo) => {
      const started = 1700000120000
      const legacyLabel = "Готово за 13 секунд"
      const newLabel = "Готово за 37 секунд"

      const next = assistantMessage([], { id: "msg_loginom_first_execution_step", created: started + 36000 })

      const history: SessionMessageInfo[] = [
        userMessage([userText("Прочитай результат предыдущего сценария.")]),
        assistantMessage([loginomRead()], { created: 1700000012000 }),
      ]

      const storedSession = session({ time: { ...session().time, busy: started } })

      const timeline = await setupTimeline(page, {
        locale: "ru",
        viewport: { width, height: 850 },
        reducedMotion: true,
        settings: { newTimeline, timelineDetail: timelinePresets[2].value },
        sessions: [storedSession],
        sessionMessages: history,
      })

      const summaries = page.getByRole("button", { name: /^Готово за / })

      await expect(summaries).toHaveText([legacyLabel])

      const prompt = { sessionID, inboxID: "msg_loginom_first_execution" }

      await timeline.send([
        at(status("busy"), started),
        inboxEnqueued({ ...prompt, item: { type: "user", payload: { text: "Сохрани пакет." }, delivery: "steer" } }),
        at(inboxDelivered(prompt), started),
        stepStarted(next),
        ...partUpdated({ ...loginomSave(), messageID: next.id }),
        at(messageUpdated(next), started + 37000),
      ])
      await expect(page.getByText("Сохрани пакет.", { exact: true })).toBeVisible()
      await expect(summaries).toHaveText([legacyLabel])

      const succeeded = status("idle")

      if (succeeded.type !== "session.execution.succeeded") throw new Error("Expected a successful execution event")

      const terminal = { ...succeeded, created: started + 37000, metadata: { executionStartedAt: started } }

      await timeline.send(
        outcome === "succeeded"
          ? terminal
          : {
              ...terminal,
              type: "session.execution.failed",
              data: { sessionID, error: { type: "provider.error", message: "Test execution failure" } },
            },
      )

      if (outcome === "failed") await expect(page.getByText("Test execution failure", { exact: true })).toBeVisible()

      const labels = outcome === "succeeded" ? [legacyLabel, newLabel] : [legacyLabel]
      await expect(summaries).toHaveText(labels)
      await page.screenshot({
        path: testInfo.outputPath(`loginom-mixed-${outcome}-${width}.png`),
        animations: "disabled",
      })

      storedSession.time.busy = started + 60000

      history.push(
        userMessage([userText("Сохрани пакет.")], { id: prompt.inboxID, created: started }),
        assistantMessage([loginomSave()], { id: next.id, created: next.time.created }),
        {
          id: "msg_loginom_first_execution_idle",
          type: "idle",
          outcome,
          metadata: terminal.metadata,
          time: { created: terminal.created },
        },
      )
      await page.reload()
      await expect(summaries).toHaveText(labels)
    })
  }

  test(`Loginom folds every ordinary step in a long completed turn at ${width}px`, async ({ page }, testInfo) => {
    const labels = ["Альфа", "Бета", "Гамма", "Дельта", "Омега", "Альфа"]

    await setupTimeline(page, {
      locale: "ru",
      viewport: { width, height: 850 },
      settings: { newTimeline, timelineDetail: timelinePresets[2].value },
      messages: [
        userMessage(),
        assistantMessage(
          labels.map((label, index) =>
            toolPart(`prt_loginom_long_read_${index}`, "loginom_dock_node_read", "completed", {}, {
              metadata: {
                loginom: {
                  ...loginomReceipts.regions,
                  operationId: `read-${index}`,
                  node: { ...loginomReceipts.regions.node, guid: `node-${label}`, label },
                },
              },
            }),
          ),
          { created: 1700000036000 },
        ),
      ],
    })

    const summary = page.getByRole("button", { name: /^Готово за 37 секунд$/ })
    const steps = page.getByText(/^Прочитал результат узла «/)

    await expect(summary).toHaveText(
      "Готово за 37 секунд",
    )
    await expect(summary).toHaveAttribute("aria-expanded", "false")
    await expect(steps).toHaveCount(0)
    await page.screenshot({ path: testInfo.outputPath(`loginom-long-summary-${width}.png`), animations: "disabled" })

    await summary.click()
    await expect(summary).toHaveAttribute("aria-expanded", "true")
    await expect(steps).toHaveText(labels.map((label) => `Прочитал результат узла «${label}»`))
    await page.screenshot({ path: testInfo.outputPath(`loginom-long-expanded-${width}.png`), animations: "disabled" })

    await summary.click()
    await expect(steps).toHaveCount(0)
  })

  test(`Loginom keeps a Save rename in a closed turn at ${width}px`, async ({ page }, testInfo) => {
    await setupTimeline(page, {
      locale: "ru",
      viewport: { width, height: 850 },
      settings: { newTimeline, timelineDetail: timelinePresets[2].value },
      messages: [
        userMessage([userText("Сохрани пакет.")]),
        assistantMessage(
          [
            toolPart("prt_saved_rename", "loginom_dock_action_run", "completed", { action_key: "package.save_checkpoint" }, {
              metadata: { loginom: wireJson(receipts.saveGraph) },
            }),
            textPart("prt_saved_rename_answer", "Пакет сохранён."),
          ],
          { created: 1700000036000 },
        ),
      ],
    })

    const summary = page.getByRole("button", { name: /^Готово за 37 секунд$/ })
    const rename = page.getByText("В сохранённом пакете имя узла изменилось с «Слияние» на «Левое»", { exact: true })
    const repair = page.getByRole("button", { name: "Попросить исправить", exact: true })

    await expect(summary).toHaveAttribute("aria-expanded", "false")
    await expect(page.getByText("Пакет сохранён.", { exact: true })).toBeVisible()
    await expect(rename).toBeVisible()
    await expect(repair).toBeVisible()
    await expect(repair).toBeEnabled()
    await page.screenshot({ path: testInfo.outputPath(`loginom-closed-save-rename-${width}.png`), animations: "disabled" })
  })

  test(`Loginom completed turn at ${width}px`, async ({ page }, testInfo) => {
    const viewport = { width, height: 850 }

    const response = assistantMessage(
      [
        reasoningPart("prt_loginom_thought", "Проверю входные поля и пороги."),
        toolPart(
          "prt_loginom_output",
          "loginom_dock_node_wait",
          "completed",
          {},
          { metadata: { loginom: nodeOutput.sales } },
        ),
        toolPart("prt_loginom_export", "loginom_dock_node_apply", "completed", {}, {
          metadata: {
            loginom: {
              ...loginomReceipts.export,
              manualEdits: {
                edits: [{ kind: "node_renamed", guid: "sales", from: "Sales", to: "Продажи" }],
                omitted: 0,
              },
            },
          },
        }),
        loginomSave(),
        toolPart("prt_loginom_running", "loginom_dock_node_wait", "completed", {}, {
          metadata: { loginom: loginomReceipts.running },
        }),
        toolPart("prt_loginom_pending", "loginom_dock_node_status", "completed", {}, {
          metadata: { loginom: loginomReceipts.regions, loginomPending: true },
        }),
        toolPart("prt_loginom_help", "loginom_dock_action_describe", "completed", {}, {
          output: "Описание действия",
        }),
        textPart(
          "prt_loginom_answer",
          "Готово. Сценарий проверен.\n\n[ABC-анализ.csv](https://example.test/ABC.csv)",
        ),
      ],
      { created: 1700000036000 },
    )

    response.metadata = { ...response.metadata, instructionSources: ["api/loginom-profile"] }

    await setupTimeline(page, {
      locale: "ru",
      viewport,
      settings: { newTimeline, timelineDetail: timelinePresets[2].value },
      sessionMessages: [
        userMessage([userText("Построй сценарий ABC-анализа по продажам.")]),
        response,
        {
          id: "msg_loginom_permission_denied",
          type: "system",
          text: "Вы отклонили доступ к пакету.",
          metadata: { notice: "permission-replied" },
          time: { created: 1700000036500 },
        },
      ],
    })

    const summary = page.getByRole("button", { name: /^Готово за 37 секунд$/ })
    const answer = page.getByText("Готово. Сценарий проверен.")
    const result = page.getByRole("link", { name: "ABC-анализ.csv" })
    const manualEdit = page.getByText("Учёл ваши правки: переименовали «Sales» в «Продажи».", { exact: true })
    const permission = page.getByText("Вы отклонили доступ к пакету.", { exact: true })
    const scroller = page.locator('[data-slot="session-timeline-scroll"] .scroll-view__viewport')
    const scrollToTurnStart = () => scroller.evaluate((element) => (element.scrollTop = 0))

    const output = page.locator('[data-timeline-part-id="prt_loginom_output"]')
    const step = page.locator('[data-timeline-part-id="prt_loginom_save"]')

    const running = page.locator('[data-timeline-part-id="prt_loginom_running"]')
    const pending = page.locator('[data-timeline-part-id="prt_loginom_pending"]')

    await expect(summary).toHaveText(
      "Готово за 37 секунд",
    )
    await expect(summary).toHaveAttribute("aria-expanded", "false")

    // Only what the person may need stays outside: the file, the notices about their own edits and the answer.
    for (const folded of [output, step, running, pending]) await expect(folded).toHaveCount(0)
    await expect(answer).toBeVisible()
    await expect(result).toBeVisible()
    await expect(page.getByText("Учёл ваши инструкции", { exact: true })).toBeVisible()
    await expect(page.getByText("Готово за 37 секунд", { exact: true })).toHaveCount(1)
    await expect(manualEdit).toBeVisible()
    await expect(page.getByText(/^Учёл ваши правки/)).toHaveCount(1)
    await expect(permission).toBeVisible()
    await expect(page.getByRole("list", { name: "План", exact: true })).toHaveCount(0)
    await page.screenshot({ path: testInfo.outputPath(`loginom-summary-${width}.png`), animations: "disabled" })

    await expect(page.getByRole("button", { name: /^(Кратко|Подробно)$/ })).toHaveCount(0)
    await page.reload()
    await expect(summary).toHaveAttribute("aria-expanded", "false")
    await expect(step).toHaveCount(0)
    await summary.focus()
    await summary.press("Enter")
    await expect(step).toContainText("Сохранил «ABC-анализ.lgp»")
    await expect(answer).toBeVisible()
    await expect(result).toBeVisible()
    await scrollToTurnStart()
    await expect(summary).toHaveAttribute("aria-expanded", "true")
    await page.screenshot({ path: testInfo.outputPath(`loginom-expanded-${width}.png`), animations: "disabled" })

    await page.reload()
    await expect(step).toBeVisible()
    await scrollToTurnStart()
    await expect(summary).toHaveAttribute("aria-expanded", "true")
    await summary.click()
    await expect(summary).toHaveAttribute("aria-expanded", "false")

    for (const folded of [output, step, running, pending]) await expect(folded).toHaveCount(0)
    await expect(answer).toBeVisible()
    await expect(result).toBeVisible()
  })
}

test("a shell notice opens the Loginom summary only to show its call", async ({ page }) => {
  await setupTimeline(page, {
    sessionMessages: [
      userMessage(),
      assistantMessage([
        loginomRead(),
        toolPart(
          "prt_loginom_shell",
          "shell",
          "completed",
          { command: "bun serve.ts" },
          {
            output: "listening",
            metadata: { shellID: "shell_loginom", status: "running" },
          },
        ),
      ]),
      {
        id: "msg_1002_shell_finished",
        type: "synthetic",
        text: '<shell id="shell_loginom" state="completed" command="bun serve.ts">\nlistening\n</shell>',
        description: "bun serve.ts",
        metadata: { source: "shell", shellID: "shell_loginom", state: "completed" },
        time: { created: 1700000003000 },
      },
    ],
  })

  const summary = page.getByRole("button", { name: /^Done in / })
  const notice = page.getByRole("button", { name: /^Shell finished/ })
  const call = page.locator('[data-timeline-part-id="prt_loginom_shell"]')

  await expect(summary).toHaveAttribute("aria-expanded", "false")
  await expect(call).toHaveCount(0)
  await notice.click()
  await expect(call).toBeInViewport()
  // The shell call folds under the closing line with the other steps, so showing it opens the line.
  await expect(summary).toHaveAttribute("aria-expanded", "true")
})

test("a Loginom help call without a receipt stays reachable under the closing line", async ({ page }) => {
  await setupTimeline(page, {
    settings: { timelineDetail: timelinePresets[2].value },
    messages: [
      userMessage([userText("Describe the available action.")]),
      assistantMessage([
        toolPart("prt_loginom_help_only", "loginom_dock_action_describe", "completed", {}, {
          output: "Action documentation",
        }),
        textPart("prt_loginom_help_reply", "Here is the action description."),
      ]),
    ],
  })

  const activity = page.locator('[data-timeline-part-ids="prt_loginom_help_only"]')
  await page.getByRole("button", { name: /^Done in / }).click()
  await expect(activity).toBeVisible()
  await expect(page.getByText("Here is the action description.")).toBeVisible()
})

test("an OpenCode turn keeps its native tools and reply", async ({ page }) => {
  await setupTimeline(page, {
    messages: [
      userMessage([userText("Read the notes.")]),
      assistantMessage([
        toolPart("prt_native_read", "read", "completed", { path: "notes.md" }),
        textPart("prt_native_reply", "The notes are ready."),
      ]),
    ],
  })

  const tools = page.locator('[data-timeline-part-ids="prt_native_read"]')
  await expect(tools.getByRole("button")).toHaveAccessibleName(/read/i)
  await expect(page.getByText("The notes are ready.")).toBeVisible()
  await expect(page.getByRole("button", { name: /^Worked / })).toHaveCount(0)
})

const readTool = "loginom_dock_node_read"

const writeTool = "loginom_dock_node_apply"

const decodeRetry = Schema.decodeUnknownSync(
  Schema.Struct({
    id: Schema.String,
    text: Schema.String,
    metadata: Schema.Struct({
      displayText: Schema.String,
      loginomRetry: Schema.String,
      loginomRetryMessage: Schema.optional(Schema.String),
      comments: Schema.mutable(Schema.Array(Schema.String)),
      attachments: Schema.mutable(Schema.Array(Schema.String)),
    }),
  }),
)

const readyConnection = {
  ok: true,
  value: {
    revision: 1,
    generation: 2,
    state: "ready",
    failed: false,
    url: "https://loginom.test/",
    username: "operator",
    folder: "/user",
    hasPassword: true,
  },
}

const retryReadInput = { source_operation_id: "configure-orders", execution: "existing", read: { ports: [0] } }

const retryReadNode = { guid: "orders", label: "Orders", type: "imports.text" }

const readReceipt = { v: 1, operationId: "new-read", kind: "read", phase: "read", node: retryReadNode }

const runningRead = { loginomPending: true, loginom: { ...readReceipt, state: "running" } }

const completedRead = { loginom: { ...readReceipt, state: "settled", status: "SUCCEEDED" } }

function retryReadHistory(): SessionMessageInfo[] {
  const secret = "Bearer must-not-copy /private/example.lgp password=do-not-copy"

  const failedRead = (attempt: number) =>
    toolPart(
      attempt === 1 ? "prt_loginom_read_first" : "prt_loginom_read_second",
      readTool,
      "error",
      { ...retryReadInput, read: attempt === 1 ? undefined : retryReadInput.read, operation_id: `read-${attempt}` },
      {
        error: secret,
        metadata: {
          loginom: {
            v: 1,
            operationId: `read-${attempt}`,
            kind: "read",
            state: "settled",
            status: "FAILED",
            phase: "read",
            node: retryReadNode,
            readSelection: { ports: [0], variablePorts: [] },
          },
        },
      },
    )

  return [
    userMessage(),
    assistantMessage([failedRead(1)]),
    assistantMessage(
      [failedRead(2), toolPart("prt_inventory_read", readTool, "completed", { source_operation_id: "inventory" })],
      { id: "msg_loginom_parallel_step" },
    ),
  ]
}

function retryReadPart(metadata: Record<string, JsonValue>, execution = retryReadInput.execution) {
  return toolPart(
    "prt_loginom_read_retry",
    readTool,
    "completed",
    { ...retryReadInput, execution, operation_id: "new-read", budget_ms: 10_000 },
    { metadata },
  )
}

test("Loginom: a retry with a new operation ID needs a matching terminal receipt", async ({ page, context }) => {
  const history = retryReadHistory()
  let retries = 0
  let retryID: string | undefined
  await context.grantPermissions(["clipboard-read", "clipboard-write"])

  const timeline = await setupTimeline(page, {
    locale: "ru",
    viewport: { width: 1280, height: 860 },
    tabs: [sessionID],
    pageMessages: () => ({ items: history }),
    onRpc: ({ rpcID, method }) =>
      rpcID === "loginom.connection" && method === "probe" ? { output: { reachable: true } } : undefined,
    onPrompt({ body }) {
      retries++
      const prompt = decodeRetry(body)
      retryID = prompt.id
      expect(prompt.text).toContain(readTool)
      expect(prompt.metadata.displayText).toBe("Запрос на повтор отправлен")
      expect(prompt.metadata.loginomRetry).toBe("prt_loginom_read_second")
      expect(prompt.metadata.loginomRetryMessage).toBe("msg_loginom_parallel_step")
      const retryMessage = userMessage([], { id: prompt.id, created: 1700000004000 })
      retryMessage.text = prompt.text
      retryMessage.metadata = prompt.metadata
      history.push(retryMessage)
    },
  })

  const block = page.locator("section").filter({ has: page.getByRole("heading", { name: "Шаг не выполнен" }) })
  const retry = block.getByRole("button", { name: "Повторить шаг" })
  await expect(retry).toBeEnabled()
  await expect(retry).toBeInViewport()

  const attention = page
    .locator("[data-titlebar-tab]:visible")
    .getByRole("img", { name: "Шаг Loginom требует внимания" })

  await expect(attention).toBeVisible()
  await block.getByRole("button", { name: "Скопировать текст ошибки" }).click()
  await expect
    .poll(() => page.evaluate(() => navigator.clipboard.readText()))
    .toBe("Loginom не завершил чтение после нескольких попыток.\nLOGINOM_READ_FAILED")
  await page.screenshot({ path: test.info().outputPath("step-failed-1280.png"), animations: "disabled" })

  const response = page.waitForResponse(
    (candidate) => new URL(candidate.url()).pathname === `/api/session/${sessionID}/prompt`,
  )

  await retry.click()
  expect((await response).ok()).toBe(true)
  expect(retries).toBe(1)
  const pending = page.getByText("Ждём результат повтора…", { exact: true })
  const succeeded = page.getByText("Вы повторили шаг", { exact: true })
  await expect(pending).toBeVisible()
  await expect(succeeded).toHaveCount(0)
  await expect(attention).toBeVisible()
  await page.reload()
  await expect(page.getByText("Запрос на повтор отправлен", { exact: true })).toBeVisible()
  await expect(pending).toBeVisible()
  await expect(attention).toBeVisible()

  const result = { id: "msg_loginom_retried", parentID: retryID, created: 1700000005000 }
  const step = assistantMessage([], result)
  const read = retryReadPart(runningRead)
  await timeline.transport.waitForConnection()
  // The read step ends with tool-calls; the turn then ends with a text step while the receipt is still pending.
  await timeline.send([
    stepStarted(step),
    ...partUpdated({ ...read, messageID: result.id }),
    messageUpdated({ ...step, finish: "tool-calls" }),
  ])
  const answered = { id: "msg_loginom_retried_answer", parentID: retryID, created: 1700000005500 }
  const answer = assistantMessage([], answered)
  const note = textPart("prt_loginom_retried_answer", "Чтение ещё выполняется.", answered.id)
  await timeline.send([stepStarted(answer), ...partUpdated(note), messageUpdated(answer)])
  await page.locator(`[data-timeline-row="TurnPresentation"][data-message-id="${retryID}"]`).getByRole("button", { name: /^Готово за / }).click()
  await expect(pending).toBeVisible()
  await expect(succeeded).toHaveCount(0)
  await expect(attention).toBeVisible()

  const poll = toolPart(
    "prt_loginom_read_poll",
    "loginom_dock_node_wait",
    "completed",
    { operation_id: "new-read" },
    { metadata: completedRead },
  )

  const waited = { id: "msg_loginom_retried_wait", parentID: retryID, created: 1700000006000 }
  const wait = assistantMessage([], waited)
  const pollEvents = [stepStarted(wait), ...partUpdated({ ...poll, messageID: waited.id }), messageUpdated(wait)]
  history.push(
    { ...assistantMessage([read], result), finish: "tool-calls" },
    assistantMessage([note], answered),
    assistantMessage([poll], waited),
  )
  await timeline.send(pollEvents)
  await expect(succeeded).toBeVisible()
  const receiptRow = page.locator('[data-timeline-part-id="prt_loginom_read_poll"]')
  await expect(receiptRow.getByText("Вы повторили шаг", { exact: true })).toBeVisible()
  await expect(block).toHaveCount(0)
  await expect(attention).toHaveCount(0)

  const followUp = "Следующее сообщение после повтора"
  const followUpID = "msg_loginom_follow_up"
  history.push(userMessage([userText(followUp)], { id: followUpID, created: 1700000007000 }))
  await timeline.send([
    inboxEnqueued({
      sessionID,
      inboxID: followUpID,
      item: { type: "user", delivery: "queue", payload: { text: followUp } },
    }),
    inboxDelivered({ sessionID, inboxID: followUpID }),
  ])
  await expect(page.getByText(followUp, { exact: true })).toBeVisible()
  await expect(receiptRow.getByText("Вы повторили шаг", { exact: true })).toBeVisible()
  await page.reload()
  await expect(page.getByText(followUp, { exact: true })).toBeVisible()
  await expect(receiptRow.getByText("Вы повторили шаг", { exact: true })).toBeVisible()
  await expect(succeeded).toHaveCount(1)
})

const unconfirmedReadResults: { reason: string; metadata: Record<string, JsonValue>; execution?: string }[] = [
  { reason: "a result without a receipt", metadata: {} },
  {
    reason: "a receipt for another node",
    metadata: { loginom: { ...completedRead.loginom, node: { ...retryReadNode, guid: "another-node" } } },
  },
  {
    reason: "a receipt for another operation kind",
    metadata: { loginom: { ...completedRead.loginom, kind: "execute" } },
  },
  { reason: "a result with another execution mode", metadata: completedRead, execution: "execute" },
]

for (const { reason, metadata, execution } of unconfirmedReadResults) {
  test(`Loginom: ${reason} cannot confirm a retry with a new operation ID`, async ({ page }) => {
    const retry = userMessage([userText("Запрос на повтор отправлен")], {
      id: "msg_loginom_retry_request",
      created: 1700000004000,
    })

    retry.metadata = {
      displayText: "Запрос на повтор отправлен",
      loginomRetry: "prt_loginom_read_second",
      loginomRetryMessage: "msg_loginom_parallel_step",
    }

    const result = assistantMessage([retryReadPart(metadata, execution)], {
      id: "msg_loginom_retried",
      parentID: retry.id,
      created: 1700000005000,
    })

    await setupTimeline(page, {
      locale: "ru",
      tabs: [sessionID],
      sessionMessages: [...retryReadHistory(), retry, result],
    })

    await expect(page.getByText("После повтора выполнение шага не подтверждено.")).toBeVisible()
    await expect(page.getByText("Вы повторили шаг", { exact: true })).toHaveCount(0)
    await expect(
      page.locator("[data-titlebar-tab]:visible").getByRole("img", { name: "Шаг Loginom требует внимания" }),
    ).toBeVisible()
  })
}

for (const width of [1440, 390]) {
  test(`focus after actions: holds focus while checking the failed step connection at ${width}px`, async ({ page }, testInfo) => {
    const probe = Promise.withResolvers<void>()
    let holdProbe = false
    await setupTimeline(page, {
      locale: "ru",
      viewport: { width, height: 900 },
      reducedMotion: true,
      messages: [
        userMessage(),
        assistantMessage([
          toolPart("prt_connection_read_first", readTool, "error", {}),
          toolPart("prt_connection_read_second", readTool, "error", {}),
        ]),
      ],
      async onRpc({ rpcID, method }) {
        if (rpcID !== "loginom.connection" || method !== "probe") return

        if (holdProbe) await probe.promise

        return { output: { reachable: true } }
      },
    })
    const card = page.getByRole("group", { name: "Шаг не выполнен", exact: true })
    const button = card.getByRole("button", { name: "Проверить подключение", exact: true })
    await expect(card.getByRole("button", { name: "Повторить шаг", exact: true })).toBeEnabled()

    try {
      holdProbe = true
      await button.press("Enter")
      await expect(button).toBeDisabled()
      expect.soft(await card.evaluate((element) => element === document.activeElement)).toBe(true)
      expect.soft(await focusedAXNode(page)).toEqual({ role: "group", name: "Шаг не выполнен" })
      await page.screenshot({ path: testInfo.outputPath(`check-connection-focus-${width}.png`), animations: "disabled" })

      probe.resolve()
      await expect(button).toBeEnabled()
      await expect(button).toBeFocused()
      expect(await focusedAXNode(page)).toEqual({ role: "button", name: "Проверить подключение" })
    } finally {
      probe.resolve()
    }
  })

  test(`focus after actions: holds focus while retrying a failed read at ${width}px`, async ({ page }, testInfo) => {
    const probe = Promise.withResolvers<boolean>()
    const prompt = Promise.withResolvers<void>()
    let holdProbe = false

    await setupTimeline(page, {
      locale: "ru",
      viewport: { width, height: 900 },
      reducedMotion: true,
      messages: [
        userMessage(),
        assistantMessage([
          toolPart("prt_connection_read_first", readTool, "error", {}),
          toolPart("prt_connection_read_second", readTool, "error", {}),
        ]),
      ],
      async onRpc({ rpcID, method }) {
        if (rpcID === "loginom.connection" && method === "probe")
          return { output: { reachable: holdProbe ? await probe.promise : true } }
      },
    })
    await page.route((url) => url.pathname === `/api/session/${sessionID}/prompt`, async (route) => {
      await prompt.promise
      await route.fulfill({ status: 503, json: { message: "Temporary prompt refusal" } })
    })

    const retry = page.getByRole("button", { name: "Повторить шаг", exact: true })

    const card = page.locator("section").filter({
      has: page.getByRole("heading", { name: "Шаг не выполнен", exact: true }),
    })

    const focusedCard = card.and(page.locator(":focus"))
    await expect(retry).toBeEnabled()

    try {
      holdProbe = true
      await retry.press("Enter")
      await expect(retry).toBeDisabled()
      expect.soft(await focusedCard.count()).toBe(1)

      holdProbe = false
      probe.resolve(true)
      await expect(page.getByText("Ждём результат повтора…", { exact: true })).toBeVisible()
      expect.soft(await focusedCard.count()).toBe(1)
      await page.screenshot({ path: testInfo.outputPath(`retry-focus-${width}.png`), animations: "disabled" })

      prompt.resolve()
      await expect(page.getByText("Не удалось отправить запрос на повтор шага.", { exact: true })).toBeVisible()
      await expect(retry).toBeEnabled()
      await expect(retry).toBeFocused()
    } finally {
      holdProbe = false
      probe.resolve(false)
      prompt.resolve()
    }
  })
}

test("Loginom: retry waits for a live connection even when Host status is ready", async ({ page }, testInfo) => {
  let reachable = false
  let probes = 0
  const prompts: string[] = []

  await setupTimeline(page, {
    locale: "ru",
    viewport: { width: 390, height: 844 },
    messages: [
      userMessage(),
      assistantMessage([
        toolPart("prt_connection_read_first", readTool, "error", {}),
        toolPart("prt_connection_read_second", readTool, "error", {}),
      ]),
    ],
    onRpc({ rpcID, method }) {
      if (rpcID !== "loginom.connection") return

      if (method === "status") return { output: readyConnection }

      if (method !== "probe") return

      probes++

      return { output: { reachable } }
    },
    onPrompt: ({ body }) => void prompts.push(decodeRetry(body).metadata.loginomRetry),
  })

  const retry = page.getByRole("button", { name: "Повторить шаг", exact: true })
  const check = page.getByRole("button", { name: "Проверить подключение", exact: true })

  await expect(page.getByText("Loginom пока не готов.", { exact: true })).toBeVisible()
  await expect(retry).toBeDisabled()
  await page.screenshot({ path: testInfo.outputPath("loginom-disconnected-390.png") })

  const checkedBefore = probes
  await check.click()
  await expect.poll(() => probes).toBeGreaterThan(checkedBefore)
  await expect(page.getByText("Loginom пока не готов.", { exact: true })).toBeVisible()
  await expect(retry).toBeDisabled()
  expect(prompts).toEqual([])

  reachable = true
  await check.click()
  await expect(page.getByText("Loginom отвечает.", { exact: true })).toBeVisible()
  await expect(retry).toBeEnabled()
  reachable = false
  await retry.click()
  await expect(page.getByText("Loginom пока не готов.", { exact: true })).toBeVisible()
  await expect(retry).toBeDisabled()
  expect(prompts).toEqual([])

  reachable = true
  await check.click()
  await expect(retry).toBeEnabled()
  const beforeRetry = probes
  await retry.click()
  await expect.poll(() => prompts).toEqual(["prt_connection_read_second"])
  expect(probes).toBeGreaterThan(beforeRetry)
})

for (const count of [1, 2]) {
  test(`Loginom: unknown Execute needs a check after ${count} failure(s)`, async ({ page }) => {
    const operationId = "execute-unknown"

    const loginom = Schema.decodeUnknownSync(Schema.MutableJson)(
      decodeLoginomMetadata(undefined, undefined, {
        operationId,
        state: "settled",
        step: {
          outcome: "check_required",
          reason: "unknown_write",
          retryAvailable: false,
          persistence: "unknown",
          save: null,
        },
      }),
    )

    let checks = 0
    await setupTimeline(page, {
      locale: "ru",
      messages: [
        userMessage(),
        assistantMessage(
          Array.from({ length: count }, (_, attempt) =>
            toolPart(
              `prt_exec_${attempt}`,
              readTool,
              "error",
              { execution: "execute", source_operation_id: "configured-node", operation_id: operationId },
              { metadata: { loginom } },
            ),
          ),
        ),
      ],
      onRpc({ rpcID, method, body }) {
        if (rpcID === "loginom.connection" && method === "probe") return { output: { reachable: true } }

        if (rpcID !== "loginom.write-outcome" || method !== "check") return

        expect(body).toMatchObject({ input: { sessionID, operationId } })
        checks++

        return { output: { status: "unknown", operationId } }
      },
    })

    await expect(page.getByText("Loginom отвечает.")).toBeVisible()
    const check = page.getByRole("button", { name: "Проверить состояние", exact: true })
    const retry = page.getByRole("button", { name: "Повторить шаг", exact: true })
    await expect(check).toBeEnabled()
    await expect(retry).toBeDisabled()
    await check.click()
    await expect(page.getByText("Узнать, сработал ли шаг, не удалось. Напишите «продолжай»: агент посмотрит на схему и доделает недостающее.")).toBeVisible()
    await expect(retry).toBeDisabled()
    expect(checks).toBe(1)
  })
}

test("Loginom: counts distinct terminal failures of the same asynchronous read", async ({ page }, testInfo) => {
  const args = { source_operation_id: "configured-node" }
  const node = { guid: "source-guid", label: "Импорт", type: "imports.text" }

  const projected = (operationId: string, state: "running" | "settled") =>
    Schema.decodeUnknownSync(Schema.MutableJson)({
      v: 1,
      operationId,
      state,
      kind: "read",
      phase: "read",
      node,
      readSelection: { ports: [0], variablePorts: [] },
      ...(state === "settled" && { status: "FAILED" }),
    })

  const start = (operationId: string) =>
    toolPart(
      `prt_start_${operationId}`,
      readTool,
      "completed",
      {
        ...args,
        execution: operationId === "read-1" ? undefined : "existing",
        read: operationId === "read-1" ? undefined : { ports: [0] },
        operation_id: operationId,
      },
      {
        metadata: { loginom: projected(operationId, "running"), loginomPending: true },
      },
    )

  const poll = (partID: string, operationId: string) =>
    toolPart(
      partID,
      "loginom_dock_node_wait",
      "error",
      { operation_id: operationId },
      {
        metadata: { loginom: projected(operationId, "settled") },
      },
    )

  const history: SessionMessageInfo[] = [
    userMessage(),
    assistantMessage([
      start("read-1"),
      poll("prt_poll_first", "read-1"),
      start("read-2"),
      poll("prt_late_first", "read-1"),
    ]),
  ]

  await setupTimeline(page, {
    locale: "ru",
    viewport: { width: 1280, height: 860 },
    tabs: [sessionID],
    pageMessages: () => ({ items: history }),
    onRpc: ({ rpcID, method }) =>
      rpcID === "loginom.connection" && method === "probe" ? { output: { reachable: true } } : undefined,
  })

  const retry = page.getByRole("button", { name: "Повторить шаг", exact: true })

  const attention = page
    .locator("[data-titlebar-tab]:visible")
    .getByRole("img", { name: "Шаг Loginom требует внимания" })

  await expect(page.locator('[data-timeline-part-id="prt_late_first"]')).toBeVisible()
  await expect(retry).toHaveCount(0)
  await expect(attention).toHaveCount(0)

  history[1] = assistantMessage([
    start("read-1"),
    poll("prt_poll_first", "read-1"),
    toolPart("prt_interleaved_read", readTool, "completed", { source_operation_id: "inventory" }),
    start("read-2"),
    poll("prt_poll_second", "read-2"),
    poll("prt_late_first", "read-1"),
    toolPart("prt_unrelated_read", readTool, "completed", { source_operation_id: "customers" }),
  ])
  await page.reload()
  await expect(page.getByRole("heading", { name: "Шаг не выполнен", exact: true })).toBeVisible()
  await expect(retry).toBeEnabled()
  await expect(attention).toBeVisible()
  await page.screenshot({ path: testInfo.outputPath("step-failed-1280.png"), animations: "disabled" })

  await page.setViewportSize({ width: 390, height: 844 })
  await expect(retry).toBeInViewport()
  await page.screenshot({ path: testInfo.outputPath("step-failed-390.png"), animations: "disabled" })
})

for (const scenario of ["competing rejection", "receiptless timeout", "repeated receiptless timeout"]) {
  test(`Loginom: offers the original read after a ${scenario}`, async ({ page }, testInfo) => {
    const outputs = { ports: [0], variablePorts: [] }
    const readSelection = { ...outputs, defaults: outputs }
    const read = { source_operation_id: "orders" }

    const receipt = (operationId: string, state: "running" | "settled") => ({
      v: 1,
      operationId,
      state,
      kind: "read",
      attempt: 1,
      readSelection,
      ...(state === "settled" && { status: "FAILED" }),
    })

    const timedOut = scenario !== "competing rejection"
    const bothTimedOut = scenario === "repeated receiptless timeout"

    const first = toolPart(
      "prt_source_first",
      readTool,
      "error",
      { ...read, operation_id: "first" },
      timedOut ? { error: "LOGINOM_RUNTIME_TIMEOUT" } : { metadata: { loginom: receipt("first", "settled") } },
    )

    const retryInput = { ...read, operation_id: "second", read: { ports: [0] } }

    const second = bothTimedOut
      ? toolPart("prt_source_second", readTool, "error", retryInput, { error: "LOGINOM_RUNTIME_TIMEOUT" })
      : toolPart("prt_source_second", readTool, "completed", retryInput, {
          metadata: { loginom: receipt("second", "running"), loginomPending: true },
        })

    const competing = toolPart(
      "prt_source_competing",
      readTool,
      "completed",
      { source_operation_id: "inventory", operation_id: "competing" },
      { metadata: { loginom: { ...receipt("second", "running"), phase: "request_rejected" }, loginomPending: true } },
    )

    const settled = toolPart(
      "prt_source_settled",
      "loginom_dock_node_wait",
      "error",
      { operation_id: "second" },
      { metadata: { loginom: receipt("second", "settled") } },
    )

    const requested = Promise.withResolvers<string>()
    const parts = [first, second]

    if (!timedOut) parts.push(competing)

    if (!bothTimedOut) parts.push(settled)

    await setupTimeline(page, {
      locale: "ru",
      viewport: { width: 1280, height: 860 },
      tabs: [sessionID],
      messages: [userMessage(), assistantMessage(parts)],
      onRpc: ({ rpcID, method }) =>
        rpcID === "loginom.connection" && method === "probe" ? { output: { reachable: true } } : undefined,
      onPrompt: ({ body }) => requested.resolve(decodeRetry(body).metadata.loginomRetry),
    })

    await expect(page.getByRole("heading", { name: "Шаг не выполнен", exact: true })).toBeVisible()
    const retry = page.getByRole("button", { name: "Повторить шаг", exact: true })
    await expect(retry).toBeEnabled()
    await page.screenshot({ path: testInfo.outputPath("step-failed-1280.png"), animations: "disabled" })
    await page.setViewportSize({ width: 390, height: 844 })
    await expect(retry).toBeInViewport()
    await page.screenshot({ path: testInfo.outputPath("step-failed-390.png"), animations: "disabled" })
    await retry.click()
    expect(await requested.promise).toBe("prt_source_second")
  })
}

test("Loginom: parallel read confirmation keeps timeouts of distinct reads separate", async ({ page }, testInfo) => {
  const source = { source_operation_id: "orders" }

  const confirmed = toolPart(
    "prt_read_confirmed",
    readTool,
    "completed",
    { ...source, operation_id: "confirmed", read: { ports: [1] } },
    {
      metadata: {
        loginom: {
          v: 1,
          operationId: "confirmed",
          state: "settled",
          status: "SUCCEEDED",
          kind: "read",
          readSelection: { ports: [1], variablePorts: [], defaults: { ports: [0, 1], variablePorts: [] } },
        },
      },
    },
  )

  const error = { error: "LOGINOM_RUNTIME_TIMEOUT" }
  const all = toolPart("prt_read_all", readTool, "error", { ...source, operation_id: "all" }, error)

  const subset = toolPart(
    "prt_read_subset",
    readTool,
    "error",
    { ...source, operation_id: "subset", read: { ports: [0] } },
    error,
  )

  await setupTimeline(page, {
    messages: [
      userMessage(),
      assistantMessage([all]),
      assistantMessage([subset, confirmed], { id: "msg_parallel_reads", created: 1700000003000 }),
      assistantMessage([textPart("prt_parallel_reads_answer", "Чтение завершилось, ход продолжился.")], {
        id: "msg_parallel_reads_answer",
        created: 1700000005000,
      }),
    ],
    locale: "ru",
    viewport: { width: 1280, height: 860 },
    tabs: [sessionID],
    onRpc: ({ rpcID, method }) =>
      rpcID === "loginom.connection" && method === "probe" ? { output: { reachable: true } } : undefined,
  })

  await expect(page.getByText("Чтение завершилось, ход продолжился.", { exact: true })).toBeVisible()
  await page.getByRole("button", { name: /^Готово за / }).click()
  // The opened closing line shows its groups already expanded; the person can still close and reopen one.
  const reads = page.getByRole("button", { name: "Использовано 2 loginom_dock_node_read", exact: true })
  await expect(reads).toHaveAttribute("aria-expanded", "true")
  await reads.click()
  await expect(reads).toHaveAttribute("aria-expanded", "false")
  await reads.click()
  await expect(page.locator('[data-timeline-part-id="prt_read_all"]')).toBeVisible()
  await expect(page.locator('[data-timeline-part-id="prt_read_subset"]')).toBeVisible()
  await expect(page.getByRole("heading", { name: "Шаг не выполнен", exact: true })).toHaveCount(0)
  await expect(page.getByRole("button", { name: "Повторить шаг", exact: true })).toHaveCount(0)
  await page.screenshot({ path: testInfo.outputPath("distinct-reads-1280.png"), animations: "disabled" })

  await page.setViewportSize({ width: 390, height: 844 })
  await expect(page.locator('[data-timeline-part-id="prt_read_subset"]')).toBeVisible()
  await expect(page.getByRole("heading", { name: "Шаг не выполнен", exact: true })).toHaveCount(0)
  await expect(page.getByRole("button", { name: "Повторить шаг", exact: true })).toHaveCount(0)
  await page.screenshot({ path: testInfo.outputPath("distinct-reads-390.png"), animations: "disabled" })
})

test("Loginom: a late Execute receipt keeps distinct reads separate", async ({ page }, testInfo) => {
  const source = { source_operation_id: "orders" }
  const error = { error: "LOGINOM_RUNTIME_TIMEOUT" }
  const running = { v: 1, operationId: "execute", state: "running", kind: "read" }

  const settled = {
    ...running,
    state: "settled",
    status: "SUCCEEDED",
    readSelection: { ports: [1], variablePorts: [], defaults: { ports: [0, 1], variablePorts: [] } },
  }

  const answer = "Ход продолжился после квитанции Execute."

  await setupTimeline(page, {
    messages: [
      userMessage(),
      assistantMessage([toolPart("prt_execute_all", readTool, "error", { ...source, operation_id: "all" }, error)]),
      assistantMessage(
        [
          toolPart(
            "prt_execute_start",
            readTool,
            "completed",
            { ...source, execution: "execute", operation_id: "execute", read: { ports: [1] } },
            { metadata: { loginom: running, loginomPending: true } },
          ),
        ],
        { id: "msg_execute_start", created: 1700000003000 },
      ),
      assistantMessage(
        [
          toolPart("prt_execute_subset", readTool, "error", { ...source, read: { ports: [0] } }, error),
          toolPart(
            "prt_execute_wait",
            "loginom_dock_node_wait",
            "completed",
            { operation_id: "execute" },
            { metadata: { loginom: settled } },
          ),
        ],
        { id: "msg_execute_wait", created: 1700000005000 },
      ),
      assistantMessage([textPart("prt_execute_answer", answer)], {
        id: "msg_execute_answer",
        created: 1700000007000,
      }),
    ],
    locale: "ru",
    viewport: { width: 1280, height: 860 },
    tabs: [sessionID],
    onRpc: ({ rpcID, method }) =>
      rpcID === "loginom.connection" && method === "probe" ? { output: { reachable: true } } : undefined,
  })

  const result = page.getByText(answer, { exact: true })
  const attention = page.getByRole("img", { name: "Шаг Loginom требует внимания", exact: true })
  const failure = page.getByRole("heading", { name: "Шаг не выполнен", exact: true })
  await expect(result).toBeVisible()
  await expect(attention).toHaveCount(0)
  await expect(failure).toHaveCount(0)
  await page.screenshot({ path: testInfo.outputPath("execute-receipt-1280.png"), animations: "disabled" })
  await page.setViewportSize({ width: 390, height: 844 })
  await expect(result).toBeVisible()
  await expect(failure).toHaveCount(0)
  await page.screenshot({ path: testInfo.outputPath("execute-receipt-390.png"), animations: "disabled" })
})

test("Loginom: marks a failed conversation in the Desktop project sidebar", async ({ page }, testInfo) => {
  const title = "Чтение с ошибкой"
  const otherTitle = "Другой разговор"
  const error = { error: "LOGINOM_RUNTIME_TIMEOUT" }
  const input = { source_operation_id: "orders" }

  const messages = [
    userMessage(),
    assistantMessage([toolPart("prt_sidebar_first_read", readTool, "error", input, error)]),
    assistantMessage([toolPart("prt_sidebar_second_read", readTool, "error", input, error)], {
      id: "msg_sidebar_second_read",
      created: 1700000003000,
    }),
  ]

  const workspace = await mockWorkspace(page, {
    name: "Отчёты",
    project: { id: "proj_recovery" },
    sessions: [
      { id: sessionID, title },
      { id: "ses_other_recovery", title: otherTitle },
    ],
    pageMessages: (id) => ({ items: id === sessionID ? messages : [] }),
    seed: { locale: "ru", storage: { "opencode.e2e.loginom-navigation": "1" } },
    onRpc: ({ rpcID, method }) =>
      rpcID === "loginom.connection" && method === "probe" ? { output: { reachable: true } } : undefined,
  })

  await page.setViewportSize({ width: 1280, height: 860 })
  await page.goto(
    `/e2e/utils/settings-wsl.html?${new URLSearchParams({
      server: workspace.server,
      mode: "stopped",
      path: sessionHref(sessionID, "sidecar"),
    })}`,
  )

  const projects = page.getByRole("navigation", { name: "Навигация по разговорам", exact: true })
  const row = projects.getByRole("button", { name: /^Чтение с ошибкой/ })
  const other = projects.getByRole("button", { name: otherTitle, exact: true })
  await expect(page.getByRole("heading", { name: "Шаг не выполнен", exact: true })).toBeVisible()
  await expect(row).toBeVisible()
  await expect(other).toBeVisible()
  await expect(row.getByText(title, { exact: true })).toHaveAttribute("title", title)
  await expect(row.getByRole("img", { name: "Шаг Loginom требует внимания", exact: true })).toBeVisible()
  await expect(other.getByRole("img", { name: "Шаг Loginom требует внимания", exact: true })).toHaveCount(0)
  await page.screenshot({ path: testInfo.outputPath("desktop-recovery-sidebar.png"), animations: "disabled" })
})

test("Loginom: an unknown write survives unrelated success and the next user message", async ({ page }) => {
  const operationId = "execute-unknown"

  const receipt = Schema.decodeUnknownSync(Schema.MutableJson)(
    decodeLoginomMetadata(undefined, undefined, {
      operationId,
      state: "settled",
      step: {
        outcome: "check_required",
        reason: "unknown_write",
        retryAvailable: false,
        persistence: "unknown",
        save: null,
      },
    }),
  )

  const history: SessionMessageInfo[] = [
    userMessage(),
    assistantMessage([
      toolPart(
        "prt_retained_execute",
        readTool,
        "error",
        { execution: "execute", operation_id: operationId },
        {
          metadata: { loginom: receipt },
        },
      ),
      toolPart(
        "prt_observe_after_execute",
        "loginom_dock_workspace_observe",
        "completed",
        {},
        {
          metadata: {
            loginom: { v: 1, operationId: "observe-1", kind: "read", state: "settled", status: "SUCCEEDED" },
          },
        },
      ),
    ]),
  ]

  let checks = 0
  await setupTimeline(page, {
    locale: "ru",
    tabs: [sessionID],
    pageMessages: () => ({ items: history }),
    onRpc({ rpcID, method, body }) {
      if (rpcID === "loginom.connection" && method === "probe") return { output: { reachable: true } }

      if (rpcID !== "loginom.write-outcome" || method !== "check") return

      expect(body).toMatchObject({ input: { sessionID, operationId } })
      checks++

      return { output: { status: "unknown", operationId } }
    },
  })

  const check = page.getByRole("button", { name: "Проверить состояние", exact: true })

  const attention = page
    .locator("[data-titlebar-tab]:visible")
    .getByRole("img", { name: "Шаг Loginom требует внимания" })

  await expect(check).toBeEnabled()
  await expect(attention).toBeVisible()

  const followUp = "Обычное сообщение после проверки"
  const followUpID = "msg_follow_up_unknown"
  history.push(userMessage([userText(followUp)], { id: followUpID, created: 1700000007000 }))
  await page.reload()
  await expect(page.getByText(followUp, { exact: true })).toBeVisible()
  await expect(check).toBeEnabled()
  await expect(attention).toBeVisible()
  await check.click()
  await expect(page.getByText("Узнать, сработал ли шаг, не удалось. Напишите «продолжай»: агент посмотрит на схему и доделает недостающее.")).toBeVisible()
  await expect(attention).toBeVisible()
  expect(checks).toBe(1)

  history.push(
    assistantMessage(
      [
        toolPart(
          "prt_original_resolved",
          "loginom_dock_operation_inspect",
          "completed",
          { operation_id: operationId },
          {
            metadata: { loginom: { v: 1, operationId, state: "settled", status: "SUCCEEDED" } },
          },
        ),
      ],
      { id: "msg_resolved_unknown", parentID: followUpID, created: 1700000008000 },
    ),
  )
  await page.reload()
  // A turn that ended well folds the confirming check into its closing line.
  await page.locator(`[data-timeline-row="TurnPresentation"][data-message-id="${followUpID}"]`).getByRole("button", { name: /^Готово за / }).click()
  await expect(page.locator('[data-timeline-part-id="prt_original_resolved"]')).toBeVisible()
  await expect(check).toHaveCount(0)
  await expect(attention).toHaveCount(0)
})

const recoveryNode = { guid: "recovery-node", label: "Калькулятор", type: "transform.calculator" }

const unknownWrite = {
  outcome: "check_required",
  reason: "unknown_write",
  retryAvailable: false,
  persistence: "unknown",
  save: null,
} as const

const unappliedWrite = {
  outcome: "not_applied",
  retryAvailable: true,
  persistence: "step_unsaved",
  save: null,
} as const

test("Loginom: finds an unresolved write before loading its timeline page", async ({ page }) => {
  const operationId = "hidden-execute"

  const old = assistantMessage([
    toolPart(
      "prt_hidden_execute",
      readTool,
      "error",
      { execution: "execute", operation_id: operationId },
      {
        metadata: { loginom: { v: 1, operationId, state: "settled", step: unknownWrite } },
      },
    ),
  ])

  const recent = Array.from({ length: 24 }, (_, i) =>
    userMessage([userText(`Обычное сообщение ${i + 1}`)], { id: `msg_cold_${i}`, created: 1700000002000 + i }),
  )

  const inspection = (partId: string, id: string) =>
    toolPart(
      partId,
      "loginom_dock_operation_inspect",
      "completed",
      { operation_id: id },
      {
        metadata: { loginom: { v: 1, operationId: id, state: "settled", status: "SUCCEEDED" } },
      },
    )

  const latest = assistantMessage([inspection("prt_cold_other", "different-operation")], {
    id: "msg_cold_inspect",
    created: 1700000003000,
  })

  let loadedOlderPage = 0
  let checks = 0
  let olderRequests = 0

  const recentForRecovery = Array.from({ length: 75 }, (_, i) =>
    userMessage([], { id: `msg_cold_filler_${i}`, created: 1700000001200 + i }),
  )

  const timeline = await setupTimeline(page, {
    locale: "ru",
    tabs: [sessionID],
    pageMessages: (_, limit, before, type) => {
      if (!before) {
        const items = limit === 100 ? [...recentForRecovery, ...recent, latest] : [...recent, latest]

        return { items: type === "assistant" ? [latest] : items, cursor: "older" }
      }

      if (limit === 100) olderRequests++
      else if (type !== "assistant") loadedOlderPage++

      return before === "older" ? { items: [old], cursor: "tail" } : { items: [] }
    },
    onRpc({ rpcID, method, body }) {
      if (rpcID === "loginom.connection" && method === "probe") return { output: { reachable: true } }

      if (rpcID !== "loginom.write-outcome" || method !== "check") return
      expect(body).toMatchObject({ input: { sessionID, operationId } })
      checks++

      return { output: { status: "unknown", operationId } }
    },
  })

  const button = page.getByRole("button", { name: "Проверить состояние", exact: true })

  const attention = page
    .locator("[data-titlebar-tab]:visible")
    .getByRole("img", { name: "Шаг Loginom требует внимания" })

  await expect(button).toBeEnabled()
  let rejected = 0
  const requestedCursors: string[] = []

  await page.route(`**/api/session/${sessionID}/message?**`, async (route) => {
    const query = new URL(route.request().url()).searchParams
    const cursor = query.get("cursor")

    if (query.get("limit") !== "100" || !cursor) return route.fallback()

    requestedCursors.push(cursor)

    if (rejected === 3) return route.fallback()

    rejected++
    await route.fulfill({ status: 503, json: { message: "Temporary history refusal" } })
  })

  const priorRequests = olderRequests
  await page.reload()
  await expect(button).toBeEnabled()
  expect(rejected).toBe(3)
  expect(requestedCursors).toHaveLength(4)
  expect(new Set(requestedCursors).size).toBe(1)
  expect(olderRequests - priorRequests).toBe(1)
  await expect(attention).toBeVisible()
  await button.click()
  await expect(page.getByText("Узнать, сработал ли шаг, не удалось. Напишите «продолжай»: агент посмотрит на схему и доделает недостающее.")).toBeVisible()
  expect(checks).toBe(1)
  await expect(page.locator('[data-timeline-part-id="prt_hidden_execute"]')).toHaveCount(0)
  expect(loadedOlderPage).toBe(0)

  const resolved = assistantMessage([], { id: "msg_cold_resolved", created: 1700000004000 })
  await timeline.send([
    stepStarted(resolved),
    ...partUpdated({ ...inspection("prt_cold_resolved", operationId), messageID: resolved.id }),
    messageUpdated(resolved),
  ])
  // A turn that ended well folds the confirming check into its closing line.
  await page.getByRole("button", { name: /^Готово за / }).click()
  await expect(page.locator('[data-timeline-part-id="prt_cold_resolved"]')).toBeVisible()
  await expect(button).toHaveCount(0)
  await expect(attention).toHaveCount(0)

  const olderPage = (url: URL) =>
    url.pathname === `/api/session/${sessionID}/message` &&
    url.searchParams.get("limit") === "100" &&
    url.searchParams.has("cursor")

  const requested = Promise.withResolvers<void>()
  const respond = Promise.withResolvers<void>()

  await page.route(
    olderPage,
    async (route) => {
      requested.resolve()
      await respond.promise
      await route.fulfill({ status: 503, json: { message: "Temporary history refusal" } }).catch(() => undefined)
    },
    { times: 1 },
  )

  try {
    await page.reload()
    await requested.promise

    const tab = page.locator("[data-titlebar-tab]:visible").filter({ hasText: "Timeline visual stability" })

    await tab.getByRole("button", { name: "Закрыть вкладку" }).click()
    await expect(tab).toHaveCount(0)

    const noRetry = expect(
      page.waitForRequest((request) => olderPage(new URL(request.url())), { timeout: 1_250 }),
    ).rejects.toThrow("Timeout")

    respond.resolve()
    await noRetry
  } finally {
    respond.resolve()
  }
})

test("Loginom: never offers a successful historical write retry again", async ({ page }) => {
  const source = assistantMessage([
    toolPart(
      "prt_old_not_applied",
      readTool,
      "error",
      { execution: "execute" },
      {
        metadata: {
          loginom: {
            v: 1,
            operationId: "old-not-applied",
            state: "settled",
            status: "NOT_APPLIED",
            step: unappliedWrite,
          },
        },
      },
    ),
  ])

  const retry = userMessage([], { id: "msg_old_retry", created: 1700000002000 })
  retry.metadata = { loginomRetry: "prt_old_not_applied", loginomRetryMessage: source.id }

  const repeated = assistantMessage(
    [
      toolPart(
        "prt_old_success",
        readTool,
        "completed",
        { execution: "execute" },
        {
          metadata: { loginom: { v: 1, operationId: "old-retry-succeeded", state: "settled", status: "SUCCEEDED" } },
        },
      ),
    ],
    { id: "msg_old_success", parentID: retry.id, created: 1700000003000 },
  )

  const recent = Array.from({ length: 24 }, (_, i) =>
    userMessage([userText(`Следующее сообщение ${i + 1}`)], { id: `msg_after_retry_${i}`, created: 1700000004000 + i }),
  )

  const other = assistantMessage(
    [
      toolPart(
        "prt_other_unknown",
        readTool,
        "error",
        { execution: "execute" },
        {
          metadata: { loginom: { v: 1, operationId: "other-unresolved", state: "settled", step: unknownWrite } },
        },
      ),
    ],
    { id: "msg_other_unknown", created: 1700000003500 },
  )

  const latest = assistantMessage([textPart("prt_after_old_retry", "Ответ на последнее сообщение")], {
    id: "msg_after_old_retry",
    created: 1700000005000,
  })

  let prompts = 0

  const timeline = await setupTimeline(page, {
    locale: "ru",
    tabs: [sessionID],
    pageMessages: (_, limit, before, type) => {
      if (limit === 100) return { items: [source, retry, repeated, other, ...recent, latest] }

      if (type === "assistant") return { items: [source, repeated, other, latest] }

      return before ? { items: [source, retry, repeated, other] } : { items: [...recent, latest], cursor: "older" }
    },
    onRpc: ({ rpcID, method }) =>
      rpcID === "loginom.connection" && method === "probe" ? { output: { reachable: true } } : undefined,
    onPrompt: () => void prompts++,
  })

  await page.reload()
  await expect(page.getByRole("button", { name: "Проверить состояние", exact: true })).toBeEnabled()
  await expect(page.locator('[data-timeline-part-id="prt_old_not_applied"]')).toHaveCount(0)
  const resolved = assistantMessage([], { id: "msg_new_resolution", created: 1700000006000 })
  await timeline.send([
    stepStarted(resolved),
    ...partUpdated({
      ...toolPart(
        "prt_new_resolution",
        "loginom_dock_operation_inspect",
        "completed",
        { operation_id: "other-unresolved" },
        {
          metadata: { loginom: { v: 1, operationId: "other-unresolved", state: "settled", status: "SUCCEEDED" } },
        },
      ),
      messageID: resolved.id,
    }),
    messageUpdated(resolved),
  ])

  // A turn that ended well folds the confirming check into its closing line.
  await page.getByRole("button", { name: /^Готово за / }).click()
  await expect(page.locator('[data-timeline-part-id="prt_new_resolution"]')).toBeVisible()
  await expect(page.getByRole("button", { name: "Повторить шаг", exact: true })).toHaveCount(0)
  await expect(
    page.locator("[data-titlebar-tab]:visible").getByRole("img", { name: "Шаг Loginom требует внимания" }),
  ).toHaveCount(0)
  expect(prompts).toBe(0)
})

for (const argument of ["formula", "position"] as const) {
  test(`Loginom: a different Calculator ${argument} cannot confirm a retry`, async ({ page }) => {
    const changed = (alternate: boolean, operationId: string, failed = false) => {
      const formula = argument === "formula" && alternate ? "Price * 3" : "Price * 2"
      const expression = failed ? { name: "Total", formula } : { formula, name: "Total" }

      const target = { kind: "new", type: recoveryNode.type, position: { x: alternate ? 420 : 120, y: 180 } }

      const parameters: JsonValue = argument === "position" ? {} : { expressions: [expression] }

      const base = {
        operation_id: operationId,
        mode: argument === "position" ? "add_only" : "expression",
        finish: "done",
        parameters,
      }

      const input = argument === "position" ? { ...base, target } : base

      const options = {
        metadata: {
          loginom: {
            v: 1,
            operationId,
            node: recoveryNode,
            kind: "configure",
            state: "settled",
            ...(failed ? { status: "NOT_APPLIED", step: unappliedWrite } : { status: "SUCCEEDED" }),
          },
        },
      }

      return failed
        ? toolPart("prt_formula_origin", writeTool, "error", input, options)
        : toolPart("prt_formula_retry", writeTool, "completed", input, options)
    }

    const retry = userMessage([userText("Запрос на повтор отправлен")], {
      id: "msg_formula_retry",
      created: 1700000003000,
    })

    retry.metadata = { loginomRetry: "prt_formula_origin" }
    const source = assistantMessage([changed(false, "calculator-first", true)])

    const result = (alternate: boolean) =>
      assistantMessage([changed(alternate, "calculator-new")], {
        id: "msg_formula_result",
        parentID: retry.id,
        created: 1700000004000,
      })

    let latest = result(true)

    await setupTimeline(page, {
      locale: "ru",
      pageMessages: () => ({ items: [userMessage(), source, retry, latest] }),
    })
    const label = page.getByText("Вы повторили шаг", { exact: true })

    const summary = page
      .locator('[data-timeline-row="TurnPresentation"][data-message-id="msg_formula_retry"]')
      .getByRole("button", { name: /^Готово за / })

    await expect(page.getByText("После повтора выполнение шага не подтверждено.")).toBeVisible()
    await summary.click()
    await expect(label).toHaveCount(0)
    await summary.click()

    latest = result(false)
    await page.reload()
    await expect(summary).toHaveAttribute("aria-expanded", "false")
    await summary.click()
    await expect(label).toBeVisible()
  })
}

test("Loginom: a late wait authorizes retry of the original Execute", async ({ page }) => {
  const operationId = "op_late_execute"
  const input = { execution: "execute", source_operation_id: "old-calculator" }

  const launch = assistantMessage([
    toolPart(
      "prt_late_execute",
      readTool,
      "error",
      { ...input, operation_id: operationId },
      {
        metadata: { loginom: { v: 1, operationId, node: recoveryNode, state: "settled", step: unknownWrite } },
      },
    ),
  ])

  const followup = userMessage([userText("Проверь исход")], { id: "msg_late_check", created: 1700000003000 })

  const history: SessionMessageInfo[] = [
    userMessage(),
    launch,
    followup,
    assistantMessage(
      [
        toolPart(
          "prt_late_wait",
          "loginom_dock_node_wait",
          "completed",
          { operation_id: operationId },
          {
            metadata: {
              loginom: {
                v: 1,
                operationId,
                node: recoveryNode,
                state: "settled",
                status: "NOT_APPLIED",
                step: unappliedWrite,
              },
            },
          },
        ),
      ],
      { id: "msg_late_wait", parentID: followup.id, created: 1700000004000 },
    ),
  ]

  let sent: ReturnType<typeof decodeRetry> | undefined
  await setupTimeline(page, {
    locale: "ru",
    pageMessages: () => ({ items: history }),
    onRpc: ({ rpcID, method }) =>
      rpcID === "loginom.connection" && method === "probe" ? { output: { reachable: true } } : undefined,
    onPrompt: ({ body }) => {
      sent = decodeRetry(body)
    },
  })
  const retryButton = page.getByRole("button", { name: "Повторить шаг", exact: true })
  await expect(retryButton).toBeEnabled()
  await retryButton.click()
  await expect.poll(() => sent?.metadata.loginomRetry).toBe("prt_late_execute")
  expect(sent?.text).toContain(readTool)
  expect(sent?.metadata.loginomRetryMessage).toBe(launch.id)

  if (!sent) throw new Error("Retry was not sent")

  const retry = userMessage([], { id: sent.id, created: 1700000006000 })
  retry.metadata = sent.metadata
  history.push(
    retry,
    assistantMessage(
      [
        toolPart(
          "prt_late_confirmed",
          readTool,
          "completed",
          { ...input, operation_id: "op_retry_execute" },
          {
            metadata: {
              loginom: {
                v: 1,
                operationId: "op_retry_execute",
                node: recoveryNode,
                state: "settled",
                status: "SUCCEEDED",
              },
            },
          },
        ),
      ],
      { id: "msg_late_success", parentID: retry.id, created: 1700000007000 },
    ),
  )
  await page.reload()
  await page.locator(`[data-timeline-row="TurnPresentation"][data-message-id="${sent.id}"]`).getByRole("button", { name: /^Готово за / }).click()
  await expect(page.locator('[data-timeline-part-id="prt_late_confirmed"]').getByText("Вы повторили шаг")).toBeVisible()
})

for (const reference of ["message ID", "legacy cursor"] as const) {
  test(`Loginom: confirms a retry with its origin on an older page (${reference})`, async ({ page }) => {
    const node = { guid: "paged-node", label: "Импорт", type: "imports.text" }
    const input = { source_operation_id: "configured-node", execution: "existing" }
    const operationId = "old-read"

    const source = assistantMessage(
      [
        toolPart("prt_old_read", readTool, "error", input, {
          metadata: { loginom: { v: 1, operationId, node, state: "settled", status: "FAILED", kind: "read" } },
        }),
      ],
      { id: "msg_original_page", created: 1700000001000 },
    )

    const retry = userMessage([userText("Запрос на повтор отправлен")], {
      id: "msg_retry_page",
      created: 1700000005000,
    })

    retry.metadata = { loginomRetry: "prt_old_read" }

    if (reference === "message ID") retry.metadata.loginomRetryMessage = source.id

    const recent = Array.from({ length: 24 }, (_, index) =>
      userMessage([userText(`Загруженное сообщение ${index + 1}`)], {
        id: `msg_recent_${String(index).padStart(2, "0")}`,
        created: 1700000002000 + index,
      }),
    )

    const terminal = (guid: string, failed = false) => {
      const options = {
        metadata: {
          loginom: {
            v: 1,
            operationId: "new-read",
            node: { ...node, guid },
            state: "settled",
            status: failed ? "FAILED" : "SUCCEEDED",
            kind: "read",
          },
        },
      }

      const part = failed
        ? toolPart("prt_paged_retry", readTool, "error", input, options)
        : toolPart("prt_paged_retry", readTool, "completed", input, options)

      return assistantMessage([part], { id: "msg_retry_receipt", parentID: retry.id, created: 1700000006000 })
    }

    let result = terminal("unrelated-node")
    let lookups = 0
    let prepends = 0
    let invalidCursorRequests = 0

    const assistantPage = Array.from({ length: 49 }, (_, i) =>
      assistantMessage([], { id: `msg_paged_assistant_${i}`, created: 1700000003000 + i }),
    )

    page.on("request", (request) => {
      const url = new URL(request.url())

      if (
        url.pathname.endsWith(`/session/${sessionID}/message`) &&
        url.searchParams.has("cursor") &&
        url.searchParams.has("order")
      )
        invalidCursorRequests++
    })

    await setupTimeline(page, {
      locale: "ru",
      pageMessages: (_, limit, before, type) => {
        if (limit === 100) return { items: [source, ...recent, retry, result] }

        if (!before)
          return {
            items: type === "assistant" ? [...assistantPage, result] : [...recent, retry, result],
            cursor: "older",
          }

        if (type !== "assistant") prepends++
        else if (reference === "legacy cursor") lookups++

        return { items: [source] }
      },
      message: (_, id) => (id === source.id ? source : undefined),
      onMessage: ({ messageID }) => {
        if (reference === "message ID" && messageID === source.id) lookups++
      },
      onRpc: ({ rpcID, method }) =>
        rpcID === "loginom.connection" && method === "probe" ? { output: { reachable: true } } : undefined,
    })

    const row = page.locator('[data-timeline-part-id="prt_paged_retry"]')
    const confirmed = row.getByText("Вы повторили шаг", { exact: true })
    const summary = page.getByRole("button", { name: /^Готово за / })
    await summary.click()
    await expect(row).toBeVisible()
    await expect.poll(() => lookups).toBeGreaterThan(0)
    await expect(confirmed).toHaveCount(0)
    await summary.click()

    result = terminal(node.guid)

    const previousLookups = lookups
    await page.reload()
    await expect(summary).toHaveAttribute("aria-expanded", "false")
    await summary.click()
    await expect(confirmed).toBeVisible()
    await expect(page.locator('[data-timeline-part-id="prt_old_read"]')).toHaveCount(0)
    expect(lookups).toBeGreaterThan(previousLookups)
    expect(prepends).toBe(0)
    expect(invalidCursorRequests).toBe(0)

    result = terminal(node.guid, true)
    await page.reload()
    await expect(page.getByText("После повтора выполнение шага не подтверждено.")).toBeVisible()
    await expect(page.getByRole("button", { name: "Повторить шаг", exact: true })).toBeEnabled()
    await expect(confirmed).toHaveCount(0)
    await expect(page.locator('[data-timeline-part-id="prt_old_read"]')).toHaveCount(0)
  })
}

function saveConflict(callID: string, writeID: string, error = "LOGINOM_ACCEPTED_FILE_CHANGED") {
  return toolPart(callID, "loginom_dock_action_run", "error", { action_key: "package.save_checkpoint" }, {
    error,
    metadata: {
      loginomHostError: "LOGINOM_ACCEPTED_FILE_CHANGED",
      loginomFileConflict: { writeID, contents: "save" },
    },
  })
}

for (const newTimeline of [false, true]) {
  for (const [width, otherSession] of [[1440, false], [390, false], [1440, true], [390, true]] as const) {
    const layout = `${newTimeline ? "new" : "classic"}, ${width}px`

    const scenario = otherSession
      ? "Loginom r7 closes the legacy conflict after a Save in another conversation"
      : "Loginom r6 restores legacy recovery from the confirmed Save"

    test(`${scenario} (${layout})`, async ({ page }, testInfo) => {
      const writeID = "7e0cba6c-6ae5-4db4-b482-c9d42a0160f7"
      const conflict = { messageID: "msg_legacy_conflict", callID: "prt_legacy_conflict" }
      const acceptedCalls = [{ sessionID, messageID: "msg_original_save", callID: "prt_original_save" }]
      const marker = userMessage([userText("Продолжить прерванный ход")], { id: "msg_continue", created: 1700000004000 })
      const operationId = "confirmed-legacy-save"
      const path = "/fixture/package.lgp"

      const save = toolPart("prt_confirmed_save", "loginom_dock_action_run", "completed",
        { action_key: "package.save_checkpoint", operation_id: operationId },
        { metadata: { loginom: {
          v: 1, operationId, state: "settled", status: "SUCCEEDED", kind: "save", evidence: [{ kind: "saved", path }],
        } } })

      marker.metadata = { loginomAcceptedCalls: [conflict] }

      await seed(page, { storage: {
        "opencode.global.dat:plugin.loginom-gui.acceptedFileConflicts": { [`${SERVER}\n${sessionID}`]: [conflict] },
      } })

      const finished = otherSession ? "Ход завершён." : "Сохранение подтверждено."
      const original = userMessage()
      const conflictPart = saveConflict(conflict.callID, writeID)

      const transcript = [
        original,
        assistantMessage(
          otherSession ? [conflictPart, textPart("prt_conflict_text", finished)] : [conflictPart],
          { id: conflict.messageID },
        ),
        ...(otherSession ? [] : [
          marker,
          assistantMessage([save, textPart("prt_confirmed_save_text", finished)], {
            id: "msg_confirmed_save", parentID: marker.id, created: 1700000005000,
          }),
        ]),
      ]

      const confirmation = { writeID, acceptedAt: 1700000003000, messageID: "msg_confirmed_save", callID: "prt_confirmed_save" }

      const external = { writeID, acceptedAt: confirmation.acceptedAt, otherSession: true }

      let confirmedAcceptances: (typeof confirmation | typeof external)[] = [
        otherSession ? { ...external, acceptedAt: 1700000001000 } : { ...confirmation, acceptedAt: 1700000001000 },
        { ...confirmation, messageID: "msg_unrelated_save" },
      ]

      const setup = await setupTimeline(page, {
        locale: "ru",
        settings: { newTimeline },
        viewport: { width, height: 900 },
        sessionMessages: transcript,
        onRpc({ rpcID, method }) {
          if (rpcID === "loginom.connection" && method === "probe") return { output: { reachable: true } }

          if (rpcID === "loginom.write-outcome" && method === "acceptedCalls")
            return { output: { acceptedCalls, confirmedAcceptances } }
        },
      })

      const acceptAgain = page.getByRole("button", { name: "Принять текущее содержимое заново", exact: true })
      await expect(acceptAgain).toBeEnabled()
      await acceptAgain.scrollIntoViewIfNeeded()
      await page.screenshot({ path: testInfo.outputPath("legacy-unconfirmed.png"), animations: "disabled" })

      confirmedAcceptances = [otherSession ? external : confirmation]

      const evidence = page.waitForResponse((response) =>
        new URL(response.url()).pathname.endsWith("/loginom.write-outcome/acceptedCalls"))

      await page.reload()
      expect((await evidence).ok()).toBe(true)
      await expect(page.getByText(finished, { exact: true })).toBeVisible()
      await expect(acceptAgain).toHaveCount(0)
      await page.screenshot({ path: testInfo.outputPath("legacy-confirmed.png"), animations: "disabled" })

      const newest = { id: "msg_new_conflict_after_save", created: 1700000007000 }
      const part = saveConflict(conflict.callID, writeID)
      const started = stepStarted(assistantMessage([], newest))
      const events = partUpdated({ ...part, messageID: newest.id })
      const message = assistantMessage([part], { ...newest, parentID: otherSession ? original.id : marker.id })
      transcript.push(message)
      await setup.transport.waitForConnection()
      await setup.send([started, ...events, messageUpdated(message)].map((event, index) => at(event, newest.created + index)))
      await expect(acceptAgain).toBeEnabled()
    })
  }
}

test("Loginom r6 renders and copies the localized file conflict", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"])
  const callID = "prt_conflict_language"

  const conflict = saveConflict(callID, "7e0cba6c-6ae5-4db4-b482-c9d42a0160f7",
    'LOGINOM_ACCEPTED_FILE_CHANGED {"reason":"fixture-diagnostic"}')

  await setupTimeline(page, {
    locale: "ru",
    settings: { timelineDetail: "detailed" },
    messages: [
      userMessage(),
      assistantMessage([conflict]),
    ],
    onRpc: ({ rpcID, method }) =>
      rpcID === "loginom.connection" && method === "probe" ? { output: { reachable: true } } : undefined,
  })

  const step = page.locator(`[data-timeline-part-id="${callID}"]`)
  await expect.soft(step.getByText("Файл изменился. Проверьте его и примите текущее содержимое заново.", { exact: true })).toBeVisible()
  await expect.soft(step).not.toContainText("fixture-diagnostic")
  await expect.soft(step).not.toContainText("LOGINOM_ACCEPTED_FILE_CHANGED")

  const card = page.locator("section").filter({
    has: page.getByRole("button", { name: "Принять текущее содержимое заново", exact: true }),
  })

  const explanation = "Проверьте файл и снова примите его содержимое перед следующим сохранением."
  await expect.soft(card.getByRole("heading", { name: "Файл изменился после подтверждения", exact: true })).toBeVisible()
  await expect.soft(card.getByText(explanation, { exact: true })).toBeVisible()
  await card.getByRole("button", { name: "Скопировать текст ошибки", exact: true }).click()
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText()))
    .toBe(`${explanation}\nLOGINOM_ACCEPTED_FILE_CHANGED`)
})

for (const newTimeline of [false, true]) {
  for (const width of [1440, 390]) {
    const layout = `${newTimeline ? "new" : "classic"}, ${width}px`
    const writeID = "7e0cba6c-6ae5-4db4-b482-c9d42a0160f7"
    const callID = "prt_reused_conflict"
    const messageID = "msg_first_conflict"
    const secondSession = "ses_other_conflict"
    const acceptedHeading = (page: Page) => page.getByRole("heading", { name: "Содержимое файла принято" })
    const acceptAgain = (page: Page) => page.getByRole("button", { name: "Принять текущее содержимое заново", exact: true })

    const open = async (page: Page, openSessionID = sessionID) => {
      const user = userMessage()
      const first = assistantMessage([saveConflict(callID, writeID)], { id: messageID })
      const history = [user, first]
      const calls: { sessionID: string; messageID: string; callID: string }[] = []

      const setup = (target: Page, id = openSessionID) => setupTimeline(target, {
        locale: "ru",
        settings: { newTimeline },
        viewport: { width, height: 900 },
        openSessionID: id,
        sessions: [session(), session({ id: secondSession, title: "Второй разговор" })],
        tabs: [sessionID, secondSession],
        onSessionTreeRemove: (id) => id === sessionID,
        pageMessages: (id) => ({ items: id === sessionID ? history : [user, first] }),
        onRpc({ rpcID, method, body }) {
          if (rpcID === "loginom.connection" && method === "probe") return { output: { reachable: true } }

          if (rpcID === "loginom.package-state" && method === "snapshot")
            return { output: { open: false, path: null, modified: null, modifiedDetectedAt: null, lastSave: null, staleForSeconds: null } }

          if (rpcID !== "loginom.write-outcome") return

          const input = Schema.decodeUnknownSync(Schema.Struct({
            input: Schema.Struct({
              sessionID: Schema.String,
              conflict: Schema.optional(Schema.Struct({ messageID: Schema.String, callID: Schema.String })),
            }),
          }))(body).input

          if (method === "accept") {
            calls.push({ sessionID: input.sessionID, ...(input.conflict ?? { messageID, callID }) })

            return { output: { writeID, status: "resolved_by_user" } }
          }

          if (method === "acceptedCalls")
            return { output: { acceptedCalls: calls.filter((call) => call.sessionID === input.sessionID) } }
        },
      })

      return { history, setup, timeline: await setup(page) }
    }

    test(`Loginom r5 shows a new conflict when another message reuses the call ID (${layout})`, async ({ page }, testInfo) => {
      const { history, timeline } = await open(page)
      await acceptAgain(page).click()
      await expect(acceptedHeading(page)).toBeVisible()

      const identity = { id: "msg_second_conflict", created: 1700000004000 }
      const part = saveConflict(callID, writeID)
      const started = stepStarted(assistantMessage([], identity))
      const events = partUpdated({ ...part, messageID: identity.id })
      const next = assistantMessage([part], identity)
      history.push(next)
      await timeline.send([started, ...events, messageUpdated(next)])

      await expect(acceptAgain(page)).toBeEnabled()
      await acceptAgain(page).scrollIntoViewIfNeeded()
      await page.screenshot({ path: testInfo.outputPath("new-conflict.png"), animations: "disabled" })
      await acceptAgain(page).click()
      await expect(acceptedHeading(page)).toBeVisible()
      await page.screenshot({ path: testInfo.outputPath("new-conflict-accepted.png"), animations: "disabled" })
    })

    test(`Loginom r5 shares Host acceptances across tabs and conversations (${layout})`, async ({ page, context }) => {
      const { setup } = await open(page)
      const other = await context.newPage()
      const peer = await context.newPage()
      await setup(other, secondSession)
      await setup(peer, sessionID)
      await expect(acceptAgain(peer)).toBeEnabled()
      await expect(acceptAgain(other)).toBeEnabled()

      await acceptAgain(page).click()
      await expect(acceptedHeading(page)).toBeVisible()
      await expect.soft(acceptedHeading(peer)).toBeVisible()
      await expect(acceptAgain(other)).toBeEnabled()
      await acceptAgain(other).click()
      await expect(acceptedHeading(other)).toBeVisible()

      await page.reload()
      await expect(acceptedHeading(page)).toBeVisible()
      await expect(acceptAgain(page)).toHaveCount(0)
    })

    test(`Loginom r5 leaves no acceptance in the profile after conversation deletion (${layout})`, async ({ page, context }) => {
      const { timeline } = await open(page)
      await acceptAgain(page).click()
      await expect(acceptedHeading(page)).toBeVisible()

      await page.goto("/")
      const row = page.locator('[data-component="home-session-row"]').filter({ hasText: session().title })
      await row.click({ button: "right" })
      await page.getByRole("menuitem", { name: "Удалить…", exact: true }).click()
      await page.getByRole("dialog", { name: "Удалить разговор" })
        .getByRole("button", { name: "Удалить разговор" }).click()
      await expect(row).toHaveCount(0)
      const directory = session().location?.directory

      if (!directory) throw Error("Expected a fixture directory")
      await timeline.send({
        id: "evt_conflict_conversation_deleted",
        created: 1700000010000,
        type: "session.deleted",
        durable: { aggregateID: sessionID, seq: 1, version: 2 },
        location: { directory },
        data: { sessionID },
      })
      await page.reload()

      const storage = await context.storageState({ indexedDB: true })
      expect(JSON.stringify(storage)).not.toContain("acceptedFileConflicts")
      await expect(acceptedHeading(page)).toHaveCount(0)
    })
  }
}

for (const [newTimeline, width] of [[false, 1440], [false, 390], [true, 1440], [true, 390]] as const) {
  test(`Loginom r7 explains a new Continue refusal after an accepted Save (${newTimeline ? "new" : "classic"}, ${width}px)`, async ({ page }, testInfo) => {
    const oldCall = "prt_earlier_accepted_save"
    const oldMessage = "msg_earlier_accepted_save"
    const oldSave = "earlier-accepted-save"
    const nodeChange = "new-uncertain-node"
    const user = userMessage([userText("Измени узел.")], { id: "msg_change_node", created: 1700000004000 })
    let ready = false
    const prompts: unknown[] = []

    const accepted = page.waitForResponse((response) =>
      new URL(response.url()).pathname.endsWith("/loginom.write-outcome/acceptedCalls"))

    await setupTimeline(page, {
      locale: "ru",
      viewport: { width, height: 900 },
      settings: { newTimeline },
      sessionMessages: [
        userMessage(),
        assistantMessage([
          toolPart(oldCall, "loginom_dock_action_run", "error",
            { action_key: "package.save_checkpoint", operation_id: oldSave },
            { metadata: { loginom: { v: 1, operationId: oldSave, state: "settled", step: unknownWriteStep } } }),
        ], { id: oldMessage }),
        user,
        assistantMessage([
          toolPart("prt_new_uncertain_node", writeTool, "error", { operation_id: nodeChange },
            { metadata: { loginom: { v: 1, operationId: nodeChange, state: "settled", step: unknownWriteStep } } }),
        ], { id: "msg_uncertain_node", parentID: user.id, created: 1700000005000 }),
        {
          id: "msg_node_interrupted",
          type: "idle",
          outcome: "interrupted",
          time: { created: 1700000007000 },
          interruption: { reason: "restart" },
        },
      ],
      onRpc({ rpcID, method, body }) {
        if (rpcID === "loginom.connection" && method === "probe") return { output: { reachable: true } }

        if (rpcID !== "loginom.write-outcome") return

        if (method === "acceptedCalls")
          return { output: { acceptedCalls: [{ sessionID, messageID: oldMessage, callID: oldCall }] } }

        if (method === "checkBeforeContinue") {
          expect(body).toMatchObject({ input: { sessionID } })

          return { output: { ready } }
        }
      },
      onPrompt: ({ body }) => void prompts.push(body),
    })

    expect((await accepted).ok()).toBe(true)
    const interruption = page.locator("section").filter({ has: page.getByRole("heading", { name: "Ход прерван" }) })
    await expect(interruption.getByText(/^Неизвестно, сохранился ли пакет/)).toHaveCount(0)

    const proceed = interruption.getByRole("button", { name: "Продолжить", exact: true })
    await expect(proceed).toBeEnabled()
    await proceed.click()
    await expect(proceed).toBeEnabled()
    await expect(interruption.getByText("Не удалось подтвердить исход записи в Loginom.", { exact: true })).toBeVisible()
    expect(prompts).toEqual([])
    await proceed.scrollIntoViewIfNeeded()
    await page.screenshot({ path: testInfo.outputPath("continue-blocked.png"), animations: "disabled" })

    ready = true
    await proceed.click()
    await expect.poll(() => prompts).toHaveLength(1)
  })
}

test("Loginom continues an interrupted turn when randomUUID is unavailable on insecure HTTP origins", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(globalThis, "isSecureContext", { configurable: true, value: false })
    Object.defineProperty(globalThis.crypto, "randomUUID", { configurable: true, value: undefined })
  })

  const prompts: unknown[] = []

  await setupTimeline(page, {
    locale: "ru",
    sessionMessages: [
      userMessage(),
      assistantMessage([], { id: "msg_insecure_answer" }),
      {
        id: "msg_insecure_interrupted",
        type: "idle",
        outcome: "interrupted",
        time: { created: 1700000003000 },
        interruption: { reason: "restart" },
      },
    ],
    onRpc({ rpcID, method }) {
      if (rpcID === "loginom.connection" && method === "probe") return { output: { reachable: true } }

      if (rpcID === "loginom.write-outcome" && method === "checkBeforeContinue") return { output: { ready: true } }
    },
    onPrompt: ({ body }) => void prompts.push(body),
  })

  await page.getByRole("button", { name: "Продолжить", exact: true }).click()
  await expect.poll(() => prompts).toMatchObject([{ metadata: { displayText: "Продолжить прерванный ход" } }])
})

for (const { width, locale, callID, operationId, message, check, retry } of [
  {
    width: 1440,
    locale: "ru",
    callID: "prt_legacy_copy",
    operationId: "interrupted-copy-prepare",
    message: "Не удалось подтвердить создание копии",
    check: "Проверить состояние",
    retry: "Повторить шаг",
  },
  {
    width: 390,
    locale: "en",
    callID: "call:provider/1",
    message: "Could not confirm that the copy was created",
    check: "Check state",
    retry: "Retry step",
  },
]) {
  test(`Loginom restores an unconfirmed copy from older history at ${width}px`, async ({ page }, testInfo) => {
    await setupTimeline(page, {
      locale,
      viewport: { width, height: 900 },
      settings: { newTimeline: width === 390, timelineDetail: timelinePresets[0].value },
      messages: [
        userMessage(),
        assistantMessage([
          toolPart(callID, "loginom_dock_prepare", "error", {
            intent: "open_package",
            copy_for_edit: true,
            package_path: "/fixture/package.lgp",
            ...(operationId && { operation_id: operationId }),
          }, { error: "state_check_required", metadata: { isError: true, generation: 1 } }),
        ]),
      ],
      onRpc({ rpcID, method }) {
        if (rpcID === "loginom.connection" && method === "probe") return { output: { reachable: true } }

        if (rpcID === "loginom.write-outcome" && method === "check") return { output: { status: "unknown" } }
      },
    })

    await expect(page.getByText(message, { exact: true })).toBeVisible()
    await expect(page.getByText(/state_check_required/i)).toHaveCount(0)
    const checkState = page.getByRole("button", { name: check, exact: true })

    await expect(checkState).toBeEnabled()
    await expect(page.getByRole("button", { name: retry, exact: true })).toBeDisabled()
    await page.screenshot({ path: testInfo.outputPath(`loginom-unconfirmed-copy-${width}.png`), animations: "disabled" })

    const checked = page.waitForRequest((request) =>
      new URL(request.url()).pathname === "/api/rpc/loginom.write-outcome/check")

    await checkState.click()
    expect((await checked).postDataJSON()).toEqual({ input: { sessionID, callID } })
  })
}

for (const { width, copy, focusOnly = false, saveAs = false, newTimeline = width === 390 } of [
  { width: 1440, copy: false, focusOnly: true },
  { width: 390, copy: false, focusOnly: true },
  { width: 1440, copy: false },
  { width: 390, copy: false },
  { width: 1440, copy: true },
  { width: 390, copy: true },
  { width: 1440, copy: false, saveAs: true },
  { width: 390, copy: false, saveAs: true },
  { width: 1440, copy: false, saveAs: true, newTimeline: true },
  { width: 390, copy: false, saveAs: true, newTimeline: false },
]) {
  test(
    focusOnly
      ? `focus after actions: follows the write-recovery actions at ${width}px`
      : saveAs
        ? `Loginom recovers the next Save after reaccepting a conflict (${newTimeline ? "new" : "classic"}, ${width}px)`
        : "Loginom accepts the current contents after an uncertain " + (copy ? "copy preparation" : "Save") + " at " + width + "px",
    async ({ page, browser }, testInfo) => {
      const operationId = copy ? "interrupted-copy-prepare" : "interrupted-save"
      const nextOperationId = "next-uncertain-save"
      const lookUpByCall = width === 390 && !copy
      const writeID = "7e0cba6c-6ae5-4db4-b482-c9d42a0160f7"
      let accepted = false
      let savedAs = false
      let checks = 0
      let acceptRequests = 0
      let nextChecks = 0
      const messageID = "msg_interrupted_save"
      const acceptedCalls = [{ sessionID, callID: "prt_interrupted_save", messageID }]
      const conflictCall = { sessionID, messageID: "msg_new_save_conflict", callID: "prt_new_save_conflict" }

      const blocked = copy
        ? "Не удалось подтвердить подготовку копии. Дальнейшие изменения будут опираться на текущее содержимое копии и исходного пакета, если он доступен."
        : "Не удалось подтвердить сохранение. Дальнейшие изменения будут опираться на текущее содержимое файла."

      const resolved = copy
        ? "Исход подготовки копии неизвестен. Содержимое копии и исходника, если он есть, принято для дальнейших изменений."
        : "Сохранение не подтверждено. Для дальнейшей работы принято текущее содержимое файла."

      const prompt = Schema.decodeUnknownSync(
        Schema.Struct({
          id: Schema.String,
          text: Schema.String,
          metadata: Schema.Struct({
            displayText: Schema.String,
            comments: Schema.Array(Schema.Never),
            attachments: Schema.Array(Schema.Never),
          }),
        }),
      )

      const prompts: ReturnType<typeof prompt>[] = []
      const admitted = Promise.withResolvers<ReturnType<typeof prompt>>()

      const history: SessionMessageInfo[] = [
        userMessage([userText(copy ? "Открой копию пакета." : "Сохрани пакет.")]),
        assistantMessage([
          // Only the narrow Save case looks the step up by call ID, so its tool part is still running.
          lookUpByCall
            ? toolPart("prt_interrupted_save", "loginom_dock_action_run", "running", {
                action_key: "package.save_checkpoint",
                operation_id: operationId,
              })
            : toolPart(
                "prt_interrupted_save",
                copy ? "loginom_dock_prepare" : "loginom_dock_action_run",
                "error",
                copy
                  ? {
                      intent: "open_package",
                      copy_for_edit: true,
                      package_path: "/fixture/package.lgp",
                      operation_id: operationId,
                    }
                  : { action_key: "package.save_checkpoint", operation_id: operationId },
                {
                  error: "LOGINOM_CALL_UNCERTAIN",
                  metadata: { loginom: { v: 1, operationId, state: "settled", step: unknownWriteStep } },
                },
              ),
        ], { id: messageID }),
        {
          id: "msg_save_interrupted",
          type: "idle",
          outcome: "interrupted",
          time: { created: 1700000010000 },
          interruption: { reason: "restart" },
        },
      ]

      const setup = (target: Page) => setupTimeline(target, {
        locale: "ru",
        viewport: { width, height: 900 },
        reducedMotion: true,
        sessionMessages: history,
        ...(saveAs && { settings: { newTimeline } }),
        onRpc({ rpcID, method, body }) {
          if (rpcID === "loginom.connection" && method === "probe") return { output: { reachable: true } }

          if (rpcID === "loginom.appVerified" && method === "summary")
            return { output: { facts: [], notVerified: [] } }

          if (rpcID === "loginom.package-state" && method === "snapshot")
            return {
              output: { open: false, path: null, modified: null, modifiedDetectedAt: null, lastSave: null, staleForSeconds: null },
            }

          if (rpcID !== "loginom.write-outcome") return

          if (method === "acceptedCalls") return { output: { acceptedCalls: accepted ? acceptedCalls : [] } }

          if (method === "checkBeforeContinue") {
            if (!accepted) return { output: { ready: false, blockingFile: { messageID, callID: "prt_interrupted_save" } } }
            const flags = copy ? { resolvedCopyByUser: true } : { resolvedByUser: true }

            return { output: { ready: true, acceptedCalls, ...(!savedAs && flags) } }
          }

          if (method === "accept") {
            expect(body).toMatchObject({ input: { sessionID, writeID } })
            acceptRequests++
            accepted = true

            if (acceptRequests === 2) acceptedCalls.push(conflictCall)
          } else if (method === "check") {
            if (Schema.is(Schema.Struct({ input: Schema.Struct({ operationId: Schema.Literal(nextOperationId) }) }))(body)) {
              expect(body).toMatchObject({ input: { sessionID, operationId: nextOperationId } })
              nextChecks++

              return { output: { operationId: nextOperationId, status: "applied" } }
            }

            checks++
            expect(body).toMatchObject({
              input: lookUpByCall || copy ? { sessionID, callID: "prt_interrupted_save" } : { sessionID, operationId },
            })
          } else return

          return {
            output: {
              operationId,
              writeID,
              status: accepted ? "resolved_by_user" : "unknown",
              acceptAvailable: true,
            },
          }
        },
        onPrompt({ body }) {
          const sent = prompt(body)
          prompts.push(sent)

          if (focusOnly) {
            admitted.resolve(sent)

            return
          }

          const message = userMessage([userText(sent.text)], { id: sent.id, created: 1700000011000 })
          message.metadata = {
            displayText: sent.metadata.displayText,
            comments: [...sent.metadata.comments],
            attachments: [...sent.metadata.attachments],
          }
          history.push(message)
        },
      })

      const timeline = await setup(page)
      const accept = page.getByRole("button", { name: "Принять текущее содержимое", exact: true })
      const acceptAgain = page.getByRole("button", { name: "Принять текущее содержимое заново", exact: true })
      const check = page.getByRole("button", { name: "Проверить состояние", exact: true })
      const proceed = page.getByRole("button", { name: "Продолжить", exact: true })
      await expect(check).toBeEnabled()
      const interruption = page.locator("section").filter({ has: page.getByRole("heading", { name: "Ход прерван" }) })

      const instruction = interruption.getByText(
        copy
          ? "Неизвестно, готова ли копия. Агент проверит это сам, когда продолжит."
          : "Неизвестно, сохранился ли пакет. Агент проверит это сам, когда продолжит.",
        { exact: true },
      )

      await expect(instruction).toBeVisible()

      if (!lookUpByCall) {
        const step = page.locator('[data-timeline-part-id="prt_interrupted_save"]')

        const message = copy
          ? "Не удалось подтвердить создание копии"
          : "Не удалось подтвердить, что Loginom применил изменения"

        await expect(step.getByText(message, { exact: true })).toBeVisible()
        await expect(step.getByText("LOGINOM_CALL_UNCERTAIN", { exact: true })).toHaveCount(0)
      }

      await expect(accept).toHaveCount(0)
      expect(checks).toBe(0)
      await check.click()
      await expect(accept).toBeEnabled()
      expect(checks).toBe(1)
      await expect(page.getByText(blocked, { exact: true })).toBeVisible()

      if (focusOnly) {
        await expect.soft(accept).toBeFocused()
        await accept.press("Enter")
        const recoveryCard = page.locator("section").filter({ has: page.getByText(resolved, { exact: true }) })
        await expect(recoveryCard).toBeFocused()
        const cdp = await page.context().newCDPSession(page)

        try {
          const { root } = await cdp.send("DOM.getDocument")
          const { nodeId } = await cdp.send("DOM.querySelector", { nodeId: root.nodeId, selector: ":focus" })
          const { nodes } = await cdp.send("Accessibility.getPartialAXTree", { nodeId, fetchRelatives: false })
          expect(nodes).toMatchObject([{ role: { value: "group" }, name: { value: "Содержимое файла принято" } }])
        } finally {
          await cdp.detach()
        }

        await expect(recoveryCard.getByRole("status")).toContainText(resolved)
        await page.screenshot({ path: testInfo.outputPath(`recovery-focus-${width}.png`), animations: "disabled" })
        await proceed.press("Enter")
        await expect.poll(() => prompts).toHaveLength(1)
        const interruption = page.getByRole("region", { name: "Ход прерван", exact: true })
        await expect(interruption).toBeFocused()

        const { id, text } = await admitted.promise
        await timeline.send([
          inboxEnqueued({ sessionID, inboxID: id, item: { type: "user", payload: { text }, delivery: "steer" } }),
          inboxDelivered({ sessionID, inboxID: id }),
        ])
        await expect(interruption).toHaveCount(0)
        await expect(page.getByRole("textbox", { name: "Промпт", exact: true })).toBeFocused()

        return
      }

      await expect(page.getByRole("button", { name: "Повторить шаг", exact: true })).toHaveCount(0)
      await proceed.click()
      await expect(page.getByText("Не удалось подтвердить исход записи в Loginom.")).toBeVisible()
      expect(prompts).toEqual([])
      await accept.scrollIntoViewIfNeeded()
      await page.screenshot({ path: testInfo.outputPath((copy ? "copy" : "save") + "-unknown-" + width + ".png"), animations: "disabled" })

      await accept.click()
      const acceptedHeading = page.getByRole("heading", { name: "Содержимое файла принято" })
      await expect(acceptedHeading.locator(".text-v2-state-fg-success")).toBeVisible()
      await expect(page.getByText(resolved, { exact: true })).toBeVisible()
      await expect(instruction).toHaveCount(0)
      await expect(interruption.getByText("Не удалось подтвердить исход записи в Loginom.")).toHaveCount(0)
      await expect(page.getByRole("heading", { name: "Шаг применён" })).toHaveCount(0)
      await acceptAgain.scrollIntoViewIfNeeded()
      await page.screenshot({
        path: testInfo.outputPath((copy ? "copy" : "save") + "-accepted-" + width + ".png"),
        animations: "disabled",
      })

      if (saveAs) {
        const path = "/fixture/another-package.lgp"
        const operationId = "confirmed-save-as"

        const save = toolPart(
          "prt_confirmed_save_as",
          "loginom_dock_action_run",
          "completed",
          { action_key: "package.save_as", operation_id: operationId, parameters: { path } },
          { metadata: { loginom: {
            v: 1, operationId, state: "settled", status: "SUCCEEDED", kind: "save", evidence: [{ kind: "saved", path }],
          } } },
        )

        history.splice(-1, 0, assistantMessage([save], { id: "msg_confirmed_save_as", created: 1700000009000 }))
        savedAs = true
      }

      await page.reload()
      await expect(check).toBeEnabled()
      await expect(acceptAgain).toHaveCount(0)
      expect(checks).toBe(1)

      if (!saveAs) {
        await check.click()
        await expect(page.getByText(resolved, { exact: true })).toBeVisible()
        await expect(acceptAgain).toBeEnabled()
        expect(checks).toBe(2)
      }

      await proceed.click()

      const continuePrompt =
        "Продолжи прерванный ход. Сначала проверь текущее состояние в Loginom и не повторяй подтверждённые изменения."

      const acceptedPrompt = copy
        ? "Исход прежней подготовки копии неизвестен. Пользователь принял текущее содержимое копии и исходника, если он доступен. Сначала прочитай пакет заново."
        : "Исход прежнего сохранения неизвестен. Пользователь принял текущее содержимое файла. Сначала прочитай пакет заново."

      await expect.poll(() => prompts.map(({ text }) => text)).toEqual([
        saveAs ? continuePrompt : `${continuePrompt} ${acceptedPrompt}`,
      ])
      const [continuation] = prompts

      if (!continuation) throw new Error("Continue was not sent")
      const { id, text, metadata } = continuation
      await timeline.send([
        inboxEnqueued({
          sessionID,
          inboxID: id,
          item: {
            type: "user",
            delivery: "queue",
            payload: {
              text,
              metadata: {
                displayText: metadata.displayText,
                comments: [...metadata.comments],
                attachments: [...metadata.attachments],
              },
            },
          },
        }),
        inboxDelivered({ sessionID, inboxID: id }),
      ])
      const continued = page.getByText("Продолжить прерванный ход", { exact: true })
      await expect(continued).toBeVisible()
      await expect(check).toHaveCount(0)
      await expect(acceptAgain).toHaveCount(0)
      await expect(acceptedHeading).toHaveCount(0)
      await page.reload()
      await expect(continued).toBeVisible()
      await expect(check).toHaveCount(0)
      await page.screenshot({
        path: testInfo.outputPath((copy ? "copy" : "save") + "-continued-" + width + ".png"),
        animations: "disabled",
      })

      if (saveAs) {
        history.push(assistantMessage([
          toolPart("prt_new_save_conflict", "loginom_dock_action_run", "error", {
            action_key: "package.save_checkpoint", operation_id: "new-save-conflict",
          }, {
            error: "LOGINOM_ACCEPTED_FILE_CHANGED",
            metadata: {
              loginomHostError: "LOGINOM_ACCEPTED_FILE_CHANGED",
              loginomFileConflict: { writeID, contents: "save" },
            },
          }),
        ], { id: "msg_new_save_conflict", parentID: id, created: 1700000013000 }))
        await page.reload()
        await expect(check).toHaveCount(0)
        await expect(acceptAgain).toBeEnabled()
        await expect(page.getByRole("heading", { name: "Файл изменился после подтверждения", exact: true })).toBeVisible()
        await page.screenshot({ path: testInfo.outputPath("save-conflict-" + width + ".png"), animations: "disabled" })
        await acceptAgain.click()
        await expect(acceptedHeading).toBeVisible()
        expect(acceptRequests).toBe(2)
        expect(checks).toBe(1)

        const nextSave = toolPart("prt_next_uncertain_save", "loginom_dock_action_run", "error", {
          action_key: "package.save_checkpoint", operation_id: nextOperationId,
        }, {
          error: "LOGINOM_CALL_UNCERTAIN",
          metadata: { loginom: { v: 1, operationId: nextOperationId, state: "settled", step: unknownWriteStep } },
        })

        history.push(assistantMessage([nextSave], { id: "msg_next_uncertain_save", parentID: id, created: 1700000015000 }))
        await page.reload()
        await expect(check).toBeEnabled()
        const fresh = await browser.newPage({ baseURL: testInfo.project.use.baseURL })

        try {
          await setup(fresh)
          const nextCheck = fresh.getByRole("button", { name: "Проверить состояние", exact: true })
          await expect(nextCheck).toBeEnabled()
          await nextCheck.scrollIntoViewIfNeeded()
          await fresh.screenshot({ path: testInfo.outputPath("next-save-after-reload.png"), animations: "disabled" })
          await nextCheck.click()
          await expect(fresh.getByRole("heading", { name: "Шаг применён" })).toBeVisible()
          await expect(fresh.getByRole("button", { name: "Принять текущее содержимое заново", exact: true })).toHaveCount(0)
          expect(nextChecks).toBe(1)
          await fresh.screenshot({ path: testInfo.outputPath("next-save-checked.png"), animations: "disabled" })
        } finally {
          await fresh.close()
        }
      }
    },
  )
}

test("Loginom: error text without a valid operation does not offer write recovery", async ({ page }) => {
  await setupTimeline(page, {
    locale: "ru",
    tabs: [sessionID],
    messages: [
      userMessage(),
      assistantMessage([toolPart("prt_uncertain_text", writeTool, "error", {}, { error: "LOGINOM_CALL_UNCERTAIN" })]),
    ],
  })

  await expect(page.getByRole("heading", { name: "Неизвестно, сработал ли шаг", exact: true })).toHaveCount(0)
  await expect(page.getByRole("button", { name: "Повторить шаг", exact: true })).toHaveCount(0)
  await expect(page.getByRole("img", { name: "Шаг Loginom требует внимания" })).toHaveCount(0)
})

for (const request of ["check", "retry"] as const) {
  test(`Loginom: reopening the tab unlocks an interrupted ${request}`, async ({ page }) => {
    const tool = request === "check" ? writeTool : readTool

    const failed = (id: string) =>
      toolPart(
        id,
        tool,
        "error",
        {},
        {
          metadata: {
            loginom: {
              v: 1,
              operationId: id === "prt_first" ? "first-attempt" : "interrupted-step",
              state: "settled",
              ...(request === "check" ? { status: "AMBIGUOUS" } : { kind: "read", status: "FAILED" }),
            },
          },
        },
      )

    const sent: string[] = []
    await setupTimeline(page, {
      locale: "ru",
      tabs: [sessionID],
      messages: [
        userMessage(),
        assistantMessage(
          request === "check" ? [failed("prt_interrupted")] : [failed("prt_first"), failed("prt_interrupted")],
        ),
      ],
      onRpc({ rpcID, method }) {
        if (rpcID === "loginom.connection" && method === "probe") return { output: { reachable: true } }

        if (rpcID === "loginom.write-outcome" && method === "check")
          return { output: { operationId: "interrupted-step", status: "applied" } }
      },
      onPrompt: ({ body }) => void sent.push(decodeRetry(body).id),
    })

    const blocked = Promise.withResolvers<void>()
    const received = Promise.withResolvers<void>()
    let admissionID: string | undefined

    const route =
      request === "check" ? "**/api/rpc/loginom.write-outcome/check*" : `**/api/session/${sessionID}/prompt*`

    await page.route(
      route,
      async (route) => {
        if (request === "retry") admissionID = decodeRetry(route.request().postDataJSON()).id
        received.resolve()
        await blocked.promise
        await route.abort().catch(() => undefined)
      },
      { times: 1 },
    )

    const button = page.getByRole("button", {
      name: request === "check" ? "Проверить состояние" : "Повторить шаг",
      exact: true,
    })

    const tab = page.locator("[data-titlebar-tab]:visible").filter({ hasText: "Timeline visual stability" })

    try {
      await expect(button).toBeEnabled()
      await button.click()
      await received.promise
      await expect(
        request === "check" ? page.getByRole("button", { name: "Проверяем состояние пакета…" }) : button,
      ).toBeDisabled()
      await tab.getByRole("button", { name: "Закрыть вкладку" }).click()
      await expect(button).toHaveCount(0)
      await page.locator('[data-component="home-session-row"]').filter({ hasText: "Timeline visual stability" }).click()
      await expect(button).toBeEnabled()
      await button.click()

      if (request === "check") await expect(page.getByRole("heading", { name: "Шаг применён" })).toBeVisible()
      else await expect.poll(() => sent).toEqual([admissionID])
    } finally {
      blocked.resolve()
    }
  })
}

test("Loginom: a checked write still waits for the operation's retry permission", async ({ page }) => {
  await setupTimeline(page, {
    locale: "ru",
    messages: [
      userMessage(),
      assistantMessage([
        toolPart(
          "prt_loginom_operation",
          writeTool,
          "error",
          {},
          {
            metadata: {
              loginom: {
                v: 1,
                operationId: "operation-1",
                state: "settled",
                step: {
                  outcome: "check_required",
                  retryAvailable: false,
                  persistence: "unknown",
                  save: null,
                },
              },
            },
          },
        ),
      ]),
    ],
    onRpc({ rpcID, method, body }) {
      if (rpcID === "loginom.connection" && method === "probe") return { output: { reachable: true } }

      if (rpcID !== "loginom.write-outcome" || method !== "check") return
      expect(body).toMatchObject({ input: { sessionID, operationId: "operation-1" } })

      return {
        output: {
          status: "not_applied",
          operationId: "operation-1",
          step: { outcome: "not_applied", retryAvailable: false, persistence: "step_unsaved", save: null },
        },
      }
    },
  })
  await page.getByRole("button", { name: "Проверить состояние", exact: true }).click()
  await expect(page.getByText("Изменения шага не сохранены.")).toBeVisible()
  await expect(page.getByRole("button", { name: "Повторить шаг" })).toBeDisabled()
})

for (const outcome of ["applied", "not_applied", "unknown", "different-operation", "released-narrow", "released-desktop"] as const) {
  test(`Loginom: reconnect does not clear an uncertain write (${outcome})`, async ({ page }) => {
    let ready = false
    let checks = 0
    let prompts = 0
    const released = outcome.startsWith("released-")
    await setupTimeline(page, {
      locale: "ru",
      viewport: { width: outcome === "released-desktop" ? 1440 : 390, height: 844 },
      messages: [
        userMessage(),
        assistantMessage([
          toolPart(
            "prt_loginom_uncertain",
            writeTool,
            "error",
            {},
            {
              error: "LOGINOM_CALL_UNCERTAIN",
              metadata: {
                loginom: {
                  v: 1,
                  operationId: "write-2",
                  state: "settled",
                  status: "AMBIGUOUS",
                },
              },
            },
          ),
        ]),
      ],
      onRpc({ rpcID, method, body }) {
        if (rpcID === "loginom.connection" && method === "probe") return { output: { reachable: ready } }

        if (rpcID !== "loginom.write-outcome" || method !== "check") return
        checks++
        expect(body).toMatchObject({ input: { sessionID, operationId: "write-2" } })

        const negative = outcome === "not_applied" || outcome === "different-operation"

        return {
          output: {
            status: released ? "released" : negative ? "not_applied" : outcome,
            operationId: outcome === "different-operation" ? "another-operation" : "write-2",
            readback: outcome === "unknown" ? "changed" : "observed",
            step: negative
              ? { outcome: "not_applied", retryAvailable: true, persistence: "step_unsaved", save: null }
              : released
                ? { outcome: "released", reason: "node_removed", retryAvailable: false, persistence: "unknown", save: null }
                : undefined,
          },
        }
      },
      onPrompt: () => void prompts++,
    })

    const heading = page.getByRole("heading", { name: "Неизвестно, сработал ли шаг" })
    const check = page.getByRole("button", { name: "Проверить состояние", exact: true })
    const retry = page.getByRole("button", { name: "Повторить шаг", exact: true })
    await expect(heading).toBeVisible()
    await expect(page.getByText("Loginom пока не готов.")).toBeVisible()
    await expect(check).toBeDisabled()
    await expect(retry).toBeDisabled()
    await expect(page.getByText("Сохранение этого шага не подтверждено.")).toBeVisible()
    expect(checks).toBe(0)

    if (outcome === "unknown") {
      await expect(check).toBeInViewport()
      await page.screenshot({ path: test.info().outputPath("step-check-required-390.png"), animations: "disabled" })
    }

    ready = true
    await expect(check).toBeEnabled()
    await expect(retry).toBeDisabled()
    expect(checks).toBe(0)
    await check.click()

    if (outcome === "applied") {
      await expect(page.getByRole("heading", { name: "Шаг применён" })).toBeVisible()
      await expect(retry).toHaveCount(0)
    } else if (outcome === "not_applied") {
      await expect(page.getByText("Проверка показала: шаг не применён.")).toBeVisible()
      await expect(retry).toBeEnabled()
    } else if (released) {
      await expect(page.getByRole("heading", { name: "Шаг остановлен" })).toBeVisible()
      await expect(page.getByText("Узел удалён. Можно продолжить работу с пакетом.")).toBeVisible()
      await expect(check).toHaveCount(0)
      await expect(retry).toHaveCount(0)
      await expect(page.getByRole("img", { name: "Шаг Loginom требует внимания" })).toHaveCount(0)
      await page.screenshot({ path: test.info().outputPath(`step-${outcome}.png`), animations: "disabled" })
    } else {
      await expect(page.getByText("Узнать, сработал ли шаг, не удалось. Напишите «продолжай»: агент посмотрит на схему и доделает недостающее.")).toBeVisible()
      await expect(retry).toBeDisabled()
    }

    expect(checks).toBe(1)
    expect(prompts).toBe(0)
  })
}

test("Loginom: checks an uncertain Save by its operation ID", async ({ page }) => {
  const operationId = "save-checkpoint-1"

  const loginom = Schema.decodeUnknownSync(Schema.MutableJson)(
    decodeLoginomMetadata(undefined, {
      toolCallId: operationId,
      host: {
        kind: "save",
        step: {
          outcome: "check_required",
          reason: "unknown_write",
          retryAvailable: false,
          persistence: "unknown",
          save: null,
        },
      },
    }),
  )

  let checks = 0
  await setupTimeline(page, {
    locale: "ru",
    messages: [
      userMessage(),
      assistantMessage([
        toolPart(
          "prt_uncertain_save",
          "loginom_dock_action_run",
          "error",
          { action_key: "package.save_checkpoint", operation_id: operationId },
          { metadata: { loginom } },
        ),
      ]),
    ],
    onRpc({ rpcID, method, body }) {
      if (rpcID === "loginom.connection" && method === "probe") return { output: { reachable: true } }

      if (rpcID !== "loginom.write-outcome" || method !== "check") return

      expect(body).toMatchObject({ input: { sessionID, operationId } })
      checks++

      return {
        output: {
          status: "applied",
          operationId,
          step: {
            outcome: "completed",
            retryAvailable: false,
            persistence: "saved_through",
            save: { operationId, path: "/user/copy.lgp", throughStep: { operationId: "import-1", label: "Импорт" } },
          },
        },
      }
    },
  })

  const check = page.getByRole("button", { name: "Проверить состояние", exact: true })
  const retry = page.getByRole("button", { name: "Повторить шаг", exact: true })
  await expect(check).toBeEnabled()
  await expect(retry).toBeDisabled()
  await check.click()
  await expect(page.getByRole("heading", { name: "Шаг применён" })).toBeVisible()
  await expect(page.getByText("Последний сохранённый шаг — «Импорт».")).toBeVisible()
  await expect(retry).toHaveCount(0)
  expect(checks).toBe(1)
})

for (const [scope, width, newTimeline] of [
  ["local", 1440, false],
  ["local", 390, false],
  ["local", 1440, true],
  ["local", 390, true],
  ["workspace", 1440, false],
  ["workspace", 390, false],
  ["workspace", 1440, true],
  ["workspace", 390, true],
] as const) {
  const layout = newTimeline ? "new timeline" : "classic timeline"
  test(`Loginom: checks, accepts and continues writes through the session RPC (${scope}, ${layout}, ${width}px)`, async ({ page }, testInfo) => {
    const root = await mkdtemp(join(tmpdir(), "loginom-write-recovery-"))
    const entry = fileURLToPath(new URL("../utils/loginom-write-recovery-backend.ts", import.meta.url))

    const backend = spawn("bun", [entry, sessionID, scope], {
      env: isolatedEnv(root, { TMPDIR: root }),
      stdio: ["ignore", "ignore", "inherit", "ipc"],
    })

    const exited = once(backend, "exit")

    try {
      const [message] = await Promise.race([
        once(backend, "message", { signal: AbortSignal.timeout(15_000) }),
        exited.then(([code]) => {
          throw Error(`Loginom RPC fixture exited during startup (${code})`)
        }),
      ])

      const { directory, url, writeID, conflict, otherDirectorySessionID, otherWorkspaceSessionID } = Schema.decodeUnknownSync(
        Schema.Struct({
          directory: Schema.String,
          url: Schema.String,
          writeID: Schema.String,
          conflict: Schema.Struct({ messageID: Schema.String, callID: Schema.String }),
          otherDirectorySessionID: Schema.String,
          otherWorkspaceSessionID: Schema.String,
        }),
      )(message)

      const responses: { method: string; status: number; sessionHeader: string | undefined }[] = []
      const prompts: unknown[] = []
      await setupTimeline(page, {
        locale: "ru",
        viewport: { width, height: 900 },
        settings: { newTimeline },
        sessionMessages: [
          userMessage(),
          assistantMessage([
            toolPart(
              "prt_browser_recovery",
              "loginom_dock_action_run",
              "error",
              { action_key: "package.save_checkpoint", operation_id: "browser-recovery" },
              {
                error: "LOGINOM_CALL_UNCERTAIN",
                metadata: { loginom: { v: 1, operationId: "browser-recovery", state: "settled", step: unknownWriteStep } },
              },
            ),
          ], { id: "msg_browser_recovery" }),
          {
            id: "msg_loginom_restart",
            type: "idle",
            time: { created: 1700000003000 },
            outcome: "interrupted",
            interruption: { reason: "restart" },
          },
        ],
        beforeNavigate: async () => {
          await page.route((target) => target.pathname.startsWith("/api/rpc/loginom.write-outcome/"), async (route) => {
            // The timeline uses a synthetic directory. Forward the browser's session header and body to the real RPC.
            const request = route.request()
            const original = new URL(request.url())
            const endpoint = new URL(original.pathname + original.search, url)
            endpoint.searchParams.set("location[directory]", directory)
            const response = await route.fetch({ url: endpoint.href })
            responses.push({
              method: endpoint.pathname.split("/").at(-1) ?? "",
              status: response.status(),
              sessionHeader: request.headers()["x-opencode-session"],
            })
            await route.fulfill({ response })
          })
        },
        onRpc: ({ rpcID, method }) => {
          if (rpcID === "loginom.connection" && method === "probe") return { output: { reachable: true } }

          if (rpcID === "loginom.appVerified" && method === "summary")
            return { output: { facts: [], notVerified: [] } }

          if (rpcID === "loginom.package-state" && method === "snapshot")
            return {
              output: {
                open: false,
                path: null,
                modified: null,
                modifiedDetectedAt: null,
                lastSave: null,
                staleForSeconds: null,
              },
            }
        },
        onPrompt: ({ body }) => void prompts.push(body),
      })

      const accept = page.getByRole("button", { name: "Принять текущее содержимое", exact: true })
      await expect(accept).toHaveCount(0)
      await page.getByRole("button", { name: "Проверить состояние", exact: true }).click()
      await expect(accept).toBeEnabled()
      await accept.click()
      const accepted = page.getByRole("heading", { name: "Содержимое файла принято" })
      await expect(accepted).toBeVisible()
      await accepted.scrollIntoViewIfNeeded()
      expect(prompts).toEqual([])
      await page.screenshot({ path: testInfo.outputPath(`write-accept-${scope}-${width}.png`), animations: "disabled" })

      const callsURL = new URL("/fixture/accept-calls", url).href

      const hostCalls = async () => {
        const response = await page.request.get(callsURL)
        expect(response.status()).toBe(200)

        return response.json()
      }

      const acceptedInput = { sessionID, writeID }
      expect(await hostCalls()).toEqual([acceptedInput])
      const sessionRpc = new URL(`/api/experimental/rpc/session/${sessionID}/loginom.write-outcome/accept`, url)

      for (const foreignSession of [otherDirectorySessionID, otherWorkspaceSessionID]) {
        const denied = await page.request.post(sessionRpc.href, { data: { input: { sessionID: foreignSession, writeID } } })
        expect(denied.status()).toBe(400)
        expect(await denied.json()).toMatchObject({ type: "invalid_session" })
      }

      expect(await hostCalls()).toEqual([acceptedInput])

      sessionRpc.pathname = sessionRpc.pathname.replace(/accept$/, "acceptedCalls")
      const snapshot = await page.request.post(sessionRpc.href, { data: { input: { sessionID } } })
      expect(snapshot.status()).toBe(200)
      expect(await snapshot.json()).toMatchObject({
        output: { acceptedCalls: [{ sessionID, messageID: "msg_browser_recovery", callID: "prt_browser_recovery" }] },
      })

      const mismatchedSnapshot = await page.request.post(sessionRpc.href, {
        data: { input: { sessionID: otherDirectorySessionID } },
      })

      expect(mismatchedSnapshot.status()).toBe(400)

      await expect(page.getByRole("heading", { name: "Ход прерван" })).toBeVisible()
      const resume = page.getByRole("button", { name: "Продолжить", exact: true })
      await resume.click()
      await expect.poll(() => prompts).toMatchObject([{ metadata: { displayText: "Продолжить прерванный ход" } }])
      await expect(resume).toBeDisabled()
      await page.screenshot({ path: testInfo.outputPath(`write-continue-${scope}-${width}.png`), animations: "disabled" })
      expect(responses).toContainEqual({ method: "acceptedCalls", status: 200, sessionHeader: sessionID })
      expect(responses.filter((response) => response.method !== "acceptedCalls")).toEqual([
        { method: "check", status: 200, sessionHeader: sessionID },
        { method: "accept", status: 200, sessionHeader: sessionID },
        { method: "checkBeforeContinue", status: 200, sessionHeader: sessionID },
      ])

      sessionRpc.pathname = sessionRpc.pathname.replace(/acceptedCalls$/, "accept")

      const wrongCall = await page.request.post(sessionRpc.href, {
        data: { input: { ...acceptedInput, conflict: { ...conflict, callID: "missing-call" } } },
      })

      expect(await wrongCall.json()).toMatchObject({ output: { status: "unknown" } })
      expect(await hostCalls()).toEqual([acceptedInput])

      const reaccept = await page.request.post(sessionRpc.href, { data: { input: { ...acceptedInput, conflict } } })

      expect(await reaccept.json()).toMatchObject({ output: { status: "resolved_by_user" } })
      expect(await hostCalls()).toEqual([acceptedInput, { ...acceptedInput, conflict }])

      sessionRpc.pathname = sessionRpc.pathname.replace(/accept$/, "acceptedCalls")
      const afterReaccept = await page.request.post(sessionRpc.href, { data: { input: { sessionID } } })

      expect(await afterReaccept.json()).toMatchObject({
        output: { acceptedCalls: [
          { sessionID, messageID: "msg_browser_recovery", callID: "prt_browser_recovery" },
          { sessionID, ...conflict },
        ] },
      })
    } finally {
      if (backend.connected) backend.disconnect()
      await exited.catch(() => {})
      await rm(root, { recursive: true, force: true })
    }
  })
}

test("Loginom: refreshed history updates the save on the mounted failure", async ({ page }) => {
  const toolID = "prt_loginom_save_refresh"

  const failed = (saved: boolean) =>
    toolPart(
      toolID,
      writeTool,
      "error",
      {},
      {
        metadata: {
          loginom: {
            v: 1,
            operationId: "write-3",
            state: "settled",
            status: "AMBIGUOUS",
            step: {
              outcome: "check_required",
              retryAvailable: false,
              persistence: saved ? "saved_through" : "unknown",
              save: saved
                ? {
                    operationId: "save-1",
                    path: "/user/copy.lgp",
                    throughStep: { operationId: "read-1", label: "Импорт данных" },
                  }
                : null,
            },
          },
        },
      },
    )

  const history: SessionMessageInfo[] = [
    userMessage(),
    assistantMessage([failed(false), toolPart("prt_follow_up", "shell", "running", { command: "pwd" })]),
  ]

  const timeline = await setupTimeline(page, { locale: "ru", pageMessages: () => ({ items: history }) })
  const unconfirmed = page.getByText("Сохранение этого шага не подтверждено.")
  await expect(unconfirmed).toBeVisible()
  const heading = page.getByRole("heading", { name: "Неизвестно, сработал ли шаг" })
  const original = await heading.elementHandle()

  history[1] = assistantMessage([failed(true)])
  await timeline.send(status("idle"))

  await expect(page.getByText("Последний сохранённый шаг — «Импорт данных».")).toBeVisible()
  await expect(unconfirmed).toHaveCount(0)
  expect(await original?.evaluate((element) => element.isConnected)).toBe(true)
})

const wireJson = Schema.decodeUnknownSync(Schema.MutableJson)

function editReceipt(
  manualEdits: NonNullable<LoginomMetadata["manualEdits"]>,
  state: LoginomMetadata["state"],
  toolCallId = "edit-step",
) {
  return wireJson(
    decodeLoginomMetadata(undefined, {
      toolCallId,
      host: { manualEdits, verificationStale: true },
      operation: { operationId: toolCallId, state },
    }),
  )
}

for (const mode of ["detailed", "compact"] as const) {
  test(`shows manual Loginom edits in the ${mode} timeline`, async ({ page }, testInfo) => {
    const position = { x: 10, y: 20 }
    const added = { guid: "{98C84FBE-AD51-491A-BC90-A8BBC87067F8}", label: "Фильтр", type: "filter", position }
    const removed = { guid: "42f9a4f6-06ee-4327-8fd5-710bc67fb68b", label: "Сортировка", type: "sort", position }
    const imported = { guid: "4f0e864b-4b38-481f-8cb1-6cdfd0f146f6", label: "Импорт", type: "import", position }

    const before = {
      document: "sales-package",
      workflow: "sales",
      nodes: [imported, removed],
      links: [{ source: imported.guid, output: "data-out", target: removed.guid, input: "data-in" }],
    }

    const after = {
      ...before,
      nodes: [{ ...imported, label: "Продажи", position: { x: 40, y: 60 } }, added],
      links: [],
    }

    const step = graphSteps()
    step("chat", "previous-turn", 1).settle(null, before)
    const manualEdits = step("chat", "current-turn", 1).edits(after)

    if (!manualEdits) throw Error("The manual edits producer returned no report")

    const running = editReceipt(manualEdits, "running")
    const settled = editReceipt(manualEdits, "settled")

    const editID = "prt_graph_manual_edits"
    const emptyID = "prt_graph_no_edits"
    const saveID = "prt_graph_save"
    const tool = "loginom_dock_action_execute"
    const save = { action_key: "package.save_checkpoint" }

    let filterLabel = "Фильтр в окне"

    const snapshot = () => windowPackageSchema({
      ...after,
      name: "Продажи.lgp",
      navigation_path: [],
      nodes: after.nodes.map((node) => ({
        ...node,
        label: node.guid === added.guid ? filterLabel : node.label,
        ports: [],
      })),
    })

    let submitted = 0
    let schemaReads = 0
    let schemaAvailable = false

    const historyRequested = Promise.withResolvers<void>()
    const releaseHistory = Promise.withResolvers<void>()

    const opening = setupTimeline(page, {
      onRpc({ rpcID, method, body }) {
        if (rpcID !== "loginom.package" || method !== "schema") return

        expect(body).toEqual({ input: { sessionID } })
        schemaReads += 1

        return { output: { snapshot: schemaAvailable ? snapshot() : null } }
      },
      beforeMessagesResponse: async () => {
        if (mode === "compact") {
          historyRequested.resolve()
          await releaseHistory.promise
        }
      },
      locale: "ru",
      onPrompt: () => {
        submitted += 1
      },
      viewport: { width: mode === "detailed" ? 1280 : 390, height: 900 },
      settings: {
        timelineDetail: mode === "detailed" ? timelinePresets[1].value : timelinePresets[2].value,
        newTimeline: mode === "detailed",
      },
      messages: [
        userMessage([userText("Запусти схему с моими правками и сохрани пакет.")]),
        assistantMessage(
          [
            toolPart(
              editID,
              tool,
              "running",
              { action_key: "workflow.run" },
              {
                metadata: { loginomStep: receipts.waiting },
              },
            ),
          ],
          { completed: false },
        ),
      ],
    })

    const edits = page.locator(`[data-timeline-part-id="${renderedPartID(editID)}"]`)
    const saved = page.locator(`[data-timeline-part-id="${renderedPartID(saveID)}"]`)
    const empty = page.locator(`[data-timeline-part-id="${renderedPartID(emptyID)}"]`)

    if (mode === "compact") {
      try {
        await Promise.race([historyRequested.promise, opening.then(() => historyRequested.promise)])
        await expect(edits).toHaveCount(0)
      } finally {
        releaseHistory.resolve()
      }
    }

    const timeline = await opening
    await timeline.waitForPart(editID)

    const notice = page.getByText(/^Учёл ваши правки/)
    await expect(notice).toHaveCount(0)
    await timeline.send(partUpdated(toolPart(editID, tool, "running", {}, { metadata: { loginom: running } })))
    await expect(notice).toBeVisible()
    await expect(edits).toContainText(/^Учёл ваши правки[\s\S]*Работаю в Loginom/)
    await timeline.send(
      partUpdated(
        toolPart(
          editID,
          tool,
          "running",
          {},
          {
            metadata: { loginom: running, loginomStep: receipts.configuring },
          },
        ),
      ),
    )
    await expect(edits).toContainText(/^Учёл ваши правки[\s\S]*Собираю сценарий в Loginom/)
    await page.screenshot({
      path: testInfo.outputPath(`manual-edits-running-${page.viewportSize()?.width}.png`),
      animations: "disabled",
    })
    await timeline.send(
      partUpdated(
        toolPart(
          editID,
          tool,
          "completed",
          { action_key: "workflow.run" },
          {
            metadata: { loginom: settled },
          },
        ),
      ),
    )
    await timeline.send(
      partUpdated(
        toolPart(saveID, "loginom_dock_action_run", "completed", save, {
          metadata: { loginom: receipts.saveGraph },
        }),
      ),
    )
    await timeline.send(partUpdated(toolPart(emptyID, tool, "completed", {}, { metadata: { loginom: receipts.node } })))
    await timeline.send(
      partUpdated(textPart("prt_graph_follow_up", "Пакет сохранён. В сохранённой схеме узел называется «Левое».")),
    )

    await timeline.send([messageUpdated(assistantMessage([])), status("idle")])

    await expect(notice).toHaveCount(1)
    await expect(edits).toContainText(/^Учёл ваши правки[\s\S]*Выполнил шаг в Loginom/)
    await expect(saved).toContainText(/^В сохранённом пакете имя узла изменилось[\s\S]*Сохранил/)

    if (mode === "detailed") {
      await expect(edits.getByRole("listitem")).toHaveCount(5)

      for (const [subject, detail] of [
        ["Фильтр", "Узел добавлен"],
        ["Сортировка", "Узел удалён"],
        ["Продажи", "Было «Импорт»"],
        ["Продажи", "Перемещён из (10, 20) в (40, 60)"],
        ["Импорт → Сортировка", "Связь удалена · выход data-out → вход data-in"],
      ]) {
        await expect(edits.getByRole("listitem").filter({ hasText: detail })).toContainText(subject)
      }

      await expect.poll(() => schemaReads).toBeGreaterThan(0)
      await expect(edits.getByRole("button", { name: "Фильтр", exact: true })).toHaveCount(0)
    } else {
      await expect(notice).toHaveText(
        "Учёл ваши правки: переименовали «Импорт» в «Продажи», переместили «Продажи», добавили «Фильтр» и ещё 2 правки.",
      )
      await expect(edits.getByRole("listitem")).toHaveCount(0)
    }

    await expect(
      saved.getByText("В сохранённом пакете имя узла изменилось с «Слияние» на «Левое»", { exact: true }),
    ).toBeVisible()
    await expect(empty).toBeVisible()
    await expect(empty.getByText(/^Учёл ваши правки/)).toHaveCount(0)
    await expect(page.getByText("В сохранённой схеме узел называется «Левое».", { exact: false })).toBeVisible()

    await expect(page.getByRole("button", { name: /^(Кратко|Подробно)$/ })).toHaveCount(0)
    const width = page.viewportSize()?.width
    await page.screenshot({ path: testInfo.outputPath(`manual-edits-${width}.png`), animations: "disabled" })

    const composer = page.getByRole("textbox", { name: "Промпт", exact: true })
    await composer.fill("Черновик пользователя")
    await saved.getByRole("button", { name: "Попросить исправить", exact: true }).click()
    await expect(composer).toBeFocused()
    await expect(composer).toContainText("Черновик пользователя")
    await expect(composer).toContainText(
      'Проверьте, можно ли восстановить имя "Слияние" у узла 4527f5b0-c77f-4fcc-91be-fccae0406581, сейчас сохранённого как "Левое".',
    )
    expect(submitted).toBe(0)

    if (mode === "detailed") {
      // The notice reads the window's diagram once per visit.
      schemaAvailable = true
      await page.getByRole("button", { name: "Каталог", exact: true }).click()
      await expect(edits).toHaveCount(0)
      await page.goBack()
      const filter = edits.getByRole("button", { name: "Фильтр", exact: true })
      const rename = edits.getByRole("listitem").filter({ hasText: "Было «Импорт»" })
      await expect(edits.getByRole("button", { name: "Сортировка", exact: true })).toHaveCount(0)
      const diagram = page.getByRole("region", { name: "Схема пакета" })
      await rename.getByRole("button", { name: "Продажи", exact: true }).click()
      await expect(diagram.getByRole("button", { name: "Продажи", exact: true })).toHaveAttribute("aria-pressed", "true")
      // The diagram opens beside the conversation.
      await expect(filter).toBeVisible()
      filterLabel = "Фильтр после правки"
      await filter.click()
      await expect(diagram.getByRole("button", { name: "Фильтр после правки", exact: true })).toHaveAttribute(
        "aria-pressed",
        "true",
      )
      await expect(diagram.getByRole("button", { name: "Фильтр в окне", exact: true })).toHaveCount(0)
      await page.screenshot({ path: testInfo.outputPath("manual-edits-open-fresh-node-1280.png"), animations: "disabled" })
    }
  })
}

test("shares one window schema check across manual edit notices", async ({ page }, testInfo) => {
  const filter = {
    guid: "98c84fbe-ad51-491a-bc90-a8bbc87067f8",
    label: "Фильтр",
    type: "filter",
    position: { x: 10, y: 20 },
  }

  const sort = {
    guid: "42f9a4f6-06ee-4327-8fd5-710bc67fb68b",
    label: "Сортировка",
    type: "sort",
    position: { x: 250, y: 20 },
  }

  const before = { document: "unsaved-package", workflow: "sales", nodes: [], links: [] }
  const withFilter = { ...before, nodes: [filter] }
  const withBoth = { ...before, nodes: [filter, sort] }

  const step = graphSteps()
  step("chat", "baseline", 1).settle(null, before)
  const first = step("chat", "filter-turn", 1)
  const firstEdits = first.settle(withFilter, withFilter)
  first.delivered()
  const secondEdits = step("chat", "sort-turn", 1).settle(withBoth, withBoth)

  if (!firstEdits || !secondEdits) throw Error("The manual edits producer returned no report")

  const firstID = "prt_added_filter"
  const secondID = "prt_added_sort"
  const tool = "loginom_dock_action_execute"
  const input = { action_key: "workflow.run" }
  const release = Promise.withResolvers<void>()
  let reads = 0
  let reading = false
  let sortLabel = sort.label

  const timeline = await setupTimeline(page, {
    locale: "ru",
    viewport: { width: 1280, height: 900 },
    settings: { newTimeline: true, timelineDetail: timelinePresets[2].value },
    async onRpc({ rpcID, method, body }) {
      if (rpcID !== "loginom.package" || method !== "schema") return

      expect(body).toEqual({ input: { sessionID } })
      reads += 1

      // The managed window rejects a second schema read while it is serving the first.
      if (reading) return { output: { snapshot: null } }

      reading = true

      try {
        await release.promise

        return {
          output: {
            snapshot: windowPackageSchema({
              ...withBoth,
              name: "Продажи",
              navigation_path: [],
              nodes: [{ ...filter, ports: [] }, { ...sort, label: sortLabel, ports: [] }],
            }),
          },
        }
      } finally {
        reading = false
      }
    },
    messages: [
      userMessage([userText("Запусти схему с фильтром.")], { id: "msg_filter_user", created: 1700000000000 }),
      assistantMessage(
        [toolPart(firstID, tool, "completed", input, { metadata: { loginom: editReceipt(firstEdits, "settled", firstID) } })],
        { id: "msg_filter_assistant", parentID: "msg_filter_user", created: 1700000001000 },
      ),
      userMessage([userText("Запусти схему после сортировки.")], { id: "msg_sort_user", created: 1700000003000 }),
      assistantMessage(
        [toolPart(secondID, tool, "completed", input, { metadata: { loginom: editReceipt(secondEdits, "settled", secondID) } })],
        { id: "msg_sort_assistant", parentID: "msg_sort_user", created: 1700000004000 },
      ),
    ],
  })

  await timeline.waitForPart(firstID)
  await timeline.waitForPart(secondID)
  expect(reads).toBe(0)

  const firstRow = page.locator(`[data-timeline-part-id="${renderedPartID(firstID)}"]`)
  const secondRow = page.locator(`[data-timeline-part-id="${renderedPartID(secondID)}"]`)

  try {
    for (const row of [firstRow, secondRow])
      await row.getByRole("button", { name: "Показать подробности шага", exact: true }).click()
    await expect(firstRow.getByText("Узел добавлен", { exact: true })).toBeVisible()
    await expect(secondRow.getByText("Узел добавлен", { exact: true })).toBeVisible()
    await expect.poll(() => reads).toBeGreaterThan(0)
  } finally {
    release.resolve()
  }

  await expect(firstRow.getByRole("button", { name: filter.label, exact: true })).toBeVisible()
  const sortLink = secondRow.getByRole("button", { name: sort.label, exact: true })
  await expect(sortLink).toBeVisible()
  expect(reads).toBe(1)
  await page.screenshot({ path: testInfo.outputPath("manual-edits-shared-schema-1280.png"), animations: "disabled" })

  sortLabel = "Сортировка в окне"
  await sortLink.click()
  const diagram = page.getByRole("region", { name: "Схема пакета" })
  await expect(diagram.getByRole("button", { name: sortLabel, exact: true })).toHaveAttribute("aria-pressed", "true")
  expect(reads).toBe(2)
})

for (const newTimeline of [false, true]) {
  const view = newTimeline ? "new" : "classic"
  test(`keeps manual Loginom edits above the failure card in the ${view} timeline`, async ({ page }, testInfo) => {
    const id = "prt_manual_edits_before_failure"
    const tool = "loginom_dock_action_execute"
    const input = { action_key: "workflow.run" }
    const before = { document: "sales-package", workflow: "sales", nodes: [], links: [] }

    const filter = {
      guid: "98c84fbe-ad51-491a-bc90-a8bbc87067f8",
      label: "Фильтр",
      type: "filter",
      position: { x: 10, y: 20 },
    }

    const step = graphSteps()
    step("chat", "previous-turn", 1).settle(null, before)
    const manualEdits = step("chat", "current-turn", 1).edits({ ...before, nodes: [filter] })

    if (!manualEdits) throw Error("The manual edits producer returned no report")

    const width = newTimeline ? 1280 : 390

    const timeline = await setupTimeline(page, {
      locale: "ru",
      viewport: { width, height: 900 },
      settings: { newTimeline, timelineDetail: timelinePresets[2].value },
      messages: [
        userMessage(),
        assistantMessage(
          [toolPart(id, tool, "running", input, { metadata: { loginomStep: receipts.waiting } })],
          { completed: false },
        ),
      ],
    })

    await timeline.waitForPart(id)
    const row = page.locator(`[data-timeline-part-id="${renderedPartID(id)}"]`)
    const notice = row.getByText("Учёл ваши правки: добавили «Фильтр».", { exact: true })
    await timeline.send(
      partUpdated(toolPart(id, tool, "running", input, { metadata: { loginom: editReceipt(manualEdits, "running") } })),
    )
    await expect(notice).toBeVisible()

    const error = "LOGINOM_RUNTIME_UNAVAILABLE"
    await timeline.send([
      ...partUpdated(
        toolPart(id, tool, "error", input, {
          error,
          metadata: { isError: true, loginom: editReceipt(manualEdits, "settled") },
        }),
      ),
      messageUpdated(assistantMessage([])),
      status("idle"),
    ])

    const card = row.locator('[data-kind="tool-error-card"]')
    const disclosure = card.getByRole("button", { name: /Шаг Loginom/ })
    await expect(disclosure).toBeVisible()

    if ((await disclosure.getAttribute("aria-expanded")) === "false") await disclosure.click()
    await expect(card.getByText(error, { exact: true })).toBeVisible()
    await expect(notice).toBeVisible()
    await expect(row).toContainText(/^Учёл ваши правки[\s\S]*LOGINOM_RUNTIME_UNAVAILABLE/)
    await page.screenshot({ path: testInfo.outputPath(`manual-edits-failure-${width}.png`), animations: "disabled" })
  })
}

for (const newTimeline of [false, true]) {
  const view = newTimeline ? "new" : "classic"
  test(`keeps manual Loginom edits and the native error in the ${view} timeline`, async ({ page }, testInfo) => {
    const id = "prt_renamed_node_execution_failed"
    const tool = "dock_node_apply"
    const toolName = "loginom_" + tool
    const operationId = "failed-import"
    const input = { operation_id: operationId }
    const guid = "fc94c88b-6b37-451b-9d57-a9378122d8a3"
    const node = { guid, label: "Импорт", type: "imports.text", position: { x: 0, y: 0 } }
    const before = { document: "sales-package", workflow: "sales", nodes: [node], links: [] }

    const step = graphSteps()
    step("chat", "previous-turn", 1).settle(null, before)
    const manualEdits = step("chat", "execute-turn", 1).edits({ ...before, nodes: [{ ...node, label: "Продажи" }] })

    if (!manualEdits) throw Error("The manual edits producer returned no report")

    const width = newTimeline ? 1280 : 390

    const timeline = await setupTimeline(page, {
      locale: "ru",
      viewport: { width, height: 900 },
      settings: { newTimeline, timelineDetail: timelinePresets[2].value },
      messages: [
        userMessage([userText("Запусти узел «Продажи».")]),
        assistantMessage(
          [toolPart(id, toolName, "running", input, { metadata: { loginomStep: receipts.waiting } })],
          { completed: false },
        ),
      ],
    })

    await timeline.waitForPart(id)
    const row = page.locator(`[data-timeline-part-id="${renderedPartID(id)}"]`)
    const notice = row.getByText(/^Учёл ваши правки.*Импорт.*Продажи/)
    const fixture = fileURLToPath(new URL("../fixtures/loginom-native-failure.ts", import.meta.url))
    const json = execFileSync("bun", [fixture], { input: JSON.stringify({ id, guid, operationId, manualEdits }), encoding: "utf8" })
    const record = Schema.Record(Schema.String, Schema.MutableJson)

    const emitted = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Struct({
      progress: record,
      failure: Schema.Struct({ error: Schema.Struct({ message: Schema.String }), metadata: record }),
    })))(json)

    await timeline.send(partUpdated(toolPart(id, toolName, "running", input, { metadata: emitted.progress })))
    await expect(notice).toBeVisible()

    await timeline.send([
      ...partUpdated(toolPart(id, toolName, "error", input, {
        error: emitted.failure.error.message,
        metadata: emitted.failure.metadata,
      })),
      messageUpdated(assistantMessage([])),
      status("idle"),
    ])

    const reason = "Loginom сообщил после запуска: Loginom не ответил"
    await expect(row.getByText(reason, { exact: true })).toBeVisible()
    await expect(notice).toBeVisible()
    await expect(row).toContainText(/^Учёл ваши правки[\s\S]*Loginom сообщил после запуска: Loginom не ответил/)
    await page.screenshot({ path: testInfo.outputPath(`manual-edits-native-failure-${width}.png`), animations: "disabled" })
  })
}

test("shows the omitted manual edits count only once in the detailed timeline", async ({ page }) => {
  const before = {
    document: "sales-package",
    workflow: "sales",
    nodes: Array.from({ length: 23 }, (_, index) => ({
      guid: `removed-${index}`,
      label: `Фильтр ${index}`,
      type: "filter",
      position: { x: 0, y: index },
    })),
    links: [],
  }

  const next = graphSteps()
  next("chat", "previous-turn", 1).settle(null, before)
  const manualEdits = next("chat", "current-turn", 1).edits({ ...before, nodes: [] })

  if (!manualEdits) throw Error("The manual edits producer returned no report")

  const loginom = editReceipt(manualEdits, "settled")

  const id = "prt_omitted_manual_edits"

  const timeline = await setupTimeline(page, {
    locale: "ru",
    settings: { timelineDetail: timelinePresets[1].value },
    messages: [
      userMessage(),
      assistantMessage([toolPart(id, "loginom_dock_action_execute", "completed", {}, { metadata: { loginom } })]),
    ],
  })

  await timeline.waitForPart(id)
  const row = page.locator(`[data-timeline-part-id="${renderedPartID(id)}"]`)
  await expect(row.getByText("ещё 3 правки", { exact: true })).toBeVisible()
  await expect(row.getByText(/ещё 3 правки|Ручных правок не показано — 3/)).toHaveCount(1)
})
