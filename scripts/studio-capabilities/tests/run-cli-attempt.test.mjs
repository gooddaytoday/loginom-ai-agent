import assert from "node:assert/strict"
import { spawn, spawnSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { once } from "node:events"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import test from "node:test"
import { setTimeout as delay } from "node:timers/promises"

const wrapper = fileURLToPath(new URL("../run-cli-attempt.sh", import.meta.url))

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "attempt-test-"))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  return root
}

function alive(pid) {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8")
    return stat.slice(stat.lastIndexOf(")") + 2, stat.lastIndexOf(")") + 3) !== "Z"
  } catch (error) {
    if (error.code === "ENOENT") return false
    throw error
  }
}

test("timeout stops the private process group and removes its isolated directories", (t) => {
  const root = fixture(t)
  const marker = join(root, "attempt.txt")
  const result = spawnSync(wrapper, [root, "1", "--", "bash", "-c", `
    test -d "$XDG_CONFIG_HOME" && test -d "$XDG_DATA_HOME" && test -d "$TMPDIR" || exit 23
    sleep 30 &
    printf '%s\n' "$ATTEMPT_DIR" "$XDG_CONFIG_HOME" "$XDG_DATA_HOME" "$TMPDIR" "$!" > "$1"
    wait
  `, "fixture", marker], { encoding: "utf8", timeout: 5000 })
  assert.ifError(result.error)
  const [attempt, config, data, temp, pid] = readFileSync(marker, "utf8").trim().split("\n")
  assert.equal(result.status, 124, result.stderr)
  assert.match(result.stderr, /io-pressure-start:/)
  assert.ok(attempt.startsWith(`${root}/attempts/`))
  for (const dir of [config, data, temp]) assert.ok(dir.startsWith(`${attempt}/`))
  assert.equal(existsSync(attempt), false)
  assert.equal(alive(pid), false)
})

test("the attempt overrides an inherited explicit CLI profile", (t) => {
  const root = fixture(t)
  const inherited = join(root, "persistent-profile")
  mkdirSync(inherited)
  const result = spawnSync(wrapper, [root, "5", "--", "bash", "-c", `
    mkdir -p "$LOGINOM_AI_AGENT_CLI_PROFILE" || exit 23
    printf '%s\\n' "$ATTEMPT_DIR" "$LOGINOM_AI_AGENT_CLI_PROFILE"
  `], { encoding: "utf8", timeout: 5000, env: { ...process.env, LOGINOM_AI_AGENT_CLI_PROFILE: inherited } })
  assert.ifError(result.error)
  assert.equal(result.status, 0, result.stderr)
  const [attempt, profile] = result.stdout.trim().split("\n")
  assert.ok(profile.startsWith(`${attempt}/`), profile)
  assert.equal(existsSync(profile), false)
  assert.equal(existsSync(inherited), true)
})

test("leader exit cleans up detached descendants and preserves the command exit status", (t) => {
  const root = fixture(t)
  const marker = join(root, "detached.txt")
  const other = spawn("sleep", ["30"], { detached: true, stdio: "ignore" })
  t.after(() => other.kill())
  const result = spawnSync(wrapper, [root, "5", "--", "bash", "-c", `
    setsid bash -c 'printf "%s\\n" "$$" "$ATTEMPT_DIR" > "$1"; exec sleep 30' fixture "$1" >/dev/null 2>&1 &
    until test -s "$1"; do sleep .02; done
    exit 17
  `, "fixture", marker], { encoding: "utf8", timeout: 5000 })
  assert.ifError(result.error)
  const [pid, attempt] = readFileSync(marker, "utf8").trim().split("\n")
  t.after(() => { if (alive(pid)) process.kill(Number(pid)) })
  assert.equal(result.status, 17, result.stderr)
  assert.equal(existsSync(attempt), false)
  assert.equal(alive(pid), false)
  assert.equal(alive(other.pid), true)
})

for (const fault of ["adopted child cannot exit", "leader cannot exit", "signal denied", "children file missing"]) test(`cleanup returns the timeout and releases its slot when ${fault}`, (t) => {
  const root = fixture(t)
  const marker = join(root, "stuck.txt")
  writeFileSync(join(root, "sitecustomize.py"), `
import os, signal, time
from pathlib import Path

def killpg(pgid, sig, send=os.killpg, clock=time.monotonic):
    if "${fault}" != "leader cannot exit":
        send(pgid, sig)
    if sig == signal.SIGKILL:
        start = clock()
        time.monotonic = lambda: start + 100 * (clock() - start)

os.killpg = killpg
def kill(pid, sig):
    if "${fault}" == "signal denied":
        raise PermissionError("fixture denied signal")
    # The fixture child models a pending SIGKILL.

os.kill = kill

if "${fault}" == "children file missing":
    def read_text(path, *args, read=Path.read_text, **kwargs):
        if path.name == "children":
            raise FileNotFoundError("fixture children unavailable")
        return read(path, *args, **kwargs)

    Path.read_text = read_text
`)
  const writeMarkerAndWait = 'printf "%s\\n" "$$" "$ATTEMPT_DIR" > "$1"; exec sleep 30'
  const command = fault === "leader cannot exit"
    ? `exec >/dev/null 2>&1; ${writeMarkerAndWait}`
    : `setsid bash -c '${writeMarkerAndWait}' fixture "$1" >/dev/null 2>&1 & wait`
  const result = spawnSync(wrapper, [root, "1", "--", "bash", "-c", command, "fixture", marker], {
    encoding: "utf8", timeout: 5000, killSignal: "SIGKILL", env: { ...process.env, PYTHONPATH: root },
  })
  const [pid, attempt] = readFileSync(marker, "utf8").trim().split("\n")
  t.after(() => { if (alive(pid)) process.kill(Number(pid)) })
  assert.ifError(result.error)
  assert.equal(result.status, 124, result.stderr)
  if (fault === "children file missing") {
    assert.match(result.stderr, /fixture children unavailable/)
    assert.match(result.stderr, /cleanup deadline.*unknown/)
  } else {
    assert.match(result.stderr, new RegExp(`cleanup deadline.*${pid}`))
  }
  if (fault === "signal denied") assert.match(result.stderr, /fixture denied signal/)
  assert.ok(alive(pid))
  assert.equal(existsSync(attempt), false)
  assert.equal(spawnSync("flock", ["-n", join(root, "locks", "slot-1.lock"), "true"]).status, 0)
})

test("two slots admit at most two attempts and release a slot after SIGTERM", async (t) => {
  const root = fixture(t)
  const attempts = [1, 2, 3, 4].map((n) => {
    const marker = join(root, `started-${n}`)
    const child = spawn(wrapper, [root, "10", "--", "bash", "-c", `
      sleep 30 &
      printf '%s\n' "$ATTEMPT_DIR" "$!" > "$1"
      wait
    `, "fixture", marker], { stdio: "ignore" })
    const done = once(child, "exit")
    t.after(() => child.kill())
    return { child, done, marker }
  })
  const running = async (count) => {
    for (let n = 0; n < 100; n++) {
      const started = attempts.filter((attempt) => existsSync(attempt.marker))
      assert.ok(started.length <= count, "more than two attempts started before a slot was released")
      if (started.length === count) return started
      await delay(20)
    }
    assert.fail(`${count} attempts did not start`)
  }
  const started = await running(2)
  await delay(120)
  assert.deepEqual(await running(2), started)
  const waiting = attempts.filter((attempt) => !started.includes(attempt))
  waiting[0].child.kill()
  assert.deepEqual(await waiting[0].done, [143, null])
  const [attempt, pid] = readFileSync(started[1].marker, "utf8").trim().split("\n")
  started[1].child.kill()
  assert.deepEqual(await started[1].done, [143, null])
  assert.equal(alive(pid), false)
  assert.equal(existsSync(attempt), false)
  assert.ok((await running(3)).includes(waiting[1]))
  for (const active of [started[0], waiting[1]]) {
    active.child.kill()
    assert.deepEqual(await active.done, [143, null])
  }
})
