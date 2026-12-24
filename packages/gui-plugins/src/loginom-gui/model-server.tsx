import { modelServerSecretMinLength } from "@loginom-ai-agent/loginom-host/model-server-key"
import { ModelServerRpc } from "@loginom-ai-agent/loginom-host/model-server-rpc"
import { usePlugin } from "@opencode/plugin/gui"
import type { ProviderSetupProps } from "@opencode/plugin/gui/builtin"
import { RadioGroup, RadioItem } from "@opencode/ui/radio"
import { TextField } from "@opencode/ui/text-field"
import { createMemo, createSignal, For, onCleanup, onMount, Show } from "solid-js"
import type definition from "./index"
import { initial, transition, view, type Event, type Failure, type State } from "./model-server-machine"
import { createNetworkAccess, joins } from "./network/access"
import { failureText } from "./network/refusal"

export type ModelServerProps = ProviderSetupProps & {
  /** The connected server the form changes; without it the form connects a new one. */
  readonly provider?: string
  /** The company's server: its address and models come from the administrator, the key from the employee. */
  readonly keyOnly?: boolean
}

export default function ModelServer(props: ModelServerProps) {
  const ctx = usePlugin<typeof definition>()
  const network = createNetworkAccess(async () => ({ client: props.client, location: props.location }))
  const [provider, setProvider] = createSignal(props.provider)
  const [state, setState] = createSignal<State>(initial)
  const fields = createMemo(() => view(state()))
  const dispatch = (event: Event) => setState((current) => transition(current, event))
  const lifetime = new AbortController()
  onCleanup(() => {
    dispatch({ type: "disposed" })
    lifetime.abort()
  })

  onMount(() => {
    void network.refresh()
    const id = props.provider

    if (id) void open(id)
  })

  const reading = () => ({ signal: AbortSignal.any([lifetime.signal, AbortSignal.timeout(12_000)]) })

  const servers = () =>
    props.client.provider
      .list({ location: props.location }, reading())
      .then(({ data }) => data)
      .catch(() => [])

  async function open(id: string) {
    const [found, models] = await Promise.all([
      servers(),
      props.client.model.list({ location: props.location }, reading()).catch(() => undefined),
    ])

    const saved = found.find((item) => item.id === id)?.settings?.baseURL
    const listed = models?.data.filter((model) => model.providerID === id).map((model) => model.modelID) ?? []

    // The catalog can leave a server out, for example before it has its key; the network still names it.
    if (typeof saved !== "string" || !listed.length) await network.refresh()
    const { connections } = network.access()
    const address =
      typeof saved === "string" ? saved : connections?.models.find((model) => model.providerID === id)?.address

    if (lifetime.signal.aborted || !address) return
    const named = connections?.administrator?.models.find((model) => model.address === address)?.ids ?? []

    dispatch({ type: "opened", address, models: listed.length ? listed : named })
  }

  /** A save can fail after the server has moved, when only its old key is left behind. */
  async function moved(from: string, address: string) {
    const found = await servers()
    const at = found.find((item) => item.settings?.baseURL === address.trim().replace(/\/+$/u, ""))

    if (!at || at.id === from || found.some((item) => item.id === from)) return false
    setProvider(at.id)

    return true
  }

  const submit = async (action: "discover" | "save") => {
    // A save without a key removes the saved one, and this form has nothing else to save.
    if (props.keyOnly && !fields().key.trim()) return
    const attempt = Symbol()
    const request = dispatch({ type: "requested", action, attempt })

    if (!("attempt" in request) || request.attempt !== attempt) return

    const input = { address: request.address, key: request.key || undefined }
    const rpc = props.client.rpc(ModelServerRpc)
    const signal = AbortSignal.any([lifetime.signal, AbortSignal.timeout(15_000)])
    const options = { signal, location: props.location }

    try {
      if (request.status === "saving") {
        const replaces = props.keyOnly ? undefined : provider()
        const result = await rpc.save({ ...input, models: request.models, ...(replaces && { replaces }) }, options)

        if (!result.ok && replaces && (await moved(replaces, request.address)))
          return void dispatch({ type: "settled", attempt, issue: "modelServerMoved" })

        if (!result.ok) return await refuse(attempt, result)

        if (!lifetime.signal.aborted && input.key && input.key.trimEnd().length < modelServerSecretMinLength)
          ctx.toast.show({
            icon: "warning",
            title: ctx.t("modelServerTitle"),
            description: ctx.t("modelServerShortKeyWarning"),
          })
        dispatch({ type: "stored", attempt })
        await props.onConnected(result.value.providerID, request.models, request.selected, lifetime.signal)
        dispatch({ type: "settled", attempt })

        return
      }

      const result = await rpc.discover(input, options)

      if (!result.ok) return await refuse(attempt, result)
      dispatch({ type: "discovered", attempt, models: result.value, selected: result.value[0] })
    } catch {
      dispatch({
        type: "settled",
        attempt,
        issue: action === "save" ? "modelServerSaveFailed" : "modelServerDiscoveryFailed",
      })
    }
  }

  const saveLabel = () => {
    if (fields().busy === "save") return "saving"

    if (props.keyOnly) return "modelServerKeySave"

    return props.provider ? "save" : "modelServerConnect"
  }

  /** The network may have closed since the form opened, and the words depend on it; they do not wait for it long. */
  async function refuse(attempt: symbol, failure: Failure) {
    await network.refresh(1_500)
    dispatch({ type: "settled", attempt, issue: failure.issue, allowed: failure.allowed })
  }

  return (
    <form
      class="flex min-h-0 flex-col gap-4 overflow-y-auto px-5 pb-5"
      onSubmit={(event) => {
        event.preventDefault()
        void submit(fields().canSave ? "save" : "discover")
      }}
    >
      <Show when={!props.provider}>
        <p class="text-13-regular text-text-base">{ctx.t("modelServerDescription")}</p>
      </Show>
      <TextField
        label={ctx.t("url")}
        value={fields().address}
        inputMode="url"
        autocomplete="off"
        placeholder={props.provider ? undefined : "http://127.0.0.1:8000/v1"}
        description={
          props.keyOnly
            ? ctx.t("administratorAddress")
            : joins(network.access())
              ? ctx.t("network.joins")
              : undefined
        }
        disabled={!!fields().busy || props.keyOnly}
        onChange={(value) => dispatch({ type: "edited", field: "address", value })}
      />
      <TextField
        label={ctx.t(props.keyOnly ? "modelServerKeyOnly" : "modelServerKey")}
        description={ctx.t(props.provider && !props.keyOnly ? "modelServerKeyKept" : "modelServerKeyHint")}
        type="password"
        autocomplete="off"
        value={fields().key}
        disabled={!!fields().busy}
        onChange={(value) => dispatch({ type: "edited", field: "key", value })}
      />
      <Show when={props.provider && fields().models.length > 0 && fields().selected}>
        <p role="status" class="text-12-regular text-text-base">
          {ctx.t("modelServerFound", { count: String(fields().models.length) })}
        </p>
      </Show>
      <Show when={!props.provider && fields().models.length > 0}>
        <fieldset class="flex min-w-0 flex-col gap-2 text-12-regular text-text-strong">
          <legend>{ctx.t("modelServerSelect")}</legend>
          <RadioGroup
            value={fields().selected}
            onChange={(model) => dispatch({ type: "selected", model })}
            disabled={!!fields().busy}
            aria-label={ctx.t("modelServerSelect")}
          >
            <For each={fields().models}>{(id) => <RadioItem value={id} label={id} />}</For>
          </RadioGroup>
        </fieldset>
      </Show>
      <Show when={fields().issue}>
        {(error) => (
          <p role="alert" class="text-12-regular text-text-danger-base">
            {failureText(ctx, error(), {
              address: fields().address,
              network: network.access().network,
              allowed: fields().allowed,
            })}
          </p>
        )}
      </Show>
      <div class="flex flex-wrap justify-end gap-2">
        <Show when={!props.keyOnly}>
          <ctx.ui.Button
            type="button"
            variant={fields().selected || props.provider ? "neutral" : "contrast"}
            disabled={!fields().address.trim() || !!fields().busy}
            onClick={() => void submit("discover")}
          >
            {ctx.t(fields().busy === "discover" ? "modelServerFinding" : "modelServerFind")}
          </ctx.ui.Button>
        </Show>
        <Show when={fields().selected || props.provider}>
          <ctx.ui.Button
            type="submit"
            variant="contrast"
            disabled={!!fields().busy || !fields().canSave || (props.keyOnly && !fields().key.trim())}
          >
            {ctx.t(saveLabel())}
          </ctx.ui.Button>
        </Show>
      </div>
    </form>
  )
}
