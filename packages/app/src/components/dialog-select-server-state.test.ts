import { describe, expect, test } from "bun:test"
import type { ServerConnection } from "@/context/server"
import { checkServerHealth } from "@/utils/server-health"
import {
  applyAddServerPasswordChange,
  applyAddServerUrlChange,
  applyAddServerUsernameChange,
  applyEditServerPasswordChange,
  applyEditServerUrlChange,
  applyEditServerUsernameChange,
  createAddServerDraft,
  createEditServerDraft,
  DEFAULT_SERVER_USERNAME,
  resolveAddServerSubmission,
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

  describe("stored URLs with a trailing slash", () => {
    const url = "https://legacy-open.example.test"
    const legacy = { ...original, http: { ...original.http, url: `${url}/` } }

    test.each([
      { name: "Renamed server", changed: true },
      { name: "Server A", changed: false },
    ])("preserves password when saving '$name' (changed: $changed)", ({ name, changed }) => {
      const draft = createEditServerDraft(legacy, true)

      expect(resolveEditServerSubmission({ ...draft, name }, legacy)).toEqual({
        normalized: url,
        name,
        username: legacy.http.username,
        password: legacy.http.password,
        changed,
      })
    })

    test("clears the typed and preserved passwords when the address changes", () => {
      const draft = createEditServerDraft(legacy, true)
      const typed = applyEditServerPasswordChange(draft, "synthetic-typed-A").draft

      for (const before of [draft, typed]) {
        const edited = applyEditServerUrlChange(before, `${url}/other-path`)

        expect(edited.draft.password).toBe("")
        expect(edited.draft.preservePassword).toBe(false)
        expect(edited.previewPassword).toBe("")
        expect(resolveEditServerSubmission(edited.draft, legacy)).toMatchObject({
          normalized: `${url}/other-path`,
          password: undefined,
          changed: true,
        })
      }
    })
  })
})

describe("add server draft", () => {
  test("resets password, username, error, and status immediately when URL changes", () => {
    const start = applyAddServerPasswordChange(
      applyAddServerUsernameChange(
        { ...applyAddServerUrlChange(createAddServerDraft(true), "https://server-a.test").draft, name: "Server A" },
        "admin",
      ).draft,
      "synthetic-password-A",
    )
    const populated = { ...start.draft, error: "previous error", status: true as boolean | undefined }

    const changed = applyAddServerUrlChange(populated, "http://server-b.test")

    expect(changed.draft.url).toBe("http://server-b.test")
    expect(changed.draft.name).toBe("Server A")
    expect(changed.draft.username).toBe(DEFAULT_SERVER_USERNAME)
    expect(changed.draft.password).toBe("")
    expect(changed.draft.error).toBe("")
    expect(changed.draft.status).toBeUndefined()
    expect(changed.previewPassword).toBe("")
  })

  test("sends no Authorization header when submitting add server form after URL change", async () => {
    const withOldCredentials = applyAddServerPasswordChange(
      applyAddServerUsernameChange(
        applyAddServerUrlChange(createAddServerDraft(true), "https://server-a.test").draft,
        "admin",
      ).draft,
      "synthetic-password-A",
    ).draft
    const changed = applyAddServerUrlChange(withOldCredentials, "http://server-b.test")
    const conn = resolveAddServerSubmission(changed.draft)

    expect(conn).toEqual({
      type: "http",
      http: {
        url: "http://server-b.test",
      },
    })

    const sentHeaders: Array<{ url: string; authorization: string | null }> = []
    const mockFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = input instanceof Request ? input : undefined
      const url = input instanceof URL ? input.toString() : request ? request.url : String(input)
      const headers = new Headers(init?.headers ?? request?.headers)
      sentHeaders.push({ url, authorization: headers.get("authorization") })
      return new Response(undefined, { status: 404 })
    }) as unknown as typeof globalThis.fetch

    await checkServerHealth(conn!.http, mockFetch, { retryCount: 0 })

    expect(sentHeaders).toEqual([
      { url: "http://server-b.test/api/health", authorization: null },
      { url: "http://server-b.test/global/health", authorization: null },
    ])
  })

  test("clears typed password and previewPassword when username changes", () => {
    const typed = applyAddServerPasswordChange(
      applyAddServerUsernameChange(
        applyAddServerUrlChange(createAddServerDraft(true), "https://server-a.test").draft,
        "admin",
      ).draft,
      "synthetic-password-A",
    ).draft
    const withStatus = { ...typed, status: true as boolean | undefined }

    const changed = applyAddServerUsernameChange(withStatus, "other-user")

    expect(changed.draft.username).toBe("other-user")
    expect(changed.draft.password).toBe("")
    expect(changed.draft.status).toBeUndefined()
    expect(changed.previewPassword).toBe("")
  })

  test("submits only the new password typed after changing URL", async () => {
    const withOldCredentials = applyAddServerPasswordChange(
      applyAddServerUsernameChange(
        applyAddServerUrlChange(createAddServerDraft(true), "https://server-a.test").draft,
        "admin",
      ).draft,
      "synthetic-password-A",
    ).draft
    const changed = applyAddServerUrlChange(withOldCredentials, "https://server-b.test")
    const retyped = applyAddServerPasswordChange(changed.draft, "synthetic-password-B")
    const conn = resolveAddServerSubmission(retyped.draft)

    expect(conn).toEqual({
      type: "http",
      http: {
        url: "https://server-b.test",
        username: DEFAULT_SERVER_USERNAME,
        password: "synthetic-password-B",
      },
    })

    const sentHeaders: Array<{ url: string; authorization: string | null }> = []
    const mockFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = input instanceof Request ? input : undefined
      const url = input instanceof URL ? input.toString() : request ? request.url : String(input)
      const headers = new Headers(init?.headers ?? request?.headers)
      sentHeaders.push({ url, authorization: headers.get("authorization") })
      return new Response(undefined, { status: 404 })
    }) as unknown as typeof globalThis.fetch

    await checkServerHealth(conn!.http, mockFetch, { retryCount: 0 })

    expect(sentHeaders).toEqual([
      {
        url: "https://server-b.test/api/health",
        authorization: `Basic ${btoa("opencode:synthetic-password-B")}`,
      },
      {
        url: "https://server-b.test/global/health",
        authorization: `Basic ${btoa("opencode:synthetic-password-B")}`,
      },
    ])
  })
})
