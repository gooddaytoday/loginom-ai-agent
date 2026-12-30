import { maxPackageBytes, packageFolderPath, packageStoragePath } from "./package-folder-path.mjs"

const unavailable = "LOGINOM_PACKAGE_FOLDER_UNAVAILABLE"
const denied = "LOGINOM_PACKAGE_FOLDER_ACCESS_DENIED"

function personalFolder(username) {
  if (typeof username !== "string" || username.includes("/")) return
  const folder = "/" + username
  if (folder.isWellFormed() && packageStoragePath.test(folder)) return folder
}

// The picker uses /user as a logical root. FileStorage uses the signed-in user's directory.
export function storagePath(path, username) {
  if (path !== "/user" && !path.startsWith("/user/")) return path
  const folder = personalFolder(username)
  if (folder) return folder + path.slice("/user".length)
}

export function isPackageFolder(folder, username) {
  if (typeof folder !== "string" || folder.length > 1024 || !folder.isWellFormed()) return false
  if (packageFolderPath.test(folder)) return true
  const personal = personalFolder(username)
  return personal !== undefined && packageStoragePath.test(folder) && (folder === personal || folder.startsWith(personal + "/"))
}

function bounded(work, timeout, signal) {
  signal?.throwIfAborted()
  let timer, cancel
  const stop = new Promise((_, reject) => {
    timer = setTimeout(() => reject(Error(unavailable)), timeout)
    cancel = () => reject(signal.reason)
    signal?.addEventListener("abort", cancel, { once: true })
  })
  return Promise.race([Promise.resolve().then(work), stop]).finally(() => {
    clearTimeout(timer)
    signal?.removeEventListener("abort", cancel)
  })
}

// Web Studio's two FileInfoList methods return remote collections.
async function nativeRows(page, input) {
  return page.evaluate(async ({ folder, origin, username }) => {
    const mapTree = () => globalThis.bg?.app?.Application?.FInstance?.FMainForm?.FMapTree
    const connection = mapTree()?.FServerConnection
    const session = connection?.Session
    const ownsSession = () => location.origin === origin && connection?.Connected === true
      && connection.UserName === username && mapTree()?.FServerConnection === connection && connection.Session === session
    if (!session || !ownsSession()) return null
    const storage = await session.get_FileStorage()
    const list = await storage.FileInfoList
    const read = async (items, kind, select) => {
      try {
        const rows = []
        const project = await bg.selectAllAsync(items, select)
        let observed = false
        await project(result => {
          observed = true
          bg.forEach(result, row => rows.push({
            kind, name: row.FileName,
            ...(kind === "package" && {
              sizeBytes: row.Size,
              modifiedAt: row.Time instanceof Date ? row.Time.toISOString() : row.Time,
            }),
          }))
        })
        if (!observed) throw Error("FileInfoList projection missing")
        return rows
      } finally {
        await ReleaseObject(items, true)
      }
    }
    try {
      const directory = folder === "/" ? "/" : folder + "/"
      const directories = await read(await list.GetDirectoryItems(directory), "folder", item => [item.FileName])
      const files = await read(await list.GetFileInfoItemsEx(directory, ["*.lgp"]), "package",
        item => [item.FileName, item.Time, item.Size])
      return ownsSession() ? [...directories, ...files] : null
    } catch (error) {
      if (ownsSession() && (typeof bg.EPrivilege === "function" && error instanceof bg.EPrivilege
        || /^System error, \(OS Code 13\):/.test(String(error?.message ?? error?._message ?? "")))) return "denied"
      throw error
    }
  }, input)
}

// Open the same Files window as dock_storage_list, then let its controller
// navigate and load its FileStore. Reading the store includes virtualized rows.
async function filesRows(page, input) {
  const alreadyOpen = await page.evaluate(() => {
    const workspace = globalThis.bg?.app?.Application?.FInstance?.FMainForm?.Items?.Workspace
    return workspace?.getActiveTab?.()?.Controller?.FController?.constructor?.name === "FileStorageForm"
  })
  if (!alreadyOpen) await page.locator('[data-tid="MF;cntMain;tlbMainToolbar;btnFilestorage"]').click({ timeout: 8000 })
  const ready = await page.waitForFunction(({ origin, username }) => {
    const main = globalThis.bg?.app?.Application?.FInstance?.FMainForm
    const connection = main?.FMapTree?.FServerConnection
    const form = main?.Items?.Workspace?.getActiveTab?.()?.Controller?.FController
    return location.origin === origin && connection?.Connected === true && connection.UserName === username
      && form?.constructor?.name === "FileStorageForm" && form.FFileSenderManager && !form.FChanging
      && form.FFileStore?.isLoading?.() === false
  }, input, { timeout: 8000 })
  await ready.dispose()
  return page.evaluate(async ({ folder, origin, username }) => {
    const main = globalThis.bg?.app?.Application?.FInstance?.FMainForm
    const active = () => main?.Items?.Workspace?.getActiveTab?.()?.Controller?.FController
    const form = active()
    const connection = main?.FMapTree?.FServerConnection
    const session = connection?.Session
    const ownsSession = () => location.origin === origin && connection?.Connected === true
      && connection.UserName === username && connection.Session === session && main.FMapTree.FServerConnection === connection
      && main === globalThis.bg?.app?.Application?.FInstance?.FMainForm && active() === form
    if (!session || !ownsSession() || form?.constructor?.name !== "FileStorageForm") return null
    const directory = folder + "/"
    await form.SetCurrentDirLockWrapper(directory)
    const store = form.FFileStore
    if (!ownsSession() || form.FChanging || form.CurrentDirPath !== directory || form.FPreviousFolder !== directory
      || form.FFileSenderManager?.CurrentDirectory !== directory || store?.$className !== "bg.filedialog.FileStore"
      || store.isLoading() || store.isBufferedStore || store.isFiltered()) return null
    const records = store.getRange()
    if (!Array.isArray(records) || store.getCount() !== records.length || store.getTotalCount() !== records.length) return null
    const rows = []
    for (const record of records) {
      const data = record?.data
      if (record?.isModel !== true || !data) return null
      if ((data.Type === 2 && data.FileName === "..") || data.IsVirtual || data.IsFavoriteItem) continue
      if ((data.Type !== 0 && data.Type !== 1) || typeof data.FileName !== "string") return null
      if (data.Type === 0 && !/\.lgp$/i.test(data.FileName)) continue
      const path = directory + data.FileName + (data.Type === 1 ? "/" : "")
      if (data.FilePath !== path || data.id !== path) return null
      rows.push(data.Type === 1 ? { kind: "folder", name: data.FileName } : {
        kind: "package", name: data.FileName, sizeBytes: data.Size,
        modifiedAt: data.Time instanceof Date ? data.Time.toISOString() : data.Time,
      })
    }
    return rows
  }, input)
}

function listing(folder, rows, slow, validPath) {
  if (!Array.isArray(rows)) throw Error(unavailable)
  const paths = new Set(), directories = [], packages = []
  const prefix = folder === "/" ? "/" : folder + "/"
  for (const row of rows) {
    if (typeof row?.name !== "string" || !row.name || row.name.includes("/")) throw Error(unavailable)
    const path = prefix + row.name
    if (!validPath(path) || paths.has(path)) throw Error(unavailable)
    paths.add(path)
    const { kind, name, sizeBytes, modifiedAt } = row
    if (kind === "folder") {
      directories.push({ kind, name, path })
      continue
    }
    if (kind !== "package" || !/\.lgp$/i.test(name) || !Number.isSafeInteger(sizeBytes) || sizeBytes < 0
      || typeof modifiedAt !== "string" || !/^\d{4}-\d{2}-\d{2}T/.test(modifiedAt) || !Number.isFinite(Date.parse(modifiedAt))) throw Error(unavailable)
    packages.push({ kind, name, path, sizeBytes, modifiedAt: new Date(modifiedAt).toISOString() })
  }
  const byName = (a, b) => a.name.localeCompare(b.name, "ru")
  directories.sort(byName)
  packages.sort((a, b) => Date.parse(b.modifiedAt) - Date.parse(a.modifiedAt) || byName(a, b))
  return { folder, entries: [...directories, ...packages], slow }
}

async function readPackageFolder(page, { folder, origin, username }, signal, scanPath) {
  const validPath = scanPath ?? isPackageFolder
  if (!validPath(folder)) throw Error("LOGINOM_PACKAGE_FOLDER_INVALID")
  const nativeFolder = scanPath ? folder : storagePath(folder, username)
  if (!nativeFolder) throw Error(unavailable)
  const input = { folder: nativeFolder, origin, username }
  try {
    const rows = await bounded(() => nativeRows(page, input), 15_000, signal)
    if (scanPath && rows === "denied") throw Error(denied)
    return listing(folder, rows, false, validPath)
  } catch (error) {
    signal?.throwIfAborted()
    if (error?.message === denied) throw error
    if (folder === "/") throw Error(unavailable)
  }
  try {
    return listing(folder, await bounded(() => filesRows(page, input), 30_000, signal), true, validPath)
  } catch {
    signal?.throwIfAborted()
    throw Error(unavailable)
  }
}

async function readPackageFile(page, { path, origin, username }, signal) {
  const bytes = await bounded(() => page.evaluate(async ({ path, origin, username, limit }) => {
    const current = () => globalThis.bg?.app?.Application?.FInstance?.FMainForm?.FMapTree?.FServerConnection
    const connection = current()
    const session = connection?.Session
    const ownsSession = () => location.origin === origin && current() === connection && connection?.Connected === true
      && connection.UserName === username && connection.Session === session
    if (!session || !ownsSession()) return null
    const storage = await session.get_FileStorage()
    const info = await storage.GetFileInfo(path)
    if (!info) return null
    let size
    try { size = await info.Size } finally { await ReleaseObject(info, true) }
    if (!ownsSession() || !Number.isSafeInteger(size) || size <= 0 || size > limit) return null
    const stream = await storage.OpenFile(path, bg.TBGFileOpenMode.fomRead)
    try {
      const buffer = new Uint8Array(size)
      await stream.ReadBuffer(buffer)
      if (!ownsSession()) return null
      let binary = ""
      for (let offset = 0; offset < buffer.length; offset += 8192)
        binary += String.fromCharCode(...buffer.subarray(offset, offset + 8192))
      return btoa(binary)
    } finally { await ReleaseObject(stream, true) }
  }, { path, origin, username, limit: maxPackageBytes }), 15_000, signal)
  if (!bytes) throw Error(unavailable)
  return bytes
}

export function packageScanStorage(page, { origin, username, signal }) {
  const validPath = (path) => typeof path === "string" && path.length <= 1024 && path.isWellFormed()
    && (path === "/" || packageStoragePath.test(path))
  return {
    list: (folder) => readPackageFolder(page, { folder, origin, username }, signal, validPath),
    read: (path) => {
      if (!validPath(path) || !/\.lgp$/i.test(path)) throw Error("LOGINOM_PACKAGE_FOLDER_INVALID")
      return readPackageFile(page, { path, origin, username }, signal)
    },
  }
}

const maxSearchFolders = 40
const maxSearchMs = 60_000

export async function readStoredPackage(page, { path, origin, username, signal, deadline, unsizedStream = false }) {
  const timeout = Math.min(60_000, deadline - Date.now())
  if (!isPackageFolder(path, username) || !/\.lgp$/i.test(path) || timeout <= 0) throw Error(unavailable)
  const nativePath = storagePath(path, username)
  if (!nativePath) throw Error(unavailable)
  const { readSavedBytes } = await import("./saved-copy-readback.mjs")
  return bounded(
    () => readSavedBytes(page, { path: nativePath, origin, username, limit: maxPackageBytes, unsizedStream }),
    timeout,
    signal,
  )
}

export async function uploadPackage(page, { origin, username, signal, upload, temporary, deadline = Infinity }) {
  const timeout = Math.min(60_000, deadline - Date.now() - 6_000)
  const folder = personalFolder(username)
  if (timeout <= 0 || !folder) throw Error(unavailable)
  signal?.throwIfAborted()
  let settled = false
  const pending = page.evaluate(async ({ origin, username, folder, name, content, temporary }) => {
    const mapTree = () => globalThis.bg?.app?.Application?.FInstance?.FMainForm?.FMapTree
    const connection = mapTree()?.FServerConnection
    const session = connection?.Session
    const ownsSession = () => location.origin === origin && connection?.Connected === true
      && connection.UserName === username && mapTree()?.FServerConnection === connection && connection.Session === session
    if (!session || !ownsSession()) return null
    let cancelled = false
    let stop
    const stopped = new Promise(resolve => { stop = resolve })
    globalThis.loginomPackageUpload = { token: temporary, cancel: () => { cancelled = true; stop(false) } }
    const storage = await session.get_FileStorage()
    const bytes = Uint8Array.from(atob(content), character => character.charCodeAt(0))
    if (!ownsSession() || cancelled) return null
    const path = `${folder}/${name}`
    const staged = `${folder}/.loginom-agent-${temporary}.part`
    let cleanupStaged = true
    let createAnswered = false
    const creating = Promise.resolve().then(() => storage.CreateFile(staged)).then(async stream => {
      if (cancelled && stream && ownsSession()) await ReleaseObject(stream, true)
      createAnswered = true
      return cancelled ? null : stream
    })
    try {
      const stream = await Promise.race([creating, stopped])
      if (!stream) return null
      try {
        for (let offset = 0; offset < bytes.length; offset += 512 * 1024) {
          if (cancelled) return null
          const write = Promise.resolve(stream.WriteBuffer(bytes.subarray(offset, offset + 512 * 1024)))
          if (!await Promise.race([write.then(() => true), stopped])) return null
        }
      } finally {
        await ReleaseObject(stream, true)
      }
      if (!ownsSession() || cancelled) return null
      cleanupStaged = false
      const result = await Promise.race([finishMove(), stopped])
      if (cancelled) return "uncertain"
      cleanupStaged = result === null || result === "name_taken"
      return result
    } catch {
      return cleanupStaged ? null : "uncertain"
    } finally {
      if (cleanupStaged) {
        try {
          if (!createAnswered) {
            let deadline
            await new Promise(resolve => {
              deadline = setTimeout(resolve, 3_000)
              void creating.then(resolve, () => undefined)
            }).finally(() => clearTimeout(deadline))
          }
          if (!ownsSession()) return "cleanup_failed"
          const answered = createAnswered
          if (await storage.DeleteFile(staged) !== true) {
            if (!answered) return "cleanup_failed"
            const remaining = await storage.GetFileInfo(staged)
            if (remaining) {
              await ReleaseObject(remaining, true)
              return "cleanup_failed"
            }
          }
        } catch {
          return "cleanup_failed"
        }
      }
    }

    async function readSize(file) {
      const info = await storage.GetFileInfo(file)
      if (!info) return null
      try {
        const size = await info.Size
        if (!Number.isSafeInteger(size) || size < 0) throw Error("Invalid file size")
        return size
      } finally {
        await ReleaseObject(info, true)
      }
    }

    async function finishMove() {
      let moved
      try {
        moved = await storage.MoveFile(staged, path, false)
      } catch {
        // A missing reply can follow an applied move.
      }
      if (cancelled || !ownsSession()) return "uncertain"
      if (moved !== true) {
        const storedSize = await readSize(path)
        if (cancelled || !ownsSession()) return "uncertain"
        const stagedSize = await readSize(staged)
        if (!ownsSession() || stagedSize !== bytes.length) return "uncertain"
        // A same-size destination after a lost reply may contain this upload.
        if (moved !== false && storedSize === bytes.length) return "uncertain"
        return storedSize === null ? null : "name_taken"
      }
      const info = await storage.GetFileInfo(path)
      if (!info) return "uncertain"
      try {
        const sizeBytes = await info.Size
        const time = await info.Time
        const modifiedAt = time instanceof Date ? time.toISOString() : time
        return sizeBytes === bytes.length && typeof modifiedAt === "string" && ownsSession()
          ? { kind: "package", name, path, modifiedAt, sizeBytes }
          : "uncertain"
      } finally {
        await ReleaseObject(info, true)
      }
    }
  }, { origin, username, folder, name: upload.name, content: upload.content, temporary })
    .catch(() => "cleanup_failed")
    .finally(() => { settled = true })
  let saved
  try {
    saved = await bounded(() => pending, timeout, signal)
  } catch (error) {
    saved = settled
      ? await pending
      : await bounded(async () => {
        await page.evaluate(token => {
          const current = globalThis.loginomPackageUpload
          if (current?.token === token) current.cancel()
        }, temporary)
        return pending
      }, 6_000).catch(() => "cleanup_failed")
    // A confirmed move can arrive while cancellation is in flight.
    if (!saved || saved === "name_taken") throw error
  }
  if (saved === "cleanup_failed") throw Error("LOGINOM_RUNTIME_CLEANUP_FAILED")
  if (saved === "uncertain") throw Error("LOGINOM_PACKAGE_UPLOAD_UNCERTAIN")
  signal?.throwIfAborted()
  if (saved === "name_taken") throw Error("LOGINOM_PACKAGE_UPLOAD_NAME_TAKEN")
  if (!saved) throw Error("LOGINOM_PACKAGE_UPLOAD_UNCONFIRMED")
  return saved
}

export async function readPackageFolders(page, { folder, query, origin, username, signal, deadline = Infinity }) {
  const remaining = Math.max(1, Math.min(maxSearchMs, deadline - Date.now()))
  const budget = AbortSignal.timeout(remaining)
  const reading = signal ? AbortSignal.any([signal, budget]) : budget
  if (query === undefined) {
    return { listings: [await readPackageFolder(page, { folder, origin, username }, reading)], skippedFolders: [], truncated: false }
  }
  const listings = [], skippedFolders = []
  const pending = [folder]
  const normalize = text => text.normalize("NFC").toLocaleLowerCase("ru")
  const match = normalize(query.trim())
  let attempted = 0
  while (pending.length && attempted < maxSearchFolders) {
    const current = pending.pop()
    attempted++
    try {
      const listing = await readPackageFolder(page, { folder: current, origin, username }, reading)
      for (const entry of listing.entries.filter(entry => entry.kind === "folder").reverse()) pending.push(entry.path)
      listings.push({ ...listing, entries: listing.entries.filter(entry =>
        entry.kind === "package" && normalize(entry.name).includes(match)) })
    } catch (error) {
      signal?.throwIfAborted()
      if (budget.aborted && error === budget.reason) {
        if (current === folder) throw Error(unavailable)
        return { listings, skippedFolders, truncated: true }
      }
      if (current === folder || error?.message !== unavailable) throw error
      skippedFolders.push(current)
    }
  }
  signal?.throwIfAborted()
  return { listings, skippedFolders, truncated: pending.length > 0 || skippedFolders.length > 0 }
}
