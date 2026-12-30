import { afterEach, expect, test } from "bun:test"
import { createHash } from "node:crypto"
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { TextReader, Uint8ArrayReader, Uint8ArrayWriter, ZipWriter } from "@zip.js/zip.js"
import { SessionID } from "@opencode/schema/session-id"
import { readReferenceTarget, scanPackageReferences } from "../src/package-references"
import type { FolderListing } from "../src/package-folder"

const guid = (number: number) => `a1000000-0000-4000-8000-${number.toString(16).padStart(12, "0")}`
const originalPath = "/analyst/Исходный.lgp"
const copyPath = "/analyst/Копии агента/Исходный — правка агента.lgp"
const dependentPath = "/common/Отчёт.lgp"
const target = { originalPath, copyPath, homeFolder: "/analyst" }
const output = guid(20)

function node(id: number, label: string, reference?: number, port: string | undefined = output) {
  return `<Item Guid="${guid(id)}" DisplayName="${label}"><OutputPorts>${port ? `<Item Guid="${port}"/>` : ""}</OutputPorts>
    ${reference ? `<Component><Engine xsi:type="TBGReferenceNodeComponentEngine" GlobalNodeID="${guid(reference).toUpperCase()}"/></Component>` : ""}</Item>`
}

async function archive(id: number, nodes: string, hint?: string, binary?: "PackageIndex" | "References") {
  const zip = new ZipWriter(new Uint8ArrayWriter())
  const options = { useWebWorkers: false }
  await zip.add("PackageInfo.xml", new TextReader(`<PackageInfo Guid="${guid(id)}"/>`), options)
  if (binary) await zip.add(binary + ".bin", new Uint8ArrayReader(Uint8Array.of(1, 2, 3)), options)
  if (binary !== "References") {
    await zip.add("References.xml", new TextReader(hint !== undefined
      ? `<References><Item Guid="${guid(31)}" HintPath="${hint}"><Name Guid="${guid(1)}" Name="original" VersionMask="^1.0.0"/></Item></References>`
      : "<References/>"), options)
  }
  await zip.add("Unit_0/Unit.xml", new TextReader(`<Unit xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
    <WorkFlow><Nodes>${nodes}</Nodes></WorkFlow></Unit>`), options)
  return zip.close()
}

const pkg = (path: string) => ({ kind: "package" as const, name: path.split("/").at(-1) ?? "", path,
  modifiedAt: "2026-11-27T10:00:00.000Z", sizeBytes: 100 })
const folderEntry = (path: string) => ({ kind: "folder" as const, name: path.split("/").at(-1) ?? "", path })

async function fixture(hint = originalPath) {
  const unrelated = "/common/Другой.lgp"
  const files = new Map([
    [originalPath, await archive(1, node(10, "Сохранённый") + node(11, "Удалённый") + node(12, "Без выхода"))],
    [copyPath, await archive(2, node(10, "Переименован") + node(12, "Порт заменён", undefined, guid(21)))],
    [dependentPath, await archive(3, node(41, "Первая ссылка", 10) + node(42, "Вторая ссылка", 11)
      + node(43, "Третья ссылка", 12) + node(44, "Локальный", 19) + node(19, "Местный источник"), hint)],
    [unrelated, await archive(4, node(45, "Локальный источник"))],
  ])
  const folders = new Map<string, FolderListing["entries"]>([
    ["/", [folderEntry(target.homeFolder), folderEntry("/common")]],
    [target.homeFolder, [pkg(originalPath), { kind: "folder", name: "Копии агента", path: "/analyst/Копии агента" }]],
    ["/analyst/Копии агента", [pkg(copyPath)]],
    ["/common", [pkg(dependentPath), pkg(unrelated)]],
  ])
  const storage = {
    async list(folder: string, signal: AbortSignal) {
      signal.throwIfAborted()
      const entries = folders.get(folder)
      if (!entries) throw Error("LOGINOM_PACKAGE_FOLDER_ACCESS_DENIED")
      return { folder, entries, slow: false }
    },
    async read(path: string, signal: AbortSignal) {
      signal.throwIfAborted()
      const bytes = files.get(path)
      if (!bytes) throw Error("missing fixture")
      return bytes
    },
  }
  let active = 0
  return { files, folders, storage, unrelated, active: () => active,
    async using(work: (source: typeof storage) => Promise<void>) {
      active++
      try { await work(storage) } finally { active-- }
    } }
}

test("reports cross-package links by GUID, including removed nodes and changed output GUIDs", async () => {
  const sample = await fixture()
  const result = await scanPackageReferences(target, sample.using, new AbortController().signal)
  const hash = async (path: string) => createHash("sha256")
    .update(await sample.storage.read(path, new AbortController().signal)).digest("hex")
  const fingerprint = createHash("sha256")
    .update(JSON.stringify([originalPath, copyPath, await hash(originalPath), await hash(copyPath)])).digest("hex")
  expect(result).toEqual({
    status: "scanned", complete: true, timedOut: false, packagesScanned: 2, foldersWithoutAccess: 0,
    replacementSelection: { sourcePath: copyPath, fingerprint },
    notChecked: ["inaccessible_folders", "version_compatibility", "schedules", "open_users"],
    packages: [{ path: dependentPath, name: "Отчёт.lgp", targetMatch: "path", references: [
      { node: { guid: guid(41), label: "Первая ссылка" }, target: { guid: guid(10), label: "Сохранённый" },
        copy: "node_and_outputs_present" },
      { node: { guid: guid(42), label: "Вторая ссылка" }, target: { guid: guid(11), label: "Удалённый" },
        copy: "node_missing" },
      { node: { guid: guid(43), label: "Третья ссылка" }, target: { guid: guid(12), label: "Без выхода" },
        copy: "outputs_missing" },
    ] }],
  })
  expect(sample.active()).toBe(0)
})

test("resolves server hints with backslashes from the storage root", async () => {
  const sample = await fixture(originalPath.slice(1).replaceAll("/", "\\"))
  expect(await scanPackageReferences(target, sample.using, new AbortController().signal)).toMatchObject({
    status: "scanned", complete: true, packages: [{ path: dependentPath }],
  })
})

test("follows a granted root reported by Loginom beyond the personal and common folders", async () => {
  const sample = await fixture()
  const granted = "/granted/Consumer.lgp"
  sample.files.set(granted, await sample.storage.read(dependentPath, new AbortController().signal))
  sample.folders.set("/common", [])
  sample.folders.set("/granted", [pkg(granted)])
  sample.folders.set("/", [folderEntry(target.homeFolder), folderEntry("/common"), folderEntry("/granted")])
  expect(await scanPackageReferences(target, sample.using, new AbortController().signal)).toMatchObject({
    status: "scanned", complete: true, packagesScanned: 1, packages: [{ path: granted }],
  })
})

test("retains known folder results but reports incomplete coverage when root enumeration fails", async () => {
  const sample = await fixture()
  const list = sample.storage.list
  sample.storage.list = async (path, signal) => {
    if (path === "/") throw Error("LOGINOM_PACKAGE_FOLDER_UNAVAILABLE")
    return list(path, signal)
  }
  expect(await scanPackageReferences(target, sample.using, new AbortController().signal)).toMatchObject({
    status: "scanned", complete: false, timedOut: false, packagesScanned: 2, foldersWithoutAccess: 0,
    packages: [{ path: dependentPath }],
  })
})

test("cannot check node presence when the copy only has a binary package index", async () => {
  const sample = await fixture()
  sample.files.set(copyPath, await archive(2, "", undefined, "PackageIndex"))
  expect(await scanPackageReferences(target, sample.using, new AbortController().signal)).toMatchObject({
    status: "not_checked", reason: "unavailable", complete: false, packages: [], packagesScanned: 0,
  })
})

test("reports incomplete coverage and does not count a dependency with binary references", async () => {
  const sample = await fixture()
  sample.files.set(sample.unrelated, await archive(4, node(45, "Ссылка", 10), undefined, "References"))
  expect(await scanPackageReferences(target, sample.using, new AbortController().signal)).toMatchObject({
    status: "scanned", complete: false, packagesScanned: 1, packages: [{ path: dependentPath }],
  })
})

test("does not offer a replacement selection if the saved version's bytes changed", async () => {
  const sample = await fixture()
  expect(await scanPackageReferences({ ...target, versionHash: "0".repeat(64) }, sample.using,
    new AbortController().signal)).toMatchObject({
    status: "not_checked", reason: "unavailable", complete: false, packages: [],
  })
})

test("counts only explicit folder denials and retains results from readable folders", async () => {
  const sample = await fixture()
  sample.folders.set("/common", [
    { kind: "folder", name: "Недоступная", path: "/common/Недоступная" }, pkg(dependentPath),
  ])
  expect(await scanPackageReferences(target, sample.using, new AbortController().signal)).toMatchObject({
    status: "scanned", complete: false, timedOut: false, packagesScanned: 1, foldersWithoutAccess: 1,
    packages: [{ path: dependentPath }],
  })
  expect(sample.active()).toBe(0)
})

test("deadline returns already inspected packages and closes storage", async () => {
  const sample = await fixture()
  const read = sample.storage.read
  sample.storage.read = (path, signal) => path === sample.unrelated
    ? new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }))
    : read(path, signal)
  expect(await scanPackageReferences(target, sample.using, new AbortController().signal, 750)).toMatchObject({
    status: "scanned", complete: false, timedOut: true, packagesScanned: 1, foldersWithoutAccess: 0,
    packages: [{ path: dependentPath }],
  })
  expect(sample.active()).toBe(0)
})

test("caller cancellation returns no success and closes storage", async () => {
  const sample = await fixture()
  const controller = new AbortController()
  sample.storage.list = async () => {
    controller.abort(Error("cancelled"))
    throw controller.signal.reason
  }
  await expect(scanPackageReferences(target, sample.using, controller.signal)).rejects.toThrow("cancelled")
  expect(sample.active()).toBe(0)
})

const scratch: string[] = []
afterEach(async () => {
  await Promise.all(scratch.splice(0).map((path) => rm(path, { recursive: true, force: true })))
})

test.each(["symlink", "separate file"] as const)("reports matching bytes without claiming file identity for a %s", async (kind) => {
  const root = await mkdtemp(join(tmpdir(), "loginom-reference-alias-"))
  scratch.push(root)
  const backing = join(root, "Original.lgp")
  const alias = join(root, "ReportSource.lgp")
  const hint = "/common/ReportSource.lgp"
  const sample = await fixture(hint)
  const read = sample.storage.read
  await writeFile(backing, await read(originalPath, new AbortController().signal))
  if (kind === "symlink") await symlink(backing, alias, "file")
  else await writeFile(alias, await readFile(backing))
  sample.storage.read = (path, signal) =>
    path === hint || path === originalPath ? readFile(path === hint ? alias : backing, { signal }) : read(path, signal)
  sample.folders.set("/common", [pkg(dependentPath), pkg(hint), pkg(sample.unrelated)])
  expect(await scanPackageReferences(target, sample.using, new AbortController().signal)).toMatchObject({
    status: "scanned", complete: false, timedOut: false, packagesScanned: 3,
    packages: [{ path: dependentPath, targetMatch: "same_bytes", references: [
      { copy: "node_and_outputs_present" }, { copy: "node_missing" }, { copy: "outputs_missing" },
    ] }],
  })
})

test.each(["missing path", "different bytes", "missing hint"] as const)(
  "makes coverage incomplete without asserting a dependency for %s with the same package GUID",
  async (kind) => {
    const hint = "/common/OtherSource.lgp"
    const sample = await fixture(kind === "missing hint" ? "" : hint)
    if (kind === "different bytes") sample.files.set(hint, await archive(1, node(10, "Другая версия")))
    expect(await scanPackageReferences(target, sample.using, new AbortController().signal)).toMatchObject({
      status: "scanned", complete: false, timedOut: false, packagesScanned: 2, packages: [],
    })
  },
)

test("reads the selected replacement source only from the bound account and session journal", async () => {
  const root = await mkdtemp(join(tmpdir(), "loginom-references-"))
  scratch.push(root)
  const sessionID = SessionID.create()
  const chat = createHash("sha256").update(sessionID).digest("hex")
  const connection = { url: "https://app.loginom.ai/app", username: "analyst" }
  const scope = createHash("sha256").update(JSON.stringify(["https://app.loginom.ai", "/app/", "analyst"])).digest("hex")
  const file = join(root, "runtime", "package-copies", scope, chat, "package-copy.json")
  const signal = new AbortController().signal
  const select = (sourcePath: string, account = connection, session = sessionID) =>
    readReferenceTarget(join(root, "runtime"), { sessionID: session, sourcePath }, account, signal)
  await mkdir(dirname(file), { recursive: true })
  const version = "/analyst/Version2.lgp"
  const versionHash = "a".repeat(64)
  const copy = { original: originalPath, path: copyPath }
  await writeFile(file, JSON.stringify({ copy }))
  expect(await select(copyPath)).toEqual({ originalPath, copyPath })
  await writeFile(file, JSON.stringify({ copy: { ...copy, version } }))
  expect(await select(version)).toBeUndefined()
  const versions = { [version]: { original: originalPath, hash: versionHash } }
  await writeFile(file, JSON.stringify({
    copy: { original: "/analyst/Other.lgp", path: "/analyst/NewDraft.lgp" },
    versions,
  }))
  expect(await select(version)).toEqual({ originalPath, copyPath: version, versionHash })
  expect(await select("/analyst/Unknown.lgp")).toBeUndefined()
  await writeFile(file, JSON.stringify({
    copy: { original: "/analyst/Other.lgp", path: "/analyst/NewDraft.lgp" },
    versions: { [version]: { ...versions[version], undone: true } },
  }))
  expect(await select(version)).toBeUndefined()
  await writeFile(file, JSON.stringify({ copy: { ...copy, version }, versions }))
  expect(await select(version)).toEqual({ originalPath, copyPath: version, versionHash })
  expect(await select(copyPath)).toBeUndefined()
  await writeFile(file, JSON.stringify({ copy: { ...copy, version, discarded: true }, versions }))
  expect(await select(version, { ...connection, url: "https://app.loginom.ai/app/?testable=true" }))
    .toEqual({ originalPath, copyPath: version, versionHash })
  expect(await select(version, { ...connection, username: "other" })).toBeUndefined()
  expect(await select(version, { ...connection, url: "https://other.example/app/" })).toBeUndefined()
  expect(await select(version, connection, SessionID.create())).toBeUndefined()
  await writeFile(file, JSON.stringify({ copy: { ...copy, discarded: true } }))
  expect(await select(copyPath)).toBeUndefined()
  await writeFile(file, JSON.stringify({ pending: { action: "replace-original" }, copy: { original: originalPath, path: copyPath } }))
  await expect(select(copyPath)).rejects.toThrow("LOGINOM_PACKAGE_FOLDER_UNAVAILABLE")
})
