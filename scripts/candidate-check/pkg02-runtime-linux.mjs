import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { readdir, readFile, readlink, realpath, writeFile } from "node:fs/promises"
import { basename, join } from "node:path"

export async function watchRuntime(resources, output, servicePID) {
  assert(Number.isSafeInteger(servicePID) && servicePID > 0)

  const service = await processIdentity(servicePID)

  assert(service, "PKG-02 service is not running")

  const runtime = join(resources, "loginom")
  const manifestPath = join(runtime, "resource-manifest.json")
  const manifest = JSON.parse(await readFile(manifestPath, "utf8"))
  const expectedFiles = {
    node: join(runtime, manifest.node),
    chromium: join(runtime, manifest.browser),
    cli: join(resources, "loginom-ai-agent-cli"),
  }
  const expected = new Map([
    [await realpath(expectedFiles.node), "node"],
    [await realpath(expectedFiles.chromium), "chromium"],
  ])
  const observed = new Map()

  async function sample() {
    const descendants = await serviceDescendants(service)

    await Promise.all(descendants.map(async (process) => {
      const path = await procEntry(() => readlink(`/proc/${process.pid}/exe`))
      const role = expected.get(path)

      if (!role || (await processIdentity(process.pid))?.started !== process.started) return

      observed.set(role, { pid: process.pid, parentPID: process.parent, path })
    }))
  }
  let pending, failure
  const timer = setInterval(() => {
    pending ??= sample().catch((error) => { failure = error }).finally(() => { pending = undefined })
  }, 80)
  const stop = () => clearInterval(timer)
  timer.unref()
  async function verify(userData) {
    stop()
    await pending
    await sample()
    if (failure) throw failure

    assert.equal((await processIdentity(servicePID))?.started, service.started, "PKG-02 service changed during verification")

    const servicePath = await readlink(`/proc/${servicePID}/exe`)
    const version = (await readFile(expectedFiles.cli + ".version", "utf8")).trim()
    const staged = join(await realpath(userData), "cli-stages", `${version}-x64`, basename(expectedFiles.cli))
    assert.equal(servicePath, staged)
    observed.set("cli", { pid: servicePID, path: servicePath })
    const digest = (file) => execFileSync("sha256sum", [file], { encoding: "utf8" }).split(" ")[0]
    const programs = []
    for (const [role, file] of Object.entries(expectedFiles)) {
      const program = observed.get(role)
      assert(program, `Missing running ${role} from service ${servicePID}`)
      assert.equal(program.path, role === "cli" ? staged : await realpath(file))
      const format = execFileSync("file", ["-Lb", program.path], { encoding: "utf8" }).trim()
      assert.match(format, /ELF 64-bit.*x86-64/)
      const sha256 = digest(program.path)
      const manifestFile = role === "node" ? manifest.node : role === "chromium" ? manifest.browser : undefined
      const expectedSha256 = manifestFile ? manifest.files.find(({ path }) => path === manifestFile)?.sha256 : digest(file)
      assert.equal(sha256, expectedSha256)
      programs.push({ role, ...program, format, sha256, expectedSha256 })
    }
    await writeFile(output, JSON.stringify({ status: "PASS", servicePID, runtimeManifestSha256: digest(manifestPath), programs }, null, 2) + "\n")
  }
  return { verify, stop }
}

async function serviceDescendants(service) {
  const pids = (await readdir("/proc")).filter((entry) => /^[0-9]+$/.test(entry))
  const processes = (await Promise.all(pids.map((pid) => processIdentity(Number(pid))))).filter(Boolean)
  const root = processes.find((process) => process.pid === service.pid)

  assert.equal(root?.started, service.started, "PKG-02 service changed during sampling")

  const children = new Map()

  for (const process of processes) {
    if (!children.has(process.parent)) children.set(process.parent, [])

    children.get(process.parent).push(process)
  }

  const seen = new Set([root.pid])
  const tree = [root]

  for (const parent of tree) {
    for (const child of children.get(parent.pid) ?? []) {
      // A child cannot predate its parent. Ignore stale PID links from a racing /proc snapshot.
      if (seen.has(child.pid) || child.started < parent.started) continue

      seen.add(child.pid)
      tree.push(child)
    }
  }

  return tree.slice(1)
}

async function processIdentity(pid) {
  const stat = await procEntry(() => readFile(`/proc/${pid}/stat`, "utf8"))

  if (!stat) return undefined

  // comm (the second field) may contain spaces and parentheses.
  const fields = stat.slice(stat.lastIndexOf(")") + 2).trim().split(/\s+/)

  return { pid, parent: Number(fields[1]), started: Number(fields[19]) }
}

async function procEntry(read) {
  try {
    return await read()
  } catch (error) {
    if (!["ENOENT", "EACCES", "EPERM", "ESRCH"].includes(error.code)) throw error
  }
}
