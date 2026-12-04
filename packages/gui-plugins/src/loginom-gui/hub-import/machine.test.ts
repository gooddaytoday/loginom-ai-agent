import { expect, test } from "bun:test"
import type { HubBundlePreview } from "@loginom-ai-agent/loginom-agent/hub-catalog"
import { canImport, expiresSoon, transitionImport, type HubImport } from "./machine"

test("requires consent before a reviewed community skill can be installed", () => {
  const preview: HubBundlePreview = {
    ticket: "8cbe473f-4f4a-4c72-abb8-4ef3447678f7",
    name: "Signed bundle",
    expires: 1000,
    currentExpires: 1000,
    older: false,
    items: [{
      status: "new",
      card: {
        tier: "community",
        kind: "skill",
        id: "check-sum",
        version: "1.0.0",
        title: "Check sums",
        summary: "Check subtotals",
        description: "Compare with previous results",
        publisher: "Team",
        requires: { agent: ">=0.5.0" },
        needs: { internet: false, loginom: false },
        size: 12,
      },
      files: [{ path: "SKILL.md", text: "Check all sums." }],
    }],
  }

  let state: HubImport = { type: "choose" }
  state = transitionImport(state, { type: "read", filename: "test.loginom-hub" })
  state = transitionImport(state, { type: "check" })
  state = transitionImport(state, { type: "preview", preview })
  expect(canImport(state)).toBe(false)
  expect(transitionImport(state, { type: "install" }).type).toBe("review")
  state = transitionImport(state, { type: "accept", accepted: true })
  expect(canImport(state)).toBe(true)
  state = transitionImport(state, { type: "install" })
  expect(state.type).toBe("installing")
  expect(canImport(state)).toBe(false)
})

test("warns exactly thirty days before expiry and keeps warning after expiry", () => {
  const thirtyDays = 30 * 86_400_000
  expect(expiresSoon(thirtyDays + 1, 0)).toBe(false)
  expect(expiresSoon(thirtyDays, 0)).toBe(true)
  expect(expiresSoon(0, 1)).toBe(true)
})
