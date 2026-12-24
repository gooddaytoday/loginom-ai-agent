import { basename, dirname, isAbsolute } from "node:path"
import { validWindowBounds } from "./browser-window.mjs"

// Mirrors the acceptanceCleanupPackage check in ../client/lib/config.mjs. The
// managed entry builds its config directly, so the guard must be repeated here.
const packagePath = /^\/(?:[^/\\\x00-\x1f]+\/)*[^/\\\x00-\x1f]+\.lgp$/

/** The closed contour's network of one launch; its absence means the Internet, so a damaged one never passes for it. */
export function validNetwork(network) {
  return !!network && typeof network === "object" && Array.isArray(network.allowed) &&
    network.allowed.every(origin => typeof origin === "string" && URL.parse(origin)?.origin === origin)
}

export function validateStartInput(input) {
  if (
    !input ||
    typeof input !== "object" ||
    input.protocol !== 1 ||
    !Number.isSafeInteger(input.generation) ||
    input.generation < 1 ||
    typeof input.chat !== "string" ||
    !/^[a-zA-Z0-9_-]{1,160}$/.test(input.chat) ||
    typeof input.stateDir !== "string" ||
    !isAbsolute(input.stateDir)
  )
    throw Error("LOGINOM_START_INVALID")
  if (input.startupDeadline !== undefined && (!Number.isSafeInteger(input.startupDeadline) || input.startupDeadline <= 0))
    throw Error("LOGINOM_START_INVALID")
  if (input.startupLogDir !== undefined && (typeof input.startupLogDir !== "string" ||
      dirname(input.startupLogDir) !== input.stateDir || !/^startup-\d+$/.test(basename(input.startupLogDir))))
    throw Error("LOGINOM_START_INVALID")
  if (input.network !== undefined && !validNetwork(input.network)) throw Error("LOGINOM_START_INVALID")
  if (input.desktopWindow !== undefined && (typeof input.desktopWindow !== "boolean" ||
      (input.desktopWindow && input.validation === true)))
    throw Error("LOGINOM_START_INVALID")
  if (input.windowBounds !== undefined && (!input.desktopWindow || input.headless || !validWindowBounds(input.windowBounds)))
    throw Error("LOGINOM_START_INVALID")
  if (input.packageInspect !== undefined && (input.packageInspect !== true || typeof input.packagePath !== "string"
      || input.packageDownload !== undefined || input.packageQuery !== undefined || input.packageUpload !== undefined
      || input.packageScan === true || input.packageView !== undefined || input.validation === true))
    throw Error("LOGINOM_START_INVALID")
  // Acceptance-only: the exact saved package the bridge closes during shutdown.
  const cleanup = input.acceptanceCleanupPackage ?? null
  const closeSavedPackageOnShutdown = input.closeSavedPackageOnShutdown === undefined ? false : input.closeSavedPackageOnShutdown
  if (typeof closeSavedPackageOnShutdown !== "boolean" ||
      (closeSavedPackageOnShutdown && (cleanup !== null || input.validation === true || input.chat === "readiness")))
    throw Error("LOGINOM_START_INVALID")
  // Private launcher capability for temporary browser recovery; Help readiness
  // and validation never control a Loginom page, so they cannot carry it.
  const browserRecovery = input.browserRecovery === undefined ? false : input.browserRecovery
  if (typeof browserRecovery !== "boolean" || (browserRecovery && (input.validation === true || input.chat === "readiness")))
    throw Error("LOGINOM_START_INVALID")
  const validationHttpCache = input.validationHttpCache === undefined ? false : input.validationHttpCache
  if (typeof validationHttpCache !== "boolean" || (validationHttpCache && (input.validation !== true || input.chat === "readiness")))
    throw Error("LOGINOM_START_INVALID")
  const validationLogout = input.validationLogout === undefined ? false : input.validationLogout
  if (typeof validationLogout !== "boolean" || (validationLogout && (input.validation !== true || input.chat === "readiness")))
    throw Error("LOGINOM_START_INVALID")
  if (input.validationJournalByHost !== undefined && (typeof input.validationJournalByHost !== "boolean" ||
      (input.validationJournalByHost && input.validation !== true)))
    throw Error("LOGINOM_START_INVALID")
  if (
    cleanup !== null &&
    (typeof cleanup !== "string" ||
      cleanup.length > 1024 ||
      !packagePath.test(cleanup) ||
      cleanup.split("/").some((segment) => segment === "." || segment === ".."))
  )
    throw Error("LOGINOM_START_INVALID")
  return { acceptanceCleanupPackage: cleanup, closeSavedPackageOnShutdown, browserRecovery, validationHttpCache, validationLogout }
}
