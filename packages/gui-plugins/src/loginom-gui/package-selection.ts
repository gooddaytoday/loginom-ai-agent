import { packageVariablesRpc } from "@loginom-ai-agent/loginom-agent/package-variables"
import { MAX_PACKAGE_BYTES } from "@loginom-ai-agent/loginom-host/package-upload"
import { createKeyed, type Context } from "@opencode/plugin/gui"
import { batch, createSignal, onCleanup, type Accessor, type Signal } from "solid-js"
import type { PackageSelection, RemotePackageSelection } from "./contract"
import { initialVariables, transitionVariables, type VariablesSnapshot, type VariablesState } from "./machine"
import { packageConnection, samePackageAccount, samePackageConnection } from "./package-rpc"
import { profileDirectory, profileService } from "./profile-service"

export function watchPackageSelection(
  ctx: Context,
  selection: Accessor<PackageSelection | undefined>,
  change: (next: RemotePackageSelection | undefined) => void,
  refresh: Accessor<number>,
  // Pass one that outlives the guard to keep a confirmed package on screen when its place opens again.
  [confirmed, setConfirmed]: Signal<RemotePackageSelection | undefined> = createSignal(),
) {
  const lifetime = new AbortController()
  const server = () => profileService(ctx)
  onCleanup(() => lifetime.abort())

  async function verify(entry: RemotePackageSelection, signal = lifetime.signal) {
    const target = server()
    const client = target?.client

    if (!target || signal.aborted || selection() !== entry) return false

    try {
      const current = await packageConnection(target, AbortSignal.any([signal, AbortSignal.timeout(12_000)]))

      if (signal.aborted || selection() !== entry || server()?.client !== client) return false

      // A connection that is not ready says nothing about the package; only another account drops it.
      if (!current) return false

      if (!samePackageAccount(current.identity, entry.connection)) {
        change(undefined)

        return false
      }

      // Every read of the package names the connection's generation, so the choice moves on to the current one.
      if (!samePackageConnection(current.identity, entry.connection)) {
        const renewed = { ...entry, connection: current.identity }
        batch(() => {
          setConfirmed(renewed)
          change(renewed)
        })

        return false
      }

      setConfirmed(entry)

      return true
    } catch {
      return false
    }
  }

  createKeyed(
    () => {
      const entry = selection()
      const client = server()?.client

      if (entry?.kind === "loginom" && client) return { entry, client, refresh: refresh() }
    },
    ({ entry }) => {
      const controller = new AbortController()
      const signal = AbortSignal.any([lifetime.signal, controller.signal])
      let timer: ReturnType<typeof setTimeout> | undefined

      const check = async () => {
        await verify(entry, signal)

        if (!signal.aborted && selection() === entry) timer = setTimeout(() => void check(), 5_000)
      }

      onCleanup(() => {
        controller.abort()
        clearTimeout(timer)
      })
      void check()
    },
  )

  const visible = () => {
    const entry = selection()

    return entry?.kind === "file" || entry === confirmed() ? entry : undefined
  }

  return {
    visible,
    verify,
    /** Checks the connection again and tells whether the package is still on screen, for an action on it. */
    async stays(entry: RemotePackageSelection) {
      await verify(entry)

      return !lifetime.signal.aborted && visible() === entry
    },
  }
}

export function watchPackageVariables(ctx: Context, guard: ReturnType<typeof watchPackageSelection>) {
  return watchVariables(guard.visible, async (entry, signal) => {
    if (entry.kind === "file") {
      if (entry.file.size > MAX_PACKAGE_BYTES) return null
      const { extractPackageVariables } = await import("@loginom-ai-agent/loginom-host/package-docs/extract-bytes")
      const bytes = new Uint8Array(await entry.file.arrayBuffer())
      signal.throwIfAborted()

      return extractPackageVariables(bytes)
    }

    if (!(await guard.verify(entry, signal))) return null
    const server = ctx.servers.get(entry.connection.server)

    if (!server) return null
    const client = server.client
    const directory = await profileDirectory(server, signal)

    if (!directory || ctx.servers.get(entry.connection.server)?.client !== client) return null

    const { snapshot } = await client.rpc(packageVariablesRpc).stored(
      { path: entry.package.path, generation: entry.connection.generation },
      { location: { directory }, signal },
    )

    return ctx.servers.get(entry.connection.server)?.client === client ? snapshot : null
  })
}

export function watchVariables<Entry extends object>(
  visible: Accessor<Entry | undefined>,
  load: (entry: Entry, signal: AbortSignal) => Promise<VariablesSnapshot | null>,
) {
  const [state, setState] = createSignal<VariablesState<Entry>>(initialVariables)

  function close() {
    const previous = state()

    setState((current) => transitionVariables(current, { type: "close" }))

    if (previous.kind === "loading") previous.attempt.abort()
  }

  createKeyed(visible, () => onCleanup(close))

  function start(entry: Entry) {
    const attempt = new AbortController()

    setState((current) => transitionVariables(current, { type: "open", entry, attempt }))
    const signal = AbortSignal.any([attempt.signal, AbortSignal.timeout(150_000)])

    const settle = (snapshot: VariablesSnapshot | null) =>
      setState((current) => transitionVariables(current, { type: "settled", attempt, snapshot }))

    void load(entry, signal).then((snapshot) => settle(signal.aborted ? null : snapshot), () => settle(null))
  }

  return {
    state(entry: Entry) {
      const current = state()

      return current.kind !== "closed" && current.entry === entry ? current : initialVariables
    },
    toggle(entry: Entry, open: boolean) {
      if (visible() !== entry) return

      if (!open) return close()

      if (state().kind === "closed") start(entry)
    },
    retry(entry: Entry) {
      const current = state()

      if (visible() === entry && current.kind === "unavailable" && current.entry === entry) start(entry)
    },
  }
}
