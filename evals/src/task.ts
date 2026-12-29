import path from "node:path"
import { readdir, realpath } from "node:fs/promises"
import { EvalFailure } from "./fail"
import type { EvalConfig } from "./config"

type Raw = Record<string, unknown>

export async function loadTasks(dir: string, only?: string[]) {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => undefined)
  if (!entries) throw new EvalFailure(`Каталог задач не найден: ${dir}`, 2)
  const ids = entries
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort()
  const unknown = (only ?? []).filter((id) => !ids.includes(id))
  if (unknown.length) throw new EvalFailure(`Неизвестные задачи: ${unknown.join(", ")} (доступны: ${ids.join(", ")})`, 2)
  const selected = only
    ? ids.filter((id) => only.includes(id))
    : (await Promise.all(ids.map(async (id) => {
        if (await Bun.file(path.join(dir, id, "task.json")).exists()) return id
        console.error(`Предупреждение: ${id}: нет task.json, каталог пропущен`)
        return undefined
      }))).filter((id): id is string => id !== undefined)
  if (!selected.length) throw new EvalFailure(`В ${dir} нет задач`, 2)
  return Promise.all(selected.map((id) => loadTask(path.join(dir, id))))
}

export type Task = Awaited<ReturnType<typeof loadTasks>>[number]
export type ChecklistItem = Task["checklist"][number]

async function loadTask(dir: string) {
  const id = path.basename(dir)
  const file = Bun.file(path.join(dir, "task.json"))
  if (!(await file.exists())) throw new EvalFailure(`${id}: нет task.json`, 2)
  const parsed = parseJson(await file.text())
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed))
    throw new EvalFailure(`${id}: task.json не является корректным JSON-объектом`, 2)
  const raw = parsed as Raw
  if (raw.id !== id) throw new EvalFailure(`${id}: поле id ("${String(raw.id)}") должно совпадать с именем каталога`, 2)
  if (raw.output_mode !== undefined && raw.output_mode !== "diagnostic")
    throw new EvalFailure(`${id}: output_mode должен быть diagnostic или отсутствовать`, 2)
  if (raw.input_mode !== undefined && raw.input_mode !== "attachment" && raw.input_mode !== "paths")
    throw new EvalFailure(`${id}: input_mode должен быть attachment, paths или отсутствовать`, 2)
  const suite = raw.suite === undefined ? undefined : raw.suite === "studio-functions" ? "studio-functions" as const : undefined
  if (raw.suite !== undefined && suite === undefined)
    throw new EvalFailure(`${id}: suite должен быть studio-functions или отсутствовать`, 2)
  const standProfile = parseStandProfile(raw.stand_profile, id)
  if (raw.requires_save !== undefined && typeof raw.requires_save !== "boolean")
    throw new EvalFailure(`${id}: requires_save должен быть boolean`, 2)
  const requiresSave = raw.requires_save === undefined ? undefined : raw.requires_save
  const oracleScript = parseOracleScript(raw.oracle_script, id)
  const checkerFiles = strings(raw, "checker_files", id)
  if (new Set(checkerFiles).size !== checkerFiles.length || checkerFiles.some(file => !file || path.isAbsolute(file) || file.split(/[\\/]/).includes("..")))
    throw new EvalFailure(`${id}: checker_files должны быть уникальными относительными путями`, 2)
  const task = {
    id,
    dir,
    title: text(raw, "title", id),
    prompt: text(raw, "prompt", id),
    inputs: strings(raw, "inputs", id),
    ...(raw.input_mode === "paths" ? { inputMode: "paths" as const } : {}),
    reference: raw.output_mode === "diagnostic" || suite === "studio-functions"
      ? typeof raw.reference === "string" ? raw.reference : ""
      : text(raw, "reference", id),
    ...(raw.output_mode === "diagnostic" ? { outputMode: "diagnostic" as const } : {}),
    ...(suite !== undefined ? { suite } : {}),
    ...(standProfile !== undefined ? { standProfile } : {}),
    ...(requiresSave !== undefined ? { requiresSave } : {}),
    ...(oracleScript !== undefined ? { oracleScript } : {}),
    ...(checkerFiles.length ? { checkerFiles } : {}),
    spec: text(raw, "spec", id),
    checklist: checklist(raw, id),
    expectedOutput: text(raw, "expected_output", id),
    timeoutMs: optionalPositive(raw, "timeout_ms", id),
    oracle: await Bun.file(path.join(dir, "oracle.csv")).exists() ? "oracle.csv" : undefined,
    oracleTolerance: oracleTolerance(raw, id),
  }
  const collisions = task.inputs.filter((file, index, files) =>
    files.some((other, otherIndex) => index !== otherIndex &&
      (task.inputMode ? path.normalize(file) === path.normalize(other) : path.basename(file) === path.basename(other))))
  if (collisions.length)
    throw new EvalFailure(`${id}: inputs должны иметь уникальные имена файлов; конфликт: ${collisions.join(", ")}`, 2)
  if (task.inputMode) {
    const root = await realpath(dir)
    for (const rel of task.inputs) {
      if (!rel || path.isAbsolute(rel) || path.win32.isAbsolute(rel) || rel.split(/[\\/]/).includes(".."))
        throw new EvalFailure(`${id}: input должен быть относительным путём внутри case: ${rel}`, 2)
      const source = await realpath(path.join(dir, rel)).catch(() => undefined)
      if (source && (path.isAbsolute(path.relative(root, source)) || path.relative(root, source).split(path.sep)[0] === ".."))
        throw new EvalFailure(`${id}: input выходит из case: ${rel}`, 2)
    }
  }
  if (task.oracleScript) {
    const root = await realpath(dir)
    const source = await realpath(path.join(dir, task.oracleScript)).catch(() => undefined)
    if (!source) throw new EvalFailure(`${id}: файл "${task.oracleScript}" не найден`, 2)
    const rel = path.relative(root, source)
    if (path.isAbsolute(rel) || rel.split(path.sep)[0] === "..")
      throw new EvalFailure(`${id}: oracle_script выходит из case: ${task.oracleScript}`, 2)
  }
  for (const rel of [task.reference, task.spec, ...task.inputs, ...checkerFiles, task.oracleScript ?? ""].filter(Boolean)) {
    if (!(await Bun.file(path.join(dir, rel)).exists())) throw new EvalFailure(`${id}: файл "${rel}" не найден`, 2)
  }
  return task
}

// Битый файл отличим от валидного только через исключение JSON.parse — единственный try/catch в модуле.
function parseJson(source: string) {
  try {
    return JSON.parse(source) as unknown
  } catch {
    return undefined
  }
}

function text(raw: Raw, key: string, id: string) {
  const value = raw[key]
  if (typeof value !== "string" || !value.trim())
    throw new EvalFailure(`${id}: поле "${key}" должно быть непустой строкой`, 2)
  return value
}

function strings(raw: Raw, key: string, id: string) {
  const value = raw[key] ?? []
  if (!Array.isArray(value) || !value.every((item) => typeof item === "string"))
    throw new EvalFailure(`${id}: поле "${key}" должно быть массивом строк`, 2)
  return value as string[]
}

function parseStandProfile(value: unknown, id: string) {
  if (value === undefined) return undefined
  if (value === "base" || value === "db" || value === "ws" || value === "xsd" || value === "integrator" || value === "admin")
    return value
  throw new EvalFailure(`${id}: stand_profile должен быть base, db, ws, xsd, integrator, admin или отсутствовать`, 2)
}

function parseOracleScript(value: unknown, id: string) {
  if (value === undefined) return undefined
  if (typeof value !== "string" || !value.trim() || path.isAbsolute(value) || path.win32.isAbsolute(value) || value.split(/[\\/]/).includes(".."))
    throw new EvalFailure(`${id}: oracle_script должен быть относительным путём внутри case`, 2)
  return value
}

function optionalPositive(raw: Raw, key: string, id: string) {
  const value = raw[key]
  if (value === undefined) return undefined
  if (typeof value !== "number" || !Number.isInteger(value) || value <= 0)
    throw new EvalFailure(`${id}: поле "${key}" должно быть положительным целым`, 2)
  return value
}

function oracleTolerance(raw: Raw, id: string) {
  const value = raw.oracle_tolerance === undefined ? 0.01 : raw.oracle_tolerance
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0)
    throw new EvalFailure(`${id}: oracle_tolerance должен быть конечным неотрицательным числом`, 2)
  return value
}

function checklist(raw: Raw, id: string) {
  const value = raw.checklist
  if (!Array.isArray(value) || !value.length) throw new EvalFailure(`${id}: checklist должен быть непустым массивом`, 2)
  const items = value.map((item: unknown, index) => {
    const entry = (item ?? {}) as Raw
    const itemId = typeof entry.id === "string" && entry.id ? entry.id : undefined
    const itemText = typeof entry.text === "string" && entry.text ? entry.text : undefined
    if (!itemId || !itemText) throw new EvalFailure(`${id}: checklist[${index}] требует непустые id и text`, 2)
    const weight = entry.weight === undefined ? 1 : entry.weight
    if (typeof weight !== "number" || weight <= 0)
      throw new EvalFailure(`${id}: checklist[${index}].weight должен быть положительным числом`, 2)
    const requiresResultFile = entry.requires_result_file === undefined ? false : entry.requires_result_file
    if (typeof requiresResultFile !== "boolean")
      throw new EvalFailure(`${id}: checklist[${index}].requires_result_file должен быть boolean`, 2)
    const requiresRun = entry.requires_run === undefined ? false : entry.requires_run
    if (typeof requiresRun !== "boolean")
      throw new EvalFailure(`${id}: checklist[${index}].requires_run должен быть boolean`, 2)
    const required = entry.required === undefined ? false : entry.required
    if (typeof required !== "boolean")
      throw new EvalFailure(`${id}: checklist[${index}].required должен быть boolean`, 2)
    const axis = entry.axis === "structure" || entry.axis === "result" || entry.axis === "report" ? entry.axis : undefined
    if (entry.axis !== undefined && axis === undefined) throw new EvalFailure(`${id}: checklist[${index}].axis должна быть structure, result или report`, 2)
    return { id: itemId, text: itemText, weight, requiresResultFile, requiresRun, required, ...(axis === undefined ? {} : { axis } as const) }
  })
  const duplicates = items.map((item) => item.id).filter((itemId, index, all) => all.indexOf(itemId) !== index)
  if (duplicates.length) throw new EvalFailure(`${id}: повторяющиеся id в checklist: ${duplicates.join(", ")}`, 2)
  return items
}

export const agentPromptTail =
  "Сохрани готовый пакет как `{package_path}`. " +
  "Если задача требует выгрузку в файл, назови его `{result_name}`. " +
  "Уточняющих вопросов не задавай — принимай разумные решения самостоятельно и доведи задачу до конца."

export const diagnosticPromptTail = "Выполни заданный диагностический протокол и сообщи наблюдаемый исход. " +
  "Ожидаемый отказ не требует успешного пакета или выгрузки. Уточняющих вопросов не задавай."

export function buildAgentPrompt(prompt: string, packagePath: string, resultName: string, outputMode?: "diagnostic") {
  return `${prompt.replaceAll("{{PACKAGE_PATH}}", () => packagePath)}\n\n${outputMode === "diagnostic" ? diagnosticPromptTail : agentPromptTail.replace("{package_path}", () => packagePath).replace("{result_name}", () => resultName)}`
}

export function taskTimeoutMs(config: Pick<EvalConfig, "timeoutMs" | "taskTimeoutMs">, task: Task) {
  return config.timeoutMs ?? task.timeoutMs ?? config.taskTimeoutMs
}

export async function agentInputsHash(tasks: Task[], tail = agentPromptTail) {
  const hasher = new Bun.CryptoHasher("sha256")
  hashPart(hasher, "prompt_tail", tail)
  for (const task of tasks) {
    hasher.update(`${task.id}\n`)
    if (task.inputMode) hashPart(hasher, "input_mode", task.inputMode)
    if (task.suite) hashPart(hasher, "suite", task.suite)
    if (task.standProfile) hashPart(hasher, "stand_profile", task.standProfile)
    if (task.requiresSave !== undefined) hashPart(hasher, "requires_save", String(task.requiresSave))
    if (task.outputMode) hashPart(hasher, "diagnostic_prompt_tail", diagnosticPromptTail)
    hashPart(hasher, "prompt", task.prompt)
    for (const rel of [...task.inputs].sort()) hashPart(hasher, `input:${rel}`, await Bun.file(path.join(task.dir, rel)).bytes())
  }
  return hasher.digest("hex")
}

export async function rubricHash(tasks: Task[]) {
  const hasher = new Bun.CryptoHasher("sha256")
  for (const task of tasks) {
    hasher.update(`${task.id}\n`)
    hashPart(hasher, "checklist", JSON.stringify(task.checklist))
    hashPart(hasher, "expected_output", task.expectedOutput)
    hashPart(hasher, "spec", await Bun.file(path.join(task.dir, task.spec)).bytes())
    if (task.outputMode) hashPart(hasher, "output_mode", task.outputMode)
    if (task.requiresSave !== undefined) hashPart(hasher, "requires_save", String(task.requiresSave))
    if (task.reference) hashPart(hasher, "reference", await Bun.file(path.join(task.dir, task.reference)).bytes())
    for (const file of [...(task.checkerFiles ?? [])].sort())
      hashPart(hasher, `checker:${file}`, await Bun.file(path.join(task.dir, file)).bytes())
    if (task.oracleScript) {
      hashPart(hasher, "oracle_script_path", task.oracleScript)
      hashPart(hasher, "oracle_script", await Bun.file(path.join(task.dir, task.oracleScript)).bytes())
    }
    if (task.oracle) {
      hashPart(hasher, "oracle", await Bun.file(path.join(task.dir, task.oracle)).bytes())
      hashPart(hasher, "oracle_tolerance", String(task.oracleTolerance))
    }
  }
  return hasher.digest("hex")
}

function hashPart(hasher: Bun.CryptoHasher, label: string, data: string | Uint8Array) {
  const bytes = typeof data === "string" ? new TextEncoder().encode(data) : data
  hasher.update(`${label}:${bytes.byteLength}\n`)
  hasher.update(bytes)
}
