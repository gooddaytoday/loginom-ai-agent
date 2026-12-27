import { describe, expect, test } from "bun:test"
import type { ServerConnection } from "@/context/server"
import { checkServerHealth } from "@/utils/server-health"
import {
  applyEditServerPasswordChange,
  applyEditServerUrlChange,
  applyEditServerUsernameChange,
  createEditServerDraft,
  resolveEditServerSubmission,
} from "./dialog-select-server-state"

const original: ServerConnection.Http = {
  type: "http",
  displayName: "Server A",
  http: {
    url: "https://server-a.test",
    username: "admin",
    password: "synthetic-password-A",
  },
}

describe("dialog-select-server-state", () => {
  test("never prefills stored password when starting edit", () => {
    const draft = createEditServerDraft(original, true)

    expect(draft).toEqual({
      id: "https://server-a.test",
      value: "https://server-a.test",
      name: "Server A",
      username: "admin",
      password: "",
      preservePassword: true,
      error: "",
      status: true,
    })
  })

  test("clears password and previewPassword when URL changes and sends no Basic Auth to the new host", async () => {
    const draft = createEditServerDraft(original, true)
    const edited = applyEditServerUrlChange(draft, "http://server-b.test")

    expect(edited.draft.password).toBe("")
    expect(edited.draft.preservePassword).toBe(false)
    expect(edited.draft.status).toBeUndefined()
    expect(edited.previewPassword).toBe("")

    const sentHeaders: Array<{ url: string; authorization: string | null }> = []
    const mockFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = input instanceof Request ? input : undefined
      const url = input instanceof URL ? input.toString() : request ? request.url : String(input)
      const headers = new Headers(init?.headers ?? request?.headers)
      sentHeaders.push({ url, authorization: headers.get("authorization") })
      return new Response(undefined, { status: 404 })
    }) as unknown as typeof globalThis.fetch

    await checkServerHealth(
      {
        url: edited.draft.value,
        username: edited.draft.username || undefined,
        password: edited.previewPassword || undefined,
      },
      mockFetch,
      { retryCount: 0 },
    )

    expect(sentHeaders).toEqual([
      { url: "http://server-b.test/api/health", authorization: null },
      { url: "http://server-b.test/global/health", authorization: null },
    ])
  })

  test("clears explicitly typed password when URL changes to another address", () => {
    const draft = applyEditServerPasswordChange(createEditServerDraft(original, true), "synthetic-typed-A").draft
    expect(draft.password).toBe("synthetic-typed-A")
    expect(draft.preservePassword).toBe(false)

    const changedUrl = applyEditServerUrlChange(draft, "https://server-b.test")
    expect(changedUrl.draft.password).toBe("")
    expect(changedUrl.draft.preservePassword).toBe(false)
    expect(changedUrl.previewPassword).toBe("")
  })

  test("clears password and previewPassword when username changes", () => {
    const draft = createEditServerDraft(original, true)
    const changed = applyEditServerUsernameChange(draft, "other-user", "admin")

    expect(changed.draft.username).toBe("other-user")
    expect(changed.draft.password).toBe("")
    expect(changed.draft.preservePassword).toBe(false)
    expect(changed.draft.status).toBeUndefined()
    expect(changed.previewPassword).toBe("")

    const typed = applyEditServerPasswordChange(draft, "synthetic-typed-A").draft
    const changedAfterTyping = applyEditServerUsernameChange(typed, "other-user", "admin")
    expect(changedAfterTyping.draft.password).toBe("")
    expect(changedAfterTyping.draft.preservePassword).toBe(false)
    expect(changedAfterTyping.previewPassword).toBe("")
  })

  test("preserves existing password only for same origin and username, never across URL or username edits", () => {
    const draft = createEditServerDraft(original, true)
    const renameOnly = resolveEditServerSubmission({ ...draft, name: "Server A Renamed" }, original)
    expect(renameOnly).toEqual({
      normalized: "https://server-a.test",
      name: "Server A Renamed",
      username: "admin",
      password: "synthetic-password-A",
      changed: true,
    })

    const unchanged = resolveEditServerSubmission(draft, original)
    expect(unchanged?.changed).toBe(false)

    const urlChanged = resolveEditServerSubmission(
      applyEditServerUrlChange(draft, "https://server-b.test").draft,
      original,
    )
    expect(urlChanged).toEqual({
      normalized: "https://server-b.test",
      name: "Server A",
      username: "admin",
      password: undefined,
      changed: true,
    })

    const userChanged = resolveEditServerSubmission(
      applyEditServerUsernameChange(draft, "other-user", "admin").draft,
      original,
    )
    expect(userChanged).toEqual({
      normalized: "https://server-a.test",
      name: "Server A",
      username: "other-user",
      password: undefined,
      changed: true,
    })

    const newUrlNewPass = resolveEditServerSubmission(
      applyEditServerPasswordChange(
        applyEditServerUrlChange(draft, "https://server-b.test").draft,
        "synthetic-password-B",
      ).draft,
      original,
    )
    expect(newUrlNewPass).toEqual({
      normalized: "https://server-b.test",
      name: "Server A",
      username: "admin",
      password: "synthetic-password-B",
      changed: true,
    })
  })
})
