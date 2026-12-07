import { describe, expect, test } from "bun:test"
import { ClientError } from "@opencode/client"
import {
  createOnboardingState,
  selectOnboardingWaiting,
  transitionOnboarding,
  type OnboardingEffect,
  type OnboardingEvent,
  type OnboardingState,
} from "./machine"

type Tab = { readonly draftID: string }

const tab: Tab = { draftID: "draft" }

const directory = "/Users/me/Documents/OpenCode"

const sidecar = { url: "http://127.0.0.1:4096", pid: 100 }

const error = new Error("timed out")

// Folds events through the machine and keeps the effects of each step.
function replay(events: readonly OnboardingEvent<Tab>[], from: OnboardingState = createOnboardingState(true)) {
  return events.reduce<{ state: OnboardingState; effects: (readonly OnboardingEffect<Tab>[])[] }>(
    (result, event) => {
      const next = transitionOnboarding(result.state, event)

      return { state: next.state, effects: [...result.effects, next.effects] }
    },
    { state: from, effects: [] },
  )
}

// A fresh install on Home: main creates the default project.
const finished: OnboardingEvent<Tab>[] = [
  { type: "tabs.hydrated", shouldTrigger: true },
  { type: "finish.succeeded", directory, sidecar },
]

describe("first-launch onboarding", () => {
  test("adds the default project and opens a draft in it behind the splash", () => {
    const run = replay([
      ...finished,
      { type: "seed.succeeded", revealed: false, canOpenDraft: true, attempt: 0 },
      { type: "draft.succeeded", tab, revealed: false },
    ])

    expect(run.effects).toEqual([
      [{ type: "finish-onboarding", shouldTrigger: true }],
      [{ type: "seed-project", directory, attempt: 0 }],
      [{ type: "open-draft", directory }],
      [{ type: "select-draft", tab }, { type: "notify-settled" }],
    ])
    expect(run.state.status).toBe("done")
  })

  test("seeds the same project after a transport failure once the sidecar moves", () => {
    const replaced = { ...sidecar, pid: 200 }
    const transport = new ClientError("Transport", { cause: new TypeError("Failed to fetch") })

    const run = replay([
      ...finished,
      { type: "seed.failed", error: transport, revealed: false, attempt: 0 },
      { type: "sidecar.changed", data: { ...sidecar }, revealed: false },
      { type: "sidecar.changed", data: replaced, revealed: false },
      { type: "sidecar.changed", data: replaced, revealed: false },
      { type: "seed.succeeded", revealed: false, canOpenDraft: true, attempt: 1 },
    ])

    expect(run.effects.slice(finished.length)).toEqual([
      [{ type: "fail-startup", error: transport, sidecar }],
      [],
      [{ type: "seed-project", directory, attempt: 1 }],
      [],
      [{ type: "open-draft", directory }],
    ])
  })

  test("requires a manual restart after two replacement services fail", () => {
    const first = sidecar
    const second = { ...first, pid: 200 }
    const third = { ...first, pid: 300 }
    const fourth = { ...first, pid: 400 }
    const transport = new ClientError("Transport", { detail: "Failed to fetch" })

    const run = replay([
      ...finished,
      { type: "seed.failed", error: transport, revealed: false, attempt: 0 },
      { type: "sidecar.changed", data: second, revealed: false },
      { type: "seed.failed", error: transport, revealed: false, attempt: 1 },
      { type: "sidecar.changed", data: third, revealed: false },
      { type: "seed.failed", error: transport, revealed: false, attempt: 2 },
      { type: "sidecar.changed", data: fourth, revealed: false },
    ])

    expect(run.effects.slice(finished.length)).toEqual([
      [{ type: "fail-startup", error: transport, sidecar: first }],
      [{ type: "seed-project", directory, attempt: 1 }],
      [{ type: "fail-startup", error: transport, sidecar: second }],
      [{ type: "seed-project", directory, attempt: 2 }],
      [{ type: "fail-startup", error: transport }],
      [],
    ])
  })

  test("prepares the project on the replacement while the old service still has a catalog request pending", () => {
    const replacement = { ...sidecar, pid: 200 }

    const run = replay([
      ...finished,
      { type: "sidecar.changed", data: replacement, revealed: false },
      { type: "seed.failed", error: new ClientError("Transport"), revealed: false, attempt: 0 },
      { type: "seed.succeeded", canOpenDraft: true, revealed: false, attempt: 1 },
    ])

    expect(run.effects.slice(finished.length)).toEqual([
      [{ type: "seed-project", directory, attempt: 1 }],
      [],
      [{ type: "open-draft", directory }],
    ])
  })

  test("settles without a project when the window does not trigger onboarding", () => {
    const run = replay([
      { type: "tabs.hydrated", shouldTrigger: false },
      { type: "finish.succeeded", directory: null, sidecar },
    ])

    expect(run.effects.at(-1)).toEqual([{ type: "notify-settled" }])
    expect(selectOnboardingWaiting(createOnboardingState(false))).toBe(false)
  })

  test.each([
    [
      "the app shows while the project is added",
      [{ type: "seed.succeeded", revealed: true, canOpenDraft: true, attempt: 0 }],
    ],
    [
      "a deep link opens a tab while the project is added",
      [{ type: "seed.succeeded", revealed: false, canOpenDraft: false, attempt: 0 }],
    ],
    [
      "the app shows while the draft opens",
      [
        { type: "seed.succeeded", revealed: false, canOpenDraft: true, attempt: 0 },
        { type: "draft.succeeded", tab, revealed: true },
      ],
    ],
  ] satisfies [string, OnboardingEvent<Tab>[]][])("does not navigate when %s", (_name, events) => {
    // On dev the run opened and selected the draft whenever it finished, taking the user away from what they opened.
    const run = replay([...finished, ...events])

    expect(run.effects.at(-1)).toEqual([{ type: "notify-settled" }])
    expect(run.state.status).toBe("done")
  })

  test.each([
    ["main fails to finish", [{ type: "tabs.hydrated", shouldTrigger: true }], "finish.failed"],
    ["adding the project fails", finished, "seed.failed"],
    [
      "opening the draft fails",
      [...finished, { type: "seed.succeeded", revealed: false, canOpenDraft: true, attempt: 0 }],
      "draft.failed",
    ],
  ] satisfies [string, OnboardingEvent<Tab>[], "finish.failed" | "seed.failed" | "draft.failed"][])(
    "shows the error page before the app shows, and a toast after, when %s",
    (_name, events, type) => {
      const before = replay(events).state

      // On dev a failure after the hydration timeout showed the app replaced the working window with the error page.
      expect(transitionOnboarding(before, { type, error, revealed: false, attempt: 0 }).effects).toEqual([
        { type: "fail-startup", error },
      ])
      expect(transitionOnboarding(before, { type, error, revealed: true, attempt: 0 }).effects).toEqual([
        { type: "show-error-toast", error },
      ])
    },
  )

  test.each([
    ["waiting for tabs", []],
    ["finishing", [{ type: "tabs.hydrated", shouldTrigger: true }]],
    ["adding the project", finished],
    ["opening the draft", [...finished, { type: "seed.succeeded", revealed: false, canOpenDraft: true, attempt: 0 }]],
  ] satisfies [string, OnboardingEvent<Tab>[]][])(
    "ignores every late result once disposed while %s",
    (_name, events) => {
      // On dev the run kept going after the shell unmounted and selected tabs and dispatched into a torn-down owner.
      const disposed = replay([...events, { type: "disposed" }]).state

      const late = replay(
        [
          { type: "tabs.hydrated", shouldTrigger: true },
          { type: "finish.succeeded", directory, sidecar },
          { type: "seed.succeeded", revealed: false, canOpenDraft: true, attempt: 0 },
          { type: "draft.succeeded", tab, revealed: false },
          { type: "seed.failed", error, revealed: false, attempt: 0 },
        ],
        disposed,
      )

      expect(disposed.status).toBe("disposed")
      expect(late.state).toBe(disposed)
      expect(late.effects.flat()).toEqual([])
    },
  )

  test("ignores results for a step it is not in", () => {
    const finishing = replay([{ type: "tabs.hydrated", shouldTrigger: true }]).state

    expect(transitionOnboarding(finishing, { type: "tabs.hydrated", shouldTrigger: false }).state).toBe(finishing)
    expect(transitionOnboarding(finishing, { type: "draft.succeeded", tab, revealed: false }).state).toBe(finishing)
    expect(transitionOnboarding(finishing, { type: "seed.failed", error, revealed: false, attempt: 0 }).state).toBe(
      finishing,
    )
  })
})
