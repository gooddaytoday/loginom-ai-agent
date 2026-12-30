import type { Issue } from "@loginom-ai-agent/loginom-host/model-server-rpc"
import type { NetworkConnections } from "@loginom-ai-agent/loginom-host/network-connections-rpc"
import { cloudModels } from "@loginom-ai-agent/product/cloud-models"
import { isLoopback } from "@loginom-ai-agent/product/network-address"
import { isModelName, origins, serverAddress } from "@loginom-ai-agent/product/server-address"
import type { NetworkLockInput, NetworkLockResult } from "../contract"

// «Настройка для всех на этом компьютере»: the draft an administrator edits and the one answer of the system's password
// window. Pure: the component asks the service and the writer, and reports what they said.

export type CloudID = keyof typeof cloudModels

type Row = { readonly key: number; readonly address: string }

type Search =
  | { readonly attempt: symbol }
  | { readonly count: number }
  | { readonly issue: typeof Issue.Type }

type Model = Row & {
  /** The names as the person sees them. */
  readonly names: string
  /** The same names as the server gave them, until the person edits the text: a name may hold a comma. */
  readonly ids?: readonly string[]
  readonly search?: Search
}

export type Action = "apply" | "export" | "release"

export type Missing = "loginom" | "model"

type Phase =
  | { readonly type: "editing"; readonly checked?: true; readonly failed?: Action; readonly exported?: true }
  | { readonly type: "incomplete"; readonly action: Action; readonly missing: readonly Missing[] }
  | { readonly type: "writing"; readonly action: Action }
  | { readonly type: "manual"; readonly file: string; readonly text: string }
  | { readonly type: "closed" }

export type State = {
  readonly loginom: string
  readonly models: readonly Model[]
  readonly extras: readonly Row[]
  readonly clouds: readonly CloudID[]
  /** The key of the next added row. */
  readonly next: number
  readonly phase: Phase
}

export type Event =
  | { type: "loginom"; value: string }
  | { type: "edited"; field: "address" | "names"; key: number; value: string }
  | { type: "extra"; key: number; value: string }
  | { type: "added"; kind: "model" | "extra" }
  | { type: "removed"; key: number }
  | { type: "cloudAdded" | "cloudRemoved"; cloud: CloudID }
  | { type: "catalog"; address: string; ids: readonly string[] }
  | { type: "searching"; key: number; attempt: symbol }
  | { type: "found"; key: number; attempt: symbol; ids: readonly string[] }
  | { type: "unfound"; key: number; attempt: symbol; issue: typeof Issue.Type }
  | { type: "submitted"; action: Action }
  | { type: "settled"; result: NetworkLockResult }
  | { type: "returned" }

export const cloudIDs = Object.keys(cloudModels).filter((id): id is CloudID => id in cloudModels)

export const cloudAddresses = (cloud: CloudID): readonly string[] => [
  ...cloudModels[cloud].addresses,
  ...cloudModels[cloud].signIn,
]

const named = (ids: readonly string[]) => ({ names: ids.join(", "), ids })

export function initial(connections: NetworkConnections): State {
  const { administrator } = connections
  const allowed = administrator?.allowed ?? []

  const clouds = cloudIDs.filter((cloud) =>
    administrator
      ? cloudAddresses(cloud).every((address) => allowed.includes(address))
      : connections.models.some((model) => model.providerID === cloud && !model.address),
  )

  const servers = administrator
    ? administrator.models.map((model) => ({ address: model.address, ...named(model.ids) }))
    : // A program of this computer is not there on the others, and here it is open anyway.
      connections.models.flatMap((model) => (model.address && !model.local ? [{ address: model.address, names: "" }] : []))

  const ofClouds = new Set(clouds.flatMap(cloudAddresses))
  const models = servers.length || clouds.length ? servers : [{ address: "", names: "" }]
  const extras = allowed.filter((address) => !ofClouds.has(address))

  return {
    loginom: (administrator ? administrator.loginom : connections.loginom?.address) ?? "",
    models: models.map((model, key) => ({ key, ...model })),
    extras: extras.map((address, index) => ({ key: models.length + index, address })),
    clouds,
    next: models.length + extras.length,
    phase: { type: "editing" },
  }
}

const idsOf = (model: Model) => {
  const ids = model.ids ?? model.names.split(/[,\n]/)

  return [...new Set(ids.map((id) => id.trim()).filter(Boolean))]
}

const isEmpty = (model: Model) => !model.address.trim() && !model.names.trim()

const addressOf = (value: string) => serverAddress(value.trim())

export type Fault = "address" | "names"

type RowFault = readonly [key: number, fault: Fault]

/** The wrong fields: «loginom» or the key of a row. An empty field is not there. */
export function problems(state: State): Readonly<Record<string, Fault>> {
  const models = state.models.flatMap((model): RowFault[] => {
    if (isEmpty(model)) return []

    if (!addressOf(model.address)) return [[model.key, "address"]]
    const ids = idsOf(model)

    return ids.length && ids.every(isModelName) ? [] : [[model.key, "names"]]
  })

  const extras = state.extras.flatMap((extra): RowFault[] =>
    !extra.address.trim() || addressOf(extra.address) ? [] : [[extra.key, "address"]],
  )

  return {
    ...(state.loginom.trim() && !addressOf(state.loginom) ? { loginom: "address" } : {}),
    ...Object.fromEntries([...models, ...extras]),
  }
}

const serversOf = (state: State) => ({
  loginom: addressOf(state.loginom)?.href,
  models: state.models.flatMap((model) => {
    const address = addressOf(model.address)?.href.replace(/\/+$/, "")

    return address ? [{ address, ids: idsOf(model) }] : []
  }),
  extras: state.extras.flatMap((extra) => addressOf(extra.address)?.origin ?? []),
})

/** What the writer gets; `undefined` while a field is wrong. */
export function request(state: State) {
  if (Object.keys(problems(state)).length) return undefined
  const { loginom, models, extras } = serversOf(state)

  return {
    mode: "closed",
    ...(loginom && { loginom }),
    models,
    allowed: [...new Set([...extras, ...state.clouds.flatMap(cloudAddresses)])],
  } satisfies NetworkLockInput
}

/** What the agent cannot work without. */
export function missing(state: State): readonly Missing[] {
  return [
    ...(state.loginom.trim() ? [] : ["loginom" as const]),
    ...(state.clouds.length || state.models.some((model) => !isEmpty(model)) ? [] : ["model" as const]),
  ]
}

/** «Будет разрешено только это», from the sound fields; this computer is always open and named apart. */
export function preview(state: State) {
  const { loginom, models, extras } = serversOf(state)

  return {
    servers: origins({ loginom, models, allowed: extras }).filter((address) => !isLoopback(new URL(address))),
    clouds: state.clouds,
  }
}

export function transition(state: State, event: Event): State {
  const { phase } = state

  if (phase.type === "closed") return state

  if (event.type === "settled") {
    if (phase.type !== "writing") return state
    const { result } = event

    if (result.status === "manual") return { ...state, phase: { type: "manual", file: result.file, text: result.text } }

    if (result.status === "done")
      return { ...state, phase: phase.action === "export" ? { type: "editing", exported: true } : { type: "closed" } }

    return {
      ...state,
      phase: { type: "editing", ...(result.status === "failed" && { failed: phase.action }) },
    }
  }

  // The system asks for the password about the fields as they are.
  if (phase.type === "writing") return state

  if (event.type === "returned") return { ...state, phase: { type: "editing" } }

  if (phase.type === "manual") return state

  if (event.type === "submitted") {
    const { action } = event

    if (action === "release") return { ...state, phase: { type: "writing", action } }

    if (!request(state)) return { ...state, phase: { type: "editing", checked: true } }
    const absent = missing(state)

    if (absent.length && !(phase.type === "incomplete" && phase.action === action))
      return { ...state, phase: { type: "incomplete", action, missing: absent } }

    return { ...state, phase: { type: "writing", action } }
  }

  const model = (key: number, change: (model: Model) => Model) => ({
    ...state,
    models: state.models.map((item) => (item.key === key ? change(item) : item)),
  })

  const searched = (key: number, attempt: symbol) =>
    state.models.some((item) => item.key === key && item.search && "attempt" in item.search && item.search.attempt === attempt)

  // An answer about a server that has been edited or removed since.
  if ((event.type === "found" || event.type === "unfound") && !searched(event.key, event.attempt)) return state

  // An edit answers the question and the faults it was asked about.
  const edited: { phase: Phase } = {
    phase: phase.type === "editing" && phase.checked ? { type: "editing", checked: true } : { type: "editing" },
  }

  switch (event.type) {
    case "loginom":
      return { ...state, ...edited, loginom: event.value }
    case "edited":
      return {
        ...model(event.key, ({ search: _, ids, ...rest }) =>
          event.field === "address" ? { ...rest, ids, address: event.value } : { ...rest, names: event.value },
        ),
        ...edited,
      }
    case "extra":
      return {
        ...state,
        ...edited,
        extras: state.extras.map((extra) => (extra.key === event.key ? { ...extra, address: event.value } : extra)),
      }
    case "added":
      return {
        ...state,
        ...edited,
        next: state.next + 1,
        ...(event.kind === "model"
          ? { models: [...state.models, { key: state.next, address: "", names: "" }] }
          : { extras: [...state.extras, { key: state.next, address: "" }] }),
      }
    case "removed":
      return {
        ...state,
        ...edited,
        models: state.models.filter((item) => item.key !== event.key),
        extras: state.extras.filter((item) => item.key !== event.key),
      }
    case "cloudAdded":
      return { ...state, ...edited, clouds: [...state.clouds.filter((cloud) => cloud !== event.cloud), event.cloud] }
    case "cloudRemoved":
      return { ...state, ...edited, clouds: state.clouds.filter((cloud) => cloud !== event.cloud) }
    // The service's own list of an already connected server. Names a person typed stay.
    case "catalog":
      return {
        ...state,
        models: state.models.map((item) =>
          item.address === event.address && !item.names ? { ...item, ...named(event.ids) } : item,
        ),
      }
    case "searching":
      return model(event.key, (item) => ({ ...item, search: { attempt: event.attempt } }))
    case "found":
      return {
        ...model(event.key, (item) => ({ ...item, ...named(event.ids), search: { count: event.ids.length } })),
        ...edited,
      }
    case "unfound":
      return model(event.key, (item) => ({ ...item, search: { issue: event.issue } }))
  }
}
