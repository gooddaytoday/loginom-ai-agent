import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import test from "node:test"

const tokenReport = fileURLToPath(new URL("../token-report.py", import.meta.url))
const checkAgents = fileURLToPath(new URL("../check-agents.py", import.meta.url))
const syncSkills = fileURLToPath(new URL("../sync-studio-skills.py", import.meta.url))
const repoRoot = fileURLToPath(new URL("../../..", import.meta.url))

function temp(t) {
  const dir = mkdtempSync(join(tmpdir(), "studio-controls-"))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function json(path, data) {
  writeFileSync(path, JSON.stringify(data))
  return path
}

function run(script, ...args) {
  return spawnSync("python3", [script, ...args], { encoding: "utf8" })
}

test("dry-run reports service tier drift from a synthetic agent list", (t) => {
  const dir = temp(t)
  const role = { name: "Разработчик Studio", model: "gpt-6.2-sol", thinking_level: "high", service_tier: "default" }
  const spec = json(join(dir, "agents.json"), [role])
  const live = json(join(dir, "live.json"), [{ ...role, id: "agent-1", status: "working", service_tier: "priority" }])
  const diff = run(checkAgents, "--spec", spec, "--live-json", live)
  assert.equal(diff.status, 1, diff.stderr)
  assert.match(diff.stdout, /service_tier.*priority.*default/)
})

const profiles = [
  ["Координатор Studio", "runtime-runner-2", "gpt-6.2-astra", "ultra", "default", ["ponytail"]],
  ["Исследователь Studio", "runtime-codex", "gpt-6.2-astra", "ultra", "default", ["loginom-automation-studio", "ponytail"]],
  ["Разработчик Studio", "runtime-runner-3", "gpt-6.2-sol", "high", "default", ["ponytail", "tdd"]],
  ["Проверяющий Studio", "runtime-codex", "gpt-6.2-sol", "ultra", "default", ["loginom-automation-studio", "ponytail", "ponytail-review"]],
  ["Ревьюер кода Cursor", "runtime-cursor", "", "", "", ["review-bugbot", "review-security"]],
  ["Ревьюер кода Codex", "runtime-runner-3", "gpt-6.2-sol", "max", "default", []],
  ["Разработчик Studio 2", "runtime-runner-1", "gpt-6.2-sol", "high", "default", ["ponytail", "tdd"]],
]

function multicaFixture(t, configure = () => {}) {
  const dir = temp(t)
  const runtimes = [
    { id: "runtime-codex", name: "Codex (studio-local-work)", provider: "codex", status: "online" },
    { id: "runtime-cursor", name: "Cursor (lg-pc)", provider: "cursor", status: "online" },
    { id: "runtime-runner-1", name: "Codex (runner-1-studio)", provider: "codex", status: "online" },
    { id: "runtime-runner-2", name: "Codex (lg-pc)", provider: "codex", status: "online" },
    { id: "runtime-runner-3", name: "Codex (runner-3)", provider: "codex", status: "online" },
  ]
  const skills = [...new Set(profiles.flatMap((profile) => profile[5]))].map((name, i) => ({ id: `skill-${i}`, name }))
  const agents = profiles.map(([name, runtime, model, thinking, tier, enabled], i) => ({
    id: `agent-${i}`, name, status: "idle", runtime_id: runtime,
    model, thinking_level: thinking, service_tier: tier,
    skills: skills.map((skill) => ({ ...skill, enabled: enabled.includes(skill.name) })).reverse(),
  }))
  const state = { agents, runtimes, skills, writes: [], reads: 0 }
  configure(state)
  const statePath = json(join(dir, "state.json"), state)
  const command = join(dir, "multica fixture")
  writeFileSync(command, `#!/usr/bin/env python3
import json
from pathlib import Path
import sys

path = Path(__file__).with_name("state.json")
state = json.loads(path.read_text())
args = sys.argv[1:]
if args[1:] == ["list", "--output", "json"]:
    table = {"agent": "agents", "runtime": "runtimes", "skill": "skills"}[args[0]]
    if table == "agents":
        state["reads"] += 1
        if state.get("busy_on_read") == state["reads"]:
            state["agents"][0]["status"] = "working"
        path.write_text(json.dumps(state))
    print(json.dumps(state[table]))
elif args[:2] == ["agent", "update"]:
    agent = next(agent for agent in state["agents"] if agent["id"] == args[2])
    flags = {"--model": "model", "--thinking-level": "thinking_level",
             "--service-tier": "service_tier", "--runtime-id": "runtime_id"}
    updates = args[3:]
    if len(updates) % 2 or any(flag not in flags for flag in updates[::2]):
        raise SystemExit(2)
    for flag, value in zip(updates[::2], updates[1::2]):
        agent[flags[flag]] = value
    if "--service-tier" in updates[::2] and agent["service_tier"] and agent["runtime_id"] == "runtime-cursor":
        raise SystemExit(2)
    if state.get("replace_after_update"):
        agent["id"] = "replacement-agent"
    state["writes"].append(args)
    path.write_text(json.dumps(state))
elif args[:3] == ["agent", "skills", "add"] and args[4] == "--skill-ids":
    agent = next(agent for agent in state["agents"] if agent["id"] == args[3])
    agent["skills"].append({"id": args[5], "enabled": True})
    state["writes"].append(args)
    path.write_text(json.dumps(state))
elif args[:3] == ["agent", "skills", "set"] and args[4] == "--skill-ids":
    agent = next(agent for agent in state["agents"] if agent["id"] == args[3])
    agent["skills"] = [{**skill, "enabled": skill["id"] in args[5].split(",")} for skill in state["skills"]]
    state["writes"].append(args)
    path.write_text(json.dumps(state))
else:
    raise SystemExit(3)
`, { mode: 0o700 })
  return { command, state: () => JSON.parse(readFileSync(statePath, "utf8")) }
}

test("provisioning a new map investigator adds only the missing skill once", (t) => {
  const name = "studio-coverage-new"
  const fixture = multicaFixture(t, (state) => {
    state.agents[0].status = "working"
    state.agents.push({ name, status: "idle", id: "new", skills: [{ id: "other", enabled: true }] })
    state.skills.push({ name: "loginom-automation-map", id: "map" })
  })
  const args = ["--multica-cmd", fixture.command, "--map-agent", name]
  assert.equal(run(checkAgents, ...args).status, 1)
  assert.deepEqual(fixture.state().writes, [])
  for (const extra of [["--apply"], ["--apply"], []]) {
    const result = run(checkAgents, ...args, ...extra)
    assert.equal(result.status, 0, result.stderr + result.stdout)
  }
  assert.deepEqual(fixture.state().writes, [["agent", "skills", "add", "new", "--skill-ids", "map"]])
  assert.deepEqual(fixture.state().agents.at(-1).skills.map((skill) => skill.id), ["other", "map"])
})

test("dry-run resolves the Studio profiles through the Multica list commands", (t) => {
  const fixture = multicaFixture(t, (state) => {
    state.agents[4].model = "native-cursor-model"
    state.agents[4].thinking_level = "native-cursor-effort"
  })
  const check = run(checkAgents, "--multica-cmd", fixture.command)
  assert.equal(check.status, 0, check.stderr + check.stdout)
  assert.deepEqual(fixture.state().writes, [])
  assert.equal(fixture.state().reads, 1)
})

test("apply reconciles profile and skills drift, then verifies the resulting configuration", (t) => {
  const fixture = multicaFixture(t, (state) => {
    Object.assign(state.agents[2], {
      model: "old-model", thinking_level: "low", service_tier: "priority", runtime_id: "runtime-cursor",
    })
    state.agents[2].skills.find((skill) => skill.name === "tdd").enabled = false
    state.agents[4].service_tier = "priority"
  })
  const diff = run(checkAgents, "--multica-cmd", fixture.command)
  assert.equal(diff.status, 1, diff.stderr)
  for (const field of ["model", "thinking_level", "service_tier", "runtime_id", "skills"]) {
    assert.match(diff.stdout, new RegExp(`Разработчик Studio.*${field}`))
  }
  assert.deepEqual(fixture.state().writes, [])

  const result = run(checkAgents, "--multica-cmd", fixture.command, "--apply")
  assert.equal(result.status, 0, result.stderr + result.stdout)
  const state = fixture.state()
  assert.equal(state.writes.length, 3)
  assert.deepEqual(state.writes[0], [
    "agent", "update", "agent-2",
    "--model", "gpt-6.2-sol", "--thinking-level", "high", "--service-tier", "default", "--runtime-id", "runtime-runner-3",
  ])
  assert.deepEqual(state.writes[1].slice(0, 5), ["agent", "skills", "set", "agent-2", "--skill-ids"])
  assert.deepEqual(state.writes[2], ["agent", "update", "agent-4", "--service-tier", ""])
  assert.ok(state.reads >= 6, "must recheck agent status before each write and verify afterward")
  const clean = run(checkAgents, "--multica-cmd", fixture.command)
  assert.equal(clean.status, 0, clean.stderr + clean.stdout)
})

test("apply cannot use a synthetic agent list", (t) => {
  const fixture = multicaFixture(t)
  const live = json(join(temp(t), "live.json"), fixture.state().agents)
  const check = run(checkAgents, "--multica-cmd", fixture.command, "--live-json", live, "--apply")
  assert.equal(check.status, 2, check.stderr + check.stdout)
  assert.match(check.stderr, /--apply cannot be used with --live-json/)
  assert.equal(fixture.state().reads, 0)
  assert.deepEqual(fixture.state().writes, [])
})

test("apply refuses to write when a target, skill, runtime or idle status cannot be verified", async (t) => {
  const cases = [
    ["working agent", (state) => { state.agents[5].status = "working" }, /not confirmed idle/],
    ["unknown status", (state) => { delete state.agents[5].status }, /not confirmed idle/],
    ["missing target", (state) => state.agents.pop(), /expected one match, found 0/],
    ["missing skill", (state) => state.skills.pop(), /skill .* expected one match, found 0/],
    ["missing runtime", (state) => state.runtimes.pop(), /runtime .* expected one match, found 0/],
    ["offline runtime", (state) => { state.runtimes[1].status = "offline" }, /runtime is not online/],
  ]
  for (const [name, configure, message] of cases) {
    await t.test(name, (subtest) => {
      const fixture = multicaFixture(subtest, (state) => {
        state.agents[0].service_tier = "priority"
        configure(state)
      })
      const check = run(checkAgents, "--multica-cmd", fixture.command, "--apply")
      assert.equal(check.status, 2, check.stderr + check.stdout)
      assert.match(check.stderr, message)
      assert.deepEqual(fixture.state().writes, [])
    })
  }
})

test("apply rejects a nonempty Cursor tier before writing any profile", (t) => {
  const fixture = multicaFixture(t, (state) => {
    state.agents[0].service_tier = "priority"
  })
  const spec = json(join(temp(t), "agents.json"), [
    { name: "Координатор Studio", provider: "codex", service_tier: "default" },
    { name: "Ревьюер кода Cursor", provider: "cursor", service_tier: "default" },
  ])
  const check = run(checkAgents, "--spec", spec, "--multica-cmd", fixture.command, "--apply")
  assert.equal(check.status, 2, check.stderr + check.stdout)
  assert.deepEqual(fixture.state().writes, [])
  assert.match(check.stderr, /Ревьюер кода Cursor.*service_tier requires provider codex/)
})

test("apply checks idle status again before the separate skills write", (t) => {
  const fixture = multicaFixture(t, (state) => {
    state.agents[2].service_tier = "priority"
    state.agents[2].skills.find((skill) => skill.name === "tdd").enabled = false
    state.busy_on_read = 3
  })
  const check = run(checkAgents, "--multica-cmd", fixture.command, "--apply")
  assert.equal(check.status, 2, check.stderr + check.stdout)
  assert.match(check.stderr, /Координатор Studio.*not confirmed idle/)
  const state = fixture.state()
  assert.equal(state.writes.length, 1)
  assert.deepEqual(state.writes[0].slice(0, 3), ["agent", "update", "agent-2"])
})

test("apply fails when an agent ID changes before readback", (t) => {
  const fixture = multicaFixture(t, (state) => {
    state.agents[2].service_tier = "priority"
    state.replace_after_update = true
  })
  const check = run(checkAgents, "--multica-cmd", fixture.command, "--apply")
  assert.equal(check.status, 2, check.stderr + check.stdout)
  assert.match(check.stderr, /target agent IDs changed/)
})

function tokenEvent(input, cached, output, reasoning) {
  return JSON.stringify({
    type: "event_msg",
    payload: {
      type: "token_count",
      info: {
        total_token_usage: {
          input_tokens: input, cached_input_tokens: cached, output_tokens: output, reasoning_output_tokens: reasoning,
        },
      },
    },
  })
}

test("token report takes only the last valid cumulative usage per rollout", (t) => {
  const dir = temp(t)
  const sessions = join(dir, "lab-3108-fixture/codex-home/sessions/2026/12/03")
  mkdirSync(sessions, { recursive: true })
  writeFileSync(join(sessions, "rollout-fixture.jsonl"), [
    tokenEvent(100, 80, 10, 4), tokenEvent(250, 200, 30, 12), tokenEvent(300, 320, 40, 16),
    '{"type":"event_msg","payload":', "",
  ].join("\n"))
  const result = run(tokenReport, dir, "--since-hours", "0")
  assert.equal(result.status, 0, result.stderr)
  assert.equal(result.stdout.trim(), "input=250 cached=200 uncached=50 output=30 reasoning=12 sessions=1")
  assert.equal(result.stderr, "")
})

test("token report filters by rollout mtime and stays inside the two supported workspace layouts", (t) => {
  const dir = temp(t)
  const workspace = join(dir, "lab-3108-fixture")
  const day = "codex-home/sessions/2026/12/03"
  const addRollout = (parent, name, input) => {
    mkdirSync(parent, { recursive: true })
    const path = join(parent, `${name}.jsonl`)
    writeFileSync(path, tokenEvent(input, 0, 0, 0))
    return path
  }
  addRollout(join(workspace, day), "direct", 10)
  addRollout(join(workspace, "slot", day), "nested", 20)
  const old = addRollout(join(workspace, "slot", day), "old", 30)
  const twoDaysAgo = (Date.now() - 48 * 60 * 60 * 1000) / 1000
  utimesSync(old, twoDaysAgo, twoDaysAgo)
  const unrelated = addRollout(join(dir, "unrelated", day), "unrelated", 100)
  addRollout(join(workspace, "slot", "cache", day), "cache", 200)
  addRollout(join(workspace, "codex-home/sessions/other/12/03"), "undated", 300)
  symlinkSync(join(dir, "unrelated"), join(workspace, "linked-slot"))
  symlinkSync(unrelated, join(workspace, day, "linked.jsonl"))

  const recent = run(tokenReport, dir)
  assert.equal(recent.status, 0, recent.stderr)
  assert.equal(recent.stdout.trim(), "input=30 cached=0 uncached=30 output=0 reasoning=0 sessions=2")
  const all = run(tokenReport, dir, "--since-hours", "0")
  assert.equal(all.status, 0, all.stderr)
  assert.equal(all.stdout.trim(), "input=60 cached=0 uncached=60 output=0 reasoning=0 sessions=3")
})

test("token report rejects a symlink passed as its workspaces root", (t) => {
  const dir = temp(t)
  const target = temp(t)
  const sessions = join(target, "lab-3108-fixture/codex-home/sessions/2026/12/03")
  mkdirSync(sessions, { recursive: true })
  writeFileSync(join(sessions, "rollout-fixture.jsonl"), tokenEvent(10, 0, 0, 0))
  const root = join(dir, "linked-workspaces")
  symlinkSync(target, root)
  const check = run(tokenReport, root)
  assert.equal(check.status, 2, check.stderr + check.stdout)
  assert.match(check.stderr, /workspaces root.*symlink/)
  assert.equal(check.stdout, "")
})

test("sync-studio-skills verifies Git shared reference parity and blind isolation", (t) => {
  const ok = run(syncSkills, "--repo-root", repoRoot, "--check-git")
  assert.equal(ok.status, 0, ok.stderr + ok.stdout)
  const manifest = JSON.parse(ok.stdout)
  for (const rel of ["references/selectors.md", "references/canvas.md", "references/recipes.md"]) {
    assert.equal(
      manifest["loginom-automation-studio"].files[rel],
      manifest["loginom-automation-map"].files[rel],
    )
  }

  const dir = temp(t)
  for (const name of ["loginom-automation-studio", "loginom-automation-map"]) {
    const base = join(dir, ".agents/skills", name)
    mkdirSync(join(base, "references"), { recursive: true })
    writeFileSync(join(base, "SKILL.md"), `---\nname: ${name}\ndescription: test\n---\nbody\n`)
    for (const rel of ["references/selectors.md", "references/canvas.md", "references/recipes.md"]) {
      writeFileSync(join(base, rel), "shared-content\n")
    }
  }
  mkdirSync(join(dir, ".agents/skills/loginom-automation-studio/scripts"), { recursive: true })
  writeFileSync(join(dir, ".agents/skills/loginom-automation-studio/references/connection.md"), "conn\n")
  writeFileSync(join(dir, ".agents/skills/loginom-automation-studio/scripts/studio-mcp.py"), "#!/usr/bin/env python3\n")

  // Drift in shared reference fails until --sync-shared fixes it
  writeFileSync(join(dir, ".agents/skills/loginom-automation-map/references/canvas.md"), "stale\n")
  const drift = run(syncSkills, "--repo-root", dir, "--check-git")
  assert.equal(drift.status, 1)
  assert.match(drift.stderr, /shared reference drift: references\/canvas\.md/)

  const synced = run(syncSkills, "--repo-root", dir, "--sync-shared", "--check-git")
  assert.equal(synced.status, 0, synced.stderr + synced.stdout)

  // Forbidden token in map skill fails blind-safety check
  writeFileSync(join(dir, ".agents/skills/loginom-automation-map/SKILL.md"), "---\nname: loginom-automation-map\ndescription: test\n---\nsee detailed-test-cases\n")
  const leak = run(syncSkills, "--repo-root", dir, "--check-git")
  assert.equal(leak.status, 1)
  assert.match(leak.stderr, /forbidden token 'detailed-test-cases'/)
})

test("sync-studio-skills publishes preserving skill ID, prunes stale files, and verifies readback", (t) => {
  const dir = temp(t)
  const statePath = json(join(dir, "multica-skills.json"), {
    skills: [
      {
        id: "studio-id-keep",
        name: "loginom-automation-studio",
        description: "old",
        content: "old",
        files: [{ id: "stale-file-1", path: "references/old.md", content: "old" }],
      },
      {
        id: "map-id-keep",
        name: "loginom-automation-map",
        description: "old",
        content: "old",
        files: [],
      },
    ],
  })
  const fakeCli = join(dir, "multica-skill-cli")
  writeFileSync(fakeCli, `#!/usr/bin/env python3
import json
from pathlib import Path
import sys

p = Path(${JSON.stringify(statePath)})
state = json.loads(p.read_text())
args = sys.argv[1:]
if args[:2] == ["skill", "list"]:
    print(json.dumps([{"id": s["id"], "name": s["name"], "description": s["description"]} for s in state["skills"]]))
elif args[:2] == ["skill", "get"]:
    s = next(s for s in state["skills"] if s["id"] == args[2])
    print(json.dumps(s))
elif args[:2] == ["skill", "update"]:
    s = next(s for s in state["skills"] if s["id"] == args[2])
    for i in range(3, len(args), 2):
        if args[i] == "--description": s["description"] = args[i + 1]
        elif args[i] == "--content-file": s["content"] = Path(args[i + 1]).read_text()
    p.write_text(json.dumps(state))
    print(json.dumps({"id": s["id"]}))
elif args[:3] == ["skill", "files", "upsert"]:
    s = next(s for s in state["skills"] if s["id"] == args[3])
    rel = args[args.index("--path") + 1]
    body = Path(args[args.index("--content-file") + 1]).read_text()
    s["files"] = [f for f in s["files"] if f["path"] != rel] + [{"id": f"f-{len(s['files'])}", "path": rel, "content": body}]
    p.write_text(json.dumps(state))
    print(json.dumps({"path": rel}))
elif args[:3] == ["skill", "files", "delete"]:
    s = next(s for s in state["skills"] if s["id"] == args[3])
    s["files"] = [f for f in s["files"] if f["id"] != args[4]]
    p.write_text(json.dumps(state))
    print("{}")
else:
    raise SystemExit(3)
`, { mode: 0o700 })

  for (const [skill, keepId] of [["loginom-automation-studio", "studio-id-keep"], ["loginom-automation-map", "map-id-keep"]]) {
    const pub = run(syncSkills, "--repo-root", repoRoot, "--multica-cmd", fakeCli, "--publish", skill)
    assert.equal(pub.status, 0, pub.stderr + pub.stdout)
    assert.equal(JSON.parse(pub.stdout).id, keepId)
  }
  const verify = run(syncSkills, "--repo-root", repoRoot, "--multica-cmd", fakeCli, "--verify-multica")
  assert.equal(verify.status, 0, verify.stderr + verify.stdout)
  const finalState = JSON.parse(readFileSync(statePath, "utf8"))
  assert.equal(finalState.skills[0].files.some((f) => f.path === "references/old.md"), false)
})
