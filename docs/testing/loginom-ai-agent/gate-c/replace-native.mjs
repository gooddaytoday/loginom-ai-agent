import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { createHash, randomBytes } from "node:crypto"
import { copyFile, mkdir, readFile, readdir, writeFile } from "node:fs/promises"
import { dirname, join } from "node:path"
import { once } from "node:events"
import { setTimeout as sleep } from "node:timers/promises"
import { fileURLToPath, pathToFileURL } from "node:url"

const fixture = fileURLToPath(new URL("../stage-d/fixtures/", import.meta.url))
const fixtureFolder = "/agent4/stage-d-fixtures"
export const originalName = "Продажи.lgp"
export const dependentName = "Города — неделя.lgp"
export const filterID = "f5370366-ee2e-4c87-a3ad-c0b785d45868"
export const referenceID = "20f7ce0a-a83a-4ddd-9f20-9d15fe67bd9d"
export const editLabel = "Проверка замены Gate C"
export const digest = (bytes) => createHash("sha256").update(bytes).digest("hex")

export async function makeFixture(root, username) {
  // BGB stores the byte length before each string. A same-length path keeps
  // both archive representations valid without rebuilding the native package.
  const length = fixtureFolder.length - username.length - 2
  assert(length >= 14, "Account name is too long for the stage D fixture")
  const folder = `/${username}/gc-${randomBytes(length).toString("hex").slice(0, length - 3)}`
  const copies = [
    { name: originalName, entries: ["Unit_0/Unit.bin", "Unit_0/Unit.xml"] },
    { name: dependentName, entries: ["References.bin", "References.xml"] },
  ]
  const files = {}
  for (const { name, entries } of copies) {
    const directory = join(root, name.slice(0, -4))
    const archive = join(root, name)
    await mkdir(directory)
    await copyFile(join(fixture, name), archive)
    for (const entry of entries) {
      const bytes = execFileSync("unzip", ["-p", archive, entry])
      const offset = bytes.indexOf(fixtureFolder)
      assert(offset >= 0 && bytes.indexOf(fixtureFolder, offset + 1) === -1, "Fixture path changed")
      bytes.write(folder, offset, fixtureFolder.length)
      await mkdir(join(directory, dirname(entry)), { recursive: true })
      await writeFile(join(directory, entry), bytes)
    }
    execFileSync("zip", ["-q", archive, ...entries], { cwd: directory })
    files[name] = (await readFile(archive)).toString("base64")
  }
  files["продажи.csv"] = (await readFile(join(fixture, "продажи.csv"))).toString("base64")
  return { folder, files, original: folder + "/" + originalName, dependent: folder + "/" + dependentName }
}

export function nativeProbe({ origin, username, path, operation, files }) {
  // This function runs in the Loginom tab. The Desktop Runtime already owns
  // the account session, so the readback needs no second login.
  return (async () => {
    const main = globalThis.bg?.app?.Application?.FInstance?.FMainForm
    const map = main?.FMapTree
    const connection = map?.FServerConnection
    if (location.origin !== origin || connection?.Connected !== true || connection.UserName !== username) {
      throw Error("Unexpected native Loginom session")
    }
    const session = connection.Session
    if (!path.startsWith(`/${username}/gc-`)) throw Error("Expected an isolated fixture path")
    const nodeAtPath = () => Array.from({ length: map.PackageNodes.Count }, (_, index) => map.PackageNodes.Items(index))
      .find((node) => "/" + node.PackageFileName?.replaceAll("\\", "/").replace(/^\/+/, "") === path)

    if (operation === "setup") {
      const storage = await session.get_FileStorage()
      if (await storage.DirectoryExists(path) !== false) throw Error("Fixture folder must be unused")
      await storage.CreateDirectory(path)
      if (await storage.DirectoryExists(path) !== true) throw Error("Fresh Loginom fixture folder was not created")
      for (const [name, content] of Object.entries(files)) {
        const stream = await storage.CreateFile(path + "/" + name)
        try {
          await stream.WriteBuffer(Uint8Array.from(atob(content), (character) => character.charCodeAt(0)))
        } finally {
          await ReleaseObject(stream, true)
        }
      }
      return true
    }

    if (operation === "reference") {
      if (nodeAtPath()) throw Error("Dependent package must be reopened for each readback")
      const pkg = await session.OpenPackage(path, true, false)
      if (!pkg) throw Error("Dependent package did not open")
      try {
        const read = async (collection, select) => {
          const count = await collection.get_Count()
          if (!Number.isSafeInteger(count) || count < 0 || count > 32) throw Error("Unexpected fixture model size")
          return Promise.all(Array.from({ length: count }, async (_, index) => select(await collection.getItem(index))))
        }
        const endpoint = async (port) => {
          const node = await (await port.get_Parent()).get_ParentNode()
          return { node: await node.get_Guid(), port: await port.get_Guid() }
        }
        const modules = await read(await pkg.get_ModelUnits(), async (item) => {
          const workflow = await (await item.get_ModelUnit()).get_WorkFlow()
          return read(await workflow.get_ServiceLinks(), async (link) => ({
            source: await endpoint(await link.get_SourcePort()),
            target: await endpoint(await link.get_TargetPort()),
          }))
        })
        return modules.flat()
      } finally {
        if (await session.ClosePackage(new Ref(pkg)) === false) throw Error("Dependent package did not close")
      }
    }

    const readState = async (node) => ({
      readOnly: node.ReadOnly,
      modified: await session.IsPackageModified(node.Package),
    })
    if (operation === "state") return readState(nodeAtPath())
    if (operation !== "writable" && operation !== "dirty") throw Error("Unknown native probe")
    const existing = nodeAtPath()
    if (existing) {
      if (await session.IsPackageModified(existing.Package) !== false ||
          await map.ClosePackage(existing, false, true) === false || nodeAtPath()) {
        throw Error("Original could not be closed cleanly before the writable probe")
      }
    }
    const pkg = await session.OpenPackage(path, false, true)
    if (!pkg) throw Error("Original did not reopen for writing")
    await bg.ProxyObjectsHelper.GetObjectId(pkg)
    const menu = main.GetMainMenuForm()
    const item = await menu.AddPackage(pkg)
    const node = nodeAtPath()
    if (!item || node?.Package !== pkg) {
      await session.ClosePackage(new Ref(pkg))
      throw Error("Writable package did not attach")
    }
    try {
      if (operation === "dirty") {
        await menu.ShowPackage(item)
        const unit = await (await pkg.get_ModelUnits()).getItem(0)
        await unit.set_DisplayName("Несохранённая правка Gate C")
      }
      return await readState(node)
    } finally {
      if (operation === "writable" && (await map.ClosePackage(node, false, true) === false || nodeAtPath())) {
        throw Error("Writable package did not close")
      }
    }
  })()
}

export async function runtimeInspector({ home, resources, origin }) {
  const entry = join(resources, "runtime/src/managed-entry.mjs")
  const pids = (await readdir("/proc")).filter((pid) => /^\d+$/.test(pid))
  const owners = (await Promise.all(pids.map(async (pid) => {
    const argv = await readFile(`/proc/${pid}/cmdline`, "utf8").catch(() => "")
    if (!argv.split("\0").includes(entry)) return
    const env = await readFile(`/proc/${pid}/environ`, "utf8").catch(() => "")
    if (env.split("\0").includes("HOME=" + home)) return Number(pid)
  }))).filter(Boolean)
  assert.equal(owners.length, 1, "Expected exactly one Loginom Runtime in the isolated Desktop profile")
  const pid = owners[0]
  const targets = () => fetch("http://127.0.0.1:9229/json/list", { signal: AbortSignal.timeout(1000) })
    .then((response) => response.ok ? response.json() : [])
    .catch(() => [])
  assert.equal((await targets()).length, 0, "Loopback Node inspector port is already in use")
  process.kill(pid, "SIGUSR1")
  let target
  for (let attempt = 0; attempt < 30 && !target; attempt++) {
    target = (await targets())[0]
    if (!target) await sleep(100)
  }
  assert(target?.webSocketDebuggerUrl)
  const url = new URL(target.webSocketDebuggerUrl)
  assert.equal(url.host, "127.0.0.1:9229")
  const socket = new WebSocket(url)
  // The target PID is checked before invoking any Playwright code.
  let id = 0
  async function evaluate(expression) {
    const request = ++id
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => socket.close(), 60_000)
      const close = () => {
        clearTimeout(timeout)
        socket.removeEventListener("message", receive)
        reject(Error("Runtime inspector disconnected"))
      }
      const receive = (event) => {
        const message = JSON.parse(event.data)
        if (message.id !== request) return
        clearTimeout(timeout)
        socket.removeEventListener("message", receive)
        socket.removeEventListener("close", close)
        if (message.error || message.result.exceptionDetails) reject(Error("Native browser probe failed: " +
          (message.result?.exceptionDetails?.exception?.description?.split("\n")[0] ?? "inspector error")))
        else resolve(message.result.result.value)
      }
      socket.addEventListener("message", receive)
      socket.addEventListener("close", close, { once: true })
      socket.send(JSON.stringify({ id: request, method: "Runtime.evaluate",
        params: { expression, awaitPromise: true, returnByValue: true } }))
    })
  }

  try {
    await once(socket, "open", { signal: AbortSignal.timeout(5000) })
    assert.equal(await evaluate("process.pid"), pid, "Inspector is not attached to this Runtime")
    const requireFrom = JSON.stringify(join(resources, "runtime/client/package.json"))
    // Inspector evaluation has no dynamic import callback of its own.
    const loadModule = `
      const vm = process.getBuiltinModule("node:vm")
      const loadModule = (url) => vm.runInThisContext("import(" + JSON.stringify(url) + ")", {
        importModuleDynamically: vm.constants.USE_MAIN_CONTEXT_DEFAULT_LOADER,
      })
    `
    const findPage = `
      const require = process.getBuiltinModule("node:module").createRequire(${requireFrom})
      const { chromium } = require("playwright-core")
      const pages = [...chromium._contexts].flatMap(context => context.pages()).filter(page =>
        !page.isClosed() && page.url().startsWith(${JSON.stringify(origin + "/")}))
      if (pages.length !== 1) throw Error("Expected one Loginom page")
      const [page] = pages
    `
    return {
      run: (input) => evaluate(`(async () => {
        ${findPage}
        return await page.evaluate(${nativeProbe.toString()}, ${JSON.stringify(input)})
      })()`),
      discard: (input) => evaluate(`(async () => {
        ${findPage}
        ${loadModule}
        const { packageCopyStorage } = await loadModule(${JSON.stringify(pathToFileURL(join(resources, "runtime/src/package-copy-storage.mjs")).href)})
        const { username, path } = ${JSON.stringify(input)}
        if (!path.startsWith("/" + username + "/gc-")) throw Error("Expected an isolated fixture path")
        await packageCopyStorage(page, { url: page.url(), account: username }).close(path, true)
      })()`),
      bytes: async (input) => Buffer.from(await evaluate(`(async () => {
        ${findPage}
        ${loadModule}
        const { readStoredPackage } = await loadModule(${JSON.stringify(pathToFileURL(join(resources, "runtime/src/package-folder.mjs")).href)})
        return await readStoredPackage(page, { ...${JSON.stringify(input)}, unsizedStream: true, deadline: Date.now() + 55_000 })
      })()`), "base64"),
      close: () => socket.close(),
    }
  } catch (error) {
    socket.close()
    throw error
  }
}

export async function archiveInventory(resources, bytes) {
  const reader = join(resources, "runtime/client/lib/saved-package-reader.mjs")
  const { child, items, normalizePackageGuid, readSavedNode, readSavedWorkflow, withSavedPackage } = await import(reader)
  const guid = (value) => {
    assert.match(value ?? "", /^\{?[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\}?$/i, "Missing package model GUID")
    return normalizePackageGuid(value)
  }
  const readNodes = (workflow) => [
    ...workflow.nodes.flatMap((node) => [
      { id: guid(node.guid), label: node.label },
      ...(node.submodel ? readNodes(node.submodel) : []),
    ]),
    ...items(child(workflow.root, "ServiceNodes")).map(readSavedNode).map((node) => ({
      id: guid(node.guid), label: node.label,
    })),
  ].sort((a, b) => a.id.localeCompare(b.id))

  return withSavedPackage(bytes, 2 * 1024 * 1024, async ({ xml, units }) => {
    const unitPaths = await units({ usePackageIndex: false })
    assert(unitPaths.length > 0, "Package has no modules")
    const modules = await Promise.all(unitPaths.map(async (path) => ({
      id: guid((await xml(path + "/Info.xml"))?.getAttribute("Guid")),
      nodes: readNodes(readSavedWorkflow(child(await xml(path + "/Unit.xml"), "WorkFlow"))),
    })))
    return { package: guid((await xml("PackageInfo.xml"))?.getAttribute("Guid")),
      modules: modules.sort((a, b) => a.id.localeCompare(b.id)) }
  })
}
