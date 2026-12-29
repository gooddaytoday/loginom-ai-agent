import { spawn } from "node:child_process"
import { readFile } from "node:fs/promises"
import path from "node:path"
import { isDeepStrictEqual } from "node:util"
import { MachinePolicy } from "@loginom-ai-agent/product/policy"
import { Option, Schema } from "effect"

// «Настройка для всех на этом компьютере» (closed contour, В-66): the only place where the app writes the
// administrator's file. The app has no password of its own. Each system asks for its administrator in its own window and
// then runs a constant script; the text of the file travels to it encoded. Runs in Desktop's main process.
export type PolicyLockInput =
  | {
      readonly mode: "online" | "closed"
      /** With "closed": what the app connects to by itself for every employee. */
      readonly loginom?: string
      readonly models?: readonly MachinePolicy.ModelServer[]
      /** More origins; the servers above need no entry here. */
      readonly allowed: readonly string[]
    }
  | { readonly unlock: true }

type Lock = Exclude<PolicyLockInput, { unlock: true }>

export type PolicyLockResult =
  /** The file is in force. `cancelled`: the person refused in the system window. In both other cases nothing changed. */
  | { readonly status: "done" | "cancelled" | "failed" }
  /** The app cannot or must not write the file here: the administrator puts `text` into `file`. */
  | { readonly status: "manual"; readonly file: string; readonly text: string }

type Command = { readonly file: string; readonly args: readonly string[]; readonly env?: Record<string, string> }

export type PolicyLockHost = {
  readonly platform: NodeJS.Platform
  readonly read: () => Promise<MachinePolicy.Result>
  readonly text: (file: string) => Promise<string>
  /** `undefined` when the program is not on this computer. */
  readonly run: (command: Command) => Promise<{ readonly code: number | null; readonly stderr: string } | undefined>
}

const decodeObject = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown)))

export async function applyPolicyLock(
  input: PolicyLockInput,
  host: PolicyLockHost = native(),
  /** `prompt` explains the request in the macOS password window. */
  options: { readonly prompt?: string } = {},
): Promise<PolicyLockResult> {
  const current = await host.read()

  // Nothing is locked yet. An empty file would say the same and cost a password.
  if ("unlock" in input && current.state === "absent") return { status: "done" }

  const lock = "unlock" in input ? {} : fieldsOf(input)

  if (!lock) return { status: "failed" }

  const kept = await foreignFields(host, current)
  const text = fileText({ ...lock, ...kept.sound })
  const manual = { status: "manual", file: current.file, text } as const

  if (!kept.complete) return manual

  const wanted = MachinePolicy.parse(text)

  if (current.state === "present" && sameFields(current.fields, wanted)) return { status: "done" }

  const command = commandFor(host.platform, text, options.prompt)

  if (!command) return manual

  const outcome = outcomeOf(host.platform, await host.run(command))

  if (outcome === "cancelled") return { status: "cancelled" }

  if (outcome === "unavailable") return manual

  const written = await host.read()

  return { status: written.state === "present" && sameFields(written.fields, wanted) ? "done" : "failed" }
}

/**
 * The same text for other computers. `save` asks the person for a place and answers `false` when they refuse. Nothing
 * changes on this computer, so nobody is asked for a password. A file an employee could write gives nothing to it:
 * nobody would look through the copy before it reaches a hundred computers.
 */
export async function savePolicyCopy(
  input: PolicyLockInput,
  save: (text: string) => Promise<boolean>,
  host: PolicyLockHost = native(),
): Promise<PolicyLockResult> {
  const lock = "unlock" in input ? undefined : fieldsOf(input)

  if (!lock) return { status: "failed" }

  const current = await host.read()
  const kept = current.state === "present" ? await foreignFields(host, current) : { sound: {} }

  return save(fileText({ ...lock, ...kept.sound })).then(
    (saved) => ({ status: saved ? "done" : "cancelled" }),
    () => ({ status: "failed" }),
  )
}

const fileText = (fields: MachinePolicy.Fields) => JSON.stringify(fields, null, 2) + "\n"

/** An empty list of more addresses says the same as none. */
const sameFields = (left: MachinePolicy.Fields, right: MachinePolicy.Fields) =>
  isDeepStrictEqual({ allowed: [], ...left }, { allowed: [], ...right })

function fieldsOf(input: Lock): MachinePolicy.Fields | undefined {
  const { mode, loginom, models, allowed } = input

  try {
    return MachinePolicy.parse(
      JSON.stringify(mode === "closed" ? { network: mode, loginom, models, allowed } : { network: mode }),
    )
  } catch {
    return undefined
  }
}

const lockFields = ["network", "loginom", "models", "allowed"]

/**
 * Everything in the file besides the lock. `complete` is false when the app would lose or adopt something on its own: a
 * file that does not parse, a field it does not know, or fields of a file that others can write to.
 */
async function foreignFields(host: PolicyLockHost, current: MachinePolicy.Result) {
  if (current.state === "absent") return { sound: {}, complete: true }

  if (current.state === "present") {
    return {
      sound: Object.fromEntries(Object.entries(current.fields).filter(([name]) => !lockFields.includes(name))),
      complete: true,
    }
  }

  const text = await host.text(current.file).catch(() => undefined)
  const document = Option.getOrUndefined(decodeObject(text?.replace(/^\uFEFF/, "")))

  if (!document) return { sound: {}, complete: false }

  const entries = Object.entries(document).filter(([name]) => !lockFields.includes(name))

  const sound = entries.flatMap(([name, value]) => {
    try {
      return Object.entries(MachinePolicy.parse(JSON.stringify({ [name]: value })))
    } catch {
      return []
    }
  })

  return {
    sound: Object.fromEntries(sound),
    complete: entries.length === 0 || (current.issue !== "permissions" && sound.length === entries.length),
  }
}

function commandFor(platform: NodeJS.Platform, text: string, prompt = "Loginom AI Agent"): Command | undefined {
  const data = Buffer.from(text, "utf8").toString("base64")

  if (platform === "win32") {
    const elevated = utf16(windowsWriteScript(data))

    // CreateProcess takes 32767 characters, and the file of a real company is far below that.
    if (elevated.length > 30_000) return undefined

    return {
      file: path.win32.join(
        process.env.SystemRoot || "C:\\Windows",
        "System32\\WindowsPowerShell\\v1.0\\powershell.exe",
      ),
      args: ["-NoLogo", "-NoProfile", "-NonInteractive", "-EncodedCommand", utf16(windowsElevateScript)],
      env: { LOGINOM_POLICY_COMMAND: elevated },
    }
  }

  const directory = path.posix.dirname(MachinePolicy.filePath(platform, {}))

  if (platform === "darwin")
    return {
      file: "/usr/bin/osascript",
      args: ["-e", macosElevateScript, posixWriteScript("-D"), data, directory, prompt],
    }

  return {
    file: "pkexec",
    // Without the switch pkexec started from a terminal would ask there, out of the person's sight.
    args: ["--disable-internal-agent", "/bin/sh", "-c", posixWriteScript("-d"), "loginom-policy", data, directory],
  }
}

function outcomeOf(platform: NodeJS.Platform, result: Awaited<ReturnType<PolicyLockHost["run"]>>) {
  if (!result) return "unavailable"

  if (platform === "win32")
    return result.code === cancelledCode ? "cancelled" : result.code === unavailableCode ? "unavailable" : "finished"

  if (platform === "darwin") return result.stderr.includes("(-128)") ? "cancelled" : "finished"

  if (result.code === 126) return "cancelled"

  // 127 covers a refused password, which a person can retry, and a computer without polkit or its password window.
  return result.code === 127 && !result.stderr.includes("Not authorized") ? "unavailable" : "finished"
}

const utf16 = (script: string) => Buffer.from(script, "utf16le").toString("base64")

const cancelledCode = 10

const unavailableCode = 11

// `Start-Process -Verb RunAs` reports a refusal only as translated text. The same call through .NET keeps the code:
// 1223 is «Нет» in the UAC window, 740 and 1260 mean that the computer's policy forbids asking.
const windowsElevateScript = `
$ErrorActionPreference = 'Stop'
try {
  $info = [Diagnostics.ProcessStartInfo]::new([IO.Path]::Combine($PSHOME, 'powershell.exe'))
  $info.Arguments = '-NoLogo -NoProfile -NonInteractive -EncodedCommand ' + $env:LOGINOM_POLICY_COMMAND
  $info.Verb = 'runas'
  $info.UseShellExecute = $true
  $info.WindowStyle = [Diagnostics.ProcessWindowStyle]::Hidden
  $process = [Diagnostics.Process]::Start($info)
  $process.WaitForExit()
  exit $process.ExitCode
} catch {
  $failure = $_.Exception
  while ($null -ne $failure) {
    if ($failure -is [ComponentModel.Win32Exception]) {
      if ($failure.NativeErrorCode -eq 1223) { exit ${cancelledCode} }
      if ($failure.NativeErrorCode -in @(740, 1260)) { exit ${unavailableCode} }
    }
    $failure = $failure.InnerException
  }
  exit 1
}
`

// Any user can create a folder in ProgramData, so an employee may have prepared this one, its file or a link instead of
// them, and keep them open: a handle outlives a change of access rights. So nothing prepared is ever adopted. Unless the
// folder already is the administrators', a new one gets its access rights at its creation, takes the file and then takes
// the name; the prepared folder is moved aside, never deleted. File.Replace keeps the rights of the file it replaces,
// so only a file that is the administrators' already is replaced that way.
const windowsWriteScript = (data: string) => `
$ErrorActionPreference = 'Stop'
${MachinePolicy.windowsProtection}
function New-Protection($folder) {
  $security = [Security.AccessControl.FileSecurity]::new()
  $inheritance = [Security.AccessControl.InheritanceFlags]::None
  if ($folder) {
    $security = [Security.AccessControl.DirectorySecurity]::new()
    $inheritance = [Security.AccessControl.InheritanceFlags]'ContainerInherit, ObjectInherit'
  }
  $security.SetOwner($sid::new('S-1-5-32-544'))
  $security.SetAccessRuleProtection($true, $false)
  foreach ($rule in @(@('S-1-5-32-544', 'FullControl'), @('S-1-5-18', 'FullControl'), @('S-1-5-32-545', 'ReadAndExecute'))) {
    $security.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new(
      $sid::new($rule[0]),
      [Security.AccessControl.FileSystemRights]$rule[1],
      $inheritance,
      [Security.AccessControl.PropagationFlags]::None,
      [Security.AccessControl.AccessControlType]::Allow
    ))
  }
  return $security
}
function Find-Entry($path) { return Get-Item -LiteralPath $path -Force -ErrorAction SilentlyContinue }

$base = [Environment]::GetFolderPath([Environment+SpecialFolder]::CommonApplicationData)
if (![IO.Path]::IsPathRooted($base)) { exit 1 }
$mark = [Guid]::NewGuid().ToString('N')
$folder = [IO.Path]::Combine($base, 'Loginom AI Agent')
$fresh = $folder + '.new-' + $mark
$aside = $folder + '.replaced-' + $mark
$target = $folder
try {
  $present = Find-Entry $folder
  if ($null -eq $present -or !$present.PSIsContainer -or !(Test-Protection $present $replace)) {
    $target = $fresh
    [void][IO.Directory]::CreateDirectory($fresh, (New-Protection $true))
    if (!(Test-Protection (Get-Item -LiteralPath $fresh -Force) $write)) { throw 'folder' }
  }
  $file = [IO.Path]::Combine($target, 'policy.json')
  $temporary = [IO.Path]::Combine($target, '.policy.' + $mark)
  [IO.File]::WriteAllBytes($temporary, [Convert]::FromBase64String('${data}'))
  [IO.File]::SetAccessControl($temporary, (New-Protection $false))
  $old = Find-Entry $file
  if ($null -ne $old -and $old.PSIsContainer) { throw 'file' }
  if ($null -ne $old -and (Test-Protection $old $write)) {
    [IO.File]::Replace($temporary, $file, [NullString]::Value, $true)
  } else {
    if ($null -ne $old) { [IO.File]::Delete($file) }
    [IO.File]::Move($temporary, $file)
  }
  if ($target -eq $fresh) {
    if ($null -ne $present) { [IO.Directory]::Move($folder, $aside) }
    try {
      [IO.Directory]::Move($fresh, $folder)
    } catch {
      if ($null -ne $present) { [IO.Directory]::Move($aside, $folder) }
      throw
    }
  }
} catch {
  exit 1
} finally {
  if ([IO.File]::Exists($temporary)) { [IO.File]::Delete($temporary) }
  if ([IO.Directory]::Exists($fresh)) { [IO.Directory]::Delete($fresh, $true) }
}
exit 0
`

// $1 is the encoded text, $2 the folder, which only root can put there or replace. A rename inside the folder replaces the file whole or not at all.
const posixWriteScript = (decode: "-d" | "-D") => `
set -eu
PATH=/usr/bin:/bin:/usr/sbin:/sbin
umask 022
file="$2/policy.json"
if [ -L "$2" ] || [ -d "$file" ]; then exit 1; fi
mkdir -p "$2"
chown 0:0 "$2"
chmod 755 "$2"
temporary=$(mktemp "$2/.policy.XXXXXX")
trap 'rm -f "$temporary"' EXIT
printf %s "$1" | base64 ${decode} > "$temporary"
chown 0:0 "$temporary"
chmod 644 "$temporary"
mv -f "$temporary" "$file"
`

const macosElevateScript = `on run argv
  set {policyWriter, policyText, policyFolder, promptText} to argv
  set policyCommand to "/bin/sh -c " & quoted form of policyWriter & " loginom-policy " & quoted form of policyText & " " & quoted form of policyFolder
  do shell script policyCommand with prompt promptText with administrator privileges
end run`

function native(): PolicyLockHost {
  return {
    platform: process.platform,
    read: () => MachinePolicy.read(),
    text: (file) => readFile(file, "utf8"),
    run: (command) =>
      new Promise((resolve) => {
        const child = spawn(command.file, command.args, {
          // The answers of pkexec are told apart by their text.
          env: { ...process.env, LC_ALL: "C", ...command.env },
          stdio: ["ignore", "ignore", "pipe"],
          windowsHide: true,
        })

        const stderr: Buffer[] = []
        child.stderr.on("data", (chunk: Buffer) => stderr.push(chunk))
        child.once("error", () => resolve(undefined))
        child.once("close", (code) => resolve({ code, stderr: Buffer.concat(stderr).toString("utf8") }))
      }),
  }
}
