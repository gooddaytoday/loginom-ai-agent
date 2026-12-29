import { expect, test } from "bun:test"
import { cp, mkdtemp, rm } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { evalsRoot } from "../src/config"
import { validateNodeAttempt, validateNodeRun } from "../src/node-evals"
import { emptyResult } from "../src/run"
import { loadTasks } from "../src/task"

const tasksDir = path.join(evalsRoot, "tasks/node-evals")
const cases = ["sliding-window-lag", "col-union-positional", "enrich-data-left", "variables-to-table-columns"]
const resultName = "fixture.result.csv"
const stages = ["processes", "diagnostics", "writer", "profile_history", "ready"].map(stage => ({ stage, status: "confirmed" }))

test("the node-eval collection also loads all four code-only cases", async () => {
  const tasks = await loadTasks(tasksDir)
  for (const id of cases) expect(tasks.some(task => task.id === id)).toBe(true)
})

test.each(cases)("%s oracle reproduces the recorded CSV and input provenance", async id => {
  const taskDir = path.join(tasksDir, id)
  const program = Bun.spawn(["python3", "oracle.py"], { cwd: taskDir, stdout: "pipe" })
  const output = await new Response(program.stdout).text()
  expect(await program.exited).toBe(0)
  expect(output).toBe(await Bun.file(path.join(taskDir, "oracle.csv")).text())
  const { sha256, input_sources } = await Bun.file(path.join(taskDir, "oracle-provenance.json")).json()
  for (const [file, hash] of Object.entries(sha256)) {
    const bytes = await Bun.file(path.join(taskDir, file)).bytes()
    expect(new Bun.CryptoHasher("sha256").update(bytes).digest("hex")).toBe(hash as string)
  }
  for (const [file, source] of Object.entries(input_sources)) {
    expect(await Bun.file(path.join(taskDir, file)).bytes()).toEqual(await Bun.file(path.join(evalsRoot, "..", source as string)).bytes())
  }
  const task = await Bun.file(path.join(taskDir, "task.json")).json()
  expect(task.prompt).toBe((await Bun.file(path.join(taskDir, "prompt.md")).text()).trimEnd())
})

function fixtureNode(id: string, type: string, inputs: string[], outputs: string[], attributes = "") {
  const ports = (names: string[]) => names.map((name, i) => `<Item Guid="${i}" Name="${name}"/>`).join("")
  return `<Item Guid="${id}"><InputPorts>${ports(inputs)}</InputPorts><OutputPorts>${ports(outputs)}</OutputPorts>
    <Component><Engine xsi:type="${type}" ${attributes}/></Component></Item>`
}

function fixtureLink(from: string, to: string, targetPort = 0) {
  return `<Item><SourcePort NodeGuid="${from}" PortGuid="0"/><TargetPort NodeGuid="${to}" PortGuid="${targetPort}"/></Item>`
}

test.each(cases)("%s validates a saved graph and rejects wrong evidence", async id => {
  const runDir = await mkdtemp(path.join(os.tmpdir(), "wave1-node-evals-"))
  try {
    const casesDir = path.join(runDir, "cases")
    const taskDir = path.join(casesDir, id)
    await cp(path.join(tasksDir, id), taskDir, { recursive: true })
    const { required_type_fragments: [source, target, exporter], inputs } = await Bun.file(path.join(taskDir, "acceptance.json")).json()
    const attemptDir = path.join(runDir, id, "1")
    const artifactDir = path.join(attemptDir, "artifact")
    const resultPath = path.join(artifactDir, "results", resultName)
    const cleanupPath = path.join(attemptDir, "cleanup.json")
    const result = {
      ...emptyResult(id, 1, false), status: "completed", judge_status: "skipped",
      environment_cleanup: { status: "confirmed", evidence: "cleanup.json", error: null },
    }
    const cleanup = { result: result.environment_cleanup, processes: { status: "confirmed" }, stages }
    await Bun.write(path.join(attemptDir, "result.json"), JSON.stringify(result))
    await Bun.write(cleanupPath, JSON.stringify(cleanup))
    await Bun.write(path.join(runDir, "summary.json"), JSON.stringify({
      config: { repeat: 1 }, storage_leftovers: [], tasks: [{ id, attempts: [result] }],
    }))
    const oracleFile = path.join(taskDir, "oracle.csv")
    const oracle = await Bun.file(oracleFile).text()
    await Bun.write(resultPath, oracle)

    const filenames: string[] = inputs?.suffixes ?? []
    const sources = filenames.length
      ? filenames.map((file, i) => fixtureNode(`source${i}`, source, [], ["DataSet"], `FileName="/user/upload-${file}"`))
      : [fixtureNode("source0", source, [], ["Variables"])]
    const targetInputs = sources.map(() => filenames.length ? "DataSource" : "Variables")
    const native = fixtureNode("target", target.startsWith("TBGColUnion") ? target + "Engine" : target, targetInputs, ["DataSource"])
    const output = fixtureNode("export", exporter, ["DataSource"], [], `FileName="/user/${resultName}"`)
    const sourceLinks = sources.map((_, i) => fixtureLink(`source${i}`, "target", i))
    const exportLink = fixtureLink("target", "export")
    const nodes = [...sources, native, output].join("")
    const links = [...sourceLinks, exportLink].join("")
    async function pack(nodeXml = nodes, linkXml = links) {
      const file = path.join(artifactDir, "unpacked/Unit_0/Unit.xml")
      await Bun.write(file, `<Unit xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><WorkFlow>
        <Nodes>${nodeXml}</Nodes><Links>${linkXml}</Links></WorkFlow></Unit>`)
      const archive = Bun.spawn(["python3", "-c",
        "import sys, zipfile; z = zipfile.ZipFile(sys.argv[1], 'w'); z.write(sys.argv[2], 'Unit_0/Unit.xml'); z.close()",
        path.join(artifactDir, "package.lgp"), file])
      expect(await archive.exited).toBe(0)
    }
    const validate = () => validateNodeRun(runDir, [id], casesDir)
    async function fail(reason: string) {
      expect(await validate()).toMatchObject({ verdict: "FAIL", failures: expect.arrayContaining([expect.stringContaining(reason)]) })
    }

    await pack()
    expect(await validate()).toMatchObject({ verdict: "PASS", errors: [], failures: [] })
    expect(await validateNodeAttempt(taskDir, attemptDir)).toEqual({ errors: [], failures: [] })

    const [header, firstRow, ...rest] = oracle.trimEnd().split("\n") as [string, string, ...string[]]
    for (const csv of [
      [header, firstRow.replace(/^[^,]*/, "wrong"), ...rest].join("\n") + "\n",
      oracle + firstRow + "\n",
      [header, ...rest].join("\n") + "\n",
    ]) {
      await Bun.write(resultPath, csv)
      await fail("result:")
    }
    await Bun.write(resultPath, oracle)
    await Bun.write(oracleFile, oracle + firstRow + "\n")
    await fail("result:")
    await Bun.write(oracleFile, oracle)

    await pack(nodes.replace(new RegExp(`xsi:type="${target}[^"]*"`), 'xsi:type="TBGManualTable"'))
    await fail(target)
    await pack(nodes, [exportLink, ...sourceLinks.slice(1)].join(""))
    await fail("graph:")
    await pack(nodes, links.replace('PortGuid="0"', 'PortGuid="missing"'))
    await fail("graph:")

    if (filenames.length) {
      await pack(nodes.replace(filenames[0]!, "wrong.csv"))
      await fail("inputs:")
      await pack(nodes, [...sourceLinks, fixtureLink("source0", "export")].join(""))
      await fail("graph:")
    }
    await pack(nodes + fixtureNode("handmade", "TBGManualTable", [], ["DataSet"]))
    await fail("TBGManualTable")

    await pack()
    await Bun.write(cleanupPath, JSON.stringify({ ...cleanup, result: { status: "failed" } }))
    expect(await validate()).toMatchObject({ verdict: "ERROR", errors: [expect.stringContaining("cleanup")] })
    expect(await validateNodeAttempt(taskDir, attemptDir)).toMatchObject({ errors: [expect.stringContaining("cleanup")] })
  } finally {
    await rm(runDir, { recursive: true, force: true })
  }
})
