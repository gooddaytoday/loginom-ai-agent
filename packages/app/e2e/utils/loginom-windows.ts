import type { Page } from "@playwright/test"
import type { OpenCodeEvent } from "@opencode/client/promise"
import { Predicate } from "effect"
import { pageMessagesFrom, seed, SERVER, sessionHref, T0 } from "./app"
import { packageNodeGuids, savedPackageFixture } from "./loginom-schema"
import { MockUnsupported } from "./mock-api"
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
  options: {
    noWindowList?: boolean
    peerPackage?: boolean
    accessFailures?: number
    canCopy?: boolean
    storedPath?: boolean
    savedSchema?: boolean
    untitled?: boolean
    beforeOpen?: () => Promise<void>
  } = {},
) {
  let open = true
  const initialPath = options.storedPath ? "/common" + path : path
  const selectedWindow = { ...currentWindow, package: { ...currentWindow.package, path: initialPath } }
  let packagePath = options.untitled ? null : initialPath
  let schemaAvailable = options.savedSchema === true
  let modified: boolean | null = true
  let lastSave: { path: string; confirmedAt: number } | null = null
  let modifiedDetectedAt: number | null = T0

  type Shown = Omit<typeof currentWindow, "package"> & {
    package: { name: string | null; path: string | null } | null
    leaving?: boolean
  }

  let windows: Shown[] = [
    options.untitled ? { ...selectedWindow, package: { name: null, path: null } } : selectedWindow,
    options.peerPackage ? { ...otherWindow, package: { name: "Импорт.lgp", path: peerPath } } : otherWindow,
  ]

  let busy = false
  let busyUnavailable = false
  let unavailable = false
  let peerModified = false
  let peerStale = false
  let leaving = false
  let unfinished = false
  const closeRequests: unknown[] = []
  let cachedReads = 0
  let sequence = 0
  const snapshotRequests: { directory: string | null; body: unknown }[] = []
  const peerSnapshotRequests: typeof snapshotRequests = []
  const accessRequests: unknown[] = []
  const variableRequests: typeof snapshotRequests = []
  const schemaRequests: typeof snapshotRequests = []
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

        if (unavailable || unfinished) {
          return {
            output: {
              open: null,
              path: null,
              modified: null,
              modifiedDetectedAt: null,
              lastSave: null,
              staleForSeconds: null,
              ...(unfinished && { unfinished }),
            },
          }
        }

        const output = {
          open,
          path: open ? packagePath : null,
          modified,
          modifiedDetectedAt,
          lastSave,
          staleForSeconds: cachedReads > 0 ? 0 : null,
          ...(leaving && { targetId: "package-target" }),
        }
        cachedReads = Math.max(0, cachedReads - 1)

        if (!options.canCopy || !packagePath || busy || (!open && !lastSave)) return { output }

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

      if (rpcID === "loginom.package-state" && method === "close") {
        closeRequests.push(body)
        return { output: { status: "closed" } }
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
          return { output: { packagePath: initialPath, kind: "unavailable" } }

        return { output: { packagePath: initialPath, kind: "read_only", lockMarker: "unknown" } }
      }

      if (rpcID === "loginom.package-variables") {
        variableRequests.push({ directory, body })

        if (method !== "stored") return { unavailable: true }

        return {
          output: {
            snapshot: {
              source: "saved",
              definitionsCoverage: "complete",
              defaultsCoverage: "complete",
              usagesCoverage: "partial",
              truncated: false,
              definitions: [{ name: "Период", type: "dtString" }, { name: "Режим", type: "dtBoolean" }],
              defaults: [{ name: "Период", value: "Ноябрь" }],
              usages: [{
                kind: "binding",
                scope: "package",
                name: "Период",
                module: "Unit1",
                branch: [],
                nodeId: packageNodeGuids.filter,
                nodeLabel: "Фильтр продаж",
                parameter: "Filter.Expression",
              }, ...(options.savedSchema ? [{
                kind: "binding",
                scope: "package",
                name: "Период",
                module: "Unit1",
                branch: ["Контроль качества"],
                nodeId: packageNodeGuids.nested,
                nodeLabel: "Внутренняя проверка",
                parameter: "Filter.Expression",
              }] : [])],
            },
          },
        }
      }

      if (
        rpcID === "loginom.package" && method === "storedSchema" && directory === fixture.directory &&
        Predicate.hasProperty(body, "input") && Predicate.hasProperty(body.input, "path") &&
        Predicate.hasProperty(body.input, "generation") && body.input.path === initialPath && body.input.generation === 7
      ) {
        schemaRequests.push({ directory, body })

        return { output: { snapshot: schemaAvailable ? savedPackageFixture : null } }
      }

      if (rpcID === "loginom.windows" && method === "list")
        return options.noWindowList
          ? new MockUnsupported({ message: "The mock server has no loginom.windows.list RPC" })
          : { output: windows }
    },
  })

  const pathToSession = sessionHref(fixture.targetID, "sidecar")
  await options.beforeOpen?.()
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
    variableRequests,
    schemaRequests,
    setSchemaAvailable(value: boolean) {
      schemaAvailable = value
    },
    showRequest: () => page.getByLabel("Loginom actions").textContent(),
    async save(nextPath = packagePath ?? initialPath) {
      const firstSave = packagePath === null
      packagePath = nextPath
      modified = false
      modifiedDetectedAt = null
      lastSave = { path: nextPath, confirmedAt: T0 + 60_000 }

      if (firstSave) {
        windows = [{ ...selectedWindow, package: { ...selectedWindow.package, path: nextPath } }, ...windows.slice(1)]
        await notify()
      }
    },
    closeRequests,
    setBusy() {
      busy = true
    },
    /** The network closed: the window has to go, and the next `reads` of its package repeat an earlier answer. */
    async leave(reads: number, step?: "unfinished") {
      leaving = true
      unfinished = step === "unfinished"
      cachedReads = reads
      windows = [{ ...selectedWindow, leaving: true }, ...windows.slice(1)]
      await notify()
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
      windows = [selectedWindow, { ...otherWindow, openedAt: T0 + 1 }]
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
