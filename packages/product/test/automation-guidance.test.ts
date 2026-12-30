import { expect, test } from "bun:test"
import { fileURLToPath } from "node:url"

const skill = await Bun.file(new URL("../skills/loginom-automation/SKILL.md", import.meta.url)).text()
const chain = skill.split("## Один расчёт цепочки\n")[1].split("\n## Выбор узлов")[0]

test("stepwise edits use the current graph and verify only the requested step", () => {
  const step = skill.split("## Пошаговая сборка\n")[1]?.split("\n## ")[0] ?? ""
  expect(step).toContain("Перед обработкой каждого сообщения пользователя наблюдай текущий граф")
  expect(step).toContain("Ручные правки между сообщениями")
  expect(step).toContain("Соседние узлы не меняй")
  expect(step).toContain("Подпись узла меняй только по просьбе")
  expect(step).toContain("Имя файла не задаёт подпись импорта")
  expect(step).toContain("Неоднозначную ссылку уточни одной строкой")
  expect(step).toContain('finish:"execute"')
  expect(step).toContain("В пошаговом режиме (одно действие в просьбе)")
  expect(step).toContain("сводки порта")
  expect(step).toContain("числе строк")
  expect(step).toContain("пропусти запуск")
  expect(step).toContain("Если узел добавлен без подключения")
  expect(step).toContain("что мешает запуску")
})

test("stepwise verification and data processing stay in Loginom", () => {
  const step = skill.split("## Пошаговая сборка\n")[1]?.split("\n## ")[0] ?? ""
  expect(step).toContain("Данные пользователя считай, проверяй и преобразуй только в Loginom")
  expect(step).toContain("Без Read, bash, Python и awk")
  expect(step).toContain("Если Loginom не открывает файл, сообщи причину и предложи пересохранить его")
  expect(step).toContain("Сам файл не исправляй")
})

test("a step self-check uses a summary unless the card or request needs rows", async () => {
  const step = skill.split("## Пошаговая сборка\n")[1]?.split("\n## ")[0] ?? ""
  const workflow = await Bun.file(new URL("../skills/loginom-automation/references/workflow.md", import.meta.url)).text()
  expect(step).toContain("Если просьба требует значений, прочитай и покажи их")
  expect(step).toContain("`read.sample_rows:0`")
  expect(step).toContain("Настройка чтения в карточке узла важнее значения по умолчанию")
  expect(step).toContain("`row_count`")
  expect(chain).not.toContain("sample_rows:100")
  expect(workflow).toContain("Для самопроверки шага используй `read.sample_rows:0` по умолчанию")
  expect(workflow).toContain("Настройка чтения в карточке узла важнее значения по умолчанию")
})

test("automation guidance scopes package saving to a request or the full-source checkpoint", async () => {
  const finish = skill.split("## Завершение\n")[1]
  expect(finish).toContain("Итоговый пакет сохраняй только по явной просьбе пользователя")
  // Owner blocker 22.12.2026: the full calculation stayed unsaved while the server kept the agent's sample checkpoint.
  expect(finish).toContain("; checkpoint выборки обнови.")
  expect(finish).toContain("Для сохранения вызови `package.save_checkpoint` и дождись\nквитанции")
  expect(finish).toContain("`package.save_as` с переоткрытием нужен при соответствующем запросе")
  const root = new URL("../skills/loginom-automation/", import.meta.url)
  for (const path of ["references/large-files.md", "references/workflow.md"]) {
    const reference = await Bun.file(new URL(path, root)).text()
    expect(reference, path).toContain("Если пользователь запросил результат по всему файлу")
    expect(reference, path).toContain("промежуточный checkpoint")
  }
  expect(await Bun.file(new URL("references/large-files.md", root)).text()).toContain("Промежуточный checkpoint хранит выборку: обнови его")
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

test("automation describes the selected node type and modes before apply and again after a package change", () => {
  expect(skill).toContain("Перед `dock_node_apply` вызови `dock_action_describe` с типом узла и нужными `modes`")
  // 11 (owner decision 15.12): only a package change resets the cards; transitions inside it keep them.
  expect(skill).toContain("Смена пакета (`open_package`, `new_draft`) сбрасывает карточки: снова `dock_action_describe` с `modes`; внутри пакета они сохраняются.")
})

test("input replacement requires an explicit user request and preserves the downstream node", async () => {
  const canvas = await Bun.file(new URL("../skills/loginom-automation/references/canvas.md", import.meta.url)).text()
  expect(skill).toContain("вставка узла и замена входа")
  for (const rule of ["inputs[].replace_existing:true", "только по прямой просьбе пользователя",
    "Отказ занятого входа", "Создай новый фильтр с входом от прежнего источника",
    'target.kind:"existing"', "Не пересоздавай группировку или Export", "только связи на указанном табличном",
    "переменные и деревья не поддержаны", "replaced_links", "При `AMBIGUOUS` не повторяй"]) expect(canvas).toContain(rule)
})

// beta-stabilize 1a (owner 15.12): a link is removed without replacement only on the user's word.
test("link removal without replacement is a graph-only edit on an explicit user request", async () => {
  const canvas = await Bun.file(new URL("../skills/loginom-automation/references/canvas.md", import.meta.url)).text()
  expect(skill).toContain("вставка узла и замена входа или удаление связи")
  for (const rule of ["remove_inputs:[{source:", "по прямой просьбе пользователя отключить", 'target.kind:"existing"',
    'parameters:{}, inputs:[], mappings:[], finish:"done"', "единственной на этом входе", "NOT_APPLIED",
    "только табличные", "Узлы не удаляй", "removed_links", "Замену и удаление связи"]) expect(canvas).toContain(rule)
})

test("frequent recoverable mistakes have concrete preventive forms within the entry budget", () => {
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
  // 0.4.0 hint growth: REST replacement (#1235) and XLSX/REST type hints (#1239), each verified live.
  // The 39 000 B internal limit leaves headroom under the owner's 40 000 B budget.
  expect(Buffer.byteLength(skill)).toBeLessThanOrEqual(39_000)
})

test("existing Import edits retain verified source and Close requires a complete first form", () => {
  expect(skill).toContain("resend the exact parameters.source from the verified upload/storage receipt together with settings (including column/type patches)")
  expect(skill).toContain("Only unchanged Execute may omit source")
  expect(skill).toContain("After preview_only/Close nothing is saved: send complete settings.source (encoding, first_line_as_title, rows_to_skip)")
  expect(skill).toContain('explicit decimal_separator "." or ",", never "Не задано (…)"')
  expect(skill).toContain('columns or auto_detect_columns:"new"/"all"')
  expect(skill).toContain("Reuse the verified delivery; do not upload again")
  expect(Buffer.byteLength(skill)).toBeLessThanOrEqual(40_000)
})

test("missing Loginom connection directs the user to settings without searching for credentials", async () => {
  const browser = await Bun.file(new URL("../skills/loginom-automation/references/browser.md", import.meta.url)).text()
  expect(skill).toMatch(/LOGINOM_CONFIG_REQUIRED[\s\S]*?unconfigured[\s\S]*?references\/browser.md/)
  const entry = skill.split("\n## ")[0]
  // The card asks for the address and the account; the model never sends the person to look for the settings.
  expect(entry).toContain("вызови `loginom_connection_required`")
  expect(entry).toContain("без поиска конфигураций/ключей")
  expect(browser).toContain("LOGINOM_CONFIG_REQUIRED")
  expect(browser).toContain("state=unconfigured")
  expect(browser).toContain("вызови `loginom_connection_required`")
  expect(browser).toContain("«Настройки → Loginom»")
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
    expect(skill).toContain(`[читать](references/nodes/${type}.md)`)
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
  expect(skill).toMatch(/пользователь называет поле или колонку[\s\S]*?RequestId[\s\S]*?Key[\s\S]*?EchoPath/)
  expect(skill).toMatch(/выходное техническое имя[\s\S]*?ровно[\s\S]*?без приставок[\s\S]*?Returned[\s\S]*?переводов[\s\S]*?суффиксов/)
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
  expect(skill).not.toContain('используй `parameters:{null_marker:""}`')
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
  expect(chain).toMatch(/ближайш[\s\S]*?предыдущ[\s\S]*?один раз[\s\S]*?finish:"execute"/)
  expect(chain).toMatch(/повтори настройку[\s\S]*?новым operation_id/)
  expect(chain).toContain("не нарушает правило одного расчёта")
  expect(chain).toContain("Последний вычисляющий узел")
  expect(chain).toMatch(/`loginom_dock_node_read` читает выход последнего\s+завершённого выполнения и ждёт идущее/)
  expect(chain).toContain('Изменения внешнего файла/БД/REST не обнаруживает')
  expect(chain).toContain('После правки источника пользователем или замены файла укажи `execution:"execute"`')
  expect(chain).toMatch(/Не повторяй Execute ради чтения свежего выхода, ответа или экспорта/)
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

// Hunt 02b (27.12.2026): «успешный scan без ошибок типов» left no way to the full file for an export with totals under the
// table, and the agent asked the person to repair the file. Loginom imports such rows, with NULL in the cell.
test("rows that do not fit the column types do not stop the switch to the full file", async () => {
  const large = await Bun.file(new URL("../skills/loginom-automation/references/large-files.md", import.meta.url)).text()
  expect(large).not.toMatch(/без\s+ошибок\s+типов|ошибка\s+конвертации/)
  expect(large).toMatch(/`violations`[\s\S]{0,200}NULL[\s\S]{0,120}`next_step`[\s\S]{0,60}другой\s+файл\s+не\s+проси/)
})

test("relocated large-file and JavaScript rules stay reachable from the entry", async () => {
  const references = new URL("../skills/loginom-automation/references/", import.meta.url)
  const large = await Bun.file(new URL("large-files.md", references)).text()
  const javascript = await Bun.file(new URL("nodes/programming.javascript.md", references)).text()
  expect(skill).toMatch(/XLSX любого размера[\s\S]*?16 МиБ[\s\S]*?10 МиБ[\s\S]*?неизвестного размера[\s\S]*?\(references\/large-files.md\)/)
  expect(skill).toContain("полный расчёт будет после загрузки полного файла")
  expect(large).toContain("число `expected_records` передавать запрещено")
  expect(large).toContain("(workflow.md#серверный-источник-и-cache)")
  expect(skill).toMatch(/Узел JavaScript разрешён только[\s\S]*?\(references\/nodes\/programming.javascript.md\)/)
  expect(skill).toContain("Существующие JS-узлы не удаляй автоматически")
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

// D36 live B05 №3 (Beta 1): the card kept an integer response integer, so the first regression was refused
// (Loginom offers the «Выходное» role only to Real fields) and the agent added a converting Calculator.
test("D36 the linear regression card makes the response Real before the node", async () => {
  const card = await Bun.file(new URL("../skills/loginom-automation/references/nodes/datamining.lin_regression.md", import.meta.url)).text()
  expect(card).toContain("Real — дробные поля и Y: целому Y Loginom не даёт роль «Выходное»")
  expect(card).not.toContain("явно запрошенный Y")
  expect(new TextEncoder().encode(card).length).toBeLessThanOrEqual(6000)
})

// A13 live №4 (Beta 1): after a requested relink the upstream type changed and Dock's next_step said to replace the
// Grouping (new node, then delete the old one); the agent refused to delete without an explicit request and stopped.
// Owner decision 16.12: that replacement is part of the requested change; tell the user about it.
test("A13 the deletion rule admits Dock's node replacement route and requires telling the user", () => {
  expect(skill).toContain("Узел удаляй только по явной просьбе пользователя или по next_step замены узла от Dock")
  expect(skill).toContain("(сообщи о замене)")
  expect(Buffer.byteLength(skill)).toBeLessThanOrEqual(39_000)
})

// D17(в), owner decision 3: the agent saves its own copy under a new free name when the user asks; it never overwrites.
test("the agent copy section offers a named save without overwriting", async () => {
  const workflow = await Bun.file(new URL("../skills/loginom-automation/references/workflow.md", import.meta.url)).text()
  const copy = workflow.split("## Копия агента\n")[1]?.split("\n## ")[0] ?? ""
  expect(copy).toContain("сохранить копию под своим именем, вызови `package.save_as`")
  expect(copy).toContain("`conflict_policy: \"fail\"`")
  expect(copy).toContain("Занятое имя не перезаписывается; назови пользователю путь")
  expect(copy).toContain("Новую версию или замену исходного пользователь выбирает в карточке изменений")
})

test("a question about the data does not add a node to the package", () => {
  expect(skill).toContain("Ответ есть в результате — прочитай, узел не добавляй.")
})
