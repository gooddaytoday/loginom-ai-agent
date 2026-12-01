import { hostError } from "@loginom-ai-agent/loginom-host/errors"
import { Loginom } from "@loginom-ai-agent/loginom-host/loginom"
import {
  Address,
  ConnectionProbe,
  ConnectionSettingsRpc,
  settingsAddress,
  type Candidate,
  type Issue,
  type Status,
} from "@loginom-ai-agent/loginom-host/settings-rpc"
import type { RpcHandlers } from "@opencode/plugin/promise/rpc"
import { Schema } from "effect"
import { ServiceHost } from "./host"

type Request = typeof ServiceHost.connectionSettings.request

const pendingOutcomes = new Map<string, NonNullable<Status["pendingOutcome"]>>([
  ["LOGINOM_PENDING_RESUME_FAILED", "pendingResumeFailed"],
  ["LOGINOM_PENDING_NOT_APPLIED", "pendingNotApplied"],
  ["LOGINOM_STORE_WRITE_FAILED", "pendingWriteFailed"],
  ["LOGINOM_PENDING_CLEAR_FAILED", "pendingCleanupFailed"],
])

export function connectionSettings(request: Request = ServiceHost.connectionSettings.request) {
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
      failed: !!view.failure || view.state === "recoverable-error",
      ...(view.failure === "LOGINOM_CREDENTIAL_KEY_MISSING" ? { secretServiceKeyMissing: true } : {}),
      ...(view.cleanupFailure ? { pendingCleanupFailed: true } : {}),
      ...(pendingOutcome ? { pendingOutcome } : {}),
      ...(view.pendingNotice ? { pendingNotice: view.pendingNotice } : {}),
    }
  }
  const status = async (
    method: "connection.status" | "connection.read" | "connection.settings.save" | "connection.acknowledge-pending-notice",
    input: unknown,
    fallback: Issue,
  ) => {
    try {
      const value = readStatus(await request(method, input, method === "connection.read" ? 30_000 : undefined))
      return { ok: true as const, value }
    } catch (error) {
      return {
        ok: false as const,
        issue: issue(error, fallback),
      }
    }
  }
  return {
    async status(input = {}) {
      const startup = ServiceHost.connectionSettings.startup()
      if (startup === "starting") return { ok: true, state: "starting" }
      if (typeof startup === "object") return { ok: false, issue: "unavailable", reason: startup.reason }
      return status(input?.retryProfile ? "connection.read" : "connection.status", {}, "unavailable")
    },
    async probe(_input, { signal }) {
      if (ServiceHost.connectionSettings.startup()) return { reachable: false }
      return Schema.decodeUnknownSync(ConnectionProbe)(await request("connection.probe", {}, 4500, signal))
    },
    async check(candidate: Candidate, context: { signal: AbortSignal }) {
      try {
        if (!Schema.is(Address)(candidate.url)) return { ok: false, issue: "invalidAddress" }
        const { validationId, expiresAt } = Schema.decodeUnknownSync(Loginom.Validation)(
          await request("connection.settings.check", candidate, 240_000, context.signal),
        )
        return { ok: true, value: { validationId, expiresAt } }
      } catch (error) {
        return { ok: false, issue: issue(error, "checkFailed") }
      }
    },
    save: (input: typeof Loginom.Save.Type) => status("connection.settings.save", input, "saveFailed"),
    acknowledgePendingNotice: (input: typeof Loginom.AcknowledgePendingNotice.Type) =>
      status("connection.acknowledge-pending-notice", input, "acknowledgeFailed"),
  } satisfies RpcHandlers<typeof ConnectionSettingsRpc>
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
    case "LOGINOM_REVISION_CONFLICT":
    case "LOGINOM_APPLICATION_PENDING":
      return "changed"
    case "LOGINOM_VALIDATION_EXPIRED":
      return "expired"
    case "LOGINOM_CREDENTIAL_PROTECTION_UNAVAILABLE":
      return process.platform === "linux" ? "secretServiceUnavailable" : fallback
    default:
      return fallback
  }
}
