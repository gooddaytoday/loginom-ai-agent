import { expect, test } from "bun:test"
import { fileURLToPath } from "node:url"

const skill = await Bun.file(new URL("../skills/loginom-automation/SKILL.md", import.meta.url)).text()
const chain = skill.split("## Run a Chain Once\n")[1].split("\n## Node Selection")[0]

test("stepwise edits use the current graph and verify only the requested step", () => {
  const step = skill.split("## Stepwise Building\n")[1]?.split("\n## ")[0] ?? ""
  expect(step).toContain("Observe the current graph before handling each user message")
  expect(step).toContain("Manual edits between messages")
  expect(step).toContain("Do not change adjacent nodes")
  expect(step).toContain("Change a node label only on request")
  expect(step).toContain("The filename does not determine the Import label")
  expect(step).toContain("Clarify an ambiguous reference in one line")
  expect(step).toContain('finish:"execute"')
  expect(step).toContain("In stepwise mode (one action in the request)")
  expect(step).toContain("port summary")
  expect(step).toContain("row count")
  expect(step).toContain("skip execution")
  expect(step).toContain("If the node was added without a required input connected")
  expect(step).toContain("explain what prevents it")
})

test("stepwise verification and data processing stay in Loginom", () => {
  const step = skill.split("## Stepwise Building\n")[1]?.split("\n## ")[0] ?? ""
  expect(step).toContain("Compute, verify, and transform user data only in Loginom")
  expect(step).toContain("Do not use Read, bash, Python, or awk")
  expect(step).toContain("If Loginom cannot open a file, explain why and suggest saving it again")
  expect(step).toContain("Do not repair the file yourself")
})

test("a step self-check uses a summary unless the card or request needs rows", async () => {
  const step = skill.split("## Stepwise Building\n")[1]?.split("\n## ")[0] ?? ""
  const workflow = await Bun.file(new URL("../skills/loginom-automation/references/workflow.md", import.meta.url)).text()
  expect(step).toContain("If the request requires values, read and show them")
  expect(step).toContain("`read.sample_rows:0`")
  expect(step).toContain("Read settings in the node card take precedence over defaults")
  expect(step).toContain("`row_count`")
  expect(chain).not.toContain("sample_rows:100")
  expect(workflow).toContain("Для самопроверки шага используй `read.sample_rows:0` по умолчанию")
  expect(workflow).toContain("Настройка чтения в карточке узла важнее значения по умолчанию")
})

test("automation guidance scopes package saving to a request or the full-source checkpoint", async () => {
  const finish = skill.split("## Completion\n")[1]
  expect(finish).toContain("Only save the final package when the user explicitly asks")
  expect(finish).toContain("To save, call `package.save_checkpoint` and wait for\nthe receipt")
  expect(finish).toContain("Use `package.save_as` with reopening when requested")
  const root = new URL("../skills/loginom-automation/", import.meta.url)
  for (const path of ["references/large-files.md", "references/workflow.md"]) {
    const reference = await Bun.file(new URL(path, root)).text()
    expect(reference, path).toContain("Если пользователь запросил результат по всему файлу")
    expect(reference, path).toContain("промежуточный checkpoint")
  }
  const automaticSave = [
    /сохрани (?:готовый |настроенный )?пакет (?:после|отдельно|в конце)|(?:и|затем) сохрани пакет/i,
    /затем (?:штатный )?Save\b|Save (?:— )?после чтения|Save выполняй отдельно/i,
    /в конце вызови `package.save_checkpoint`|(?:пакет сохраняй|сохраняй пакет) отдельно/i,
    /after every values update, save|save again before finishing|save the (?:prepared )?package/i,
  ]
  const references = new Bun.Glob("references/**/*.md").scanSync(fileURLToPath(root))
  for (const path of ["SKILL.md", ...references]) {
    const reference = await Bun.file(new URL(path, root)).text()
    for (const pattern of automaticSave) expect(reference, path).not.toMatch(pattern)
  }
})

test("automation describes the selected node type and modes before apply and again after prepare", () => {
  expect(skill).toContain("Before `dock_node_apply`, call `dock_action_describe` with the node type and required `modes`")
  expect(skill).toContain("After every `loginom_dock_prepare` (including `open_package`), cards are reset. Call `dock_action_describe` again with the type and `modes` before apply")
})

test("input replacement requires an explicit user request and preserves the downstream node", async () => {
  const canvas = await Bun.file(new URL("../skills/loginom-automation/references/canvas.md", import.meta.url)).text()
  expect(skill).toContain("node insertion and input replacement")
  for (const rule of ["inputs[].replace_existing:true", "только по прямой просьбе пользователя",
    "Отказ занятого входа", "Создай новый фильтр с входом от прежнего источника",
    'target.kind:"existing"', "Не пересоздавай группировку или Export", "только связи на указанном табличном",
    "переменные и деревья не поддержаны", "replaced_links", "При `AMBIGUOUS` не повторяй"]) expect(canvas).toContain(rule)
})

test("frequent recoverable mistakes have concrete preventive forms", () => {
  for (const hint of [
    'node_types:["imports.text"],modes:["delimited"]',
    "Preparation operation conflict",
    "repeat the original prepare arguments and operation_id",
    "After open_package, old source_operation_id receipts are invalid",
    "fresh workspace_observe",
    "settings.source.source_path",
    "verified delivery destination",
    "label:null",
    'label:"Amount"',
    "reuse the existing Export",
    "new upstream node AND a different destination",
  ]) expect(skill).toContain(hint)
})

test("existing Import edits retain verified source and Close requires a complete first form", () => {
  expect(skill).toContain("resend the exact parameters.source from the verified upload/storage receipt together with settings (including column/type patches)")
  expect(skill).toContain("Only unchanged Execute may omit source")
  expect(skill).toContain("After preview_only/Close nothing is saved: send complete settings.source (encoding, first_line_as_title, rows_to_skip)")
  expect(skill).toContain('explicit decimal_separator "." or ",", never "Не задано (…)"')
  expect(skill).toContain('columns or auto_detect_columns:"new"/"all"')
  expect(skill).toContain("Reuse the verified delivery; do not upload again")
})

test("missing Loginom connection directs the user to settings without searching for credentials", async () => {
  const browser = await Bun.file(new URL("../skills/loginom-automation/references/browser.md", import.meta.url)).text()
  expect(skill).toMatch(/LOGINOM_CONFIG_REQUIRED[\s\S]*?unconfigured[\s\S]*?references\/browser.md/)
  const entry = skill.split("\n## ")[0]
  expect(entry).toContain("open «Loginom» settings")
  expect(entry).toContain("address, username, and password")
  expect(entry).toContain("Do not search for configuration or keys")
  expect(browser).toContain("LOGINOM_CONFIG_REQUIRED")
  expect(browser).toContain("state=unconfigured")
  expect(browser).toContain("открыть «Loginom»")
  expect(browser).toContain("адрес, логин и пароль")
  expect(browser).toContain("повторить запрос")
  expect(browser).toContain("Не ищи причину в файлах")
  expect(browser).toContain("bash/PowerShell")
  expect(browser).toContain("чужие конфигурации и ключи")
  expect(browser).toContain("Не проси присылать пароль или API-ключ в чат")
})

test("sampling selects native modes through node-specific guidance", async () => {
  for (const type of ["preprocessing.sampling", "preprocessing.data_partition"]) {
    const settings = await Bun.file(new URL(`../skills/loginom-automation/references/nodes/${type}.md`, import.meta.url)).text()
    expect(skill).toContain(`[reference](references/nodes/${type}.md)`)
    expect(settings).toContain('mode:"biased"')
    expect(settings).toContain('strata_fields:[{kind:"input_field",name:"Class"}]')
    expect(settings).toContain('bias_factors:[{value:"A",factor:0.4},{value:"B",factor:1}]')
    expect(settings).toContain('используй существующий узел и `finish:"execute"`')
    expect(settings).toContain('<!-- mode: uniform -->')
    expect(settings).toContain('mode:"uniform"')
    expect(settings).toContain('group_size_rows:1')
    if (type === "preprocessing.data_partition") {
      expect(settings).toContain('train_group_size_rows:1,test_group_size_rows:1')
      expect(settings).toContain('test_priority:true,test_priority_position:"beginning"')
    }
    expect(settings).not.toContain('Равномерный случайный метод: «Этот режим пока не поддерживается»')
    expect(skill + settings).not.toMatch(/\$(?:[1-9]\d*|ARGUMENTS)/)
  }
})

test("automation preserves technical output names explicitly requested by the user", () => {
  expect(skill).toMatch(/the user names a field or column[\s\S]*?RequestId[\s\S]*?Key[\s\S]*?EchoPath/)
  expect(skill).toMatch(/technical output name[\s\S]*?exactly match[\s\S]*?without prefixes[\s\S]*?Returned[\s\S]*?translations[\s\S]*?suffixes/)
})

test("exports preserve NULL separately from empty strings with an explicit announced marker", async () => {
  const exports = await Bun.file(new URL("../skills/loginom-automation/references/nodes/exports.text.md", import.meta.url)).text()
  expect(exports).toContain("NULL и пустые строки")
  expect(exports).toContain("пользователь не задал маркер выгрузки")
  expect(exports).toContain("`exports.text`")
  expect(exports).toContain("`null_marker`")
  expect(exports).toContain("непустой маркер")
  expect(exports).toContain("не совпадающий с не-NULL значениями")
  expect(exports).toContain("тот же непустой маркер, что при импорте")
  expect(exports).toContain("иначе `NULL`")
  expect(exports).toContain("Назови выбранный маркер пользователю")
  expect(skill).not.toContain('use `parameters:{null_marker:""}`')
  expect(exports).not.toMatch(/\$(?:1|ARGUMENTS)/)
})

test("continuation adds a new Export only for a new upstream node and a different destination", async () => {
  const exports = await Bun.file(new URL("../skills/loginom-automation/references/nodes/exports.text.md", import.meta.url)).text()
  expect(exports).toMatch(/новый узел выше Export[\s\S]*?другой destination[\s\S]*?новый Export[\s\S]*?прежний не трогай/)
  expect(exports).toMatch(/прежний не трогай\. Иначе исправь прежнюю upstream-цепочку на месте или сообщи ограничение/)
  expect(exports).toContain("второй Export на тот же destination не создавай")
  expect(exports).toContain("только смена файла не требует нового Export")
  expect(new TextEncoder().encode(exports).length).toBeLessThanOrEqual(6000)
})

test("single chain calculation permits source activation only after a safe preflight refusal", () => {
  expect(chain).toContain('finish:"done"')
  expect(chain).toContain("requires an active source output")
  expect(chain).toMatch(/NOT_APPLIED[\s\S]*?effect_possible:false[\s\S]*?cleanup_complete:true/)
  expect(chain).toMatch(/nearest[\s\S]*?preceding[\s\S]*?once[\s\S]*?finish:"execute"/)
  expect(chain).toMatch(/retry configuration[\s\S]*?new operation_id/)
  expect(chain).toContain("is compatible with the one-run rule")
  expect(chain).toContain("the last calculating node")
  expect(chain).toMatch(/`loginom_dock_node_read` reads the output of the last\s+completed run and waits for a run in progress/)
  expect(chain).toContain('It does not detect changes to an external file, database, or REST source')
  expect(chain).toContain('After a user edits the source or replaces the file, use `execution:"execute"`')
  expect(chain).toMatch(/Do not repeat\s+Execute on calculating nodes to read, answer, or export/)
})

test("tree guidance retains the native link and documents separate Dock read limits", async () => {
  const references = new URL("../skills/loginom-automation/references/nodes/", import.meta.url)
  const json = await Bun.file(new URL("trees.from_json.md", references)).text()
  const table = await Bun.file(new URL("trees.to_table.md", references)).text()

  expect(json).toMatch(/Response[\s\S]*?HttpStatusCode[\s\S]*?RequestID/)
  expect(json).toContain('read:{ports:[],sample_rows:0,require_exact_numbers:false}')
  expect(json).toContain("256 узлов **схемы**")
  expect(json).toMatch(/Лимиты Dock на входе — 512 КиБ/)
  expect(json).toMatch(/sample_complete:false[\s\S]*?tree.node_count[\s\S]*?256 экземпляров/)
  expect(json).toContain("operation.recover")
  expect(table).toContain("carts[].products[]")
  expect(table).toContain("repeat_parents:true")
  expect(table).toContain("composite_names:true")
  expect(table).toContain("Root_carts_id")
  expect(table).toContain("Root_carts_products_id")
  expect(table).toMatch(/row_count[\s\S]*?sample_complete:false[\s\S]*?экспорт/)
  for (const reference of [json, table]) {
    expect(new TextEncoder().encode(reference).length).toBeLessThanOrEqual(6000)
  }
})

test("relocated large-file and JavaScript rules stay reachable from the entry", async () => {
  const references = new URL("../skills/loginom-automation/references/", import.meta.url)
  const large = await Bun.file(new URL("large-files.md", references)).text()
  const javascript = await Bun.file(new URL("nodes/programming.javascript.md", references)).text()
  expect(skill).toMatch(/XLSX of any size[\s\S]*?16 MiB[\s\S]*?10 MiB[\s\S]*?unknown size[\s\S]*?\(references\/large-files.md\)/)
  expect(skill).toContain("if the user writes in Russian, say: «полный расчёт будет после загрузки полного файла»; otherwise say the same in the user's language.")
  expect(large).toContain("число `expected_records` передавать запрещено")
  expect(large).toContain("(workflow.md#серверный-источник-и-cache)")
  expect(skill).toMatch(/Use a JavaScript node only[\s\S]*?\(references\/nodes\/programming.javascript.md\)/)
  expect(skill).toContain("Do not remove existing JS nodes automatically")
  expect(skill).toContain("Never use any custom-code node (including `programming.javascript` and `programming.python`")
  expect(javascript).toMatch(/unknown functions,\s*invalid parameters,\s*transient failure,\s*unavailable terminal\/\s*execute_code and incomplete preview are not gaps/)
})

test("variables calculator dependencies use the Expr. prefix accepted in Loginom 7.4.2", async () => {
  const settings = await Bun.file(new URL("../skills/loginom-automation/references/nodes/variables.calculator.md", import.meta.url)).text()
  const schema = await Bun.file(new URL("../../loginom-runtime/client/lib/variables-calculator-schema.mjs", import.meta.url)).text()
  // `Expr.limit - Expr.skip` passed variables-calculator 3/3 (LAB-873); no negative prefix probe exists.
  expect(settings).toContain("Для зависимости используй Expr.name")
  expect(schema).toContain("Expr.name refers to an earlier expression")
  expect(settings).not.toMatch(/Expr\.[^\n]*не поддерж/)
})

test("binning ties guidance keeps the rule without echoing the acceptance task", async () => {
  const settings = await Bun.file(new URL("../skills/loginom-automation/references/nodes/preprocessing.binning.md", import.meta.url)).text()
  expect(settings).toContain('ties:"current"')
  expect(settings).toContain("совпадения на границе остаются в текущем интервале")
  expect(settings).not.toContain('size:4,ties:"current"')
  expect(Buffer.byteLength(settings)).toBeLessThanOrEqual(6000)
})

test("REST record arrays route by document count and preserve an explicitly requested tree", async () => {
  const nodes = new URL("../skills/loginom-automation/references/nodes/", import.meta.url)
  const rest = await Bun.file(new URL("integration.rest_request.md", nodes)).text()
  const table = await Bun.file(new URL("trees.to_table.md", nodes)).text()
  const json = await Bun.file(new URL("trees.from_json.md", nodes)).text()
  const get = rest.split("## GET и ответы\n")[1]?.split("\n## ")[0] ?? ""
  expect(get).toMatch(/Один `Response` с массивами записей, включая вложенные.*trees\.from_json\.md.*trees\.to_table\.md/)
  expect(get).toMatch(/Объект без массива: Калькулятор → Свёртка → Кросс-таблица/)
  expect(get).toMatch(/нескольких документов в строках REST.*один `programming\.javascript`[\s\S]*?JSON\.parse\(Response\), Append per record with its RequestID\); no RequestID splits/)
  expect(get).toContain("Не объединяй ответы")
  // Live Loginom 7.4.2 JS node (l2046-bigint-1): JSON.parse and a context.source reviver both round >2^53.
  const js = get.match(/^JS: JSON\.parse\/reviver round >2\^53; quote 16\+ digits first \(String\):\n`(text\.replace\(.+\))`$/m)
  expect(js).not.toBeNull()
  expect(get.indexOf("JS: ")).toBeGreaterThan(get.indexOf("один `programming.javascript`"))
  const quote = new Function("text", "return " + js![1]) as (text: string) => string
  const parsed = JSON.parse(quote(String.raw`{"items":[{"id":9007199254740993,"name":"a:12345678901234567"},{"id":-12345678901234567890,"w":12345678901234567.5},{"id":42}]}`))
  expect(parsed.items.map((item: { id: unknown }) => item.id)).toEqual(["9007199254740993", "-12345678901234567890", 42])
  expect(parsed.items[0].name).toBe("a:12345678901234567")
  expect(typeof parsed.items[1].w).toBe("number")
  // String values that contain long digits, including JSON nested in a string, stay untouched.
  for (const text of [String.raw`{"a":"x:12345678901234567,y"}`, String.raw`{"note":"ids: 12345678901234567, 12345678901234568"}`,
    String.raw`{"payload":"{\"id\":12345678901234567}"}`]) expect(JSON.parse(quote(text))).toEqual(JSON.parse(text))
  expect(json).toMatch(/Response[\s\S]*?HttpStatusCode[\s\S]*?RequestID/)
  for (const card of [rest, table, json]) {
    expect(card).toContain("не подменяй дерево JavaScript")
    expect(new TextEncoder().encode(card).length).toBeLessThanOrEqual(6000)
  }
  expect(json).toContain("operation.recover")
  expect(table).toContain("operation.recover")
  expect(json).toContain("(integration.rest_request.md)")
  expect(table).toContain("(integration.rest_request.md)")
})
