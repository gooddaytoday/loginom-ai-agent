import { expect, test } from "bun:test"
import { nodeRows, type PackageChanges } from "./package-changes-data"

const guid = "11111111-1111-4111-8111-111111111111"

const t = (key: string, values?: Record<string, string>) => (values ? `${key} ${Object.values(values).join("/")}` : key)

function changes(before: string, after: string): PackageChanges {
  const snapshot = (expression: string) => ({
    links: [],
    nodes: [{ guid, label: "Share", component: "TBGCalcData", ports: [], expressions: [{ name: "Share", expression }] }],
  })

  return {
    v: 1,
    sessionID: "session",
    turnID: "turn",
    packageName: "Sales.lgp",
    copyPath: "/analyst/copies/Sales.lgp",
    originalPath: "/analyst/Sales.lgp",
    revision: "ab".repeat(32),
    edits: [{ kind: "node_configured", guid, label: "Share" }],
    schemas: { scope: "changed_nodes", before: snapshot(before), after: snapshot(after) },
  }
}

test("a changed formula is shown as it was and as it became", () => {
  const [row] = nodeRows(changes("amount / total", "amount / Stat(\"amount\", \"Sum\")"), t)

  expect(row?.settingsUnavailable).toBe(false)
  expect(row?.facts).toContainEqual({
    label: "facts.formula Share",
    before: "amount / total",
    after: "amount / Stat(\"amount\", \"Sum\")",
    same: false,
  })
})
