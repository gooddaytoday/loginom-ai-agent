import path from "node:path"
import type { AttemptResult, RunSummary } from "./report"
import type { SlotDefinition } from "./slots"
import { evalsRoot } from "./config"
import { checkOracle } from "./oracle"
import { readdir } from "node:fs/promises"
import { checkNodeXml, readNodeXml } from "./node-xml"
import { checkNodeEvidence } from "./node-evidence"
import { coverageCaseIds, crossTableChecks, nodeCaseIds, warehouseNodeCase } from "./node-cases"
import { collectNodeNativeEvidence } from "./node-native"
import { collectTextImportEvidence, textImportIds, textImportChecks, validateTextImportAttempt } from "./text-import"
import { confirmedProfileArchive } from "./profile-archive"
import { genericNodeCaseIds, genericNodeChecks, validateGenericNodeArtifacts } from "./generic-node-evals"

type NodeTask = { id: string; requires_save?: boolean; checklist: { id: string; required?: boolean; requires_run?: boolean }[] }
type NodeSlot = Pick<SlotDefinition, "id" | "profileDir" | "historyDir">

export function nodeCaseChecks(id: string) {
  if (genericNodeCaseIds.includes(id)) return genericNodeChecks
  if (textImportIds.includes(id)) return textImportChecks
  if ((nodeCaseIds as readonly string[]).includes(id)) return crossTableChecks
}

export function requireNodeCaseChecks(id: string) {
  const checks = nodeCaseChecks(id)
  if (!checks) throw Error(`unsupported node case: ${id}`)
  return checks
}

export async function assessNodeAttempt(input: { runDir: string; taskId: string; tasksDir: string;
  slot?: NodeSlot }) {
  const errors: string[] = [], failures: string[] = []
  const prefix = `${input.taskId}#1:`
  const directory = path.join(input.runDir, input.taskId, "1")
  let result: AttemptResult | undefined
  try {
    const task = await Bun.file(path.join(input.tasksDir, input.taskId, "task.json")).json() as NodeTask
    if (task.id !== input.taskId) throw Error("node task identity differs")
    const checks = requireNodeCaseChecks(task.id)
    for (const item of task.checklist)
      if (item.required && !checks.includes(item.id))
        throw Error(`unknown required ID: ${item.id}`)
    result = await Bun.file(path.join(directory, "result.json")).json() as AttemptResult
    assertNodeResult(result, task.id)
    await assertNodeCleanup(directory, result, input.slot)
    if (result.status !== "completed") failures.push(`${prefix} ${result.status}`)
    if (result.status === "completed") {
      const native = task.id === "crosstable-min-max" || coverageCaseIds.includes(task.id)
      if (native || textImportIds.includes(task.id)) {
        const profile = input.slot?.profileDir ?? (await Bun.file(path.join(input.runDir, "config.json")).json()).profileDir as string
        if (native) await collectNodeNativeEvidence(directory, profile, input.slot?.historyDir)
        if (textImportIds.includes(task.id)) await collectTextImportEvidence(directory, profile, input.slot?.historyDir)
      }
      const content = await validateNodeContent(task, path.join(input.tasksDir, task.id), directory, result.package_path ?? undefined, result.session_id)
      errors.push(...content.errors.map(error => `${prefix} ${error}`))
      failures.push(...content.failures.map(failure => `${prefix} ${failure}`))
    }
  } catch (error) { errors.push(`${prefix} ${error instanceof Error ? error.message : String(error)}`) }
  const verdict = errors.length ? "ERROR" : failures.length ? "FAIL" : "PASS"
  return { verdict, code: errors.length ? 2 : failures.length ? 1 : 0, errors, failures,
    attempts: result ? [{ task_id: input.taskId, attempt: 1, status: result.status, session_id: result.session_id,
      cleanup: result.environment_cleanup?.status, infra_retry_initial: result.infra_retry?.initial ?? null, verdict }] : [] }
}

function assertNodeResult(result: AttemptResult, taskId: string) {
  if (result.task_id !== taskId || result.attempt !== 1) throw Error("attempt identity differs")
  if (!["completed", "failed", "timeout", "no_artifact"].includes(result.status) || result.harness_error || result.failure_kind === "provider" ||
    result.judge_status !== "skipped" || result.pass !== null || result.score !== null) throw Error(`technical node result: ${result.status}`)
}

async function assertNodeCleanup(directory: string, result: AttemptResult, slot?: NodeSlot) {
  if (result.cleanup_error) throw Error("cleanup unconfirmed")
  const cleanup = await Bun.file(path.join(directory, "cleanup.json")).json()
  if (cleanup.processes?.observation_mode === "unit_after_exit") throw Error("unit_after_exit cleanup evidence cannot confirm node attempt")
  if (slot) {
    if (result.slot_id !== slot.id) throw Error("cleanup evidence unconfirmed")
    if (result.environment_cleanup?.status === "failed") {
      if (cleanup.processes?.status !== "failed") throw Error("cleanup evidence unconfirmed")
    } else if (result.environment_cleanup?.status !== "confirmed" || cleanup.slotId !== slot.id || typeof cleanup.archive !== "string" ||
      !/^[a-f0-9]{64}$/.test(cleanup.serverEpoch ?? "") || cleanup.processes?.error !== null || cleanup.processes?.observation_mode !== "continuous")
      throw Error("cleanup evidence unconfirmed")
    await confirmedProfileArchive(directory, slot.profileDir, slot.historyDir)
  } else if (result.environment_cleanup?.status !== "confirmed" || cleanup.result?.status !== "confirmed" || cleanup.result?.error || cleanup.processes?.status !== "confirmed" ||
    !["processes", "diagnostics", "writer", "ready"].every(stage => cleanup.stages?.some((item: { stage: string; status: string }) => item.stage === stage && item.status === "confirmed")) ||
    !cleanup.stages?.some((item: { stage: string; status: string }) => ["pruning", "profile_history"].includes(item.stage) && item.status === "confirmed"))
    throw Error("cleanup evidence unconfirmed")
}

export async function validateNodeAttempt(taskDir: string, attemptDir: string, packagePath?: string) {
  const task = await Bun.file(path.join(taskDir, "task.json")).json() as NodeTask
  if (genericNodeCaseIds.includes(task.id)) {
    try {
      const result = await Bun.file(path.join(attemptDir, "result.json")).json() as AttemptResult
      assertNodeResult(result, task.id)
      await assertNodeCleanup(attemptDir, result)
      if (result.status !== "completed") return { errors: [], failures: [result.status] }
      const savedPackagePath = result.package_path ?? undefined
      if (packagePath !== undefined && savedPackagePath !== undefined && packagePath !== savedPackagePath)
        return { errors: [], failures: ["export: CLI package path differs from saved package_path"] }
      return await validateNodeContent(task, taskDir, attemptDir, savedPackagePath, result.session_id)
    } catch (error) {
      return { errors: [error instanceof Error ? error.message : String(error)], failures: [] }
    }
  }
  return validateNodeContent(task, taskDir, attemptDir, packagePath)
}

async function validateNodeContent(task: NodeTask, taskDir: string, attemptDir: string, packagePath?: string, sessionId?: string | null) {
  if (textImportIds.includes(task.id)) return validateTextImportAttempt(taskDir, attemptDir, packagePath)
  const checks = nodeCaseChecks(task.id)
  if (!checks) return { errors: [`unsupported node case: ${task.id}`], failures: [] }
  const errors = task.checklist.filter((item) => item.required && !checks.includes(item.id)).map((item) => `unknown required ID: ${item.id}`)
  if (genericNodeCaseIds.includes(task.id)) {
    if (errors.length) return { errors, failures: [] }
    if (task.id === warehouseNodeCase) {
      if (task.requires_save !== false) return { errors, failures: ["Warehouse requires an offline task (requires_save=false)"] }
      return validateGenericNodeArtifacts(taskDir, attemptDir, task.id, "")
    }
    if (!task.checklist.some(item => item.id === "graph" && item.required === true && item.requires_run === true))
      return { errors, failures: ["graph: requires_run=true required"] }
    if (typeof sessionId !== "string" || !sessionId.trim()) return { errors, failures: ["events: missing session_id"] }
    return validateGenericNodeArtifacts(taskDir, attemptDir, task.id, sessionId, packagePath)
  }
  const failures = await Bun.file(path.join(attemptDir, "artifact/package.lgp")).exists() ? [] : ["missing artifact/package.lgp"]
  const required = new Set(task.checklist.filter(i => i.required).map(i => i.id))
  if (!failures.length && ["input", "crosstable", "graph", "export", "sequence"].some(id => required.has(id))) {
    const xml = await readNodeXml(path.join(attemptDir, "artifact"))
    if ("invalid" in xml) failures.push(`package: ${xml.invalid}`)
    else {
      const id = (task as { id?: string }).id ?? ""
      failures.push(...checkNodeXml(xml, id, required).failures)
      if (["input", "export", "sequence"].some(id => required.has(id))) failures.push(...await checkNodeEvidence(taskDir, attemptDir, id, required, xml, packagePath))
    }
  }
  if (task.checklist.some((item) => item.required && item.id === "result")) {
    const result = await checkOracle({ dir: taskDir, oracle: "oracle.csv", oracleTolerance: 0 }, path.join(attemptDir, "artifact"))
    if (!result.passed) failures.push(`result: ${result.error}`)
    const files = (await readdir(path.join(attemptDir, "artifact/results")).catch(() => [])).filter((name) => name.endsWith(".result.csv"))
    if (files.length === 1 && !(await Bun.file(path.join(attemptDir, "artifact/results", files[0]!)).text()).split(/\r?\n/)[0]?.includes(","))
      failures.push("result: comma delimiter required")
  }
  return { errors, failures }
}

export async function validateNodeRun(runDir: string, taskIds: string[], tasksDir = path.join(evalsRoot, "tasks/node-evals")) {
  try { return await validateRun(runDir, taskIds, tasksDir) }
  catch (error) { return { verdict: "ERROR", code: 2, errors: [`validator: ${error instanceof Error ? error.message : String(error)}`], failures: [], attempts: [] } }
}

export function requireNodeEvidenceSlot(summary: RunSummary, slotId: string | undefined) {
  const slots = summary.slots?.filter(slot => slot.id === slotId)
  if (slots && slots.length !== 1 || !slots && (summary.config.parallel ?? 1) > 1)
    throw Error("Unknown node evidence slot")
  return slots?.[0]
}

async function validateRun(runDir: string, taskIds: string[], tasksDir: string) {
  const summary = await Bun.file(path.join(runDir, "summary.json")).json() as RunSummary
  const errors = [
    ...(summary.interrupted || summary.stopped_reason ? ["interrupted/stopped run"] : []),
    ...(summary.storage_leftovers === null || summary.storage_leftovers.length ? ["storage cleanup unconfirmed"] : []),
    ...taskIds.flatMap((id) => {
    const task = summary.tasks.find((task) => task.id === id)
    if (task?.attempts.length !== summary.config.repeat) return [`incomplete: ${id}`]
    return task.attempts.flatMap((attempt) => {
      if (["infra_error", "harness_error", "interrupted"].includes(attempt.status)) return [`${id}#${attempt.attempt}: ${attempt.status}`]
      if (attempt.cleanup_error || attempt.environment_cleanup?.status !== "confirmed") return [`${id}#${attempt.attempt}: cleanup unconfirmed`]
      return []
    })
  })]
  if (summary.config.repeat !== 1 || !taskIds.length || new Set(taskIds).size !== taskIds.length ||
    summary.tasks.length !== taskIds.length || summary.tasks.some(t => !taskIds.includes(t.id)) || new Set(summary.tasks.map(t => t.id)).size !== taskIds.length)
    errors.push("incomplete/unexpected task collection or repeat")
  for (const id of taskIds) {
    const checks = nodeCaseChecks(id)
    if (!checks) errors.push(`unsupported node case: ${id}`)
    const task = await Bun.file(path.join(tasksDir, id, "task.json")).json()
    if (task.id !== id) errors.push(`${id}: task identity differs`)
    for (const item of task.checklist) if (item.required && !checks?.includes(item.id))
      errors.push(`${id}: unknown required ID: ${item.id}`)
  }
  const failures = summary.tasks.flatMap((task) => task.attempts.flatMap((attempt) =>
    ["failed", "timeout", "no_artifact"].includes(attempt.status) ? [`${task.id}#${attempt.attempt}: ${attempt.status}`] : []))
  for (const task of summary.tasks) for (const attempt of task.attempts) {
    const slot = requireNodeEvidenceSlot(summary, attempt.slot_id)
    if (attempt.attempt !== 1 || !["completed", "failed", "timeout", "no_artifact", "infra_error", "harness_error", "interrupted"].includes(attempt.status))
      errors.push(`${task.id}: invalid attempt number/status`)
    // The legacy runner also publishes its single, unqualified default slot.
    const prepared = slot && !(slot.id === "default" && slot.liveQualified === false && !slot.lease_receipt && (summary.config.parallel ?? 1) === 1)
    if (prepared && (slot.state !== "closed" || slot.liveQualified !== true))
      errors.push(`${task.id}: cleanup evidence unconfirmed`)
    if (errors.length) continue
    const result = await assessNodeAttempt({ runDir, taskId: task.id, tasksDir, slot: prepared ? slot : undefined })
    errors.push(...result.errors)
    if (genericNodeCaseIds.includes(task.id) && attempt.status === "completed" && attempt.session_id !== result.attempts[0]?.session_id)
      failures.push(`${task.id}#1: events: summary session_id differs from attempt`)
    if (attempt.status === "completed") failures.push(...result.failures)
  }
  const attempts = summary.tasks.flatMap(task => task.attempts.map(attempt => {
    const prefix = `${task.id}#${attempt.attempt}:`
    return { task_id: task.id, attempt: attempt.attempt, status: attempt.status, session_id: attempt.session_id,
      cleanup: attempt.environment_cleanup?.status, infra_retry_initial: attempt.infra_retry?.initial ?? null,
      verdict: errors.length ? "ERROR" : failures.some(f => f.startsWith(prefix)) ? "FAIL" : "PASS" }
  }))
  return { verdict: errors.length ? "ERROR" : failures.length ? "FAIL" : "PASS", code: errors.length ? 2 : failures.length ? 1 : 0, errors, failures, attempts }
}
