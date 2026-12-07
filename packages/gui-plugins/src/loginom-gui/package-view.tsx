import { packageViewRpc } from "@loginom-ai-agent/loginom-agent/package-view-contract"
import { PackageViewRequest, type PackageViewStatus } from "@loginom-ai-agent/loginom-host/package-access"
import { usePlugin, type ServerRef } from "@opencode/plugin/gui"
import { Button } from "@opencode/ui/button"
import { Schema } from "effect"
import { createMemo, createSignal, Match, onCleanup, Show, Switch } from "solid-js"
import type definition from "./index"
import { profileDirectory } from "./profile-service"

const viewErrors = {
  "file-changed": "packageView.fileChanged",
  "file-not-found": "packageView.fileNotFound",
  "session-limit": "packageView.sessionLimit",
  unavailable: "packageView.unavailable",
} as const

export type PackageViewConnection = (serverID: string) => { generation: number; url: string; username: string } | undefined

export function PackageViewButton(props: {
  path?: string
  generation?: number
  server?: ServerRef
  disabled?: boolean
}) {
  const ctx = usePlugin<typeof definition>()

  const target = createMemo(() => {
    const server = props.server
    const input = { path: props.path, generation: props.generation }

    if (server?.connected && Schema.is(PackageViewRequest)(input)) return { input, server, client: server.client }
  }, undefined, {
    equals: (prior, next) => prior?.server.id === next?.server.id && prior?.client === next?.client &&
      prior?.input.path === next?.input.path && prior?.input.generation === next?.input.generation,
  })

  return (
    <Show when={target()} keyed>
      {({ input, server, client }) => {
        const [status, setStatus] = createSignal<"loading" | Exclude<typeof PackageViewStatus.Type, "opened">>()
        const message = () => {
          const current = status()
          return current && current !== "loading" && viewErrors[current]
        }
        const controller = new AbortController()
        onCleanup(() => controller.abort())

        async function open() {
          if (props.disabled || status() === "loading") return
          setStatus("loading")
          const signal = AbortSignal.any([controller.signal, ctx.signal, AbortSignal.timeout(310_000)])

          try {
            const directory = await profileDirectory(server, signal)

            if (!directory) throw Error("Loginom profile location unavailable")
            signal.throwIfAborted()
            const result = await client.rpc(packageViewRpc).openPackage(input, { location: { directory }, signal })

            if (!controller.signal.aborted) setStatus(result === "opened" ? undefined : result)
          } catch {
            if (!controller.signal.aborted) setStatus("unavailable")
          }
        }

        return (
          <div class="grid min-w-0 max-w-full justify-items-start gap-1">
            <Button type="button" size="small" disabled={props.disabled || status() === "loading"} onClick={() => void open()}>
              {ctx.t("packageView.open")}
            </Button>
            <Switch>
              <Match when={status() === "loading"}>
                <p role="status" class="max-w-full break-all text-text-weak">
                  {ctx.t("packageView.loading")} {input.path}
                </p>
              </Match>
              <Match when={message()}>
                {(text) => (
                  <p role="alert" class="max-w-full break-words text-text-danger-base">
                    {ctx.t(text())}
                    <span class="block break-all">{input.path}</span>
                  </p>
                )}
              </Match>
            </Switch>
          </div>
        )
      }}
    </Show>
  )
}
