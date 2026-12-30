// A dashboard to draft or publish (B2.9e, B2.9f), 0.4 `publicationFolder` of `v0.4.0:packages/opencode/test/tool/dashboard.test.ts`: the
// dashboard package prepares the folder from a snapshot (`prepareDashboard`) under the server's data root, which points
// at a temporary directory of its own (`temporaryData`), the installation's resources beside it. A draft builds with the
// template's locked dependencies and pinned Node. The package test runner prepares the dependencies in a temporary
// directory. Server tests use the dependencies installed in the checkout. The page check uses a fixture script.
import { existsSync } from "node:fs"
import { mkdir, symlink } from "node:fs/promises"
import { join, resolve } from "node:path"
import { prepareDashboard } from "@loginom-ai-agent/dashboard/agent/folder"
import { Dashboard } from "../../src/dashboard"
import { temporaryData } from "./temporary-data"

const fixtures = process.env.LOGINOM_AI_AGENT_TEST_DASHBOARD_FIXTURES
const template = fixtures ? join(fixtures, "template") : resolve(import.meta.dir, "../../../dashboard/template")
const client = fixtures ? join(fixtures, "client") : resolve(import.meta.dir, "../../../loginom-runtime/client")
const playwright = join(client, "node_modules/playwright-core")

// `origin` is the Loginom stand of the snapshot, where a publication is looked up; the default fails at once.
export async function dashboardFolder(origin = "http://127.0.0.1:0") {
  const node = process.env.LOGINOM_AI_AGENT_TEST_NODE
  if (!node || !existsSync(join(template, "node_modules")) || !existsSync(playwright))
    throw Error(
      "A draft needs LOGINOM_AI_AGENT_TEST_NODE, `npm ci` in packages/dashboard/template and in packages/loginom-runtime/client",
    )
  const data = await temporaryData()
  const resources = join(data.directory, "resources")
  for (const directory of ["bin", "dashboard", "browsers", "runtime/client/node_modules"])
    await mkdir(join(resources, directory), { recursive: true })
  await symlink(node, join(resources, "bin/node"))
  await symlink(template, join(resources, "dashboard/template"), "dir")
  await symlink(playwright, join(resources, "runtime/client/node_modules/playwright-core"), "dir")
  await Bun.write(
    join(resources, "resource-manifest.json"),
    JSON.stringify({ node: "bin/node", browser: "browsers/chrome" }),
  )
  for (const name of ["dashboard/draft.js", "browsers/chrome"]) await Bun.write(join(resources, name), "fixture")
  await Bun.write(
    join(resources, "dashboard/selfcheck.mjs"),
    'console.log(JSON.stringify({ ok: true, state: "ready", errors: [] }))',
  )
  // A snapshot of a node; the same `binding` prepares the same folder again, with a new draft (0.4 `prepare`).
  const prepare = async (binding?: { packagePath: string; workflowGuid: string; nodeGuid: string }) => {
    const id = crypto.randomUUID()
    const folder = await prepareDashboard({
      readPublication: async () => null,
      id,
      origin,
      dashboards: Dashboard.root(),
      template,
      fetch: Object.assign(
        async () =>
          Response.json({
            id,
            created: new Date().toISOString(),
            published: false,
            nodeName: "Заказы",
            binding: binding ?? {
              packagePath: "/fixture/orders-" + id + ".lgp",
              workflowGuid: crypto.randomUUID(),
              nodeGuid: crypto.randomUUID(),
            },
            parameters: [],
            sample: { schema: [{ name: "total", type: "number" }], rows: [[7]] },
          }),
        { preconnect: () => undefined },
      ),
    })
    return folder.directory
  }
  return {
    work: await prepare(),
    resources,
    prepare,
    [Symbol.asyncDispose]: () => data[Symbol.asyncDispose](),
  }
}

// The draft's link in a tool's output, and what that link answers now.
export const link = (output: unknown) =>
  String(output).match(/^Черновик: (http:\/\/localhost:\d+\/[a-f0-9]{64}\/)$/m)?.[1]
export const served = (url: string) =>
  fetch(url).then(
    (response) => response.status,
    () => "refused",
  )
