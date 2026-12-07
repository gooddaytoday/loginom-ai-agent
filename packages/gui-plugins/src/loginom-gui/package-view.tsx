import { packageViewRpc, packageViewServiceTimeout } from "@loginom-ai-agent/loginom-agent/package-view-contract"
import { PackageViewRequest, type PackageViewStatus } from "@loginom-ai-agent/loginom-host/package-access"
import { LONG_REQUEST_HEADER } from "@opencode/client/promise/api"
import { Contract, usePlugin, type Plugin, type ServerRef } from "@opencode/plugin/gui"
import { Button } from "@opencode/ui/button"
import { Schema } from "effect"
import { createMemo, Match, Show, Switch } from "solid-js"
import { createStore } from "solid-js/store"
import type definition from "./index"
import { profileDirectory } from "./profile-service"

const viewErrors = {
  "file-changed": "packageView.fileChanged",
  "file-not-found": "packageView.fileNotFound",
  "session-limit": "packageView.sessionLimit",
  unavailable: "packageView.unavailable",
} as const

type ViewStatus = "loading" | Exclude<typeof PackageViewStatus.Type, "opened">

function createViewStatuses() {
  return createStore<Record<string, ViewStatus | undefined>>({})
}

const PackageViewStatuses = Contract.define<
  { forClient(client: ServerRef["client"]): ReturnType<typeof createViewStatuses> },
  "loginom-gui.package-view-statuses"
>("loginom-gui.package-view-statuses")

export function registerPackageViews(ctx: Parameters<Plugin.Setup<typeof definition>>[0]) {
  const clients = new WeakMap<ServerRef["client"], ReturnType<typeof createViewStatuses>>()

  ctx.provide(PackageViewStatuses, {
    forClient(client) {
      const state = clients.get(client) ?? createViewStatuses()
      clients.set(client, state)
      return state
    },
  })
}

export type PackageViewConnection = (serverID: string) => { generation: number; url: string; username: string } | undefined

export function PackageViewButton(props: {
  path?: string
  generation?: number
  server?: ServerRef
  disabled?: boolean
  checking?: boolean
  fallback?: { open(button: HTMLButtonElement): void; disabled: boolean; primary: boolean }
}) {
  const ctx = usePlugin<typeof definition>()
  const viewStatuses = ctx.use(PackageViewStatuses)

  const target = createMemo(() => {
    const server = props.server
    const input = { path: props.path, generation: props.generation }

    if (server?.connected && Schema.is(PackageViewRequest)(input)) return { input, server, client: server.client }
  }, undefined, {
    equals: (prior, next) => prior?.server.id === next?.server.id && prior?.client === next?.client &&
      prior?.input.path === next?.input.path && prior?.input.generation === next?.input.generation,
  })

  const viewer = createMemo(() => {
    const current = target()
    const shared = viewStatuses()

    if (!current || shared.status !== "active") return

    const { input, server, client } = current
    // Buttons for the same package share the request across mounts and event-stream reconnects.
    const [statuses, setStatus] = shared.value.forClient(client)
    const key = JSON.stringify([server.id, input.generation, input.path])
    const status = () => statuses[key]

    async function open() {
      if (ctx.signal.aborted || props.disabled || status() === "loading") return
      setStatus(key, "loading")
      const signal = AbortSignal.any([ctx.signal, AbortSignal.timeout(packageViewServiceTimeout + 30_000)])
      let result: typeof PackageViewStatus.Type

      try {
        const directory = await profileDirectory(server, signal)

        if (!directory) throw Error("Loginom profile location unavailable")
        signal.throwIfAborted()
        result = await client.rpc(packageViewRpc).openPackage(input, {
          location: { directory },
          signal,
          headers: { [LONG_REQUEST_HEADER]: "1" },
        })
      } catch {
        result = "unavailable"
      }

      if (!ctx.signal.aborted) setStatus(key, result === "opened" ? undefined : result)
    }

    return { status, open, path: input.path }
  })

  const message = () => {
    const status = viewer()?.status()

    return status && status !== "loading" && viewErrors[status]
  }

  const disabled = () => props.disabled || viewer()?.status() === "loading" || props.fallback?.disabled

  // Verification uses aria-disabled so a keyboard user can keep focus on the same button.
  return (
    <Show when={viewer() || props.fallback || props.checking}>
      <div class="grid min-w-0 max-w-full justify-items-start gap-1">
        <Button
          size="small"
          data-primary-action={props.fallback?.primary ? "" : undefined}
          data-journal-action={props.fallback ? "" : undefined}
          disabled={!props.checking && disabled()}
          aria-disabled={props.checking || undefined}
          data-state={props.checking ? "disabled" : undefined}
          onClick={(event: MouseEvent & { currentTarget: HTMLButtonElement }) => {
            if (props.checking || disabled()) return

            const verified = viewer()

            if (verified) void verified.open()
            else props.fallback?.open(event.currentTarget)
          }}
        >
          {ctx.t("packageView.open")}
        </Button>
        <Switch>
          <Match when={viewer()?.status() === "loading"}>
            <p role="status" class="max-w-full break-all text-text-weak">
              {ctx.t("packageView.loading")} {viewer()?.path}
            </p>
          </Match>
          <Match when={message()}>
            {(text) => (
              <p role="alert" class="max-w-full break-words text-text-danger-base">
                {ctx.t(text())}
                <span class="block break-all">{viewer()?.path}</span>
              </p>
            )}
          </Match>
        </Switch>
      </div>
    </Show>
  )
}
