import { expect, test } from "bun:test"
import { confirmPackageQuit } from "./quit-packages"

const path = "/alice/package.lgp"

const conversation = (modified: boolean | null) => ({
  sessionID: "ses_chat",
  directory: "/project",
  workspaceID: null,
  title: "Test conversation",
  state: { open: true, path, modified, targetId: "original" },
})

test("Desktop quits without a dialog when package inventory becomes available with no packages", async () => {
  let initializing = true
  const allowed = await confirmPackageQuit({
    rpc: {
      call: async ({ method }) => {
        if (method === "prepareQuit") return { output: true }
        expect(method).toBe("active")
        if (!initializing) return { output: [] }
        initializing = false
        throw Object.assign(new Error("RPC is unavailable"), { type: "rpc.unavailable" })
      },
    },
    ask: async () => { throw Error("Unexpected quit dialog") },
    failed: async (key) => { throw Error(key) },
  })

  expect(allowed).toBe(true)
})

test.each(["quitUnchecked", "cancel"] as const)("Desktop honors %s when package inventory fails", async (decision) => {
  const allowed = await confirmPackageQuit({
    rpc: {
      call: async ({ method }) => {
        expect(method).toBe("active")
        throw Error("Inventory failed")
      },
    },
    ask: async (prompt, choices) => {
      expect(prompt).toEqual({ kind: "unknown" })
      expect(choices).toEqual(["quitUnchecked", "cancel"])
      return decision
    },
    failed: async (key) => { throw Error(key) },
  })

  expect(allowed).toBe(decision === "quitUnchecked")
})

test("a state somebody else is reading at that moment is asked for again, not called unknown", async () => {
  // The first answers come back at once without a state, as while the window of Loginom is being read.
  const replies = [{ ...conversation(null), state: null }, conversation(null), conversation(true)]
  const prompts: unknown[] = []
  const allowed = await confirmPackageQuit({
    rpc: {
      call: async ({ method }) => {
        expect(method).toBe("active")
        return { output: [replies.length > 1 ? replies.shift() : replies[0]] }
      },
    },
    ask: async (prompt) => {
      prompts.push(prompt)
      return "cancel"
    },
    failed: async (key) => { throw Error(key) },
  })
  expect(allowed).toBe(false)
  expect(prompts).toEqual([{ kind: "unsaved", name: "package.lgp", conversation: "Test conversation" }])
})

test.each([
  { name: "cancel", choice: "cancel", newPackage: false, allowed: false },
  { name: "discard and quit unchecked", choice: "discard", newPackage: false, allowed: true },
  { name: "a new package after confirmation", choice: "discard", newPackage: true, allowed: false },
] as const)("incomplete inventory protects known unsaved packages: $name", async (row) => {
  const prompts: string[] = []
  const inventory = [
    { ...conversation(true), sessionID: "ses_other", state: null },
    conversation(true),
  ]
  const closed: unknown[] = []
  const notices: string[] = []
  const allowed = await confirmPackageQuit({
    rpc: {
      call: async ({ method, input }) => {
        if (method === "active") return { output: inventory }
        if (method === "prepareQuit") return { output: true }
        expect(method).toBe("close")
        closed.push(input)
        return { output: { status: "closed" } }
      },
    },
    ask: async ({ kind }, choices) => {
      prompts.push(kind)
      if (kind === "unsaved") {
        expect(choices).toEqual(["save", "discard", "cancel"])
        return row.choice
      }
      expect(choices).toEqual(["quitUnchecked", "cancel"])
      if (row.newPackage) inventory.push({ ...conversation(true), sessionID: "ses_new" })
      return "quitUnchecked"
    },
    failed: async (key) => { notices.push(key) },
  })

  expect(allowed).toBe(row.allowed)
  expect(prompts).toEqual(row.choice === "cancel" ? ["unsaved"] : ["unsaved", "unknown"])
  expect(closed).toEqual(row.allowed ? [{ sessionID: "ses_chat", path, targetId: "original", decision: "discard" }] : [])
  expect(notices).toEqual(row.newPackage ? ["changed"] : [])
})

test.each([true, false])("partial inventory checks whether A was edited again while B saves: %s", async (editedAgain) => {
  const a = conversation(true)
  const b = { ...conversation(true), sessionID: "ses_b", state: { ...a.state, path: "/alice/b.lgp" } }
  const c = { ...conversation(null), sessionID: "ses_c", state: null }
  const saved: unknown[] = []
  const notices: string[] = []
  const preparations: unknown[] = []
  const allowed = await confirmPackageQuit({
    rpc: {
      call: async ({ method, input }) => {
        switch (method) {
          case "active":
            return { output: [a, b, c] }
          case "save": {
            const target = saved.length ? b : a
            expect(input).toMatchObject({ sessionID: target.sessionID })
            if (target === b) a.state.modified = editedAgain
            target.state.modified = false
            saved.push(target.sessionID)
            return { output: { status: "saved", lastSave: { path: target.state.path, confirmedAt: 101 } } }
          }
          case "prepareQuit":
            preparations.push(input)
            return { output: !a.state.modified && !b.state.modified }
          case "releaseQuit":
            return { output: true }
          default:
            throw Error(method)
        }
      },
    },
    ask: async ({ kind }) => kind === "unsaved" ? "save" : "quitUnchecked",
    failed: async (key) => { notices.push(key) },
  })

  expect(saved).toEqual([a.sessionID, b.sessionID])
  expect(a.state.modified).toBe(editedAgain)
  expect(allowed).toBe(!editedAgain)
  expect(preparations).toEqual([{ attempt: expect.any(String), uncheckedSessions: [c.sessionID] }])
  expect(notices).toEqual(editedAgain ? ["changed"] : [])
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
    name: "cancel for an unknown package",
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
        // An unknown state is read again for a moment.
        if (request.method !== "active" || requests.at(-1) !== "active") requests.push(request.method)

        if (request.method === "active") return { output: [conversation(row.modified)] }
        if (request.method === "prepareQuit") return { output: true }

        const target = { sessionID: "ses_chat", path, targetId: "original" }
        expect(request.location).toEqual({ directory: "/project" })
        expect(request.input).toEqual(request.method === "close" ? { ...target, decision: "discard" } : target)

        return { output: row.output }
      },
    },
    ask: async ({ kind }, choices) => {
      dialogs.push(kind)
      expect(choices).toEqual(kind === "unknown" ? ["quitUnchecked", "cancel"] : ["save", "discard", "cancel"])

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
      ask: async ({ kind }, choices) => {
        if (when === "foreign") {
          expect(kind).toBe("unknown")
          expect(choices).toEqual(["quitUnchecked", "cancel"])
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

test.each(["discard", "cancel"] as const)("Desktop asks about each package by name, second choice: %s", async (second) => {
  const otherPath = "C:\\packages\\other.lgp"
  const inventory = [
    { ...conversation(true), workspaceID: "wrk_first" },
    {
      ...conversation(true),
      workspaceID: "wrk_second",
      sessionID: "ses_other",
      title: "Other conversation",
      state: { open: true, path: otherPath, modified: true, targetId: "other-instance" },
    },
  ]
  const prompts: unknown[] = []
  const actions: unknown[] = []
  const allowed = await confirmPackageQuit({
    rpc: {
      call: async ({ method, location, input }) => {
        if (method === "active") return { output: inventory }
        actions.push({ method, location, ...(method !== "prepareQuit" && { input }) })
        if (method === "save") return { output: { status: "saved", lastSave: { path, confirmedAt: 101 } } }
        if (method === "close") return { output: { status: "closed" } }
        return { output: true }
      },
    },
    ask: async (prompt) => {
      prompts.push(prompt)
      return prompts.length === 1 ? "save" : second
    },
    failed: async (key) => { throw Error(key) },
  })

  expect(prompts).toEqual([
    { kind: "unsaved", name: "package.lgp", conversation: "Test conversation" },
    { kind: "unsaved", name: "other.lgp", conversation: "Other conversation" },
  ])
  expect(allowed).toBe(second === "discard")
  expect(actions).toEqual(second === "cancel" ? [] : [
    {
      method: "save",
      location: { directory: "/project" },
      input: { sessionID: "ses_chat", path, targetId: "original", workspaceID: "wrk_first" },
    },
    {
      method: "close",
      location: { directory: "/project" },
      input: { sessionID: "ses_other", path: otherPath, targetId: "other-instance", workspaceID: "wrk_second", decision: "discard" },
    },
    { method: "prepareQuit", location: undefined },
  ])
})
