export * as MachinePolicy from "./policy.js"

import { execFile } from "node:child_process"
import { constants, type Stats } from "node:fs"
import { lstat, open, stat } from "node:fs/promises"
import path from "node:path"
import { promisify } from "node:util"
import { parseUpdateFeed, type UpdateChannel } from "./update-policy.js"

// The administrator's file (plan of the closed contour, section 3): one for the service, Desktop, the CLI and updates.
// `network` is the lock: with it the employee cannot change the mode or the addresses. The old value "device" stays
// valid and means the closed contour without addresses. A file nobody can trust or read closes the network (В-33).
export type Fields = {
  readonly network?: "online" | "closed" | "device"
  /** Origins: scheme, host and port. */
  readonly allowed?: readonly string[]
  readonly updates?: "on" | "off"
  readonly channel?: UpdateChannel
  readonly feedUrl?: string
}
export const issues = [
  "syntax",
  "unreadable",
  "permissions",
  "document",
  "unknown",
  "network",
  "allowed",
  "updates",
  "channel",
  "feedUrl",
] as const
export type Issue = (typeof issues)[number]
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

/** The origin of an address an administrator or a settings form may allow; a path, a query or a mask is not one. */
export function originOf(value: unknown) {
  if (typeof value !== "string") return undefined
  const url = URL.parse(value)
  if (!url || (url.protocol !== "http:" && url.protocol !== "https:")) return undefined
  if (url.username || url.password || url.search || url.hash || url.pathname !== "/" || !hostname.test(url.hostname))
    return undefined
  return url.origin
}

const known = new Set(["network", "allowed", "updates", "channel", "feedUrl"])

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
  return {
    ...(network && { network }),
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

export type ReadOptions = {
  readonly file?: string
  readonly signal?: AbortSignal
  /** Whether only an administrator can change the file; tests own their files. */
  readonly trusted?: (file: string, signal?: AbortSignal) => Promise<boolean>
}

export async function read(options: ReadOptions = {}): Promise<Result> {
  const file = options.file ?? (await existing())
  const before = await signature(file).catch((error: unknown) => (missing(error) ? undefined : "unreadable"))
  if (before === undefined) return { state: "absent", file }
  try {
    if (!(await (options.trusted ?? remembered)(file, options.signal)))
      return { state: "invalid", file, issue: "permissions" }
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

// An employee can start the app with another %ProgramData%. The file at the usual place still counts.
async function existing() {
  const file = filePath()
  if (process.platform !== "win32") return file
  const usual = filePath("win32", {})
  return (await stat(usual).then(
    () => true,
    (error: unknown) => !missing(error),
  ))
    ? usual
    : file
}

async function signature(file: string) {
  const entries = await Promise.all([lstat(file), lstat(path.dirname(file))])
  return entries.map((entry: Stats) => [entry.ino, entry.size, entry.mtimeMs, entry.ctimeMs].join(":")).join("|")
}

// PowerShell takes most of a second, and the snapshot is read before every request. A change of the file, of its folder
// or of their access rights changes the signature.
const checks = new Map<string, Promise<boolean>>()

async function remembered(file: string, signal?: AbortSignal) {
  if (process.platform !== "win32") return administratorOnly(file)
  const key = `${file}|${await signature(file)}`
  const known = checks.get(key)
  if (known) return known
  const check = windowsAdministratorOnly(file, signal)
  checks.clear()
  checks.set(key, check)
  check.catch(() => checks.delete(key))
  return check
}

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

async function windowsAdministratorOnly(file: string, signal?: AbortSignal) {
  const system = process.env.SystemRoot
  if (!system || !path.win32.isAbsolute(system)) return false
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
      signal,
      windowsHide: true,
      timeout: 30_000,
      maxBuffer: 8_192,
      encoding: "utf8",
    },
  )
  return stdout.trim() === "protected"
}

const windowsAccessScript = `
$ErrorActionPreference = 'Stop'
$env:PSModulePath = [IO.Path]::Combine($PSHOME, 'Modules')
$file = $env:LOGINOM_POLICY_FILE
$administrators = @('S-1-5-18', 'S-1-5-32-544', 'S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464')
$sid = [Security.Principal.SecurityIdentifier]

function Test-Protection($entry, $rights) {
  if (($entry.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { return $false }
  $security = Get-Acl -LiteralPath $entry.FullName
  if ($security.GetOwner($sid).Value -notin $administrators) { return $false }
  $raw = [Security.AccessControl.RawSecurityDescriptor]::new($security.GetSecurityDescriptorBinaryForm(), 0)
  if ($null -eq $raw.DiscretionaryAcl) { return $false }
  foreach ($ace in $raw.DiscretionaryAcl) {
    if (($ace.AceFlags -band [Security.AccessControl.AceFlags]::InheritOnly) -ne 0) { continue }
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
