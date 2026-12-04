import { expect, test } from "bun:test"
import { HubCatalogRpc } from "@loginom-ai-agent/loginom-agent/hub-catalog"
import { scenarioOpenFailure, scenarioView, transitionScenario, type ScenarioReview, type ScenarioState } from "./hub-scenario-machine"

const unexpectedCall = async () => {
  throw Error("The scenario machine does not perform I/O")
}

async function review(supported = true): Promise<ScenarioReview> {
  const parsed = await HubCatalogRpc.methods.previewScenario.output["~standard"].validate({
    ticket: "edb887dd-762b-4ade-ac48-273a64f1022a",
    card: {
      id: "profile-tables",
      version: "1.2.0",
      title: "Profile tables",
      summary: "Profile a table",
      description: "Compare field types",
      publisher: "Loginom",
      requires: { agent: ">=0.5.0", loginom: ">=7.4.2" },
      needs: { internet: false, loginom: true },
      kind: "scenario",
      tier: "loginom",
      size: 2048,
    },
    name: "Profile.lgp",
    readme: "Compare field types",
    compatibility: { version: supported ? "7.4.2" : "7.3.0", supported },
  })

  if (parsed.issues) throw new Error("Invalid scenario fixture")

  return {
    preview: parsed.value,
    connection: {
      identity: { server: "desktop", key: '["https://loginom.test/","user"]', generation: 1 },
      verify: unexpectedCall,
      list: unexpectedCall,
      search: unexpectedCall,
      upload: unexpectedCall,
      previewScenario: unexpectedCall,
      openScenario: unexpectedCall,
    },
  }
}

function loaded(review: ScenarioReview, pending = false) {
  const attempt = Symbol()

  return transitionScenario(transitionScenario({ type: "idle" }, { type: "load", attempt }), {
    type: "loaded", attempt, review, pending,
  })
}

test("a lost upload reply gates retry on a successful, current folder check", async () => {
  const attempt = Symbol()
  const reviewState = loaded(await review())
  let state = transitionScenario(reviewState, { type: "confirmed", confirmed: true })
  state = transitionScenario(state, { type: "open", attempt })
  state = transitionScenario(state, { type: "failed", attempt, reason: scenarioOpenFailure({ type: "uncertain" }) })
  expect(scenarioView(state)).toMatchObject({ canOpen: false, canRetry: false, canCheck: true })
  expect(transitionScenario(state, { type: "load", attempt: Symbol() })).toBe(state)

  const failedCheck = Symbol()
  state = transitionScenario(state, { type: "check", attempt: failedCheck })
  state = transitionScenario(state, { type: "checkFailed", attempt: failedCheck })
  expect(scenarioView(state)).toMatchObject({ canCheck: true, canRetry: false, error: "checkFailed" })

  const check = Symbol()
  state = transitionScenario(state, { type: "check", attempt: check })
  expect(transitionScenario(state, { type: "checked", attempt: failedCheck, occupied: false })).toBe(state)
  expect(scenarioView(transitionScenario(state, { type: "checked", attempt: check, occupied: true })))
    .toMatchObject({ canOpen: false, canRetry: false, error: "occupied" })
  expect(scenarioView(transitionScenario(state, { type: "checked", attempt: check, occupied: false })))
    .toMatchObject({ canOpen: false, canRetry: true, status: "absent" })
})

test("reopening a reviewed destination with a pending write still requires checking", async () => {
  const state = loaded(await review(), true)
  expect(scenarioView(state)).toMatchObject({ canOpen: false, canRetry: false, canCheck: true })
  expect(transitionScenario(state, { type: "confirmed", confirmed: true })).toBe(state)
  expect(transitionScenario(state, { type: "open", attempt: Symbol() })).toBe(state)
})

test("consent does not allow an incompatible version to be copied", async () => {
  const state = transitionScenario(loaded(await review(false)), { type: "confirmed", confirmed: true })
  expect(scenarioView(state).canOpen).toBe(false)
  expect(transitionScenario(state, { type: "open", attempt: Symbol() })).toBe(state)
})

test("an incompatible agent version requires an update", async () => {
  const attempt = Symbol()
  const confirmed = transitionScenario(loaded(await review()), { type: "confirmed", confirmed: true })
  const opening = transitionScenario(confirmed, { type: "open", attempt })

  const rejected = transitionScenario(opening, {
    type: "failed",
    attempt,
    reason: scenarioOpenFailure({ type: "incompatible", data: "agent" }),
  })

  expect(scenarioView(rejected)).toMatchObject({ error: "agentIncompatible", canRetry: false, canCheck: false })
  expect(transitionScenario(rejected, { type: "load", attempt: Symbol() })).toBe(rejected)
  expect(scenarioOpenFailure({ type: "incompatible" })).toBe("preview")
})

test("a definite refusal can return to preview and disposal ignores outstanding requests", async () => {
  const attempt = Symbol()
  const confirmed = transitionScenario(loaded(await review()), { type: "confirmed", confirmed: true })
  const opening = transitionScenario(confirmed, { type: "open", attempt })
  const rejected = transitionScenario(opening, { type: "failed", attempt, reason: scenarioOpenFailure({ type: "name_taken" }) })
  expect(scenarioView(rejected)).toMatchObject({ canRetry: true, canCheck: false, error: "nameTaken" })
  const disposed = transitionScenario(opening, { type: "dispose" })
  expect(transitionScenario(disposed, { type: "failed", attempt, reason: "uncertain" })).toBe(disposed)
  const loading: ScenarioState = { type: "loading", attempt }
  const failure = transitionScenario(loading, { type: "failed", attempt, reason: "connection" })
  expect(scenarioView(failure)).toMatchObject({ error: "connection", canRetry: true })
})
