import path from "node:path"
import { spawn } from "node:child_process"
import { Readable, Writable } from "node:stream"
import os from "node:os"
import { constants, type Stats } from "node:fs"
import { lstat, mkdtemp, open, readdir, readFile, readlink, realpath, stat, writeFile, rm } from "node:fs/promises"
import { createJsonOutputRedactor, createOutputRedactor } from "./output-redaction"

export type ProcessIdentity = {
  pid: number; starttime: string; uid: number; parent: number; group: number; session: number
  executable: string; device: number; inode: number
}
type ProcessView = ProcessIdentity & { args: string[]; cwd: string; name: string; forked: boolean }
type ProcessOrigin = { via: "launcher" | "cli" | "parent" | "subreaper"; parent?: string; observed_at: string }
type ProcessEntry = {
  process: ProcessIdentity; origin?: ProcessOrigin; admission: "pending" | "allowed" | "refused"
  binding?: { runtimeDirectory: string; observed_at: string }; helper?: boolean
  awaitingExec?: boolean
  ordinary?: boolean; exec?: { process: ProcessIdentity; observed_at: string }
}
export type ProcessOwner = { kind: "slot" | "admin" | "judge" | "command"; id: string }
export type WriterIdentity = { device: number; inode: number; owner: string }
export type RegistrationIdentity = { device: number; inode: number; uid: number; mode: number; bytes: string; mtimeNs: string; ctimeNs: string }
export type OwnedRegistration = { profile: string; acquiredAt: string; original: ProcessCleanup; marker: RegistrationIdentity }
export type UnitBinding = {
  unit: string; manager: "user" | "system"; invocation: string; bootId: string; cgroup: string
  producer: { pid: number; starttime: string; uid: number }
}
export type ProcessCleanup = {
  status: "confirmed" | "failed" | "not_run"; error: string | null
  processes: ProcessIdentity[]; unknownProcesses?: ProcessIdentity[]; runtimeDirectories: string[]; writer: WriterIdentity | null
  capture_complete: boolean
  observation_mode?: "continuous" | "unit_after_exit" | "writer_release_settlement" | "systemd_post_exit"
  verification?: { observed_at: string; owned_remaining: number }[]
  pre_shutdown_verification?: { observed_at: string; owned_remaining: number }[]
  executableTransitions?: { original: ProcessIdentity; current: ProcessIdentity; observed_at: string }[]
  origins?: { pid: number; starttime: string; via: ProcessOrigin["via"]; parent_pid: number | null; parent_starttime: string | null; observed_at: string }[]
  observations?: { count: number; max_duration_ms: number; max_start_delay_ms?: number; max_gap_ms?: number }
  polling?: { interval_ms: number; observed_at: string }[]
  settlement?: { started_at: string; source_processes: number; passes: { observed_at: string; inspected: number; owned_remaining: number; native_remaining: number }[] }
  admissions?: { pid: number; starttime: string; status: ProcessEntry["admission"] }[]
  selectedCli?: { executable: string; device: number; inode: number }
  launcher?: { kind: "linux_subreaper"; pid: number; cli_pid: number | null; ready: boolean }
  lifetime?: { producer_pid: number; owner: ProcessOwner; launcher: ProcessIdentity; started_at: string; finished_at: string | null }
  browserBindings?: { process: ProcessIdentity; runtimeDirectory: string; observed_at: string }[]
  bindingRefusals?: { process: ProcessIdentity; has_data_dir: boolean; data_inside_profile: boolean; new_runtime_match: boolean; executable_match: boolean; ancestry_match: boolean }[]
  peerProcesses?: { process: ProcessIdentity; launcher: ProcessIdentity; owner: ProcessOwner }[]
  writerRefusal?: WriterUnavailable["refusal"]
}

// Only this module can publish a spawned launcher and its admitted ancestry.
const liveSupervisors = new Map<string, {
  launcher: ProcessIdentity; entries: Map<string, ProcessEntry>; cleanup: ProcessCleanup; owner: ProcessOwner; live(): ProcessIdentity[]
}>()

const message = (error: unknown) => error instanceof Error ? error.message : String(error)
const gone = (error: unknown) => ["ENOENT", "ESRCH"].includes((error as NodeJS.ErrnoException).code ?? "")
const key = (process: ProcessIdentity) => `${process.pid}:${process.starttime}`
const inside = (file: string, root: string) => file === root || file.startsWith(root + path.sep)

async function unitProperties(binding: Pick<UnitBinding, "unit" | "manager">) {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_.@:\\-]*\.service$/.test(binding.unit) || !["user", "system"].includes(binding.manager)) throw Error("SYSTEMD_UNIT_UNVERIFIED")
  const child = Bun.spawn(["systemctl", ...(binding.manager === "user" ? ["--user"] : []), "show", binding.unit,
    "--property=Id,ActiveState,InvocationID,Delegate,MainPID,ControlGroup"], { stdout: "pipe", stderr: "ignore", timeout: 5000 })
  const [code, output] = await Promise.all([child.exited, new Response(child.stdout).text()])
  if (code !== 0) throw Error("SYSTEMD_UNIT_UNVERIFIED")
  return Object.fromEntries(output.trim().split("\n").map(line => line.split("=")))
}

export async function captureUnitBinding(): Promise<UnitBinding | undefined> {
  const cgroup = (await readFile("/proc/self/cgroup", "utf8")).split("\n").find(line => line.startsWith("0::"))?.slice(3)
  if (!cgroup || !path.basename(cgroup).endsWith(".service") || !process.env.INVOCATION_ID) return
  const binding = { unit: path.basename(cgroup), manager: cgroup.startsWith("/user.slice/") ? "user" as const : "system" as const }
  const observed = await unitProperties(binding)
  // Other callers retain continuous cleanup without claiming this post-exit fallback.
  if (observed.Delegate !== "no") return
  const producer = await processView(process.pid)
  if (!producer || observed.Id !== binding.unit || !["active", "activating"].includes(observed.ActiveState ?? "") ||
    observed.ControlGroup !== cgroup || observed.InvocationID !== process.env.INVOCATION_ID || !/^[a-f0-9]{32}$/.test(observed.InvocationID))
    throw Error("SYSTEMD_UNIT_BINDING_UNCONFIRMED")
  return { ...binding, cgroup, invocation: observed.InvocationID, bootId: (await readFile("/proc/sys/kernel/random/boot_id", "utf8")).trim(),
    producer: { pid: producer.pid, starttime: producer.starttime, uid: producer.uid } }
}

export type UnitExitProof = {
  version: 1; kind: "systemd-unit-exit"; source: { file: string; sha256: string }; profile: string; binding: UnitBinding
  registration: RegistrationIdentity; processes: ProcessCleanup
  passes: { observed_at: string; inspected: number; owned_remaining: number; cgroup_remaining: number }[]
}

/** Read-only supplement for a known proc refusal; never grants signal authority. */
export async function observeUnitExit(input: {
  sourceFile: string; profile: string; binding: UnitBinding; owner: UnitBinding["producer"] & { bootId: string }
}): Promise<UnitExitProof> {
  const { readLeaseReceipt } = await import("./lease")
  const receipt = await readLeaseReceipt(input.sourceFile) as { processes?: ProcessCleanup }
  const bytes = await readFile(input.sourceFile)
  if (JSON.stringify(JSON.parse(bytes.toString())) !== JSON.stringify(receipt)) throw Error("UNIT_EXIT_SOURCE_CHANGED")
  const sha256 = new Bun.CryptoHasher("sha256").update(bytes).digest("hex")
  const original = receipt.processes, binding = input.binding, owner = input.owner
  const errorPid = original?.error?.match(/^Cannot inspect process identity PID ([1-9]\d*): (?:Process UID changed \(|EACCES\b|EPERM\b)/)?.[1]
    ?? original?.error?.match(/^ENOENT: no such file or directory, open '\/proc\/([1-9]\d*)\/stat'$/)?.[1]
  if (!original || original.status !== "failed" || !errorPid || !Number.isSafeInteger(Number(errorPid)) || original.capture_complete !== true ||
    original.observation_mode !== "continuous" || !Array.isArray(original.unknownProcesses) || original.unknownProcesses.length ||
    !original.launcher?.ready || !original.processes?.some(process => process.pid === original.launcher!.pid) ||
    original.processes.some(process => process.uid !== owner.uid || !Number.isSafeInteger(process.pid) || process.pid < 1 || !/^\d+$/.test(process.starttime)) ||
    original.lifetime?.producer_pid !== owner.pid || binding.producer.pid !== owner.pid || binding.producer.starttime !== owner.starttime || binding.producer.uid !== owner.uid ||
    binding.bootId !== owner.bootId || binding.bootId !== (await readFile("/proc/sys/kernel/random/boot_id", "utf8")).trim() ||
    !path.posix.isAbsolute(binding.cgroup) || path.posix.normalize(binding.cgroup) !== binding.cgroup || path.posix.basename(binding.cgroup) !== binding.unit)
    throw Error("UNIT_EXIT_SOURCE_INELIGIBLE")
  const previous = await readLeaseReceipt(`${input.sourceFile}.unit-exit.json`).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return undefined
    throw error
  }) as UnitExitProof | undefined
  if (previous && (previous.version !== 1 || previous.kind !== "systemd-unit-exit" || previous.source?.file !== input.sourceFile || previous.source.sha256 !== sha256 ||
    previous.profile !== input.profile || JSON.stringify(previous.binding) !== JSON.stringify(binding) || previous.processes?.status !== "confirmed" ||
    previous.processes.observation_mode !== "systemd_post_exit" || previous.processes.verification?.length !== 2 || previous.processes.verification.some(pass => pass.owned_remaining !== 0)))
    throw Error("UNIT_EXIT_PREVIOUS_PROOF_MISMATCH")
  const registration = await registrationIdentity(input.profile).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT" && error.path === `${input.profile}.process-group` && previous) return previous.registration
    throw error
  })
  if (!registration || registration.bytes !== String(original.launcher.pid) || registration.uid !== owner.uid || (registration.mode & 0o777) !== 0o600 ||
    previous && JSON.stringify(registration) !== JSON.stringify(previous.registration)) throw Error("UNIT_EXIT_REGISTRATION_CHANGED")
  if (await realpath("/sys/fs/cgroup") !== "/sys/fs/cgroup") throw Error("UNIT_EXIT_CGROUP_UNVERIFIED")
  const passes: UnitExitProof["passes"] = []
  for (let pass = 0; pass < 2; pass++) {
    const unit = await unitProperties(binding)
    if (unit.Id !== binding.unit || unit.InvocationID !== binding.invocation || unit.Delegate !== "no" || unit.MainPID !== "0" || unit.ControlGroup !== "" ||
      !["failed", "inactive"].includes(unit.ActiveState ?? "")) throw Error("UNIT_EXIT_NOT_CONFIRMED")
    if (await lstat(path.join("/sys/fs/cgroup", binding.cgroup)).catch(error => { if (gone(error)) return undefined; throw error })) throw Error("UNIT_EXIT_CGROUP_BUSY")
    let inspected = 0
    for (const pid of (await readdir("/proc")).filter(name => /^\d+$/.test(name))) {
      const groups = await readFile(`/proc/${pid}/cgroup`, "utf8").catch(error => { if (gone(error)) return null; throw error })
      if (groups === null) continue
      inspected++
      if (groups.trim().split("\n").some(line => {
        const group = line.split(":").slice(2).join(":")
        return group === binding.cgroup || group.startsWith(binding.cgroup + "/")
      })) throw Error("UNIT_EXIT_CGROUP_BUSY")
    }
    for (const process of [...original.processes, owner]) {
      const raw = await readFile(`/proc/${process.pid}/stat`, "utf8").catch(error => { if (gone(error)) return null; throw error })
      if (raw !== null && raw.slice(raw.lastIndexOf(")") + 2).split(" ")[19] === process.starttime) throw Error("UNIT_EXIT_PROCESS_BUSY")
    }
    if (await lstat(`/proc/${errorPid}`).catch(error => { if (gone(error)) return undefined; throw error }) || await writerIdentity(input.profile))
      throw Error("UNIT_EXIT_PROCESS_BUSY")
    const current = await registrationIdentity(input.profile).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT" && error.path === `${input.profile}.process-group` && previous) return previous.registration
      throw error
    })
    if (JSON.stringify(current) !== JSON.stringify(registration)) throw Error("UNIT_EXIT_REGISTRATION_CHANGED")
    passes.push({ observed_at: new Date().toISOString(), inspected, owned_remaining: 0, cgroup_remaining: 0 })
    if (!pass) await Bun.sleep(150)
  }
  if (!(await readFile(input.sourceFile)).equals(bytes)) throw Error("UNIT_EXIT_SOURCE_CHANGED")
  return { version: 1, kind: "systemd-unit-exit", source: { file: input.sourceFile, sha256 }, profile: input.profile, binding, registration, passes,
    processes: { ...original, status: "confirmed", error: null, writer: null, observation_mode: "systemd_post_exit",
      verification: passes.map(pass => ({ observed_at: pass.observed_at, owned_remaining: 0 })) } }
}

class WriterUnavailable extends Error {
  readonly refusal
  constructor(info: Stats, operation: string, phase: string | null, code: string | null) {
    super("Writer owner unavailable")
    this.refusal = { operation, phase, code, observedAt: new Date().toISOString(),
      directory: { device: info.dev, inode: info.ino, uid: info.uid, mode: info.mode & 0o777 } }
  }
}

// Resource observers receive copies, never the identity records used for signaling.
export function supervisedProcesses() {
  return { producer_pid: process.pid, observed_at: new Date().toISOString(), scopes: [...liveSupervisors.values()].map(scope => {
    const observed = scope.cleanup.observation_mode === "continuous" && scope.cleanup.capture_complete && scope.cleanup.error === null &&
      (scope.cleanup.observations?.count ?? 0) > 0 && !scope.cleanup.unknownProcesses?.length
    return { owner: { ...scope.owner }, launcher: { ...scope.launcher }, status: observed ? "observed" as const : "unavailable" as const,
      processes: observed ? scope.live().filter(process => scope.entries.get(key(process))?.admission === "allowed").map(process => ({ ...process })) : null }
  }) }
}

export async function writerIdentity(profile: string): Promise<WriterIdentity | null> {
  const directory = path.join(profile, ".writer")
  const info = await lstat(directory).catch((error) => {
    if (gone(error)) return undefined
    throw error
  })
  if (!info) return null
  if (!info.isDirectory() || info.isSymbolicLink()) throw Error("Writer is not a private directory")
  const ownerPath = path.join(directory, "owner")
  const ownerBefore = await lstat(ownerPath).catch(async (error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw new WriterUnavailable(info, "owner-stat", null, error.code ?? null)
    return observeWriterTransition(directory, info, true)
  })
  if (!ownerBefore) return null
  if (!ownerBefore.isFile() || ownerBefore.isSymbolicLink()) throw Error("Writer owner is not a private file")
  const file = await open(ownerPath, constants.O_RDONLY | constants.O_NOFOLLOW)
    .catch(async (error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw new WriterUnavailable(info, "owner-open", null, error.code ?? null)
      await observeWriterTransition(directory, info)
      return undefined
    })
  if (!file) return null
  try {
    const ownerInfo = await file.stat()
    if (!ownerInfo.isFile() || ownerInfo.dev !== ownerBefore.dev || ownerInfo.ino !== ownerBefore.ino)
      throw Error("Writer owner identity changed during read")
    const owner = await file.readFile("utf8")
    const observed = await Promise.all([lstat(directory), lstat(ownerPath)]).catch(async (error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error
      await observeWriterTransition(directory, info)
      return undefined
    })
    if (!observed) return null
    const [current, currentOwner] = observed
    if (current.dev !== info.dev || current.ino !== info.ino || current.isSymbolicLink() ||
      currentOwner.dev !== ownerInfo.dev || currentOwner.ino !== ownerInfo.ino || currentOwner.isSymbolicLink())
      throw Error("Writer owner identity changed during read")
    return { device: info.dev, inode: info.ino, owner }
  } finally { await file.close() }
}

/** Initial creation and release both have bounded ownerless windows; an observed owner cannot be replaced. */
async function observeWriterTransition(directory: string, expected: Stats, acquiring = false) {
  let absent = 0
  for (let attempt = 0; attempt < 6; attempt++) {
    const current = await lstat(directory).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return undefined
      throw error
    })
    if (current) {
      absent = 0
      if (!current.isDirectory() || current.isSymbolicLink() || current.dev !== expected.dev || current.ino !== expected.ino)
        throw Error("Writer directory identity changed during release")
      const owner = await lstat(path.join(directory, "owner")).catch((error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return undefined
        throw error
      })
      if (owner) {
        if (!acquiring) throw Error("Writer owner identity changed during release")
        return owner
      }
    } else if (++absent === 2) return
    if (attempt < 5) await Bun.sleep(20)
  }
  throw new WriterUnavailable(expected, "transition", acquiring ? "acquiring" : "releasing", null)
}

async function processView(pid: number, required = true, owners: ProcessIdentity[] = [], retries = 2, strictNative = false): Promise<ProcessView | undefined> {
  let relevant = required
  try {
    const directory = `/proc/${pid}`
    const owner = await stat(directory)
    if (owner.uid !== process.getuid?.()) {
      if (required || owners.some((entry) => entry.pid === pid)) {
        // Diagnostic samples do not relax the UID refusal or establish a stable identity.
        const raw = await readFile(path.join(directory, "stat"), "utf8").catch(() => null)
        const fields = raw?.slice(raw.lastIndexOf(")") + 2).split(" ")
        throw Error(`Process UID changed (proc_uid=${owner.uid}, starttime=${fields?.[19] ?? "unknown"}, state=${fields?.[0] ?? "unknown"})`)
      }
      return undefined
    }
    const raw = await readFile(path.join(directory, "stat"), "utf8")
    const fields = raw.slice(raw.lastIndexOf(")") + 2).split(" ")
    if (["Z", "X"].includes(fields[0] ?? "")) return undefined
    const name = raw.slice(raw.indexOf("(") + 1, raw.lastIndexOf(")"))
    relevant ||= /^(?:loginom-ai-|chrome|chromium)/.test(name) || owners.some((owner) =>
      owner.pid === pid || owner.pid === Number(fields[1]) || owner.group === Number(fields[2]) && owner.session === Number(fields[3]))
    const executable = await readlink(path.join(directory, "exe"))
    const info = await stat(path.join(directory, "exe"))
    const args = (await readFile(path.join(directory, "cmdline"), "utf8")).split("\0").filter(Boolean)
    relevant ||= args.some((arg) => /(?:node-host\.mjs|standalone\.ts|loginom-ai-agent-cli)$/.test(arg))
    const finalExecutable = await stat(path.join(directory, "exe"))
    const finalRaw = await readFile(path.join(directory, "stat"), "utf8")
    const final = finalRaw.slice(finalRaw.lastIndexOf(")") + 2).split(" ")
    if (["Z", "X"].includes(final[0] ?? "")) return undefined
    if (final[19] !== fields[19]) throw Error("Process birth changed during read")
    // /proc files are separate observations. Avoid recording pre-exec argv with
    // a post-exec executable, or a PGID sampled before detached spawn settles.
    if (finalExecutable.dev !== info.dev || finalExecutable.ino !== info.ino || final[1] !== fields[1] || final[2] !== fields[2] || final[3] !== fields[3] ||
      (Number(final[6]) & 0x40) !== (Number(fields[6]) & 0x40)) {
      if (retries) {
        await Bun.sleep(20)
        return processView(pid, relevant, owners, retries - 1, strictNative)
      }
      throw Error("Process identity did not settle during read")
    }
    return { pid, uid: owner.uid, starttime: fields[19]!, parent: Number(fields[1]),
      group: Number(fields[2]), session: Number(fields[3]), executable, device: info.dev, inode: info.ino,
      name, args, forked: Boolean(Number(fields[6]) & 0x40),
      cwd: await readlink(path.join(directory, "cwd")) }
  } catch (error) {
    if (gone(error)) return undefined
    const denied = ["EACCES", "EPERM"].includes((error as NodeJS.ErrnoException).code ?? "")
    // Settlement also requires the absence of unreadable foreign native processes.
    if (denied && !required && !(strictNative && relevant) && !await hasOwnedAncestry(pid, owners)) return undefined
    // exec can briefly reset dumpability. A fresh complete read must still
    // establish identity; persistent denial consumes the same bounded budget.
    if (relevant && denied && retries) {
      await Bun.sleep(20)
      return processView(pid, relevant, owners, retries - 1, strictNative)
    }
    // These reads only use /proc paths; retain the cause without exposing argv.
    throw Error(`Cannot inspect process identity PID ${pid}: ${message(error)}`, { cause: error })
  }
}

/** Read only kernel ancestry; foreign executable/env permissions cannot confer ownership. */
export async function hasOwnedAncestry(pid: number, owners: Pick<ProcessIdentity, "pid" | "starttime">[]) {
  if (!Number.isSafeInteger(pid) || pid < 1) throw Error("Invalid process identity")
  let birth: string | undefined, retries = 2
  while (true) {
    try {
      const seen = new Set<number>()
      let current = pid
      while (current) {
        if (seen.has(current)) throw Error("Process parent chain changed")
        seen.add(current)
        const raw = await readFile(`/proc/${current}/stat`, "utf8")
        const fields = raw.slice(raw.lastIndexOf(")") + 2).split(" ")
        if (current === pid) {
          if (["Z", "X"].includes(fields[0] ?? "")) return false
          if (birth !== undefined && birth !== fields[19]) throw Error("Process birth changed during ancestry read")
          birth = fields[19]
        }
        const parent = Number(fields[1])
        if (!Number.isSafeInteger(parent) || parent < 0 || !/^\d+$/.test(fields[19] ?? "")) throw Error("Process parent chain unavailable")
        if (owners.some(owner => owner.pid === current && owner.starttime === fields[19])) return true
        current = parent
      }
      return false
    } catch (error) {
      if (!gone(error)) throw error
      const candidate = await stat(`/proc/${pid}`).catch(error => {
        if (gone(error)) return undefined
        throw error
      })
      if (!candidate) return false
      // Reparenting can remove an ancestor between reads; prove the fresh chain, never reuse it.
      if (!retries--) throw error
    }
  }
}

async function snapshot(owners: ProcessIdentity[] = [], strictNative = false) {
  return (await Promise.all((await readdir("/proc")).filter((name) => /^\d+$/.test(name))
    .map((pid) => processView(Number(pid), false, owners, 2, strictNative)))).filter((entry) => entry !== undefined)
}

/** Inspect only the canonical, private sibling registration; never follow aliases. */
export async function registrationIdentity(profile: string): Promise<RegistrationIdentity> {
  for (const directory of [profile, path.dirname(profile)]) {
    const info = await lstat(directory)
    if (await realpath(directory) !== directory || !info.isDirectory() || info.isSymbolicLink() ||
      info.uid !== process.getuid?.() || (info.mode & 0o077)) throw Error("Registration profile ownership differs")
  }
  const marker = `${profile}.process-group`
  const before = await lstat(marker, { bigint: true })
  const handle = await open(marker, constants.O_RDONLY | constants.O_NOFOLLOW)
  try {
    const opened = await handle.stat({ bigint: true })
    const bytes = await handle.readFile("utf8")
    const after = await lstat(marker, { bigint: true })
    for (const info of [before, opened, after]) {
      if (!info.isFile() || info.isSymbolicLink() || info.uid !== BigInt(process.getuid!()) || (info.mode & 0o777n) !== 0o600n ||
        ["dev", "ino", "uid", "mode", "size", "mtimeNs", "ctimeNs"].some(k => info[k as keyof typeof info] !== before[k as keyof typeof before]))
        throw Error("Registration identity differs")
    }
    return { device: Number(before.dev), inode: Number(before.ino), uid: Number(before.uid), mode: Number(before.mode),
      bytes, mtimeNs: String(before.mtimeNs), ctimeNs: String(before.ctimeNs) }
  } finally { await handle.close() }
}

/** Fresh complete ancestry/absence checks, followed by the last exact file check before unlink. */
export async function verifyOwnedRegistration(profile: string, saved: OwnedRegistration) {
  if (saved.profile !== profile || !saved.original.launcher || !saved.original.processes.some(p =>
    p.pid === saved.original.launcher!.pid && /^\d+$/.test(p.starttime)) ||
    saved.marker.bytes !== String(saved.original.launcher.pid)) throw Error("Registration owner unknown")
  const same = async () => {
    if (JSON.stringify(await registrationIdentity(profile)) !== JSON.stringify(saved.marker)) throw Error("Registration identity differs")
  }
  await same()
  const processes = await observeWriterReleaseSettlement(profile, saved.original, saved.acquiredAt)
  if (await writerIdentity(profile)) throw Error("Registration writer changed")
  await same()
  return processes
}

/** No signals or CLI execution. A new proof of absence for the sole writer-release error. */
export async function observeWriterReleaseSettlement(profile: string, original: ProcessCleanup, acquiredAt: string): Promise<ProcessCleanup> {
  if (original?.status !== "failed" || original.error !== "Writer owner unavailable" || original.capture_complete !== true ||
    original.observation_mode !== "continuous" || !Array.isArray(original.unknownProcesses) || original.unknownProcesses.length ||
    !original.writer || !original.writer.owner || !Number.isSafeInteger(original.writer.device) || !Number.isSafeInteger(original.writer.inode) ||
    !original.launcher?.ready || !original.selectedCli || !original.processes?.length || !original.runtimeDirectories?.length ||
    !original.verification || original.verification.length < 2 || original.verification.some(pass => pass.owned_remaining !== 0 ||
      !Number.isFinite(Date.parse(pass.observed_at)) || Date.parse(pass.observed_at) < Date.parse(acquiredAt)))
    throw Error("Writer-release source proof ineligible")
  const ids = new Set(original.processes.map(key))
  if (ids.size !== original.processes.length || original.processes.some(identity =>
    identity.uid !== process.getuid?.() || !Number.isSafeInteger(identity.pid) || identity.pid <= 0 ||
    !/^\d+$/.test(identity.starttime) || !Number.isSafeInteger(identity.group) || identity.group <= 0 ||
    !Number.isSafeInteger(identity.session) || identity.session <= 0 || !Number.isSafeInteger(identity.device) || identity.device <= 0 ||
    !Number.isSafeInteger(identity.inode) || identity.inode <= 0 || !path.isAbsolute(identity.executable) ||
    original.admissions?.filter(entry => entry.pid === identity.pid && entry.starttime === identity.starttime && entry.status === "allowed").length !== 1 ||
    original.origins?.filter(entry => entry.pid === identity.pid && entry.starttime === identity.starttime &&
      ["launcher", "cli", "parent", "subreaper"].includes(entry.via) && Number.isFinite(Date.parse(entry.observed_at)) && Date.parse(entry.observed_at) >= Date.parse(acquiredAt) &&
      (entry.via === "launcher" ? entry.pid === original.launcher?.pid && entry.parent_pid === null && entry.parent_starttime === null :
        ids.has(`${entry.parent_pid}:${entry.parent_starttime}`))).length !== 1))
    throw Error("Writer-release ancestry unconfirmed")
  const cli = original.processes.find(identity => identity.pid === original.launcher?.cli_pid)
  if (original.origins?.length !== original.processes.length || original.admissions?.length !== original.processes.length ||
    !cli || cli.executable !== original.selectedCli.executable || cli.device !== original.selectedCli.device || cli.inode !== original.selectedCli.inode ||
    original.origins.find(entry => entry.pid === cli.pid)?.via !== "cli") throw Error("Writer-release ancestry unconfirmed")
  for (const identity of original.processes) {
    const visited = new Set<string>()
    let current: string | undefined = key(identity)
    while (current) {
      if (visited.has(current)) throw Error("Writer-release ancestry unconfirmed")
      visited.add(current)
      const entry = original.origins!.find(entry => `${entry.pid}:${entry.starttime}` === current)
      if (!entry) throw Error("Writer-release ancestry unconfirmed")
      current = entry.via === "launcher" ? undefined : `${entry.parent_pid}:${entry.parent_starttime}`
    }
  }
  const canonical = await realpath(profile)
  if (canonical !== profile || original.runtimeDirectories.some(directory => !inside(directory, profile) || directory === profile))
    throw Error("Writer-release profile ownership differs")
  const started_at = new Date().toISOString()
  const passes: NonNullable<ProcessCleanup["settlement"]>["passes"] = []
  for (let pass = 0; pass < 2; pass++) {
    const current = await snapshot(original.processes, true)
    const owned = current.filter(process => ids.has(key(process)) || original.processes.some(saved => saved.pid === process.pid || saved.group === process.group) ||
      inside(process.cwd, profile) || process.args.some(arg => arg === profile || arg.startsWith(profile + path.sep)))
    const native = current.filter(process => /^(?:loginom-ai-|chrome|chromium)/.test(process.name) ||
      process.args.some(arg => /(?:node-host\.mjs|standalone\.ts|loginom-ai-agent-cli)$/.test(arg)) ||
      /^(?:chrome|chromium)(?:[-_]|$)/.test(path.basename(process.executable)))
    if (owned.length || native.length) throw Error("Writer-release processes busy or foreign")
    if (await writerIdentity(profile)) throw Error("Writer-release writer identity differs")
    const directories = await runtimeDirectories(profile, true)
    if (JSON.stringify([...directories].sort()) !== JSON.stringify([...original.runtimeDirectories].sort()) ||
      (await Promise.all(directories.map(directory => realpath(directory)))).some((actual, index) => actual !== directories[index]))
      throw Error("Writer-release runtime directories differ")
    passes.push({ observed_at: new Date().toISOString(), inspected: current.length, owned_remaining: owned.length, native_remaining: native.length })
    if (!pass) await Bun.sleep(100)
  }
  return { status: "confirmed", error: null, processes: original.processes, unknownProcesses: [],
    runtimeDirectories: original.runtimeDirectories, writer: original.writer, capture_complete: true,
    observation_mode: "writer_release_settlement", selectedCli: original.selectedCli, launcher: original.launcher,
    origins: original.origins, admissions: original.admissions, browserBindings: original.browserBindings,
    verification: passes.map(pass => ({ observed_at: pass.observed_at, owned_remaining: pass.owned_remaining })),
    settlement: { started_at, source_processes: original.processes.length, passes } }
}

function identity(view: ProcessIdentity): ProcessIdentity {
  return { pid: view.pid, starttime: view.starttime, uid: view.uid, parent: view.parent,
    group: view.group, session: view.session, executable: view.executable, device: view.device, inode: view.inode }
}

function sameIdentity(current: ProcessIdentity, saved: ProcessIdentity) {
  return key(current) === key(saved) && current.uid === saved.uid && current.device === saved.device &&
    current.inode === saved.inode && current.group === saved.group && current.session === saved.session
}

/** The syscall uses a PID only after a fresh birth/executable/group check.
 * A persisted numeric PGID never authorizes signaling its current members.
 */
export async function signalProcess(saved: ProcessIdentity, signal: NodeJS.Signals) {
  const current = await processView(saved.pid)
  if (!current) return false
  if (!sameIdentity(current, saved))
    throw Error(`Process identity changed PID ${saved.pid}`)
  try { process.kill(current.pid, signal); return true } catch (error) { if (!gone(error)) throw error; return false }
}

async function runtimeDirectories(profile: string, strict = false): Promise<string[]> {
  const walk = async (directory: string): Promise<string[]> => {
    const entries = await readdir(directory, { withFileTypes: true }).catch((error) => {
      if (gone(error)) return []
      throw error
    })
    if (strict && entries.some(entry => entry.isSymbolicLink())) throw Error("Writer-release runtime directories differ")
    return (await Promise.all(entries.filter((entry) => entry.isDirectory() && !entry.isSymbolicLink()).map(async (entry) => {
      const file = path.join(directory, entry.name)
      if (path.basename(directory) === "attempts") return [file]
      if (entry.name === "browser-profile") return []
      return walk(file)
    }))).flat()
  }
  return (await Promise.all(["runtime", "validation"].map((namespace) =>
    walk(path.join(profile, "loginom", namespace))))).flat()
}

async function browserIdentity(cmd: string[], env: Record<string, string>) {
  const fake = cmd.some((arg) => arg.endsWith("/fixtures/fake-cli.ts"))
  if (fake && !env.EVAL_FAKE_BROWSER_BUNDLE) return undefined
  const binary = await realpath(Bun.which(cmd[0]!) ?? cmd[0]!)
  const resources = (fake ? env.EVAL_FAKE_BROWSER_BUNDLE : undefined) ?? env.LOGINOM_AI_AGENT_CLI_BUNDLE ??
    path.join(path.dirname(path.dirname(binary)), "resources", "loginom")
  const manifest = await Bun.file(path.join(resources, "resource-manifest.json")).json() as { browser?: unknown }
  if (typeof manifest.browser !== "string" || path.isAbsolute(manifest.browser)) throw Error("Browser manifest identity unavailable")
  const executable = await realpath(path.join(resources, manifest.browser))
  if (!inside(executable, await realpath(resources))) throw Error("Browser executable escapes bundle")
  const info = await stat(executable)
  const directory = path.dirname(executable)
  const helpers = await Promise.all(["chrome_crashpad_handler"].map(async (name) => {
    const file = path.join(directory, name)
    const helper = await stat(file).catch((error) => { if (gone(error)) return undefined; throw error })
    if (!helper) return undefined
    const actual = await realpath(file)
    if (!inside(actual, await realpath(resources))) throw Error("Browser helper escapes bundle")
    return { executable: actual, device: helper.dev, inode: helper.ino }
  }))
  return { executable, device: info.dev, inode: info.ino, directory, helpers: helpers.filter((entry) => entry !== undefined), fake }
}

/** Own ancestry is captured before reparent/setsid; argv is never a kill authority.
 * Unknown native children block continuation rather than becoming guessed owners.
 */
export async function superviseProcess(input: {
  cmd: string[]; cwd: string; env: Record<string, string>; timeoutMs: number | null
  profileDir?: string; outDir?: string; stdin?: string | ReadableStream<Uint8Array>; stdout?: WritableStream<Uint8Array>; signal?: AbortSignal; sandbox?: string[]; captureSecrets?: string[]
  terminal?: boolean
  observationMode?: "continuous" | "unit_after_exit"
  owner?: ProcessOwner
}) {
  if (process.platform !== "linux") throw Error("Process ownership supervision requires Linux /proc")
  if (input.observationMode !== undefined && input.observationMode !== "continuous" && input.observationMode !== "unit_after_exit")
    throw Error("Unknown process observation mode")
  if (input.observationMode === "unit_after_exit" && (input.cmd.length !== 2 || input.cmd[0] !== process.execPath ||
    !["test", "typecheck"].includes(input.cmd[1]!) || path.basename(input.cwd) !== "evals" ||
    input.profileDir !== undefined || input.sandbox !== undefined || await realpath(input.cwd) !== input.cwd))
    throw Error("Trusted unit observation requires Bun test/typecheck in evals without profile or sandbox")
  const startedAt = Date.now()
  const ledger = new Map<string, ProcessEntry>()
  const cleanup: ProcessCleanup = { status: "not_run", error: null, processes: [], runtimeDirectories: [], writer: null, capture_complete: true,
    observation_mode: input.observationMode ?? "continuous" }
  const profile = input.profileDir ? await realpath(input.profileDir) : undefined
  const baseline = await snapshot()
  const existing = new Set(baseline.map(key))
  const oldDirectories = new Set(profile ? await runtimeDirectories(profile) : [])
  const browser = profile ? await browserIdentity(input.cmd, input.env) : undefined
  const cliExecutable = await realpath(Bun.which(input.cmd[0]!) ?? input.cmd[0]!)
  const cliInfo = await stat(cliExecutable)
  const wrapper = input.sandbox ? await stat(await realpath(input.sandbox[0]!)) : undefined
  const isWrapper = (entry: ProcessIdentity) => Boolean(wrapper && entry.device === wrapper.dev && entry.inode === wrapper.ino)
  cleanup.selectedCli = { executable: cliExecutable, device: cliInfo.dev, inode: cliInfo.ino }
  if (input.signal?.aborted) return { stdout: "", stderr: "", exitCode: -1, timedOut: false, interrupted: true,
    startedAt, durationMs: 0, processCleanup: cleanup, sandboxError: null as string | null }
  const marker = profile ? `${profile}.process-group` : undefined
  const registration = marker ? await open(marker, "wx", 0o600).catch(() => {
    throw Error("Registration unavailable before dispatch")
  }) : undefined
  const files = input.outDir ? await Promise.all(["events.jsonl", "stderr.txt"]
    .map((name) => open(path.join(input.outDir!, name), "w", 0o600))) : []
  const redactors = files.map((_, index) => index === 0 ? createJsonOutputRedactor(input.captureSecrets ?? []) : createOutputRedactor(input.captureSecrets ?? []))
  let writing = Promise.resolve()
  const capsule = await mkdtemp(path.join(os.tmpdir(), "evals-launcher-"))
  const nonce = crypto.randomUUID()
  await writeFile(path.join(capsule, "command.json"), JSON.stringify({ cmd: input.sandbox ?? input.cmd, cwd: input.cwd, nonce,
    sandbox: Boolean(input.sandbox), terminal: input.terminal }), { mode: 0o600 })
  const dispatchedAt = new Date().toISOString()
  const proc = spawn(process.execPath, [path.join(import.meta.dir, "process-launcher.ts"), capsule], { cwd: input.cwd, env: input.env,
    detached: true, stdio: [input.stdin === undefined ? "ignore" : "pipe", "pipe", "pipe"] })
  let cliExitCode: number | undefined, cliPid: number | undefined, reaperReady = false
  let sandboxStarted = false, namespacePid: number | null = null, sandboxExitCode: number | null = null, sandboxError: string | null = null
  cleanup.launcher = { kind: "linux_subreaper", pid: proc.pid ?? -1, cli_pid: null, ready: false }
  let finish = () => {}
  const exited = new Promise<void>((resolve) => {
    finish = resolve
    proc.once("exit", () => {
      if (cleanup.lifetime) cleanup.lifetime.finished_at = new Date().toISOString()
      if (cliExitCode === undefined) cleanup.error ??= "Launcher ended without CLI exit receipt"
      resolve()
    })
    proc.once("error", (error) => { cleanup.error = `Spawn failed: ${message(error)}`; resolve() })
  })
  let lastReceipt: string | undefined
  const readReceipt = async () => {
    const raw = await readFile(path.join(capsule, "state.json"), "utf8").catch((error) => {
      if (gone(error)) return undefined
      throw Error("Launcher receipt unreadable")
    })
    if (!raw || raw === lastReceipt) return
    const observed = root ? await processView(root.pid) : undefined
    if (!root || !observed || !sameIdentity(observed, root)) throw Error("Launcher receipt lacks verified live identity")
    const state = (() => {
      try { return JSON.parse(raw) as { nonce: string; pid: number; ready: boolean; cli_pid: number | null; exit_code: number | null; error: string | null;
        sandbox_started: boolean; sandbox_pid: number | null; sandbox_exit_code: number | null; sandbox_error: string | null } }
      catch { throw Error("Launcher receipt invalid") }
    })()
    if (!state || typeof state.ready !== "boolean" ||
      state.cli_pid !== null && (!Number.isSafeInteger(state.cli_pid) || state.cli_pid <= 0) ||
      state.exit_code !== null && !Number.isSafeInteger(state.exit_code) ||
      state.error !== null && typeof state.error !== "string" || typeof state.sandbox_started !== "boolean" ||
      state.sandbox_pid !== null && (!Number.isSafeInteger(state.sandbox_pid) || state.sandbox_pid <= 0) ||
      state.sandbox_exit_code !== null && !Number.isSafeInteger(state.sandbox_exit_code) ||
      state.sandbox_error !== null && typeof state.sandbox_error !== "string") throw Error("Launcher receipt invalid")
    if (state.nonce !== nonce || state.pid !== proc.pid) throw Error("Launcher receipt identity differs")
    lastReceipt = raw
    reaperReady = state.ready
    cleanup.launcher!.ready = state.ready
    if (state.cli_pid !== null) { cliPid = state.cli_pid; if (!input.sandbox) cleanup.launcher!.cli_pid = state.cli_pid }
    sandboxStarted = state.sandbox_started
    namespacePid = state.sandbox_pid
    sandboxExitCode = state.sandbox_exit_code
    sandboxError = state.sandbox_error
    if (state.error) cleanup.error ??= "Launcher admission failed"
    if (state.exit_code !== null && Number.isSafeInteger(state.exit_code)) { cliExitCode = state.exit_code; finish() }
  }
  const transport: Promise<void>[] = []
  const transportAbort = new AbortController()
  if (input.stdin !== undefined) {
    proc.stdin!.on("error", () => { cleanup.error ??= "Command stdin delivery failed" })
    if (typeof input.stdin === "string") proc.stdin!.end(input.stdin)
    else transport.push(input.stdin.pipeTo(Writable.toWeb(proc.stdin!), { signal: transportAbort.signal }).catch(() => {
      cleanup.error ??= "Command stdin delivery failed"
    }))
  }
  if (input.stdout) transport.push(Readable.toWeb(proc.stdout!).pipeTo(input.stdout, { signal: transportAbort.signal }).catch(() => {
    cleanup.capture_complete = false; cleanup.error ??= "Output transport failed"
  }))
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = []
  for (const [index, stream] of [proc.stdout!, proc.stderr!].entries()) {
    if (index === 0 && input.stdout) continue
    stream.on("data", (chunk: Buffer) => {
      (index === 0 ? stdout : stderr).push(chunk)
      if (files[index]) {
        const captured = redactors[index]!(chunk)
        writing = writing.then(async () => { if (captured.length) await files[index]!.write(captured) }).catch(() => {
          cleanup.capture_complete = false; cleanup.error ??= "Output capture write failed"
        })
      }
    })
  }
  const streams = Promise.all([proc.stdout!, proc.stderr!].map((stream) => new Promise<void>((resolve) => {
    stream.once("close", resolve)
    stream.once("end", resolve)
    stream.once("error", () => { cleanup.capture_complete = false; resolve() })
  })))
  const root = proc.pid ? await processView(proc.pid).catch(() => {
    cleanup.error ??= "Launcher identity unavailable after dispatch"
    return undefined
  }) : undefined
  const judgeScope = input.owner?.kind === "judge" && cleanup.observation_mode === "continuous" && !profile && !input.sandbox
  const ordinary = (entry: ProcessView) => !/^(?:loginom-ai-|chrome|chromium)/.test(entry.name) &&
    !/^(?:loginom-ai-|chrome|chromium)/.test(path.basename(entry.executable)) &&
    !entry.args.some(arg => /(?:node-host\.mjs|standalone\.ts|loginom-ai-agent-cli)$/.test(arg) || /(?:^|\s)--(?:type|user-data-dir)(?:=|\s|$)/.test(arg))
  const observeExec = (entry: ProcessEntry, current: ProcessView) => {
    const saved = entry.process
    if (!judgeScope || !entry.ordinary || !entry.origin || saved.pid === cliPid || entry.origin.via === "cli" || entry.origin.via === "launcher" ||
      entry.binding || entry.helper || entry.admission !== "allowed" && !entry.exec || !ordinary(current) ||
      key(current) !== key(saved) || current.uid !== saved.uid || current.group !== saved.group || current.session !== saved.session ||
      current.device === saved.device && current.inode === saved.inode) return false
    entry.admission = "refused"
    if (!entry.exec || !sameIdentity(current, entry.exec.process))
      entry.exec = { process: identity(current), observed_at: new Date().toISOString() }
    return true
  }
  const track = (entry: ProcessView, via: ProcessOrigin["via"], parent?: ProcessIdentity) => {
    // Adoption retains launcher ownership, but loses the browser parent chain.
    // Keep it unadmitted until CLI identity or native admission resolves it.
    // PF_FORKNOEXEC identifies a CLI clone before its first exec. Retain its
    // birth/ancestry, but grant no signal authority over that provisional image.
    // Sandbox wrappers retain their separate receipt/session gates below.
    const awaitingExec = !input.sandbox && via !== "launcher" && entry.forked &&
      (via === "cli" || entry.device === cliInfo.dev && entry.inode === cliInfo.ino)
    const tracked: ProcessEntry = ledger.get(key(entry)) ?? { process: identity(entry), awaitingExec,
      admission: awaitingExec || browser && via === "subreaper" ? "pending" : "allowed",
      ordinary: judgeScope && ordinary(entry) && (!parent || ledger.get(key(parent))?.ordinary === true) }
    tracked.origin = { via, parent: parent ? key(parent) : undefined, observed_at: new Date().toISOString() }
    ledger.set(key(entry), tracked)
  }
  let lastOwn: ProcessIdentity[] = [], judgeDrained = false
  if (root) {
    track(root, "launcher")
    cleanup.lifetime = { producer_pid: process.pid, owner: { ...(input.owner ?? { kind: "command", id: profile ?? input.cwd }) },
      launcher: identity(root), started_at: dispatchedAt, finished_at: null }
    liveSupervisors.set(key(root), { launcher: identity(root), entries: ledger, cleanup,
      owner: input.owner ?? { kind: "command", id: profile ?? input.cwd }, live: () => lastOwn })
  }
  if (registration) {
    await registration.writeFile(String(proc.pid ?? "unidentified")).catch(() => { cleanup.error = "Process registration write failed" })
    await registration.close().catch(() => { cleanup.error ??= "Process registration close failed" })
  }
  let scanning = Promise.resolve(), stopped = false, timedOut = false, interrupted = false
  const scan = async () => {
    const registered = [...liveSupervisors.values()]
    // Only this owner's ancestry can turn an unreadable process into a refusal.
    const live = await snapshot([...ledger.values()].filter(entry => entry.origin).map(entry => entry.process))
    const peers = registered.filter(supervisor => supervisor.entries !== ledger && supervisor.cleanup.launcher?.ready &&
      live.some(current => sameIdentity(current, supervisor.launcher)))
    cleanup.peerProcesses = peers.flatMap(supervisor => [...supervisor.entries.values()]
      .filter(entry => entry.origin && entry.admission === "allowed" && live.some(current => sameIdentity(current, entry.process)))
      .map(entry => ({ process: entry.process, launcher: supervisor.launcher, owner: supervisor.owner })))
    const peerIds = new Set(cleanup.peerProcesses.map(entry => key(entry.process)))
    // Fresh kernel ancestry marks peer descendants as foreign even when the
    // peer has not admitted a short-lived intermediate process. It grants no signal authority.
    for (let pass = 0; pass < live.length; pass++) {
      const descendants = live.filter(entry => !peerIds.has(key(entry)) && !ledger.get(key(entry))?.origin &&
        live.some(parent => parent.pid === entry.parent && peerIds.has(key(parent))))
      if (!descendants.length) break
      descendants.forEach(entry => peerIds.add(key(entry)))
    }
    for (const [id, entry] of ledger) if (!entry.origin && peerIds.has(id)) ledger.delete(id)
    for (const entry of ledger.values()) {
      if (!entry.origin) continue
      if (entry.exec && entry.process.pid === cliPid) cleanup.error ??= `CLI executable identity differs PID ${cliPid}`
      const current = live.find((candidate) => candidate.pid === entry.process.pid)
      if (current && entry.awaitingExec && entry.admission !== "refused") {
        if (key(current) !== key(entry.process) || current.uid !== entry.process.uid || !root || !await hasOwnedAncestry(current.pid, [root])) {
          entry.admission = "refused"
          cleanup.error ??= `Process identity changed PID ${entry.process.pid}`
          continue
        }
        if (current.forked) continue
        entry.process = identity(current)
        entry.awaitingExec = false
        entry.admission = browser && entry.origin.via === "subreaper" ? "pending" : "allowed"
        if (entry.origin.via === "cli" && (current.device !== cliInfo.dev || current.inode !== cliInfo.ino)) {
          entry.admission = "refused"; cleanup.error ??= `CLI executable identity differs PID ${current.pid}`
        }
      }
      // A known native role or ancestry cannot be forgotten after adoption.
      entry.ordinary &&= (!current || ordinary(current)) &&
        (!entry.origin.parent || ledger.get(entry.origin.parent)?.ordinary === true)
      if (entry.exec && !entry.ordinary) cleanup.error ??= `Process identity changed PID ${entry.process.pid}`
      if (current && !sameIdentity(current, entry.process)) {
        if (observeExec(entry, current)) continue
        entry.admission = "refused"
        cleanup.error ??= `Process identity changed PID ${entry.process.pid}`
      }
    }
    const directories = profile ? await runtimeDirectories(profile) : []
    // Validation deletes its temporary directory after closing the browser.
    // Keep observed paths as birth-bound evidence after that product cleanup.
    cleanup.runtimeDirectories = [...new Set([...cleanup.runtimeDirectories,
      ...directories.filter((directory) => !oldDirectories.has(directory))])]
    // Only a fresh live parent chain or kernel adoption proves provenance.
    // Group/session numbers are evidence, never a second admission algorithm.
    for (let pass = 0; pass < live.length; pass++) {
      const added = live.filter((entry) => !existing.has(key(entry)) && !ledger.get(key(entry))?.origin &&
        // bwrap publishes child-pid before setsid/mount/exec completes. Admit
        // the namespace reaper only after --new-session has settled, and the
        // CLI after exec, preserving immutable identities once admitted.
        (!input.sandbox || !(isWrapper(entry) && (entry.pid === namespacePid
          ? entry.group !== entry.pid || entry.session !== entry.pid
          : live.some((parent) => parent.pid === entry.parent && isWrapper(parent)) &&
            (namespacePid === null || cleanup.launcher!.cli_pid === null)))) &&
        live.some((parent) => parent.pid === entry.parent && ledger.get(key(parent))?.origin &&
          (sameIdentity(parent, ledger.get(key(parent))!.process) || ledger.get(key(parent))!.exec &&
            sameIdentity(parent, ledger.get(key(parent))!.exec!.process) && ordinary(parent)) && (parent.pid !== root?.pid || reaperReady)))
      if (!added.length) break
      added.forEach((entry) => {
        const parent = live.find((candidate) => candidate.pid === entry.parent && ledger.get(key(candidate))?.origin)!
        const via = input.sandbox
          ? entry.parent === namespacePid && entry.device === cliInfo.dev && entry.inode === cliInfo.ino &&
            (cleanup.launcher!.cli_pid === null || cleanup.launcher!.cli_pid === entry.pid) ? "cli"
            : parent.pid === namespacePid || parent.pid === root?.pid && entry.pid !== cliPid ? "subreaper" : "parent"
          : entry.pid === cliPid && parent.pid === root?.pid ? "cli" : parent.pid === root?.pid ? "subreaper" : "parent"
        track(entry, via, parent)
        if (input.sandbox && isWrapper(entry) && (entry.pid === cliPid || entry.pid === namespacePid))
          ledger.get(key(entry))!.admission = "allowed"
        if (input.sandbox && via === "cli") cleanup.launcher!.cli_pid = entry.pid
        if (input.sandbox && entry.pid === cliPid && parent.pid === root?.pid &&
          (entry.device !== wrapper!.dev || entry.inode !== wrapper!.ino)) {
          ledger.get(key(entry))!.admission = "refused"; cleanup.error ??= `Sandbox executable identity differs PID ${entry.pid}`
        }
        if (via === "cli" && !ledger.get(key(entry))!.awaitingExec && (entry.device !== cliInfo.dev || entry.inode !== cliInfo.ino)) {
          ledger.get(key(entry))!.admission = "refused"; cleanup.error ??= `CLI executable identity differs PID ${entry.pid}`
        }
      })
    }
    const cli = live.find((entry) => (input.sandbox
      ? entry.parent === namespacePid && entry.device === cliInfo.dev && entry.inode === cliInfo.ino &&
        (cleanup.launcher!.cli_pid === null || cleanup.launcher!.cli_pid === entry.pid)
      : entry.pid === cliPid && entry.parent === root?.pid) && ledger.has(key(entry)))
    if (cli && cli.device === cliInfo.dev && cli.inode === cliInfo.ino && ledger.get(key(cli))!.origin!.via !== "cli") {
      if (input.sandbox) cleanup.launcher!.cli_pid = cli.pid
      ledger.get(key(cli))!.origin!.via = "cli"
      if (ledger.get(key(cli))!.admission === "pending" && !ledger.get(key(cli))!.awaitingExec) ledger.get(key(cli))!.admission = "allowed"
    }
    // The private receipt may arrive after the first ancestry observation.
    // Only the two identified wrapper processes can leave pending this way.
    if (input.sandbox) for (const entry of ledger.values()) {
      if (entry.origin && entry.admission === "pending" && isWrapper(entry.process) &&
        [cliPid, namespacePid].includes(entry.process.pid) && live.some((current) => sameIdentity(current, entry.process)))
        entry.admission = "allowed"
    }
    if (profile && root && live.some((entry) => key(entry) === key(root))) {
      const writer = await writerIdentity(profile).catch(error => {
        if (!(error instanceof WriterUnavailable)) throw error
        // The process tree still has to drain; stale-writer removal belongs to the profile owner.
        cleanup.writerRefusal ??= error.refusal
        return null
      })
      if (writer && !cleanup.writer) cleanup.writer = writer
      if (writer && cleanup.writer && JSON.stringify(writer) !== JSON.stringify(cleanup.writer)) cleanup.error ??= "Writer identity changed"
    }
    if (browser) {
      // Chromium rewrites argv into one space-separated process title. Read
      // its explicit flags in both observed forms; keep the same identity gates.
      const dataDir = (entry: ProcessView) => entry.args.find((arg) => arg.startsWith("--user-data-dir="))?.slice(16) ??
        (entry.args.length === 1 ? entry.args[0]?.match(/(?:^|\s)--user-data-dir=(.*?)(?=\s--|$)/)?.[1] : undefined)
      const browserAncestor = (entry: ProcessEntry, requireBinding = true) => {
        let parent = entry.origin?.parent
        const visited = new Set<string>()
        while (parent && !visited.has(parent)) {
          const candidate = ledger.get(parent)
          if (candidate?.binding || !requireBinding && candidate &&
            (candidate.process.device === browser.device && candidate.process.inode === browser.inode || inside(candidate.process.executable, browser.directory) ||
              cliPid !== undefined && candidate.origin?.via === "subreaper" && candidate.process.pid !== cliPid)) return true
          visited.add(parent); parent = candidate?.origin?.parent
        }
        return false
      }
      // An adopted process with a lost chain may be a browser helper outside the
      // bundle. Adoption cannot bypass executable admission, including its children.
      const native = (await Promise.all(live.filter((entry) => !peerIds.has(key(entry)) && !isWrapper(entry) && (entry.device === browser.device && entry.inode === browser.inode ||
        inside(entry.executable, browser.directory) || ledger.has(key(entry)) &&
          (browserAncestor(ledger.get(key(entry))!, false) || cliPid !== undefined && entry.pid !== cliPid && ledger.get(key(entry))!.origin?.via === "subreaper")))
        .map(async entry => ledger.get(key(entry))?.origin || root && await hasOwnedAncestry(entry.pid, [root]) ? entry : undefined)))
        .filter(entry => entry !== undefined)
      // Establish exact root bindings first. Helpers cannot supply a missing
      // root proof, even when the kernel has adopted them to our launcher.
      for (const current of native) {
        if (existing.has(key(current))) continue
        const entry = ledger.get(key(current)) ?? { process: identity(current), admission: "pending" as const }
        ledger.set(key(current), entry)
        if (entry.awaitingExec) continue
        if (!sameIdentity(current, entry.process)) {
          entry.admission = "refused"; cleanup.error ??= `Process identity changed PID ${current.pid}`
          continue
        }
        const data = dataDir(current)
        const runtime = cleanup.runtimeDirectories.find((directory) => data === path.join(directory, "browser-profile"))
        const mainExecutable = current.device === browser.device && current.inode === browser.inode
        const type = current.args.find((arg) => arg.startsWith("--type="))?.slice(7) ??
          (current.args.length === 1 ? current.args[0]?.match(/(?:^|\s)--type=(\S+)/)?.[1] : undefined)
        const knownType = type && ["zygote", "gpu-process", "utility", "renderer", "broker", ...(browser.fake ? ["parent", "helper"] : [])].includes(type)
        const knownExecutable = browser.helpers.some((helper) => current.device === helper.device && current.inode === helper.inode)
        if (!entry.origin) {
          entry.admission = "pending"
          continue
        }
        if (entry.admission === "refused") continue
        if (entry.binding && data && data !== path.join(entry.binding.runtimeDirectory, "browser-profile") || data && (!runtime || !mainExecutable) || mainExecutable && type && !knownType || !mainExecutable && !knownExecutable) {
          entry.admission = "refused"
          cleanup.bindingRefusals ??= []
          cleanup.bindingRefusals.push({ process: identity(current), has_data_dir: Boolean(data), data_inside_profile: Boolean(data && inside(data, profile!)),
            new_runtime_match: Boolean(runtime), executable_match: mainExecutable, ancestry_match: browserAncestor(entry) })
          cleanup.error ??= `Browser binding differs PID ${current.pid}`
          continue
        }
        if (mainExecutable && !type && runtime) {
          entry.binding ??= { runtimeDirectory: runtime, observed_at: new Date().toISOString() }
          entry.admission = "allowed"
          continue
        }
        entry.helper ||= Boolean(knownExecutable || knownType || mainExecutable && browserAncestor(entry))
        entry.admission = entry.binding || entry.helper && [...ledger.values()].some((candidate) => candidate.binding && candidate.origin)
          ? "allowed" : "pending"
      }
      // Binding may appear later than a helper in the same snapshot.
      for (const entry of ledger.values()) {
        if (entry.origin && entry.admission === "pending" && entry.helper &&
          [...ledger.values()].some((candidate) => candidate.binding && candidate.origin)) entry.admission = "allowed"
      }
    }
    const owned = [...ledger.values()].filter((entry) => entry.origin)
    cleanup.processes = owned.map((entry) => entry.process)
    cleanup.unknownProcesses = [...ledger.values()].filter((entry) => entry.admission !== "allowed" &&
      !(judgeDrained && entry.exec && !live.some(current => current.pid === entry.process.pid))).map((entry) => entry.process)
    if (owned.some(entry => entry.exec)) cleanup.executableTransitions = owned.filter(entry => entry.exec).map(entry => ({ original: entry.process,
      current: entry.exec!.process, observed_at: entry.exec!.observed_at }))
    cleanup.browserBindings = owned.filter((entry) => entry.binding).map((entry) => ({ process: entry.process, ...entry.binding! }))
    cleanup.admissions = [...ledger.values()].map((entry) => ({ pid: entry.process.pid, starttime: entry.process.starttime, status: entry.admission }))
    cleanup.origins = owned.map((entry) => {
      const parent = ledger.get(entry.origin!.parent ?? "")?.process
      return { pid: entry.process.pid, starttime: entry.process.starttime, via: entry.origin!.via,
        parent_pid: parent?.pid ?? null, parent_starttime: parent?.starttime ?? null, observed_at: entry.origin!.observed_at }
    })
    lastOwn = live.filter((entry) => ledger.get(key(entry))?.origin).map(identity)
    return lastOwn
  }
  // Trusted fixtures intentionally make their own /proc unreadable. The private
  // live subreaper receipt retains the boundary until strict shutdown scans.
  let unitActive = input.observationMode === "unit_after_exit"
  let lastObservation: number | undefined
  const checkedScan = (scheduledAt = performance.now()) => {
    let confirmed = false
    scanning = scanning.then(async () => {
      const started = Date.now()
      cleanup.observations ??= { count: 0, max_duration_ms: 0, max_start_delay_ms: 0, max_gap_ms: 0 }
      try {
        await readReceipt()
        if (!unitActive) {
          const actual = performance.now()
          cleanup.observations.max_start_delay_ms = Math.max(cleanup.observations.max_start_delay_ms ?? 0, actual - scheduledAt)
          cleanup.observations.max_gap_ms = Math.max(cleanup.observations.max_gap_ms ?? 0, lastObservation === undefined ? 0 : actual - lastObservation)
          lastObservation = actual
          await scan()
        }
        confirmed = true
      }
      finally {
        cleanup.observations.count++
        cleanup.observations.max_duration_ms = Math.max(cleanup.observations.max_duration_ms, Date.now() - started)
      }
    }).catch((error) => {
      cleanup.peerProcesses = []
      cleanup.error ??= message(error)
      if (error instanceof WriterUnavailable) cleanup.writerRefusal ??= error.refusal
    })
    return scanning.then(() => confirmed)
  }
  await checkedScan()
  // Browser launch argv can be replaced within tens of milliseconds. Sample
  // the admission window faster; do not enqueue stale scans when /proc is slow.
  let pollPending = false, nextPoll = 0
  const poll = setInterval(() => {
    if (stopped || pollPending || performance.now() < nextPoll) return
    pollPending = true
    const started = performance.now()
    void checkedScan(nextPoll || started).finally(() => {
      const fast = ![...ledger.values()].some((entry) => entry.origin?.via === "cli") ||
        browser && (!cleanup.browserBindings?.length || cleanup.runtimeDirectories.some((directory) =>
          !cleanup.browserBindings?.some((binding) => binding.runtimeDirectory === directory)) || cleanup.unknownProcesses?.length)
      const interval = fast ? 10 : 100
      cleanup.polling ??= []
      if (cleanup.polling.at(-1)?.interval_ms !== interval)
        cleanup.polling.push({ interval_ms: interval, observed_at: new Date().toISOString() })
      nextPoll = started + interval
      pollPending = false
    })
  }, 10)
  let sandboxTerminated = false
  const signalOwned = async (signal: NodeJS.Signals, wrappers = false) => {
    // A fresh full pass before each syscall checks membership as well as birth.
    // Newly admitted descendants are handled by the next shutdown pass.
    if (!await checkedScan()) return
    const candidates = [...ledger.keys()]
    for (const candidate of candidates) {
      if (Date.now() >= deadline) { cleanup.error ??= "Process cleanup deadline exceeded"; return }
      if (!await checkedScan()) return
      const tracked = ledger.get(candidate)
      if (!tracked) continue
      const saved = tracked.process
      if (tracked.admission !== "allowed" || !tracked.origin || root && key(saved) === key(root)) continue
      // bwrap does not forward signals. Killing either reaper first bypasses
      // the CLI's package cleanup through --die-with-parent.
      if (isWrapper(saved) !== wrappers) continue
      try {
        // Individual signals avoid signaling a recycled PGID or an unknown member.
        const signaled = await signalProcess(saved, signal)
        if (wrappers && saved.pid === cliPid && signaled) sandboxTerminated = true
      } catch (error) {
        if (gone(error)) continue
        // A refused syscall may have raced an ordinary exec after the scan.
        // Only a fresh complete read can classify it; the signal guard stays strict.
        if (message(error) === `Process identity changed PID ${saved.pid}`) {
          const current = await processView(saved.pid).catch(failure => { cleanup.error ??= message(failure); return undefined })
          if (current && observeExec(tracked, current)) continue
        }
        tracked.admission = "refused"; cleanup.error ??= message(error)
      }
    }
  }
  let budgetEnded: () => void = () => {}
  const budget = new Promise<void>((resolve) => { budgetEnded = resolve })
  const timer = input.timeoutMs === null ? undefined : setTimeout(() => { timedOut = true; budgetEnded() }, input.timeoutMs)
  const abort = () => { interrupted = true; budgetEnded() }
  input.signal?.addEventListener("abort", abort, { once: true })
  if (input.signal?.aborted) abort()
  await Promise.race([exited, budget])
  unitActive = false
  clearTimeout(timer)
  input.signal?.removeEventListener("abort", abort)
  // Slot CLI owns up to 90s of Host teardown before external escalation.
  const interruptGraceMs = input.owner?.kind === "slot" ? 90_000 : 30_000
  const deadline = Date.now() + interruptGraceMs + 30_000
  if (timedOut || interrupted) {
    await signalOwned("SIGINT")
    const grace = Promise.withResolvers<void>()
    const graceTimer = setTimeout(grace.resolve, interruptGraceMs)
    try { await Promise.race([exited, grace.promise]) }
    finally { clearTimeout(graceTimer) }
  }
  await signalOwned("SIGTERM")
  const remaining = async (wrappers = false) => {
    // A failed pass is not an empty proof. Refuse the transition without
    // waiting on a stale snapshot or signaling identities we cannot inspect.
    if (!await checkedScan()) return []
    return lastOwn.filter((entry) => (!root || key(entry) !== key(root)) &&
      (judgeScope || ledger.get(key(entry))?.admission === "allowed") && isWrapper(entry) === wrappers)
  }
  const soft = Math.min(deadline, Date.now() + 5_000)
  while ((await remaining()).length && Date.now() < soft) await Bun.sleep(100)
  if ((await remaining()).length) await signalOwned("SIGKILL")
  while ((await remaining()).length && Date.now() < deadline) await Bun.sleep(100)
  if ((await remaining()).length) cleanup.error ??= "Owned processes did not terminate"
  if (wrapper) {
    await signalOwned("SIGTERM", true)
    const wrapperDeadline = Math.min(deadline, Date.now() + 5_000)
    while ((await remaining(true)).length && Date.now() < wrapperDeadline) await Bun.sleep(100)
    if ((await remaining(true)).length) await signalOwned("SIGKILL", true)
    while ((await remaining(true)).length && Date.now() < deadline) await Bun.sleep(100)
    if ((await remaining(true)).length) cleanup.error ??= "Sandbox processes did not terminate"
  }
  await checkedScan()
  const launcherDeadline = Math.min(deadline, Date.now() + 5_000)
  // The child can be gone while the subreaper is still publishing its exit
  // receipt. Admit that receipt against the live launcher before terminating it.
  while (cliExitCode === undefined && proc.exitCode === null && proc.signalCode === null && Date.now() < launcherDeadline) {
    await checkedScan()
    if (cliExitCode === undefined) await Bun.sleep(10)
  }
  if (judgeScope) {
    cleanup.pre_shutdown_verification = []
    while (Date.now() < deadline) {
      if (!await checkedScan()) break
      const controller = root ? await processView(root.pid).catch(error => { cleanup.error ??= message(error); return undefined }) : undefined
      if (!root || !controller || !sameIdentity(controller, root)) {
        cleanup.error ??= "Judge controller identity unavailable during drain"
        break
      }
      const remaining = lastOwn.filter(entry => key(entry) !== key(root)).length
      const blockers = [...ledger.values()].some(entry => entry.admission !== "allowed" && !entry.exec)
      if (remaining || blockers) cleanup.pre_shutdown_verification = []
      else {
        cleanup.pre_shutdown_verification.push({ observed_at: new Date().toISOString(), owned_remaining: remaining })
        if (cleanup.pre_shutdown_verification.length === 2) { judgeDrained = true; break }
      }
      await Bun.sleep(100)
    }
    if (!judgeDrained) cleanup.error ??= "Judge process drain unconfirmed"
  }
  if (root) await signalProcess(identity(root), "SIGTERM").catch((error) => { cleanup.error ??= message(error) })
  while (proc.exitCode === null && proc.signalCode === null && Date.now() < launcherDeadline) await Bun.sleep(100)
  if (root && proc.exitCode === null && proc.signalCode === null) {
    await checkedScan()
    await signalProcess(identity(root), "SIGKILL").catch((error) => { cleanup.error ??= message(error) })
  }
  stopped = true
  clearInterval(poll)
  await scanning
  cleanup.verification = []
  for (const pass of [0, 1]) {
    if (pass) await Bun.sleep(100)
    await checkedScan()
    cleanup.verification.push({ observed_at: new Date().toISOString(), owned_remaining: lastOwn.length })
    if (lastOwn.length) cleanup.error ??= "Owned process remains at final verification"
  }
  if (cleanup.unknownProcesses?.length) cleanup.error ??= `Unexplained browser/helper PID ${cleanup.unknownProcesses[0]!.pid}`
  if (!cleanup.error) cleanup.status = "confirmed"
  if (cleanup.status !== "confirmed") cleanup.status = "failed"
  await Promise.race([streams, Bun.sleep(1000).then(() => {
    if (!proc.stdout!.readableEnded || !proc.stderr!.readableEnded) {
      cleanup.capture_complete = false
      proc.stdout!.destroy(); proc.stderr!.destroy()
    }
  })])
  for (const [index, redact] of redactors.entries()) {
    const tail = redact(Buffer.alloc(0), true)
    writing = writing.then(async () => { if (tail.length) await files[index]!.write(tail) }).catch(() => {
      cleanup.capture_complete = false; cleanup.error ??= "Output capture write failed"
    })
  }
  await writing
  const transportDeadline = Promise.withResolvers<void>()
  const transportTimer = setTimeout(() => {
    cleanup.capture_complete = false; cleanup.error ??= "Output transport deadline exceeded"
    transportAbort.abort(); transportDeadline.resolve()
  }, 1_000)
  await Promise.race([Promise.all(transport), transportDeadline.promise])
  clearTimeout(transportTimer)
  for (const file of files) {
    await file.sync().catch(() => { cleanup.error ??= "Output capture sync failed"; cleanup.capture_complete = false })
    await file.close().catch(() => { cleanup.error ??= "Output capture close failed"; cleanup.capture_complete = false })
  }
  if (cleanup.error) cleanup.status = "failed"
  const result = { stdout: Buffer.concat(stdout).toString("utf8"), stderr: Buffer.concat(stderr).toString("utf8"),
    exitCode: cliExitCode ?? proc.exitCode ?? -1, timedOut, interrupted, startedAt, durationMs: Date.now() - startedAt,
    processCleanup: cleanup,
    sandboxError: input.sandbox ? sandboxError ?? (!sandboxStarted ||
      (sandboxExitCode === null || sandboxExitCode !== cliExitCode) &&
      !(sandboxTerminated && (timedOut || interrupted) && cliExitCode !== undefined && cliExitCode >= 128)
      ? "SANDBOX_EXECUTION_FAILED" : null) : null }
  if (input.outDir) {
    await open(path.join(input.outDir, "process-cleanup.json"), "w", 0o600).then(async file => {
      try { await file.writeFile(JSON.stringify(cleanup, null, 2)); await file.sync() }
      finally { await file.close() }
    }).catch(() => {
      cleanup.status = "failed"; cleanup.error ??= "Process evidence persistence failed"
    })
  }
  await rm(path.join(capsule, "command.json"), { force: true }).catch(() => {
    cleanup.status = "failed"; cleanup.error ??= "Private command transport release failed"
  })
  if (cleanup.status === "confirmed") await rm(capsule, { recursive: true, force: true }).catch(() => {
    cleanup.status = "failed"; cleanup.error ??= "Launcher transport release failed"
  })
  if (marker && cleanup.status === "confirmed") await rm(marker, { force: true }).catch(() => {
    cleanup.status = "failed"; cleanup.error ??= "Process registration release failed"
  })
  if (root && cleanup.status === "confirmed") liveSupervisors.delete(key(root))
  return result
}

/** Current closure of a native nondelegated preparation unit; no continuous trace is invented. */
export async function observeTerminalPreparationUnit(binding: UnitBinding, owner: UnitBinding["producer"] & { bootId: string }) {
  if (!binding || !owner || binding.producer.pid !== owner.pid || binding.producer.starttime !== owner.starttime ||
    binding.producer.uid !== owner.uid || owner.uid !== process.getuid?.() || !Number.isSafeInteger(owner.pid) || owner.pid < 1 ||
    !/^\d+$/.test(owner.starttime) || !/^[a-f0-9]{32}$/.test(binding.invocation) || binding.bootId !== owner.bootId ||
    binding.bootId !== (await readFile("/proc/sys/kernel/random/boot_id", "utf8")).trim() ||
    !path.posix.isAbsolute(binding.cgroup) || path.posix.normalize(binding.cgroup) !== binding.cgroup ||
    path.posix.basename(binding.cgroup) !== binding.unit || await realpath("/sys/fs/cgroup") !== "/sys/fs/cgroup")
    throw Error("TERMINAL_PREPARATION_BINDING")
  const passes: { observedAt: string; inspected: number; cgroupRemaining: number; producerRemaining: number }[] = []
  for (let pass = 0; pass < 2; pass++) {
    const unit = await unitProperties(binding)
    if (unit.Id !== binding.unit || unit.InvocationID !== binding.invocation || unit.Delegate !== "no" ||
      unit.MainPID !== "0" || unit.ControlGroup !== "" || !["inactive", "failed"].includes(unit.ActiveState ?? ""))
      throw Error("TERMINAL_PREPARATION_UNIT_BUSY")
    if (await lstat(path.join("/sys/fs/cgroup", binding.cgroup)).catch(error => { if (gone(error)) return; throw error }))
      throw Error("TERMINAL_PREPARATION_CGROUP_BUSY")
    let inspected = 0
    for (const pid of (await readdir("/proc")).filter(name => /^\d+$/.test(name))) {
      const groups = await readFile(`/proc/${pid}/cgroup`, "utf8").catch(error => { if (gone(error)) return null; throw error })
      if (groups === null) continue
      if (!groups.trim() || groups.trim().split("\n").some(row => !/^\d+:[^:]*:\//.test(row))) throw Error("TERMINAL_PREPARATION_SCAN_INCOMPLETE")
      inspected++
      if (groups.trim().split("\n").some(row => {
        const group = row.split(":").slice(2).join(":")
        return group === binding.cgroup || group.startsWith(binding.cgroup + "/")
      })) throw Error("TERMINAL_PREPARATION_CGROUP_BUSY")
    }
    const raw = await readFile(`/proc/${owner.pid}/stat`, "utf8").catch(error => { if (gone(error)) return null; throw error })
    if (raw !== null) {
      const starttime = raw.slice(raw.lastIndexOf(")") + 2).split(" ")[19]
      if (!starttime || !/^\d+$/.test(starttime) || starttime === owner.starttime) throw Error("TERMINAL_PREPARATION_PRODUCER_BUSY")
    }
    passes.push({ observedAt: new Date().toISOString(), inspected, cgroupRemaining: 0, producerRemaining: 0 })
    if (!pass) await Bun.sleep(150)
  }
  return passes
}
