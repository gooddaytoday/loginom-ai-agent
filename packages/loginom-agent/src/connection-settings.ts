import { createHash } from "node:crypto"
import { hostError } from "@loginom-ai-agent/loginom-host/errors"
import { Loginom } from "@loginom-ai-agent/loginom-host/loginom"
import {
  Address,
  ConnectionProbe,
  ConnectionSettingsRpc,
  settingsAddress,
  type Candidate,
  type Issue,
  type Recovery,
  type Status,
} from "@loginom-ai-agent/loginom-host/settings-rpc"
import type { RpcHandlers } from "@opencode/plugin/promise/rpc"
import { Schema } from "effect"
import { Product } from "@loginom-ai-agent/product"
import { ServiceHost } from "./host"
import { administratorAddresses, administratorLoginom, opensAt, refusedAddress } from "./network-address"

type Request = typeof ServiceHost.connectionSettings.request

function recoveryToken(ids: readonly string[]) {
  return createHash("sha256").update(JSON.stringify(ids.toSorted())).digest("hex")
}

const pendingOutcomes = new Map<string, NonNullable<Status["pendingOutcome"]>>([
  ["LOGINOM_PENDING_RESUME_FAILED", "pendingResumeFailed"],
  ["LOGINOM_PENDING_NOT_APPLIED", "pendingNotApplied"],
  ["LOGINOM_STORE_WRITE_FAILED", "pendingWriteFailed"],
  ["LOGINOM_PENDING_CLEAR_FAILED", "pendingCleanupFailed"],
])

export function connectionSettings(
  request: Request = ServiceHost.connectionSettings.request,
  { publicStandDisabled: contour = (): boolean => false } = {},
) {
  // The administrator opens the public stand by listing its address.
  const publicStandDisabled = () =>
    contour() && !administratorAddresses()?.includes(new URL(Product.connection.url).origin)
  // The administrator's file may change between a check and its save.
  const checked = new Map<string, string>()
  const foreign = (address: string) => {
    const administrator = administratorLoginom()
    return administrator !== undefined && !opensAt(administrator, address)
  }
  const readStatus = (reply: unknown): Status => {
    const view = Schema.decodeUnknownSync(Loginom.View)(reply)
    if (view.failure === "LOGINOM_CREDENTIAL_PROTECTION_UNAVAILABLE") throw Error(view.failure)
    const pendingOutcome = view.failure && pendingOutcomes.get(view.failure)
    return {
      revision: view.revision,
      generation: view.generation,
      url: settingsAddress(view.url),
      username: view.username,
      folder: view.folder,
      hasPassword: view.hasPassword,
      state: view.state,
      ...(view.application ? { application: view.application } : {}),
      ...(view.browser ? { browser: view.browser } : {}),
      failed: !!view.failure || view.state === "recoverable-error" || view.browser?.state === "failed",
      ...(view.failure === "LOGINOM_CREDENTIAL_KEY_MISSING"
        ? process.platform === "darwin"
          ? { keychainKeyMissing: true as const }
          : { secretServiceKeyMissing: true as const }
        : {}),
      ...(publicStandDisabled() ? { publicStandDisabled: true } : {}),
      ...(administratorAddresses() ? { allowedAddresses: administratorAddresses() } : {}),
      ...(administratorLoginom() ? { administratorAddress: administratorLoginom() } : {}),
      ...(view.browser?.state === "failed" ? { browserFailed: true } : {}),
      recoveryPending: !!view.recoveries?.length,
      ...(view.recoveries?.length ? { recoveryToken: recoveryToken(view.recoveries) } : {}),
      ...(view.cleanupFailure ? { pendingCleanupFailed: true } : {}),
      ...(pendingOutcome ? { pendingOutcome } : {}),
      ...(view.pendingNotice ? { pendingNotice: view.pendingNotice } : {}),
    }
  }
  const status = async (
    method: "connection.status" | "connection.read" | "connection.settings.save" | "connection.acknowledge-pending-notice",
    input: unknown,
    fallback: Issue,
    signal?: AbortSignal,
  ) => {
    try {
      const value = readStatus(await request(method, input, method === "connection.read" ? 30_000 : undefined, signal))
      return { ok: true as const, value }
    } catch (error) {
      return {
        ok: false as const,
        issue: issue(error, fallback),
      }
    }
  }
  // The Host request waits for the handshake. The public status RPC can answer while it is still pending.
  const settledStatus = (signal?: AbortSignal) => status("connection.status", {}, "unavailable", signal)
  const rpc = {
    async status(input = {}) {
      if (input?.retryProfile) ServiceHost.connectionSettings.retry()
      const startup = ServiceHost.connectionSettings.startup()
      if (startup === "starting") return { ok: true, state: "starting" }
      if (typeof startup === "object") return { ok: false, issue: "unavailable", reason: startup.reason }
      return input?.retryProfile ? status("connection.read", {}, "unavailable") : settledStatus()
    },
    async probe(_input, { signal }) {
      if (!ServiceHost.connected()) return { reachable: false }
      return Schema.decodeUnknownSync(ConnectionProbe)(await request("connection.probe", {}, 4500, signal))
    },
    async check(candidate: Candidate, context: { signal: AbortSignal }) {
      try {
        if (!Schema.is(Address)(candidate.url)) return { ok: false, issue: "invalidAddress" }
        if (publicStandDisabled() && new URL(candidate.url).hostname === new URL(Product.connection.url).hostname)
          return { ok: false, issue: "publicStandClosed" }
        if ((await refusedAddress(candidate.url)) || foreign(candidate.url))
          return { ok: false, issue: "addressNotAllowed" }
        const { validationId, expiresAt } = Schema.decodeUnknownSync(Loginom.Validation)(
          await request("connection.settings.check", candidate, 240_000, context.signal),
        )
        checked.clear()
        checked.set(validationId, candidate.url)
        return { ok: true, value: { validationId, expiresAt } }
      } catch (error) {
        return { ok: false, issue: issue(error, "checkFailed") }
      }
    },
    async save(input: typeof Loginom.Save.Type) {
      const address = checked.get(input.validationId)
      if (address !== undefined && foreign(address)) return { ok: false, issue: "addressNotAllowed" }
      return status("connection.settings.save", input, "saveFailed")
    },
    acknowledgePendingNotice: (input: typeof Loginom.AcknowledgePendingNotice.Type) =>
      status("connection.acknowledge-pending-notice", input, "acknowledgeFailed"),
    async recover(input: Recovery, { signal }: { signal: AbortSignal }) {
      try {
        const current = Schema.decodeUnknownSync(Loginom.View)(await request("connection.status", {}, undefined, signal))
        const ids = current.recoveries

        if (input.revision !== current.revision || !ids?.length || input.token !== recoveryToken(ids))
          return { ok: false, issue: "changed" }

        signal.throwIfAborted()
        const reply = await request("connection.recover", { revision: input.revision, ids }, undefined, signal)

        return { ok: true, value: readStatus(reply) }
      } catch (error) {
        return { ok: false, issue: issue(error, "recoverFailed") }
      }
    },
  } satisfies RpcHandlers<typeof ConnectionSettingsRpc>
  return { ...rpc, settledStatus }
}

function issue(error: unknown, fallback: Issue): Issue {
  switch (hostError(error)) {
    case "LOGINOM_HOST_NOT_READY":
    case "LOGINOM_HOST_CLOSED":
      return "unavailable"
    case "LOGINOM_URL_INVALID":
      return "invalidAddress"
    case "LOGINOM_USERNAME_INVALID":
    case "LOGINOM_ACCOUNT_MISMATCH":
      return "invalidUsername"
    case "LOGINOM_PASSWORD_REQUIRED":
      return "passwordRequired"
    case "LOGINOM_KNOWLEDGE_AUTH_FAILED":
      return "knowledgeAuthFailed"
    case "LOGINOM_LOGIN_REJECTED":
      return "credentialsRejected"
    case "LOGINOM_LOGOUT_UNCONFIRMED":
      return "logoutUnconfirmed"
    case "LOGINOM_LOGIN_UNAVAILABLE":
      return "loginUnavailable"
    case "LOGINOM_NETWORK_CLOSED":
      return "networkClosed"
    case "LOGINOM_REVISION_CONFLICT":
    case "LOGINOM_APPLICATION_PENDING":
    case "LOGINOM_RECOVERY_CONFLICT":
      return "changed"
    case "LOGINOM_VALIDATION_EXPIRED":
      return "expired"
    case "LOGINOM_CREDENTIAL_PROTECTION_UNAVAILABLE":
      if (process.platform === "linux") return "secretServiceUnavailable"
      if (process.platform === "darwin") return "keychainUnavailable"
      return fallback
    default:
      return fallback
  }
}
