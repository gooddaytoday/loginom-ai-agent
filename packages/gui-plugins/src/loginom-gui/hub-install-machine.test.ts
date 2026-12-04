import { expect, test } from "bun:test"
import type { HubPreview } from "@loginom-ai-agent/loginom-agent/hub-catalog"
import { canInstall, transitionHubInstall, type HubInstall } from "./hub-install-machine"

const preview: HubPreview = {
  ticket: "8aa0293c-3a93-455b-a1ec-f2bd4efd4fc0",
  tree: "a".repeat(64),
  card: {
    id: "data-review",
    version: "1.0.0",
    title: "Review data",
    summary: "Review data quality",
    description: "Find missing data",
    publisher: "Alex",
    requires: { agent: "*" },
    needs: { internet: false, loginom: false },
    tier: "community",
    kind: "skill",
    size: 511,
  },
  files: [{ path: "SKILL.md", text: "# Review data" }],
}

test("a failed installation needs a fresh review and its own consent", () => {
  let state: HubInstall = { type: "idle" }
  state = transitionHubInstall(state, { type: "load" })
  state = transitionHubInstall(state, { type: "preview", preview })
  expect(canInstall(state)).toBe(false)
  expect(transitionHubInstall(state, { type: "install" })).toBe(state)
  state = transitionHubInstall(state, { type: "consent", accepted: true })
  state = transitionHubInstall(state, { type: "install" })
  expect(state.type).toBe("installing")
  expect(transitionHubInstall(state, { type: "install" })).toBe(state)
  state = transitionHubInstall(state, { type: "failed" })
  expect(state.type).toBe("failed")
  state = transitionHubInstall(state, { type: "load" })
  state = transitionHubInstall(state, { type: "preview", preview: { ...preview, tree: "b".repeat(64) } })
  expect(canInstall(state)).toBe(false)
})

test("closing the preview ignores subsequent RPC responses", () => {
  let state: HubInstall = transitionHubInstall({ type: "idle" }, { type: "load" })
  state = transitionHubInstall(state, { type: "dispose" })
  expect(transitionHubInstall(state, { type: "preview", preview })).toBe(state)
  expect(canInstall(state)).toBe(false)
})
