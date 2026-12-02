import { beforeAll, beforeEach, expect, mock, test } from "bun:test"
import { createRoot, createSignal, type Accessor } from "solid-js"
import type { SessionInboxInfo } from "@opencode/client/promise"
import { createMemoryComposerState } from "@/composer/state"

// The queue's model-limit gate around the real queue machine. The fakes stand in for the server's inbox and for the
// toast, so a test sees each steer request the queue sends and each toast it shows.
const items = [
  { id: "inb_1", sessionID: "ses_1", time: { created: 1 }, type: "user", delivery: "queue", payload: { text: "one" } },
  { id: "inb_2", sessionID: "ses_1", time: { created: 2 }, type: "user", delivery: "queue", payload: { text: "two" } },
] satisfies SessionInboxInfo[]

const steers: { inboxID: string; settle: () => void }[] = []

const toasts: string[] = []

let createSessionQueue: (typeof import("@/session/composer/queue"))["createSessionQueue"]

beforeAll(async () => {
  // Spreading the real modules keeps every export the queue's other imports reach.
  const real = {
    current: await import("@/runtime/server/current"),
    client: await import("@/runtime/server/client"),
    location: await import("@/workspaces/location"),
    language: await import("@/runtime/i18n/language"),
    toast: await import("@/shell/notifications/toast"),
  }

  mock.module("@/runtime/server/current", () => ({
    ...real.current,
    useData: () => ({ session: { pending: { list: () => items }, get: () => undefined } }),
  }))
  mock.module("@/runtime/server/client", () => ({
    ...real.client,
    useServerSDK: () => ({
      event: { listen: () => () => undefined },
      api: {
        session: {
          inbox: {
            update: (input: { inboxID: string }) =>
              new Promise<void>((resolve) => steers.push({ inboxID: input.inboxID, settle: resolve })),
          },
        },
      },
    }),
  }))
  mock.module("@/workspaces/location", () => ({
    ...real.location,
    useWorkspaceLocation: () => () => ({ directory: "/repo" }),
  }))
  mock.module("@/runtime/i18n/language", () => ({ ...real.language, useLanguage: () => ({ t: (key: string) => key }) }))
  mock.module("@/shell/notifications/toast", () => ({
    ...real.toast,
    showToast: (input: { title: string }) => void toasts.push(input.title),
  }))

  createSessionQueue = (await import("@/session/composer/queue")).createSessionQueue
})

beforeEach(() => {
  steers.length = 0
  toasts.length = 0
})

const open = (modelLimited: Accessor<boolean>) =>
  createRoot((dispose) => ({
    queue: createSessionQueue({
      sessionID: "ses_1",
      draft: createMemoryComposerState().capture(),
      working: () => true,
      behavior: () => "steer",
      modelLimited,
      restoreFocus: () => undefined,
      background: () => undefined,
    }),
    dispose,
  }))

const rowIDs = (view: ReturnType<typeof open>) => view.queue.rows().map((row) => row.id)

test("the model's limit keeps a queued prompt from steering until it clears", () => {
  const [limited, setLimited] = createSignal(true)
  const view = open(limited)

  view.queue.steer("inb_2")
  view.queue.steerFirst()

  expect(steers).toEqual([])
  expect(rowIDs(view)).toEqual(["inb_1", "inb_2"])
  expect(view.queue.busy()).toBe(false)
  expect(toasts).toEqual([])

  setLimited(false)
  view.queue.steer("inb_2")

  expect(steers.map((steer) => steer.inboxID)).toEqual(["inb_2"])
  view.dispose()
})

test("a steer waiting while the model's limit starts returns its row without a request or a toast", async () => {
  const [limited, setLimited] = createSignal(false)
  const view = open(limited)

  view.queue.steer("inb_1")
  view.queue.steer("inb_2")

  // The second steer waits behind the first, and both rows hide at once.
  expect(steers.map((steer) => steer.inboxID)).toEqual(["inb_1"])
  expect(rowIDs(view)).toEqual([])

  setLimited(true)
  steers[0]?.settle()
  await new Promise((resolve) => setTimeout(resolve))

  expect(steers.map((steer) => steer.inboxID)).toEqual(["inb_1"])
  expect(rowIDs(view)).toEqual(["inb_2"])
  expect(view.queue.busy()).toBe(false)
  expect(toasts).toEqual([])
  view.dispose()
})
