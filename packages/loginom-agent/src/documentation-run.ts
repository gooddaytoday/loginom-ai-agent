import { execFile } from "node:child_process"
import { randomBytes } from "node:crypto"
import { constants } from "node:fs"
import { copyFile, link, mkdir, mkdtemp, readFile, realpath, rmdir, stat, unlink, writeFile } from "node:fs/promises"
import { basename, extname, isAbsolute, join, posix } from "node:path"
import { promisify } from "node:util"
import type { StoredPackage } from "@loginom-ai-agent/loginom-host/package-folder"
import { PackageName } from "@loginom-ai-agent/loginom-host/package-upload"
import type { Plugin } from "@opencode/plugin"
import { Global } from "@opencode/util/global"
import { Schema } from "effect"
import { ServiceHost } from "./host"
import { documentationDownload } from "./permissions"

export async function xdgDocuments(home: string, config: string) {
  const contents = await readFile(join(config, "user-dirs.dirs"), "utf8").catch(() => "")
  const entry = /^XDG_DOCUMENTS_DIR="(.*)"[ \t]*\r?$/m.exec(contents)?.[1]
  if (entry === undefined) return join(home, "Documents")
  if (entry === "$HOME" || entry === "$HOME/") return
  const path = entry.startsWith("$HOME/") ? join(home, entry.slice(6)) : entry
  const documents = path.replace(/\\(["\\$`])/g, "$1")
  return isAbsolute(documents) ? documents : undefined
}

async function documentsDirectory() {
  const home = Global.Path.home
  if (process.platform === "win32") {
    if (process.env.LOGINOM_AI_AGENT_TEST_HOME) return join(home, "Documents")
    const systemRoot = process.env.SystemRoot
    if (!systemRoot || !isAbsolute(systemRoot)) return
    const { stdout } = await promisify(execFile)(
      join(systemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe"),
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        "[Console]::OutputEncoding = [Text.Encoding]::UTF8; [Environment]::GetFolderPath('MyDocuments')",
      ],
      { windowsHide: true, timeout: 5_000 },
    )
    return stdout.trim()
  }
  if (process.platform === "darwin") return join(home, "Documents")
  const config = process.env.XDG_CONFIG_HOME
  return xdgDocuments(home, config && isAbsolute(config) ? config : join(home, ".config"))
}

async function newRunPath(root: string) {
  await mkdir(root, { recursive: true })
  const date = new Date().toISOString().slice(0, 10)
  return join(await realpath(root), `${date} — Документировать пакет-${randomBytes(8).toString("hex")}`)
}

type Copy = { directory: string; filename: string }
type Preparation = {
  signal?: AbortSignal
  reserve?: (copy: Copy) => Promise<void>
  folders?: { documents: typeof documentsDirectory; profile: string }
}

export async function prepareDocumentation(
  input: string | StoredPackage,
  {
    signal,
    reserve,
    folders = { documents: documentsDirectory, profile: Global.Path.data },
  }: Preparation = {},
) {
  signal?.throwIfAborted()
  const source = typeof input === "string" ? await localPackage(input) : undefined
  const filename = typeof input === "string" ? basename(input) : posix.basename(input.path)
  if (typeof input !== "string" && !Schema.is(PackageName)(filename)) throw Error("PACKAGE_DOCS_LGP_REQUIRED")
  const documents = await folders.documents().catch(() => undefined)
  async function create(directory: string, fallback = false) {
    signal?.throwIfAborted()
    await reserve?.({ directory, filename })
    signal?.throwIfAborted()
    try {
      await mkdir(directory, { mode: 0o700 })
      return true
    } catch (error) {
      if (fallback) return false
      throw error
    }
  }

  const preferred = documents && isAbsolute(documents)
    ? await stat(documents)
        .then(() => newRunPath(join(documents, "Loginom AI Agent", "Без проекта")))
        .catch(() => undefined)
    : undefined
  let directory = preferred
  if (!directory || !(await create(directory, true))) {
    directory = await newRunPath(join(folders.profile, "documentation-runs"))
    await create(directory)
  }
  try {
    signal?.throwIfAborted()
    if (source) await copyFile(source, join(directory, filename), constants.COPYFILE_EXCL)
    signal?.throwIfAborted()
    return { directory, filename }
  } catch (error) {
    await discardDocumentation({ directory, filename })
    throw error
  }
}

async function localPackage(packagePath: string) {
  if (!isAbsolute(packagePath) || extname(packagePath).toLowerCase() !== ".lgp")
    throw Error("PACKAGE_DOCS_LGP_REQUIRED")
  const source = await realpath(packagePath)
  if (extname(source).toLowerCase() !== ".lgp" || !(await stat(source)).isFile())
    throw Error("PACKAGE_DOCS_LGP_REQUIRED")
  return source
}

export async function downloadDocumentation(
  ctx: Plugin.Context,
  input: StoredPackage,
  run: { sessionID: string; directory: string; filename: string; language: "ru" | "en" },
  signal: AbortSignal,
) {
  signal.throwIfAborted()
  const russian = run.language === "ru"
  const permission = await ctx.permission.ask({
    sessionID: run.sessionID,
    action: documentationDownload,
    resources: [input.path],
    save: [],
    metadata: { requireUserDecision: true, input: { file: input.path, destination: run.directory } },
  })
  if (permission.effect === "deny") throw Error("PACKAGE_DOCS_DOWNLOAD_DENIED")
  if (permission.effect === "ask") {
    // The wizard's Access screen already collected the user's decision for this copy.
    await ctx.permission.reply({
      sessionID: run.sessionID,
      requestID: permission.id,
      decision: signal.aborted ? "reject" : "once",
      notice: signal.aborted ? undefined : russian
        ? `Разрешено один раз скачать «${run.filename}» из Loginom`
        : `Allowed downloading “${run.filename}” from Loginom once`,
    })
  }
  signal.throwIfAborted()
  const encoded = await ServiceHost.downloadPackage(input, signal)
  signal.throwIfAborted()
  if (typeof encoded !== "string") throw Error("PACKAGE_DOCS_DOWNLOAD_UNAVAILABLE")
  const staging = await mkdtemp(join(run.directory, ".lgp-"))
  const temporary = join(staging, "package")
  try {
    await writeFile(temporary, Buffer.from(encoded, "base64"), { flag: "wx", mode: 0o600, signal })
    signal.throwIfAborted()
    await link(temporary, join(run.directory, run.filename))
  } finally {
    await discardDocumentation({ directory: staging, filename: "package" })
  }
  signal.throwIfAborted()
  await ctx.session.synthetic({
    sessionID: run.sessionID,
    text: "",
    description: russian
      ? `Приложение скачало «${run.filename}» из Loginom`
      : `The app downloaded “${run.filename}” from Loginom`,
    metadata: { noticePlacement: "separate" },
    resume: false,
  })
}

export async function discardDocumentation(copy: Copy) {
  const directory = await realpath(copy.directory).catch(ignoreMissing)
  if (directory === undefined) return
  if (directory !== copy.directory) throw Error("PACKAGE_DOCS_DIRECTORY_CHANGED")
  await unlink(join(copy.directory, copy.filename)).catch(ignoreMissing)
  await rmdir(copy.directory).catch(ignoreMissing)
}

function ignoreMissing(error: unknown) {
  if (!(error instanceof Error) || !("code" in error) || error.code !== "ENOENT") throw error
}
