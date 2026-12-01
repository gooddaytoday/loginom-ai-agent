import {
  Address,
  type Candidate,
  type CheckResult,
  type Issue,
  type Status,
  type StatusResult,
  type Validation,
} from "@loginom-ai-agent/loginom-host/settings-rpc"
import { Schema } from "effect"
import type { Package } from "./package-model"

const conversationPageSize = 6

type ProjectHistoryRequest = { type: "loading"; limit: number; requested: number }

export type ProjectHistory =
  | ProjectHistoryRequest
  | { type: "ready"; limit: number; more: boolean }
  | { type: "failed"; limit: number; requested: number }

type ProjectHistoryEvent =
  | { type: "open" | "toggle" | "more" }
  | { type: "loaded"; request: ProjectHistoryRequest; more: boolean }
  | { type: "failed"; request: ProjectHistoryRequest }

export function projectHistoryView(state: ProjectHistory | undefined, known: number) {
  const limit = state?.limit ?? 0

  return {
    limit,
    request: state?.type === "loading" ? state : undefined,
    more:
      state?.type === "failed" ||
      (state?.type === "ready" && state.more) ||
      (state?.type === "loading" && state.requested > limit) ||
      known > limit,
  }
}

export function transitionProjectConversations(
  state: ReadonlyMap<string, ProjectHistory>,
  input: { id: string } & ProjectHistoryEvent,
): ReadonlyMap<string, ProjectHistory> {
  const previous = state.get(input.id)

  if (input.type === "loaded" || input.type === "failed") {
    if (previous !== input.request) return state
    const { limit, requested } = input.request

    return new Map(state).set(
      input.id,
      input.type === "loaded" ? { type: "ready", limit: requested, more: input.more } : { type: "failed", limit, requested },
    )
  }

  if (input.type === "more") {
    if (!previous || previous.type === "loading") return state
    const requested = previous.type === "failed" ? previous.requested : previous.limit + conversationPageSize

    return new Map(state).set(input.id, { type: "loading", limit: previous.limit, requested })
  }

  if (!previous)
    return new Map(state).set(input.id, { type: "loading", limit: conversationPageSize, requested: conversationPageSize })

  if (input.type === "open") return state

  const next = new Map(state)
  next.delete(input.id)

  return next
}

export type ProjectForm =
  | { type: "editing"; issue?: "failed" | "timedOut" }
  | { type: "saving"; name: string }

type ProjectFormEvent =
  | { type: "failed" | "timedOut" }
  | { type: "submit"; name: string }

export function transitionProjectForm(state: ProjectForm, event: ProjectFormEvent): ProjectForm {
  switch (state.type) {
    case "editing":
      if (event.type === "submit" && event.name.trim()) return { type: "saving", name: event.name.trim() }

      return state
    case "saving":
      if (event.type === "failed" || event.type === "timedOut") return { type: "editing", issue: event.type }

      return state
  }
}

export type UploadFailure = "invalidFile" | "fileTooLarge" | "nameTaken" | "sessionLimit" | "uploadFailed" | "uploadUncertain"

export type UploadState =
  | { kind: "idle"; file?: File; failure?: UploadFailure }
  | { kind: "uploading"; file: File; attempt: AbortController }
  | { kind: "uploaded"; file: File; entry: Package }

type UploadEvent =
  | { type: "choose"; file: File }
  | { type: "reject"; failure: UploadFailure }
  | { type: "start"; attempt: AbortController }
  | { type: "failed"; attempt: AbortController; failure?: UploadFailure }
  | { type: "saved"; attempt: AbortController; entry: Package }

export function transitionUpload(state: UploadState, event: UploadEvent): UploadState {
  if (state.kind === "uploaded") return state

  if (state.kind === "uploading") {
    if (event.type === "saved" && state.attempt === event.attempt)
      return { kind: "uploaded", file: state.file, entry: event.entry }

    if (event.type === "failed" && state.attempt === event.attempt)
      return { kind: "idle", file: state.file, failure: event.failure }

    return state
  }

  if (event.type === "choose") return { kind: "idle", file: event.file }

  if (event.type === "reject") return { kind: "idle", failure: event.failure }

  if (event.type === "start" && state.file) return { kind: "uploading", file: state.file, attempt: event.attempt }

  return state
}

type Draft = { url: string; username: string; password: string; noPassword: boolean }

type Form = { status: Status; draft: Draft }

type State = { attempt: number } & (
  | { type: "disposed" }
  | { type: "unavailable"; issue?: "secretServiceUnavailable" }
  | { type: "loading"; until: number; starting: boolean }
  | (Form & { type: "editing"; issue?: Issue | "restoreTimedOut" })
  | (Form & { type: "checking"; submit: "check" | "save" })
  | (Form & { type: "verified"; validation: Validation })
  | (Form & { type: "saving" })
  | (Form & { type: "refreshing"; issue?: Issue; edited: boolean })
  | (Form & { type: "applying"; until: number; edited: boolean })
)

type Event =
  | { type: "target"; available: boolean; now: number }
  | { type: "disposed" }
  | { type: "refresh"; now: number }
  | { type: "acknowledge" }
  | { type: "application"; revision: number; generation: number; now: number }
  | { type: "edit"; patch: Partial<Draft> }
  | { type: "submit"; submit: "check" | "save"; now: number }
  | { type: "status"; attempt: number; result: StatusResult | undefined; now: number }
  | { type: "saved"; attempt: number; result: StatusResult; now: number }
  | { type: "checked"; attempt: number; result: CheckResult }

type Effect =
  | { type: "cancel" }
  | { type: "status"; attempt: number; delay?: number; timeout?: number; retryProfile?: true }
  | { type: "acknowledge"; attempt: number; id: string }
  | { type: "check"; attempt: number; input: Candidate }
  | { type: "save"; attempt: number; input: { revision: number; validationId: string } }

type Transition = { state: State; effects: Effect[] }

const applicationWait = 15_000

const startupWait = 180_000

const statusPollDelay = 1_000

export const initial: State = { type: "unavailable", attempt: 0 }

function form(status: Status): Form {
  return {
    status,
    draft: {
      url: status.url,
      username: status.username,
      password: "",
      noPassword: !status.hasPassword && !status.secretServiceKeyMissing,
    },
  }
}

function preservesPassword({ status, draft }: Form) {
  return (
    status.hasPassword &&
    draft.username.trim() === status.username &&
    URL.canParse(draft.url.trim()) &&
    new URL(draft.url.trim()).href === status.url
  )
}

function waiting(status: Status) {
  return status.state === "starting" || (status.state === "pending" && !status.failed)
}

function restoring(status: Status) {
  return status.state === "starting" && status.failed
}

function draftCandidate(current: Form): Candidate | { issue: Issue } {
  const { status, draft } = current
  const url = draft.url.trim()
  const username = draft.username.trim()

  if (!Schema.is(Address)(url)) return { issue: "invalidAddress" }

  if (!username) return { issue: "invalidUsername" }
  const identity = { revision: status.revision, url, username }

  if (draft.noPassword) return { ...identity, password: { operation: "empty" } }

  if (draft.password) return { ...identity, password: { operation: "replace", value: draft.password } }

  if (preservesPassword(current)) return { ...identity, password: { operation: "preserve" } }

  return { issue: "passwordRequired" }
}

export function transition(state: State, event: Event): Transition {
  const attempt = state.attempt + 1
  const keep = { state, effects: [] }

  if (state.type === "disposed") return keep

  function save(current: Form, validationId: string) {
    return {
      state: { type: "saving", attempt, status: current.status, draft: current.draft },
      effects: [{ type: "save", attempt, input: { revision: current.status.revision, validationId } }],
    } satisfies Transition
  }

  function load(now: number, retryProfile?: true): Transition {
    return {
      state: { type: "loading", attempt, until: now + startupWait, starting: false },
      effects: [
        { type: "cancel" },
        retryProfile ? { type: "status", attempt, retryProfile } : { type: "status", attempt },
      ],
    }
  }

  switch (event.type) {
    case "disposed":
      return { state: { type: "disposed", attempt }, effects: [{ type: "cancel" }] }
    case "target":
      return event.available ? load(event.now) : { state: { type: "unavailable", attempt }, effects: [{ type: "cancel" }] }
    case "refresh":
      if (state.type === "unavailable") return load(event.now, true)

      if (state.type !== "editing") return keep

      return refresh(state, attempt, undefined, true)
    case "acknowledge": {
      if (state.type !== "editing" || !state.status.pendingNotice) return keep
      const issue = state.issue === "restoreTimedOut" ? undefined : state.issue


      return {
        state: { ...state, type: "refreshing", attempt, issue, edited: false },
        effects: [{ type: "acknowledge", attempt, id: state.status.pendingNotice }],
      }
    }

    case "application":
      if (state.type !== "applying" && state.type !== "editing") return keep

      if (!waiting(state.status) || event.revision < state.status.revision || event.generation < state.status.generation)
        return keep

      return {
        state: {
          type: "applying", attempt, status: state.status, draft: state.draft,
          until: event.now + applicationWait, edited: state.type === "editing" || state.edited,
        },
        effects: [{ type: "cancel" }, { type: "status", attempt, timeout: applicationWait }],
      }
    case "edit": {
      if (!("draft" in state) || state.type === "saving") return keep
      const draft = { ...state.draft, ...event.patch }

      if (draft.noPassword) draft.password = ""

      if (state.type === "applying") return { state: { ...state, draft, edited: true }, effects: [] }

      if (state.type === "refreshing") return { state: { ...state, draft, edited: true }, effects: [] }

      return {
        state: { type: "editing", attempt, draft, status: state.status },
        effects: state.type === "checking" ? [{ type: "cancel" }] : [],
      }
    }

    case "submit": {
      if (state.type !== "editing" && state.type !== "verified") return keep

      if (event.submit === "save" && state.type === "verified" && event.now < state.validation.expiresAt)
        return save(state, state.validation.validationId)
      const candidate = draftCandidate(state)

      if ("issue" in candidate) return failed(state, candidate.issue)

      return {
        state: { type: "checking", attempt, draft: state.draft, status: state.status, submit: event.submit },
        effects: [{ type: "check", attempt, input: candidate }],
      }
    }

    case "checked":
      if (state.type !== "checking" || event.attempt !== state.attempt) return keep

      if (event.result.ok) {
        const validation = event.result.value

        if (state.submit === "save") return save(state, validation.validationId)

        return {
          state: { type: "verified", attempt, draft: state.draft, status: state.status, validation },
          effects: [],
        }
      }

      return failed(state, event.result.issue)
    case "saved":
    case "status": {
      if (event.attempt !== state.attempt) return keep

      if (event.type === "saved" && state.type !== "saving") return keep

      if (
        event.type === "status" &&
        state.type !== "loading" &&
        state.type !== "applying" &&
        state.type !== "refreshing"
      )
        return keep
      const reply = event.result
      const result = !reply || "state" in reply ? ({ ok: false, issue: "unavailable" } as const) : reply

      if (state.type === "loading" && !result.ok && result.issue === "secretServiceUnavailable")
        return { state: { type: "unavailable", attempt, issue: result.issue }, effects: [] }

      if (state.type === "loading" && event.now >= state.until)
        return { state: { type: "unavailable", attempt }, effects: [] }

      if (
        state.type === "loading" &&
        (result.ok
          ? result.value.state === "starting" && !result.value.failed && result.value.application?.state !== "pending"
          : !("reason" in result))
      ) {
        return {
          state: { ...state, attempt, starting: true },
          effects: [{ type: "status", attempt, delay: Math.min(statusPollDelay, state.until - event.now) }],
        }
      }

      if (!result.ok) {
        if (state.type === "saving" && result.issue === "saveFailed") return refresh(state, attempt, "saveFailed")

        if (state.type === "loading") return { state: { type: "unavailable", attempt }, effects: [] }

        if (state.type === "applying")
          return pollApplication({ ...state, attempt }, event.now, result.issue)

        if ("draft" in state)
          return failed(state, state.type === "refreshing" ? (state.issue ?? result.issue) : result.issue)

        return keep
      }

      const status = result.value

      const recovered =
        state.type === "refreshing" && state.issue === "saveFailed" && state.status.revision !== status.revision

      const edited =
        (state.type === "applying" && state.edited) || (state.type === "refreshing" && (state.edited || !recovered))

      const draft = "draft" in state && edited ? state.draft : form(status).draft

      if (waiting(status)) {
        const pendingDraft =
          state.type === "saving" || (recovered && !edited) ? { ...state.draft, password: "" } : draft

        // Restarting the retained connection is a service startup (Host, Runtime, browser, sign-in), so it gets the
        // startup wait once, when it begins; repeated replies in that state do not extend it.
        const until =
          state.type === "applying" &&
          (restoring(status) ? restoring(state.status) : !waitingTasks(state.status) && !waitingTasks(status))
            ? state.until
            : event.now + (restoring(status) ? startupWait : applicationWait)

        return pollApplication({ type: "applying", attempt, status, draft: pendingDraft, until, edited }, event.now)
      }

      const issue = state.type === "refreshing" && !recovered ? state.issue : undefined

      return { state: { type: "editing", attempt, status, draft, issue }, effects: [] }
    }
  }
}

function pollApplication(state: Extract<State, { type: "applying" }>, now: number, issue?: Issue): Transition {
  const { attempt, status, draft, until } = state
  const timeout = until - now - statusPollDelay

  if (timeout <= 0)
    return { state: { type: "editing", attempt, status, draft, issue: restoring(status) ? "restoreTimedOut" : issue }, effects: [] }

  return { state, effects: [{ type: "status", attempt, delay: statusPollDelay, timeout }] }
}

function waitingTasks(status: Status) {
  return status.application?.state === "pending" ? status.application.tasks : 0
}

function refresh(state: Form, attempt: number, issue?: Issue, retryProfile?: true): Transition {
  return {
    state: { type: "refreshing", attempt, status: state.status, draft: state.draft, issue, edited: false },
    effects: [retryProfile ? { type: "status", attempt, retryProfile } : { type: "status", attempt }],
  }
}

function failed(state: Form & { attempt: number }, issue: Issue): Transition {
  return {
    state: { type: "editing", attempt: state.attempt, draft: state.draft, status: state.status, issue },
    effects: [],
  }
}

function message(state: State) {
  if (state.type === "disposed") return

  if (state.type === "loading") return state.starting ? "serviceStarting" : "loading"

  if (state.type === "refreshing") return "loading"

  if (state.type === "unavailable") return state.issue ? undefined : "serviceUnavailable"

  if (state.type === "verified") return "verified"

  if (!("status" in state)) return

  if (state.status.pendingOutcome) return state.status.pendingOutcome

  if (state.status.secretServiceKeyMissing) return "secretServiceKeyMissing"

  if (state.status.failed) return "activationFailed"

  if (state.status.state === "ready" && state.status.application?.state === "applied") return "applied"

  if (state.type === "applying")
    return state.status.state === "pending" && !state.status.application ? "pending" : "starting"

  if (waiting(state.status)) return "applicationPaused"

  if (state.status.state !== "ready") return "disconnected"
}

export function view(state: State) {
  const form = "draft" in state ? state : undefined
  const issue = state.type === "editing" || state.type === "unavailable" ? state.issue : undefined

  return {
    draft: form?.draft,
    connected: form?.status.state === "ready" ? form.status : undefined,
    message: message(state),
    pendingCleanupFailed: form?.status.pendingCleanupFailed,
    canAcknowledge: state.type === "editing" && !!state.status.pendingNotice,
    waitingTasks: state.type === "applying" ? waitingTasks(state.status) : 0,
    fieldErrors: {
      url: issue === "invalidAddress" || issue === "loginUnavailable" ? issue : undefined,
      username: issue === "invalidUsername" ? issue : undefined,
      password: issue === "passwordRequired" || issue === "credentialsRejected" ? issue : undefined,
    },
    issue:
      issue === "restoreTimedOut" ||
      issue === "unavailable" ||
      issue === "secretServiceUnavailable" ||
      issue === "changed" ||
      issue === "expired" ||
      issue === "saveFailed" ||
      issue === "acknowledgeFailed" ||
      issue === "knowledgeAuthFailed" ||
      issue === "checkFailed" ||
      issue === "logoutUnconfirmed"
        ? issue
        : undefined,
    passwordSaved: form && preservesPassword(form),
    readOnly: state.type === "saving",
    busy:
      state.type === "checking" || state.type === "saving" || state.type === "applying" || state.type === "refreshing",
    checking: state.type === "checking",
    saving: state.type === "saving",
    retry:
      state.type === "unavailable" ||
      (state.type === "editing" &&
        (state.status.secretServiceKeyMissing ||
          waiting(state.status) ||
          issue === "secretServiceUnavailable" ||
          issue === "unavailable" ||
          issue === "changed" ||
          issue === "saveFailed")),
  }
}
