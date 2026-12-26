import { onCleanup } from "solid-js"
import { createStore, reconcile } from "solid-js/store"
import type { Loginom } from "@opencode-ai/schema/loginom"
import { Product } from "@loginom-ai-agent/product"

export function loginomError(value: unknown) {
  const code = value instanceof Error ? value.message.match(/LOGINOM_[A-Z_]+/)?.[0] : undefined
  switch (code) {
    case "LOGINOM_REVISION_CONFLICT":
      return "loginom.conflict"
    case "LOGINOM_KNOWLEDGE_AUTH_FAILED":
      return "loginom.invalidKey"
    case "LOGINOM_KNOWLEDGE_UNAVAILABLE":
      return "loginom.serverUnavailable"
    case "LOGINOM_LOGIN_REJECTED":
      return "loginom.invalidPassword"
    case "LOGINOM_PASSWORD_REQUIRED":
      return "loginom.passwordRequired"
    case "LOGINOM_ACCOUNT_MISMATCH":
      return "loginom.accountMismatch"
    case "LOGINOM_LOGIN_UNAVAILABLE":
      return "loginom.webUnavailable"
    case "LOGINOM_BROWSER_START_FAILED":
      return "loginom.browserFailed"
    default:
      return "loginom.failed"
  }
}

export function loginomBrowserMessage(browser?: Loginom.BrowserStatus) {
  if (browser?.state === "verified") return "loginom.browserVerified"
  if (browser?.state !== "failed") return "loginom.browserUnknown"
  if (browser.failure === "LOGINOM_ACCOUNT_MISMATCH") return "loginom.browserAccountMismatch"
  return loginomError(new Error(browser.failure))
}

const delay = () => new Promise<void>((resolve) => setTimeout(resolve, 1000))

function normalizedAddress(value: string) {
  if (!URL.canParse(value)) return
  const url = new URL(value)
  url.searchParams.delete("testable")
  return url.href
}

export function createLoginomConnectionStatus(api: Loginom.API | undefined) {
  const [state, setState] = createStore({ value: undefined as Loginom.View["state"] | undefined })
  let disposed = false
  onCleanup(() => {
    disposed = true
  })
  return {
    required: () => state.value === "unconfigured",
    async refresh() {
      const view = await api?.status().catch(() => undefined)
      if (!disposed) setState("value", view?.state)
    },
  }
}

// This promise intentionally outlives the settings dialog. Only redacted views
// are retained, so a deferred activation failure remains visible after closing.
export async function watchLoginomApplication(
  api: Loginom.API,
  saved: Loginom.View,
  notify: (result: "ready" | "failed" | "unknown" | "superseded", current?: Loginom.View) => void,
  wait = delay,
) {
  try {
    for (;;) {
      await wait()
      const current = await api.status()
      if (current.revision !== saved.revision) return notify("superseded")
      if (current.failure || current.state === "recoverable-error") return notify("failed")
      if (current.state === "ready") return notify(current.generation > saved.generation ? "ready" : "failed", current)
      if (current.state === "unconfigured") return notify("failed")
    }
  } catch {
    notify("unknown")
  }
}

export function createLoginomSettings(api: Loginom.API | undefined, saved: (view: Loginom.View) => void, wait = delay) {
  const [state, setState] = createStore({
    view: undefined as Loginom.View | undefined,
    baseline: undefined as Loginom.View | undefined,
    url: Product.connection.url as string,
    username: Product.connection.username as string,
    password: "",
    passwordMode: "empty" as "preserve" | "replace" | "empty",
    phase: "idle" as "idle" | "checking" | "saving" | "applying",
    message: undefined as
      | ReturnType<typeof loginomError>
      | "loginom.checked"
      | "loginom.checkedSaved"
      | "loginom.helpChecked"
      | "loginom.helpCheckedSaved"
      | undefined,
    checkedBrowser: undefined as Loginom.BrowserStatus | undefined,
    failed: false,
    confirmClose: false,
  })
  let disposed = false
  onCleanup(() => {
    disposed = true
    setState({ password: "" })
  })
  const busy = () => state.phase !== "idle"
  const pending = () => state.view?.state === "pending" || state.view?.state === "starting"
  const matchesIdentity = (baseline: Loginom.View) => {
    if (state.username !== baseline.username) return false
    const url = normalizedAddress(state.url)
    return url !== undefined && url === normalizedAddress(baseline.url)
  }
  const canPreservePassword = () => !!state.baseline?.hasPassword && matchesIdentity(state.baseline)
  const dirty = () =>
    !!state.baseline &&
    (state.url !== state.baseline.url ||
      state.username !== state.baseline.username ||
      !!state.password ||
      (state.passwordMode === "empty") !== !state.baseline.hasPassword)
  const disabled = () => !state.baseline || busy() || pending()
  const canSave = () =>
    !disabled() &&
    (dirty() ||
      !!state.view?.failure ||
      state.view?.state === "recoverable-error" ||
      state.view?.state === "unconfigured")

  function error(value: unknown) {
    if (!disposed) setState({ failed: true, message: loginomError(value) })
  }
  function apply(view: Loginom.View) {
    setState("view", reconcile({ ...view }))
    setState("baseline", reconcile({ ...view }))
    setState({
      url: view.url,
      username: view.username,
      passwordMode: view.hasPassword ? "preserve" : "empty",
      password: "",
      message: undefined,
      checkedBrowser: undefined,
      failed: false,
      confirmClose: false,
    })
  }
  async function load() {
    if (!api || busy()) return
    try {
      const view = await api.read()
      if (!disposed) {
        apply(view)
        if (view.failure) error(new Error(view.failure))
      }
    } catch (value) {
      error(value)
    }
  }
  async function refresh() {
    if (!api || busy() || !state.baseline) return
    try {
      const current = await api.status()
      if (disposed || busy()) return
      const failureChanged = current.failure !== state.view?.failure
      if (
        !dirty() &&
        current.state === "ready" &&
        (current.revision !== state.baseline?.revision || current.generation !== state.baseline?.generation)
      )
        apply(current)
      setState("view", reconcile({ ...current }))
      if (current.failure && failureChanged) error(new Error(current.failure))
    } catch (value) {
      error(value)
    }
  }
  function edit(values: Partial<Pick<typeof state, "url" | "username" | "password" | "passwordMode">>) {
    const identityChanged =
      (values.url !== undefined && values.url !== state.url) ||
      (values.username !== undefined && values.username !== state.username)
    setState({ ...values, message: undefined, checkedBrowser: undefined, failed: false })
    const baseline = state.baseline
    if (!identityChanged || values.passwordMode !== undefined || !baseline || baseline.generation === 0) return
    if (!matchesIdentity(baseline)) {
      if (state.passwordMode !== "replace") setState({ passwordMode: "replace", password: "" })
      return
    }
    if (state.passwordMode === "replace" && !state.password)
      setState("passwordMode", baseline.hasPassword ? "preserve" : "empty")
  }
  function requestClose() {
    if (busy()) return false
    if (!dirty()) return true
    setState("confirmClose", true)
    return false
  }
  async function submit(save: boolean) {
    if (!api || disabled()) return
    if (
      (state.passwordMode === "replace" && !state.password) ||
      (state.passwordMode === "preserve" && !canPreservePassword())
    ) {
      setState({ message: "loginom.passwordRequired", checkedBrowser: undefined, failed: true })
      return
    }
    if (save && !canSave()) return
    setState({ phase: "checking", message: undefined, checkedBrowser: undefined, failed: false })
    try {
      const candidate: Loginom.Candidate = {
        revision: state.baseline!.revision,
        url: state.url,
        username: state.username,
        password:
          state.passwordMode === "replace"
            ? { operation: "replace", value: state.password }
            : { operation: state.passwordMode },
      }
      const validation = await api.check(candidate)
      if (disposed) return
      setState("checkedBrowser", validation.browser ? { ...validation.browser } : undefined)
      if (!save) {
        const unsaved = dirty() || state.view?.state === "unconfigured"
        setState(
          "message",
          validation.browser && validation.browser.state !== "verified"
            ? unsaved
              ? "loginom.helpChecked"
              : "loginom.helpCheckedSaved"
            : unsaved
              ? "loginom.checked"
              : "loginom.checkedSaved",
        )
        return
      }
      if (
        state.baseline?.state === "unconfigured" &&
        validation.browser?.state === "failed" &&
        validation.browser.failure === "LOGINOM_LOGIN_REJECTED"
      )
        throw Error(validation.browser.failure)
      setState("phase", "saving")
      let current = await api.save({ validationId: validation.validationId, revision: candidate.revision })
      const revision = current.revision
      const deadline = Date.now() + 180_000
      while (current.state === "starting" && !current.failure) {
        if (Date.now() >= deadline) throw Error("LOGINOM_APPLICATION_PENDING")
        setState("phase", "applying")
        await wait()
        current = await api.status()
        if (current.revision !== revision) throw Error("LOGINOM_REVISION_CONFLICT")
      }
      if (disposed) return
      setState("view", reconcile({ ...current }))
      setState("baseline", { ...state.baseline!, revision: current.revision })
      // Keep the draft until a first connection has activated, so an activation
      // failure still allows retrying with the entered values.
      if (!current.failure && (current.recoveries?.length || (current.state === "pending" && !current.generation)))
        return
      if (current.failure || !["ready", "pending"].includes(current.state))
        throw Error(current.failure ?? "LOGINOM_RUNTIME_START_FAILED")
      apply(current)
      setState("phase", "idle")
      saved(current)
    } catch (value) {
      error(value)
    } finally {
      if (!disposed) setState("phase", "idle")
    }
  }
  async function recover() {
    if (!api || busy() || !state.view) return
    setState("phase", "applying")
    try {
      // Solid store arrays are proxies; Electron cannot clone them across IPC.
      const current = await api.acknowledgeRecovery({
        revision: state.view.revision,
        ids: [...(state.view.recoveries ?? [])],
      })
      if (!disposed) apply(current)
    } catch (value) {
      error(value)
    } finally {
      if (!disposed) setState("phase", "idle")
    }
  }
  async function cancelPending() {
    if (!api || busy() || !state.view) return
    setState("phase", "saving")
    try {
      const current = await api.cancelPending({ revision: state.view.revision })
      if (!disposed) apply(current)
    } catch (value) {
      error(value)
    } finally {
      if (!disposed) setState("phase", "idle")
    }
  }
  return {
    state,
    busy,
    pending,
    dirty,
    disabled,
    canSave,
    canPreservePassword,
    load,
    refresh,
    edit,
    submit,
    requestClose,
    recover,
    cancelPending,
    continueEditing: () => setState("confirmClose", false),
    discard: () => {
      if (state.baseline) apply(state.baseline)
    },
  }
}
