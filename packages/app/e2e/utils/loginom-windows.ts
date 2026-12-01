import type { Page } from "@playwright/test"
import type { OpenCodeEvent } from "@opencode/client/promise"
import { Predicate } from "effect"
import { pageMessagesFrom, seed, SERVER, sessionHref, T0 } from "./app"
import type { MockServerConfig } from "./mock-server"
import { fixture, mockStressTimeline } from "./session-fixture"

const path = "/demo/Продажи.lgp"

const peerPath = "/demo/Импорт.lgp"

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

export const idleLoginomHeaderRpc: NonNullable<MockServerConfig["onRpc"]> = ({ rpcID, method }) => {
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

  if (rpcID === "loginom.work" && method === "busy") return { output: { busy: null } }

  if (rpcID === "loginom.windows" && method === "list") return { output: [] }
}

export async function openLoginomWindowFixture(
  page: Page,
  messageCount = 1,
  options: { noWindowList?: boolean; peerPackage?: boolean; accessFailures?: number; canCopy?: boolean } = {},
) {
  let open = true
  let packagePath = path
  let modified: boolean | null = true
  let lastSave: { path: string; confirmedAt: number } | null = null
  let modifiedDetectedAt: number | null = T0

  let windows = [
    currentWindow,
    options.peerPackage ? { ...otherWindow, package: { name: "Импорт.lgp", path: peerPath } } : otherWindow,
  ]

  let busy = false
  let busyUnavailable = false
  let unavailable = false
  let peerModified = false
  let peerStale = false
  let sequence = 0
  const snapshotRequests: { directory: string | null; body: unknown }[] = []
  const peerSnapshotRequests: typeof snapshotRequests = []
  const accessRequests: unknown[] = []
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
        if (
          Predicate.hasProperty(body, "input") &&
          Predicate.hasProperty(body.input, "sessionID") &&
          body.input.sessionID === fixture.sourceID
        ) {
          peerSnapshotRequests.push({ directory, body })

          return {
            output: {
              open: true,
              path: peerPath,
              modified: peerModified,
              modifiedDetectedAt: peerModified ? T0 : null,
              lastSave: null,
              staleForSeconds: peerStale ? 10 : null,
            },
          }
        }

        snapshotRequests.push({ directory, body })

        if (unavailable) {
          return {
            output: {
              open: null,
              path: null,
              modified: null,
              modifiedDetectedAt: null,
              lastSave: null,
              staleForSeconds: null,
            },
          }
        }

        const output = { open, path: open ? packagePath : null, modified, modifiedDetectedAt, lastSave, staleForSeconds: null }

        if (!options.canCopy || busy || (!open && !lastSave)) return { output }

        return {
          output: {
            ...output,
            copy: {
              document_id: "package-doc",
              workflow_id: "package-workflow",
              path: packagePath,
              lastSave: modified !== false,
            },
          },
        }
      }

      if (rpcID === "loginom.work" && method === "busy")
        return busyUnavailable
          ? { unavailable: true }
          : {
              output: {
                busy: busy
                  ? { version: 1, windowId: "a9792315-63e8-4a69-b674-c0581366ed02", operationId: "edit", active: true }
                  : null,
              },
            }

      if (rpcID === "loginom.package-access" && method === "recheck") {
        accessRequests.push(body)

        if (accessRequests.length <= (options.accessFailures ?? 0))
          return { output: { packagePath: path, kind: "unavailable" } }

        return { output: { packagePath: path, kind: "read_only", lockMarker: "unknown" } }
      }

      if (!options.noWindowList && rpcID === "loginom.windows" && method === "list") return { output: windows }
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
    peerSnapshotRequests,
    accessRequests,
    showRequest: () => page.getByLabel("Loginom actions").textContent(),
    save(nextPath = packagePath) {
      packagePath = nextPath
      modified = false
      modifiedDetectedAt = null
      lastSave = { path: packagePath, confirmedAt: T0 + 60_000 }
    },
    setBusy() {
      busy = true
    },
    setBusyUnavailable(value: boolean) {
      busyUnavailable = value
    },
    editPeer() {
      peerModified = true
    },
    stalePeer() {
      peerStale = true
    },
    setUnavailable(value: boolean) {
      unavailable = value
    },
    replaceOther() {
      windows = [currentWindow, { ...otherWindow, openedAt: T0 + 1 }]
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
