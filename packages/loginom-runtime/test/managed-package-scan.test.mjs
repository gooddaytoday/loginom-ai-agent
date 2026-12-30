import assert from "node:assert/strict"
import { fork } from "node:child_process"
import { createHash } from "node:crypto"
import { once } from "node:events"
import { constants } from "node:fs"
import { copyFile, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { basename, join } from "node:path"
import test from "node:test"
import { pathToFileURL } from "node:url"

async function loginomFixture(evidence, logout) {
  const { runInNewContext } = require("node:vm")
  const assert = require("node:assert/strict")
  const { appendFile } = require("node:fs/promises")
  let url, loggedIn = true
  class PrivilegeError extends Error {}
  const archive = [0x50, 0x4b, 0x03, 0x04, 0xff]
  const filePath = logout === "review" ? "/common/Example.lgp" : "/granted/Example.lgp"
  const storage = {
    FileInfoList: {
      GetDirectoryItems(path) {
        if (path === "/common/denied/") throw new PrivilegeError()
        if (path === "/") return [{ FileName: "common" }, { FileName: "granted" }]
        return []
      },
      GetFileInfoItemsEx(path) {
        assert.ok(["/", "/common/", "/granted/"].includes(path))
        return path === "/" ? [] : [{ FileName: "Example.lgp", Time: "2026-01-02T03:04:05Z", Size: archive.length }]
      },
    },
    GetFileInfo(path) {
      assert.equal(path, filePath)
      return { Size: archive.length }
    },
    OpenFile(path, mode) {
      assert.equal(path, filePath)
      assert.equal(mode, 0)
      return { ReadBuffer: (output) => output.set(archive) }
    },
  }
  const connection = { Connected: true, UserName: "fixture", Session: { get_FileStorage: () => storage } }
  const app = { get FMainForm() { return loggedIn ? { FMapTree: { FServerConnection: connection } } : undefined } }
  const evaluate = (fn, input) => runInNewContext(`(${fn})(input)`, {
    Date, btoa, input, location: new URL(url), ReleaseObject: () => {},
    document: { querySelectorAll: () => [] },
    bg: {
      EPrivilege: PrivilegeError,
      app: { Application: { FInstance: app } },
      TBGFileOpenMode: { fomRead: 0 },
      selectAllAsync: (items) => (consume) => consume(items),
      forEach: (items, consume) => items.forEach(consume),
    },
  })
  // In the "hidden" mode Log out stays mounted but invisible, so Playwright never finds a clickable match.
  const shown = (selector) => loggedIn && !(logout === "hidden" && selector.includes("btnLogOut"))
  const page = {
    goto: (destination) => { url = destination },
    url: () => url,
    evaluate,
    waitForFunction: async (fn, input) => {
      assert.ok(evaluate(fn, input))
      return { dispose: async () => {} }
    },
    locator: (selector) => ({
      selector,
      first: () => ({ waitFor: async () => assert.equal(loggedIn, true) }),
      filter: ({ visible, has, hasNot }) => {
        if (visible === true) return page.locator(selector)
        assert.equal(selector, "html")
        assert.match(has.selector, /edtUsername/)
        assert.match(hasNot.selector, /btnAvatar/)
        return { waitFor: async () => assert.equal(loggedIn, false) }
      },
      isVisible: async () => shown(selector),
      click: async () => {
        assert.equal(loggedIn, true)
        if (!shown(selector)) throw Error("Fixture element is not visible")
        if (selector.includes("btnLogOut")) {
          if (logout === "refused") throw Error("Fixture refused logout")
          loggedIn = false
          await appendFile(evidence, "logout\n")
        } else assert.match(selector, /btnAvatar/)
      },
    }),
  }
  return {
    addInitScript: async () => {},
    pages: () => [page],
    close: () => appendFile(evidence, "browser closed\n"),
  }
}

for (const logout of ["confirmed", "refused", "hidden", "review"]) test({
  confirmed: "managed scan serves read-only storage over IPC and confirms logout before close",
  refused: "managed scan refuses a close ACK when guarded logout fails",
  hidden: "managed scan refuses a close ACK when Log out is not visible",
  review: "background package review reads an unsized stream and logs out",
}[logout],
  { timeout: 20_000 }, async (context) => {
  const directory = await mkdtemp(join(tmpdir(), "managed-package-scan-"))
  let child, exited
  context.after(async () => {
    if (child?.exitCode === null && child.signalCode === null) child.kill("SIGKILL")
    try { await exited } finally { await rm(directory, { recursive: true, force: true }) }
  })
  const node = basename(process.execPath)
  const browser = "browser-fixture"
  const evidence = join(directory, "browser-events")
  const fixture = pathToFileURL(join(directory, "playwright-fixture.cjs"))
  await writeFile(fixture, `exports.chromium = {
    launchPersistentContext: () => (${loginomFixture})(${JSON.stringify(evidence)}, ${JSON.stringify(logout)})
  };`)
  await copyFile(process.execPath, join(directory, node), constants.COPYFILE_FICLONE)
  await writeFile(join(directory, browser), "")
  const files = await Promise.all([node, browser].map(async (path) => ({
    path, sha256: createHash("sha256").update(await readFile(join(directory, path))).digest("hex"),
  })))
  await writeFile(join(directory, "resource-manifest.json"), JSON.stringify({
    protocol: 1, nodeVersion: process.versions.node, node, browser, files,
  }))
  const preload = `import { registerHooks } from 'node:module';
    registerHooks({ resolve(specifier, context, nextResolve) {
      if (specifier === 'playwright-core')
        return { url: ${JSON.stringify(fixture.href)}, format: 'commonjs', shortCircuit: true };
      return nextResolve(specifier, context);
    } });`
  child = fork(new URL("../src/managed-entry.mjs", import.meta.url), [], {
    execPath: join(directory, node),
    execArgv: ["--import", "data:text/javascript," + encodeURIComponent(preload)],
    stdio: ["ignore", "ignore", "inherit", "ipc"],
  })
  exited = once(child, "exit")
  const request = async (operation, input) => {
    const pending = once(child, "message", { signal: AbortSignal.timeout(10_000) })
    child.send({ id: operation, operation, input })
    const [reply] = await pending
    assert.equal(reply.id, operation)
    return reply
  }
  const start = {
    protocol: 1, generation: 2, chat: "fixture", stateDir: join(directory, "state"), resources: directory,
    headless: true,
    connection: { url: "http://127.0.0.1", username: "fixture", password: "", apiKey: "" },
  }
  if (logout === "review") {
    assert.deepEqual(await request("start", {
      ...start, packageFolder: "/common", packagePath: "/common/Example.lgp",
    }), { id: "start", result: { packageBytes: "UEsDBP8=", protocol: 1, generation: 2 } })
    assert.equal(await readFile(evidence, "utf8"), "logout\nbrowser closed\n")
    assert.deepEqual(await request("close"), { id: "close", result: { closed: true } })
    assert.deepEqual(await exited, [0, null])
    return
  }

  assert.deepEqual(await request("start", { ...start, packageScan: true }),
    { id: "start", result: { packageScan: true, protocol: 1, generation: 2 } })
  assert.deepEqual(await request("packageList", "/"), { id: "packageList", result: { folder: "/", slow: false, entries: [
    { kind: "folder", name: "common", path: "/common" },
    { kind: "folder", name: "granted", path: "/granted" },
  ] } })
  const listing = await request("packageList", "/granted")
  const archive = await request("packageRead", "/granted/Example.lgp")
  assert.deepEqual(listing, { id: "packageList", result: { folder: "/granted", slow: false, entries: [
    { kind: "package", name: "Example.lgp", path: "/granted/Example.lgp", sizeBytes: 5, modifiedAt: "2026-01-02T03:04:05.000Z" },
  ] } })
  assert.deepEqual(archive, { id: "packageRead", result: "UEsDBP8=" })
  assert.deepEqual(await request("packageList", "/common/denied"), {
    id: "packageList", error: "LOGINOM_PACKAGE_FOLDER_ACCESS_DENIED",
  })
  assert.deepEqual(await request("packageRead", "/granted/../Example.lgp"), {
    id: "packageRead", error: "LOGINOM_PACKAGE_FOLDER_INVALID",
  })
  assert.deepEqual(await request("list"), { id: "list", error: "LOGINOM_REQUEST_INVALID" })
  assert.deepEqual(await request("close"), logout !== "confirmed"
    ? { id: "close", error: "LOGINOM_RUNTIME_CLEANUP_FAILED" }
    : { id: "close", result: { closed: true } })
  assert.equal(await readFile(evidence, "utf8"), logout !== "confirmed" ? "browser closed\n" : "logout\nbrowser closed\n")
  assert.deepEqual(await exited, [logout !== "confirmed" ? 1 : 0, null])
})
