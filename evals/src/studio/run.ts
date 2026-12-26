import { attempt } from "./attempt"
import { parseArgs } from "node:util"

const cases = [{ id: "FILES-01", area: "storage" }] as const

async function main() {
  const { values } = parseArgs({
    options: { id: { type: "string" }, area: { type: "string" }, list: { type: "boolean" } },
    strict: true,
  })
  if (values.id !== undefined && values.area !== undefined) throw Error("Choose either --id or --area")
  const selected = cases.filter(({ id, area }) =>
    (values.id === undefined || id === values.id) && (values.area === undefined || area === values.area))
  if (!selected.length) throw Error("No matching Studio evals")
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
  for (const _case of selected) {
    const result = await attempt(caseSha)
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
