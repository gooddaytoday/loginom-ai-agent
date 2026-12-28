import { PackageUploadTarget, type InputFile } from "./inputs"
import type { FileReference, ReferenceSnapshot } from "./file-reference"
export * as LoginomHost from "./adapter"

import { randomUUID } from "node:crypto"
import { transport, type Port } from "./transport"
import type { CopyRequest } from "./package-copy"
import { decodePackageInspection, packageInspectTimeout } from "./package-inspect"
import { HostTaskScope } from "./task-scope"
import { DashboardDelete, DashboardDeleteResult, DashboardOperation, DashboardVersionList, PublicationRef, PublicationSource, PublicationWrite, decodeDashboardDeleteResult } from "./dashboard"
import type { DashboardStorageOperation } from "../../loginom-runtime/src/dashboard-storage.mjs"
import { Option, Schema } from "effect"
import { runtimeCallTimeout } from "../../loginom-runtime/src/call-timeout.mjs"
import { withLoginomMetadata } from "../../loginom-runtime/client/lib/loginom-feed-metadata.mjs"
import { BusySnapshot, decodeBusy, decodeManualEditProgress, decodeStepProgress, decodeVerifiedUpload, type DockProgress } from "./step-progress"
import { NodeOutputSample, type NodeOutputReceipt } from "./node-output"
import { ReadExports } from "./node-read-exports"

const state: { connection?: ReturnType<typeof transport> } = {}
export function connect(port: Port) {
  state.connection?.close()
  state.connection = transport(port)
}
export function disconnect() {
  state.connection?.close()
  state.connection = undefined
}
export async function readNodeOutput(session: string, receipt: NodeOutputReceipt) {
  if (!state.connection) return null
  const value = await state.connection.request("nodeOutput", { run: randomUUID(), session, receipt }, 25_000)
  return Schema.decodeUnknownSync(Schema.NullOr(NodeOutputSample))(value)
}
export async function busy(session: string) {
  const connection = state.connection
  if (!connection) return null
  return Schema.decodeUnknownSync(Schema.NullOr(BusySnapshot))(await connection.request("busy", { session }, 6_000))
}
export async function acquire(session: string) {
  const connection = state.connection
  if (!connection) return
  const run = randomUUID()
  const value = await connection.request("acquire", { session, run })
  if (!value) throw new Error("LOGINOM_HOST_NOT_READY")
  if (typeof value !== "object" || !("generation" in value) || typeof value.generation !== "number")
    throw new Error("LOGINOM_HANDSHAKE_INVALID")
  const queue = { tail: Promise.resolve(), released: false, generation: value.generation }
  let callActive = false
  const observe = (reply: unknown) => {
    if (
      reply &&
      typeof reply === "object" &&
      "generation" in reply &&
      typeof reply.generation === "number" &&
      Number.isSafeInteger(reply.generation) &&
      reply.generation >= 0
    )
      queue.generation = reply.generation
  }
  async function queued<T>(dispatch: () => Promise<T>) {
    const previous = queue.tail
    const next = Promise.withResolvers<void>()
    queue.tail = next.promise
    await previous
    try {
      if (queue.released) throw new Error("LOGINOM_RUN_ABORTED")
      return await dispatch()
    } finally {
      next.resolve()
    }
  }
  async function dashboard(method: DashboardStorageOperation, input: DashboardOperation | DashboardDelete | (DashboardOperation & { content: string; expected: PublicationRef | null }), signal?: AbortSignal) {
    const abort = () => { void connection!.request("interrupt", { run }).catch(() => undefined) }
    return queued(async () => {
      if (signal?.aborted) throw new Error("DASHBOARD_CANCELLED")
      signal?.addEventListener("abort", abort, { once: true })
      try { return await connection!.request(method, { ...input, run }, undefined, observe) }
      catch (error) {
        if (error instanceof Error && ["LOGINOM_HOST_CLOSED", "LOGINOM_HOST_TIMEOUT", "LOGINOM_REPLY_INVALID"].includes(error.message)) {
          if (method === "dashboardDelete") throw new Error("DASHBOARD_DELETE_UNKNOWN")
          if (method === "dashboardPublish" && error.message !== "LOGINOM_REPLY_INVALID") throw new Error("DASHBOARD_WRITE_UNKNOWN")
        }
        throw error
      }
      finally { signal?.removeEventListener("abort", abort) }
    })
  }
  return {
    async dashboardRead(input: DashboardOperation, signal?: AbortSignal): Promise<PublicationSource | null> {
      return Schema.decodeUnknownSync(Schema.NullOr(PublicationSource))(await dashboard("dashboardRead", input, signal))
    },
    async dashboardPublish(input: DashboardOperation & { content: string; expected: PublicationRef | null }, signal?: AbortSignal): Promise<PublicationWrite> {
      const result = await dashboard("dashboardPublish", input, signal)
      if (!Schema.is(PublicationWrite)(result)) throw new Error("DASHBOARD_WRITE_UNKNOWN")
      return result
    },
    async dashboardVersions(input: DashboardOperation, signal?: AbortSignal): Promise<DashboardVersionList> {
      const result = Schema.decodeUnknownOption(DashboardVersionList, { onExcessProperty: "error" })(
        await dashboard("dashboardVersions", input, signal),
      )
      if (Option.isNone(result)) throw new Error("LOGINOM_REPLY_INVALID")
      return result.value
    },
    async dashboardDelete(input: DashboardDelete, signal?: AbortSignal): Promise<DashboardDeleteResult> {
      const result = decodeDashboardDeleteResult(await dashboard("dashboardDelete", input, signal), input.expected.length)
      if (Option.isNone(result)) throw new Error("DASHBOARD_DELETE_UNKNOWN")
      return result.value
    },
    get generation() {
      return queue.generation
    },
    async admit(userMessage: string, files: InputFile[]) {
      return queued(() => connection.request("admit", { run, userMessage, files }, undefined, observe))
    },
    // Private backend API: never advertise grants or OS paths as MCP arguments.
    async reserveReference(userMessage: string, name: string, snapshot: ReferenceSnapshot): Promise<FileReference> {
      return queued(async () => {
        const value = await connection.request(
          "referenceReserve",
          { run, userMessage, name, snapshot },
          undefined,
          observe,
        )
        return value as FileReference
      })
    },
    async admitReference(reference: FileReference) {
      return queued(() => connection.request("referenceAdmit", { run, reference }, undefined, observe))
    },
    async discardReference(grant: string) {
      return queued(() => connection.request("referenceDiscard", { run, grant }, undefined, observe))
    },
    async scope(mode: HostTaskScope.Request["mode"], scope: HostTaskScope.Info, signal?: AbortSignal) {
      return queued(async () => {
        if (signal?.aborted) throw new Error("LOGINOM_RUN_ABORTED")
        return Schema.decodeUnknownSync(HostTaskScope.Info)(
          await connection.request("scope", { run, mode, scope }, undefined, observe),
        )
      })
    },
    async packageCopy(input: CopyRequest, signal?: AbortSignal) {
      const abort = () => { void connection.request("interrupt", { run }).catch(() => undefined) }
      return queued(async () => {
        if (signal?.aborted) return { failure: { code: "not_applied", data: {} } }
        signal?.addEventListener("abort", abort, { once: true })
        try {
          return await connection.request("packageCopy", { run, ...input }, 480_000, observe)
        } finally {
          signal?.removeEventListener("abort", abort)
        }
      })
    },
    async packageInspect(path: string, signal?: AbortSignal) {
      const abort = () => { void connection.request("interrupt", { run }).catch(() => undefined) }
      return queued(async () => {
        if (signal?.aborted) throw Error("LOGINOM_PACKAGE_FOLDER_CANCELLED")
        signal?.addEventListener("abort", abort, { once: true })
        try {
          const value = await connection.request("packageInspect", { run, path }, packageInspectTimeout, observe)
          if (signal?.aborted) throw Error("LOGINOM_PACKAGE_FOLDER_CANCELLED")
          return decodePackageInspection(value)
        } finally {
          signal?.removeEventListener("abort", abort)
        }
      })
    },
    async tools() {
      return connection.request("tools", { run }, undefined, observe)
    },
    async packageUploadTarget(admissionID: string, name: string) {
      return queued(async () =>
        Schema.decodeUnknownSync(PackageUploadTarget)(
          await connection.request("packageUploadTarget", { run, admissionID, name }, undefined, observe),
        ),
      )
    },
    async artifactUploadTarget(artifactId: string, grantId: string) {
      return queued(async () =>
        Schema.decodeUnknownSync(Schema.Struct({
          name: Schema.NonEmptyString,
          destination: Schema.NonEmptyString,
          sha256: Schema.optional(Schema.String),
        }))(
          await connection.request("artifactUploadTarget", { run, artifactId, grantId }, undefined, observe),
        ),
      )
    },
    async planReadExports(name: string, args: unknown, userMessage: string, signal: AbortSignal, approvedReadExports: typeof ReadExports.Type) {
      return queued(async () => {
        signal.throwIfAborted()
        const plan = await connection.request("call", { run, name, args, userMessage, planReadExports: true, approvedReadExports }, 30_000, observe)
        signal.throwIfAborted()
        return Schema.decodeUnknownSync(ReadExports)(plan)
      })
    },
    async call(
      name: string,
      args: unknown,
      userMessage: string,
      signal?: AbortSignal,
      admissions?: { userMessage: string; files: InputFile[] }[],
      packageInput?: { admissionID: string; file: InputFile; target: PackageUploadTarget },
      scanReceipt?: { profile_id: string; records: number; sha256: string; bytes: number; identity: unknown; basis: "backend_exact_scan" },
      progress?: (value: DockProgress) => void,
      invocation?: { turn: string; call: string },
      approvedReadExports?: typeof ReadExports.Type,
      repeatOutside?: true,
      /** Files that hold a result of an earlier turn: a save must leave the open one as it is. */
      keptResults?: string[],
    ) {
      // Serialize before transport admission so waiting does not consume the IPC timeout
      // or create durable recovery records for calls that have not started.
      const abort = () => {
        void connection.request("interrupt", { run }).catch(() => undefined)
      }
      // Receipt lookup can finish during Save without admitting files or interrupting the active call.
      const reviewReceipt = callActive && !queue.released && !signal?.aborted && name === "dock_operation_inspect" && !packageInput
        ? connection.request("call", { run, name, args, userMessage, reviewReceiptOnly: true },
          6_000, observe, undefined, signal).catch((error: unknown) => {
          if (!(error instanceof Error && error.message === "LOGINOM_CALL_BUSY")) throw error
          return null
        })
        : undefined
      const result = queued(async () => {
        if (reviewReceipt) {
          const receipt = await reviewReceipt
          if (receipt !== null) return receipt
        }
        if (queue.released || signal?.aborted) throw new Error("LOGINOM_RUN_ABORTED")
        callActive = true
        try {
          signal?.addEventListener("abort", abort, { once: true })
          return await connection.request(
            "call",
            { run, name, args, userMessage, admissions, ...(packageInput ? { packageInput } : {}), ...(scanReceipt ? { scanReceipt } : {}), ...(progress ? { stepProgress: true } : {}), ...(invocation ? { invocation } : {}), ...(approvedReadExports ? { approvedReadExports } : {}), ...(repeatOutside ? { repeatOutside } : {}), ...(keptResults?.length ? { keptResults } : {}) },
            Math.max(180_000, runtimeCallTimeout(name, args) + 30_000),
            observe,
            progress && ((value) => {
              if (queue.released) return
              const upload = decodeVerifiedUpload(value)
              if (packageInput && Option.isSome(upload)) {
                progress(upload.value)
                return
              }
              if (signal?.aborted) return
              if (value && typeof value === "object" && "busy" in value) {
                const busy = decodeBusy(value.busy)
                if (!busy) return
                const { _meta } = withLoginomMetadata({}, {
                  operationId: busy.operationId,
                  state: busy.active ? "running" : "settled",
                  busy,
                })
                if (_meta?.loginom) progress({ loginom: _meta.loginom })
              } else if (value && typeof value === "object" && "loginomFields" in value) {
                const fields = decodeManualEditProgress(value.loginomFields)
                if (fields._tag === "Some") progress({ loginomFields: fields.value })
              } else {
                const update = decodeStepProgress(value)
                if (update) progress({ loginomStep: update })
              }
            }),
          )
        } finally {
          callActive = false
          signal?.removeEventListener("abort", abort)
        }
      })
      return reviewReceipt ? Promise.race([reviewReceipt.then(receipt => receipt ?? result), result]) : result
    },
    async release() {
      queue.released = true
      await connection.request("release", { run }).catch(() => undefined)
    },
  }
}
