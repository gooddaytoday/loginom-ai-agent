import { expect, test } from "bun:test"
import { mkdir, mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { parse } from "yaml"

type SetupAction = {
  inputs: { "node-only": { default: string } }
  runs: { steps: { name: string; run?: string }[] }
}

async function setupAction(name: string): Promise<SetupAction> {
  return parse(await Bun.file(resolve(import.meta.dir, "../../../.github/actions", name, "action.yml")).text())
}

const setupInputs = await setupAction("setup-loginom-inputs")
const installRuntime = setupInputs.runs.steps.find((step) => step.name === "Install locked runtime dependencies")

test("regular CI installs locked runtime dependencies and the default tag setup skips them", async () => {
  const setupBun = await setupAction("setup-bun")
  const tagPush = "github.event_name == 'push' && github.ref_type == 'tag'"
  expect(setupBun.inputs["node-only"].default).toBe(`\${{ ${tagPush} && 'true' || 'false' }}`)
  expect(setupBun.runs.steps.find((step) => step.name === "Provision verified Loginom inputs")).toMatchObject({
    if: tagPush,
    uses: "./.github/actions/setup-loginom-inputs",
    with: { "node-only": "${{ inputs.node-only }}" },
  })
  expect(setupInputs.inputs["node-only"].default).toBe("false")
  expect(installRuntime).toMatchObject({
    if: "inputs.node-only != 'true'",
    "working-directory": "packages/loginom-runtime/client",
  })
})

test.skipIf(process.platform === "win32")(
  "cached CI inputs still install locked runtime dependencies",
  async () => {
    const node = process.env.LOGINOM_AI_AGENT_TEST_NODE
    if (!node) throw Error("Set LOGINOM_AI_AGENT_TEST_NODE to the pinned Node distribution")
    const directory = await mkdtemp(join(tmpdir(), "loginom-ci-cache-hit-"))
    try {
      // A local locked dependency exercises the actual action shell and npm without
      // downloads or changing the repository's own node_modules.
      await mkdir(join(directory, "dependency"))
      await Bun.write(
        join(directory, "dependency/package.json"),
        JSON.stringify({ name: "fixture", version: "1.0.0", main: "index.js" }),
      )
      await Bun.write(join(directory, "dependency/index.js"), "module.exports = 'installed'")
      await Bun.write(
        join(directory, "package.json"),
        JSON.stringify({ name: "test", version: "1.0.0", dependencies: { fixture: "file:dependency" } }),
      )
      await Bun.write(
        join(directory, "package-lock.json"),
        JSON.stringify({
          name: "test",
          version: "1.0.0",
          lockfileVersion: 3,
          requires: true,
          packages: {
            "": { name: "test", version: "1.0.0", dependencies: { fixture: "file:dependency" } },
            dependency: { name: "fixture", version: "1.0.0" },
            "node_modules/fixture": { resolved: "dependency", link: true },
          },
        }),
      )
      if (!installRuntime?.run) throw Error("Missing runtime dependency install script")
      const install = Bun.spawn(["bash", "-c", installRuntime.run], {
        cwd: directory,
        env: {
          ...process.env,
          NODE: node,
          NPM: resolve(dirname(node), "../lib/node_modules/npm/bin/npm-cli.js"),
          npm_config_offline: "true",
        },
        stdout: "pipe",
        stderr: "pipe",
      })
      const [installCode, installOutput, installError] = await Promise.all([
        install.exited,
        new Response(install.stdout).text(),
        new Response(install.stderr).text(),
      ])
      expect({ code: installCode, diagnostics: installCode ? installOutput + installError : "" }).toEqual({
        code: 0,
        diagnostics: "",
      })
      const child = Bun.spawn([node, "-p", "require('fixture')"], { cwd: directory, stdout: "pipe", stderr: "pipe" })
      const [code, stdout, stderr] = await Promise.all([
        child.exited,
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
      ])
      expect({ code, stdout, stderr }).toEqual({ code: 0, stdout: "installed\n", stderr: "" })
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  },
  15000,
)
