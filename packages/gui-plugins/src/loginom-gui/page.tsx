import type { Issue } from "@loginom-ai-agent/loginom-host/settings-rpc"
import { createKeyed, usePlugin } from "@opencode/plugin/gui"
import { Checkbox } from "@opencode/ui/checkbox"
import { TextField } from "@opencode/ui/text-field"
import { For, onCleanup, onMount, Show } from "solid-js"
import type definition from "./index"
import type { Summary } from "./machine"
import { createNetworkAccess, joins } from "./network/access"
import { failureText } from "./network/refusal"
import { profileDirectory } from "./profile-service"
import type { profileService } from "./target"

export default function Page(props: {
  service: ReturnType<typeof profileService>
  onOpen(): void
  onClose(): void
  onSave(): void
  onRecover(): Promise<void>
  canCancelContinue(): boolean
  onCancelContinue(): void
}) {
  const ctx = usePlugin<typeof definition>()
  const ui = ctx.ui
  const { page, dispatch } = props.service

  const network = createNetworkAccess(async (signal) => {
    const server = props.service.server()
    const directory = await profileDirectory(server, signal)

    return server && directory ? { client: server.client, location: { directory } } : undefined
  })

  // The page can open before the service answers, and the network can close under it: the service then reloads its
  // providers.
  createKeyed(
    () => {
      const server = props.service.server()

      return server?.connected ? server : undefined
    },
    (server) => {
      onCleanup(server.data.on("provider.updated", () => void network.refresh()))
      void network.refresh()
    },
  )

  // The words of a refusal depend on the network, which may have closed since.
  createKeyed(
    () => page().fieldErrors.url,
    () => void network.refresh(),
  )

  const administratorAddress = () => page().status?.administratorAddress

  const errorText = (issue: Issue | undefined) => {
    if (!issue) return

    // Nobody types this address, so only the administrator can have changed it.
    if (issue === "addressNotAllowed" && administratorAddress()) return ctx.t("administratorAddressChanged")

    return failureText(ctx, issue, {
      address: page().draft?.url ?? "",
      network: network.access().network,
      allowed: page().status?.allowedAddresses,
    })
  }

  const submitLabel = () => {
    if (page().submitting) return "saving"

    return administratorAddress() ? "signIn" : "save"
  }

  const tone: Record<Summary, string> = {
    connected: "text-v2-state-fg-success",
    saved: "text-v2-state-fg-success",
    verified: "text-v2-state-fg-success",
    checking: "text-v2-text-text-faint",
    saving: "text-v2-text-text-faint",
    unsaved: "text-v2-state-fg-warning",
    refused: "text-v2-state-fg-danger",
    failed: "text-v2-state-fg-danger",
  }

  /** The first line of the status: what is saved, and what the agent works with meanwhile. */
  const summary = (kind: Summary) => {
    const connection = page().connected
    const connected = connection && ctx.t("connected", { username: connection.username, folder: connection.folder })

    switch (kind) {
      case "connected":
        return [connected]
      case "saved":
      case "verified":
        return [ctx.t(`connection.${kind}`), connected]
      case "checking":
        return [ctx.t("connection.checking", { username: page().draft?.username.trim() ?? "" })]
      case "saving":
        return [ctx.t("saving")]
      case "unsaved":
      case "refused":
        return [ctx.t(`connection.${kind}`), connection && ctx.t(`connection.${kind}Agent`, { username: connection.username })]
      case "failed":
        return [ctx.t("connection.failed")]
    }
  }

  onMount(() => props.onOpen())
  onCleanup(() => props.onClose())

  return (
    <ui.SettingsLayout title={ctx.t("title")} description={ctx.t("description")}>
      <ui.SettingsSection>
        <form
          class="flex flex-col gap-4 p-4"
          onSubmit={(event) => {
            event.preventDefault()
            props.onSave()
          }}
        >
          <Show when={page().draft}>
            {(draft) => (
              <>
                <div class="grid min-w-0 gap-4 sm:grid-cols-2">
                  <TextField
                    class="min-w-0"
                    label={ctx.t("url")}
                    value={draft().url}
                    inputMode="url"
                    placeholder="https://loginom.example.org"
                    description={
                      administratorAddress()
                        ? ctx.t("administratorAddress")
                        : joins(network.access())
                          ? ctx.t("network.joins")
                          : undefined
                    }
                    disabled={page().readOnly || !!administratorAddress()}
                    validationState={page().fieldErrors.url ? "invalid" : "valid"}
                    error={errorText(page().fieldErrors.url)}
                    onChange={(url) => dispatch({ type: "edit", patch: { url } })}
                  />
                  <TextField
                    class="min-w-0"
                    label={ctx.t("username")}
                    autocomplete="username"
                    value={draft().username}
                    disabled={page().readOnly}
                    validationState={page().fieldErrors.username ? "invalid" : "valid"}
                    error={errorText(page().fieldErrors.username)}
                    onChange={(username) => dispatch({ type: "edit", patch: { username } })}
                  />
                  <TextField
                    class="min-w-0"
                    label={ctx.t("password")}
                    type="password"
                    autocomplete="current-password"
                    value={draft().password}
                    placeholder={!draft().noPassword && page().passwordSaved ? ctx.t("passwordStored") : undefined}
                    disabled={page().readOnly || draft().noPassword}
                    validationState={page().fieldErrors.password ? "invalid" : "valid"}
                    error={errorText(page().fieldErrors.password)}
                    onChange={(password) => dispatch({ type: "edit", patch: { password } })}
                  />
                </div>
                <Checkbox
                  appearance="compact"
                  disabled={page().readOnly}
                  checked={draft().noPassword}
                  onChange={(noPassword) => dispatch({ type: "edit", patch: { noPassword } })}
                >
                  {ctx.t("noPassword")}
                </Checkbox>
              </>
            )}
          </Show>
          <div role="status" class="flex flex-col gap-1 text-12-regular text-text-base">
            <Show when={page().summary}>
              {(kind) => (
                <span class="flex items-center gap-1.5">
                  <span aria-hidden="true" class={tone[kind()]}>
                    <ui.Icon name="status-dot" />
                  </span>
                  <span class="flex min-w-0 flex-wrap gap-x-1">
                    <For each={summary(kind()).filter((text) => text !== undefined)}>{(text) => <span>{text}</span>}</For>
                  </span>
                </span>
              )}
            </Show>
            <Show
              when={page().waitingTasks}
              fallback={<Show when={page().message}>{(message) => <span>{ctx.t(message())}</span>}</Show>}
            >
              {(tasks) => <span>{ctx.plural("waitingTasks", tasks())}</span>}
            </Show>
            <Show when={page().pendingCleanupFailed}>
              <span>{ctx.t("pendingCleanupFailed")}</span>
            </Show>
          </div>
          <Show when={page().issue}>
            {(issue) => (
              <p role="alert" class="text-12-regular text-text-danger-base">
                {ctx.t(issue())}
              </p>
            )}
          </Show>
          <Show when={page().draft || page().retry}>
            <div class="flex flex-wrap gap-2">
              <Show when={page().draft}>
                <Show when={page().checking}>
                  <ui.Button type="button" onClick={() => dispatch({ type: "edit", patch: {} })}>{ctx.t("connection.stop")}</ui.Button>
                </Show>
                <Show when={page().dirty && !page().busy}>
                  <ui.Button type="button" onClick={() => dispatch({ type: "reset" })}>{ctx.t("connection.discard")}</ui.Button>
                </Show>
                <Show when={page().connected && !page().dirty && !page().checking}>
                  <ui.Button
                    type="button"
                    disabled={page().busy}
                    onClick={() => dispatch({ type: "submit", submit: "check", now: Date.now() })}
                  >
                    {ctx.t("check")}
                  </ui.Button>
                </Show>
                <ui.Button type="submit" variant="contrast" disabled={!page().canSave}>
                  {ctx.t(submitLabel())}
                </ui.Button>
              </Show>
              <Show when={page().retry}>
                <ui.Button onClick={() => dispatch({ type: "refresh", now: Date.now(), retryProfile: true })}>
                  {ctx.t("retry")}
                </ui.Button>
              </Show>
              <Show when={page().status?.recoveryToken}>
                <ui.Button type="button" disabled={!page().canRecover} onClick={() => void props.onRecover()}>
                  {ctx.t("finishRecovery")}
                </ui.Button>
              </Show>
              <Show when={props.canCancelContinue()}>
                <ui.Button type="button" onClick={props.onCancelContinue}>{ctx.t("cancelContinue")}</ui.Button>
              </Show>
              <Show when={page().canAcknowledge}>
                <ui.Button type="button" onClick={() => dispatch({ type: "acknowledge" })}>
                  {ctx.t("acknowledgePendingNotice")}
                </ui.Button>
              </Show>
            </div>
          </Show>
        </form>
      </ui.SettingsSection>
    </ui.SettingsLayout>
  )
}
