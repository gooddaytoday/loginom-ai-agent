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
  "s09-scheduler",
  "s13-collaboration-ro",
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
