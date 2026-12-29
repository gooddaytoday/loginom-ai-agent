import assert from "node:assert/strict"
import { spawn, spawnSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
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
  const env = { ...process.env }
  delete env.STUDIO_ATTEMPT_SLOTS
  const attempts = [1, 2, 3, 4].map((n) => {
    const marker = join(root, `started-${n}`)
    const child = spawn(wrapper, [root, "10", "--", "bash", "-c", `
      sleep 30 &
      printf '%s\n' "$ATTEMPT_DIR" "$!" > "$1"
      wait
    `, "fixture", marker], { stdio: "ignore", env })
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

test("STUDIO_ATTEMPT_SLOTS=3 admits three attempts and blocks a fourth until release", async (t) => {
  const root = fixture(t)
  const attempts = [1, 2, 3, 4].map((n) => {
    const marker = join(root, `started-s3-${n}`)
    const child = spawn(wrapper, [root, "10", "--", "bash", "-c", `
      sleep 30 &
      printf '%s\n' "$ATTEMPT_DIR" "$!" > "$1"
      wait
    `, "fixture", marker], { stdio: "ignore", env: { ...process.env, STUDIO_ATTEMPT_SLOTS: "3" } })
    const done = once(child, "exit")
    t.after(() => child.kill())
    return { child, done, marker }
  })
  const running = async (count) => {
    for (let n = 0; n < 100; n++) {
      const started = attempts.filter((attempt) => existsSync(attempt.marker))
      assert.ok(started.length <= count, "more than allowed attempts started before a slot was released")
      if (started.length === count) return started
      await delay(20)
    }
    assert.fail(`${count} attempts did not start`)
  }
  const started = await running(3)
  await delay(120)
  assert.deepEqual(await running(3), started)
  assert.equal(existsSync(join(root, "locks", "slot-3.lock")), true)
  const waiting = attempts.find((attempt) => !started.includes(attempt))
  const [attempt, pid] = readFileSync(started[2].marker, "utf8").trim().split("\n")
  started[2].child.kill()
  assert.deepEqual(await started[2].done, [143, null])
  assert.equal(alive(pid), false)
  assert.equal(existsSync(attempt), false)
  assert.ok((await running(4)).includes(waiting))
  for (const active of [started[0], started[1], waiting]) {
    active.child.kill()
    assert.deepEqual(await active.done, [143, null])
  }
})

test("invalid STUDIO_ATTEMPT_SLOTS fails closed without spawning the command", (t) => {
  const root = fixture(t)
  for (const bad of ["", "0", "-1", "abc", "9"]) {
    const marker = join(root, `ran-${bad || "empty"}`)
    const res = spawnSync(wrapper, [root, "5", "--", "bash", "-c", 'touch "$1"', "fixture", marker], {
      encoding: "utf8",
      timeout: 5000,
      env: { ...process.env, STUDIO_ATTEMPT_SLOTS: bad },
    })
    assert.equal(res.status, 2, `expected exit 2 for STUDIO_ATTEMPT_SLOTS=${JSON.stringify(bad)}: ${res.stderr}`)
    assert.equal(existsSync(marker), false, `child spawned for STUDIO_ATTEMPT_SLOTS=${JSON.stringify(bad)}`)
  }
})

test("strict env allowlist strips MULTICA and unrelated secrets while keeping allowlisted vars", (t) => {
  const root = fixture(t)
  const fakeHome = join(root, "fake-home")
  const qaDir = join(fakeHome, ".local", "share", "studio-qa")
  mkdirSync(qaDir, { recursive: true })
  const studioConfig = join(qaDir, "shared-18500-qa-r7.json")
  writeFileSync(studioConfig, "{}")
  const result = spawnSync(wrapper, [root, "5", "--", "node", "-e", `
    console.log(JSON.stringify({
      keys: Object.keys(process.env).sort(),
      httpProxy: process.env.HTTP_PROXY,
      noProxy: process.env.NO_PROXY,
      studioConfig: process.env.STUDIO_CONFIG,
      xsdPaths: [
        process.env.STUDIO_XSD_PATH,
        process.env.STUDIO_XSD_SECOND_PATH,
        process.env.STUDIO_XSD_THIRD_PATH,
      ],
      restQaCert: process.env.STUDIO_REST_QA_CERT_PATH,
      restQaKey: process.env.STUDIO_REST_QA_KEY_PATH,
      browser: process.env.LOGINOM_DOCK_TEST_BROWSER,
      pure: process.env.LOGINOM_AI_AGENT_PURE,
    }))
  `], {
    encoding: "utf8",
    timeout: 5000,
    env: {
      PATH: process.env.PATH,
      HOME: fakeHome,
      HTTP_PROXY: "http://127.0.0.1:2080",
      NO_PROXY: "localhost,127.0.0.1",
      STUDIO_CONFIG: studioConfig,
      STUDIO_XSD_PATH: "/qa-r7/first.xsd",
      STUDIO_XSD_SECOND_PATH: "/qa-r7/second.xsd",
      STUDIO_XSD_THIRD_PATH: "/qa-r7/third.xsd",
      STUDIO_REST_QA_CERT_PATH: "/qa-r7/client.crt",
      STUDIO_REST_QA_KEY_PATH: "/qa-r7/client.key",
      LOGINOM_DOCK_TEST_BROWSER: "/opt/browser/chrome",
      LOGINOM_AI_AGENT_PURE: "1",
      MULTICA_CLI_PATH: "/opt/multica/bin/multica",
      MULTICA_ISSUE_ID: "LAB-8116",
      MULTICA_API_TOKEN: "synthetic-multica-token",
      MULTICA_SERVER_URL: "https://multica.invalid",
      CODEX_THREAD_ID: "thread-123",
      GH_TOKEN: "synthetic-gh-token",
      BW_SESSION: "synthetic-bw-session",
      DEBUG: "*",
      UNRELATED_SECRET: "synthetic-secret",
    },
  })
  assert.ifError(result.error)
  assert.equal(result.status, 0, result.stderr)
  const data = JSON.parse(result.stdout)
  for (const forbidden of [
    "MULTICA_CLI_PATH",
    "MULTICA_ISSUE_ID",
    "MULTICA_API_TOKEN",
    "MULTICA_SERVER_URL",
    "CODEX_THREAD_ID",
    "GH_TOKEN",
    "BW_SESSION",
    "DEBUG",
    "UNRELATED_SECRET",
  ]) {
    assert.equal(data.keys.includes(forbidden), false, `leaked ${forbidden}`)
  }
  assert.equal(data.httpProxy, "http://127.0.0.1:2080")
  assert.equal(data.noProxy, "localhost,127.0.0.1")
  assert.equal(data.studioConfig, studioConfig)
  assert.deepEqual(data.xsdPaths, ["/qa-r7/first.xsd", "/qa-r7/second.xsd", "/qa-r7/third.xsd"])
  assert.equal(data.restQaCert, "/qa-r7/client.crt")
  assert.equal(data.restQaKey, "/qa-r7/client.key")
  assert.equal(data.browser, "/opt/browser/chrome")
  assert.equal(data.pure, "1")
})

test("--pass-env forwards explicit custom env var and rejects MULTICA or reserved keys", (t) => {
  const root = fixture(t)
  const ok = spawnSync(wrapper, [root, "5", "--pass-env", "QA_SHELL_ENV_PRESERVED", "--", "node", "-e", `
    console.log(JSON.stringify({
      preserved: process.env.QA_SHELL_ENV_PRESERVED,
      hasMultica: Object.keys(process.env).some((k) => k.toUpperCase().startsWith("MULTICA_")),
    }))
  `], {
    encoding: "utf8",
    timeout: 5000,
    env: {
      PATH: process.env.PATH,
      HOME: root,
      QA_SHELL_ENV_PRESERVED: "ok",
      MULTICA_ISSUE_ID: "LAB-8116",
    },
  })
  assert.ifError(ok.error)
  assert.equal(ok.status, 0, ok.stderr)
  assert.deepEqual(JSON.parse(ok.stdout), { preserved: "ok", hasMultica: false })

  for (const badName of ["MULTICA_ISSUE_ID", "multica_token", "LOGINOM_AI_AGENT_CLI_PROFILE", "ATTEMPT_DIR"]) {
    const res = spawnSync(wrapper, [root, "5", "--pass-env", badName, "--", "true"], {
      encoding: "utf8",
      timeout: 5000,
    })
    assert.equal(res.status, 2, `expected exit 2 for ${badName}, got ${res.status}: ${res.stderr}`)
  }
})

test("command args reject LAB-* .lgp names and accept neutral .lgp names", (t) => {
  const root = fixture(t)
  for (const badArg of [
    "/qa-r7/LAB-8116-B3-1735.lgp",
    "copy-lab-42.lgp",
    "LAB-8116.lgp.",
    "`LAB-8116.lgp`",
    "«LAB-8116.lgp»",
    "LAB-8116.lgp?",
  ]) {
    const marker = join(root, "ran-bad")
    const res = spawnSync(wrapper, [root, "5", "--", "bash", "-c", `touch "$1"`, "fixture", marker, badArg], {
      encoding: "utf8",
      timeout: 5000,
    })
    assert.equal(res.status, 2, `${badArg}: ${res.stderr}`)
    assert.equal(existsSync(marker), false, `child spawned for ${badArg}`)
  }
  const ok = spawnSync(wrapper, [root, "5", "--", "echo", "/qa-r7/qa-shell-env-b3-1735.lgp"], {
    encoding: "utf8",
    timeout: 5000,
  })
  assert.equal(ok.status, 0, ok.stderr)
})

test("blocks $HOME/.config/loginom-studio/* via STUDIO_CONFIG, symlink, and command args", (t) => {
  const root = fixture(t)
  const fakeHome = join(root, "fake-home")
  const forbiddenDir = join(fakeHome, ".config", "loginom-studio")
  const forbiddenFile = join(forbiddenDir, "designer.json")
  const symlinkPath = join(root, "innocent.json")
  const qaDir = join(fakeHome, ".local", "share", "studio-qa")
  const allowedFile = join(qaDir, "shared-18500-qa-r7.json")
  mkdirSync(forbiddenDir, { recursive: true })
  mkdirSync(qaDir, { recursive: true })
  writeFileSync(forbiddenFile, "{}")
  writeFileSync(allowedFile, "{}")
  symlinkSync(forbiddenFile, symlinkPath)

  const envBase = { PATH: process.env.PATH, HOME: fakeHome }
  for (const [label, args, extraEnv, extraFlags] of [
    ["direct STUDIO_CONFIG", ["bash", "-c", 'touch "$1"', "f", join(root, "s1")], { STUDIO_CONFIG: forbiddenFile }, []],
    ["symlink STUDIO_CONFIG", ["bash", "-c", 'touch "$1"', "f", join(root, "s2")], { STUDIO_CONFIG: symlinkPath }, []],
    ["arg absolute path", ["bash", "-c", 'touch "$1"', "f", join(root, "s3"), forbiddenFile], {}, []],
    ["arg relative path", ["bash", "-c", 'touch "$1"', "f", join(root, "s4"), ".config/loginom-studio/designer.json"], {}, []],
    ["--flag=symlink arg", ["bash", "-c", 'touch "$1"', "f", join(root, "s5"), `--config=${symlinkPath}`], {}, []],
    ["--pass-env direct", ["bash", "-c", 'touch "$1"', "f", join(root, "s6")], { CUSTOM_CFG: forbiddenFile }, ["--pass-env", "CUSTOM_CFG"]],
    ["--pass-env symlink", ["bash", "-c", 'touch "$1"', "f", join(root, "s7")], { CUSTOM_CFG: symlinkPath }, ["--pass-env", "CUSTOM_CFG"]],
  ]) {
    const res = spawnSync(wrapper, [root, "5", ...extraFlags, "--", ...args], {
      encoding: "utf8",
      timeout: 5000,
      env: { ...envBase, ...extraEnv },
    })
    assert.equal(res.status, 2, `${label}: ${res.stderr}`)
  }
  for (const marker of ["s1", "s2", "s3", "s4", "s5", "s6", "s7"]) {
    assert.equal(existsSync(join(root, marker)), false, `child spawned for ${marker}`)
  }

  const ok = spawnSync(wrapper, [root, "5", "--", "echo", allowedFile], {
    encoding: "utf8",
    timeout: 5000,
    env: { ...envBase, STUDIO_CONFIG: allowedFile },
  })
  assert.equal(ok.status, 0, ok.stderr)
})
