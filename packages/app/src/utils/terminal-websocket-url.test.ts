import { describe, expect, test } from "bun:test"
import { requiresV1ConnectTicket, terminalWebSocketURL } from "./terminal-websocket-url"

describe("terminalWebSocketURL", () => {
  test("uses the current ticketed PTY route", () => {
    const url = terminalWebSocketURL({
      url: "http://127.0.0.1:49365",
      id: "pty_test",
      directory: "/tmp/project",
      cursor: 0,
      ticket: "connect-ticket",
    })

    expect(url.protocol).toBe("ws:")
    expect(url.username).toBe("")
    expect(url.password).toBe("")
    expect(url.pathname).toBe("/api/pty/pty_test/connect")
    expect(url.searchParams.get("location[directory]")).toBe("/tmp/project")
    expect(url.searchParams.get("cursor")).toBe("0")
    expect(url.searchParams.get("ticket")).toBe("connect-ticket")
    expect(url.searchParams.has("auth_token")).toBe(false)
  })

  test("uses the ticketed PTY route for v1 without auth_token", () => {
    const url = terminalWebSocketURL({
      protocol: "v1",
      url: "https://app.example.test",
      id: "pty_test",
      directory: "/tmp/project",
      cursor: 4,
      ticket: "v1-connect-ticket",
    })

    expect(url.protocol).toBe("wss:")
    expect(url.username).toBe("")
    expect(url.password).toBe("")
    expect(url.pathname).toBe("/pty/pty_test/connect")
    expect(url.searchParams.get("directory")).toBe("/tmp/project")
    expect(url.searchParams.get("cursor")).toBe("4")
    expect(url.searchParams.get("ticket")).toBe("v1-connect-ticket")
    expect(url.searchParams.has("auth_token")).toBe(false)
  })

  test("never emits auth_token query param and strips URL userinfo for v1 without a ticket", () => {
    const url = terminalWebSocketURL({
      protocol: "v1",
      url: "http://user:synthetic-pass@127.0.0.1:49365",
      id: "pty_test",
      directory: "/tmp/project",
      cursor: 0,
    })

    expect(url.protocol).toBe("ws:")
    expect(url.username).toBe("")
    expect(url.password).toBe("")
    expect(url.pathname).toBe("/pty/pty_test/connect")
    expect(url.searchParams.get("directory")).toBe("/tmp/project")
    expect(url.searchParams.has("auth_token")).toBe(false)
    expect(url.toString()).not.toContain("synthetic-pass")
  })
})

describe("requiresV1ConnectTicket", () => {
  test("requires a ticket when password auth applies cross-origin or via authToken", () => {
    expect(requiresV1ConnectTicket({ password: "synthetic-password", sameOrigin: false, authToken: false })).toBe(true)
    expect(requiresV1ConnectTicket({ password: "synthetic-password", sameOrigin: true, authToken: true })).toBe(true)
    expect(requiresV1ConnectTicket({ password: "synthetic-password", sameOrigin: true, authToken: false })).toBe(false)
    expect(requiresV1ConnectTicket({ password: "", sameOrigin: false, authToken: false })).toBe(false)
    expect(requiresV1ConnectTicket({ sameOrigin: false, authToken: true })).toBe(false)
  })
})
