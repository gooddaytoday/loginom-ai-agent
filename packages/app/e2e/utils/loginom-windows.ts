import type { Page } from "@playwright/test"
import type { OpenCodeEvent } from "@opencode/client/promise"
import { pageMessagesFrom, seed, SERVER, sessionHref, T0 } from "./app"
import { fixture, mockStressTimeline } from "./session-fixture"

const path = "/demo/Продажи.lgp"
const currentWindow = {
  sessionID: fixture.targetID,
  generation: 7,
  package: { name: "Продажи.lgp", path },
  state: "open",
  openedAt: T0,
}
const otherWindow = {
  ...currentWindow,
  sessionID: fixture.sourceID,
  package: null,
  state: "minimized",
}

export async function openLoginomWindowFixture(page: Page, messageCount = 1) {
  let open = true
  let modified: boolean | null = true
  let lastSave: { path: string; confirmedAt: number } | null = null
  let modifiedDetectedAt: number | null = T0
  let windows = [currentWindow, otherWindow]
  let busy = false
  let unavailable = false
  let sequence = 0
  const snapshotRequests: { directory: string | null; body: unknown }[] = []
  await seed(page, { locale: "ru", theme: { id: "oc-2", scheme: "light" } })

  const server = await mockStressTimeline(page, {
    sessions: fixture.sessions.map((session) => ({
      ...session,
      title:
        session.id === currentWindow.sessionID
          ? "Продажи по регионам"
          : session.id === otherWindow.sessionID
            ? "Проверка импорта"
            : session.title,
    })),
    provider: {
      all: [{ id: "test", name: "Test", models: { local: { id: "local", name: "Local" } } }],
      connected: ["test"],
      default: { providerID: "test", modelID: "local" },
    },
    pageMessages: pageMessagesFrom({
      [fixture.targetID]: Array.from({ length: messageCount }, (_, index) => ({
        id: `msg_loginom_${String(index).padStart(2, "0")}`,
        type: "user",
        time: { created: T0 + index },
        text: messageCount === 1 ? "Соберём отчёт по продажам." : `Обсуждение отчёта, шаг ${index + 1}.`,
      })),
    }),
    onRpc({ rpcID, method, directory, body }) {
      if (rpcID === "loginom.package-state" && method === "snapshot") {
        snapshotRequests.push({ directory, body })
        return unavailable
          ? {
              output: {
                open: null,
                path: null,
                modified: null,
                modifiedDetectedAt: null,
                lastSave: null,
                staleForSeconds: null,
              },
            }
          : {
              output: { open, path: open ? path : null, modified, modifiedDetectedAt, lastSave, staleForSeconds: null },
            }
      }
      if (rpcID === "loginom.work" && method === "busy")
        return {
          output: {
            busy: busy
              ? { version: 1, windowId: "a9792315-63e8-4a69-b674-c0581366ed02", operationId: "edit", active: true }
              : null,
          },
        }
      if (rpcID === "loginom.package-access" && method === "recheck")
        return { output: { packagePath: path, kind: "read_only", lockMarker: "unknown" } }
      if (rpcID === "loginom.windows" && method === "list") return { output: windows }
    },
  })

  const pathToSession = sessionHref(fixture.targetID, "sidecar")
  await page.goto(
    `/e2e/utils/settings-wsl.html?${new URLSearchParams({ server: SERVER, mode: "stopped", path: pathToSession, loginomWindow: "taskbar" })}`,
  )

  const notify = () =>
    server.push([
      {
        type: "rpc.loginom.windows.changed",
        id: `evt_loginom_${++sequence}`,
        created: T0 + sequence,
        location: { directory: fixture.directory },
        data: {},
      } satisfies OpenCodeEvent,
    ])

  return {
    snapshotRequests,
    showRequest: () => page.getByLabel("Loginom actions").textContent(),
    save() {
      modified = false
      modifiedDetectedAt = null
      lastSave = { path, confirmedAt: T0 + 60_000 }
    },
    setBusy() {
      busy = true
    },
    setUnavailable(value: boolean) {
      unavailable = value
    },
    replaceOther() {
      windows = [currentWindow, { ...otherWindow, generation: 8 }]
    },
    async closePackage() {
      open = false
      modified = null
      busy = false
      windows = [{ ...currentWindow, package: null }]
      await notify()
    },
  }
}
