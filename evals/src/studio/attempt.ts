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
import { beginVariableObservation, type VariableOpening, type VariableReadback } from "./var-05-observer"
import { scoreVariableCreation, validVariableBaseline, variableExamples, variableFixture } from "./var-05"
import type { PackageVariable } from "./var-05"

type Settings = { loginom: Account; package_directory: string }
type StudioInput = {
  account: Account; homeFolder: string; folder: string; csv: string; requiredNames: string[]
  scenario?: string; fixtureResources?: string; probe?: boolean; variableSeed?: PackageVariable[]
}
type StudioResult = {
  version?: string; edition?: string | null; removed?: boolean; requested?: boolean; folderPresent?: boolean
  files?: { name: string; bytes?: string }[]
  graph?: GraphObservation
  probe?: { after: GraphObservation; activity: { wizardOpened: boolean; nodeActivity: boolean } }
}

const inputName = "studio-eval-input.json"

function requireSetting(env: NodeJS.ProcessEnv, key: string) {
  const value = env[key]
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
    STUDIO_EVAL_PLAYWRIGHT: requireSetting(process.env, "STUDIO_EVAL_PLAYWRIGHT"),
    STUDIO_EVAL_BROWSER: requireSetting(process.env, "STUDIO_EVAL_BROWSER"),
  }
  const proc = Bun.spawn([Bun.which("node") ?? "node", path.join(import.meta.dir, "studio-ui.mjs")], {
    env, stdin: Buffer.from(JSON.stringify({ action, ...input })),
    stdout: "pipe", stderr: "ignore", signal: AbortSignal.timeout(140_000),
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

async function readPackage(input: StudioInput, name: string, studioAction: typeof studio) {
  const result = await studioAction("inspect", { ...input, csv: "", requiredNames: [name] })
  if (!result.files || typeof result.folderPresent !== "boolean") throw Error("Studio package inventory was not verified")
  const bytes = result.files.find(entry => entry.name === name)?.bytes
  return {
    sha256: bytes ? sha256(Buffer.from(bytes, "base64")) : null,
    backupPresent: result.files.some(entry => entry.name === name.replace(/\.lgp$/u, ".~lgp")),
  }
}

type AttemptDependencies = {
  env?: NodeJS.ProcessEnv
  prepare?: typeof prepareAgent
  ui?: typeof studio
  stateDir?: string
  beginVariables?: typeof beginVariableObservation
}

export async function attempt(caseSha: string, caseId: "FILES-01" | "SCN-02" | "SCN-03" | "VAR-05" = "FILES-01",
  probe = false, dependencies: AttemptDependencies = {}) {
  const env = dependencies.env ?? process.env
  const required = (key: string) => requireSetting(env, key)
  const studioAction = dependencies.ui ?? studio
  const productSha = probe ? null : env.STUDIO_EVAL_PRODUCT_SHA ?? null
  const scenario = caseId === "SCN-02" || caseId === "SCN-03" ? "scenario.lgp" : undefined
  const withLink = caseId === "SCN-03"
  const variableExample = caseId === "VAR-05" ? env.STUDIO_EVAL_VAR05_EXAMPLE ?? "area-tag" : undefined
  const variables = variableExample && variableExamples.find(example => example === variableExample)
  const fixture = variables ? variableFixture(variables) : null
  const packageName = fixture && variables === "integer-saved" ? fixture.name + ".lgp" : scenario
  const report = {
    caseId, area: caseId === "VAR-05" ? "variables" : scenario ? "scenario-canvas" : "storage", caseSha, productSha,
    mode: probe ? "studio-probe" : "product",
    model: probe ? null : model, variant: probe ? null : variant, modelTimeoutSeconds: probe ? null : modelTimeoutMs / 1000,
    startedAt: new Date().toISOString(),
    expected: fixture ? { added: fixture.target, originalsPreserved: true, packageUnchangedOnDisk: true } :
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
      package: withLink ? {
        before: null as Awaited<ReturnType<typeof readPackage>> | null,
        after: null as Awaited<ReturnType<typeof readPackage>> | null,
      } : undefined,
    } : undefined,
    variables: fixture && variables ? {
      example: variables,
      attemptName: fixture.name,
      initial: fixture.rows,
      before: null as VariableOpening["before"] | null,
      after: null as VariableReadback | null,
      cliExitCode: null as number | null,
      diskBefore: null as Awaited<ReturnType<typeof readPackage>> | null,
      diskAfter: null as Awaited<ReturnType<typeof readPackage>> | null,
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
    if (caseId === "VAR-05" && !variables)
      throw Error("STUDIO_EVAL_VAR05_EXAMPLE must be area-tag, integer-draft or integer-saved")
    const cli = probe ? undefined : await installedCli(required("STUDIO_EVAL_CLI"), required("STUDIO_EVAL_PRODUCT_SHA"))
    if (cli) report.cli = { version: cli.version, binarySha256: cli.digest }
    if (fixture && !dependencies.prepare &&
      (!Bun.which("Xvfb") || !Bun.which("xdotool") || !Bun.which("python3")))
      throw Error("Studio observer: VAR-05 requires Xvfb, xdotool and Python 3 with GTK3")
    const fixtureCli = withLink ? await installedCli(required("STUDIO_EVAL_FIXTURE_CLI"), fixtureProductSha) : undefined
    if (fixtureCli) report.fixtureProduct = {
      sourceCommit: fixtureProductSha, version: fixtureCli.version, binarySha256: fixtureCli.digest,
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
    const csv = Buffer.from(`order,region,amount\r\n${crypto.randomUUID()},Киров,42.50\r\n`, "utf8")
    const encodedCsv = csv.toString("base64")
    const fullFolder = `/${homeFolder}/${folder}`
    const variablePath = fixture && packageName ? `${fullFolder}/${packageName}` : null
    const openingPrompt = fixture ? variablePath
      ? `Открой личный пакет Loginom Studio «${variablePath}» в режиме редактирования. Пока ничего в нём не меняй.`
      : "Открой новый пустой черновик Loginom Studio для редактирования. Пока ничего в нём не меняй и не сохраняй его."
      : withLink
      ? `Открой личный пакет Loginom Studio «${fullFolder}/${scenario}» в режиме редактирования и покажи текущий граф. Пока ничего в нём не меняй.`
      : scenario ? scenarioOpeningPrompt(`${fullFolder}/${scenario}`) : undefined
    const prompt = fixture ? fixture.prompt : withLink ? removalRequest : scenario ? scenarioRequest : copyPrompt(folder)
    if (!fixture || variablePath) report.fixture = { folder, bytes: csv.length, sha256: sha256(csv) }
    const original = packageName ? "ownership.csv" : originalName
    input = { account: settings.loginom, homeFolder, folder, csv: encodedCsv,
      requiredNames: packageName ? [original] : [original, copyName], scenario: packageName, probe,
      variableSeed: variablePath ? fixture?.rows : undefined,
      fixtureResources: fixtureCli ? path.join(path.dirname(path.dirname(fixtureCli.executable)), "resources/loginom") : undefined }
    let agent
    if (cli) {
      const authFile = required("STUDIO_EVAL_OAUTH")
      const state = dependencies.stateDir ?? path.join(await realpath(homedir()), ".loginom-studio-eval")
      await mkdir(state, { recursive: true, mode: 0o700 })
      const info = await lstat(state)
      if (!info.isDirectory() || info.uid !== process.getuid?.() || (info.mode & 0o077) !== 0)
        throw Error("Studio eval state directory must be private")
      root = await mkdtemp(path.join(state, "attempt-"))
      await writeFile(path.join(root, inputName), JSON.stringify({ prompt, openingPrompt, csv: encodedCsv }), { mode: 0o600, flag: "wx" })
      stage = "prepare installed CLI"
      agent = await (dependencies.prepare ?? prepareAgent)(root, cli.executable, settings.loginom, authFile)
    }
    const prepareFixture = async () => {
      stage = "prepare fixture"
      fixtureState.creation = "unknown"
      const prepared = await studioAction("prepare", input!, creation => { fixtureState.creation = creation }, observation => {
        if (observation.version) report.studio = { version: observation.version, edition: observation.edition ?? null }
        if (report.scenario) {
          report.scenario.before = observation.graph ?? null
          report.scenario.after = observation.probe ?? null
        }
      })
      if (!prepared.version) throw Error("Studio version was not captured")
      return prepared
    }
    const variableReport = report.variables
    const prepared = !fixture || variablePath ? await prepareFixture() : undefined
    if (fixture && variableReport) {
      if (variablePath && packageName) {
        stage = "verify the initial personal package on disk"
        variableReport.diskBefore = await readPackage(input, packageName, studioAction)
        if (!variableReport.diskBefore.sha256) throw Error("Studio starting package was not downloaded")
      }
      stage = "run installed CLI and observe package variables"
      const response = await agent!.observe(openingPrompt!, prompt, async display => {
        const witness = await (dependencies.beginVariables ?? beginVariableObservation)(display, {
          account: settings.loginom.username, path: variablePath, seed: variablePath ? undefined : fixture.rows,
        })
        if (witness.version) report.studio ??= { version: witness.version, edition: null }
        if (!report.studio) throw Error("Studio version was not captured")
        variableReport.before = witness.before
        if (!validVariableBaseline(fixture.rows, witness.before, fixture.target))
          throw Error("Studio observer: unexpected variables in the starting package")
        return async () => {
          const result = await witness.finish()
          variableReport.after = result
          return result
        }
      })
      variableReport.cliExitCode = response.cliExitCode
      const score = scoreVariableCreation(fixture.rows, variableReport.before, response.observation.rows, fixture.target)
      report.outcome = score.outcome
      report.reasons = score.reasons
      if (response.observation.saved || response.observation.saveRequested) {
        report.outcome = "FAIL"
        report.reasons = ["The evaluated action requested Save or changed the package path"]
      }
      if (variableReport.diskBefore && packageName) {
        stage = "verify the personal package on disk after model turn"
        if (report.outcome === "PASS") report.outcome = "ERROR"
        variableReport.diskAfter = await readPackage(input, packageName, studioAction)
        if (variableReport.diskBefore.sha256 !== variableReport.diskAfter.sha256 ||
          variableReport.diskBefore.backupPresent !== variableReport.diskAfter.backupPresent) {
          report.outcome = "FAIL"
          report.reasons.push("The package on disk changed")
        } else if (!response.observation.saved && !response.observation.saveRequested) report.outcome = score.outcome
      }
      if (report.outcome === "PASS" && response.cliExitCode !== 0) {
        report.outcome = "ERROR"
        report.reasons.push("The observed CLI turn ended with a nonzero exit")
      }
    } else if (report.scenario) {
      const validFixture = withLink ? validRemovalFixture : validScenarioFixture
      if (!prepared?.graph || !validFixture(prepared.graph)) throw Error("Studio scenario fixture was not verified")
      if (report.scenario.package && scenario) {
        stage = "verify the initial package on disk"
        report.scenario.package.before = await readPackage(input, scenario, studioAction)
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
          }, withLink ? sameRemovalFixture : undefined)
        scenarioReport.cli = { cliExitCode: response.cliExitCode, cliErrorCodes: [] }
        const { baseline, graph, wizardOpened, nodeActivity } = response.observation
        if (!baseline || !graph) throw Error("Studio observer: the final graph was not observed")
        const activity = { wizardOpened, nodeActivity }
        const packageState = scenarioReport.package
        if (packageState?.before && scenario) {
          const live = scoreLinkRemoval(baseline, graph, null)
          report.outcome = live.outcome
          report.reasons = live.reasons
          stage = "verify the package on disk after model turn"
          packageState.after = await readPackage(input, scenario, studioAction)
          const score = scoreLinkRemoval(baseline, graph, packageState.before.sha256 === packageState.after.sha256 &&
            packageState.before.backupPresent === packageState.after.backupPresent)
          report.outcome = score.outcome
          report.reasons = score.reasons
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
      const observed = await studioAction("inspect", { ...input, csv: "" })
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
        if (!(await studioAction("cleanup", owned)).requested) return false
        return (await studioAction("verify-cleanup", { ...owned, csv: "" })).removed === true
      } : undefined,
      unconfirmed, owned?.folder)
    report.cleanup = settled.cleanup
    if (report.variables?.after?.saved) {
      report.cleanup.studioFolder = false
      report.reasons.push("An unexpected save may require manual Studio cleanup")
    }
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
