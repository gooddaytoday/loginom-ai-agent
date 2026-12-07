import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { readdir, readFile, readlink, realpath, writeFile } from "node:fs/promises"
import { basename, join } from "node:path"

export async function watchRuntime(resources, output) {
  const runtime = join(resources, "loginom")
  const manifestPath = join(runtime, "resource-manifest.json")
  const manifest = JSON.parse(await readFile(manifestPath, "utf8"))
  const expectedFiles = {
    node: join(runtime, manifest.node),
    chromium: join(runtime, manifest.browser),
    cli: join(resources, "loginom-ai-agent-cli"),
  }
  const expected = new Map()
  for (const [role, file] of Object.entries(expectedFiles)) expected.set(await realpath(file), role)
  const observed = new Map()
  async function sample() {
    const processes = (await readdir("/proc")).filter((entry) => /^[0-9]+$/.test(entry))
    await Promise.all(processes.map(async (pid) => {
      try {
        const path = await readlink(`/proc/${pid}/exe`)
        const role = expected.get(path)
        if (role) observed.set(role, { pid: Number(pid), path })
      } catch (error) {
        if (!["ENOENT", "EACCES", "EPERM", "ESRCH"].includes(error.code)) throw error
      }
    }))
  }
  let pending, failure
  const timer = setInterval(() => {
    pending ??= sample().catch((error) => { failure = error }).finally(() => { pending = undefined })
  }, 80)
  const stop = () => clearInterval(timer)
  timer.unref()
  async function verify(servicePID, userData) {
    stop()
    await pending
    await sample()
    if (failure) throw failure
    const servicePath = await readlink(`/proc/${servicePID}/exe`)
    const version = (await readFile(expectedFiles.cli + ".version", "utf8")).trim()
    const staged = join(await realpath(userData), "cli-stages", `${version}-x64`, basename(expectedFiles.cli))
    assert.equal(servicePath, staged)
    observed.set("cli", { pid: servicePID, path: servicePath })
    const digest = (file) => execFileSync("sha256sum", [file], { encoding: "utf8" }).split(" ")[0]
    const programs = []
    for (const [role, file] of Object.entries(expectedFiles)) {
      const program = observed.get(role)
      assert(program, `Missing running ${role}`)
      assert.equal(program.path, role === "cli" ? staged : await realpath(file))
      const format = execFileSync("file", ["-Lb", program.path], { encoding: "utf8" }).trim()
      assert.match(format, /ELF 64-bit.*x86-64/)
      const sha256 = digest(program.path)
      const manifestFile = role === "node" ? manifest.node : role === "chromium" ? manifest.browser : undefined
      const expectedSha256 = manifestFile ? manifest.files.find(({ path }) => path === manifestFile)?.sha256 : digest(file)
      assert.equal(sha256, expectedSha256)
      programs.push({ role, ...program, format, sha256, expectedSha256 })
    }
    await writeFile(output, JSON.stringify({ status: "PASS", runtimeManifestSha256: digest(manifestPath), programs }, null, 2) + "\n")
  }
  return { verify, stop }
}
