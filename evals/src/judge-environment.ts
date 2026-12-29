import path from "node:path"
import { lstat, mkdtemp } from "node:fs/promises"
import type { EvalConfig } from "./config"
import { EvalFailure } from "./fail"
import { acquireJudgeLease, globalLockRoot, writeLeaseReceipt } from "./lease"
import { loadJudgeEnvironment } from "./slots"
import { finishPendingJudge, readPendingJudge, rejudge, requireRejudgeRunDirectory } from "./rejudge"
import { calibrate } from "./calibrate"
import { checkRunnerAuth, UnverifiedRunnerAuth } from "./runner-auth"

export async function runOfflineJudge(config: EvalConfig, lockRoot = globalLockRoot, pendingResult?: string) {
  if (!config.slotsFile || (config.judgeOnly === undefined && !config.calibrate))
    throw new EvalFailure("OFFLINE_JUDGE_MODE", 2)
  if (pendingResult) {
    const pending = await readPendingJudge(config, pendingResult)
    if (pending.complete) return { code: pending.result.judge_cleanup_unconfirmed ? 1 : 0, runDir: pending.runDir, judgeCleanupConfirmed: !pending.result.judge_cleanup_unconfirmed }
  }
  const environment = await loadJudgeEnvironment(config.slotsFile)
  const checkPrivateAuth = async () => {
    if (path.basename(config.judge.command[0] ?? "") !== "codex") return
    const auth = path.join(environment.codexHome, "auth.json")
    const info = await lstat(auth).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return undefined
      throw new EvalFailure("JUDGE_AUTH_PRIVATE", 2)
    })
    if (!info) throw new EvalFailure(`Нет входа Codex: отсутствует ${auth}. Выполните: codex login`, 2)
    if (!info.isFile() || info.uid !== process.getuid?.() || info.nlink !== 1 || (info.mode & 0o777) !== 0o600)
      throw new EvalFailure("JUDGE_AUTH_PRIVATE", 2)
  }
  if (!environment.runnerAuthBinding) await checkPrivateAuth()
  if (config.judgeOnly !== undefined && !pendingResult) await requireRejudgeRunDirectory(config.resultsDir, config.judgeOnly)
  const directory = await mkdtemp(path.join(environment.stateDir, "judge-command-"))
  const commandId = crypto.randomUUID()
  const journal = path.join(directory, "journal.json")
  const record = { version: 2, kind: "offline-judge-command", commandId }
  await writeLeaseReceipt(journal, { ...record, state: "intent" })
  const lease = await acquireJudgeLease({ codexHome: environment.codexHome, journal, commandId, lockRoot })
  const scoped: EvalConfig = { ...config, judge: { ...config.judge,
    systemd: config.judge.systemd || path.basename(config.judge.command[0] ?? "") === "codex",
    env: { ...config.judge.env, CODEX_HOME: environment.codexHome } } }
  let released = false
  let runDir: string | null = null
  const recordRunDirectory = async (directory: string) => {
    runDir = directory
    await writeLeaseReceipt(journal, { ...record, state: "running", runDir })
  }
  const release = async (reason: string) => {
    const proof = path.join(directory, "cleanup.json")
    await writeLeaseReceipt(proof, { version: 2, status: "confirmed", reason,
      key: lease.reservation.key, token: lease.reservation.token, revision: lease.reservation.revision, runDir })
    await lease.release(proof)
    released = true
    await writeLeaseReceipt(journal, { ...record, state: "released", runDir })
  }
  try {
    if (environment.runnerAuthBinding) {
      try {
        await checkRunnerAuth("judge", environment.runnerAuthBinding, environment.codexHome)
        await checkPrivateAuth()
      } catch (error) {
        if (!(error instanceof UnverifiedRunnerAuth)) await release("judge-command-not-started")
        throw error
      }
    }
    const result = pendingResult ? await finishPendingJudge(scoped, pendingResult, recordRunDirectory)
      : scoped.judgeOnly === undefined ? await calibrate(scoped, undefined, recordRunDirectory) : await rejudge(scoped, scoped.judgeOnly, recordRunDirectory)
    runDir = result.runDir
    if (!result.judgeCleanupConfirmed) {
      await writeLeaseReceipt(journal, { ...record, state: "quarantined", runDir: result.runDir })
      return { ...result, code: 1 }
    }
    await release("judge-processes-confirmed")
    return result
  } catch (error) {
    if (!released) await writeLeaseReceipt(journal, { ...record,
      state: "quarantined", reason: "command-failed", runDir })
    throw error
  } finally { await lease.close() }
}
