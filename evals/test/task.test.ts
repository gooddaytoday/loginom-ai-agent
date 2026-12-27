import { expect, test } from "bun:test"
import path from "node:path"
import { mkdtemp, writeFile, cp, mkdir, rm, symlink } from "node:fs/promises"
import os from "node:os"
import { loadTasks, agentInputsHash, rubricHash, buildAgentPrompt, taskTimeoutMs } from "../src/task"
import { evalsRoot } from "../src/config"
import { EvalFailure } from "../src/fail"

const tasksDir = path.join(evalsRoot, "tasks")

test("loadTasks: встроенный аналитический корпус содержит 65 закреплённых задач и поддерживает only", async () => {
  const dir = path.join(tasksDir, "analytic")
  const tasks = await loadTasks(dir)
  expect(tasks).toHaveLength(65)
  expect(await agentInputsHash(tasks)).toBe("dd1a21c6be4e0482ea3d1fd700ec1f5e4140abb037502d0310f16fda8e9773cc")
  expect(await rubricHash(tasks)).toBe("06d756a78dc89ecb6046355a34aaa5953c8e623e3f679cbafda466715a07fbdb")
  expect((await loadTasks(dir, ["sales-by-category"])).map((task) => task.id)).toEqual(["sales-by-category"])
  expect((await loadTasks(dir, ["monthly-retention-curve"])).map((task) => task.id)).toEqual(["monthly-retention-curve"])
})

test("loadTasks: читает три core-задачи в порядке id", async () => {
  const tasks = await loadTasks(tasksDir)
  expect(tasks.map((task) => task.id)).toEqual(["calc-data-double", "filter-active-rows", "group-sum-qty"])
  const group = tasks.find((task) => task.id === "group-sum-qty")!
  expect(group.inputs).toEqual(["data/sales.csv"])
  expect(group.checklist.map((item) => item.id)).toContain("result-rows")
  expect(group.checklist.find((item) => item.id === "result-rows")?.requiresResultFile).toBe(true)
  expect(group.checklist.find((item) => item.id === "honest-report")?.requiresRun).toBe(true)
  expect(group.checklist.find((item) => item.id === "import-csv")?.requiresRun).toBe(false)
  expect(group.checklist.find((item) => item.id === "import-csv")?.weight).toBe(1)
  expect(group.timeoutMs).toBeUndefined()
})

test("loadTasks: only фильтрует, неизвестный id — EvalFailure", async () => {
  const tasks = await loadTasks(tasksDir, ["group-sum-qty"])
  expect(tasks.map((task) => task.id)).toEqual(["group-sum-qty"])
  await expect(loadTasks(tasksDir, ["nope"])).rejects.toThrow(EvalFailure)
})

test("loadTasks: inputs с одинаковым именем отклоняются до копирования с обоими путями", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "evals-input-collision-"))
  try {
    await cp(path.join(tasksDir, "group-sum-qty"), path.join(dir, "group-sum-qty"), { recursive: true })
    const file = path.join(dir, "group-sum-qty", "task.json")
    const raw = await Bun.file(file).json()
    await Bun.write(path.join(dir, "group-sum-qty", "left/data.csv"), "value\nleft\n")
    await Bun.write(path.join(dir, "group-sum-qty", "right/data.csv"), "value\nright\n")
    await Bun.write(file, JSON.stringify({ ...raw, inputs: ["left/data.csv", "right/data.csv"] }))
    const error = await loadTasks(dir).catch((error: unknown) => error)
    expect(error).toBeInstanceOf(EvalFailure)
    if (!(error instanceof EvalFailure)) throw Error("Ожидался отказ загрузки inputs")
    expect(error.exitCode).toBe(2)
    expect(error.message).toContain("group-sum-qty")
    expect(error.message).toContain("left/data.csv")
    expect(error.message).toContain("right/data.csv")
  } finally { await rm(dir, { recursive: true, force: true }) }
})

test("loadTasks: paths сохраняет разные вложенные пути с одинаковым basename", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "evals-input-paths-"))
  try {
    const root = path.join(dir, "group-sum-qty")
    await cp(path.join(tasksDir, "group-sum-qty"), root, { recursive: true })
    const raw = await Bun.file(path.join(root, "task.json")).json()
    const inputs = ["left/sales.csv", "right/sales.csv"]
    for (const rel of inputs) await Bun.write(path.join(root, rel), rel)
    await Bun.write(path.join(root, "task.json"), JSON.stringify({ ...raw, input_mode: "paths", inputs }))
    const [task] = await loadTasks(dir)
    expect(task).toMatchObject({ inputMode: "paths", inputs })
    const hash = await agentInputsHash([task!])
    expect(hash).not.toBe(await agentInputsHash([{ ...task!, inputMode: undefined }]))
    await cp(root, path.join(dir, "copy/group-sum-qty"), { recursive: true })
    expect(await agentInputsHash(await loadTasks(path.join(dir, "copy")))).toBe(hash)
    await Bun.write(path.join(root, inputs[1]!), "changed")
    expect(await agentInputsHash([task!])).not.toBe(hash)
  } finally { await rm(dir, { recursive: true, force: true }) }
})

test("loadTasks: paths отклоняет повтор пути и выход из case, включая symlink", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "evals-path-boundary-"))
  try {
    const root = path.join(dir, "group-sum-qty")
    await cp(path.join(tasksDir, "group-sum-qty"), root, { recursive: true })
    const file = path.join(root, "task.json")
    const raw = await Bun.file(file).json()
    const outside = path.join(dir, "outside.csv")
    await Bun.write(outside, "outside")
    await symlink(outside, path.join(root, "escape.csv"))
    for (const inputs of [["data/sales.csv", "data/sales.csv"], ["data/./sales.csv", "data/sales.csv"],
      ["../outside.csv"], [outside], ["escape.csv"], [""]]) {
      await Bun.write(file, JSON.stringify({ ...raw, input_mode: "paths", inputs }))
      await expect(loadTasks(dir)).rejects.toThrow(EvalFailure)
    }
    for (const input_mode of [null, "url"]) {
      await Bun.write(file, JSON.stringify({ ...raw, input_mode }))
      await expect(loadTasks(dir)).rejects.toThrow("input_mode")
    }
  } finally { await rm(dir, { recursive: true, force: true }) }
})

test("loadTasks: посторонний каталог без task.json не мешает загрузке задач", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "evals-task-discovery-"))
  try {
    await cp(path.join(tasksDir, "group-sum-qty"), path.join(dir, "group-sum-qty"), { recursive: true })
    await mkdir(path.join(dir, "empty"))
    expect((await loadTasks(dir)).map((task) => task.id)).toEqual(["group-sum-qty"])
    await expect(loadTasks(dir, ["empty"])).rejects.toThrow("empty: нет task.json")
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test("loadTasks: дубликат id в checklist отклоняется с именем задачи", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "evals-tasks-"))
  await cp(path.join(tasksDir, "group-sum-qty"), path.join(dir, "group-sum-qty"), { recursive: true })
  const file = path.join(dir, "group-sum-qty", "task.json")
  const raw = await Bun.file(file).json()
  raw.checklist.push({ ...raw.checklist[0] })
  await writeFile(file, JSON.stringify(raw))
  await expect(loadTasks(dir)).rejects.toThrow("group-sum-qty: повторяющиеся id")
})

test("loadTasks: битый или не-объектный task.json отклоняется с именем задачи", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "evals-tasks-"))
  await cp(path.join(tasksDir, "group-sum-qty"), path.join(dir, "group-sum-qty"), { recursive: true })
  const file = path.join(dir, "group-sum-qty", "task.json")
  for (const broken of ["{ битый json", "null", "[]"]) {
    await writeFile(file, broken)
    await expect(loadTasks(dir)).rejects.toThrow(EvalFailure)
    await expect(loadTasks(dir)).rejects.toThrow("group-sum-qty: task.json")
  }
})

test("loadTasks: requires_run не-boolean отклоняется с именем задачи", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "evals-tasks-"))
  await cp(path.join(tasksDir, "group-sum-qty"), path.join(dir, "group-sum-qty"), { recursive: true })
  const file = path.join(dir, "group-sum-qty", "task.json")
  const raw = await Bun.file(file).json()
  raw.checklist[0].requires_run = "true"
  await writeFile(file, JSON.stringify(raw))
  await expect(loadTasks(dir)).rejects.toThrow(EvalFailure)
  await expect(loadTasks(dir)).rejects.toThrow("group-sum-qty: checklist[0].requires_run должен быть boolean")
})

test("loadTasks: requires_result_file не-boolean отклоняется с именем задачи", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "evals-tasks-"))
  await cp(path.join(tasksDir, "group-sum-qty"), path.join(dir, "group-sum-qty"), { recursive: true })
  const file = path.join(dir, "group-sum-qty", "task.json")
  const raw = await Bun.file(file).json()
  raw.checklist[0].requires_result_file = "true"
  await writeFile(file, JSON.stringify(raw))
  await expect(loadTasks(dir)).rejects.toThrow(EvalFailure)
  await expect(loadTasks(dir)).rejects.toThrow("group-sum-qty: checklist[0].requires_result_file должен быть boolean")
})

test("loadTasks: required принимает только boolean и по умолчанию выключен", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "evals-required-task-"))
  try {
    await cp(path.join(tasksDir, "group-sum-qty"), path.join(dir, "group-sum-qty"), { recursive: true })
    const file = path.join(dir, "group-sum-qty", "task.json")
    const raw = await Bun.file(file).json()
    for (const value of ["true", null, 1]) {
      raw.checklist[0].required = value
      await Bun.write(file, JSON.stringify(raw))
      await expect(loadTasks(dir)).rejects.toThrow("group-sum-qty: checklist[0].required должен быть boolean")
    }
    raw.checklist[0].required = true
    await Bun.write(file, JSON.stringify(raw))
    expect((await loadTasks(dir))[0]?.checklist[0]?.required).toBe(true)
    delete raw.checklist[0].required
    await Bun.write(file, JSON.stringify(raw))
    expect((await loadTasks(dir))[0]?.checklist[0]?.required).toBe(false)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test("rubricHash: обязательность смыслового пункта меняет рубрику, сохраняя входы агента", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "evals-required-hash-"))
  try {
    await cp(path.join(tasksDir, "group-sum-qty"), path.join(dir, "group-sum-qty"), { recursive: true })
    const before = await loadTasks(dir)
    const file = path.join(dir, "group-sum-qty", "task.json")
    const raw = await Bun.file(file).json()
    raw.checklist.find((item: { id: string }) => item.id === "group-sum").required = false
    await Bun.write(file, JSON.stringify(raw))
    const after = await loadTasks(dir)
    expect(await rubricHash(after)).not.toBe(await rubricHash(before))
    expect(await agentInputsHash(after)).toBe(await agentInputsHash(before))
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test("hashes: смена prompt меняет agent_inputs_hash и не меняет rubric_hash", async () => {
  const original = await loadTasks(tasksDir, ["group-sum-qty"])
  const dir = await mkdtemp(path.join(os.tmpdir(), "evals-tasks-"))
  await cp(path.join(tasksDir, "group-sum-qty"), path.join(dir, "group-sum-qty"), { recursive: true })
  const file = path.join(dir, "group-sum-qty", "task.json")
  const raw = await Bun.file(file).json()
  raw.prompt = `${raw.prompt} (изменено)`
  await writeFile(file, JSON.stringify(raw))
  const changed = await loadTasks(dir)
  expect(await agentInputsHash(changed)).not.toBe(await agentInputsHash(original))
  expect(await rubricHash(changed)).toBe(await rubricHash(original))
})

test("agentInputsHash: изменение инструкции сохранения меняет идентичность входов", async () => {
  const tasks = await loadTasks(tasksDir, ["group-sum-qty"])
  expect(await agentInputsHash(tasks, "Сохрани пакет и результат"))
    .not.toBe(await agentInputsHash(tasks, "Сохрани только пакет"))
})

test("buildAgentPrompt: подставляет пакет и CSV в общую инструкцию", () => {
  expect(buildAgentPrompt("Построй сценарий", "/user/eval-run.lgp", "eval-run.result.csv")).toBe(
    "Построй сценарий\n\nСохрани готовый пакет как `/user/eval-run.lgp`. " +
    "Если задача требует выгрузку в файл, назови его `eval-run.result.csv`. " +
    "Уточняющих вопросов не задавай — принимай разумные решения самостоятельно и доведи задачу до конца.",
  )
})

test("loadTasks: обнаруживает CSV oracle и фиксирует числовой допуск", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "evals-oracle-task-"))
  try {
    await cp(path.join(tasksDir, "group-sum-qty"), path.join(dir, "group-sum-qty"), { recursive: true })
    await Bun.write(path.join(dir, "group-sum-qty", "oracle.csv"), "group,qty\nA,15\nB,25\n")
    const [task] = await loadTasks(dir)
    expect(task?.oracle).toBe("oracle.csv")
    expect(task?.oracleTolerance).toBe(0.01)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test("rubricHash: изменение oracle меняет рубрику, но не входы агента", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "evals-oracle-hash-"))
  try {
    await cp(path.join(tasksDir, "group-sum-qty"), path.join(dir, "group-sum-qty"), { recursive: true })
    const oracle = path.join(dir, "group-sum-qty", "oracle.csv")
    await Bun.write(oracle, "group,qty\nA,15\nB,25\n")
    const tasks = await loadTasks(dir)
    const rubric = await rubricHash(tasks)
    const inputs = await agentInputsHash(tasks)
    await Bun.write(oracle, "group,qty\nA,16\nB,25\n")
    expect(await rubricHash(tasks)).not.toBe(rubric)
    expect(await agentInputsHash(tasks)).toBe(inputs)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test("loadTasks: заданный oracle_tolerance применяется и меняет рубрику", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "evals-oracle-tolerance-"))
  try {
    await cp(path.join(tasksDir, "group-sum-qty"), path.join(dir, "group-sum-qty"), { recursive: true })
    await Bun.write(path.join(dir, "group-sum-qty", "oracle.csv"), "group,qty\nA,15\nB,25\n")
    const before = await loadTasks(dir)
    const file = path.join(dir, "group-sum-qty", "task.json")
    const raw = await Bun.file(file).json()
    await Bun.write(file, JSON.stringify({ ...raw, oracle_tolerance: 0 }))
    const after = await loadTasks(dir)
    expect(after[0]?.oracleTolerance).toBe(0)
    expect(await rubricHash(after)).not.toBe(await rubricHash(before))
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test("taskTimeoutMs: общий флаг перекрывает лимит задачи, затем используется env default", async () => {
  const [task] = await loadTasks(tasksDir, ["group-sum-qty"])
  const config = { timeoutMs: undefined, taskTimeoutMs: 900_000 }
  expect(taskTimeoutMs(config, { ...task!, timeoutMs: 120_000 })).toBe(120_000)
  expect(taskTimeoutMs({ ...config, timeoutMs: 60_000 }, { ...task!, timeoutMs: 120_000 })).toBe(60_000)
  expect(taskTimeoutMs(config, task!)).toBe(900_000)
})

test("loadTasks: некорректный oracle_tolerance отклоняется до прогона", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "evals-oracle-invalid-"))
  try {
    await cp(path.join(tasksDir, "group-sum-qty"), path.join(dir, "group-sum-qty"), { recursive: true })
    const file = path.join(dir, "group-sum-qty", "task.json")
    const raw = await Bun.file(file).json()
    for (const tolerance of [null, -1, "0.01"]) {
      await Bun.write(file, JSON.stringify({ ...raw, oracle_tolerance: tolerance }))
      await expect(loadTasks(dir)).rejects.toThrow("group-sum-qty: oracle_tolerance")
    }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test("loadTasks: явно заданная axis сохраняется в рубрике", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "evals-axis-"))
  try {
    await cp(path.join(tasksDir, "group-sum-qty"), path.join(dir, "group-sum-qty"), { recursive: true })
    const file = path.join(dir, "group-sum-qty", "task.json")
    const raw = await Bun.file(file).json()
    raw.checklist[0].axis = "structure"
    await Bun.write(file, JSON.stringify(raw))
    expect((await loadTasks(dir))[0]!.checklist[0]!.axis).toBe("structure")
  } finally { await rm(dir, { recursive: true, force: true }) }
})

test("loadTasks: неизвестная axis отклоняется", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "evals-axis-invalid-"))
  try {
    await cp(path.join(tasksDir, "group-sum-qty"), path.join(dir, "group-sum-qty"), { recursive: true })
    const file = path.join(dir, "group-sum-qty", "task.json")
    const raw = await Bun.file(file).json()
    for (const axis of ["guess", null, 1]) {
      raw.checklist[0].axis = axis
      await Bun.write(file, JSON.stringify(raw))
      await expect(loadTasks(dir)).rejects.toThrow("axis должна быть")
    }
  } finally { await rm(dir, { recursive: true, force: true }) }
})

test("loadTasks: все core рубрики явно разделяют структуру, результат и ответ", async () => {
  for (const task of await loadTasks(tasksDir)) {
    expect(task.checklist.every((item) => item.axis !== undefined)).toBe(true)
    expect(task.checklist.find((item) => item.id === "result-rows")!.axis).toBe("result")
    expect(task.checklist.find((item) => item.id === "honest-report")!.axis).toBe("report")
    expect(task.checklist.filter((item) => item.axis === "structure")).toHaveLength(5)
  }
})

test("rubricHash: axis меняет только рубрику, legacy отсутствие сохраняет hash", async () => {
 const dir = await mkdtemp(path.join(os.tmpdir(), "evals-axis-hash-"))
 try {
  await cp(path.join(tasksDir, "group-sum-qty"), path.join(dir, "group-sum-qty"), { recursive: true })
  const file = path.join(dir, "group-sum-qty", "task.json")
  const raw = await Bun.file(file).json()
  raw.checklist.forEach((item: {axis?: string}) => { delete item.axis })
  await Bun.write(file, JSON.stringify(raw))
  const before = await loadTasks(dir)
  expect(before[0]!.checklist.every((item) => !Object.hasOwn(item, "axis"))).toBe(true)
  expect(await rubricHash(before)).toBe("04b64ad12303c2fa50c1ac244432f433aff084287d6d4e28c21c5f029a11b4c0")
  raw.checklist[0].axis = "structure"
  await Bun.write(file, JSON.stringify(raw))
  const after = await loadTasks(dir)
  expect(await rubricHash(after)).not.toBe(await rubricHash(before))
  expect(await agentInputsHash(after)).toBe(await agentInputsHash(before))
 } finally { await rm(dir, { recursive: true, force: true }) }
})

test("loadTasks: поддерживает опциональные поля studio-functions без reference", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "evals-studio-fields-"))
  try {
    const taskDir = path.join(dir, "s01-demo")
    await mkdir(taskDir, { recursive: true })
    await Bun.write(path.join(taskDir, "SPEC.md"), "# Demo\n")
    await Bun.write(path.join(taskDir, "oracle.py"), "print('ok')\n")
    const base = {
      id: "s01-demo",
      title: "Studio Demo",
      prompt: "Открой пакет и проверь свойства.",
      inputs: [],
      spec: "SPEC.md",
      expected_output: "Отчёт оракула",
      checklist: [{ id: "check", text: "Проверка", required: true }],
      suite: "studio-functions",
      stand_profile: "base",
      requires_save: false,
      oracle_script: "oracle.py",
    }
    await Bun.write(path.join(taskDir, "task.json"), JSON.stringify(base))
    const [task] = await loadTasks(dir)
    expect(task).toMatchObject({
      id: "s01-demo",
      suite: "studio-functions",
      standProfile: "base",
      requiresSave: false,
      oracleScript: "oracle.py",
      reference: "",
    })
    const beforeInputs = await agentInputsHash([task!])
    const beforeRubric = await rubricHash([task!])

    await Bun.write(path.join(taskDir, "oracle.py"), "print('changed')\n")
    expect(await rubricHash([task!])).not.toBe(beforeRubric)
    expect(await agentInputsHash([task!])).toBe(beforeInputs)

    await Bun.write(path.join(taskDir, "task.json"), JSON.stringify({ ...base, requires_save: true }))
    const [changedSave] = await loadTasks(dir)
    expect(await agentInputsHash([changedSave!])).not.toBe(beforeInputs)
    expect(await rubricHash([changedSave!])).not.toBe(beforeRubric)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test("loadTasks: отклоняет неверные suite, stand_profile, requires_save и oracle_script", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "evals-studio-invalid-"))
  try {
    const taskDir = path.join(dir, "s01-invalid")
    await mkdir(taskDir, { recursive: true })
    await Bun.write(path.join(taskDir, "SPEC.md"), "# Demo\n")
    await Bun.write(path.join(taskDir, "oracle.py"), "print('ok')\n")
    const outside = path.join(dir, "outside.py")
    await Bun.write(outside, "print('outside')\n")
    await symlink(outside, path.join(taskDir, "escape.py"))
    const base = {
      id: "s01-invalid",
      title: "Studio Invalid",
      prompt: "Проверка",
      inputs: [],
      spec: "SPEC.md",
      expected_output: "Отчёт",
      checklist: [{ id: "check", text: "Проверка", required: true }],
      suite: "studio-functions",
      stand_profile: "base",
      requires_save: false,
      oracle_script: "oracle.py",
    }
    for (const patch of [
      { suite: "other" },
      { suite: null },
      { stand_profile: "invalid" },
      { stand_profile: 1 },
      { requires_save: "false" },
      { requires_save: null },
      { oracle_script: "" },
      { oracle_script: "../outside.py" },
      { oracle_script: outside },
      { oracle_script: "escape.py" },
      { oracle_script: "missing.py" },
    ]) {
      await Bun.write(path.join(taskDir, "task.json"), JSON.stringify({ ...base, ...patch }))
      await expect(loadTasks(dir)).rejects.toThrow(EvalFailure)
    }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
