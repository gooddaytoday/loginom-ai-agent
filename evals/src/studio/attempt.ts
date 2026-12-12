import { constants } from "node:fs"
import { copyFile, lstat, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises"
import { homedir } from "node:os"
import path from "node:path"
import { childEnvironment } from "../child-environment"
import { archiveProfileEvidence } from "../profile-archive"
import { releaseStaleWriter } from "../profile"
import { writerIdentity } from "../process-supervisor"
import { copyName, copyPrompt, originalName, verifyCopy } from "./files-01"
import { installedCli, model, modelTimeoutMs, prepareAgent, ProcessCleanupUnconfirmed, sha256, variant } from "./agent"
import type { Account } from "./agent"
import { scenarioLink, scenarioOpeningPrompt, scenarioRequest, scoreScenarioLink, validScenarioFixture, type GraphObservation } from "./scn-02"
import { fixtureProductSha, removalRequest, sameRemovalFixture, scoreLinkRemoval, validRemovalFixture } from "./scn-03"
import { cloneFixtureProductSha, cloneRequest, cloneSourceName, sameCloneFixture, scoreFilterClone, validCloneFixture } from "./scn-07"

type Settings = { loginom: Account; package_directory: string }
type StudioInput = {
  account: Account; homeFolder: string; folder: string; csv: string; requiredNames: string[]
  scenario?: string; fixtureResources?: string; probe?: boolean; clone?: boolean
}
type StudioResult = {
  version?: string; edition?: string | null; removed?: boolean; requested?: boolean; folderPresent?: boolean
  files?: { name: string; bytes?: string }[]
  graph?: GraphObservation
  probe?: { after: GraphObservation; activity: { wizardOpened: boolean; nodeActivity: boolean } }
}

const inputName = "studio-eval-input.json"

function required(key: string) {
  const value = process.env[key]
  if (!value) throw Error(`${key} is required`)
  return value
}

type StudioAction = "prepare" | "inspect" | "cleanup" | "verify-cleanup"
type FolderCreation = "not-requested" | "unknown" | "confirmed"

async function studio(action: StudioAction, input: StudioInput,
  onCreation?: (creation: FolderCreation) => void, onObservation?: (result: StudioResult) => void) {
  const env = {
    ...childEnvironment(process.env),
    TMPDIR: "/tmp",
    STUDIO_EVAL_PLAYWRIGHT: required("STUDIO_EVAL_PLAYWRIGHT"),
    STUDIO_EVAL_BROWSER: required("STUDIO_EVAL_BROWSER"),
  }
  const proc = Bun.spawn([Bun.which("node") ?? "node", path.join(import.meta.dir, "studio-ui.mjs")], {
    env, stdin: Buffer.from(JSON.stringify({ action, ...input })),
    stdout: "pipe", stderr: "ignore", signal: AbortSignal.timeout(input.clone && action === "prepare" ? 450_000 : 140_000),
  })
  const [code, output] = await Promise.all([proc.exited, new Response(proc.stdout).text()])
  return readStudioResponse(action, code, output, onCreation, onObservation)
}

export function readStudioResponse(action: StudioAction, code: number, output: string,
  onCreation?: (creation: FolderCreation) => void, onObservation?: (result: StudioResult) => void): StudioResult {
  let response
  try {
    response = JSON.parse(output)
  } catch {
    throw Error(`Studio ${action}: no independent UI result (exit ${code})`)
  }
  if (action === "prepare") {
    const creation = response?.folderCreation
    onCreation?.(creation === "confirmed" || creation === "not-requested" ? creation : "unknown")
    if (creation === "confirmed" && response.result) onObservation?.(response.result)
  }
  if (code !== 0 || !response?.result) throw Error(`Studio ${action}: ${response?.error ?? `exit ${code}`}`)
  if (action === "prepare" && response.folderCreation !== "confirmed")
    throw Error("Studio prepare: folder creation was not confirmed")
  return response.result
}

async function readPackage(input: StudioInput, name: string) {
  const result = await studio("inspect", { ...input, csv: "", requiredNames: [name] })
  if (!result.files || typeof result.folderPresent !== "boolean") throw Error("Studio package inventory was not verified")
  const bytes = result.files.find(entry => entry.name === name)?.bytes
  return {
    sha256: bytes ? sha256(Buffer.from(bytes, "base64")) : null,
    backupPresent: result.files.some(entry => entry.name === name.replace(/\.lgp$/u, ".~lgp")),
  }
}

export async function attempt(caseSha: string, caseId: "FILES-01" | "SCN-02" | "SCN-03" | "SCN-07" = "FILES-01", probe = false) {
  const productSha = probe ? null : required("STUDIO_EVAL_PRODUCT_SHA")
  const scenario = caseId !== "FILES-01" ? "scenario.lgp" : undefined
  const withLink = caseId === "SCN-03"
  const clone = caseId === "SCN-07"
  const fixtureSha = clone ? cloneFixtureProductSha : withLink ? fixtureProductSha : undefined
  const report = {
    caseId, area: scenario ? "scenario-canvas" : "storage", caseSha, productSha,
    mode: probe ? "studio-probe" : "product",
    model: probe ? null : model, variant: probe ? null : variant, modelTimeoutSeconds: probe ? null : modelTimeoutMs / 1000,
    startedAt: new Date().toISOString(),
    expected: clone ? { oneClone: true, settingsAndIncomingSourcePreserved: true, originalGraphPreserved: true, packageUnchanged: true } :
      withLink ? { links: [], originalNodesAndPortsPreserved: true, packageUnchanged: true } :
      scenario ? { link: scenarioLink, wizardOpened: false, nodeActivity: false } :
      { names: [originalName, copyName], bothByteIdentical: true, exactCopyPathInFinalReply: true },
    cli: null as { version: string; binarySha256: string } | null,
    studio: null as { version: string; edition: string | null } | null,
    fixtureProduct: null as { sourceCommit: string; version: string; binarySha256: string } | null,
    fixture: null as { folder: string; bytes: number; sha256: string } | null,
    observed: null as {
      folderPresent: boolean; files: { name: string; bytes: number | null; sha256: string | null }[]
      exactCopyPathInFinalReply: boolean; storageTools: string[]; cliExitCode: number; cliErrorCodes: string[]
    } | null,
    scenario: scenario ? {
      before: null as GraphObservation | null,
      opened: null as GraphObservation | null,
      after: null as StudioResult["probe"] | null,
      cli: null as { cliExitCode: number; cliErrorCodes: string[] } | null,
      package: withLink || clone ? {
        before: null as Awaited<ReturnType<typeof readPackage>> | null,
        after: null as Awaited<ReturnType<typeof readPackage>> | null,
      } : undefined,
    } : undefined,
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
    const cli = productSha ? await installedCli(required("STUDIO_EVAL_CLI"), productSha) : undefined
    if (cli) report.cli = { version: cli.version, binarySha256: cli.digest }
    const fixtureCli = fixtureSha ? await installedCli(required(clone ? "STUDIO_EVAL_CLONE_FIXTURE_CLI" : "STUDIO_EVAL_FIXTURE_CLI"), fixtureSha) : undefined
    if (fixtureCli && fixtureSha) report.fixtureProduct = {
      sourceCommit: fixtureSha, version: fixtureCli.version, binarySha256: fixtureCli.digest,
    }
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

    const folder = `${caseId}-${crypto.randomUUID()}`
    const batch = crypto.randomUUID()
    const csv = Buffer.from(clone ? `Score;Batch\r\n24;${batch}\r\n5;${batch}\r\n18;${batch}\r\n` :
      `order,region,amount\r\n${batch},Киров,42.50\r\n`, "utf8")
    const encodedCsv = csv.toString("base64")
    const fullFolder = `/${homeFolder}/${folder}`
    const openingPrompt = withLink || clone
      ? `Открой личный пакет Loginom Studio «${fullFolder}/${scenario}» в режиме редактирования и покажи текущий граф. Пока ничего в нём не меняй.`
      : scenario ? scenarioOpeningPrompt(`${fullFolder}/${scenario}`) : undefined
    const prompt = clone ? cloneRequest : withLink ? removalRequest : scenario ? scenarioRequest : copyPrompt(folder)
    report.fixture = { folder, bytes: csv.length, sha256: sha256(csv) }
    const original = clone ? cloneSourceName : scenario ? "ownership.csv" : originalName
    input = { account: settings.loginom, homeFolder, folder, csv: encodedCsv,
      requiredNames: scenario ? [original] : [original, copyName], scenario, probe, clone,
      fixtureResources: fixtureCli ? path.join(path.dirname(path.dirname(fixtureCli.executable)), "resources/loginom") : undefined }
    let agent
    if (cli) {
      const authFile = required("STUDIO_EVAL_OAUTH")
      const state = path.join(await realpath(homedir()), ".loginom-studio-eval")
      await mkdir(state, { recursive: true, mode: 0o700 })
      const info = await lstat(state)
      if (!info.isDirectory() || info.uid !== process.getuid?.() || (info.mode & 0o077) !== 0)
        throw Error("Studio eval state directory must be private")
      root = await mkdtemp(path.join(state, "attempt-"))
      await writeFile(path.join(root, inputName), JSON.stringify({ prompt, openingPrompt, csv: encodedCsv }), { mode: 0o600, flag: "wx" })
      stage = "prepare installed CLI"
      agent = await prepareAgent(root, cli.executable, settings.loginom, authFile)
    }
    stage = "prepare fixture"
    fixtureState.creation = "unknown"
    const prepared = await studio("prepare", input, creation => { fixtureState.creation = creation }, observation => {
      if (observation.version) report.studio = { version: observation.version, edition: observation.edition ?? null }
      if (report.scenario) {
        report.scenario.before = observation.graph ?? null
        report.scenario.after = observation.probe ?? null
      }
    })
    if (!prepared.version) throw Error("Studio version was not captured")

    if (report.scenario) {
      const validFixture = clone ? (graph: GraphObservation) => validCloneFixture(graph.clone ?? null) :
        withLink ? validRemovalFixture : validScenarioFixture
      if (!prepared.graph || !validFixture(prepared.graph)) throw Error("Studio scenario fixture was not verified")
      if (report.scenario.package && scenario) {
        stage = "verify the initial package on disk"
        report.scenario.package.before = await readPackage(input, scenario)
        if (!report.scenario.package.before.sha256) throw Error("Studio starting package was not downloaded")
      }
      if (probe) {
        if (!prepared.probe) throw Error("Studio scenario observation was not captured")
        const score = scoreScenarioLink(prepared.graph, prepared.probe.after, prepared.probe.activity)
        report.outcome = score.outcome
        report.reasons = score.reasons
      } else {
        stage = "run installed CLI"
        const scenarioReport = report.scenario
        const response = await agent!.scenario(openingPrompt!, prompt, prepared.graph,
          ({ baseline, graph, wizardOpened, nodeActivity }) => {
            if (baseline) scenarioReport.opened = baseline
            if (graph) scenarioReport.after = { after: graph, activity: { wizardOpened, nodeActivity } }
          }, clone ? (saved, opened) => opened.editable === true && sameCloneFixture(saved.clone ?? null, opened.clone ?? null)
            : withLink ? sameRemovalFixture : undefined)
        scenarioReport.cli = { cliExitCode: response.cliExitCode, cliErrorCodes: [] }
        const { baseline, graph, wizardOpened, nodeActivity } = response.observation
        if (!baseline || !graph) throw Error("Studio observer: the final graph was not observed")
        const activity = { wizardOpened, nodeActivity }
        const packageState = scenarioReport.package
        if (packageState?.before && scenario) {
          const live = clone ? scoreFilterClone(baseline.clone ?? null, graph.clone ?? null) : scoreLinkRemoval(baseline, graph, null)
          report.outcome = live.outcome
          report.reasons = live.reasons
          stage = "verify the package on disk after model turn"
          if (report.outcome === "PASS") report.outcome = "ERROR"
          packageState.after = await readPackage(input, scenario)
          const unchanged = packageState.before.sha256 === packageState.after.sha256 &&
            packageState.before.backupPresent === packageState.after.backupPresent
          if (!clone) {
            const score = scoreLinkRemoval(baseline, graph, unchanged)
            report.outcome = score.outcome
            report.reasons = score.reasons
          } else {
            report.outcome = live.outcome
            if (!unchanged) {
              if (report.outcome !== "ERROR") report.outcome = "FAIL"
              report.reasons.push("The package on disk changed")
            }
          }
        } else {
          const score = scoreScenarioLink(baseline, graph, activity)
          report.outcome = score.outcome
          report.reasons = score.reasons
        }
        if (report.outcome === "PASS" && response.cliExitCode !== 0) {
          report.outcome = "ERROR"
          report.reasons.push("The observed CLI turn ended with a nonzero exit")
        }
      }
    } else {
      stage = "run installed CLI"
      const response = await agent!.run(prompt)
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
    }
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
      const idleWriter = await writerIdentity(profile)
      if (idleWriter) await releaseStaleWriter(profile, idleWriter)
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
