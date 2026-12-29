import type { PackageVariablesSnapshot } from "@loginom-ai-agent/loginom-agent/package-variables"
import {
  Address,
  type Candidate,
  type CheckResult,
  type Issue,
  type Recovery,
  type Status,
  type StatusResult,
  type Validation,
} from "@loginom-ai-agent/loginom-host/settings-rpc"
import { Product } from "@loginom-ai-agent/product"
import { Schema } from "effect"
import type { PackageSelection } from "./contract"
import type { Package } from "./package-model"

type LocalPackageSelection = Extract<PackageSelection, { kind: "file" }>

export type PackageRestoreState =
  | { kind: "idle" }
  | { kind: "restoring"; attempt: AbortController }
  | { kind: "restored"; selection: LocalPackageSelection }
  | { kind: "unavailable" }

export const initialPackageRestore = { kind: "idle" } as const

export type PackageRestoreEvent =
  | { type: "start"; attempt: AbortController }
  | { type: "settled"; attempt: AbortController; file: File | undefined }
  | { type: "unavailable" | "reset" | "disposed" }

export function transitionPackageRestore(state: PackageRestoreState, event: PackageRestoreEvent): PackageRestoreState {
  switch (event.type) {
    case "start":
      return { kind: "restoring", attempt: event.attempt }
    case "settled":
      if (state.kind !== "restoring" || state.attempt !== event.attempt) return state

      return event.file?.size
        ? { kind: "restored", selection: { kind: "file", file: event.file } }
        : { kind: "unavailable" }
    case "unavailable":
      return { kind: "unavailable" }
    case "reset":
    case "disposed":
      return initialPackageRestore
  }
}

type PackageRestoreView = {
  selection?: LocalPackageSelection
  emptyHint: "packages.localOpening" | "packages.localUnavailable" | "packages.noSelection"
}

export function packageRestoreView(state: PackageRestoreState): PackageRestoreView {
  switch (state.kind) {
    case "restoring":
      return { emptyHint: "packages.localOpening" }
    case "unavailable":
      return { emptyHint: "packages.localUnavailable" }
    case "restored":
      return { emptyHint: "packages.noSelection", selection: state.selection }
    case "idle":
      return { emptyHint: "packages.noSelection" }
  }
}

export type VariablesSnapshot = Omit<PackageVariablesSnapshot, "source"> & { source: "saved" | "window" }

export type VariablesState<Entry extends object = object> =
  | { kind: "closed" }
  | { kind: "loading"; entry: Entry; attempt: AbortController }
  | { kind: "ready"; entry: Entry; snapshot: VariablesSnapshot }
  | { kind: "unavailable"; entry: Entry }

export const initialVariables = { kind: "closed" } as const

type VariablesEvent<Entry extends object> =
  | { type: "open"; entry: Entry; attempt: AbortController }
  | { type: "close" }
  | { type: "settled"; attempt: AbortController; snapshot: VariablesSnapshot | null }

export function transitionVariables<Entry extends object>(
  state: VariablesState<Entry>,
  event: VariablesEvent<Entry>,
): VariablesState<Entry> {
  switch (event.type) {
    case "open":
      return state.kind === "closed" || (state.kind === "unavailable" && state.entry === event.entry)
        ? { kind: "loading", entry: event.entry, attempt: event.attempt }
        : state
    case "close":
      return initialVariables
    case "settled":
      if (state.kind !== "loading" || state.attempt !== event.attempt) return state

      return event.snapshot
        ? { kind: "ready", entry: state.entry, snapshot: event.snapshot }
        : { kind: "unavailable", entry: state.entry }
  }
}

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

export type UploadWarnings = ReadonlyMap<string | undefined, "packages" | "conversation">

export type UploadWarningEvent =
  | { type: "interrupted"; ownerPath: string | undefined; surface: "packages" | "conversation" }
  | { type: "cleared"; ownerPath: string | undefined }

export function transitionUploadWarning(state: UploadWarnings, event: UploadWarningEvent): UploadWarnings {
  const warning = event.type === "interrupted" ? event.surface : undefined

  if (state.get(event.ownerPath) === warning) return state

  const next = new Map(state)

  if (warning) next.set(event.ownerPath, warning)
  else next.delete(event.ownerPath)

  return next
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

export type Draft = { url: string; username: string; password: string; noPassword: boolean }

type ConnectionStatus = Status & { reachable?: boolean }

type Form = { status: ConnectionStatus; draft: Draft }

type SavedIdentity = Pick<Status, "revision" | "url" | "username" | "hasPassword"> & { kind: "save" }

type Submitted = SavedIdentity | { kind: "recovery"; revision: number }

type ReturnTrigger = "visibility" | "focus"

type StatusRead = { statusRead?: { pendingRefresh?: ReturnTrigger } }

type State = { attempt: number } & (
  | { type: "disposed" }
  | { type: "unavailable"; issue?: "secretServiceUnavailable" | "keychainUnavailable" }
  | (StatusRead & { type: "loading"; until: number; starting: boolean })
  | (Form & { type: "editing"; issue?: Issue | "restoreTimedOut"; submitted?: Submitted; saved?: boolean })
  | (Form & { type: "checking"; submit: "check" | "save" })
  | (Form & { type: "verified"; validation: Validation })
  | (Form & { type: "saving"; submitted: SavedIdentity })
  | (Form & StatusRead & { type: "refreshing"; issue?: Issue; edited: boolean; background?: boolean; submitted?: Submitted })
  | (Form & StatusRead & { type: "applying"; until: number; edited: boolean; submitted?: Submitted })
)

type Event =
  | { type: "target"; available: boolean; now: number }
  | { type: "disposed" }
  | { type: "refresh"; now: number; background?: boolean; preserveDraft?: boolean; retryProfile?: true }
  | { type: "refreshOnReturn"; trigger: ReturnTrigger }
  | { type: "statusStarted"; attempt: number }
  | { type: "reset"; blank?: boolean }
  | { type: "acknowledge" }
  | { type: "recover"; input: Recovery }
  | { type: "application"; revision: number; generation: number; now: number }
  | { type: "edit"; patch: Partial<Draft> }
  | { type: "submit"; submit: "check" | "save"; now: number }
  | { type: "status"; attempt: number; result: StatusResult | { ok: true; value: ConnectionStatus } | undefined; now: number }
  | { type: "saved"; attempt: number; result: StatusResult; now: number }
  | { type: "recovered"; attempt: number; result: StatusResult | undefined; now: number }
  | { type: "checked"; attempt: number; result: CheckResult }

type Effect =
  | { type: "cancel" }
  | { type: "refreshOnReturn"; attempt: number; trigger: ReturnTrigger }
  | { type: "status"; attempt: number; delay?: number; timeout?: number; retryProfile?: true }
  | { type: "acknowledge"; attempt: number; id: string }
  | { type: "recover"; attempt: number; input: Recovery }
  | { type: "check"; attempt: number; input: Candidate }
  | { type: "save"; attempt: number; input: { revision: number; validationId: string } }
  | { type: "activated"; status: Status }

type Transition = { state: State; effects: Effect[] }

const applicationWait = 15_000

export const startupWait = 180_000

export const statusPollDelay = 1_000

export const initial: State = { type: "unavailable", attempt: 0 }

const blankDraft: Draft = { url: "", username: "", password: "", noPassword: false }

const publicHost = new URL(Product.connection.url).hostname

const isStand = (address: string) => URL.parse(address)?.hostname === publicHost

/**
 * The saved connection is the one the administrator named, or nobody named one. As for the service, a server may open
 * Loginom deeper than its name says, and the stand answers with or without its path.
 */
export function namesSaved({ administratorAddress, url }: Pick<Status, "administratorAddress" | "url">) {
  if (!administratorAddress) return true
  const [named, saved] = [URL.parse(administratorAddress), URL.parse(url)]

  if (!named || !saved || named.origin !== saved.origin) return false

  return isStand(url) || `${saved.pathname}/`.startsWith(named.pathname.replace(/\/*$/u, "/"))
}

/** The address the form may not change. */
const fixedAddress = (status: Status) =>
  status.administratorAddress && (namesSaved(status) ? status.url : status.administratorAddress)

function form(status: ConnectionStatus): Form {
  const address = namesSaved(status) ? undefined : status.administratorAddress

  // The stand of a client that nobody has connected yet is no answer where it is closed or the administrator named
  // another Loginom.
  if (isStand(status.url) && (address || status.publicStandDisabled))
    return { status, draft: { ...blankDraft, url: address ?? "" } }

  return {
    status,
    draft: {
      url: address ?? status.url,
      username: status.username,
      password: "",
      // Nobody has signed in to that server yet, so nothing says it asks for no password.
      noPassword:
        !address &&
        !!status.username &&
        !status.hasPassword &&
        !status.secretServiceKeyMissing &&
        !status.keychainKeyMissing,
    },
  }
}

export const sameAddress = (typed: string, saved: string) => (URL.parse(typed.trim())?.href ?? typed.trim()) === saved

/**
 * The person's words differ from the saved connection. An empty form holds none. A saved connection that waits for the
 * agent to finish is not in the status yet, but it is saved.
 */
function changed(state: Form & { submitted?: Submitted }) {
  const { status, draft, submitted } = state

  if (!draft.url.trim() && !draft.username.trim() && !draft.password && !draft.noPassword) return false

  const saved =
    submitted?.kind === "save" ? { ...submitted, noPassword: !submitted.hasPassword } : form(status).draft

  return (
    !sameAddress(draft.url, saved.url) ||
    draft.username.trim() !== saved.username ||
    !!draft.password ||
    draft.noPassword !== saved.noPassword
  )
}

function preservesPassword({ status, draft }: Form) {
  return (
    status.hasPassword &&
    draft.username.trim() === status.username &&
    URL.canParse(draft.url.trim()) &&
    new URL(draft.url.trim()).href === status.url
  )
}

const refused = (issue: Issue) => issue === "addressNotAllowed" || issue === "publicStandClosed"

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

function canReadStatus(state: State) {
  return state.type === "loading" || state.type === "applying" || state.type === "refreshing"
}

function recoveryForm(state: State) {
  if (state.type !== "editing" && !(state.type === "refreshing" && state.background)) return

  if (state.status.recoveryPending && state.status.recoveryToken) return state
}

export function transition(state: State, event: Event): Transition {
  if (event.type !== "status" || event.attempt !== state.attempt || !canReadStatus(state) || !state.statusRead)
    return advance(state, event)

  const { statusRead, ...current } = state
  const next = advance(current, event)
  const trigger = statusRead.pendingRefresh

  if (!trigger) return next

  return {
    state: next.state,
    effects: [...next.effects, { type: "refreshOnReturn", attempt: next.state.attempt, trigger }],
  }
}

function advance(state: State, event: Event): Transition {
  const attempt = state.attempt + 1
  const keep = { state, effects: [] }

  if (state.type === "disposed") return keep

  function save(current: Form, validationId: string) {
    return {
      state: {
        type: "saving", attempt, status: current.status, draft: current.draft,
        submitted: {
          kind: "save",
          revision: current.status.revision + 1,
          url: new URL(current.draft.url.trim()).href,
          username: current.draft.username.trim(),
          hasPassword: !current.draft.noPassword,
        },
      },
      effects: [{ type: "save", attempt, input: { revision: current.status.revision, validationId } }],
    } satisfies Transition
  }

  function load(now: number, retryProfile?: true): Transition {
    return {
      state: { type: "loading", attempt, until: now + startupWait, starting: false },
      effects: [{ type: "cancel" }, statusEffect(attempt, retryProfile)],
    }
  }

  switch (event.type) {
    case "disposed":
      return { state: { type: "disposed", attempt }, effects: [{ type: "cancel" }] }
    case "target":
      return event.available ? load(event.now) : { state: { type: "unavailable", attempt }, effects: [{ type: "cancel" }] }
    case "statusStarted":
      if (event.attempt !== state.attempt || !canReadStatus(state) || state.statusRead) return keep

      return { state: { ...state, statusRead: {} }, effects: [] }
    case "refreshOnReturn":
      if (!canReadStatus(state) || !state.statusRead)
        return { state, effects: [{ type: "refreshOnReturn", attempt: state.attempt, trigger: event.trigger }] }

      if (state.statusRead.pendingRefresh === event.trigger) return keep

      return { state: { ...state, statusRead: { pendingRefresh: event.trigger } }, effects: [] }
    case "refresh":
      if (state.type === "unavailable") return load(event.now, event.retryProfile)

      if (state.type !== "editing") return keep

      return refresh(state, attempt, {
        background: event.background,
        edited: event.preserveDraft ?? false,
        submitted: state.submitted,
        issue: event.background && state.issue !== "restoreTimedOut" ? state.issue : undefined,
      }, event.retryProfile)
    case "reset": {
      if (!("draft" in state) || state.type === "saving") return keep
      const draft = event.blank && !state.status.administratorAddress ? blankDraft : form(state.status).draft

      if (state.type === "applying" || state.type === "refreshing")
        return { state: { ...state, draft, edited: true, submitted: undefined }, effects: [] }

      return {
        state: { type: "editing", attempt, status: state.status, draft },
        effects: state.type === "checking" ? [{ type: "cancel" }] : [],
      }
    }

    case "acknowledge": {
      if (state.type !== "editing" || !state.status.pendingNotice) return keep
      const issue = state.issue === "restoreTimedOut" ? undefined : state.issue

      return {
        state: { ...state, type: "refreshing", attempt, issue, edited: false },
        effects: [{ type: "acknowledge", attempt, id: state.status.pendingNotice }],
      }
    }

    case "recover": {
      const current = recoveryForm(state)

      if (!current || current.status.revision !== event.input.revision || current.status.recoveryToken !== event.input.token)
        return keep

      const recover = { type: "recover", attempt, input: event.input } satisfies Effect

      return {
        state: {
          type: "refreshing",
          attempt,
          status: current.status,
          draft: current.draft,
          edited: false,
          submitted: current.submitted ?? { kind: "recovery", revision: event.input.revision },
        },
        effects: current.type === "refreshing" ? [{ type: "cancel" }, recover] : [recover],
      }
    }

    case "application":
      if (state.type !== "applying" && state.type !== "editing") return keep

      if (!waiting(state.status) || event.revision < state.status.revision || event.generation < state.status.generation)
        return keep

      return {
        state: {
          type: "applying", attempt, status: state.status, draft: state.draft,
          until: event.now + applicationWait, edited: state.type === "editing" || state.edited, submitted: state.submitted,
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
        state: { type: "editing", attempt, draft, status: state.status, submitted: state.type === "editing" ? state.submitted : undefined },
        effects: state.type === "checking" ? [{ type: "cancel" }] : [],
      }
    }

    case "submit": {
      if (state.type !== "editing" && state.type !== "verified") return keep

      if (state.status.recoveryPending) return keep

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

      // The network, or the administrator's Loginom, may have changed under the open form.
      if (refused(event.result.issue)) return refresh(state, attempt, { issue: event.result.issue })

      return failed(state, event.result.issue)
    case "recovered":
    case "saved":
    case "status": {
      if (event.attempt !== state.attempt) return keep

      if (event.type === "saved" && state.type !== "saving") return keep

      if (event.type === "recovered" && state.type !== "refreshing") return keep

      if (event.type === "status" && !canReadStatus(state)) return keep
      const reply = event.result

      // The service says that it starts again, or why it is gone. What it said before no longer holds, unless a person
      // is typing in the form or waits for an answer of their own.
      if (event.type === "status" && reply && state.type === "refreshing" && state.background && !state.edited && !state.submitted) {
        if ("state" in reply)
          return {
            state: { type: "loading", attempt, until: event.now + startupWait, starting: true },
            effects: [{ type: "status", attempt, delay: statusPollDelay }],
          }

        if (!reply.ok && "reason" in reply) return { state: { type: "unavailable", attempt }, effects: [] }
      }

      const result = !reply || "state" in reply ? ({ ok: false, issue: "unavailable" } as const) : reply

      if (
        state.type === "loading" &&
        !result.ok &&
        (result.issue === "secretServiceUnavailable" || result.issue === "keychainUnavailable")
      )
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
        if (state.type === "saving" && result.issue === "saveFailed")
          return refresh(state, attempt, { issue: "saveFailed", submitted: state.submitted })

        if (state.type === "saving" && refused(result.issue)) return refresh(state, attempt, { issue: result.issue })

        if (state.type === "loading") return { state: { type: "unavailable", attempt }, effects: [] }

        if (state.type === "applying")
          return pollApplication({ ...state, attempt }, event.now, result.issue)

        if (state.type === "refreshing" && event.type === "recovered" &&
          state.submitted?.kind === "recovery")
          return failed({ ...state, submitted: undefined }, result.issue)

        if ("draft" in state)
          return failed(state, state.type === "refreshing" ? (state.issue ?? result.issue) : result.issue)

        return keep
      }

      const status = result.value

      const submitted =
        "submitted" in state && state.submitted?.revision === status.revision ? state.submitted : undefined

      const confirmed =
        submitted && (submitted.kind === "recovery" || (
          submitted.url === status.url &&
          submitted.username === status.username &&
          submitted.hasPassword === status.hasPassword
        ))

      const recovered =
        state.type === "refreshing" && (confirmed || (submitted && (waiting(status) || status.recoveryPending)))

      const edited =
        (state.type === "applying" && state.edited) ||
        (state.type === "refreshing" && (state.edited || (!state.background && !recovered)))

      const kept = "draft" in state && edited && changed(state) ? state.draft : form(status).draft
      const draft = { ...kept, url: fixedAddress(status) ?? kept.url }

      if (waiting(status)) {
        const waits = recovered || (state.type === "applying" && submitted?.kind === "save")
        const pendingDraft = state.type === "saving" || (waits && !edited) ? { ...state.draft, password: "" } : draft

        // Restarting the retained connection is a service startup (Host, Runtime, browser, sign-in), so it gets the
        // startup wait once, when it begins; repeated replies in that state do not extend it.
        const until =
          state.type === "applying" &&
          (restoring(status) ? restoring(state.status) : !waitingTasks(state.status) && !waitingTasks(status))
            ? state.until
            : event.now + (restoring(status) ? startupWait : applicationWait)

        if (state.type === "refreshing" && state.background && !waitingTasks(status))
          return { state: { type: "editing", attempt, status, draft: pendingDraft, submitted }, effects: [] }

        return pollApplication({ type: "applying", attempt, status, draft: pendingDraft, until, edited, submitted }, event.now)
      }

      const issue = state.type === "refreshing" && !recovered ? state.issue : undefined

      const activated = status.state === "ready" && !status.failed && !status.recoveryPending && confirmed
      const pendingRecovery = status.recoveryPending && submitted?.kind === "save"

      return {
        state: {
          type: "editing", attempt, status, draft, issue,
          submitted: pendingRecovery ? submitted : undefined,
          saved: !!activated && submitted?.kind === "save",
        },
        effects: activated ? [{ type: "activated", status }] : [],
      }
    }
  }
}

function pollApplication(state: Extract<State, { type: "applying" }>, now: number, issue?: Issue): Transition {
  const { attempt, status, draft, until } = state
  const timeout = until - now - statusPollDelay

  if (timeout <= 0)
    return { state: { type: "editing", attempt, status, draft, issue: restoring(status) ? "restoreTimedOut" : issue, submitted: state.submitted }, effects: [] }

  return { state, effects: [{ type: "status", attempt, delay: statusPollDelay, timeout }] }
}

function waitingTasks(status: Status) {
  return status.application?.state === "pending" ? status.application.tasks : 0
}

function statusEffect(attempt: number, retryProfile?: true): Effect {
  const effect: Effect = { type: "status", attempt }

  if (retryProfile) effect.retryProfile = retryProfile

  return effect
}

function refresh(
  state: Form,
  attempt: number,
  options: Pick<Extract<State, { type: "refreshing" }>, "issue" | "submitted" | "background"> & { edited?: boolean },
  retryProfile?: true,
): Transition {
  return {
    state: { type: "refreshing", attempt, status: state.status, draft: state.draft, edited: false, ...options },
    effects: [statusEffect(attempt, retryProfile)],
  }
}

function failed(state: Form & { attempt: number; submitted?: Submitted }, issue: Issue): Transition {
  return {
    state: { type: "editing", attempt: state.attempt, draft: state.draft, status: state.status, issue, submitted: state.submitted },
    effects: [],
  }
}

function message(state: State) {
  if (state.type === "disposed") return

  if (state.type === "loading") return state.starting ? "serviceStarting" : "loading"

  if (state.type === "refreshing" && !state.background) return "loading"

  if (state.type === "unavailable") return state.issue ? undefined : "serviceUnavailable"

  if (!("status" in state)) return

  if (state.status.recoveryPending) return "recoveryPending"

  if (state.status.pendingOutcome) return state.status.pendingOutcome

  if (state.status.secretServiceKeyMissing) return "secretServiceKeyMissing"

  if (state.status.keychainKeyMissing) return "keychainKeyMissing"

  if (state.status.failed) return "activationFailed"

  if (state.type === "applying")
    return state.status.state === "pending" && !state.status.application ? "pending" : "starting"

  if (waiting(state.status)) return "applicationPaused"

  if (state.status.state !== "ready") return "disconnected"
}

/** The service did not say whether the last Save went through, or what is saved now. */
const uncertain: readonly unknown[] = ["saveFailed", "unavailable", "changed"] satisfies Issue[]

/** The check before Save ended here, so nothing was saved. */
const notSaved: readonly unknown[] = [
  "invalidAddress",
  "addressNotAllowed",
  "publicStandClosed",
  "invalidUsername",
  "passwordRequired",
  "knowledgeAuthFailed",
  "credentialsRejected",
  "loginUnavailable",
  "networkClosed",
  "logoutUnconfirmed",
  "checkFailed",
  "expired",
] satisfies Issue[]

/** What the form says of the saved connection and of the person's changes to it. */
export type Summary = "connected" | "checking" | "saving" | "saved" | "verified" | "unsaved" | "refused" | "failed"

function summary(state: State, connected: boolean): Summary | undefined {
  if (!("draft" in state)) return

  if (state.type === "checking" || state.type === "saving" || state.type === "verified") return state.type

  const issue = state.type === "editing" ? state.issue : undefined

  if (uncertain.includes(issue)) return

  if (changed(state)) return notSaved.includes(issue) ? "refused" : "unsaved"

  if (!connected) return

  if (notSaved.includes(issue)) return "failed"

  return state.type === "editing" && state.saved ? "saved" : "connected"
}

export function view(state: State) {
  const form = "draft" in state ? state : undefined
  const issue = state.type === "editing" || state.type === "unavailable" ? state.issue : undefined

  const connected = form?.status.state === "ready" && !form.status.browserFailed && !form.status.recoveryPending
    ? form.status
    : undefined

  const busy =
    state.type === "checking" || state.type === "saving" || state.type === "applying" || state.type === "refreshing"

  const dirty = !!form && changed(form)

  return {
    draft: form?.draft,
    status: form?.status,
    loading: state.type === "loading",
    awaitingActivation: "submitted" in state && !!state.submitted,
    connected,
    reachable: connected?.reachable === true,
    message: message(state),
    pendingCleanupFailed: form?.status.pendingCleanupFailed,
    canAcknowledge: state.type === "editing" && !!state.status.pendingNotice,
    canRecover: !!recoveryForm(state),
    waitingTasks: state.type === "applying" ? waitingTasks(state.status) : 0,
    fieldErrors: {
      url:
        issue === "invalidAddress" ||
        issue === "loginUnavailable" ||
        issue === "addressNotAllowed" ||
        issue === "networkClosed" ||
        issue === "publicStandClosed"
          ? issue
          : undefined,
      username: issue === "invalidUsername" ? issue : undefined,
      password: issue === "passwordRequired" || issue === "credentialsRejected" ? issue : undefined,
    },
    issue:
      issue === "restoreTimedOut" ||
      issue === "unavailable" ||
      issue === "secretServiceUnavailable" ||
      issue === "keychainUnavailable" ||
      issue === "changed" ||
      issue === "expired" ||
      issue === "saveFailed" ||
      issue === "acknowledgeFailed" ||
      issue === "recoverFailed" ||
      issue === "knowledgeAuthFailed" ||
      issue === "checkFailed" ||
      issue === "logoutUnconfirmed"
        ? issue
        : undefined,
    passwordSaved: form && preservesPassword(form),
    readOnly: state.type === "saving",
    busy,
    dirty,
    // Saving checks the sign-in and connects, so a connection that does not work can be saved again as it is.
    canSave: !!form && !busy && !form.status.recoveryPending && (dirty || !connected),
    summary: summary(state, !!connected),
    /** Save is on its way: the check that goes before it counts. */
    submitting: state.type === "saving" || (state.type === "checking" && state.submit === "save"),
    checking: state.type === "checking",
    saving: state.type === "saving",
    retry:
      state.type === "unavailable" ||
      (state.type === "editing" &&
        (state.status.recoveryPending ||
          state.status.secretServiceKeyMissing ||
          state.status.keychainKeyMissing ||
          waiting(state.status) ||
          issue === "secretServiceUnavailable" ||
          issue === "keychainUnavailable" ||
          issue === "unavailable" ||
          issue === "changed" ||
          issue === "saveFailed")),
  }
}

type PermissionState = {
  readonly type: "ready" | "pending" | "failed" | "in_progress"
  readonly locked: boolean
}

export const initialPermission: PermissionState = { type: "ready", locked: false }

export function permissionTransition(
  state: PermissionState,
  event: "submit" | "failed" | "in_progress" | "not_grantable",
): PermissionState {
  switch (event) {
    case "submit":
      return state.type === "pending" ? state : { ...state, type: "pending" }
    case "failed":
    case "in_progress":
      return { ...state, type: event }
    case "not_grantable":
      return { type: "ready", locked: true }
  }
}

/** What may be given to a project together with its name. */
export type ProjectContent = { instructions: string; files: string[] }

type SidebarActionMessage =
  | "actionCrossProject"
  | "actionProjectMovePending"
  | "actionUnavailable"
  | "actionBusy"
  | "actionFilesBusy"
  | "actionFilesRestoreFailed"
  | "actionMoveUncertain"
  | "actionFailed"

export type SidebarActionIssue =
  | SidebarActionMessage
  | { type: "projectPartial"; reason: SidebarActionMessage; removed: number; remaining?: number }

export type SidebarActionPrompt =
  | { type: "rename" | "moveNew" | "deleteConversation"; id: string; title: string }
  | { type: "deleteProject" | "renameProject"; id: string; title: string }

export type SidebarAction =
  | { type: "rename"; id: string; title: string }
  | {
      type: "move"
      id: string
      target: { type: "project"; id: string } | ({ type: "new"; name: string } & Partial<ProjectContent>) | { type: "loose" }
    }
  | { type: "deleteConversation"; id: string; files: boolean }
  | { type: "deleteProject"; id: string }
  | { type: "renameProject"; id: string; title: string }

type SidebarDialog = {
  readonly prompt: SidebarActionPrompt
  readonly count?: number
  readonly issue?: SidebarActionIssue
}

export type SidebarActionState =
  | { type: "closed"; attempt: number }
  | { type: "counting" | "editing"; attempt: number; dialog: SidebarDialog }
  | { type: "working"; attempt: number; dialog?: SidebarDialog }

export type SidebarActionEvent =
  | { type: "ask"; prompt: SidebarActionPrompt }
  | { type: "cancel" }
  | { type: "submit"; value: string; files: boolean; content?: ProjectContent }
  | { type: "run"; action: SidebarAction }
  | { type: "counted"; attempt: number; count?: number; issue?: SidebarActionIssue }
  | { type: "completed"; attempt: number; issue?: SidebarActionIssue }

type SidebarActionEffect =
  | { type: "count"; attempt: number; id: string }
  | { type: "execute"; attempt: number; action: SidebarAction }
  | { type: "notify"; issue: SidebarActionIssue }

type SidebarActionTransition = { state: SidebarActionState; effects: readonly SidebarActionEffect[] }

export const initialSidebarAction: SidebarActionState = { type: "closed", attempt: 0 }

function promptedAction(
  prompt: SidebarActionPrompt,
  value: string,
  files: boolean,
  content: ProjectContent | undefined,
): SidebarAction | undefined {
  switch (prompt.type) {
    case "rename":
    case "renameProject":
      return value ? { type: prompt.type, id: prompt.id, title: value } : undefined
    case "moveNew":
      return value ? { type: "move", id: prompt.id, target: { type: "new", name: value, ...content } } : undefined
    case "deleteConversation":
      return { type: "deleteConversation", id: prompt.id, files }
    case "deleteProject":
      return { type: "deleteProject", id: prompt.id }
  }
}

export function transitionSidebarAction(state: SidebarActionState, event: SidebarActionEvent): SidebarActionTransition {
  const keep = { state, effects: [] }
  const attempt = state.attempt + 1

  switch (event.type) {
    case "ask": {
      if (state.type === "working") return keep

      const dialog = { prompt: event.prompt }

      if (event.prompt.type !== "deleteConversation")
        return { state: { type: "editing", attempt, dialog }, effects: [] }

      return {
        state: { type: "counting", attempt, dialog },
        effects: [{ type: "count", attempt, id: event.prompt.id }],
      }
    }

    case "cancel":
      if (state.type === "working") return keep

      return { state: { type: "closed", attempt }, effects: [] }
    case "submit": {
      if (state.type !== "editing") return keep

      const action = promptedAction(
        state.dialog.prompt,
        event.value.trim(),
        event.files && state.dialog.count !== undefined,
        event.content,
      )

      if (!action) return keep

      return {
        state: { type: "working", attempt, dialog: { ...state.dialog, issue: undefined } },
        effects: [{ type: "execute", attempt, action }],
      }
    }

    case "run":
      if (state.type !== "closed") return keep

      return { state: { type: "working", attempt }, effects: [{ type: "execute", attempt, action: event.action }] }
    case "counted":
      if (state.type !== "counting" || event.attempt !== state.attempt) return keep

      return {
        state: {
          type: "editing",
          attempt: state.attempt,
          dialog: { ...state.dialog, count: event.count, issue: event.issue },
        },
        effects: [],
      }
    case "completed":
      if (state.type !== "working" || event.attempt !== state.attempt) return keep

      if (state.dialog && event.issue) {
        return {
          state: { type: "editing", attempt: state.attempt, dialog: { ...state.dialog, issue: event.issue } },
          effects: [],
        }
      }

      return {
        state: { type: "closed", attempt },
        effects: event.issue ? [{ type: "notify", issue: event.issue }] : [],
      }
  }
}
