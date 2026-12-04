import { mkdtemp, rm } from "node:fs/promises"
import path from "node:path"
import { childEnvironment } from "../child-environment"
import { copyName, originalName, verifyCopy } from "./files-01"
import { installedCli, model, prepareAgent, sha256, variant } from "./agent"
import type { Account } from "./agent"

type Settings = { loginom: Account; package_directory: string }
type StudioInput = { account: Account; homeFolder: string; folder: string; csv: string; requiredNames: string[] }
type StudioResult = {
  version?: string; edition?: string | null; removed?: boolean
  files?: { name: string; bytes?: string }[]
}

function required(key: string) {
  const value = process.env[key]
  if (!value) throw Error(`${key} is required`)
  return value
}

async function studio(action: "prepare" | "inspect" | "cleanup", input: StudioInput): Promise<StudioResult> {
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
  let response
  try {
    response = JSON.parse(output)
  } catch {
    throw Error(`Studio ${action}: no independent UI result (exit ${code})`)
  }
  if (code !== 0 || !response.result) throw Error(`Studio ${action}: ${response.error ?? `exit ${code}`}`)
  return response.result
}

export async function attempt(caseSha: string) {
  const productSha = required("STUDIO_EVAL_PRODUCT_SHA")
  const report = {
    caseId: "FILES-01", area: "storage", caseSha, productSha, model, variant,
    startedAt: new Date().toISOString(),
    expected: { names: [originalName, copyName], bothByteIdentical: true, exactCopyPathInFinalReply: true },
    cli: null as { version: string; binarySha256: string } | null,
    studio: null as { version: string; edition: string | null } | null,
    fixture: null as { folder: string; bytes: number; sha256: string } | null,
    observed: null as {
      files: { name: string; bytes: number | null; sha256: string | null }[]
      exactCopyPathInFinalReply: boolean; storageTools: string[]; cliExitCode: number; cliErrorCodes: string[]
    } | null,
    outcome: "ERROR" as "PASS" | "FAIL" | "ERROR",
    reasons: [] as string[],
    cleanup: { studioFolder: null as boolean | null, localAttempt: null as boolean | null },
  }

  let input: StudioInput | undefined
  let root: string | undefined
  let stage = "preflight"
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

    root = await mkdtemp("/tmp/loginom-studio-eval-")
    const folder = `FILES-01-${crypto.randomUUID()}`
    const csv = Buffer.from(`order,region,amount\r\n${crypto.randomUUID()},Киров,42.50\r\n`, "utf8")
    const fullFolder = `/${homeFolder}/${folder}`
    report.fixture = { folder, bytes: csv.length, sha256: sha256(csv) }
    const agent = await prepareAgent(root, cli.executable, settings.loginom, required("STUDIO_EVAL_OAUTH"))
    input = { account: settings.loginom, homeFolder, folder, csv: csv.toString("base64"), requiredNames: [originalName, copyName] }
    stage = "prepare fixture"
    const prepared = await studio("prepare", input)
    if (!prepared.version) throw Error("Studio version was not captured")
    report.studio = { version: prepared.version, edition: prepared.edition ?? null }

    stage = "run installed CLI"
    const response = await agent(`Текущая папка в Studio: \`${fullFolder}\`.\n\nСкопируй sales.csv в той же папке, оставь оригинал на месте`)
    stage = "read back independently"
    const observed = await studio("inspect", { ...input, csv: "" })
    if (!observed.files) throw Error("Studio did not return the folder contents")
    const files = observed.files.map(({ name, bytes }) => ({
      name, bytes: bytes === undefined ? undefined : Buffer.from(bytes, "base64"),
    }))
    const reasons = verifyCopy(csv, fullFolder, files, response.reply)
    report.observed = {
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
    report.reasons.push(`${stage}: ${safeError(error)}`)
  } finally {
    if (input) {
      // A failure after the create click can leave the folder behind.
      try {
        report.cleanup.studioFolder = (await studio("cleanup", { ...input, csv: "" })).removed === true
      } catch (error) {
        report.cleanup.studioFolder = false
        report.reasons.push(safeError(error))
      }
    }
    if (root) report.cleanup.localAttempt = await rm(root, { force: true, recursive: true }).then(() => true, () => false)
    if (report.cleanup.localAttempt === false) report.reasons.push("local attempt cleanup failed")
    if (Object.values(report.cleanup).includes(false)) report.outcome = "ERROR"
  }
  return { ...report, finishedAt: new Date().toISOString() }
}

function safeError(error: unknown) {
  if (!(error instanceof Error)) return "unclassified error"
  // Keep runtime-local paths, process arguments and credentials out of evidence.
  return error.message.startsWith("Studio ") || error.message.startsWith("STUDIO_EVAL_") ||
    /^(?:OAuth:|loginom setup:|model:|Изоляция eval:)/u.test(error.message) || error.message === "Studio version was not captured"
    ? error.message.replace(/https?:\/\/[^\s,]+/gu, "[redacted endpoint]")
    : `infrastructure error (${error.name})`
}
