import { expect, test } from "bun:test"
import path from "node:path"
import { evalsRoot } from "../src/config"
import { loadTasks } from "../src/task"

const studioTasksDir = path.join(evalsRoot, "tasks", "studio-functions")
const expectedIds = [
  "s01-access-manage",
  "s02-variables",
  "s04-table-layout",
  "s05-scenario-notes",
  "s06-data-quality",
  "s07-connections-sqlite",
  "s08-canvas-nodes",
  "s09-scheduler",
  "s10-visualizer-cube",
  "s11-visualizer-statistics",
  "s12-visualizer-duplicates",
  "s13-collaboration-ro",
  "s14-preview-panel",
  "s15-packages-modules",
  "s16-visualizer-chart",
  "s17-connections-rest",
  "s18-collaboration-share",
  "s19-connections-xsd",
  "s20-visualizer-regression",
  "s21-scenario-execution",
  "s22-storage-browse",
  "s23-variables-manage",
  "s24-scenario-ports",
  "s25-admin-inspect",
  "s26-web-services-ro",
  "s27-submodel-structure",
  "s28-scenario-links",
  "s29-derived-components",
  "s30-visualizer-coarse-classes",
  "s31-visualizer-cluster-profiles",
  "s32-visualizer-binary-classification",
  "s33-connections-soap",
  "s34-connections-postgresql",
  "s35-variables-mapping",
  "s36-storage-files-ro",
  "s37-connections-clickhouse",
  "s38-connections-warehouse",
  "s39-preview-structured",
  "s40-connections-selection",
  "s41-submodel-access",
  "s42-canvas-nodes-inspector",
  "s43-visualizer-table-detail",
  "s44-visualizer-cube-detail",
  "s45-variables-copy-ro",
]

test("studio-functions corpus loads all Tier 1 tasks without tool hints in prompts", async () => {
  const tasks = await loadTasks(studioTasksDir)
  expect(tasks.map((task) => task.id)).toEqual(expectedIds)
  for (const task of tasks) {
    expect(task.suite).toBe("studio-functions")
    expect(task.standProfile).toBe("base")
    expect(task.requiresSave).toBe(false)
    expect(task.oracleScript).toBe("oracle.py")
    expect(task.prompt).not.toMatch(/\bdock_[a-z0-9_]+\b/i)
    expect(task.prompt).not.toMatch(/\bloginom_[a-z0-9_]+\b/i)
    expect(task.prompt).not.toContain("references/studio/")
  }
})

test("python self-tests for studio stand and oracles pass", async () => {
  const suites = [
    ["python3", "-B", "-m", "unittest", "discover", "-s", "script", "-p", "test_studio_stand_ephemeral.py"],
    ["python3", "-B", "-m", "unittest", "tasks/studio-functions/test_oracle_common.py"],
    ...expectedIds.map((id) => ["python3", "-B", "-m", "unittest", `tasks/studio-functions/${id}/test_oracle.py`]),
  ]
  const results = await Promise.all(
    suites.map(async (cmd) => {
      const proc = Bun.spawn(cmd, {
        cwd: evalsRoot,
        env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1" },
        stdout: "pipe",
        stderr: "pipe",
      })
      const [code, out, err] = await Promise.all([
        proc.exited,
        new Response(proc.stdout).text(),
        new Response(proc.stderr).text(),
      ])
      return { cmd, code, output: out + err }
    }),
  )
  for (const res of results) {
    expect(res.code, `${res.cmd.join(" ")}\n${res.output}`).toBe(0)
  }
}, 120_000)
