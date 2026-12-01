import { existsSync } from "node:fs"
import { cp, mkdir, mkdtemp, realpath, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"

const node = process.env.LOGINOM_AI_AGENT_TEST_NODE || Bun.which("node")
if (!node) throw Error("Set LOGINOM_AI_AGENT_TEST_NODE to the pinned Node executable or put it on PATH.")
const nodePath = await realpath(node)
const npmCli = join(
  dirname(nodePath),
  process.platform === "win32" ? "node_modules/npm/bin/npm-cli.js" : "../lib/node_modules/npm/bin/npm-cli.js",
)
const npm = Bun.which("npm")
const install = existsSync(npmCli) ? [nodePath, npmCli] : npm ? [npm] : undefined
if (!install) throw Error("Install npm with the pinned Node or put npm on PATH.")

const fixtures = await mkdtemp(join(tmpdir(), "loginom-agent-dashboard-"))
try {
  const template = resolve(import.meta.dir, "../../dashboard/template")
  const client = resolve(import.meta.dir, "../../loginom-runtime/client")
  await cp(template, join(fixtures, "template"), {
    recursive: true,
    filter: (source) => source !== join(template, "node_modules"),
  })
  await mkdir(join(fixtures, "client"))
  for (const file of ["package.json", "package-lock.json"]) await cp(join(client, file), join(fixtures, "client", file))

  for (const name of ["template", "client"]) {
    const result = await Bun.spawn(
      [
        ...install,
        "ci",
        "--ignore-scripts",
        "--include=dev",
        "--prefer-offline",
        "--no-audit",
        "--no-fund",
        "--no-update-notifier",
      ],
      { cwd: join(fixtures, name), stdout: "inherit", stderr: "inherit" },
    ).exited
    if (result !== 0) throw Error(`Dashboard fixture ${name}: npm ci exited with code ${result}.`)
  }

  process.exitCode = await Bun.spawn([process.execPath, "test", ...process.argv.slice(2)], {
    stdin: "inherit",
    stdout: "inherit",
    stderr: "inherit",
    env: { ...process.env, LOGINOM_AI_AGENT_TEST_NODE: nodePath, LOGINOM_AI_AGENT_TEST_DASHBOARD_FIXTURES: fixtures },
  }).exited
} finally {
  await rm(fixtures, { recursive: true, force: true })
}
