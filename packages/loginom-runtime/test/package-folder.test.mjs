import assert from "node:assert/strict"
import test from "node:test"
import { createContext, runInContext } from "node:vm"
import { readPackageFolders, readStoredPackage, uploadPackage } from "../src/package-folder.mjs"

const origin = "https://stand.example.test"
const folder = "/user"
const username = "fixture-user"
const personal = "/fixture-user/"
const older = { FileName: "Анализ.lgp", Size: 32, Time: new Date("2026-01-01T10:00:00Z") }
const newer = { FileName: "Продажи.LGP", Size: 128, Time: new Date("2026-02-03T14:30:00Z") }
const expected = [
  { kind: "folder", name: "Архив", path: "/user/Архив" },
  { kind: "package", name: "Продажи.LGP", path: "/user/Продажи.LGP", sizeBytes: 128, modifiedAt: "2026-02-03T14:30:00.000Z" },
  { kind: "package", name: "Анализ.lgp", path: "/user/Анализ.lgp", sizeBytes: 32, modifiedAt: "2026-01-01T10:00:00.000Z" },
]

test("reading a selected storage package opens the exact file read-only and releases both handles", async () => {
  const fixtureBrowser = fixture()
  const options = { path: "/fixture-user/Архив/Архив.lgp", origin, username, deadline: Date.now() + 20_000 }
  const bytes = Buffer.from([80, 75, 0, 255])
  const info = { Size: bytes.length }
  const stream = { Size: bytes.length, ReadBuffer: (buffer) => buffer.set(bytes) }
  Object.assign(fixtureBrowser.storage, {
    GetFileInfo(path) {
      assert.equal(path, options.path)
      return info
    },
    OpenFile(path, mode) {
      assert.equal(path, options.path)
      assert.equal(mode, "read")
      return stream
    },
  })

  await assert.rejects(readStoredPackage(fixtureBrowser.page, { ...options, path: "/other-account/Архив.lgp" }))
  assert.equal(await readStoredPackage(fixtureBrowser.page, { ...options, username: "other-account", path: "/other-account/Архив.lgp" }), null)
  await assert.rejects(readStoredPackage(fixtureBrowser.page, { ...options, path: "/user/../Архив.lgp" }))
  assert.deepEqual(fixtureBrowser.released, [])
  assert.equal(await readStoredPackage(fixtureBrowser.page, options), bytes.toString("base64"))
  assert.deepEqual(fixtureBrowser.released, [info, stream])
})

test("a storage stream without Size reads the file's bytes while its size holds", async () => {
  // The stand's FileStorage stream reports no Size; its ReadBuffer still returns the file's bytes.
  const options = { path: "/user/Архив/Архив.lgp", origin, username, deadline: Date.now() + 20_000, unsizedStream: true }
  const bytes = Buffer.from([80, 75, 3, 4, 0, 255])
  for (const sizes of [[bytes.length, bytes.length], [bytes.length, bytes.length + 1]]) {
    const fixtureBrowser = fixture()
    const infos = sizes.map((Size) => ({ Size }))
    const stream = { ReadBuffer: (buffer) => buffer.set(bytes.subarray(0, buffer.length)) }
    Object.assign(fixtureBrowser.storage, {
      GetFileInfo: () => infos.shift(),
      OpenFile: () => stream,
    })
    const read = await readStoredPackage(fixtureBrowser.page, options)
    // The file that grew after its size was taken is not read as a prefix.
    assert.equal(read, sizes[1] === bytes.length ? bytes.toString("base64") : null)
    assert.equal(infos.length, 0)
    assert.equal(fixtureBrowser.released.at(-1), stream)
  }
})

for (const stage of ["before", "during"]) {
  test(`rejects a stored package whose open stream disagrees with metadata ${stage} the read`, async () => {
    const browser = fixture()
    const info = { Size: stage === "before" ? 5 : 12 }
    let read = false
    const stream = {
      Size: 12,
      ReadBuffer(chunk) {
        read = true
        chunk.fill(1, 0, 5)
        this.Size = 5
      },
    }
    browser.storage.OpenFile = () => stream
    browser.storage.GetFileInfo = () => info
    assert.equal(await readStoredPackage(browser.page, {
      origin, username, path: "/common/Report.lgp", deadline: Date.now() + 20_000,
    }), null)
    assert.equal(read, stage === "during")
    assert.deepEqual(browser.released, [info, stream])
  })
}

test("uploads exact bytes as a copy and never overwrites an existing package", async () => {
  const files = new Map()
  const bytes = Buffer.concat([Buffer.alloc(512 * 1024, 47), Buffer.from("demo")])
  const path = "/fixture-user/Продажи.lgp"
  const date = new Date("2026-11-25T15:11:00Z")
  for (const exists of [false, true]) {
    const f = fixture()
    Object.assign(f.storage, {
      CreateFile(name) {
        const chunks = []
        files.set(name, chunks)
        return { WriteBuffer: (chunk) => chunks.push(Buffer.from(chunk)) }
      },
      MoveFile(from, to, overwrite) {
        if (!overwrite && files.has(to)) return false
        files.set(to, files.get(from))
        files.delete(from)
        return true
      },
      GetFileInfo(name) {
        return files.has(name) ? { Size: Buffer.concat(files.get(name)).length, Time: date } : null
      },
      OpenFile(name) {
        const content = Buffer.concat(files.get(name))
        return { Size: content.length, ReadBuffer: buffer => buffer.set(content) }
      },
      DeleteFile(name) { return files.delete(name) },
    })
    const copy = (content) => uploadPackage(f.page, {
      origin, username, temporary: "fixture", upload: { name: "Продажи.lgp", content },
    })
    if (exists) await assert.rejects(copy(Buffer.from("other").toString("base64")), { message: "LOGINOM_PACKAGE_UPLOAD_NAME_TAKEN" })
    else {
      assert.deepEqual({ ...(await copy(bytes.toString("base64"))) }, {
        kind: "package", name: "Продажи.lgp", path, sizeBytes: bytes.length, modifiedAt: date.toISOString(),
      })
      f.fileList.GetDirectoryItems = () => []
      f.fileList.GetFileInfoItemsEx = (directory) => files.has(directory + "Продажи.lgp")
        ? [{ ...f.storage.GetFileInfo(path), FileName: "Продажи.lgp" }]
        : []
      const { listings: [listing] } = await f.read()
      assert.deepEqual(listing.entries.map(entry => entry.name), ["Продажи.lgp"])
      const fromPicker = await readStoredPackage(f.page, {
        path: listing.entries[0].path, origin, username, deadline: Date.now() + 20_000,
      })
      assert.equal(fromPicker, bytes.toString("base64"))
    }
    assert.deepEqual([...files.keys()], [path])
    assert.deepEqual(Buffer.concat(files.get(path)), bytes)
  }
})

for (const reply of ["throws", "false"]) {
  test(`a completed MoveFile without a positive reply (${reply}) leaves the copy and reports uncertainty`, async () => {
    const f = fixture()
    const files = new Map()
    const bytes = Buffer.from("demo")
    Object.assign(f.storage, {
      CreateFile(name) { return { WriteBuffer: chunk => files.set(name, Buffer.from(chunk)) } },
      MoveFile(from, to) {
        files.set(to, files.get(from))
        files.delete(from)
        if (reply === "throws") throw Error("move reply lost")
        return false
      },
      GetFileInfo(name) { return files.has(name) ? { Size: files.get(name).length } : null },
      DeleteFile(name) { return files.delete(name) },
    })
    await assert.rejects(uploadPackage(f.page, {
      origin, username, temporary: "lost-reply", upload: { name: "Copy.lgp", content: bytes.toString("base64") },
    }), { message: "LOGINOM_PACKAGE_UPLOAD_UNCERTAIN" })
    assert.deepEqual([...files], [["/fixture-user/Copy.lgp", bytes]])
  })
}

for (const { description, occupied, lost, outcome } of [
  { description: "a refusal with a free destination", occupied: false, outcome: "UNCONFIRMED" },
  { description: "a refusal with a same-size existing destination", occupied: true, outcome: "NAME_TAKEN" },
  { description: "a lost reply with both files the same size", occupied: true, lost: true, outcome: "UNCERTAIN" },
]) {
  test(`MoveFile handles ${description} with its staged file intact`, async () => {
    const f = fixture()
    const path = "/fixture-user/Copy.lgp"
    const staged = "/fixture-user/.loginom-agent-existing.part"
    const existing = Buffer.from("same")
    const bytes = Buffer.from("demo")
    const expected = new Map(occupied ? [[path, existing]] : [])
    const files = new Map(expected)
    Object.assign(f.storage, {
      CreateFile(name) { return { WriteBuffer: chunk => files.set(name, Buffer.from(chunk)) } },
      MoveFile() {
        if (lost) throw Error("move reply lost")
        return false
      },
      GetFileInfo(name) { return files.has(name) ? { Size: files.get(name).length } : null },
      DeleteFile(name) { return files.delete(name) },
    })
    await assert.rejects(uploadPackage(f.page, {
      origin, username, temporary: "existing", upload: { name: "Copy.lgp", content: bytes.toString("base64") },
    }), { message: "LOGINOM_PACKAGE_UPLOAD_" + outcome })
    if (lost) expected.set(staged, bytes)
    assert.deepEqual(files, expected)
  })
}

test("a failed destination read after MoveFile leaves the staged bytes for inspection", async () => {
  const f = fixture()
  const files = new Map()
  const bytes = Buffer.from("demo")
  Object.assign(f.storage, {
    CreateFile(name) { return { WriteBuffer: chunk => files.set(name, Buffer.from(chunk)) } },
    MoveFile() { throw Error("move reply lost") },
    GetFileInfo() { throw Error("storage disconnected") },
    DeleteFile(name) { return files.delete(name) },
  })
  await assert.rejects(uploadPackage(f.page, {
    origin, username, temporary: "no-readback", upload: { name: "Copy.lgp", content: bytes.toString("base64") },
  }), { message: "LOGINOM_PACKAGE_UPLOAD_UNCERTAIN" })
  assert.deepEqual([...files], [["/fixture-user/.loginom-agent-no-readback.part", bytes]])
})

for (const callerAborted of [false, true]) {
  test(callerAborted
    ? "caller cancellation still rejects an upload with a late confirmation"
    : "returns a confirmed upload received after the upload timeout", async t => {
    t.mock.timers.enable({ apis: ["setTimeout"] })
    const f = fixture()
    const abort = new AbortController()
    const reason = Error("picker closed")
    const reading = Promise.withResolvers()
    const readback = Promise.withResolvers()
    const cancelling = Promise.withResolvers()
    const files = new Map()
    const bytes = Buffer.from("demo")
    const path = "/fixture-user/Copy.lgp"
    const date = new Date("2026-11-25T15:11:00Z")
    Object.assign(f.storage, {
      CreateFile(name) { return { WriteBuffer: chunk => files.set(name, Buffer.from(chunk)) } },
      MoveFile(from, to) {
        files.set(to, files.get(from))
        files.delete(from)
        return true
      },
      async GetFileInfo(name) {
        reading.resolve()
        await readback.promise
        return { Size: files.get(name).length, Time: date }
      },
      DeleteFile(name) { return files.delete(name) },
    })
    const evaluate = f.page.evaluate
    let response
    f.page.evaluate = (fn, input) => {
      if (typeof input !== "string") {
        response = evaluate(fn, input)
        return response
      }
      cancelling.resolve()
      return response.then(() => evaluate(fn, input))
    }
    const upload = uploadPackage(f.page, {
      origin, username, temporary: "late-move", signal: abort.signal, upload: {
        name: "Copy.lgp", content: bytes.toString("base64"),
      },
    })
    const result = callerAborted
      ? assert.rejects(upload, error => error === reason)
      : upload.then(entry => assert.deepEqual({ ...entry }, {
        kind: "package", name: "Copy.lgp", path, sizeBytes: bytes.length, modifiedAt: date.toISOString(),
      }))
    await reading.promise
    if (callerAborted) abort.abort(reason)
    else t.mock.timers.tick(60_000)
    await cancelling.promise
    readback.resolve()
    await result
    assert.deepEqual([...files], [[path, bytes]])
  })
}

test("a move that never replies before the upload deadline leaves the copy and reports uncertainty", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] })
  const f = fixture()
  const moved = Promise.withResolvers()
  const files = new Map()
  const bytes = Buffer.from("demo")
  Object.assign(f.storage, {
    CreateFile(name) { return { WriteBuffer: chunk => files.set(name, Buffer.from(chunk)) } },
    MoveFile(from, to) {
      files.set(to, files.get(from))
      files.delete(from)
      moved.resolve()
      return new Promise(() => {})
    },
    GetFileInfo(name) { return files.has(name) ? { Size: files.get(name).length } : null },
    DeleteFile(name) { return files.delete(name) },
  })
  const pending = assert.rejects(uploadPackage(f.page, {
    origin, username, temporary: "move-timeout", upload: { name: "Copy.lgp", content: bytes.toString("base64") },
  }), { message: "LOGINOM_PACKAGE_UPLOAD_UNCERTAIN" })
  await moved.promise
  t.mock.timers.tick(60_000)
  await new Promise(resolve => setImmediate(resolve))
  t.mock.timers.tick(6_000)
  await pending
  assert.deepEqual([...files], [["/fixture-user/Copy.lgp", bytes]])
})

for (const readback of ["missing", "wrong size", "failed"]) {
  test("the moved copy is kept but its upload is uncertain when readback is " + readback, async () => {
    const f = fixture()
    const files = new Set()
    Object.assign(f.storage, {
      CreateFile(name) { files.add(name); return { WriteBuffer() {} } },
      MoveFile(from, to) { assert.equal(files.delete(from), true); files.add(to); return true },
      GetFileInfo() {
        if (readback === "failed") throw Error("readback failed")
        if (readback === "missing") return null
        return { Size: 999, Time: new Date() }
      },
      DeleteFile(name) { files.delete(name); return true },
    })
    await assert.rejects(uploadPackage(f.page, {
      origin, username, temporary: "readback", upload: { name: "Copy.lgp", content: "ZGVtbw==" },
    }), { message: "LOGINOM_PACKAGE_UPLOAD_UNCERTAIN" })
    assert.deepEqual([...files], ["/fixture-user/Copy.lgp"])
  })
}

test("cancelling an active package write removes its temporary file and never moves it", async () => {
  const f = fixture()
  const abort = new AbortController()
  const writing = Promise.withResolvers()
  const release = Promise.withResolvers()
  const staged = new Set()
  Object.assign(f.storage, {
    CreateFile(name) {
      staged.add(name)
      return { async WriteBuffer() { writing.resolve(); await release.promise } }
    },
    MoveFile() { assert.fail("cancelled upload moved its staged file") },
    DeleteFile(name) { return staged.delete(name) },
  })
  const pending = uploadPackage(f.page, {
    origin, username, temporary: "abort", signal: abort.signal,
    upload: { name: "Copy.lgp", content: Buffer.from("sample").toString("base64") },
  })
  await writing.promise
  abort.abort(Error("cancelled"))
  release.resolve()
  await assert.rejects(pending, { message: "cancelled" })
  assert.deepEqual([...staged], [])
})

test("a timed-out WriteBuffer removes its staged file even if the write never settles", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] })
  const f = fixture()
  const writing = Promise.withResolvers()
  const staged = new Set()
  Object.assign(f.storage, {
    CreateFile(name) {
      staged.add(name)
      return { WriteBuffer() { writing.resolve(); return new Promise(() => {}) } }
    },
    MoveFile() { assert.fail("timed-out upload moved its staged file") },
    DeleteFile(name) { assert.equal(staged.delete(name), true); f.events.push(["delete staged file"]); return true },
  })
  const pending = uploadPackage(f.page, {
    origin, username, temporary: "timeout",
    upload: { name: "Copy.lgp", content: Buffer.from("sample").toString("base64") },
  })
  await writing.promise
  assert.equal(staged.size, 1)
  t.mock.timers.tick(60_000)
  await assert.rejects(pending, { message: "LOGINOM_PACKAGE_FOLDER_UNAVAILABLE" })
  assert.equal(staged.size, 0)
  assert.deepEqual(f.events, [["delete staged file"]])
})

for (const stop of ["cancel", "timeout"]) {
  test(`${stop} removes the staged file even when CreateFile never returns its handle`, async t => {
    t.mock.timers.enable({ apis: ["setTimeout"] })
    const f = fixture()
    const abort = new AbortController()
    const created = Promise.withResolvers()
    const staged = new Set()
    Object.assign(f.storage, {
      CreateFile(name) {
        staged.add(name)
        created.resolve()
        return new Promise(() => {})
      },
      MoveFile() { assert.fail("unconfirmed upload moved its staged file") },
      DeleteFile(name) { assert.equal(staged.delete(name), true); f.events.push(["delete staged file", name]); return true },
    })
    const pending = assert.rejects(uploadPackage(f.page, {
      origin, username, temporary: "no-handle", signal: abort.signal,
      upload: { name: "Copy.lgp", content: Buffer.from("sample").toString("base64") },
    }), { message: stop === "cancel" ? "cancelled" : "LOGINOM_PACKAGE_FOLDER_UNAVAILABLE" })
    await created.promise
    if (stop === "cancel") abort.abort(Error("cancelled"))
    else t.mock.timers.tick(60_000)
    await new Promise(resolve => setImmediate(resolve))
    t.mock.timers.tick(4_000)
    await pending
    assert.deepEqual([...staged], [])
    assert.deepEqual(f.events, [["delete staged file", "/fixture-user/.loginom-agent-no-handle.part"]])
  })
}

for (const result of ["late reply", "late file without reply", "no reply or file", "rejected request without a file"]) {
  test(`cancelling CreateFile handles ${result} before returning`, async t => {
    t.mock.timers.enable({ apis: ["setTimeout"] })
    const f = fixture()
    const abort = new AbortController()
    const requested = Promise.withResolvers()
    const response = Promise.withResolvers()
    const staged = new Set()
    const stream = { WriteBuffer() { assert.fail("cancelled upload wrote to the file") } }
    Object.assign(f.storage, {
      CreateFile(name) { requested.resolve(name); return response.promise },
      MoveFile() { assert.fail("cancelled upload moved its staged file") },
      DeleteFile(name) {
        if (!staged.delete(name)) return false
        f.events.push(["delete staged file", name])
        return true
      },
      GetFileInfo(name) { return staged.has(name) ? {} : null },
    })
    const uncertain = result === "no reply or file" || result === "rejected request without a file"
    const pending = assert.rejects(uploadPackage(f.page, {
      origin, username, temporary: "late-create", signal: abort.signal,
      upload: { name: "Copy.lgp", content: Buffer.from("sample").toString("base64") },
    }), { message: uncertain ? "LOGINOM_RUNTIME_CLEANUP_FAILED" : "cancelled" })
    const path = await requested.promise
    abort.abort(Error("cancelled"))
    await new Promise(resolve => setImmediate(resolve))
    if (result === "rejected request without a file") response.reject(Error("connection interrupted"))
    if (!uncertain) staged.add(path)
    if (result === "late reply") response.resolve(stream)
    else t.mock.timers.tick(4_000)
    await pending
    assert.equal(staged.size, 0)
    assert.deepEqual(f.events, [
      ...(uncertain ? [] : [["delete staged file", "/fixture-user/.loginom-agent-late-create.part"]]),
    ])
    if (result === "late reply") assert.deepEqual(f.released, [stream])
  })
}

function fixture() {
  const events = [], released = []
  const fileList = {
    GetDirectoryItems(path) {
      events.push(["directories", path])
      return [{ FileName: "Архив", Attributes: 4 }]
    },
    GetFileInfoItemsEx(path, masks) {
      events.push(["packages", path, ...masks])
      return [older, { ...newer, internalToken: "private-native-value" }]
    },
  }
  const storage = { FileInfoList: fileList }
  const connection = { Connected: true, UserName: username, Session: { get_FileStorage: async () => storage } }
  const data = [
    { FileName: "..", Type: 2 },
    { FileName: "Архив", Type: 1, FilePath: personal + "Архив/", id: personal + "Архив/" },
    { FileName: "notes.txt", Type: 0 },
    ...[older, newer].map(file => ({ ...file, Type: 0, FilePath: personal + file.FileName, id: personal + file.FileName })),
  ]
  class FileStorageForm {
    CurrentDirPath = "/common/"
    FFileSenderManager = { CurrentDirectory: this.CurrentDirPath }
    FFileStore = {
      $className: "bg.filedialog.FileStore",
      isLoading: () => false,
      isFiltered: () => false,
      getCount: () => data.length,
      getTotalCount: () => data.length,
      getRange: () => data.map(data => ({ data, isModel: true })),
    }
    async SetCurrentDirLockWrapper(path) {
      events.push(["navigate in Files", path])
      this.CurrentDirPath = path
      this.FPreviousFolder = path
      this.FFileSenderManager.CurrentDirectory = path
    }
  }
  const form = new FileStorageForm()
  let activeForm
  const app = {
    FServerConnection: connection,
    FMainForm: {
      FMapTree: { FServerConnection: connection },
      Items: { Workspace: { getActiveTab: () => ({ Controller: { FController: activeForm } }) } },
    },
  }
  const scope = createContext({
    Date, atob, btoa, location: new URL(origin),
    setTimeout: (...args) => setTimeout(...args),
    clearTimeout: (...args) => clearTimeout(...args),
    ReleaseObject: (value, awaited) => { assert.equal(awaited, true); released.push(value) },
    bg: {
      TBGFileOpenMode: { fomRead: "read" },
      app: { Application: { FInstance: app } },
      selectAllAsync: async (items, project) => {
        if (!Array.isArray(items)) throw Error("unknown collection")
        if (items.length) project(items[0])
        return cb => cb(items)
      },
      forEach: (items, cb) => items.forEach(cb),
    },
  })
  const evaluate = (fn, input) => runInContext(`(${fn})`, scope)(input)
  const page = {
    evaluate,
    locator: selector => ({ click: async () => {
      assert.match(selector, /btnFilestorage/)
      events.push(["open Files"])
      activeForm = form
    } }),
    waitForFunction: async (fn, input) => {
      assert.equal(await evaluate(fn, input), true)
      return { dispose: async () => {} }
    },
  }
  return {
    events, fileList, released, form, storage, page,
    read: (signal, path = folder, query, deadline) => readPackageFolders(page, {
      folder: path, query, origin, username, signal, deadline,
    }),
  }
}

test("FileInfoList returns folders first, packages newest first and no native fields", async () => {
  const f = fixture()
  const { listings: [listing] } = await f.read()
  assert.deepEqual(listing, { folder, entries: expected, slow: false })
  assert.deepEqual(f.events, [["directories", personal], ["packages", personal, "*.lgp"]])
  assert.equal(f.released.length, 2)
})

for (const [failure, reply] of [
  ["refused", () => { throw Error("internal credentials in vendor error") }],
  ["changed shape", () => [{ ...newer, Size: "128" }]],
]) test("uses the Files window when FileInfoList " + failure, async () => {
  const f = fixture()
  f.fileList.GetFileInfoItemsEx = reply
  assert.deepEqual((await f.read()).listings[0], { folder, entries: expected, slow: true })
  assert.deepEqual(f.events, [["directories", personal], ["open Files"], ["navigate in Files", personal]])
})

test("empty shared folder is a valid response", async () => {
  const f = fixture()
  f.fileList.GetDirectoryItems = () => []
  f.fileList.GetFileInfoItemsEx = () => []
  assert.deepEqual((await f.read(undefined, "/common")).listings[0], { folder: "/common", entries: [], slow: false })
})

test("canceling a recursive search after a completed folder rejects instead of publishing a partial result", async () => {
  const f = fixture()
  const active = Promise.withResolvers()
  const controller = new AbortController()
  f.fileList.GetDirectoryItems = path => {
    if (path === "/common/") return [{ FileName: "child" }]
    active.resolve()
    return new Promise(() => {})
  }
  const result = f.read(controller.signal, "/common", "ПРОД")
  await active.promise
  controller.abort(Error("cancelled"))
  await assert.rejects(result, { message: "cancelled" })
})

test("a denied child preserves the packages found before and after it", async () => {
  const f = fixture()
  f.fileList.GetDirectoryItems = path => {
    if (path === "/common/a-denied/") throw Error("Access denied")
    return path === "/common/" ? [{ FileName: "b-accessible" }, { FileName: "a-denied" }] : []
  }
  f.form.SetCurrentDirLockWrapper = async () => { throw Error("Access denied in Files") }
  const result = await f.read(undefined, "/common", "ПРОД")
  assert.deepEqual(result, {
    truncated: true,
    skippedFolders: ["/common/a-denied"],
    listings: ["/common", "/common/b-accessible"].map(folder => ({
      folder, slow: false,
      entries: [{ ...expected[1], path: folder + "/" + newer.FileName }],
    })),
  })
})

test("recursive search of a denied root fails", async () => {
  const f = fixture()
  f.fileList.GetDirectoryItems = () => { throw Error("Access denied") }
  f.form.SetCurrentDirLockWrapper = async () => { throw Error("Access denied in Files") }
  await assert.rejects(f.read(undefined, "/common", "ПРОД"), { message: "LOGINOM_PACKAGE_FOLDER_UNAVAILABLE" })
})

test("a Files window for a different folder does not become a successful empty result", async () => {
  const f = fixture()
  f.fileList.GetDirectoryItems = () => null
  f.form.SetCurrentDirLockWrapper = async () => {}
  await assert.rejects(f.read(), { message: "LOGINOM_PACKAGE_FOLDER_UNAVAILABLE" })
  assert.deepEqual(f.events, [["open Files"]])
})

for (const [size, readCount, truncated] of [[30, 31, false], [120, 40, true]]) {
  test(`recursive search returns ${readCount} pages on a tree with ${size} child folders`, async () => {
    const f = fixture()
    const folders = Array.from({ length: size }, (_, i) => `Folder ${String(i).padStart(3, "0")}`)
    f.fileList.GetDirectoryItems = path => {
      f.events.push(["directories", path])
      return path === personal ? folders.map(FileName => ({ FileName, Attributes: 4 })) : []
    }
    const result = await f.read(undefined, "/user", "ПРОД")
    assert.equal(result.truncated, truncated)
    assert.deepEqual(result.listings.map(page => page.folder), ["/user", ...folders.slice(0, readCount - 1).map(name => `/user/${name}`)])
    assert.deepEqual(result.listings.map(page => page.entries.map(entry => entry.name)), result.listings.map(() => [newer.FileName]))
    assert.equal(f.events.filter(([event]) => event === "directories").length, readCount)
  })
}

test("a slow child returns the completed pages before the startup deadline", async () => {
  const f = fixture()
  f.fileList.GetDirectoryItems = path => path === personal ? [{ FileName: "child" }] : new Promise(() => {})
  const { listings, truncated } = await f.read(undefined, "/user", "ПРОД", Date.now() + 100)
  assert.equal(truncated, true)
  assert.deepEqual(listings.map(page => page.folder), ["/user"])
  assert.deepEqual(listings[0].entries.map(entry => entry.name), [newer.FileName])
})
