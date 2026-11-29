import { lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs"
import { basename, join, relative } from "node:path"

type CrashDetails =
  | { pid: number; exitCode: number | null; signal: NodeJS.Signals | null }
  | { error: unknown; origin?: NodeJS.UncaughtExceptionOrigin; mode?: string }
  | { run: string; dumps: string[] }

export type CrashReport = (message: string, details: CrashDetails) => void

export function monitorMainCrashes(report: CrashReport) {
  const onException = (error: Error, origin: NodeJS.UncaughtExceptionOrigin) =>
    report("unhandled main process error", { origin, error })

  const onRejection: NodeJS.UnhandledRejectionListener = (error) =>
    report("unhandled main process rejection", { error })

  process.on("uncaughtExceptionMonitor", onException)
  process.on("unhandledRejection", onRejection)

  return () => {
    process.off("uncaughtExceptionMonitor", onException)
    process.off("unhandledRejection", onRejection)
  }
}

export function markCrashSession(root: string, run: string, crashDumps: string, report: CrashReport) {
  const marker = join(root, "session")
  const current = basename(run)
  const temporary = join(root, `${current}.session`)

  try {
    const previous = lstatSync(marker, { throwIfNoEntry: false })

    if (previous?.isFile()) {
      const lastRun = readFileSync(marker, "utf8")

      if (lastRun) report("previous session ended unexpectedly", { run: basename(lastRun), dumps: newDumps(crashDumps, previous.mtimeMs) })
    }
  } catch {
    // A missing or unreadable marker cannot prevent startup.
  }

  try {
    mkdirSync(root, { recursive: true, mode: 0o700 })
    writeFileSync(temporary, current, { flag: "wx", mode: 0o600 })

    try {
      renameSync(temporary, marker)
    } finally {
      if (lstatSync(temporary, { throwIfNoEntry: false })?.isFile()) unlinkSync(temporary)
    }
  } catch {
    // A read-only profile may not support tracking crashes.
  }

  return () => {
    try {
      if (lstatSync(marker).isFile() && readFileSync(marker, "utf8") === current) unlinkSync(marker)
    } catch {
      // The marker may already be gone.
    }
  }
}

function newDumps(root: string, since: number): string[] {
  try {
    if (!lstatSync(root).isDirectory()) return []

    return readdirSync(root, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile() && /\.dmp$/i.test(entry.name))
      .flatMap((entry) => {
        const path = join(entry.parentPath, entry.name)
        const info = lstatSync(path, { throwIfNoEntry: false })

        return info?.isFile() && info.mtimeMs > since ? [relative(root, path)] : []
      })
      .sort()
  } catch {
    return []
  }
}
