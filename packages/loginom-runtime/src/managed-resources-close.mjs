import { appendFile, rm } from "node:fs/promises"
import { join } from "node:path"

// A fulfilled bridge reply can still report retained resources. It must not
// become a successful private close ACK or erase the profile used for recovery.
export async function closeManagedResources(state, requests, { deadline } = {}) {
  // Snapshot synchronously: the caller registers the close request itself only
  // after this function yields. It must never become part of its own drain.
  const admitted = [...requests]
  // Private stage evidence only; a diagnostic write cannot certify or prevent
  // cleanup. Never persist exception messages or browser/credential contents.
  let diagnostics = Promise.resolve()
  const record = (stage, status, details = {}) => {
    if (!state.session?.directory) return
    const path = join(state.session.directory, "resource-close.jsonl")
    const row = JSON.stringify({ version: 1, stage, status, recorded_at: new Date().toISOString(), ...details }) + "\n"
    diagnostics = diagnostics.then(() => appendFile(path, row, { mode: 0o600 })).catch(() => undefined)
  }
  const flushDiagnostics = async () => {
    const remaining = Math.min(100, Number.isSafeInteger(deadline) ? deadline - Date.now() : Infinity)
    if (remaining <= 0) return
    let timer
    try {
      await Promise.race([diagnostics, new Promise(resolve => { timer = setTimeout(resolve, remaining) })])
    } finally { clearTimeout(timer) }
  }
  record("drain", "started")
  await Promise.allSettled(admitted)
  record("drain", "fulfilled")
  record("client", "started")
  const results = await Promise.allSettled([Promise.resolve().then(() => state.client?.close())])
  record("client", results[0].status)
  let browserClosing
  const closeOuterBrowser = () => browserClosing ??= (async () => {
    for (const [stage, handle] of [["browser_server", state.browserServer], ["browser", state.browser]]) {
      record(stage, "started")
      const closed = await Promise.allSettled([Promise.resolve().then(() => handle?.close())])
      results.push(...closed)
      record(stage, closed[0].status)
    }
  })()
  let packageCleanupFailed = false
  let closeFailure
  if (state.bridge) {
    record("bridge", "started")
    const bridge = await Promise.allSettled([Promise.resolve().then(() => state.bridge.close({ deadline, closeOuterBrowser }))])
    record("bridge", bridge[0].status)
    const auditError = bridge[0].value?.package_cleanup?.audit_error
    if (auditError) closeFailure = { code: "LOGINOM_RUNTIME_CLEANUP_FAILED", audit_error: auditError }
    if (bridge[0].status !== "fulfilled" || bridge[0].value?.browser_transport_closed !== true
      || bridge[0].value.browser_process_terminated !== true || bridge[0].value.clipboard_leases_retained !== 0) {
      record("bridge_ack", "rejected", closeFailure)
      await flushDiagnostics()
      throw Object.assign(Error("LOGINOM_RUNTIME_CLEANUP_FAILED"), closeFailure)
    }
    record("bridge_ack", "fulfilled")
    const cleanup = bridge[0].value.package_cleanup
    packageCleanupFailed = ["last_confirmed_own_save", "opened_saved_package", "unsaved_draft"].includes(cleanup?.policy)
      && !(cleanup.status === "SKIPPED_UNPREPARED" && cleanup.policy === "last_confirmed_own_save"
        || cleanup.status === "SUCCEEDED" && cleanup.package_closed === true && cleanup.logged_out === true)
  }
  await closeOuterBrowser()
  // Closing the browser releases resources; it cannot certify native package
  // closure. Keep the profile and failed ACK available for ordinary recovery.
  if (packageCleanupFailed) {
    record("complete", "rejected", closeFailure)
    await flushDiagnostics()
    throw Object.assign(Error("LOGINOM_RUNTIME_CLEANUP_FAILED"), closeFailure)
  }
  if (state.browserProfile) {
    record("profile", "started")
    const removed = await Promise.allSettled([rm(state.browserProfile, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 })])
    results.push(...removed)
    record("profile", removed[0].status)
  }
  record("complete", state.startupCleanupFailed || results.some((result) => result.status === "rejected") ? "rejected" : "fulfilled")
  await flushDiagnostics()
  if (state.startupCleanupFailed || results.some((result) => result.status === "rejected")) throw Error("LOGINOM_RUNTIME_CLEANUP_FAILED")
}
