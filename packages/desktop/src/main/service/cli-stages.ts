import { createHash } from "node:crypto"
import { Effect, FileSystem, Path, Stream } from "effect"
import type { PlatformError, SystemError } from "effect/PlatformError"
import { nativeT } from "../native/translations"
import { isStageName, stageDirectory } from "./cli-version"

export const installCli = Effect.fn("DesktopCli.install")(function* (input: {
  readonly source: string
  readonly version: string
  readonly userData: string
  readonly executable: string
}) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  // x64 and ARM64 installers share userData on Windows ARM64. Keep their architecture-specific stages.
  const directory = stageDirectory(input.userData, input.version)
  const destination = path.join(directory, input.executable)

  const explainAccessError = (_reason: SystemError, error: PlatformError) =>
    Effect.logError("v2 CLI staged executable could not be accessed", {
      path: destination,
      version: input.version,
      error,
    }).pipe(Effect.andThen(Effect.fail(new Error(nativeT("desktop.cli.stageBusy"), { cause: error }))))

  const accessErrors = { Busy: explainAccessError, PermissionDenied: explainAccessError }

  const stagedHash = yield* sha256(fs, destination).pipe(
    Effect.catchReasons("PlatformError", { ...accessErrors, NotFound: () => Effect.succeed(undefined) }),
  )

  if (stagedHash !== undefined && stagedHash === (yield* sha256(fs, input.source))) {
    yield* Effect.logInfo("v2 CLI staged executable reused", { path: destination, version: input.version })

    return destination
  }

  const temp = destination + `.${process.pid}.tmp`
  yield* fs.makeDirectory(directory, { recursive: true })
  yield* fs.copyFile(input.source, temp).pipe(
    Effect.andThen(process.platform === "win32" ? Effect.void : fs.chmod(temp, 0o755)),
    Effect.andThen(fs.rename(temp, destination).pipe(Effect.catchReasons("PlatformError", accessErrors))),
    Effect.onError(() => fs.remove(temp, { force: true }).pipe(Effect.ignore)),
  )
  yield* Effect.logInfo("v2 CLI executable staged", { source: input.source, path: destination, version: input.version })

  return destination
})

function sha256(fs: FileSystem.FileSystem, file: string) {
  return fs.stream(file, { chunkSize: 1024 * 1024 }).pipe(
    Stream.runFold(
      () => createHash("sha256"),
      (hash, chunk) => hash.update(chunk),
    ),
    Effect.map((hash) => hash.digest("hex")),
  )
}

// Each version and architecture stages its own copy of the CLI, and only the current one (plus any adopted
// beta server still running) is kept: a downgrade stages its copy anew. Windows refuses to delete an executable
// that has not exited yet, so a failed removal is logged and retried on the next launch.
export const cleanStages = Effect.fn("DesktopCli.cleanStages")(function* (
  binary: string,
  options?: { readonly keep?: ReadonlyArray<string> },
) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const current = path.dirname(binary)
  const root = path.dirname(current)
  const keep = new Set([path.basename(current), ...(options?.keep ?? [])])
  const entries = yield* fs.readDirectory(root)
  yield* Effect.forEach(
    entries,
    Effect.fnUntraced(function* (entry) {
      // Fork (catalog CAT-13): only stages go; a CLI profile or any other directory beside them stays.
      if (keep.has(entry) || !isStageName(entry)) return
      const target = path.join(root, entry)
      const stat = yield* fs.stat(target).pipe(Effect.orElseSucceed(() => undefined))

      if (stat?.type !== "Directory") return
      yield* fs
        .remove(target, { recursive: true, force: true })
        .pipe(Effect.catch((error) => Effect.logError("failed to clean staged v2 CLI", { path: target, error })))
    }),
    { concurrency: "unbounded" },
  )
})
