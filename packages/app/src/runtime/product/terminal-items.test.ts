import { expect, test } from "bun:test"
import { listsTerminalItems } from "./terminal-items"

const document = (effect: "allow" | "ask" | "deny") => ({
  type: "document" as const,
  info: { permissions: [{ action: "shell", resource: "*", effect }] },
})

test("the product lists terminal items only while the terminal is on", () => {
  expect(listsTerminalItems("sidecar", undefined)).toBe(false)
  expect(listsTerminalItems("sidecar", [])).toBe(false)
  expect(listsTerminalItems("sidecar", [document("ask")])).toBe(true)
  expect(listsTerminalItems("sidecar", [document("ask"), document("deny")])).toBe(false)
  expect(listsTerminalItems("http", [])).toBe(true)
})
