import assert from "node:assert/strict"
import { spawn, spawnSync } from "node:child_process"
import { once } from "node:events"
import { chmodSync, closeSync, copyFileSync, existsSync, ftruncateSync, mkdirSync, mkdtempSync, openSync, readFileSync, readlinkSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync, writeSync } from "node:fs"
import { hostname, tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import test from "node:test"

const hygiene = fileURLToPath(new URL("../hygiene.sh", import.meta.url))
const daysAgo = (days) => Date.now() - days * 86_400_000
const writeJson = (path, data) => writeFileSync(path, JSON.stringify(data))

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "hygiene-test-"))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  return root
}

function run(root, ...args) {
  const result = spawnSync(hygiene, [root, ...args], { encoding: "utf8", timeout: 15_000 })
  assert.ifError(result.error)
  assert.equal(result.status, 0, result.stderr)
  return result.stdout
}

async function lock(t, path) {
  const holder = spawn("flock", ["-n", path, "bash", "-c", "printf 'locked'; read -r"], {
    stdio: ["pipe", "pipe", "inherit"],
  })
  const done = once(holder, "exit")
  t.after(async () => { holder.stdin.end(); await done })
  assert.equal(String((await once(holder.stdout, "data"))[0]), "locked")
}

test("workspace retention belongs to Multica even when an old task lock is idle", (t) => {
  const root = fixture(t)
  const workspace = join(root, "workspaces", "lab-fixture", "completed")
  mkdirSync(workspace, { recursive: true })
  const taskLock = join(workspace, ".task_lock")
  writeFileSync(taskLock, "")
  const completed_at = new Date(daysAgo(8)).toISOString().replace("Z", "123456Z")
  writeJson(join(workspace, ".gc_meta.json"), { kind: "issue", completed_at })
  const inode = statSync(taskLock).ino
  assert.ok(!run(root, "--dry-run").includes(workspace))
  run(root)
  assert.equal(statSync(taskLock).ino, inode)
})

test("run retention uses finished results and preserves active and unrecognized directories", async (t) => {
  const root = fixture(t)
  const liveWorker = spawn("sleep", ["30"], { stdio: "ignore" })
  const liveDone = once(liveWorker, "exit")
  t.after(async () => { liveWorker.kill(); await liveDone })
  const exitedWorker = spawnSync("true")
  assert.equal(exitedWorker.status, 0)
  const runCheck = (name, finished, pid, options = {}) => {
    const path = join(root, options.runs ?? "runs", name)
    mkdirSync(path, { recursive: true })
    writeJson(join(path, "request.json"), { out: options.matchingRequest === false ? root : path })
    writeJson(join(path, "worker.json"), { pid })
    writeJson(join(path, "results.json"), { finished })
    return path
  }
  const expired = runCheck("old", daysAgo(31) / 1000, exitedWorker.pid)
  const fresh = runCheck("fresh", daysAgo(1) / 1000, exitedWorker.pid)
  const active = runCheck("active", daysAgo(31) / 1000, liveWorker.pid)
  const unfinished = runCheck("unfinished", undefined, exitedWorker.pid)
  const unrelated = runCheck("unrelated", daysAgo(31) / 1000, exitedWorker.pid, { matchingRequest: false })
  const malformed = runCheck("malformed", daysAgo(31) / 1000, null)
  const cache = { runs: "home/.cache/loginom-runs" }
  const cachedExpired = runCheck("old", daysAgo(31) / 1000, exitedWorker.pid, cache)
  const cachedActive = runCheck("active", daysAgo(31) / 1000, liveWorker.pid, cache)
  const protectedPaths = [fresh, active, cachedActive, unfinished, unrelated, malformed]
  const preview = run(root, "--dry-run")
  for (const path of [expired, cachedExpired]) {
    assert.ok(preview.includes(path), path)
    assert.equal(existsSync(path), true)
  }
  run(root)
  assert.equal(existsSync(expired), false)
  assert.equal(existsSync(cachedExpired), false)
  for (const path of protectedPaths) assert.equal(existsSync(path), true, path)
})

test("run retention preserves reports reached through a symlinked cache", (t) => {
  const root = fixture(t)
  mkdirSync(join(root, "home"))
  symlinkSync(fixture(t), join(root, "home", ".cache"))
  const runDirectory = join(root, "home", ".cache", "loginom-runs", "old")
  mkdirSync(runDirectory, { recursive: true })
  const exitedWorker = spawnSync("true")
  assert.equal(exitedWorker.status, 0)
  writeJson(join(runDirectory, "request.json"), { out: runDirectory })
  writeJson(join(runDirectory, "worker.json"), { pid: exitedWorker.pid })
  writeJson(join(runDirectory, "results.json"), { finished: daysAgo(31) / 1000 })
  assert.equal(run(root, "--dry-run"), "")
  run(root)
  assert.ok(existsSync(runDirectory))
})

function git(repo, ...args) {
  const result = spawnSync("git", ["-C", repo, ...args], { encoding: "utf8", timeout: 15_000 })
  assert.ifError(result.error)
  assert.equal(result.status, 0, result.stderr)
  return result.stdout.trim()
}

test("worktree pruning previews stale registrations and preserves live checkouts", (t) => {
  const root = fixture(t)
  const repo = join(root, "repo")
  mkdirSync(repo)
  git(repo, "init", "-q")
  git(repo, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "--allow-empty", "-qm", "fixture")
  const stale = join(root, "stale")
  const live = join(root, "live")
  for (const worktree of [stale, live]) git(repo, "worktree", "add", "--quiet", "--detach", worktree, "HEAD")
  rmSync(stale, { recursive: true })
  const registration = join(repo, ".git", "worktrees", "stale", "gitdir")
  const expired = new Date(daysAgo(120))
  utimesSync(registration, expired, expired)
  assert.ok(run(root, "--dry-run").includes("worktrees/stale"))
  assert.equal(existsSync(registration), true)
  const unrelated = join(root, "unrelated")
  mkdirSync(unrelated)
  symlinkSync(repo, join(unrelated, "repo"))
  run(unrelated)
  assert.equal(existsSync(registration), true)
  run(root)
  assert.equal(existsSync(registration), false)
  assert.equal(git(live, "status", "--porcelain"), "")
  assert.ok(git(repo, "worktree", "list").includes(live))
})

test("cache eviction keeps the newest builds, live runs, locks and dirty worktrees", async (t) => {
  const root = fixture(t)
  const repo = join(root, "repo")
  mkdirSync(repo)
  git(repo, "init", "-q")
  const commit = () => {
    git(repo, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "--allow-empty", "-qm", "fixture")
    return git(repo, "rev-parse", "HEAD")
  }
  const cache = join(root, "home", ".cache", "loginom-run-check", hostname())
  const build = (sha, age) => {
    const path = join(cache, sha)
    mkdirSync(join(path, "cli"), { recursive: true })
    const manifest = join(path, "cli", "cli-manifest.json")
    writeJson(manifest, { metadata: { sourceCommit: sha, sourceDirty: false } })
    utimesSync(manifest, new Date(daysAgo(age)), new Date(daysAgo(age)))
    writeFileSync(join(path, "prepare.lock"), "")
    return path
  }
  const oldHead = commit()
  const old = build(oldHead, 10)
  git(repo, "worktree", "add", "--quiet", "--detach", join(old, "source"), oldHead)
  const dirtyHead = commit()
  const dirty = build(dirtyHead, 9)
  git(repo, "worktree", "add", "--quiet", "--detach", join(dirty, "source"), dirtyHead)
  writeFileSync(join(dirty, "source", "keep.txt"), "manual changes")
  const locked = build("1".repeat(40), 8)
  await lock(t, join(locked, "prepare.lock"))
  const newest = [2, 3, 4].map((n) => build(String(n).repeat(40), n))
  const foreign = join(cache, "maintenance", "cli")
  mkdirSync(foreign, { recursive: true })

  const runner = join(root, "run-check.py")
  writeFileSync(runner, "import sys\nprint('running', flush=True)\nsys.stdin.read()\n")
  const busy = spawn("python3", [runner, "_worker"], {
    stdio: ["pipe", "pipe", "inherit"],
    env: { ...process.env, HOME: join(root, "home") },
  })
  const busyDone = once(busy, "exit")
  t.after(async () => { busy.stdin.end(); await busyDone })
  assert.equal(String((await once(busy.stdout, "data"))[0]).trim(), "running")
  run(root)
  assert.equal(existsSync(join(old, "cli")), true)
  busy.stdin.end()
  assert.deepEqual(await busyDone, [0, null])

  const dryRun = run(root, "--dry-run")
  assert.ok(dryRun.includes(old), dryRun)
  assert.equal(existsSync(join(old, "cli")), true)
  assert.ok(git(repo, "worktree", "list").includes(join(old, "source")))
  run(root)
  assert.equal(existsSync(join(old, "cli")), false)
  assert.equal(existsSync(join(old, "source")), false)
  assert.equal(existsSync(join(old, "prepare.lock")), true)
  assert.ok(!git(repo, "worktree", "list").includes(join(old, "source")))
  assert.equal(existsSync(join(dirty, "source", "keep.txt")), true)
  for (const dir of [dirty, locked, ...newest]) assert.equal(existsSync(join(dir, "cli")), true)
  assert.equal(existsSync(foreign), true)
})

test("cache eviction reclaims abandoned incomplete and source-dirty artifacts", async (t) => {
  const root = fixture(t)
  const repo = join(root, "repo")
  mkdirSync(repo)
  git(repo, "init", "-q")
  writeFileSync(join(repo, ".gitignore"), "node_modules/\n")
  git(repo, "add", ".gitignore")
  const cache = join(root, "home", ".cache", "loginom-run-check", hostname())
  const build = (age, { manifest, dirty = false, marker = true } = {}) => {
    git(repo, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "--allow-empty", "-qm", "fixture")
    const sha = git(repo, "rev-parse", "HEAD")
    const path = join(cache, sha)
    const cli = join(path, "cli")
    const source = join(path, "source")
    mkdirSync(cli, { recursive: true })
    git(repo, "worktree", "add", "--quiet", "--detach", source, sha)
    mkdirSync(join(source, "node_modules"))
    writeFileSync(join(source, "node_modules", "dependency"), "interrupted install")
    if (dirty) writeFileSync(join(source, "manual.txt"), "do not remove")
    writeFileSync(join(cli, "artifact"), "incomplete")
    if (typeof manifest === "boolean") writeJson(join(cli, "cli-manifest.json"), { metadata: { sourceCommit: sha, sourceDirty: manifest } })
    if (marker) writeFileSync(join(path, "prepare.lock"), "")
    const old = new Date(daysAgo(age))
    for (const dir of [path, cli, source, join(path, "prepare.lock"), join(cli, "cli-manifest.json")]) {
      if (existsSync(dir)) utimesSync(dir, old, old)
    }
    return path
  }
  const incomplete = build(10)
  const badManifest = build(9, { manifest: true })
  const dirty = build(8, { dirty: true })
  const locked = build(8)
  await lock(t, join(locked, "prepare.lock"))
  const fresh = build(1)
  const unmarked = build(10, { marker: false })
  const valid = build(15, { manifest: false })
  const foreign = join(cache, "maintenance", "cli")
  mkdirSync(foreign, { recursive: true })
  writeFileSync(join(cache, "maintenance", "prepare.lock"), "")
  const inode = statSync(join(incomplete, "prepare.lock")).ino

  const preview = run(root, "--dry-run")
  for (const path of [incomplete, badManifest]) {
    assert.ok(preview.includes(`worktree remove ${join(path, "source")}`), preview)
    assert.ok(existsSync(join(path, "source")))
  }
  run(root)
  for (const path of [incomplete, badManifest]) {
    assert.equal(existsSync(join(path, "cli")), false)
    assert.equal(existsSync(join(path, "source")), false)
    assert.ok(existsSync(join(path, "prepare.lock")))
  }
  assert.equal(statSync(join(incomplete, "prepare.lock")).ino, inode)
  assert.equal(readFileSync(join(dirty, "source", "manual.txt"), "utf8"), "do not remove")
  for (const path of [dirty, locked, fresh, unmarked, valid]) assert.ok(existsSync(join(path, "cli")), path)
  assert.ok(existsSync(foreign))
})

test("log rotation preserves the open append inode and dry-run preserves both files", (t) => {
  const root = fixture(t)
  const log = join(root, "runs", "multica.log")
  mkdirSync(join(root, "runs"))
  const append = openSync(log, "a")
  t.after(() => closeSync(append))
  const threshold = 50 * 1024 * 1024
  ftruncateSync(append, threshold)
  writeSync(append, "previous\n")
  const initial = statSync(log)
  assert.ok(run(root, "--dry-run").includes(log))
  assert.equal(statSync(log).size, initial.size)
  assert.equal(existsSync(`${log}.1`), false)
  run(root)
  assert.equal(statSync(log).ino, initial.ino)
  assert.equal(statSync(log).size, 0)
  assert.equal(statSync(`${log}.1`).size, initial.size)
  writeSync(append, "current\n")
  assert.equal(readFileSync(log, "utf8"), "current\n")
  run(root)
  assert.equal(statSync(`${log}.1`).size, initial.size)
})

test("live Chrome keeps a finished run even after its reporting TTL", async (t) => {
  const root = fixture(t)
  const directory = join(root, "home", ".cache", "loginom-runs", "finished")
  const temporary = join(directory, "tmp")
  const profile = join(temporary, "lbwQwerty")
  const foreign = join(root, "outside", "lbwQwerty")
  mkdirSync(profile, { recursive: true })
  mkdirSync(foreign, { recursive: true })
  const chrome = join(root, "chrome")
  const python = spawnSync("python3", ["-c", "import sys; print(sys.executable)"], { encoding: "utf8" })
  assert.equal(python.status, 0, python.stderr)
  copyFileSync(python.stdout.trim(), chrome)
  chmodSync(chrome, 0o700)
  const launcher = spawnSync("python3", ["-c", `
import subprocess, sys
for profile in sys.argv[2:]:
    p = subprocess.Popen([sys.argv[1], "-c", "import signal; signal.pause()", "--user-data-dir=" + profile], start_new_session=True, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    print(p.pid)
`, chrome, profile, foreign], { encoding: "utf8", env: { ...process.env, TMPDIR: root } })
  assert.equal(launcher.status, 0, launcher.stderr)
  const [ours, other] = launcher.stdout.trim().split("\n").map(Number)
  t.after(() => {
    for (const pid of [ours, other]) {
      try {
        if ([chrome, `${chrome} (deleted)`].includes(readlinkSync(`/proc/${pid}/exe`))) process.kill(pid)
      } catch (error) {
        if (error.code !== "ENOENT" && error.code !== "ESRCH") throw error
      }
    }
  })
  const assertRunning = (pid) => {
    assert.equal(readlinkSync(`/proc/${pid}/exe`), chrome)
    const status = readFileSync(`/proc/${pid}/status`, "utf8")
    assert.notEqual(Number(status.match(/^PPid:\s+(\d+)$/m)[1]), launcher.pid)
  }
  assertRunning(ours)
  assertRunning(other)
  writeJson(join(directory, "request.json"), { out: directory })
  writeJson(join(directory, "worker.json"), { pid: launcher.pid })
  writeJson(join(directory, "results.json"), { finished: daysAgo(31) / 1000 })
  assert.equal(run(root, "--dry-run"), "")
  assert.equal(run(root), "")
  assert.equal(existsSync(directory), true)
  assertRunning(ours)
  assertRunning(other)

  process.kill(ours)
  const proc = `/proc/${ours}`
  for (let n = 0; existsSync(proc) && n < 100; n++) await new Promise((resolve) => setTimeout(resolve, 20))
  assert.equal(existsSync(proc), false)
  run(root)
  assert.equal(existsSync(directory), false)
  assertRunning(other)
})

function pythonFixture(t, source) {
  const root = fixture(t)
  const result = spawnSync("python3", ["-c", `
import json, os, subprocess, sys, time
from pathlib import Path
script = Path(sys.argv[1])
handlers = {}
exec(compile("\\n".join(script.read_text().splitlines()[2:-2]), str(script), "exec"), handlers)
root = Path(sys.argv[2])
${source}
`, hygiene, root], { encoding: "utf8", timeout: 15_000 })
  assert.ifError(result.error)
  assert.equal(result.status, 0, result.stderr)
}

test("Chrome eligibility and incomplete process observations preserve run results", (t) => {
  pythonFixture(t, `
processes = root / "processes"
proc = processes / "123"
proc.mkdir(parents=True)
chrome = root / "chrome"
(proc / "exe").symlink_to(chrome)
(proc / "status").write_text("Uid:\\t" + "\\t".join([str(os.geteuid())] * 4))
fields = ["S", "1", *(["0"] * 17), "100000"]
(proc / "stat").write_text("123 (chrome (fixture)) " + " ".join(fields))
identity = handlers["orphan_chrome_identity"]
assert identity(proc, 4600, 100) is None
assert identity(proc, 4601, 100) == (100000, str(chrome))
fields[1] = "2"
(proc / "stat").write_text("123 (chrome (fixture)) " + " ".join(fields))
assert identity(proc, 4601, 100) is None
manager = next((p for p in (Path("/usr/lib/systemd/systemd"), Path("/lib/systemd/systemd")) if p.is_file()), None)
if manager:
    guardian = processes / "2"
    guardian.mkdir()
    (guardian / "exe").symlink_to(manager)
    (guardian / "stat").write_text("2 (systemd) S 1")
    (guardian / "cmdline").write_bytes(os.fsencode(manager) + bytes(1) + b"--user" + bytes(1))
    assert identity(proc, 4601, 100) == (100000, str(chrome))
    (guardian / "cmdline").write_bytes(os.fsencode(manager) + bytes(1))
    assert identity(proc, 4601, 100) is None
    (guardian / "cmdline").write_bytes(b"systemd" + bytes(1) + b"--user" + bytes(1))
    (guardian / "exe").unlink()
    imitation = root / "systemd"
    imitation.touch()
    (guardian / "exe").symlink_to(imitation)
    assert identity(proc, 4601, 100) is None
runs = root / "runs"
out = runs / "finished"
tmp = out / "tmp"
profile = tmp / "lbwQwerty"
profile.mkdir(parents=True)
(out / "request.json").write_text(json.dumps({"out": str(out)}))
worker = subprocess.Popen(["true"])
assert worker.wait() == 0
(out / "worker.json").write_text(json.dumps({"pid": worker.pid}))
(out / "results.json").write_text(json.dumps({"finished": time.time() - 10}))
(proc / "environ").write_bytes(b"TMPDIR=" + os.fsencode(tmp) + bytes(1))
profile_arg = b"--user-data-dir=" + os.fsencode(profile)
(proc / "cmdline").write_bytes(profile_arg + bytes(1))
namespace = proc / "root"
mirror = namespace / runs.relative_to("/")
mirror.parent.mkdir(parents=True)
mirror.symlink_to(runs)
assert handlers["chrome_profile"](proc, runs) == profile
mirror.unlink()
(mirror / profile.relative_to(runs)).mkdir(parents=True)
assert handlers["chrome_profile"](proc, runs) is None, "a different direct profile mount must block the signal"
handlers["Path"] = lambda value: processes if value == "/proc" else Path(value)
assert out.name in handlers["reap_chrome"](runs, True), "a different direct profile mount must preserve the live run"
(proc / "cmdline").write_bytes(profile_arg + bytes(1) + profile_arg + bytes(1))
assert handlers["chrome_profile"](proc, runs) is None
root_profile = runs / profile.name
root_profile.mkdir()
(proc / "cmdline").write_bytes(b"--user-data-dir=" + os.fsencode(root_profile) + bytes(1))
assert handlers["chrome_profile"](proc, runs) is None, "a profile without a run directory must be rejected"
(proc / "cmdline").unlink()
(out / "results.json").write_text(json.dumps({"finished": time.time() - 31 * 86400}))
unreadable = processes / "124" / "cmdline"
unreadable.mkdir(parents=True)
sys.argv = [str(script), str(root)]
assert handlers["main"]() == 0
assert out.is_dir(), "a visible process whose cmdline could not be read must preserve old results"
unreadable.rmdir()
assert handlers["main"]() == 0
assert not out.exists(), "a process disappearing before cmdline read must not stop retention"
`)
})

test("a standalone Chrome alias is resolved in the process namespace before pruning results", (t) => {
  pythonFixture(t, `
runs = root / "runs"
out = runs / "finished"
cli_profile = out / "scenario" / "profile"
real_tmp = cli_profile / "cache" / "tmp"
real_profile = real_tmp / "lbwQwerty"
real_profile.mkdir(parents=True)
(cli_profile / "cli-profile.json").write_text(json.dumps({"format": "loginom-cli", "version": 1, "channel": "dev"}))
(out / "request.json").write_text(json.dumps({"out": str(out)}))
worker = subprocess.Popen(["true"])
assert worker.wait() == 0
(out / "worker.json").write_text(json.dumps({"pid": worker.pid}))
(out / "results.json").write_text(json.dumps({"finished": time.time() - 31 * 86400}))

processes = root / "processes"
proc = processes / "123"
namespace = proc / "root"
requested = Path("/tmp/loginom-cli-Qw3Rt7/tmp/lbwQwerty")
namespace_alias = namespace / requested.parent.relative_to("/")
namespace_alias.parent.mkdir(parents=True, mode=0o700)
namespace_alias.symlink_to(real_tmp)
mirror = namespace / runs.relative_to("/")
mirror.parent.mkdir(parents=True)
mirror.symlink_to(runs)
(proc / "exe").symlink_to(root / "chrome")
(proc / "cmdline").write_bytes(b"chrome" + bytes(1) + b"--user-data-dir=" + os.fsencode(requested) + bytes(1))
(proc / "environ").write_bytes(b"TMPDIR=" + os.fsencode(requested.parent) + bytes(1))
handlers["Path"] = lambda value: processes if value == "/proc" else Path(value)
sys.argv = [str(script), str(root)]
assert handlers["main"]() == 0
assert out.is_dir(), "a live Chrome using a namespace-local alias must preserve its run"
assert handlers["chrome_profile"](proc, runs) == real_profile
owned = handlers["owned"]
mounted_profile = namespace / real_profile.relative_to("/")
foreign_profile = root / "foreign-profile"
foreign_profile.mkdir()
handlers["owned"] = lambda path, kind: owned(foreign_profile if path == mounted_profile else path, kind)
assert handlers["chrome_profile"](proc, runs) is None, "a different child mount must block the signal"
assert handlers["main"]() == 0
assert out.is_dir(), "a different child mount must preserve the live run"
handlers["owned"] = lambda path, kind: None if path == out else owned(path, kind)
assert handlers["chrome_profile"](proc, runs) is None, "a run owned by another user must block the signal"
assert out.name in handlers["reap_chrome"](runs, True), "an unowned run must retain its live-profile protection"
handlers["owned"] = owned
mirror.unlink()
(mirror / real_tmp.relative_to(runs)).mkdir(parents=True)
assert handlers["main"]() == 0
assert out.is_dir(), "a mismatched mount must defer pruning"
namespace_alias.unlink()
assert handlers["main"]() == 0
assert out.is_dir(), "a missing alias while the process remains visible must defer pruning"
(proc / "cmdline").unlink()
assert handlers["main"]() == 0
assert not out.exists()
`)
})
