import { mkdtemp, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { pathToFileURL } from "node:url"
import { randomUUID } from "node:crypto"
import { placeScenarioNodes, readScenarioGraph } from "./scn-02-ui.mjs"

export function buildRemovalFixture(account, packagePath, resourceRoot, onStep) {
  return buildScenarioPackage(account, packagePath, resourceRoot, onStep, seedRemoval, readScenarioGraph)
}

export async function buildScenarioPackage(account, packagePath, resourceRoot, onStep, seed, observe, configureNodes = false) {
  const { loginBrowser, loginomAddress } = await import(pathToFileURL(path.join(resourceRoot, "runtime/src/connection-check.mjs")).href)
  const { browser } = JSON.parse(await readFile(path.join(resourceRoot, "resource-manifest.json"), "utf8"))
  const profile = await mkdtemp(path.join(tmpdir(), "studio-scenario-fixture-"))
  let context
  try {
    onStep("sign in to a fresh fixture browser")
    const connection = await loginBrowser({
      browserPath: path.join(resourceRoot, browser), profile, candidate: account, keepOpen: true, headless: true,
    })
    context = connection.context
    return await prepareScenarioPackage(context.pages()[0], loginomAddress(account.url), account.username, packagePath, resourceRoot, onStep, profile, seed, observe, configureNodes)
  } finally {
    try { await context?.close() } finally { await rm(profile, { recursive: true, force: true }) }
  }
}

async function prepareScenarioPackage(page, loginomUrl, account, packagePath, resourceRoot, onStep, profile, seed, observe, configureNodes) {
  const root = path.join(resourceRoot, "runtime")
  const load = name => import(pathToFileURL(path.join(root, "client/lib", name)).href)
  const { makeWorkspacePrepareCode } = await load("workspace.mjs")
  const { createNodeTargetBrowserAdapter } = await load("node-target-browser.mjs")
  const { createActionRuntime } = await load("executor.mjs")
  const { createStorageBinding } = await load("storage-policy.mjs")
  const catalog = async name => JSON.parse(await readFile(path.join(root, "executor/catalog", name), "utf8"))
  const actions = (await catalog("actions.json")).actions
  const pinned = {
    actions: new Map(actions.map(action => [action.action_key, action])),
    selectors: new Map((await catalog("selectors.json")).selectors.map(selector => [selector.symbol, selector])),
    pins: {},
  }
  const execute = code => new Function("page", "return (" + code + ")(page)")(page)
  const sessionId = randomUUID()
  const origin = new URL(loginomUrl).origin
  const build = "7.4.2"
  await page.setViewportSize({ width: 1550, height: 950 })
  onStep("open a fresh Studio draft")
  const prepared = await execute(makeWorkspacePrepareCode({
    loginomUrl, compatibility: { loginom_build: build, platform: "linux", browser: "chromium" },
    sessionId, operationId: "fixture", intent: "new_draft", timeoutMs: 30_000,
  }))
  if (prepared.status !== "READY") throw Error("STUDIO_FILE_DRAFT_PREPARATION_FAILED")
  const ref = { document_id: prepared.document_id, workflow_ref: prepared.workflow_ref }
  const dir = path.posix.dirname(packagePath)
  pinned.actions.get("package.save_checkpoint").effect.allowed_roots = [dir]
  const binding = createStorageBinding({
    sessionId, origin, build, documentId: prepared.document_id, account,
    directories: { inputs: dir, packages: dir, exports: dir },
  })
  const support = configureNodes ? (await load("node-support.mjs")).createCandidateNodeSupport({
    targetOrigin: origin, targetBuild: build,
  }) : {}
  const runtime = createActionRuntime({ pinned, execute, allowCandidate: true, targetOrigin: origin, targetBuild: build,
    getStorageBinding: () => binding,
    ...(configureNodes ? { cacheDirectory: path.join(profile, "source-cache"), ...support } : {}) })
  try {
    await seed({ page, runtime, onStep, ref, execute, origin, build, pinned, createNodeTargetBrowserAdapter })
  } finally {
    if (configureNodes) await runtime.cleanupServerCache()
  }
  onStep("save only the initial fixture package")
  const saved = await runtime.run("package.save_checkpoint", { path: packagePath, conflict_policy: "fail" }, { operationId: "fixture-save" })
  if (saved.status !== "SUCCEEDED") throw Error("STUDIO_FILE_FIXTURE_SAVE_FAILED")
  onStep("read the initial graph independently")
  const graph = await observe(page)
  onStep("close the saved fixture and sign out")
  const tid = key => page.locator(`[data-tid=${JSON.stringify(key)}]:visible`).first()
  await tid("MF;cntMain;tlbMainToolbar;btnAvatar").click()
  await tid("MF;AppMenuForm;btnLogOut").click()
  const login = tid("LoginForm;Login;btnLogin")
  const no = page.locator('[data-tid^="msgbox"][data-tid$=";tlb;no"]:visible')
  await login.or(no).first().waitFor()
  if (await no.isVisible()) {
    const message = await page.locator(".x-message-box:visible").innerText()
    if (!/сохранить.+(?:изменени|пакет)/isu.test(message)) throw Error("STUDIO_FILE_FIXTURE_CLOSE_FAILED")
    await no.click()
  }
  await login.waitFor()
  return graph
}

async function seedRemoval({ page, onStep, ref, execute, origin, build, pinned, createNodeTargetBrowserAdapter }) {
  const worker = createNodeTargetBrowserAdapter({ execute, origin, build, pinned })
  onStep("place the three initial scenario nodes")
  await placeScenarioNodes(page, [["Сортировка", 0.30, 0.35], ["Фильтр_строк", 0.56, 0.47], ["Группировка", 0.70, 0.66]])
  const graphWithoutLink = await readScenarioGraph(page)
  const source = graphWithoutLink.nodes.find(node => node.label === "Сортировка")?.id
  const target = graphWithoutLink.nodes.find(node => node.label === "Фильтр строк")?.id
  if (!source || !target || graphWithoutLink.links.length) throw Error("STUDIO_FILE_FIXTURE_NODE_FAILED")
  onStep("connect the two initial data ports")
  const deadline = Date.now() + 25_000
  const before = await worker.observe({ ...ref, target: { kind: "existing", type: "transform.filter_data" }, inputs: [] }, deadline)
  const linked = await worker.mutate({ kind: "connect", id: "seed-link", before,
    parameters: { edge: { source, output: 0, target, input: 0 } } }, deadline)
  if (linked.status !== "SUCCEEDED") {
    const code = linked.error?.code
    throw Error(typeof code === "string" && /^[A-Z_]{1,60}$/u.test(code) ? "STUDIO_FILE_FIXTURE_LINK_" + code : "STUDIO_FILE_FIXTURE_LINK_FAILED")
  }

}
