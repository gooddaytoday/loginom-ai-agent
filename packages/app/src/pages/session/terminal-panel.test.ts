import { describe, expect, test } from "bun:test"
import { terminalTabLabel } from "./terminal-label"
import { sdkInstanceId, terminalIdFromMountKey, terminalMountKey } from "./terminal-mount-key"

const t = (key: string, vars?: Record<string, string | number | boolean>) => {
  if (key === "terminal.title.numbered") return `Terminal ${vars?.number}`
  if (key === "terminal.title") return "Terminal"
  return key
}

describe("terminalTabLabel", () => {
  test("returns custom title unchanged", () => {
    const label = terminalTabLabel({ title: "server", titleNumber: 3, t })
    expect(label).toBe("server")
  })

  test("normalizes default numbered title", () => {
    const label = terminalTabLabel({ title: "Terminal 2", titleNumber: 2, t })
    expect(label).toBe("Terminal 2")
  })

  test("falls back to generic title", () => {
    const label = terminalTabLabel({ title: "", titleNumber: 0, t })
    expect(label).toBe("Terminal")
  })
})

describe("terminalMountKey", () => {
  test("returns stable key for identical sdk instance and active terminal id", () => {
    const sdk = { id: "sdk-1" }
    const first = terminalMountKey({ opened: true, activeId: "pty_123", sdk })
    const second = terminalMountKey({ opened: true, activeId: "pty_123", sdk })
    expect(first).toBe(`${sdkInstanceId(sdk)}:pty_123`)
    expect(second).toBe(first)
  })

  test("returns distinct keys when sdk instance changes with the same active terminal id", () => {
    const sdk1 = { id: "sdk-1" }
    const sdk2 = { id: "sdk-2" }
    const key1 = terminalMountKey({ opened: true, activeId: "pty_123", sdk: sdk1 })
    const key2 = terminalMountKey({ opened: true, activeId: "pty_123", sdk: sdk2 })
    expect(key1).toBeDefined()
    expect(key2).toBeDefined()
    expect(key2).not.toBe(key1)
  })

  test("recovers active terminal id including colons from mount key", () => {
    const sdk = { id: "sdk-1" }
    const key = terminalMountKey({ opened: true, activeId: "pty:with:colon", sdk })
    expect(key).toBeDefined()
    expect(terminalIdFromMountKey(key!)).toBe("pty:with:colon")
  })

  test("returns undefined when closed or when no terminal is active", () => {
    const sdk = { id: "sdk-1" }
    expect(terminalMountKey({ opened: false, activeId: "pty_123", sdk })).toBeUndefined()
    expect(terminalMountKey({ opened: true, activeId: undefined, sdk })).toBeUndefined()
  })
})
