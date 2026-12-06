import { attempt } from "./attempt"
import { parseArgs } from "node:util"

const cases = [
  { id: "FILES-01", area: "storage" },
  { id: "SCN-02", area: "scenario-canvas" },
] as const

async function main() {
  const { values } = parseArgs({
    options: { id: { type: "string" }, area: { type: "string" }, list: { type: "boolean" }, probe: { type: "boolean" } },
    strict: true,
  })
  if (values.id !== undefined && values.area !== undefined) throw Error("Choose either --id or --area")
  // SCN-02 remains available for targeted diagnostics until its live-session observer is ready.
  const targeted = values.id !== undefined || values.area !== undefined
  const selected = cases.filter(({ id, area }) =>
    (targeted || id === "FILES-01") && (values.id === undefined || id === values.id) &&
    (values.area === undefined || area === values.area))
  if (!selected.length) throw Error("No matching Studio evals")
  if (values.probe && selected.some(({ id }) => id !== "SCN-02"))
    throw Error("--probe requires selecting SCN-02")
  if (values.list) {
    console.log(JSON.stringify(selected))
    return
  }
  const git = (...args: string[]) => {
    const result = Bun.spawnSync(["git", "-C", import.meta.dir, ...args])
    if (result.exitCode !== 0) throw Error("Git could not verify the Studio eval checkout")
    return result.stdout.toString().trim()
  }
  if (git("status", "--porcelain", "--untracked-files=normal", "--", "../../") !== "")
    throw Error("Commit Studio eval changes before running a measured attempt")
  const caseSha = git("rev-parse", "HEAD")
  const results = []
  for (const { id } of selected) {
    const result = await attempt(caseSha, id, values.probe)
    results.push(result)
    if (result.cleanup.localAttempt === false || result.cleanup.studioFolder === false) break
  }
  console.log(JSON.stringify({ selected, results }, null, 2))
  process.exitCode = results.some(result => result.outcome === "ERROR") ? 2 :
    results.some(result => result.outcome === "FAIL") ? 1 : 0
}

if (import.meta.main) {
  try {
    await main()
  } catch (error) {
    console.error(error instanceof Error ? error.message : "Studio eval failed")
    process.exitCode = 2
  }
}
