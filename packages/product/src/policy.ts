export * as MachinePolicy from "./policy.js"

import { execFile } from "node:child_process"
import { constants, type Stats } from "node:fs"
import { lstat, open, realpath, stat } from "node:fs/promises"
import path from "node:path"
import { promisify } from "node:util"
import type { PolicyIssue } from "./policy-issues.js"
import { parseUpdateFeed, type UpdateChannel } from "./update-policy.js"

// The administrator's file (plan of the closed contour, section 3): one for the service, Desktop, the CLI and updates.
// `network` is the lock: with it the employee cannot change the mode or the addresses. The old value "device" stays
// valid and means the closed contour without addresses. A file nobody can trust or read closes the network (В-33).
export type Fields = {
  readonly network?: "online" | "closed" | "device"
  /** Loginom of the company: the app connects to it by itself, the employee only signs in. */
  readonly loginom?: string
  readonly models?: readonly ModelServer[]
  /** More origins: scheme, host and port. The servers of `loginom` and `models` need no entry here. */
  readonly allowed?: readonly string[]
  readonly updates?: "on" | "off"
  readonly channel?: UpdateChannel
  readonly feedUrl?: string
}
/** A model server of the company. Keys never lie here: every user of the computer can read the file. */
export type ModelServer = { readonly address: string; readonly ids: readonly string[] }
export type Issue = PolicyIssue
export type Result =
  | { readonly state: "absent"; readonly file: string }
  | { readonly state: "present"; readonly file: string; readonly fields: Fields }
  | { readonly state: "invalid"; readonly file: string; readonly issue: Issue }

export class PolicyError extends Error {
  constructor(readonly issue: Issue) {
    super("LOGINOM_POLICY_INVALID")
  }
}

export function filePath(platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env) {
  if (platform === "win32")
    return path.win32.join(env.ProgramData || "C:\\ProgramData", "Loginom AI Agent", "policy.json")
  if (platform === "darwin") return "/Library/Application Support/Loginom AI Agent/policy.json"
  return "/etc/loginom-ai-agent/policy.json"
}

// The URL parser lets a mask, quotes and shell characters through.
const hostname = /^(?:[a-z0-9_-]+(?:\.[a-z0-9_-]+)*|\[[0-9a-f:.]+\])$/

/** The address of a server the app connects to, with its path; credentials, a query or a mask make it unusable. */
export function serverAddress(value: unknown) {
  // `{env:…}` and `{file:…}` have a meaning in the settings of a provider.
  if (typeof value !== "string" || value.length > 2_048 || /[{}]/.test(value)) return undefined
  const url = URL.parse(value)
  if (!url || (url.protocol !== "http:" && url.protocol !== "https:")) return undefined
  if (url.username || url.password || url.search || url.hash || !hostname.test(url.hostname)) return undefined
  return url
}

/** The origin of an address an administrator or a settings form may allow; a path is not one. */
export function originOf(value: unknown) {
  const url = serverAddress(value)
  return url?.pathname === "/" ? url.origin : undefined
}

/** Every origin the fields open, each once. */
export function origins(fields: Fields) {
  const servers = [fields.loginom, ...(fields.models ?? []).map((model) => model.address)]
  return [...new Set([...servers.flatMap((address) => serverAddress(address)?.origin ?? []), ...(fields.allowed ?? [])])]
}

const known = new Set(["network", "loginom", "models", "allowed", "updates", "channel", "feedUrl"])

export function parse(text: string): Fields {
  const value = json(text)
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new PolicyError("document")
  const input: Record<string, unknown> = { ...value }
  if (Object.keys(input).some((key) => !known.has(key))) throw new PolicyError("unknown")
  const { network, updates, channel, feedUrl } = input
  if (network !== undefined && network !== "online" && network !== "closed" && network !== "device")
    throw new PolicyError("network")
  if (updates !== undefined && updates !== "on" && updates !== "off") throw new PolicyError("updates")
  if (channel !== undefined && channel !== "stable" && channel !== "unstable") throw new PolicyError("channel")
  if (feedUrl !== undefined && !validFeed(feedUrl)) throw new PolicyError("feedUrl")
  const allowed = addresses(input.allowed)
  // Addresses without a mode would look like a contour that is not there.
  if (allowed && network === undefined) throw new PolicyError("network")
  if ((input.loginom !== undefined || input.models !== undefined) && network !== "closed")
    throw new PolicyError("network")
  const loginom = serverAddress(input.loginom)?.href
  if (input.loginom !== undefined && !loginom) throw new PolicyError("loginom")
  const models = modelServers(input.models)
  return {
    ...(network && { network }),
    ...(loginom && { loginom }),
    ...(models && { models }),
    ...(allowed && { allowed }),
    ...(updates && { updates }),
    ...(channel && { channel }),
    ...(feedUrl && { feedUrl }),
  }
}

function json(text: string): unknown {
  try {
    // Notepad and PowerShell 5 save UTF-8 with a byte order mark.
    return JSON.parse(text.replace(/^\uFEFF/, ""))
  } catch {
    throw new PolicyError("syntax")
  }
}

function validFeed(value: unknown): value is string {
  if (typeof value !== "string" || !value.trim()) return false
  try {
    return !!parseUpdateFeed(value)
  } catch {
    return false
  }
}

function addresses(value: unknown) {
  if (value === undefined) return undefined
  if (!Array.isArray(value)) throw new PolicyError("allowed")
  const origins = value.map(originOf).filter((origin) => origin !== undefined)
  if (origins.length !== value.length) throw new PolicyError("allowed")
  return [...new Set(origins)]
}

const modelID = (value: unknown): value is string =>
  typeof value === "string" && !!value.trim() && value.length <= 256 && !/[\x00-\x1f\x7f#{}]/.test(value)

function modelServers(value: unknown): readonly ModelServer[] | undefined {
  if (value === undefined) return undefined
  if (!Array.isArray(value)) throw new PolicyError("models")
  return value.map((entry: unknown) => {
    const fields: Record<string, unknown> = typeof entry === "object" && entry !== null ? { ...entry } : {}
    const { address, ids, ...rest } = fields
    const url = serverAddress(address)
    if (!url || !Array.isArray(ids) || !ids.length || !ids.every(modelID) || Object.keys(rest).length)
      throw new PolicyError("models")
    return { address: url.href.replace(/\/+$/, ""), ids: [...new Set(ids)] }
  })
}

export type ReadOptions = {
  readonly file?: string
  readonly signal?: AbortSignal
  /** Whether only an administrator can change the file; tests own their files. */
  readonly trusted?: (file: string, signal?: AbortSignal) => Promise<boolean>
}

export async function read(options: ReadOptions = {}): Promise<Result> {
  const file = options.file ?? (process.platform === "win32" ? await windowsFile() : filePath())
  const before = await signature(file).catch((error: unknown) => (missing(error) ? undefined : "unreadable"))
  if (before === undefined) return { state: "absent", file }
  try {
    // The file is there. A check that cannot run, even because its program is missing, says nothing good about it.
    const trusted = await (options.trusted ?? administratorFile)(file, options.signal).catch(() => undefined)
    options.signal?.throwIfAborted()
    if (!trusted) return { state: "invalid", file, issue: trusted === false ? "permissions" : "unchecked" }
    // O_NOFOLLOW does not exist on Windows, where the access check rejects reparse points.
    const handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
    try {
      if (!(await handle.stat()).isFile()) return { state: "invalid", file, issue: "unreadable" }
      return { state: "present", file, fields: parse(await handle.readFile("utf8")) }
    } finally {
      await handle.close()
    }
  } catch (error) {
    options.signal?.throwIfAborted()
    if (error instanceof PolicyError) return { state: "invalid", file, issue: error.issue }
    if (missing(error)) return { state: "absent", file }
    return { state: "invalid", file, issue: "unreadable" }
  }
}

function missing(error: unknown) {
  return error instanceof Error && "code" in error && (error.code === "ENOENT" || error.code === "ENOTDIR")
}

type WindowsSystem = { readonly folder: string; readonly programData?: string }
let windowsSystem: Promise<WindowsSystem> | undefined

// An employee can start the app with another %ProgramData% or %SystemRoot%, so neither says where the file is. The
// kernel's own link names the system folder and the registry names ProgramData, once for a process. Where the registry
// tool is forbidden, a file at the usual place still counts.
async function windowsFile() {
  const system = await (windowsSystem ??= readWindowsSystem())
  if (system.programData) return filePath("win32", { ProgramData: system.programData })
  const usual = filePath("win32", { ProgramData: path.win32.join(path.win32.parse(system.folder).root, "ProgramData") })
  return (await stat(usual).then(
    () => true,
    (error: unknown) => !missing(error),
  ))
    ? usual
    : filePath()
}

async function readWindowsSystem(): Promise<WindowsSystem> {
  const linked = await realpath("\\\\?\\GLOBALROOT\\SystemRoot").catch(() => "")
  const folder = /^[a-z]:\\/i.test(linked) ? linked : process.env.SystemRoot || "C:\\Windows"
  const key = "HKLM\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\ProfileList"
  const query = run(path.win32.join(folder, "System32\\reg.exe"), ["query", key, "/v", "ProgramData"], {
    windowsHide: true,
    timeout: 5_000,
  })
  return query.then(
    ({ stdout }) => ({ folder, programData: registryProgramData(stdout, folder.slice(0, 2)) }),
    () => ({ folder }),
  )
}

/** ProgramData from the answer of `reg query`; `undefined` when it does not name a folder on a drive. */
export function registryProgramData(output: string, drive: string) {
  const value = /^\s+ProgramData\s+REG_(?:EXPAND_)?SZ\s+(\S.*?)\s*$/m.exec(output)?.[1]
  const folder = value?.replace(/^%SystemDrive%/i, () => drive)
  return folder && /^[a-z]:\\[^%]+$/i.test(folder) ? folder : undefined
}

async function signature(file: string) {
  const entries = await Promise.all([lstat(file), lstat(path.dirname(file))])
  return entries.map((entry: Stats) => [entry.ino, entry.size, entry.mtimeMs, entry.ctimeMs].join(":")).join("|")
}

/**
 * Asks `check` once for one state of the file. PowerShell takes most of a second, and the snapshot is read before every
 * request. A change of the file, of its folder or of their access rights changes the signature. A check that could not
 * run, for example where the computer's policy forbids PowerShell, is repeated after `retry`, not at every request.
 */
export function remember(check: (file: string) => Promise<boolean>, retry = 60_000) {
  let last: { key: string; answer: Promise<boolean>; until: number } | undefined
  return async (file: string, signal?: AbortSignal) => {
    const key = `${file}|${await signature(file)}`
    if (last?.key !== key || last.until < Date.now()) {
      const asked = { key, answer: check(file), until: Infinity }
      asked.answer.catch(() => (asked.until = Date.now() + retry))
      last = asked
    }
    // The answer is everybody's: a caller that gives up stops waiting, not the check.
    if (!signal) return last.answer
    signal.throwIfAborted()
    const stopped = Promise.withResolvers<never>()
    const stop = () => stopped.reject(signal.reason)
    signal.addEventListener("abort", stop, { once: true })
    return Promise.race([last.answer, stopped.promise]).finally(() => signal.removeEventListener("abort", stop))
  }
}

const administratorFile =
  process.platform === "win32" ? remember(windowsAdministratorOnly) : (file: string) => administratorOnly(file)

/** The file and every folder above it, up to `top`, belong to `owner` and nobody else can write to them. */
export async function administratorOnly(file: string, owner = 0, top = path.parse(file).root) {
  const entries = [file]
  while (entries.at(-1) !== top && path.dirname(entries.at(-1)!) !== entries.at(-1))
    entries.push(path.dirname(entries.at(-1)!))
  const found = await Promise.all(entries.map((entry) => lstat(entry)))
  return found.every(
    (entry, index) => (index ? entry.isDirectory() : entry.isFile()) && entry.uid === owner && !(entry.mode & 0o022),
  )
}

const run = promisify(execFile)

async function windowsAdministratorOnly(file: string) {
  const { folder: system } = await (windowsSystem ??= readWindowsSystem())
  const { stdout } = await run(
    path.win32.join(system, "System32/WindowsPowerShell/v1.0/powershell.exe"),
    [
      "-NoLogo",
      "-NoProfile",
      "-NonInteractive",
      "-EncodedCommand",
      Buffer.from(windowsAccessScript, "utf16le").toString("base64"),
    ],
    {
      env: { SystemRoot: system, LOGINOM_POLICY_FILE: file },
      windowsHide: true,
      timeout: 30_000,
      maxBuffer: 8_192,
      encoding: "utf8",
    },
  )
  return stdout.trim() === "protected"
}

/** Who may own and change the file, for this check and for the script that writes it. PowerShell 5.1. */
export const windowsProtection = `
$env:PSModulePath = [IO.Path]::Combine($PSHOME, 'Modules')
$administrators = @('S-1-5-18', 'S-1-5-32-544', 'S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464')
$sid = [Security.Principal.SecurityIdentifier]

function Test-Protection($entry, $rights) {
  if (($entry.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { return $false }
  $security = Get-Acl -LiteralPath $entry.FullName
  if ($security.GetOwner($sid).Value -notin $administrators) { return $false }
  $raw = [Security.AccessControl.RawSecurityDescriptor]::new($security.GetSecurityDescriptorBinaryForm(), 0)
  if ($null -eq $raw.DiscretionaryAcl) { return $false }
  foreach ($ace in $raw.DiscretionaryAcl) {
    # PowerShell 5.1 cannot -band this one-byte enumeration itself.
    if (([int]$ace.AceFlags -band [int][Security.AccessControl.AceFlags]::InheritOnly) -ne 0) { continue }
    if ($ace -isnot [Security.AccessControl.QualifiedAce]) { return $false }
    if ($ace.AceQualifier -eq [Security.AccessControl.AceQualifier]::AccessDenied) { continue }
    if ($ace.AceQualifier -ne [Security.AccessControl.AceQualifier]::AccessAllowed) { return $false }
    if ($ace.SecurityIdentifier.Value -notin $administrators -and ($ace.AccessMask -band $rights) -ne 0) { return $false }
  }
  return $true
}

# DELETE, DELETE_CHILD, WRITE_DAC, WRITE_OWNER and generic write/all can replace or change access.
$replace = 0x500D0040
# Also reject writes to the file data, attributes and extended attributes.
$write = $replace -bor 0x116
`

const windowsAccessScript = `
$ErrorActionPreference = 'Stop'
${windowsProtection}
$file = $env:LOGINOM_POLICY_FILE
$kind = 'protected'
$parent = [IO.Directory]::GetParent($file)
while ($null -ne $parent) {
  $entry = Get-Item -LiteralPath $parent.FullName -Force
  if (!$entry.PSIsContainer -or !(Test-Protection $entry $replace)) { $kind = 'open'; break }
  $parent = $parent.Parent
}
if ($kind -eq 'protected') {
  $entry = Get-Item -LiteralPath $file -Force
  if ($entry.PSIsContainer -or !(Test-Protection $entry $write)) { $kind = 'open' }
}
[Console]::Write($kind)
`
