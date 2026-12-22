import { expect, test } from "bun:test"
import type { SessionInfo } from "@opencode/client/promise"
import type { ServerCtx } from "@/runtime/server/runtime"
import { finishedUnseen, hiddenConversation, hiddenWorkspace } from "./navigation"

const home = "/data/analyst"
const registered = [
  { id: "home", canonical: home },
  { id: "sales", canonical: "/work/sales" },
]

// The server registered the home folder as an ordinary, visible project.
const ctx = {
  sync: { data: { path: { home } } },
  data: {
    location: { info: () => undefined },
    project: {
      get: (id: string) => registered.find((project) => project.id === id),
      list: () => registered,
    },
  },
} as unknown as ServerCtx

test("a new conversation never starts in the home folder", () => {
  expect(hiddenWorkspace(ctx, home)).toBe(true)
  expect(hiddenWorkspace(ctx, `${home}/`, "home")).toBe(true)
  expect(hiddenWorkspace(ctx, "/work/sales")).toBe(false)
})

test("conversations of the home folder stay in the conversation list, outside projects", () => {
  expect(hiddenConversation(ctx, { projectID: "home", location: { directory: home } })).toBe(true)
  expect(hiddenConversation(ctx, { projectID: "not-synced", location: { directory: home } })).toBe(true)
  expect(hiddenConversation(ctx, { projectID: "sales", location: { directory: "/work/sales" } })).toBe(false)
})

test("a conversation that finished out of sight is marked until it is opened", () => {
  const finished = (unread: boolean, outcome: "success" | "failed", active: boolean) =>
    finishedUnseen(
      {
        data: { session: { get: () => ({ outcome }) } },
        notification: { session: { unread: () => unread } },
      } as unknown as ServerCtx,
      { id: "ses", outcome } as SessionInfo,
      { status: unread ? "unread" : "idle", active },
    )

  expect(finished(true, "success", false)).toBe(true)
  expect(finished(true, "failed", false)).toBe(false)
  expect(finished(true, "success", true)).toBe(false)
  expect(finished(false, "success", false)).toBe(false)
})
