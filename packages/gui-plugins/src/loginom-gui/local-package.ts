import { createKeyed, type ServerRef } from "@opencode/plugin/gui"
import { getDirectory, getFilename } from "@opencode/util/path"
import { createMemo, createSignal, onCleanup, type Accessor } from "solid-js"
import {
  initialPackageRestore,
  packageRestoreView,
  transitionPackageRestore,
  type PackageRestoreEvent,
  type PackageRestoreState,
} from "./machine"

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

export function restoreLocalPackage(target: Accessor<{ client?: ServerRef["client"]; path: string } | undefined>) {
  const [state, setState] = createSignal<PackageRestoreState>(initialPackageRestore)
  const dispatch = (event: PackageRestoreEvent) => setState((current) => transitionPackageRestore(current, event))

  createKeyed(
    target,
    ({ client, path }) => {
      if (!client) {
        dispatch({ type: "unavailable" })

        return
      }

      const attempt = new AbortController()
      dispatch({ type: "start", attempt })
      onCleanup(() => attempt.abort())
      void readPackageFile(client, { path }, attempt.signal).then((file) => dispatch({ type: "settled", attempt, file }))
    },
    {
      equals: (previous, next) => previous.client === next.client && previous.path === next.path,
      otherwise: () => dispatch({ type: "reset" }),
    },
  )
  onCleanup(() => dispatch({ type: "disposed" }))

  return createMemo(() => packageRestoreView(state()))
}

export async function readPackageFile(
  client: ServerRef["client"],
  input: { path: string; name?: string },
  lifetime: AbortSignal,
) {
  const filename = getFilename(input.path)

  const bytes = await client.file.read(
    { path: filename, location: { directory: getDirectory(input.path) } },
    // Replacing a file can preserve both attributes used by the server's ETag.
    { signal: AbortSignal.any([lifetime, AbortSignal.timeout(30_000)]), cache: "no-store" },
  ).catch(() => undefined)

  if (!lifetime.aborted && bytes) return new File([new Uint8Array(bytes)], input.name ?? filename)
}
