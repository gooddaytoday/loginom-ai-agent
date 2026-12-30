import { spawn } from "node:child_process"
import { rm } from "node:fs/promises"
import { join } from "node:path"

export async function writeCloseDiagnostics(directory, filename, rows, deadline) {
  const remaining = Math.min(1000, Number.isSafeInteger(deadline) ? deadline - Date.now() : Infinity)
  if (!directory || !rows.length || remaining <= 0) return
  // An outstanding filesystem request can keep even an exiting Node process
  // alive. Both close journals use a disposable writer for diagnostic I/O.
  let writer
  try {
    writer = spawn(process.execPath, ["--input-type=module", "-e",
      `import { appendFile } from "node:fs/promises";
      const ownerGone = () => process.kill(process.pid, "SIGKILL");
      process.once("disconnect", ownerGone);
      if (!process.connected) ownerGone();
      try { await appendFile(process.argv[1], process.argv[2], { mode: 0o600 }); }
      finally {
        process.removeListener("disconnect", ownerGone);
        if (process.connected) process.disconnect();
      }`,
      join(directory, filename), rows.join("")], { stdio: ["ignore", "ignore", "ignore", "ipc"], windowsHide: true })
  } catch { return }
  writer.unref()
  writer.channel.unref()
  await new Promise(resolve => {
    const done = () => { clearTimeout(timer); resolve() }
    const timer = setTimeout(() => { writer.kill("SIGKILL"); done() }, remaining).ref()
    writer.once("exit", done)
    writer.once("error", done)
  })
}

// A fulfilled bridge reply can still report retained resources. It must not
// become a successful private close ACK or erase the profile used for recovery.
export async function closeManagedResources(state, requests, { deadline } = {}) {
  // Snapshot synchronously: the caller registers the close request itself only
  // after this function yields. It must never become part of its own drain.
  const admitted = [...requests]
  // Private stage evidence only; a diagnostic write cannot certify or prevent
  // cleanup. Never persist exception messages or browser/credential contents.
  const diagnostics = []
  const record = (stage, status, details = {}) => {
    if (!state.session?.directory) return
    diagnostics.push(JSON.stringify({ version: 1, stage, status, recorded_at: new Date().toISOString(), ...details }) + "\n")
  }
  const flushDiagnostics = () => writeCloseDiagnostics(state.session?.directory, "resource-close.jsonl", diagnostics, deadline)
  record("drain", "started")
  await Promise.allSettled(admitted)
  record("drain", "fulfilled")
  record("client", "started")
  const results = await Promise.allSettled([Promise.resolve().then(() => state.client?.close())])
  record("client", results[0].status)
  if (state.packageView) {
    await state.packageView.close(deadline).catch(() => {
      throw Error("LOGINOM_PACKAGE_VIEW_CLOSE_BLOCKED")
    })
    record("package_view", "fulfilled")
  }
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
    const bridge = await Promise.allSettled([Promise.resolve().then(() =>
      state.bridge.close({ deadline, closeOuterBrowser, inputLocked: state.packageQuit?.inputLocked }))])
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
    packageCleanupFailed = ["last_confirmed_own_save", "opened_saved_package", "unsaved_draft", "user_confirmed_close"].includes(cleanup?.policy)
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
    // Host retention collects a profile left in the attempt. The Windows one is outside it, so only the close reports it.
    if (process.platform === "win32") results.push(...removed)
    record("profile", removed[0].status)
  }
  record("complete", state.startupCleanupFailed || results.some((result) => result.status === "rejected") ? "rejected" : "fulfilled")
  await flushDiagnostics()
  if (state.startupCleanupFailed || results.some((result) => result.status === "rejected")) throw Error("LOGINOM_RUNTIME_CLEANUP_FAILED")
}
