import { expect, test } from "bun:test"
import type { NetworkConnections } from "@loginom-ai-agent/loginom-host/network-connections-rpc"
import { cloudAddresses, initial, missing, preview, problems, request, transition, type Event, type State } from "./administrator-machine"

const openai = ["https://api.openai.com", "https://chatgpt.com", "https://auth.openai.com"]

const employee: NetworkConnections = {
  loginom: { address: "https://app.loginom.ai/app/", stand: true, contour: "leaves", administrator: false, signedIn: true },
  models: [
    { providerID: "openai", name: "OpenAI", local: false, contour: "leaves", administrator: false },
    { providerID: "own", name: "model.example", address: "http://model.example:8000/v1", local: false, contour: "stays", administrator: false },
    // Other computers do not have the program that runs here.
    { providerID: "local", name: "LM Studio", address: "http://127.0.0.1:1234/v1", local: true, contour: "stays", administrator: false },
    // Their addresses are unknown here, so the window cannot offer them.
    { providerID: "openrouter", name: "OpenRouter", local: false, contour: "leaves", administrator: false },
    { providerID: "opencode", name: "OpenCode Zen", local: false, contour: "leaves", administrator: false },
  ],
}

const administrator: NetworkConnections = {
  ...employee,
  administrator: {
    loginom: "https://loginom.example/app/",
    models: [{ address: "http://model.example:8000/v1", ids: ["qwen3-32b", "a, b"] }],
    allowed: ["https://more.example", ...openai],
  },
}

const run = (state: State, ...events: Event[]) => events.reduce(transition, state)

const firstModel = (state: State) => state.models[0]?.key ?? -1

test("the window starts with what the employee uses, a cloud by its name", () => {
  const state = run(initial(employee), {
    type: "catalog",
    address: "http://model.example:8000/v1",
    ids: ["qwen3-32b"],
  })
  expect(request(state)).toEqual({
    mode: "closed",
    loginom: "https://app.loginom.ai/app/",
    models: [{ address: "http://model.example:8000/v1", ids: ["qwen3-32b"] }],
    allowed: openai,
  })
  expect(state.clouds).toEqual(["openai"])
})

test("the administrator's own setting comes back whole", () => {
  expect(request(initial(administrator))).toEqual({
    mode: "closed",
    loginom: "https://loginom.example/app/",
    models: [{ address: "http://model.example:8000/v1", ids: ["qwen3-32b", "a, b"] }],
    allowed: ["https://more.example", ...openai],
  })
  expect(initial(administrator).clouds).toEqual(["openai"])
})

test("a part of a cloud's addresses stays a list of addresses", () => {
  const state = initial({ models: [], administrator: { models: [], allowed: ["https://chatgpt.com"] } })
  expect(state.clouds).toEqual([])
  expect(state.extras.map((extra) => extra.address)).toEqual(["https://chatgpt.com"])
})

test("nothing connected leaves one empty model to fill in", () => {
  const state = initial({ models: [] })
  expect(state.models).toMatchObject([{ address: "", names: "" }])
  expect(missing(state)).toEqual(["loginom", "model"])
  expect(problems(state)).toEqual({})
})

test("names typed by hand replace the known ones; an edited address forgets nothing the person typed", () => {
  const key = firstModel(initial(administrator))
  const state = run(
    initial(administrator),
    { type: "edited", field: "address", key, value: " http://new.example:9000/v1/ " },
    { type: "edited", field: "names", key, value: "llama, , mistral" },
  )
  expect(request(state)?.models).toEqual([{ address: "http://new.example:9000/v1", ids: ["llama", "mistral"] }])
})

test("the catalog never overwrites names a person typed", () => {
  const key = firstModel(run(initial(employee)))
  const state = run(
    initial(employee),
    { type: "edited", field: "names", key, value: "mine" },
    { type: "catalog", address: "http://model.example:8000/v1", ids: ["qwen3-32b"] },
  )
  expect(state.models[0]?.names).toBe("mine")
})

test("a wrong field names its fault, and an empty one is not there", () => {
  const start = run(initial({ models: [] }), { type: "added", kind: "model" }, { type: "added", kind: "extra" })
  const [first, second] = start.models
  const extra = start.extras[0]

  if (!first || !second || !extra) throw new Error("Missing rows")

  const state = run(
    start,
    { type: "loginom", value: "loginom.example" },
    { type: "edited", field: "address", key: first.key, value: "http://model.example/v1" },
    { type: "edited", field: "names", key: second.key, value: "m" },
    { type: "extra", key: extra.key, value: "https://*.example" },
  )

  expect(problems(state)).toEqual({ loginom: "address", [first.key]: "names", [second.key]: "address", [extra.key]: "address" })
  expect(request(state)).toBeUndefined()
  expect(run(state, { type: "submitted", action: "apply" }).phase).toEqual({ type: "editing", checked: true })
})

test("an extra address counts by its server, whatever path was pasted", () => {
  const start = run(initial(administrator), { type: "added", kind: "extra" })
  const key = start.extras.at(-1)?.key ?? -1
  const state = run(start, { type: "extra", key, value: "https://docs.example/page" })
  expect(request(state)?.allowed).toEqual(["https://more.example", "https://docs.example", ...openai])
})

test("the preview lists each server once, clouds by name, and never this computer", () => {
  const start = run(initial(administrator), { type: "added", kind: "model" })
  const key = start.models.at(-1)?.key ?? -1
  const state = run(start, { type: "edited", field: "address", key, value: "http://127.0.0.1:1234/v1" })
  expect(preview(state)).toEqual({
    servers: ["https://loginom.example", "http://model.example:8000", "https://more.example"],
    clouds: ["openai"],
  })
  expect(cloudAddresses("openai")).toEqual(openai)
})

test("a setting without Loginom or a model asks first, and only a repeated answer writes it", () => {
  const start = run(initial(administrator), { type: "loginom", value: " " })
  const asked = run(start, { type: "submitted", action: "apply" })
  expect(asked.phase).toEqual({ type: "incomplete", action: "apply", missing: ["loginom"] })
  expect(run(asked, { type: "returned" }).phase).toEqual({ type: "editing" })
  expect(run(asked, { type: "submitted", action: "apply" }).phase).toEqual({ type: "writing", action: "apply" })
  // The question was about another setting.
  expect(run(asked, { type: "submitted", action: "export" }).phase).toMatchObject({ type: "incomplete", action: "export" })
  expect(run(asked, { type: "loginom", value: "https://loginom.example/app/" }).phase).toEqual({ type: "editing" })
})

test("a cloud alone is a model", () => {
  const state = run(initial(administrator), { type: "removed", key: firstModel(initial(administrator)) })
  expect(missing(state)).toEqual([])
  expect(missing(run(state, { type: "cloudRemoved", cloud: "openai" }))).toEqual(["model"])
})

test("each answer of the writer: done closes, a refusal keeps the fields, by hand shows the text", () => {
  const edited = run(initial(administrator), { type: "loginom", value: "https://other.example/app/" })
  const writing = run(edited, { type: "submitted", action: "apply" })
  // Nothing changes under an open password window.
  expect(run(writing, { type: "loginom", value: "" }, { type: "submitted", action: "export" })).toBe(writing)
  expect(run(writing, { type: "settled", result: { status: "done" } }).phase).toEqual({ type: "closed" })
  const refused = run(writing, { type: "settled", result: { status: "cancelled" } })
  expect(refused).toEqual({ ...edited, phase: { type: "editing" } })
  expect(run(writing, { type: "settled", result: { status: "failed" } }).phase).toEqual({ type: "editing", failed: "apply" })
  const manual = run(writing, { type: "settled", result: { status: "manual", file: "/etc/policy.json", text: "{}" } })
  expect(manual.phase).toEqual({ type: "manual", file: "/etc/policy.json", text: "{}" })
  expect(run(manual, { type: "returned" })).toEqual({ ...edited, phase: { type: "editing" } })
})

test("a saved copy keeps the window open; giving the choice back needs no fields", () => {
  const start = run(initial(administrator), { type: "loginom", value: "x" })
  const releasing = run(start, { type: "submitted", action: "release" })
  expect(releasing.phase).toEqual({ type: "writing", action: "release" })
  expect(run(releasing, { type: "settled", result: { status: "done" } }).phase).toEqual({ type: "closed" })
  const copying = run(initial(administrator), { type: "submitted", action: "export" })
  expect(run(copying, { type: "settled", result: { status: "done" } }).phase).toEqual({ type: "editing", exported: true })
})

test("found models fill the field of their own server, a late answer changes nothing", () => {
  const start = initial(employee)
  const key = firstModel(start)
  const attempt = Symbol()
  const searching = run(start, { type: "searching", key, attempt })
  expect(searching.models[0]?.search).toEqual({ attempt })
  const found = run(searching, { type: "found", key, attempt, ids: ["qwen3-32b", "llama"] })
  expect(found.models[0]).toMatchObject({ names: "qwen3-32b, llama", ids: ["qwen3-32b", "llama"], search: { count: 2 } })
  const moved = run(searching, { type: "edited", field: "address", key, value: "http://other.example/v1" })
  expect(run(moved, { type: "found", key, attempt, ids: ["late"] })).toBe(moved)
  expect(run(searching, { type: "unfound", key, attempt, issue: "modelServerDiscoveryFailed" }).models[0]?.search).toEqual({
    issue: "modelServerDiscoveryFailed",
  })
})
