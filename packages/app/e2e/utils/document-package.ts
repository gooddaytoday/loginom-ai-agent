import type { Page } from "@playwright/test"
import type { ServiceUnavailableError, SessionMessageAssistant } from "@opencode/client/promise"
import type { MockResponse } from "./mock-api"
import { currentSession } from "./mock-server"
import { mockWorkspace } from "./workspace"

const directory = "/fixture/Documents/Loginom AI Agent/Без проекта/Запуск"

export const filename = "Учебный.lgp"

export const sessionID = "ses_documentation_wizard"

export const output = `${directory}/Учебный — описание.pdf`

const model = { id: "test-model", name: "Test Model" }

export async function mockDocumentPackage(
  page: Page,
  mode:
    | "ready"
    | "unconfirmed"
    | "unknown"
    | "failed"
    | "stopped"
    | "timeout"
    | "cancel-before-start"
    | "lost-admission"
    | "lost-copy",
) {
  const workspace = await mockWorkspace(page, {
    name: "Documentation",
    seed: { locale: "ru" },
    provider: {
      all: [{ id: "test", name: "Test", models: { [model.id]: model } }],
      connected: ["test"],
      default: { providerID: "test", modelID: model.id },
    },
  })
  const admitted = Promise.withResolvers<unknown>()
  const preparing = Promise.withResolvers<unknown>()
  const stopped = Promise.withResolvers<unknown>()
  const creating = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const removed = Promise.withResolvers<void>()
  const copyFinished = Promise.withResolvers<unknown>()
  const waitRelease = Promise.withResolvers<void>()
  let waitCalls = 0
  await page.route(/\/api\/rpc\/loginom\.runner\/ready(?:\?|$)/, (route) =>
    route.fulfill({ json: { output: {} } satisfies MockResponse<"rpcCall"> }),
  )
  await page.route(/\/api\/rpc\/loginom\.runner\/prepareDocumentation(?:\?|$)/, (route) => {
    preparing.resolve(route.request().postDataJSON().input.runID)

    if (mode === "lost-copy") return route.abort()

    return route.fulfill({ json: { output: { directory, filename } } satisfies MockResponse<"rpcCall"> })
  })
  await page.route(/\/api\/session$/, async (route) => {
    if (route.request().method() !== "POST") return route.fallback()

    if (mode === "cancel-before-start") {
      creating.resolve()
      await release.promise
    }

    return route.fulfill({
      json: {
        data: currentSession({ id: sessionID, projectID: workspace.projectID }, workspace.directory),
      } satisfies MockResponse<"sessionCreate">,
    })
  })
  await page.route(new RegExp(`/api/session/${sessionID}(?:\\?|$)`), (route) => {
    if (route.request().method() !== "DELETE") return route.fallback()

    removed.resolve()

    return route.fulfill({ status: 204 })
  })
  await page.route(/\/api\/rpc\/loginom\.runner\/finishDocumentation(?:\?|$)/, (route) => {
    copyFinished.resolve(route.request().postDataJSON())

    return route.fulfill({ json: { output: {} } satisfies MockResponse<"rpcCall"> })
  })
  await page.route(/\/api\/rpc\/loginom\.runner\/start(?:\?|$)/, async (route) => {
    admitted.resolve(route.request().postDataJSON())

    if (mode === "lost-admission") {
      await release.promise

      return route.abort()
    }

    return route.fulfill({ json: { output: { granted: true } } satisfies MockResponse<"rpcCall"> })
  })
  await page.route(`**/api/experimental/session/${sessionID}/wait`, async (route) => {
    if (route.request().method() !== "POST") return route.fallback()

    waitCalls += 1

    if (mode === "unknown" && waitCalls === 1) {
      return route.fulfill({
        status: 503,
        // oxlint-disable-next-line anti-slop-effect/no-manual-tagged-construction -- declared error on the wire
        json: { _tag: "ServiceUnavailableError", message: "Session state unavailable" } satisfies ServiceUnavailableError,
      })
    }

    if (mode === "timeout") {
      if (waitCalls === 1) await waitRelease.promise
      else waitRelease.resolve()
    }

    if (mode === "stopped" || mode === "lost-admission") await stopped.promise

    return route.fulfill({ status: 204 })
  })
  await page.route(new RegExp(`/api/session/${sessionID}/interrupt(?:\\?|$)`), (route) => {
    stopped.resolve(new URL(route.request().url()).searchParams.get("resume"))

    return route.fulfill({ json: { interrupted: true } satisfies MockResponse<"sessionInterrupt"> })
  })
  await page.route(`**/api/session/${sessionID}/context`, (route) => {
    const complete = mode === "ready" || mode === "unknown" || mode === "unconfirmed" || mode === "timeout"

    const outcome =
      mode === "failed" ? "failed" : mode === "stopped" || mode === "lost-admission" ? "interrupted" : "succeeded"

    const assistant = {
      id: "msg_document_package_assistant",
      type: "assistant",
      agent: "build",
      model: { id: model.id, providerID: "test" },
      time: { created: 1, completed: 2 },
      content: [
        { type: "text", text: `Saved Word and PDF. ${output}` },
        ...(complete
          ? [
              {
                type: "tool",
                id: "tool_document_package",
                time: { created: 1, completed: 2 },
                name: "package_docs_run",
                executed: true,
                state: {
                  status: "completed",
                  input: { operation: "emit", format: "pdf" },
                  content: [{ type: "text", text: JSON.stringify({ output }) }],
                },
              } satisfies SessionMessageAssistant["content"][number],
            ]
          : []),
      ],
    } satisfies SessionMessageAssistant

    return route.fulfill({
      json: {
        data: [
          ...(mode === "failed" ? [] : [assistant]),
          { id: "msg_document_package_idle", time: { created: 2 }, type: "idle", outcome },
        ],
      } satisfies MockResponse<"sessionContext">,
    })
  })

  return {
    admitted: admitted.promise,
    preparing: preparing.promise,
    stopped: stopped.promise,
    creating: creating.promise,
    release: release.resolve,
    removed: removed.promise,
    copyFinished: copyFinished.promise,
  }
}
