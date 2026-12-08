import type { Page } from "@playwright/test"
import type { ServiceUnavailableError, SessionMessageAssistant, SessionMessageInfo } from "@opencode/client/promise"
import { RpcInternalError, SessionNotFoundError } from "@opencode/protocol/errors"
import { session } from "./app"
import type { MockResponse } from "./mock-api"
import { currentSession } from "./mock-server"
import { mockWorkspace } from "./workspace"

const directory = "/fixture/Documents/Loginom AI Agent/Без проекта/Запуск"

export const filename = "Учебный.lgp"

export const loginomFilename = "Качество данных.lgp"

const loginomPath = `/user/${loginomFilename}`

const allowed = `Разрешено один раз скачать «${loginomFilename}» из Loginom`

const downloadNotice = `Приложение скачало «${loginomFilename}» из Loginom`

export const wordOutput = `${directory}/Качество данных — описание.docx`

export const sessionID = "ses_documentation_wizard"

export const output = `${directory}/Учебный — описание.pdf`

const model = { id: "test-model", name: "Test Model" }

const alternative = { id: "alternative", name: "Alternative Model" }

export async function mockDocumentPackage(
  page: Page,
  mode:
    | "ready"
    | "loginom"
    | "unconfirmed"
    | "unknown"
    | "failed"
    | "stopped"
    | "timeout"
    | "cancel-before-start"
    | "lost-admission"
    | "lost-copy",
  draft?: string,
) {
  const history: SessionMessageInfo[] = []
  const remote = mode === "loginom"

  const seed = draft
    ? {
        locale: "ru",
        tabs: [{ draft, directory: "C:/OpenCode/Documentation" }],
        storage: {
          "opencode.e2e.loginom-composer": "1",
          "opencode.global.dat:model": {
            user: [model, alternative].map((item) => ({
              providerID: "test",
              modelID: item.id,
              visibility: "show",
            })),
          },
        },
      }
    : { locale: "ru" }

  const workspace = await mockWorkspace(page, {
    name: "Documentation",
    seed,
    pageMessages: () => ({ items: history }),
    provider: {
      all: [{ id: "test", name: "Test", models: { [model.id]: model, [alternative.id]: alternative } }],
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
  const downloading = Promise.withResolvers<unknown>()
  const downloadRelease = Promise.withResolvers<"ready" | "denied" | "offline">()
  const discards: { input: { runID: string; keep: boolean } }[] = []
  const deletes: string[] = []
  let cleanupOffline: "both" | "session" | undefined
  let sessionAbsent = false
  let prepareOffline = false
  const requests: string[] = []
  let waitCalls = 0

  if (remote) {
    await page.route(/\/api\/rpc\/loginom\.connection\/status(?:\?|$)/, (route) =>
      route.fulfill({
        json: {
          output: {
            ok: true,
            value: {
              revision: 1, generation: 1, url: "https://loginom.test/", username: "analyst",
              folder: "/user", hasPassword: false, state: "ready", failed: false,
            },
          },
        },
      }),
    )
    await page.route(/\/api\/rpc\/loginom\.connection\/probe(?:\?|$)/, (route) =>
      route.fulfill({ json: { output: { reachable: true } } }),
    )
    await page.route(/\/api\/rpc\/loginom\.packages\/list(?:\?|$)/, (route) =>
      route.fulfill({
        json: {
          output: {
            folder: "/user",
            entries: [
              { kind: "package", name: loginomFilename, path: loginomPath, modifiedAt: "2026-11-25T12:00:00Z", sizeBytes: 819200 },
            ],
            slow: false,
          },
        },
      }),
    )
    await page.route(/\/api\/rpc\/loginom\.runner\/downloadDocumentation(?:\?|$)/, async (route) => {
      requests.push("download")
      downloading.resolve(route.request().postDataJSON())

      const result = await downloadRelease.promise

      if (result === "offline") return route.abort()

      if (result === "denied") {
        return route.fulfill({
          status: 500,
          json: new RpcInternalError({ type: "rpc.internal", message: "RPC call failed" }),
        })
      }

      history.push(
        { id: "msg_loginom_permission", type: "system", time: { created: 1 }, description: allowed, text: "", metadata: { notice: "permission-replied" } },
        { id: "msg_loginom_download", type: "synthetic", time: { created: 2 }, description: downloadNotice, text: "", metadata: { noticePlacement: "separate" } },
      )

      return route.fulfill({ json: { output: {} } satisfies MockResponse<"rpcCall"> })
    })
  }

  await page.route(/\/api\/rpc\/loginom\.runner\/ready(?:\?|$)/, (route) =>
    route.fulfill({ json: { output: {} } satisfies MockResponse<"rpcCall"> }),
  )
  await page.route(/\/api\/rpc\/loginom\.runner\/prepareDocumentation(?:\?|$)/, (route) => {
    const input = route.request().postDataJSON().input
    preparing.resolve(remote ? input : input.runID)

    if (mode === "lost-copy" || prepareOffline) return route.abort()

    return route.fulfill({ json: { output: { directory, filename: remote ? loginomFilename : filename } } satisfies MockResponse<"rpcCall"> })
  })
  await page.route(/\/api\/session$/, async (route) => {
    if (route.request().method() !== "POST") return route.fallback()

    if (mode === "cancel-before-start") {
      creating.resolve()
      await release.promise
    }

    const created = session({
      id: sessionID,
      directory: workspace.directory,
      projectID: workspace.projectID,
      title: "Документировать пакет",
    })

    if (remote) workspace.sessions.push(created)

    return route.fulfill({
      json: { data: currentSession(created, workspace.directory) } satisfies MockResponse<"sessionCreate">,
    })
  })
  await page.route(new RegExp(`/api/session/${sessionID}(?:\\?|$)`), (route) => {
    if (route.request().method() !== "DELETE") return route.fallback()

    deletes.push(new URL(route.request().url()).pathname)

    if (cleanupOffline) return route.abort()

    if (sessionAbsent) {
      return route.fulfill({
        status: 404,
        json: new SessionNotFoundError({ sessionID, message: "Session not found" }),
      })
    }

    removed.resolve()

    return route.fulfill({ status: 204 })
  })
  await page.route(/\/api\/rpc\/loginom\.runner\/finishDocumentation(?:\?|$)/, (route) => {
    const input = route.request().postDataJSON()
    discards.push(input)

    if (cleanupOffline === "both") return route.abort()

    copyFinished.resolve(input)

    return route.fulfill({ json: { output: {} } satisfies MockResponse<"rpcCall"> })
  })
  await page.route(/\/api\/rpc\/loginom\.runner\/start(?:\?|$)/, async (route) => {
    requests.push("start")
    const request = route.request().postDataJSON()
    admitted.resolve(request)

    if (remote) {
      history.push({ id: "msg_document_package_prompt", type: "user", time: { created: 3 }, text: request.input.text })
    }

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
    const complete = remote || mode === "ready" || mode === "unknown" || mode === "unconfirmed" || mode === "timeout"

    const outcome =
      mode === "failed" ? "failed" : mode === "stopped" || mode === "lost-admission" ? "interrupted" : "succeeded"

    const assistant = {
      id: "msg_document_package_assistant",
      type: "assistant",
      agent: "build",
      model: { id: model.id, providerID: "test" },
      time: { created: 1, completed: 2 },
      content: [
        { type: "text", text: `Saved report. ${remote ? wordOutput : output}` },
        ...(complete
          ? [
              {
                type: "tool",
                id: "tool_document_package",
                time: { created: 1, completed: 2 },
                name: "package_docs_run",
                executed: false,
                state: {
                  status: "completed",
                  input: { operation: "emit", format: remote ? "docx" : "pdf" },
                  content: [{ type: "text", text: JSON.stringify({ output: remote ? wordOutput : output }) }],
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
    requests,
    downloading: downloading.promise,
    completeDownload: () => downloadRelease.resolve("ready"),
    failDownload: (failure: "denied" | "offline") => downloadRelease.resolve(failure),
    discards,
    deletes,
    setCleanupOffline: (offline?: "both" | "session") => { cleanupOffline = offline },
    setSessionAbsent: () => { sessionAbsent = true },
    setPrepareOffline: () => { prepareOffline = true },
    admitted: admitted.promise,
    preparing: preparing.promise,
    stopped: stopped.promise,
    creating: creating.promise,
    release: release.resolve,
    removed: removed.promise,
    copyFinished: copyFinished.promise,
  }
}
