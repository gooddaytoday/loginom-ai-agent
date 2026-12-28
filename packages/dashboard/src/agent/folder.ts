import { createHash, randomUUID } from "node:crypto"
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, unlinkSync, writeFileSync } from "node:fs"
import { open } from "#sqlite"
import { lstat, mkdir, mkdtemp, readdir, readFile, rm } from "node:fs/promises"
import { basename, dirname, join, resolve } from "node:path"
import { Option, Schema } from "effect"
import { bindingKey, Binding, Snapshot, PublicationVersion, LookupResponse } from "../contract/snapshot.ts"
import { parsePublication, type PublicationSource } from "../contract/publication.ts"

let updates = Promise.resolve()
const activeStages = new Set<string>()

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i
const Control = Schema.Struct({
  snapshotId: Schema.String,
  draftId: Schema.optional(Schema.String.check(Schema.makeFilter(value => uuid.test(value)))),
  binding: Binding,
  nodeName: Schema.String,
  origin: Schema.String,
  key: Schema.String,
  base: Schema.optional(Schema.NullOr(PublicationVersion)),
})
const decodeControl = Schema.decodeUnknownOption(Schema.fromJsonString(Control), { onExcessProperty: "error" })
const REVOKED_DIR = "revoked"
const SnapshotId = Schema.Struct({
  snapshotId: Schema.String.check(Schema.makeFilter(value => uuid.test(value))),
})
const decodeMinimalBinding = Schema.decodeUnknownOption(Schema.fromJsonString(SnapshotId))
type SnapshotDatabase = ReturnType<typeof open>
export type SampleCleanupResult = { removed: boolean; persisted: boolean }
export type ControlBinding = typeof Control.Type

export function folderName(packagePath: string, key: string) {
  const name = [...basename(packagePath.replaceAll("\\", "/"), ".lgp")
    .normalize("NFC")
    .replace(/[^\p{L}\p{N}_-]+/gu, "-")
    .replace(/^-+|-+$/g, "")]
    .slice(0, 40)
    .join("")
  return (name || "dashboard") + "-" + key.slice(0, 8)
}

export type DashboardNotice = { kind: "newer-publication" | "publication-check-unavailable" | "latest-build-failed"; latest?: string; current?: string; error?: string }

export async function prepareDashboard(input: {
  id: string
  origin: string
  dashboards: string
  template: string
  readPublication: (binding: typeof Binding.Type) => Promise<typeof PublicationSource.Type | null>
  deferCreatePublicationCheck?: boolean
  signal?: AbortSignal
  fetch?: typeof fetch
}) {
  input.signal?.throwIfAborted()
  if (!uuid.test(input.id)) throw Error("DASHBOARD_SNAPSHOT_UNAVAILABLE")
  const response = await (input.fetch ?? fetch)(input.origin + "/dashboard/snapshots/" + input.id, { redirect: "error", signal: input.signal })
  if (!response.ok) throw Error("DASHBOARD_SNAPSHOT_UNAVAILABLE")
  const decoded = Schema.decodeUnknownOption(Snapshot, { onExcessProperty: "error" })(await response.json().catch(() => undefined))
  if (Option.isNone(decoded) || decoded.value.id !== input.id) throw Error("DASHBOARD_SNAPSHOT_INVALID")
  const snapshot = decoded.value
  const key = await bindingKey(snapshot.binding)
  const prepared = updates.then(async () => {
    const folder = join(input.dashboards, folderName(snapshot.binding.packagePath, key))
    const file = join(folder, "control/binding.json")
    const existing = existsSync(folder)
    let previous: ControlBinding | undefined
    if (existing) {
      if (!existsSync(file)) throw Error("DASHBOARD_BINDING_CONFLICT")
      const decoded = decodeControl(await readFile(file, "utf8"))
      if (Option.isNone(decoded) || decoded.value.origin !== input.origin || decoded.value.key !== key || await bindingKey(decoded.value.binding) !== key)
        throw Error("DASHBOARD_BINDING_CONFLICT")
      previous = decoded.value
    }
    const deferred = input.deferCreatePublicationCheck && !snapshot.published
    const latest = deferred ? null : await input.readPublication(snapshot.binding).catch(error => {
      input.signal?.throwIfAborted()
      if (!existsSync(join(folder, "work/src"))) throw error
      return undefined
    })
    let notice: DashboardNotice | undefined = previous && latest && (previous.base?.name !== latest.version.name || previous.base.sourceHash !== latest.version.sourceHash)
      ? { kind: "newer-publication", latest: latest.version.name } : latest === undefined ? { kind: "publication-check-unavailable" } : undefined
    if (latest) {
      const status = await (input.fetch ?? fetch)(input.origin + "/dashboard/lookup", {
        method: "POST", headers: { "content-type": "application/json" }, redirect: "error",
        body: JSON.stringify({ ...snapshot.binding, publication: latest.version.name }), signal: input.signal,
      }).then(async response => response.ok ? Schema.decodeUnknownOption(LookupResponse)(await response.json()) : Option.none()).catch(() => Option.none())
      if (Option.isSome(status) && status.value.publication?.name === latest.version.name &&
          status.value.publication.sourceHash === latest.version.sourceHash && status.value.publication.status === "failed")
        notice = { kind: "latest-build-failed", latest: latest.version.name, ...(status.value.currentVersion ? { current: status.value.currentVersion.name } : {}), error: status.value.publication.error }
    }
    input.signal?.throwIfAborted()
    await mkdir(input.dashboards, { recursive: true, mode: 0o700 })
    const staging = existing ? undefined : await mkdtemp(join(input.dashboards, ".prepare-"))
    try {
      const work = join(staging ?? folder, "work")
      const control = join(staging ?? folder, "control")
      if (staging) {
        await mkdir(work, { mode: 0o700 })
        await mkdir(control, { mode: 0o700 })
      }
      const fresh = withSnapshot(work, (directory, control) => {
        input.signal?.throwIfAborted()
        const file = join(control, "binding.json")
        const current = existsSync(file) ? decodeControl(readFileSync(file, "utf8")) : Option.none()
        if (staging ? existsSync(folder) : Option.isNone(current) || current.value.snapshotId !== previous?.snapshotId ||
            current.value.draftId !== previous?.draftId ||
            current.value.key !== key || current.value.origin !== input.origin) throw Error("DASHBOARD_BINDING_CONFLICT")
        const fresh = !existsSync(join(directory, "src"))
        if (fresh) {
          const source = latest ? parsePublication(latest.content) : undefined
          if (latest && (!source || !sameBinding(source.binding, snapshot.binding) ||
              createHash("sha256").update(latest.content).digest("hex") !== latest.version.sourceHash))
            throw Error("DASHBOARD_PUBLICATION_INVALID")
          copySources(input.template, directory, control, source)
        }
        writeFileSync(join(directory, "snapshot.json.tmp"), JSON.stringify({ nodeName: snapshot.nodeName, schema: snapshot.sample.schema, parameters: snapshot.parameters, created: snapshot.created }, null, 2) + "\n", { mode: 0o600 })
        const rows = snapshot.sample.rows.map(row => "  " + JSON.stringify(row)).join(",\n")
        // One row per line: the read tool truncates long lines.
        writeFileSync(join(directory, "sample.json.tmp"), `{"schema": ${JSON.stringify(snapshot.sample.schema)},\n"rows": [\n${rows}\n]}\n`, { mode: 0o600 })
        const initialBase = deferred ? undefined : (latest?.version ?? null)
        const base = fresh ? initialBase : Option.isSome(current) ? current.value.base : undefined
        const draftId = staging ? randomUUID() : previous?.draftId
        const binding: ControlBinding = { snapshotId: snapshot.id, binding: snapshot.binding, nodeName: snapshot.nodeName, origin: input.origin, key,
          ...(draftId !== undefined ? { draftId } : {}),
          ...(base !== undefined ? { base } : {}) }
        writeFileSync(file + ".tmp", JSON.stringify(binding, null, 2) + "\n", { mode: 0o600 })
        if (existsSync(join(directory, "sample.json"))) unlinkSync(join(directory, "sample.json"))
        renameSync(join(directory, "snapshot.json.tmp"), join(directory, "snapshot.json"))
        renameSync(file + ".tmp", file)
        renameSync(join(directory, "sample.json.tmp"), join(directory, "sample.json"))
        const revoked = join(control, REVOKED_DIR)
        const revokedStat = lstatSync(revoked, { throwIfNoEntry: false })
        if (revokedStat && !revokedStat.isDirectory()) rmSync(revoked, { recursive: true, force: true })
        if (staging) renameSync(staging, folder)
        return fresh
      }, folder)
      return { directory: join(folder, "work"), nodeName: snapshot.nodeName, action: snapshot.published ? ("edit" as const) : ("create" as const), fresh, ...(notice ? { notice } : {}) }
    } finally {
      if (staging) await rm(staging, { recursive: true, force: true })
    }
  })
  updates = prepared.then(() => undefined, () => undefined)
  return prepared
}

export async function findDashboard(dashboards: string, id: string) {
  if (!uuid.test(id) || !existsSync(dashboards)) return
  for (const name of await readdir(dashboards)) {
    const file = join(dashboards, name, "control/binding.json")
    const control = decodeControl(await readFile(file, "utf8").catch(() => undefined))
    if (Option.isNone(control) || control.value.snapshotId !== id) continue
    if (control.value.key !== await bindingKey(control.value.binding) || folderName(control.value.binding.packagePath, control.value.key) !== name) continue
    const work = join(dashboards, name, "work")
    if ((await lstat(work).catch(() => undefined))?.isDirectory()) return work
  }
}

function copySources(template: string, work: string, control: string, source?: ReturnType<typeof parsePublication>) {
  const staging = mkdtempSync(join(control, ".src-"))
  try {
    if (source) {
      for (const file of source.files) {
        const path = join(staging, file.path.slice(4))
        mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
        writeFileSync(path, file.content, { encoding: file.encoding, mode: 0o600 })
      }
    } else cpSync(join(template, "src"), staging, { recursive: true })
    renameSync(staging, join(work, "src"))
  } finally {
    rmSync(staging, { recursive: true, force: true })
  }
}

// Keep the per-folder lock outside the tree so it remains held across a rename.
function withSnapshotDb<T>(work: string, body: (work: string, control: string, db: SnapshotDatabase) => T, target?: string): T {
  const directory = realpathSync(work)
  const folder = dirname(directory)
  const db = open(join(dirname(folder), "." + basename(target ?? folder) + ".snapshot.sqlite"))
  let inTransaction = false
  try {
    db.exec("PRAGMA busy_timeout = 5000; BEGIN IMMEDIATE")
    inTransaction = true
    const result = body(directory, join(folder, "control"), db)
    db.exec("COMMIT")
    inTransaction = false
    return result
  } finally {
    if (inTransaction) try { db.exec("ROLLBACK") } catch {}
    db.close()
  }
}

export function withSnapshot<T>(work: string, body: (work: string, control: string) => T, target?: string): T {
  return withSnapshotDb(work, (directory, control) => body(directory, control), target)
}

function runQuery<T>(db: SnapshotDatabase, sql: string, apply: (statement: ReturnType<SnapshotDatabase["prepare"]>) => T): T {
  const statement = db.prepare(sql)
  try {
    return apply(statement)
  } finally {
    // Bun leaves unfinalized statements locking a rolled-back transaction until GC.
    if ("finalize" in statement && typeof statement.finalize === "function") statement.finalize()
  }
}

function revokedMarkerPath(control: string, snapshotId: string) {
  if (!uuid.test(snapshotId)) throw Error("DASHBOARD_SNAPSHOT_INVALID")
  return join(control, REVOKED_DIR, snapshotId.toLowerCase() + ".json")
}

function writeRevokedSnapshot(control: string, snapshotId: string) {
  const target = revokedMarkerPath(control, snapshotId)
  const dir = dirname(target)
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const tmp = join(dir, "." + snapshotId.toLowerCase() + "." + randomUUID() + ".tmp")
  try {
    writeFileSync(tmp, JSON.stringify({ snapshotId }, null, 2) + "\n", { mode: 0o600 })
    renameSync(tmp, target)
  } catch (error) {
    try { rmSync(tmp, { force: true }) } catch {}
    throw error
  }
}

function recordRevokedSnapshotInDb(db: SnapshotDatabase, snapshotId: string) {
  db.exec("CREATE TABLE IF NOT EXISTS revoked_snapshots (snapshot_id TEXT PRIMARY KEY)")
  runQuery(db, "INSERT OR IGNORE INTO revoked_snapshots (snapshot_id) VALUES (?)", statement => {
    statement.run(snapshotId)
  })
}

function isFileRevoked(control: string, snapshotId: string) {
  if (!uuid.test(snapshotId)) return true
  const dir = join(control, REVOKED_DIR)
  const dirEntry = (() => {
    try {
      return { ok: true as const, stat: lstatSync(dir, { throwIfNoEntry: false }) }
    } catch {
      return { ok: false as const }
    }
  })()
  if (!dirEntry.ok) return true
  if (!dirEntry.stat) return false
  if (!dirEntry.stat.isDirectory()) return true
  try {
    return lstatSync(revokedMarkerPath(control, snapshotId), { throwIfNoEntry: false }) !== undefined
  } catch {
    return true
  }
}

function isDbRevoked(db: SnapshotDatabase, snapshotId: string) {
  try {
    const table = runQuery(db, "SELECT 1 AS found FROM sqlite_master WHERE type = 'table' AND name = 'revoked_snapshots'", statement => statement.get())
    if (!table) return false
    return Boolean(runQuery(db, "SELECT 1 AS found FROM revoked_snapshots WHERE snapshot_id = ?", statement => statement.get(snapshotId)))
  } catch {
    return true
  }
}

function isSnapshotRevoked(control: string, snapshotId: string, db: SnapshotDatabase) {
  return isFileRevoked(control, snapshotId) || isDbRevoked(db, snapshotId)
}

export function readDashboardSnapshotId(work: string) {
  try {
    const control = join(dirname(realpathSync(work)), "control")
    const decoded = decodeMinimalBinding(readFileSync(join(control, "binding.json"), "utf8"))
    return Option.isSome(decoded) ? decoded.value.snapshotId : undefined
  } catch {
    return
  }
}

export function isDashboardSampleRevoked(work: string, snapshotId?: string) {
  let directory
  try {
    directory = realpathSync(work)
  } catch {
    return true
  }
  const folder = dirname(directory)
  const control = join(folder, "control")
  const target = snapshotId ?? readDashboardSnapshotId(directory)
  if (!target || !uuid.test(target)) return true
  if (isFileRevoked(control, target)) return true
  const dbPath = join(dirname(folder), "." + basename(folder) + ".snapshot.sqlite")
  let entry
  try {
    entry = lstatSync(dbPath, { throwIfNoEntry: false })
  } catch {
    return true
  }
  if (!entry) return false
  if (!entry.isFile()) return true
  let db
  try {
    db = open(dbPath)
    db.exec("PRAGMA busy_timeout = 5000")
    return isDbRevoked(db, target)
  } catch {
    return true
  } finally {
    db?.close()
  }
}

export function isSampleMissing(work: string) {
  try {
    return lstatSync(join(work, "sample.json"), { throwIfNoEntry: false }) === undefined
  } catch {
    return false
  }
}

export async function readDashboardBinding(work: string, dashboards: string) {
  assertDashboardDirectory(work, dashboards, realpathSync(work))
  const captured = withSnapshot(work, (directory, control) => ownedBinding(work, dashboards, directory, control))
  if (await bindingKey(captured.binding) !== captured.key) throw Error("DASHBOARD_BINDING_CONFLICT")
  return captured
}

export function readDashboardDraftId(work: string) {
  const file = join(realpathSync(work), "../control/binding.json")
  let content
  try {
    content = readFileSync(file, "utf8")
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return
    throw error
  }
  const binding = decodeControl(content)
  if (Option.isNone(binding)) throw Error("LOGINOM_SCOPE_DENIED")
  return binding.value.draftId
}

export async function withDashboardStage<T>(work: string, run: (directory: string) => Promise<T>): Promise<T> {
  const stage = withSnapshot(work, directory => {
    const folder = dirname(directory)
    const stage = mkdtempSync(join(dirname(folder), stagePrefix(folder)))
    activeStages.add(stage)
    return stage
  })
  try {
    return await run(stage)
  } finally {
    try {
      await rm(stage, { recursive: true, force: true })
    } finally {
      activeStages.delete(stage)
    }
  }
}

function stagePrefix(folder: string) {
  // The dot cannot appear in a dashboard folder name.
  return ".stage-" + basename(folder) + "."
}

export function removeDashboard(work: string, dashboards: string, captured: ControlBinding) {
  assertDashboardDirectory(work, dashboards, realpathSync(work))
  withSnapshotDb(work, (directory, control, db) => {
    const current = ownedBinding(work, dashboards, directory, control)
    if (current.snapshotId !== captured.snapshotId || current.draftId !== captured.draftId ||
        current.origin !== captured.origin || current.key !== captured.key ||
        !sameBinding(current.binding, captured.binding)) throw Error("DASHBOARD_BINDING_CONFLICT")
    const revoked = isSnapshotRevoked(control, current.snapshotId, db)
    const folder = dirname(directory)
    const prefix = stagePrefix(folder)
    for (const name of readdirSync(dirname(folder))) {
      if (!name.startsWith(prefix)) continue
      const stage = join(dirname(folder), name)
      // A running build owns its temporary files until its compiler exits.
      if (!activeStages.has(stage)) rmSync(stage, { recursive: true, force: true })
    }
    const detached = join(dirname(folder), ".delete-" + randomUUID())
    renameSync(folder, detached)
    try {
      rmSync(detached, { recursive: true })
    } catch (error) {
      // Restore enough of this same snapshot for the chat to retry local cleanup.
      const detachedControl = join(detached, "control")
      let commitRevocation = false
      try {
        try { mkdirSync(join(detached, "work"), { recursive: true, mode: 0o700 }) } catch {}
        try { mkdirSync(detachedControl, { recursive: true, mode: 0o700 }) } catch {}
        const file = join(detachedControl, "binding.json")
        if (!existsSync(file)) try { writeFileSync(file, JSON.stringify(current), { mode: 0o600, flag: "wx" }) } catch {}
        if (revoked && !isSnapshotRevoked(detachedControl, current.snapshotId, db)) {
          try {
            writeRevokedSnapshot(detachedControl, current.snapshotId)
          } catch {
            try {
              recordRevokedSnapshotInDb(db, current.snapshotId)
              commitRevocation = true
            } catch {}
          }
        }
      } finally {
        renameSync(detached, folder)
        if (commitRevocation) try { db.exec("COMMIT") } catch {}
      }
      throw error
    }
  })
}

function assertDashboardDirectory(work: string, dashboards: string, directory: string) {
  if (basename(directory) !== "work" || dirname(dirname(directory)) !== realpathSync(dashboards) ||
      realpathSync(work) !== directory || !lstatSync(work).isDirectory() || !lstatSync(dirname(resolve(work))).isDirectory())
    throw Error("DASHBOARD_BINDING_CONFLICT")
}

function ownedBinding(work: string, dashboards: string, directory: string, control: string) {
  assertDashboardDirectory(work, dashboards, directory)
  const file = join(control, "binding.json")
  if (!lstatSync(control).isDirectory() || !lstatSync(file).isFile()) throw Error("DASHBOARD_BINDING_CONFLICT")
  const value = decodeControl(readFileSync(file, "utf8"))
  if (Option.isNone(value) || !uuid.test(value.value.snapshotId) || !/^[a-f0-9]{64}$/.test(value.value.key) ||
      !value.value.nodeName || basename(dirname(directory)) !== folderName(value.value.binding.packagePath, value.value.key))
    throw Error("DASHBOARD_BINDING_CONFLICT")
  const origin = URL.parse(value.value.origin)
  if (origin?.origin !== value.value.origin || !["http:", "https:"].includes(origin.protocol)) throw Error("DASHBOARD_BINDING_CONFLICT")
  return value.value
}

function sameBinding(left: typeof Binding.Type, right: typeof Binding.Type) {
  return left.packagePath === right.packagePath &&
    left.workflowGuid.toLowerCase() === right.workflowGuid.toLowerCase() &&
    left.nodeGuid.toLowerCase() === right.nodeGuid.toLowerCase()
}

export function readDashboardSnapshot(work: string) {
  return withSnapshotDb(work, (directory, control, db) => {
    if (!existsSync(join(directory, "sample.json"))) return
    const decoded = decodeControl(readFileSync(join(control, "binding.json"), "utf8"))
    if (Option.isNone(decoded)) return
    if (isSnapshotRevoked(control, decoded.value.snapshotId, db)) return
    const sample = JSON.parse(readFileSync(join(directory, "sample.json"), "utf8")) as typeof Snapshot.Type.sample
    const snapshot = JSON.parse(readFileSync(join(directory, "snapshot.json"), "utf8")) as Pick<typeof Snapshot.Type, "created" | "parameters">
    return { sample, snapshot, control: decoded.value }
  })
}

export function withActiveSnapshot<T>(work: string, expected: Pick<ControlBinding, "snapshotId" | "draftId">, run: () => T): T | undefined {
  return withSnapshotDb(work, (directory, control, db) => {
    if (!existsSync(join(directory, "sample.json"))) return
    const decoded = decodeControl(readFileSync(join(control, "binding.json"), "utf8"))
    if (Option.isNone(decoded)) return
    if (decoded.value.snapshotId !== expected.snapshotId || decoded.value.draftId !== expected.draftId) return
    if (isSnapshotRevoked(control, decoded.value.snapshotId, db)) return
    return run()
  })
}

function revokePublishedSampleLocked(directory: string, control: string, snapshotId: string, db: SnapshotDatabase): SampleCleanupResult {
  const decoded = decodeControl(readFileSync(join(control, "binding.json"), "utf8"))
  if (Option.isNone(decoded)) throw Error("DASHBOARD_BINDING_CONFLICT")
  if (decoded.value.snapshotId !== snapshotId) return { removed: true, persisted: true }
  let persisted = false
  try {
    writeRevokedSnapshot(control, snapshotId)
    persisted = true
  } catch {}
  if (!persisted) {
    try {
      recordRevokedSnapshotInDb(db, snapshotId)
      persisted = true
    } catch {}
  }
  const file = join(directory, "sample.json")
  let removed = true
  if (existsSync(file)) {
    try {
      unlinkSync(file)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") removed = false
    }
  }
  return { removed, persisted }
}

function persistRevokedSnapshotUnlocked(directory: string, control: string, snapshotId: string): SampleCleanupResult {
  const decoded = decodeControl(readFileSync(join(control, "binding.json"), "utf8"))
  if (Option.isNone(decoded)) throw Error("DASHBOARD_BINDING_CONFLICT")
  if (decoded.value.snapshotId !== snapshotId) return { removed: true, persisted: true }
  let persisted = false
  try {
    writeRevokedSnapshot(control, snapshotId)
    persisted = true
  } catch {}
  // Destructive unlink must stay under the snapshot lock so a concurrent refresh cannot lose its new sample.
  return { removed: !existsSync(join(directory, "sample.json")), persisted }
}

export function removePublishedSample(work: string, snapshotId: string): SampleCleanupResult {
  const directory = realpathSync(work)
  const control = join(dirname(directory), "control")
  let ran = false
  try {
    return withSnapshotDb(directory, (lockedDir, lockedControl, db) => {
      ran = true
      return revokePublishedSampleLocked(lockedDir, lockedControl, snapshotId, db)
    })
  } catch (error) {
    if (ran) throw error
    return persistRevokedSnapshotUnlocked(directory, control, snapshotId)
  }
}

export function updatePublicationBase(work: string, captured: ControlBinding, version: PublicationVersion) {
  withSnapshot(work, (_directory, control) => {
    const file = join(control, "binding.json")
    const decoded = decodeControl(readFileSync(file, "utf8"))
    if (Option.isNone(decoded)) throw Error("DASHBOARD_BINDING_CONFLICT")
    const current = decoded.value
    if (current.draftId !== captured.draftId || current.key !== captured.key || current.origin !== captured.origin ||
        !sameBinding(current.binding, captured.binding)) throw Error("DASHBOARD_BINDING_CONFLICT")
    if (current.base && version.name < current.base.name) return
    const same = current.base === captured.base || (current.base != null && captured.base != null &&
      current.base.name === captured.base.name && current.base.sourceHash === captured.base.sourceHash)
    if (current.base !== undefined && !same && !(current.base && version.name > current.base.name)) return
    writeFileSync(file + ".tmp", JSON.stringify({ ...current, base: version }, null, 2) + "\n", { mode: 0o600 })
    renameSync(file + ".tmp", file)
  })
}
