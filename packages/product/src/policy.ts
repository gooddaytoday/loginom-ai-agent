import { execFile } from "node:child_process"
import { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync } from "node:fs"
import path from "node:path"
import { promisify } from "node:util"
import { Schema } from "effect"

export * as MachinePolicy from "./policy"

export const Network = Schema.Literals(["online", "intranet", "device"])
const Destination = Schema.String.check(
  Schema.makeFilter((value) => {
    const url = URL.parse(value)
    return !!url && (url.protocol === "http:" || url.protocol === "https:") &&
      !url.username && !url.password && url.pathname === "/" && !url.search && !url.hash
  }),
)

const fields = Schema.Struct({
  network: Schema.optionalKey(Network),
  allowedDestinations: Schema.optionalKey(Schema.Array(Destination)),
  updates: Schema.optionalKey(Schema.Literals(["on", "off"])),
  channel: Schema.optionalKey(Schema.Literals(["stable", "unstable"])),
  feedUrl: Schema.optionalKey(
    Schema.String.check(
      Schema.makeFilter((value) => {
        const url = URL.parse(value)
        return !!url && url.protocol === "https:" && !url.username && !url.password && !url.search && !url.hash
      }),
    ),
  ),
})

export type Fields = typeof fields.Type
export type Result =
  | { kind: "absent"; file: string }
  | { kind: "valid"; file: string; fields: Fields }
  | { kind: "invalid"; file: string; reason: "permissions" | "read" | "format" | "unsupported" }

export function filePath(platform: NodeJS.Platform, programData = "C:\\ProgramData") {
  if (platform === "win32") return path.win32.join(programData, "Loginom AI Agent", "policy.json")
  if (platform === "darwin") return "/Library/Application Support/Loginom AI Agent/policy.json"
  return "/etc/loginom-ai-agent/policy.json"
}

export function parse(text: string, file: string): Result {
  let input: unknown
  try {
    input = JSON.parse(text)
  } catch {
    return { kind: "invalid", file, reason: "format" }
  }
  try {
    return {
      kind: "valid",
      file,
      fields: Schema.decodeUnknownSync(fields)(input, { onExcessProperty: "error" }),
    }
  } catch {
    return { kind: "invalid", file, reason: "unsupported" }
  }
}

export async function read(signal?: AbortSignal): Promise<Result> {
  let file = filePath(process.platform, process.env.ProgramData)
  if (process.platform === "win32") {
    try {
      const windows = await windowsPolicy(signal)
      file = windows.file
      if (windows.kind === "absent" || windows.kind === "invalid") return windows
    } catch {
      return { kind: "invalid", file, reason: "permissions" }
    }
  }

  try {
    if (process.platform !== "win32") {
      const parents = [path.dirname(file)]
      while (path.dirname(parents[0]) !== parents[0]) parents.unshift(path.dirname(parents[0]))

      for (const parent of parents) {
        const info = lstatSync(parent)
        if (!info.isDirectory() || info.uid !== 0 || info.mode & 0o022)
          return { kind: "invalid", file, reason: "permissions" }
      }

      const info = lstatSync(file)
      if (!info.isFile() || info.uid !== 0 || info.mode & 0o022) return { kind: "invalid", file, reason: "permissions" }

      const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
      try {
        const opened = fstatSync(fd)
        if (opened.dev !== info.dev || opened.ino !== info.ino || opened.uid !== 0 || opened.mode & 0o022)
          return { kind: "invalid", file, reason: "permissions" }
        return parse(readFileSync(fd, "utf8"), file)
      } finally {
        closeSync(fd)
      }
    }

    return parse(readFileSync(file, "utf8"), file)
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return { kind: "absent", file }
    return { kind: "invalid", file, reason: "read" }
  }
}

const run = promisify(execFile)

async function windowsPolicy(signal?: AbortSignal) {
  const systemRoot = process.env.SystemRoot
  if (!systemRoot || !path.win32.isAbsolute(systemRoot)) throw Error("Windows directory unavailable")
  const { stdout } = await run(
    path.win32.join(systemRoot, "System32/WindowsPowerShell/v1.0/powershell.exe"),
    [
      "-NoLogo",
      "-NoProfile",
      "-NonInteractive",
      "-EncodedCommand",
      Buffer.from(windowsPolicyScript, "utf16le").toString("base64"),
    ],
    {
      env: { SystemRoot: systemRoot },
      signal,
      windowsHide: true,
      timeout: 30_000,
      maxBuffer: 8_192,
      encoding: "utf8",
    },
  )
  const [kind, file] = stdout.trimEnd().split(/\r?\n/)
  if (!path.win32.isAbsolute(file ?? "")) throw Error("ProgramData directory unavailable")
  if (kind === "absent") return { kind, file } as const
  if (kind === "invalid") return { kind, file, reason: "permissions" } as const
  if (kind === "protected") return { kind, file } as const
  throw Error("Policy ACL unavailable")
}

const windowsPolicyScript = `
$ErrorActionPreference = 'Stop'
$env:PSModulePath = [IO.Path]::Combine($PSHOME, 'Modules')
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$base = [Environment]::GetFolderPath([Environment+SpecialFolder]::CommonApplicationData)
if (![IO.Path]::IsPathRooted($base)) { exit 1 }
$file = [IO.Path]::Combine($base, 'Loginom AI Agent', 'policy.json')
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
try {
  $parents = [Collections.Generic.Stack[string]]::new()
  $parent = [IO.Directory]::GetParent($file)
  while ($null -ne $parent) {
    $parents.Push($parent.FullName)
    $parent = $parent.Parent
  }
  foreach ($directory in $parents) {
    $entry = Get-Item -LiteralPath $directory -Force
    if (!$entry.PSIsContainer -or !(Test-Protection $entry $replace)) {
      $kind = 'invalid'
      break
    }
  }
  if ($kind -eq 'protected') {
    $entry = Get-Item -LiteralPath $file -Force
    if ($entry.PSIsContainer -or !(Test-Protection $entry $write)) { $kind = 'invalid' }
  }
} catch [System.Management.Automation.ItemNotFoundException] {
  $kind = 'absent'
} catch {
  $kind = 'invalid'
}
[Console]::WriteLine($kind)
[Console]::Write($file)
`

export function updateManaged(policy: Fields) {
  return policy.updates !== undefined || policy.channel !== undefined || policy.feedUrl !== undefined
}
