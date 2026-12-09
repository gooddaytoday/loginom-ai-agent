import { attempt } from "./attempt"
import { parseArgs } from "node:util"

const cases = [
  { id: "FILES-01", area: "storage" },
  { id: "SCN-02", area: "scenario-canvas" },
  { id: "SCN-03", area: "scenario-canvas" },
  { id: "VAR-05", area: "variables" },
] as const

function cleanCheckoutSha() {
  const git = (...args: string[]) => {
    const result = Bun.spawnSync(["git", "-C", import.meta.dir, ...args])
    if (result.exitCode !== 0) throw Error("Git could not verify the Studio eval checkout")
    return result.stdout.toString().trim()
  }
  if (git("status", "--porcelain", "--untracked-files=normal", "--", "../../") !== "")
    throw Error("Commit Studio eval changes before running a measured attempt")
  return git("rev-parse", "HEAD")
}

export async function runStudioEval(args: string[], runAttempt = attempt, checkoutSha = cleanCheckoutSha) {
  const { values } = parseArgs({
    args,
    options: { id: { type: "string" }, area: { type: "string" }, list: { type: "boolean" }, probe: { type: "boolean" } },
    strict: true,
  })
  if (values.id !== undefined && values.area !== undefined) throw Error("Choose either --id or --area")
  const selected = cases.filter(({ id, area }) =>
    (values.id === undefined || id === values.id) &&
    (values.area === undefined || area === values.area))
  if (!selected.length) throw Error("No matching Studio evals")
  if (values.probe && selected.some(({ id }) => id !== "SCN-02"))
    throw Error("--probe requires selecting SCN-02")
  if (values.list) return { output: selected, exitCode: 0 }
  const caseSha = checkoutSha()
  const results = []
  for (const { id } of selected) {
    const result = await runAttempt(caseSha, id, values.probe)
    results.push(result)
    if (result.cleanup.localAttempt === false || result.cleanup.studioFolder === false) break
  }
  const exitCode = results.some(result => result.outcome === "ERROR") ? 2 :
    results.some(result => result.outcome === "FAIL") ? 1 : 0
  return { output: { selected, results }, exitCode }
}

if (import.meta.main) {
  try {
    const result = await runStudioEval(process.argv.slice(2))
    console.log(JSON.stringify(result.output, null, Array.isArray(result.output) ? undefined : 2))
    process.exitCode = result.exitCode
  } catch (error) {
    console.error(error instanceof Error ? error.message : "Studio eval failed")
    process.exitCode = 2
  }
}
