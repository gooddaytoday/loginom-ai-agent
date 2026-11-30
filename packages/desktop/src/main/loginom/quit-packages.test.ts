import { expect, test } from "bun:test"
import { confirmPackageQuit } from "./quit-packages"

const path = "/alice/package.lgp"

const conversation = (modified: boolean | null) => ({
  sessionID: "ses_chat",
  directory: "/project",
  state: { open: true, path, modified, targetId: "original" },
})

test.each([
  { name: "clean", modified: false, decision: "cancel", output: null, allow: true, requests: ["active", "prepareQuit"], dialogs: [] },
  {
    name: "cancel",
    modified: true,
    decision: "cancel",
    output: null,
    allow: false,
    requests: ["active"],
    dialogs: ["unsaved"],
  },
  {
    name: "discard",
    modified: true,
    decision: "discard",
    output: { status: "closed" },
    allow: true,
    requests: ["active", "active", "close", "prepareQuit"],
    dialogs: ["unsaved"],
  },
  {
    name: "unconfirmed Discard",
    modified: true,
    decision: "discard",
    output: { status: "blocked" },
    allow: false,
    requests: ["active", "active", "close"],
    dialogs: ["unsaved", "discardFailed"],
  },
  {
    name: "unknown package can only cancel",
    modified: null,
    decision: "cancel",
    output: null,
    allow: false,
    requests: ["active"],
    dialogs: ["unknown"],
  },
  {
    name: "confirmed Save",
    modified: true,
    decision: "save",
    output: { status: "saved", lastSave: { path, confirmedAt: 101 } },
    allow: true,
    requests: ["active", "save", "prepareQuit"],
    dialogs: ["unsaved"],
  },
  {
    name: "unconfirmed Save",
    modified: true,
    decision: "save",
    output: { status: "saved" },
    allow: false,
    requests: ["active", "save"],
    dialogs: ["unsaved", "saveUnknown"],
  },
  {
    name: "Save was not attempted",
    modified: true,
    decision: "save",
    output: { status: "not_attempted" },
    allow: false,
    requests: ["active", "save"],
    dialogs: ["unsaved", "saveFailed"],
  },
  {
    name: "Save outcome unknown",
    modified: true,
    decision: "save",
    output: { status: "unknown" },
    allow: false,
    requests: ["active", "save"],
    dialogs: ["unsaved", "saveUnknown"],
  },
] as const)("Desktop exit: $name", async (row) => {
  const requests: string[] = []
  const dialogs: string[] = []

  const allow = await confirmPackageQuit({
    rpc: {
      call: async (request) => {
        requests.push(request.method)

        if (request.method === "active") return { output: [conversation(row.modified)] }
        if (request.method === "prepareQuit") return { output: true }

        const target = { sessionID: "ses_chat", path, targetId: "original" }
        expect(request.location).toEqual({ directory: "/project" })
        expect(request.input).toEqual(request.method === "close" ? { ...target, decision: "discard" } : target)

        return { output: row.output }
      },
    },
    ask: async (kind, choices) => {
      dialogs.push(kind)
      expect(choices).toEqual(kind === "unknown" ? ["cancel"] : ["save", "discard", "cancel"])

      return row.decision
    },
    failed: async (decision) => {
      dialogs.push(decision)
    },
  })

  expect(allow).toBe(row.allow)
  expect(requests).toEqual(row.requests)
  expect(dialogs).toEqual(row.dialogs)
})

test.each(["during-dialog", "replacement", "after-close", "after-clean-inventory", "foreign"])(
  "Desktop does not quit when an unapproved package is present: %s",
  async (when) => {
    let inventory = [{ ...conversation(when !== "after-clean-inventory"), ...(when === "foreign" ? { state: null } : {}) }]
    const closed: unknown[] = []
    const attempts: unknown[] = []
    const released: unknown[] = []
    const notices: string[] = []
    const allowed = await confirmPackageQuit({
      rpc: {
        call: async (request) => {
          if (request.method === "active") return { output: inventory }
          if (request.method === "close") {
            closed.push(request.input)
            inventory = [{ ...conversation(true), sessionID: "new_session" }]
            return { output: { status: "closed" } }
          }
          if (request.method === "releaseQuit") {
            released.push(request.input)
            return { output: true }
          }
          expect(request.method).toBe("prepareQuit")
          attempts.push(request.input)
          return { output: false }
        },
      },
      ask: async (kind, choices) => {
        if (when === "foreign") {
          expect(kind).toBe("unknown")
          expect(choices).toEqual(["cancel"])
          return "cancel"
        }
        if (when === "during-dialog") inventory = [...inventory, { ...conversation(true), sessionID: "new_session" }]
        if (when === "replacement") inventory = [{ ...conversation(true), state: { ...conversation(true).state, targetId: "replacement" } }]
        return "discard"
      },
      failed: async (key) => { notices.push(key) },
    })
    expect(allowed).toBe(false)
    expect(closed).toHaveLength(when === "after-close" ? 1 : 0)
    expect(attempts).toHaveLength(when === "after-close" || when === "after-clean-inventory" ? 1 : 0)
    expect(released).toEqual(attempts)
    expect(notices).toEqual(when === "foreign" ? [] : ["changed"])
  },
)
