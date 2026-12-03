import type { ServerRef } from "@opencode/plugin/gui"
import { getDirectory, getFilename } from "@opencode/util/path"

const storageKey = "loginom-gui.packages.local-path"

const localPackagePath = /^(?:\/|[a-z]:[\\/]|\\\\).+\.lgp$/i

export function savedLocalPackagePath() {
  try {
    const path = sessionStorage.getItem(storageKey)

    if (path && localPackagePath.test(path)) return path
  } catch {
    // The page can still open packages when the renderer has no session storage.
  }
}

export function saveLocalPackagePath(path: string | undefined) {
  try {
    if (path && localPackagePath.test(path)) sessionStorage.setItem(storageKey, path)
    else sessionStorage.removeItem(storageKey)
  } catch {
    // Storage is optional for the current selection.
  }
}

export async function readPackageFile(
  client: ServerRef["client"],
  input: { path: string; name?: string },
  lifetime: AbortSignal,
) {
  const filename = getFilename(input.path)

  const bytes = await client.file.read(
    { path: filename, location: { directory: getDirectory(input.path) } },
    { signal: AbortSignal.any([lifetime, AbortSignal.timeout(30_000)]) },
  ).catch(() => undefined)

  if (!lifetime.aborted && bytes) return new File([new Uint8Array(bytes)], input.name ?? filename)
}
