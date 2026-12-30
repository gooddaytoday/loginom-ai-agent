import { spawn } from "node:child_process"
import { existsSync } from "node:fs"
import { join } from "node:path"
import { NetworkMode } from "@loginom-ai-agent/product/network-mode"
import type { MainContext } from "@opencode/plugin/gui/main"
import type { RunWslOptions, WslCommandResult, WslDistroProbe, WslInstalledDistro, WslRuntimeCheck } from "./contract"
import { discoverScript, parseVersion, versionScript } from "./remote-cli"
import { shellEscape } from "../shell-escape"
import { WslImageUnsupportedError, type WslWindowsDownloads } from "./windows-downloads"

export { shellEscape } from "../shell-escape"

export type WslCommandLine = {
  stream: "stdout" | "stderr"
  text: string
}

export type WslCliBuild = {
  version: string
}

export type WslRuntime = ReturnType<typeof createWslRuntime>

const DEFAULT_WSL_TIMEOUT_MS = 20_000

const DEFAULT_WSL_INSTALL_TIMEOUT_MS = 15 * 60_000

export function wslArgs(args: string[], distro?: string | null, user?: string | null) {
  // `--` hands the command line to the distro's default shell, which expands `$VAR` and `$(...)`
  // inside our inline scripts before `sh -lc` ever runs them. `--exec` runs the command directly.
  return [...(distro ? ["-d", distro] : []), ...(user ? ["--user", user] : []), "--exec", ...args]
}

export function summarize(value: string) {
  return value
    .split(/\r?\n/g)
    .map((line) => line.trim())
    .filter(Boolean)
    .join("\n")
}

export class WslNetworkBlockedError extends Error {}

/** WSL commands; `t` resolves the plugin's copy for errors the user sees. */
export function createWslRuntime(
  t: MainContext["t"],
  cli: {
    discover: () => string
    allowWindowsDownloads?: () => Promise<boolean>
    windowsDownloads?: WslWindowsDownloads
    signal?: AbortSignal
  } = { discover: discoverScript },
) {
  const windowsDownloadsAllowed = async () => (await cli.allowWindowsDownloads?.().catch(() => false)) === true

  const withWindowsDownloads = async <A>(
    opts: RunWslOptions | undefined,
    run: (downloads: WslWindowsDownloads, watch: ReturnType<typeof NetworkMode.watchChanges>) => Promise<A>,
  ) => {
    const signals = [opts?.signal, cli.signal].filter((signal) => signal !== undefined)
    using watch = NetworkMode.watchChanges(
      windowsDownloadsAllowed,
      AbortSignal.any([...signals, AbortSignal.timeout(opts?.timeoutMs ?? DEFAULT_WSL_INSTALL_TIMEOUT_MS)]),
      new WslNetworkBlockedError(t("error.networkBlocked")),
    )
    await watch.check()
    if (!cli.windowsDownloads) throw Error(t("error.unavailable"))

    return await run(cli.windowsDownloads, watch).catch(async (error: unknown) => {
      await watch.check()
      throw error
    })
  }

  const runWsl = (args: string[], opts: RunWslOptions = {}) => runCommand(system32("wsl.exe", "wsl"), args, opts)

  const runPowerShell = (command: string, opts: RunWslOptions = {}) =>
    runCommand(
      system32(join("WindowsPowerShell", "v1.0", "powershell.exe"), "powershell.exe"),
      ["-NoProfile", "-NonInteractive", "-EncodedCommand", powershellEncoded(command)],
      opts,
    )

  const runCommand = (command: string, args: string[], opts: RunWslOptions = {}) =>
    new Promise<WslCommandResult>((resolve, reject) => {
      opts.signal?.throwIfAborted()

      const child = spawn(command, args, {
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
        signal: opts.signal,
      })

      // Guard every wsl.exe invocation with a timeout. When the distro or
      // the LXSS service is wedged (Ubuntu first-run state, Windows update
      // pending, etc.) wsl.exe produces no output and never exits; without
      // this the whole sidecar spawn flow stalls the app forever.
      const timeoutMs = opts.timeoutMs ?? DEFAULT_WSL_TIMEOUT_MS

      const timeoutId = setTimeout(() => {
        try {
          child.kill()
        } catch {
          /* ignore */
        }

        reject(new Error(t("error.commandTimeout", { command, args: args.join(" "), timeout: timeoutMs })))
      }, timeoutMs)

      let stdout = ""
      let stderr = ""
      const stdoutDecoder = createOutputDecoder()
      const stderrDecoder = createOutputDecoder()

      const append = (stream: WslCommandLine["stream"], chunk: string) => {
        if (!chunk) return

        if (stream === "stdout") {
          stdout += chunk

          return
        }

        stderr += chunk
      }

      child.stdout.on("data", (chunk: Buffer) => {
        append("stdout", stdoutDecoder.decode(chunk))
      })
      child.stdout.on("end", () => {
        append("stdout", stdoutDecoder.flush())
      })

      child.stderr.on("data", (chunk: Buffer) => {
        append("stderr", stderrDecoder.decode(chunk))
      })
      child.stderr.on("end", () => {
        append("stderr", stderrDecoder.flush())
      })

      child.once("error", (error) => {
        // spawn emits its abort error before it confirms that the process has closed.
        if (error.name === "AbortError" && opts.signal?.aborted) return

        clearTimeout(timeoutId)
        reject(error)
      })
      child.once("close", (code, signal) => {
        clearTimeout(timeoutId)
        if (opts.signal?.aborted) return reject(opts.signal.reason)

        resolve({ code, signal, stdout, stderr })
      })
    })

  const runWslInDistro = (args: string[], distro?: string | null, opts?: RunWslOptions) =>
    runWsl(wslArgs(args, distro), opts)

  const runWslSh = (script: string, distro?: string | null, opts?: RunWslOptions) =>
    runWslInDistro(["sh", "-lc", script], distro, opts)

  const requireSuccess = (result: WslCommandResult, fallback: string) => {
    if (result.code === 0) return
    throw new Error(summarize(result.stderr || result.stdout) || fallback)
  }

  const supportsWslImage = async (signal: AbortSignal) => {
    const version = await runWsl(["--version"], { signal }).catch(() => undefined)
    if (version?.code !== 0) return false

    // The .wsl format and --install --from-file arrived in WSL 2.4.4.
    const match = firstLine(version.stdout)?.match(/\b(\d+)\.(\d+)\.(\d+)(?:\.\d+)?$/)
    if (!match) return false
    const [major, minor, patch] = match.slice(1).map(Number)
    return major > 2 || (major === 2 && (minor > 4 || (minor === 4 && patch >= 4)))
  }

  return {
    runWslSh,

    async probeRuntime(opts?: RunWslOptions): Promise<WslRuntimeCheck> {
      const version = await runWsl(["--version"], opts).catch((error) => ({
        code: 1,
        signal: null,
        stdout: "",
        stderr: error instanceof Error ? error.message : String(error),
      }))

      if (version.code !== 0) {
        return {
          available: false,
          version: null,
          error: summarize(version.stderr || version.stdout) || t("error.unavailable"),
          downloadsBlocked: !(await windowsDownloadsAllowed()),
        }
      }

      return {
        available: true,
        version: firstLine(version.stdout),
        error: null,
      }
    },

    async listInstalled(opts?: RunWslOptions) {
      const result = await runWsl(["--list", "--verbose"], opts)

      if (result.code !== 0) {
        const names = await runWsl(["--list", "--quiet"], opts)
        if (names.code === 0 && !summarize(names.stdout)) return []

        throw new Error(summarize(result.stderr || result.stdout) || t("error.listInstalled"))
      }

      return parseInstalledDistros(result.stdout)
    },

    listOnline(opts?: RunWslOptions) {
      return withWindowsDownloads(
        { ...opts, timeoutMs: opts?.timeoutMs ?? DEFAULT_WSL_TIMEOUT_MS },
        async (downloads, watch) => downloads.list(watch, await supportsWslImage(watch.signal)),
      )
    },

    installRuntimeElevated(opts?: RunWslOptions) {
      return withWindowsDownloads(opts, (downloads, watch) =>
        downloads.installRuntime(watch, async (packageFile) => {
          const install = powershellEncoded(windowsRuntimeInstallScript(packageFile))
          const result = await runPowerShell(
            [
              "$ErrorActionPreference = 'Stop'",
              `$process = Start-Process -FilePath (Join-Path $PSHOME 'powershell.exe') -Verb RunAs -ArgumentList @('-NoProfile','-NonInteractive','-EncodedCommand','${install}') -Wait -PassThru`,
              "exit $process.ExitCode",
            ].join("\n"),
            { timeoutMs: DEFAULT_WSL_INSTALL_TIMEOUT_MS },
          )
          if (result.code === 3010) return true
          requireSuccess(result, t("error.installWsl"))
          return false
        }),
      )
    },

    installDistro(distro: string, opts?: RunWslOptions) {
      return withWindowsDownloads(opts, async (downloads, watch) => {
        const supportsImage = await supportsWslImage(watch.signal)
        return downloads
          .installDistro(distro, watch, supportsImage, async (file) => {
            const command = file.endsWith(".wsl")
              ? runWsl(["--install", "--from-file", file, "--name", distro, "--no-launch"], {
                  timeoutMs: DEFAULT_WSL_INSTALL_TIMEOUT_MS,
                })
              : runPowerShell("$ErrorActionPreference = 'Stop'; Add-AppxPackage -Path " + powershellLiteral(file), {
                  timeoutMs: DEFAULT_WSL_INSTALL_TIMEOUT_MS,
                })
            requireSuccess(await command, t("error.installDistro", { distro }))
          })
          .catch((error: unknown) => {
            if (error instanceof WslImageUnsupportedError) throw Error(t("onboarding.updateWslForDistro"))
            throw error
          })
      })
    },

    async probeDistro(name: string, opts?: RunWslOptions): Promise<WslDistroProbe> {
      const executable = await runWslInDistro(["/bin/true"], name, opts).catch((error) => ({
        code: 1,
        signal: null,
        stdout: "",
        stderr: error instanceof Error ? error.message : String(error),
      }))

      if (executable.code !== 0) {
        return {
          name,
          canExecute: false,
          hasBash: false,
          hasArchiveTools: false,
          error: summarize(executable.stderr || executable.stdout) || t("error.executeDistro"),
        }
      }

      const [bash, tools] = await Promise.all([
        runWslSh("command -v bash >/dev/null && printf yes || printf no", name, opts),
        runWslSh(
          "command -v tar >/dev/null && command -v sha256sum >/dev/null && command -v flock >/dev/null && printf yes || printf no",
          name,
          opts,
        ),
      ])

      return {
        name,
        canExecute: true,
        hasBash: bash.code === 0 && summarize(bash.stdout) === "yes",
        hasArchiveTools: tools.code === 0 && summarize(tools.stdout) === "yes",
        error: null,
      }
    },

    async resolveCli(distro: string, opts?: RunWslOptions) {
      return firstLine((await runWslSh(cli.discover(), distro, opts)).stdout)
    },

    async readCliVersion(command: string, distro: string, opts?: RunWslOptions) {
      const result = await runWslSh(versionScript(shellEscape(command)), distro, opts)

      return parseVersion(result.stdout)
    },
  }
}

function createOutputDecoder() {
  let decoder: TextDecoder | undefined

  return {
    decode(chunk: Buffer) {
      decoder ??= new TextDecoder(detectOutputEncoding(chunk))

      return decoder.decode(chunk, { stream: true })
    },
    flush() {
      return decoder?.decode() ?? ""
    },
  }
}

function detectOutputEncoding(chunk: Uint8Array) {
  if (chunk[0] === 0xff && chunk[1] === 0xfe) return "utf-16le"
  const pairs = Math.floor(chunk.length / 2)

  if (pairs < 2) return "utf-8"
  const oddZeroes = Array.from({ length: pairs }).filter((_, index) => chunk[index * 2 + 1] === 0).length
  const evenZeroes = Array.from({ length: pairs }).filter((_, index) => chunk[index * 2] === 0).length

  return oddZeroes >= Math.ceil(pairs / 3) && evenZeroes * 2 <= oddZeroes ? "utf-16le" : "utf-8"
}

function parseInstalledDistros(output: string) {
  return output.split(/\r?\n/g).flatMap((line) => {
    const trimmed = line.trim()

    if (!trimmed) return []
    const match = line.match(/^\s*(\*)?\s*(.*?)\s{2,}\S+\s+(\d+)\s*$/)

    if (!match) return []
    const [, marker, name, version] = match

    if (!name || /^name$/i.test(name)) return []

    return [
      {
        name: name.trim(),
        version: Number.isNaN(Number.parseInt(version, 10)) ? null : Number.parseInt(version, 10),
        isDefault: marker === "*",
      } satisfies WslInstalledDistro,
    ]
  })
}

function firstLine(value: string) {
  return (
    value
      .split(/\r?\n/g)
      .map((line) => line.trim())
      .find(Boolean) ?? null
  )
}

function system32(command: string, fallback = command) {
  const root = process.env.SystemRoot ?? process.env.windir
  if (!root) return fallback

  const resolved = join(root, "System32", command)
  return existsSync(resolved) ? resolved : fallback
}

function powershellEncoded(script: string) {
  return Buffer.from(script, "utf16le").toString("base64")
}

function powershellLiteral(value: string) {
  return "'" + value.replaceAll("'", "''") + "'"
}

function windowsRuntimeInstallScript(packageFile: { path: string; sha256: string }) {
  return `
$ErrorActionPreference = 'Stop'
$source = ${powershellLiteral(packageFile.path)}
$expectedHash = ${powershellLiteral(packageFile.sha256)}
$administrators = [Security.Principal.SecurityIdentifier]::new('S-1-5-32-544')
$system = [Security.Principal.SecurityIdentifier]::new('S-1-5-18')
function Set-InstallerSecurity($security) {
  $security.SetAccessRuleProtection($true, $false)
  $security.SetOwner($administrators)
  foreach ($trustee in @($administrators, $system)) {
    $security.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($trustee, 'FullControl', 'Allow'))
  }
}

$programFiles = [Environment]::GetFolderPath([Environment+SpecialFolder]::ProgramFiles)
if (!$programFiles) { throw 'Cannot locate Program Files for WSL installer staging' }
$stagePath = [IO.Path]::Combine($programFiles, ('Loginom-WSL-' + [Guid]::NewGuid().ToString('N')))
$directorySecurity = [Security.AccessControl.DirectorySecurity]::new()
Set-InstallerSecurity $directorySecurity
$stage = [IO.Directory]::CreateDirectory($stagePath, $directorySecurity)

try {
  # Create a new file with its own owner and DACL instead of copying the caller's security descriptor.
  $file = [IO.Path]::Combine($stage.FullName, 'wsl.msi')
  $fileSecurity = [Security.AccessControl.FileSecurity]::new()
  Set-InstallerSecurity $fileSecurity
  $incoming = [IO.File]::OpenRead($source)
  try {
    $staged = [IO.FileStream]::new($file, 'CreateNew', [Security.AccessControl.FileSystemRights]::Write, 'None', 65536, 'None', $fileSecurity)
    try { $incoming.CopyTo($staged) } finally { $staged.Dispose() }
  } finally { $incoming.Dispose() }

  if ((Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash -ne $expectedHash) { throw 'WSL installer checksum mismatch' }
  $signature = Get-AuthenticodeSignature -LiteralPath $file
  if ($signature.Status -ne 'Valid' -or $signature.SignerCertificate.GetNameInfo('SimpleName', $false) -ne 'Microsoft Corporation') { throw 'WSL installer signature invalid' }
  $feature = Enable-WindowsOptionalFeature -Online -FeatureName VirtualMachinePlatform -All -NoRestart -LimitAccess
  $process = Start-Process -FilePath (Join-Path ([Environment]::SystemDirectory) 'msiexec.exe') -ArgumentList @('/i', ('"' + $file + '"'), '/passive','/norestart') -Wait -PassThru
  $exitCode = $process.ExitCode
  if ($exitCode -eq 0 -and $feature.RestartNeeded) { $exitCode = 3010 }
} finally {
  $stage.Delete($true)
}
exit $exitCode
`
}
