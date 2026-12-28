import { appendFile, rm } from "node:fs/promises"
import { join } from "node:path"

// A fulfilled bridge reply can still report retained resources. It must not
// become a successful private close ACK or erase the profile used for recovery.
export async function closeManagedResources(state, requests) {
  // Snapshot synchronously: the caller registers the close request itself only
  // after this function yields. It must never become part of its own drain.
  const admitted = [...requests]
  // Private stage evidence only; a diagnostic write cannot certify or prevent
  // cleanup. Never persist exception messages or browser/credential contents.
  const record = async (stage, status) => {
    if (!state.session?.directory) return
    await appendFile(join(state.session.directory, "resource-close.jsonl"),
      JSON.stringify({ version: 1, stage, status, recorded_at: new Date().toISOString() }) + "\n",
      { mode: 0o600 }).catch(() => undefined)
  }
  await record("drain", "started")
  await Promise.allSettled(admitted)
  await record("drain", "fulfilled")
  await record("client", "started")
  const results = await Promise.allSettled([Promise.resolve().then(() => state.client?.close())])
  await record("client", results[0].status)
  let bridgeFailed = false
  let packageCleanupFailed = false
  if (state.bridge) {
    await record("bridge", "started")
    const bridge = await Promise.allSettled([Promise.resolve().then(() => state.bridge.close())])
    await record("bridge", bridge[0].status)
    const bridgeValue = bridge[0].status === "fulfilled" ? bridge[0].value : undefined
    const bridgeReason = bridge[0].status === "rejected" ? bridge[0].reason : undefined
    const cleanup = bridgeValue?.package_cleanup
    const acceptanceCleanupRefused = bridgeReason?.acceptance_cleanup_refused === true
      || (bridge[0].status === "rejected" && Boolean(state.acceptanceCleanupPackage))
      || (bridge[0].status === "fulfilled"
        && bridgeValue != null && typeof bridgeValue === "object"
        && (bridgeValue.acceptance_cleanup_refused === true
          || (Boolean(state.acceptanceCleanupPackage)
            && bridgeValue.browser_transport_closed === false
            && bridgeValue.browser_process_terminated === false
            && cleanup != null && typeof cleanup === "object"
            && !["SUCCEEDED", "SKIPPED_UNPREPARED"].includes(cleanup.status))))
    bridgeFailed = bridge[0].status !== "fulfilled" || bridgeValue?.browser_transport_closed !== true
      || bridgeValue.browser_process_terminated !== true || bridgeValue.clipboard_leases_retained !== 0
      || acceptanceCleanupRefused
    await record("bridge_ack", bridgeFailed ? "rejected" : "fulfilled")
    // Strict acceptance refusal intentionally stops before closing transports or
    // outer browser handles so the acceptance environment remains intact.
    if (acceptanceCleanupRefused) throw Error("LOGINOM_RUNTIME_CLEANUP_FAILED")
    packageCleanupFailed = ["last_confirmed_own_save", "opened_saved_package", "unsaved_draft"].includes(cleanup?.policy)
      && !(cleanup.status === "SKIPPED_UNPREPARED" && cleanup.policy === "last_confirmed_own_save"
        || cleanup.status === "SUCCEEDED" && cleanup.package_closed === true && cleanup.logged_out === true)
  }
  for (const [stage, handle] of [["browser_server", state.browserServer], ["browser", state.browser]]) {
    await record(stage, "started")
    const closed = await Promise.allSettled([Promise.resolve().then(() => handle?.close())])
    results.push(...closed)
    await record(stage, closed[0].status)
  }
  // Closing the browser releases resources; it cannot certify bridge cleanup,
  // native package closure, or a clean browser exit. Retain the profile and
  // failed ACK for recovery whenever any earlier stage failed.
  if (bridgeFailed || packageCleanupFailed || state.startupCleanupFailed
    || results.some((result) => result.status === "rejected")) {
    await record("complete", "rejected")
    throw Error("LOGINOM_RUNTIME_CLEANUP_FAILED")
  }
  if (state.browserProfile) {
    await record("profile", "started")
    const removed = await Promise.allSettled([rm(state.browserProfile, { recursive: true, force: true })])
    results.push(...removed)
    await record("profile", removed[0].status)
  }
  await record("complete", results.some((result) => result.status === "rejected") ? "rejected" : "fulfilled")
  if (results.some((result) => result.status === "rejected")) throw Error("LOGINOM_RUNTIME_CLEANUP_FAILED")
}
