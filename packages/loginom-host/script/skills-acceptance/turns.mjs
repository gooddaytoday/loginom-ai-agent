import { cp } from "node:fs/promises"
import { dirname, join } from "node:path"

export function acceptanceInputPath(turn, paths) {
  if (["csv-path", "csv-attachment", "own-created-server-package"].includes(turn.input)) return paths.csv
  return turn.input === "text-path" ? paths.text : paths.lgp
}

export function acceptanceCliPermission(testcase, path) {
  return ["text-read", "scenario-edit-local"].includes(testcase.id)
    ? { permission: { external_directory: { [join(dirname(path), "*")]: "allow" } } } : {}
}

export async function prepareAcceptanceInputs(turns, fixtures, paths) {
  const first = turns[0]
  if (turns.some(turn => ["csv-attachment", "csv-path"].includes(turn.input))) await cp(fixtures.csv, paths.csv)
  if (first.input === "external-text-path") await cp(fixtures[first.fixture], paths.lgp)
  if (first.input === "text-path") await cp(fixtures.text, paths.text)
}

export function acceptanceTurns(testcase) {
  const automation = { profile: "loginom-automation", result: "saved-executed-package" }
  if (testcase.id === "scenario-edit-local") return [{ ...testcase, scenario: true, verification: "local-calculator" }]
  if (["scenario-modify", "scenario-execute-save"].includes(testcase.id))
    return [
      { ...testcase.setup, expected: automation, scenario: true, verification: "import" },
      { ...testcase, scenario: true, verification: testcase.id === "scenario-modify" ? "calculator" : "execution" },
    ]
  return [{ ...testcase, scenario: ["scenario-create", "scenario-create-path"].includes(testcase.id), verification: "sales" }]
}
