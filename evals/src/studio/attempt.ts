import { constants } from "node:fs"
import { copyFile, lstat, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises"
import { homedir } from "node:os"
import path from "node:path"
import { childEnvironment } from "../child-environment"
import { archiveProfileEvidence } from "../profile-archive"
import { copyName, copyPrompt, originalName, verifyCopy } from "./files-01"
import { installedCli, model, modelTimeoutMs, prepareAgent, ProcessCleanupUnconfirmed, sha256, variant } from "./agent"
import type { Account } from "./agent"

type Settings = { loginom: Account; package_directory: string }
type StudioInput = { account: Account; homeFolder: string; folder: string; csv: string; requiredNames: string[] }
type StudioResult = {
  version?: string; edition?: string | null; removed?: boolean; requested?: boolean; folderPresent?: boolean
  files?: { name: string; bytes?: string }[]
}

const inputName = "studio-eval-input.json"

function required(key: string) {
  const value = process.env[key]
  if (!value) throw Error(`${key} is required`)
  return value
}

type StudioAction = "prepare" | "inspect" | "cleanup" | "verify-cleanup"
type FolderCreation = "not-requested" | "unknown" | "confirmed"

async function studio(action: StudioAction, input: StudioInput, onCreation?: (creation: FolderCreation) => void) {
  const env = {
    ...childEnvironment(process.env),
    TMPDIR: "/tmp",
    STUDIO_EVAL_PLAYWRIGHT: required("STUDIO_EVAL_PLAYWRIGHT"),
    STUDIO_EVAL_BROWSER: required("STUDIO_EVAL_BROWSER"),
  }
  const proc = Bun.spawn([Bun.which("node") ?? "node", path.join(import.meta.dir, "studio-ui.mjs")], {
    env, stdin: Buffer.from(JSON.stringify({ action, ...input })),
    stdout: "pipe", stderr: "ignore", signal: AbortSignal.timeout(140_000),
  })
  const [code, output] = await Promise.all([proc.exited, new Response(proc.stdout).text()])
  return readStudioResponse(action, code, output, onCreation)
}

export function readStudioResponse(action: StudioAction, code: number, output: string, onCreation?: (creation: FolderCreation) => void): StudioResult {
  let response
  try {
    response = JSON.parse(output)
  } catch {
    throw Error(`Studio ${action}: no independent UI result (exit ${code})`)
  }
  if (action === "prepare") {
    const creation = response?.folderCreation
    onCreation?.(creation === "confirmed" || creation === "not-requested" ? creation : "unknown")
  }
  if (code !== 0 || !response?.result) throw Error(`Studio ${action}: ${response?.error ?? `exit ${code}`}`)
  if (action === "prepare" && response.folderCreation !== "confirmed")
    throw Error("Studio prepare: folder creation was not confirmed")
  return response.result
}

export async function attempt(caseSha: string) {
  const productSha = required("STUDIO_EVAL_PRODUCT_SHA")
  const report = {
    caseId: "FILES-01", area: "storage", caseSha, productSha, model, variant, modelTimeoutSeconds: modelTimeoutMs / 1000,
    startedAt: new Date().toISOString(),
    expected: { names: [originalName, copyName], bothByteIdentical: true, exactCopyPathInFinalReply: true },
    cli: null as { version: string; binarySha256: string } | null,
    studio: null as { version: string; edition: string | null } | null,
    fixture: null as { folder: string; bytes: number; sha256: string } | null,
    observed: null as {
      folderPresent: boolean; files: { name: string; bytes: number | null; sha256: string | null }[]
      exactCopyPathInFinalReply: boolean; storageTools: string[]; cliExitCode: number; cliErrorCodes: string[]
    } | null,
    outcome: "ERROR" as "PASS" | "FAIL" | "ERROR",
    reasons: [] as string[],
    cleanup: { studioFolder: null as boolean | null, localAttempt: null as boolean | null },
  }

  let input: StudioInput | undefined
  const fixtureState: { creation: FolderCreation } = { creation: "not-requested" }
  let root: string | undefined
  let stage = "preflight"
  let unconfirmed: ProcessCleanupUnconfirmed | undefined
  let archive: string | undefined
  let recovery: { localAttemptId: string; receipt: string | null } | undefined
  try {
    const cli = await installedCli(required("STUDIO_EVAL_CLI"), productSha)
    report.cli = { version: cli.version, binarySha256: cli.digest }
    const settings = await Bun.file(required("STUDIO_EVAL_ACCOUNT")).json().catch(() => {
      throw Error("STUDIO_EVAL_ACCOUNT must be a readable JSON account file")
    }) as Settings
    if (typeof settings?.package_directory !== "string" ||
      ![settings.loginom?.url, settings.loginom?.username, settings.loginom?.password]
        .every(value => typeof value === "string" && value.length > 0))
      throw Error("STUDIO_EVAL_ACCOUNT is missing loginom or package_directory settings")
    const homeFolder = settings.package_directory.replace(/^\/+|\/+$/g, "")
    if (!homeFolder || /[/>\\]/.test(homeFolder) || homeFolder === ".." || homeFolder === ".")
      throw Error("STUDIO_EVAL_ACCOUNT must name a single private top-level folder")

    const authFile = required("STUDIO_EVAL_OAUTH")
    const state = path.join(await realpath(homedir()), ".loginom-studio-eval")
    await mkdir(state, { recursive: true, mode: 0o700 })
    const info = await lstat(state)
    if (!info.isDirectory() || info.uid !== process.getuid?.() || (info.mode & 0o077) !== 0)
      throw Error("Studio eval state directory must be private")
    root = await mkdtemp(path.join(state, "attempt-"))
    const folder = `FILES-01-${crypto.randomUUID()}`
    const csv = Buffer.from(`order,region,amount\r\n${crypto.randomUUID()},Киров,42.50\r\n`, "utf8")
    const prompt = copyPrompt(folder)
    const encodedCsv = csv.toString("base64")
    await writeFile(path.join(root, inputName), JSON.stringify({ prompt, csv: encodedCsv }), { mode: 0o600, flag: "wx" })
    const fullFolder = `/${homeFolder}/${folder}`
    report.fixture = { folder, bytes: csv.length, sha256: sha256(csv) }
    const agent = await prepareAgent(root, cli.executable, settings.loginom, authFile)
    input = { account: settings.loginom, homeFolder, folder, csv: encodedCsv, requiredNames: [originalName, copyName] }
    stage = "prepare fixture"
    fixtureState.creation = "unknown"
    const prepared = await studio("prepare", input, creation => { fixtureState.creation = creation })
    if (!prepared.version) throw Error("Studio version was not captured")
    report.studio = { version: prepared.version, edition: prepared.edition ?? null }

    stage = "run installed CLI"
    const response = await agent(prompt)
    stage = "read back independently"
    const observed = await studio("inspect", { ...input, csv: "" })
    if (!observed.files || typeof observed.folderPresent !== "boolean")
      throw Error("Studio did not return a verified folder observation")
    const files = observed.files.map(({ name, bytes }) => ({
      name, bytes: bytes === undefined ? undefined : Buffer.from(bytes, "base64"),
    }))
    const reasons = verifyCopy(csv, fullFolder, files, response.reply, observed.folderPresent)
    report.observed = {
      folderPresent: observed.folderPresent,
      files: files.map(({ name, bytes }) => ({
        name: name === originalName || name === copyName ? name : "[unexpected entry]",
        bytes: bytes?.length ?? null, sha256: bytes ? sha256(bytes) : null,
      })),
      exactCopyPathInFinalReply: !reasons.includes("copy path missing from final reply"),
      storageTools: response.storageTools,
      cliExitCode: response.cliExitCode,
      cliErrorCodes: response.cliErrorCodes,
    }
    report.outcome = reasons.length ? "FAIL" : "PASS"
    report.reasons = reasons
  } catch (error) {
    if (error instanceof ProcessCleanupUnconfirmed) unconfirmed = error
    report.reasons.push(`${stage}: ${safeError(error)}`)
  } finally {
    const owned = fixtureState.creation === "confirmed" ? input : undefined
    const settled = await settleAttemptResources(root,
      owned ? async () => {
        if (!(await studio("cleanup", owned)).requested) return false
        return (await studio("verify-cleanup", { ...owned, csv: "" })).removed === true
      } : undefined,
      unconfirmed, owned?.folder)
    report.cleanup = settled.cleanup
    if (fixtureState.creation === "unknown") {
      report.cleanup.studioFolder = false
      report.reasons.push("Studio folder creation unconfirmed; automatic cleanup skipped")
    }
    archive = settled.archive
    recovery = settled.recovery
    report.reasons.push(...settled.reasons)
    report.outcome = verdictAfterCleanup(report.outcome, report.cleanup)
  }
  return { ...report, archive, recovery, finishedAt: new Date().toISOString() }
}

export async function settleAttemptResources(
  root: string | undefined,
  cleanupStudio: (() => Promise<boolean>) | undefined,
  unconfirmed?: ProcessCleanupUnconfirmed,
  studioFolder?: string,
) {
  const cleanup = { studioFolder: null as boolean | null, localAttempt: null as boolean | null }
  const reasons: string[] = []
  if (unconfirmed && root) {
    cleanup.localAttempt = false
    if (cleanupStudio) cleanup.studioFolder = false
    const file = "process-recovery.json"
    const receipt = await writeFile(path.join(root, file), JSON.stringify({
      stage: unconfirmed.stage, studioFolder, profile: "profile", registration: "profile.process-group",
      processCleanup: unconfirmed.receipt,
    }), { mode: 0o600, flag: "wx" }).then(() => file, () => null)
    if (!receipt) reasons.push("Could not save process recovery receipt")
    return { cleanup, reasons, recovery: { localAttemptId: path.basename(root), receipt } }
  }
  let archive: string | undefined
  if (root) {
    const profile = path.join(root, "profile")
    const attemptId = path.basename(root)
    const history = path.join(path.dirname(root), "history")
    const destination = path.join(history, attemptId)
    const journal = path.join(path.dirname(root), "archive-journals", `${attemptId}.json`)
    try {
      await mkdir(history, { recursive: true, mode: 0o700 })
      const info = await lstat(history)
      if (!info.isDirectory() || info.uid !== process.getuid?.() || (info.mode & 0o777) !== 0o700)
        throw Error("Studio eval history directory must be private")
      await Promise.all([destination, path.dirname(journal)].map(directory => mkdir(directory, { recursive: true, mode: 0o700 })))
      // A recorded intent owns this input, which may already have moved to the archive.
      if (!(await Bun.file(journal).exists())) {
        const original = path.join(root, inputName)
        const staged = path.join(profile, inputName)
        await copyFile(original, staged, constants.COPYFILE_EXCL).catch(async (error: NodeJS.ErrnoException) => {
          if (error.code !== "EEXIST" || !(await lstat(staged)).isFile()) throw error
          const [source, existing] = await Promise.all([readFile(original), readFile(staged)])
          if (!source.equals(existing)) throw error
        })
      }
      archive = path.basename((await archiveProfileEvidence(profile, destination, journal)).archive)
    } catch (error) {
      cleanup.localAttempt = false
      if (cleanupStudio) cleanup.studioFolder = false
      reasons.push(`local attempt archive failed: ${safeError(error)}`)
      return { cleanup, reasons, recovery: { localAttemptId: path.basename(root), receipt: null } }
    }
  }
  if (cleanupStudio) {
    try {
      cleanup.studioFolder = await cleanupStudio()
      if (!cleanup.studioFolder) reasons.push("Studio cleanup absence was not confirmed")
    } catch (error) {
      cleanup.studioFolder = false
      reasons.push(safeError(error))
    }
  }
  if (root) cleanup.localAttempt = await rm(root, { force: true, recursive: true }).then(() => true, () => false)
  if (cleanup.localAttempt === false) reasons.push("local attempt cleanup failed")
  return { cleanup, reasons, archive }
}

export function verdictAfterCleanup(verdict: "PASS" | "FAIL" | "ERROR", cleanup: {
  studioFolder: boolean | null; localAttempt: boolean | null
}) {
  return verdict === "PASS" && Object.values(cleanup).includes(false) ? "ERROR" : verdict
}

function safeError(error: unknown) {
  if (!(error instanceof Error)) return "unclassified error"
  // Keep runtime-local paths, process arguments and credentials out of evidence.
  return error.message.startsWith("Studio ") || error.message.startsWith("STUDIO_EVAL_") ||
    /^(?:OAuth:|loginom setup:|model:|Изоляция eval:)/u.test(error.message) || error.message === "Studio version was not captured"
    ? error.message.replace(/https?:\/\/[^\s,]+/gu, "[redacted endpoint]")
    : `infrastructure error (${error.name})`
}
