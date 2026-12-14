# Authoring: поддержанный формат решений

Прочитай общий формат и только раздел текущей operation. Это вход комплектного `prepare --authoring ... --facts ...`, а не готовый план и не разрешение записи. Смысл групп, состав, тексты и basis задаёт автор по фактам. Примеры ниже — отдельные selection для условных трёх вычислений; placeholders заменяются точными сохранёнными идентичностями. Они не являются bulk defaults для другого пакета.

## Общий формат

Сохрани из scaffold `schema: "package-beautify-authoring-1"`, `snapshot_sha256`, `operation` и точный `step_id`; заполни непустой `basis` и `selection` текущей операции. Не меняй вручную native provenance, GUID или source hashes. Неизвестные поля, несовпадающие snapshot/operation, неполные partition и дубли отвергаются.

NodeRef: `{"case":"EXACT_CASE_ID"}` из текущего node_index, exact case, только выбранные модули. На продолжении с `--work WORK --step STEP` также разрешены `{"original_case":"ORIGINAL_CASE_ID"}` и `{"group":{"step":"BIRTH_STEP","module":"BIRTH_MODULE","scope":"BIRTH_SCOPE","id":"AUTHORED_GROUP_KEY"}}`; они разрешаются только проверенной историей, а не угадыванием текущего GUID. ScopeRef: `{"module":"MODULE","scope":""}` для ROOT, точный nested scope или `{"owner":NodeRef}`. NoteRef: `{"module":"MODULE","scope":"SCOPE","id":"SCOPED_ANNOTATION_ID"}`; это scoped annotation id, не DisplayName. Endpoint: `{"node":NodeRef,"port":"EXACT_PORT","basis":"Source result responsibility"}`.

В начальном authoring можно добавить `project`: `original_goal` (непустой текст), `steps` (массив `{id,operation,goal}` с текущим step и только реально объявленными будущими шагами), `quality_goal` (скопируй целиком из generated contract без понижения), необязательный `required_results`. Каждый required result: `{id,node:{case:"EXACT_CASE_ID"},port,visible_at:"module-root",basis}`; id/port/basis непустые, case — точный текущий selected case (не history ref). Комплектный prepare сам формирует native source; последующие proofs — по [контракту результатов](runs.md). Будущие late proofs остаются обязательствами, не waiver. На продолжении `--work/--step` поле project запрещено: sealed contract сохраняется. В `project.steps` необязательные явные boolean-флаги фиксируют обещанные результаты: `require_module_split` допустим только для Modules; `require_notes`, `require_renames`, `require_adaptive_layout` — только для Editorial. Задавай их по конкретным обещаниям, без bulk defaults; после begin контракт sealed. Подробности — в [Runs](runs.md).

Whole-package роли, долги, результаты и notes preservation scope входят в один проект до одного согласования; selection заполняется только для текущей operation. Полный fresh individual Editorial audit нужен после изменения head, до keep/rename и текста заметок. Сначала материализация, native sizing/bind/preflight ближайшего кандидата; затем один конкретный план и managed исполнение.

## Structure

`selection.scopes` — массив `{scope:ScopeRef,retain:[NodeRef],groups:[Group],notes:NotePolicy}`. Group: обязательные непустые `id,name,basis` и явный `terminal_role` для свежего authored маршрута; необязательные `members:[NodeRef]`, `groups:[Group]`, `results:[Endpoint]`, `completion:[Endpoint]`. Ключи вложенных групп уникальны во всём выбранном scope. Retain и все группы образуют полный уникальный partition ordinary Nodes текущего scope; ServiceNodes не включаются в группы.

NotePolicy: `{home_review:"complete",unassigned:"retain-in-source-scope",moves:[{note:NoteRef,group:"GROUP_KEY",basis:"Смысловое обоснование"}]}`; group может быть null для исходного scope. Исходный NoteRef должен совпадать с `selection.scopes[].scope`; target group, включая ключ вложенной группы, должен быть объявлен в той же исходной scope selection. После применения заметка может перейти в новую дочернюю группу; null сохраняет её в исходном scope. Повторное потребление запрещено. Исходные blank notes сохраняются; назначение нового owner задаётся явно.

<!-- selection:structure -->
```json
{
  "scopes": [
    {
      "scope": {
        "module": "$MODULE",
        "scope": ""
      },
      "retain": [],
      "groups": [
        {
          "id": "calculations",
          "name": "Calculations",
          "basis": "Related calculation responsibility",
          "members": [
            {
              "case": "$CASE_A"
            },
            {
              "case": "$CASE_B"
            }
          ],
          "groups": [],
          "results": [
            {
              "node": {
                "case": "$CASE_A"
              },
              "port": "out",
              "basis": "Inspect the responsible result"
            }
          ],
          "completion": [],
          "terminal_role": {
            "kind": "working",
            "basis": "Produces the selected calculation result",
            "principal_result": 0
          }
        },
        {
          "id": "retained",
          "name": "Retained calculation",
          "basis": "Separate calculation responsibility",
          "members": [
            {
              "case": "$CASE_C"
            }
          ],
          "groups": [],
          "results": [
            {
              "node": {
                "case": "$CASE_C"
              },
              "port": "out",
              "basis": "Inspect the responsible result"
            }
          ],
          "completion": [],
          "terminal_role": {
            "kind": "working",
            "basis": "Produces the selected calculation result",
            "principal_result": 0
          }
        }
      ],
      "notes": {
        "home_review": "complete",
        "unassigned": "retain-in-source-scope",
        "moves": []
      }
    }
  ]
}
```

## Modules

`selection`: `placement` = `root` или `integration`; `modules` — массив `{key,display_name,create?,integration_display_name?,members?:[NodeRef],results?:[Endpoint]}`. Create — явный boolean; новый key сопоставляет native оператор, не угадывай Unit. Для каждого перемещаемого исходного модуля нужна строка его display_name. Members — только целые текущие ROOT модели; дубли и leaf/nested переносы отвергаются. При root непустые results запрещены. При integration допускаются не более четырёх результатов через существующий visible_route; результат обязан перемещаться в эту destination. См. [Modules](modules.md).

<!-- selection:modules -->
```json
{
  "placement": "root",
  "modules": [
    {
      "key": "$MODULE",
      "display_name": "Origin",
      "members": []
    },
    {
      "key": "destination",
      "create": true,
      "display_name": "Calculations",
      "members": [
        {
          "group": {
            "step": "$STRUCTURE_STEP",
            "module": "$MODULE",
            "scope": "",
            "id": "calculations"
          }
        }
      ],
      "results": []
    }
  ]
}
```

## Archive

`selection`: `policy` = `new-only` или `append-existing`, `roots:[{node:NodeRef,basis}]`, `notes:[{note:NoteRef,roots:[NodeRef],basis}]`. Roots — ordinary узлы; notes ссылаются только на выбранные roots своего модуля. Заметки уже включённого subtree нельзя потреблять второй раз. Append-existing требует единственного поддержанного ROOT owner. None_observed не доказывает устаревание; required demand и unknown сохраняют guards.

Необязательный `module_options:[{module,detach_data_links:[{scope,id}]}]` задаёт точный непустой список cuts выбранного модуля, не boolean. Отказ и proof обязательны по [Archive](archive.md).

<!-- selection:archive -->
```json
{
  "policy": "new-only",
  "roots": [
    {
      "node": {
        "group": {"step": "$STRUCTURE_STEP", "module": "$MODULE", "scope": "", "id": "retained"}
      },
      "basis": "Explicit out-of-scope calculation responsibility"
    }
  ],
  "notes": []
}
```

## Editorial

`selection.names:[{node:NodeRef,decision:"keep"|"rename",new?,basis}]` покрывает все selected ordinary cases ровно один раз; для rename нужен непустой new. Нет обязательной квоты переименований; каждый keep имеет собственное основание. `layout_scopes:[ScopeRef]` дополнительно выбирает области; при раскладке требуется `layout` по [Notes](notes.md).

`documentation:[{scope:ScopeRef,key,text,sources,preserve_text,append_source_text,basis,evidence,overview}]`: key/text/basis непустые; sources = `"all-in-scope"` или список точных NoteRef из этого scope. Preserve_text и append_source_text — обязательные явные boolean, не подразумеваемые значения. При наличии documentation покрываются все scopes выбранных модулей и все исходные annotation objects, включая blank frames. Evidence = `"direct-ordinary-nodes"` или список точных NodeRef текущего scope. Для пустого nested scope требуется один exact ordinary owner; пустой ROOT не поддержан. В одном scope разрешены несколько записей с разными key и непересекающимися sources. При нескольких записях явно задай overview:true ровно для одной; остальные overview:false создают самостоятельные заметки без дополнительной coverage. Единственная запись может опускать overview (legacy overview). Шаблон создаёт один обзор, который описывает поток и содержит буквальные цитаты источников этой области. Явные отдельные записи читаются для совместимости с ранее подготовленными планами. all-in-scope означает осознанное потребление всех заметок, а не подбор источников по близости. Source facts, own settings, source-evidence review, coverage, sizing и current head обязательны; XML не доказывает native execution. Пример ниже показывает только rename/layout, не заменяет notes renewal.

<!-- selection:editorial -->
```json
{
  "names": [
    {
      "node": {
        "case": "$CASE_A"
      },
      "decision": "rename",
      "new": "Calculation A",
      "basis": "Configured calculation responsibility"
    },
    {
      "node": {
        "case": "$CASE_B"
      },
      "decision": "keep",
      "basis": "Current label matches responsibility"
    },
    {
      "node": {
        "case": "$CASE_C"
      },
      "decision": "keep",
      "basis": "Current label matches responsibility"
    }
  ],
  "documentation": [],
  "layout": {
    "mode": "adaptive",
    "viewport": {
      "width": 1400,
      "height": 800
    }
  }
}
```

## Native options и сложные границы

`native_options` только передаёт уже поддержанные native поля: Structure — activation_policy, structure_goal, element_budget, delivery_context, dependency_access_adjustments, catalog_relocations, hierarchy_relocations, transport_unwraps, boundary_splits, carrier_projections, input_internalizations, source_restructures, reference_specializations, closed_context_unwraps, scope_input_projections, reference_output_forwardings, common_starts, export_completions, retained_table_references; Modules — root_input_strategy; Archive — inherited_bindings; Editorial — без native options. Их точные формы и guards находятся в [Workflow D03–D04](workflow.md), [Structure](structure.md), [Modules](modules.md), [Archive](archive.md) и выбранных branch references. Не добавляй поля по догадке и не используй passthrough как permission, API waiver или замену proof.

В обычном маршруте используй home_review="complete": каждый исходный NoteRef текущего scope, включая пустые заметки, ровно один раз получает group или null и непустой basis. Полный исходный текст/hash доступны в source-facts /scopes; null явно сохраняет текущий дом. Без home_review прежняя форма совместима. Перед решением сопоставь текущую и новую метки scope, настройки дочерних операций и назначение заметки вместе, включая новые обёртки; ранее выбранное имя не является доказательством смысла.

Новые метки и объяснения должны согласовываться с фактически настроенными ключами, измерениями, агрегатами и направлением обработки. Прежние подписи, авторские пояснения и названия из плана — контекст, который может быть ошибочным; противоречащий им настроенный состав имеет приоритет. Обязательный исходный текст сохраняй дословно как явно атрибутированную Markdown-цитату внутри обзора фактической области. Проверяй предлагаемое имя scope и назначение заметки вместе. Выданный review_declared_grouping требует чтения сохранённого bounded view, role_projection и штатной пагинации/recovery до authoring; compact envelope не заменяет чтение. Проектор покрывает только TBGGroupDataEngine. Для pivot/join читай собственный XML, настройки и направленные связи; проекция не доказывает деловой смысл, хронологию или эффективный унаследованный вход. Неизвестное остаётся неизвестным.

Техническая опция Structure native_options.same_module_relocations:[{module,scope:"",group:"GROUP_KEY"}] разрешает только заново доказанное перемещение существующих native synchronization Links внутрь объявленной верхней группы того же модуля. Оба исходных ordinary узла должны оказаться в одном точном конечном workflow; общий предок недостаточен. Допустима только native форма Item с Guid и единственными SourcePort/TargetPort с NodeGuid/PortGuid, без неизвестных полей или дочернего payload; они не удаляются ради допуска. Исходные ссылки, роли служебных портов, payload и порядок сохраняются, пересекающие sync и malformed/cyclic proof отвергаются. Без опции прежние ограничения действуют. За пределами явно описанных ниже узких proofs это не разрешает GlobalNodeID/PropBinder/условные/непрозрачные или catalog-переносы: их независимые guards и поддержанные proofs сохраняются. Отдельного пользовательского согласования эта техническая опция не создаёт.

Для той же опции допустима узкая FileName-привязка собственных native TBGImportTextFile, TBGImportExcelFileEngine и TBGExportExcelFile: единственный Component/PropBinder/PropertyBindSavers/Item с Name=PropertyPath=FileName.Engine.Root. и literal ASCII VariableName. Единственный ControlVariables обычного InputPorts должен иметь исходный TuneVariablesSocket с SyncThroughVariables=true и единственный исходный V-поток от узла в том же точном конечном workflow. Пустой кеш допустим и не доказывает наличие runtime-значения. Binder, default, сокет (включая отсутствие Virgin), endpoint, payload и порядок исходной ссылки сохраняются; снимается только соответствующий binding pin. Неизвестные формы, пересечения и остальные независимые guards сохраняют отказ. Это не квалификация полного API и не разрешение ROOT/Global/условного захвата переменных.

Для same_module_relocations поддержано сохранение уникального explicit GlobalNodeID перемещаемого private ROOT-узла в том же Unit. Свежий индекс и скан всех собственных XML допускают только определение и строго распознанный nonactivating BaseNode observer; неизвестные атрибуты, текст, комментарии, PI, неоднозначность и наследование сохраняют отказ. Для typed BaseNode сериализованный target остаётся GlobalNodeID, физический target учитывается отдельно; ссылка переносится вместе с экземпляром с исходным payload. Внешний источник остаётся unresolved, API не считается проверенным. Снимаются только доказанные identity-причины; reference/control/opaque/service/catalog/hierarchy ограничения сохраняются. Actual inventory, component и observer payload проверяются заново; inverse использует actual payload.

## Supported native options

Для выбранной прямой Structure-группы укажи на верхнем уровне `graph_cuts: [{module, scope, group, sha256}]`. `group` содержит список идентификаторов от новой верхней группы до нужной вложенной группы, например `["phase", "detail"]`. `sha256` берётся из `physical_cut.binding_sha256` свежего запроса `hierarchy/cut` для полного состава группы и её потомков. Prepare переносит поле в choices. Bind и preflight сверяют его с фактическим планом и текущим анализом. После смены состава или снимка обнови разрез. Если план включает предварительное преобразование графа, получи следующий разрез по результату этой операции.

До объявления pin непреодолимым прочитай `recipe.authoring_contract.supported_native_options` и `/dossier/native_option_contract` в сохранённых source-facts. Это поддержанные кандидаты, не доказательство допуска узла. Exact module/scope/node refs остаются исходными; смысловой состав и ключи групп выбирает агент. Технические опции добавляются в `native_options` авторского файла, затем выполняются прежние materialize → bind/preflight. Новый цикл согласования для этих опций не нужен после принятого конкретного плана.

- Structure: `same_module_relocations:[{module,scope:"",group:"AUTHORED_TOP_GROUP_KEY"}]` — замкнутая совместная группировка ROOT внутри исходного Unit. Поддержаны точные native sync, FileName binding и Global/BaseNode proofs. Для существующих внешних Exec допускается только сохранённый закрытый local envelope и каждый исходный delivery: unknown opaque source не пересекает границу; известный T или canonical ROOT PackageVariables V может прийти через identity relay к тому же исходному inlet. Полные Component/defaults/порты/привязки и activation/order сохраняются, новый effective API не выводится. Неизвестные контексты и остальные guards сохраняют отказ.
- Structure: `catalog_relocations:[{module,scope,declaration,base,group}]` — включая доказанный autogenerated native filter без alias/callers. Его declaration и физическая base перемещаются вместе с замкнутыми viewers, исходное отсутствие доступа сохраняется. Эта группа остаётся в исходном модуле при последующем Modules.
- Modules: `context_policy:"verified-subset",root_input_strategy:"preserve"` при `selection.placement:"root"`. Все затронутые ROOT ordinary должны быть материализованными моделями. Перемещаются выбранные целые T-модели; package Variables.xml, прежние владельцы и локальные bindings сохраняются, новые UserVariables пусты. V/opaque/catalog-контексты остаются в исходном модуле. Module quotient cycle сам по себе не является отказом: нужны свежие native reference/typed-port multiset и actual/inverse proofs; настоящий цикл или неизвестная нужная связь запрещены.
- Editorial: `title_mode:"manual"` только для явно выбранных rename. Исходные absent/true/false становятся false, новый DisplayName требует смысловых фактов. Внешние и unresolved-компоненты всегда выбирают keep с явной причиной и сохраняют точные исходные метку и presence/value флага. Определённо локальные ссылки не исключаются по одному типу. Unknown raw, inherited и reserved контекст закрыты. Без опции прежняя false-only политика неизменна.

Свежая immutable-source проверка сохранённого opaque вызова отдельно учитывает реальный путь через identity relay и native bindings; API остаётся unknown. Положительно известная локальная ширина сверх лимита по любой стороне всё равно запрещена. Ни capsule, ни `accept_partial` этого не скрывают. XML-проверки не подтверждают native исполнение или отображение Loginom.

## Генерируемое предложение и чтение результатов

См. [единый маршрут предложения](proposal.md): paged facts и адресное восстановление пропусков, optional strict proposal в authoring, generated Markdown до одного согласования, фактические execution/stage summaries и идентичности итоговой пары. Этот маршрут сохраняет legacy authoring, текущие guards и pending/recovery ограничения.


Fresh Structure uses `terminal_interface_policy: reviewed-working-interfaces-v1` in the snapshot, facts, authoring and managed contract. Do not remove or downgrade it. Review `/terminal_interface_inventory` alongside the exact partition. Each new group needs `terminal_role: {kind:"working", basis:"...", principal_result:0}`; the integer selects that same group's existing typed `results[]`. Publish the responsible computation, not an equal-schema neighbour. Every outputless original leaf in a working group and its descendants requires explicit existing `completion[]` coverage. This review does not activate dormant operations automatically. A newly created retained group cannot currently attach the existing retained-context proof: keep exact registered source contexts with their supported evaluator or report the unsupported boundary, never invent an exemption.

For Modules integration use existing results plus optional `completion:[{source_module,node,port,basis}]`, selecting a moved whole ROOT model's standard SyncOut. All known descendant contributors must already reach canonical Output.SyncIn; mixed data/completion models are supported. Missing/unknown/partial aggregate proof is a limitation, not a dataset. Working integration wrappers must expose a selected principal and complete completion routes. ROOT placement is unchanged.

Overview text explains the flow. Quote substantive source caveats inside the overview of the responsible or shared scope and attribute them there. Generic frame labels do not automatically become useful explanations: supported renewal/removal with preserve_text:false needs explicit semantic justification in the single plan, while exact source accounting and user restrictions remain binding. Fresh managed adaptive layouts must fit their declared viewport at finish; bounded search exhaustion is not proof of impossibility. Repair, rehome or repartition before finishing.

Перед общим согласованием выполни review_context_before_approval по сохранённым /scopes и адресным source facts: сопоставь дома заметок, общие оговорки и предлагаемые границы. После переноса модулей, перед Editorial, выполни review_current_context_before_editorial на свежем источнике. ROOT другого модуля не покрывает перемещённый маршрут: обеспечь локальную оговорку или короткую читаемую ссылку на её место. Подписи формул объясняй через настроенные исходное выражение и целевое поле; неподтверждённый деловой смысл оставляй неизвестным. Это самостоятельная смысловая работа внутри одного плана, не новый вопрос пользователю и не доказательство корректности. После сокращения перечитай затронутые утверждения и ссылки на оговорки.
Свежий шаблон authoring создаёт один обзор на область с sources:"all-in-scope" и layout.presentation:"compact". Опиши поток, затем атрибутируй существенные авторские фрагменты внутри той же заметки. При append_source_text:true компилятор добавляет каждый исходный непустой фрагмент как Markdown-цитату. При preserve_text:true проверка снимает только префикс цитаты и сверяет исходные символы, пробелы и переносы строк с полным provenance. Исходные пустые рамки входят в карту потребления. Заполни текст, основание и обе политики сохранения явно. Необязательное deduplicate_source_text:true объединяет только полностью совпадающие фрагменты внутри одной заметки, сохраняя все исходные IDs и provenance. По умолчанию каждый непустой фрагмент добавляется отдельно.

Необязательный bind-design --prediction-report REPORT --note-preview FILE строит только ранний прогноз на точном predicted next-stage снимке. Sidecar package-beautify-note-preview-1 связывает source_sha256 и plan_sha256 (digest плана), layout и scopes: module/scope, полезный overview, attribution, точные sources [{module,scope,id}] исходных заметок и forms:["combined"] для компактного обзора. Явная форма separate доступна для ранее подготовленных прогнозов. Все заметки выбранной области учитываются; неизвестные дома дают pending. Содержание и literal source text не сокращаются автоматически, формы сохраняют один semantic home. editorial_preview — forecast без write authority и semantic PASS; изменённые source/plan/draft/graph/captions/profile/text model инвалидируют его. После переноса обязательны свежие финальные authoring, sizing и публичные proofs. Не запускай preview без готовых полезных текстов или повторные whole-package sizing только ради диагностики.
При review_branch_partition_compression сопоставь карточку полного дерева Filter, отрицания, реальные входные/выходные порты и связи с точными авторскими basis/overview. Карточка находится в authoring-audit.json#/branch_partition_cards и не доказывает истинность текста. При неизвестном смысле опиши буквальный предикат; альтернативный выход — строки выбранного входа, не удовлетворяющие ему, а не придуманная исключительная деловая категория.

Перед begin/общим согласованием используй draft_targeted_note_preview для перемещаемых непустых исходных заметок: подготовь полезные короткие overview/attribution только затронутых домов и явно разрешённые формы. Это ограниченный ранний draft, а не весь будущий Editorial с аудитом всех меток/областей; финальные свежие тексты и sizing обязательны. plan_sha256 — digest JSON-плана decisions.digest (SHA-256 канонического json.dumps с sort_keys=True, ensure_ascii=False, separators=(",",":"))), не hash байтов файла. Точные predicted module/scope бери из сохранённых prediction-report source_cases.future_location и graph с адресным recovery; GUID групп самостоятельно не конструируй. Опциональное deduplicate_source_text в sidecar принимает только boolean, default false; true применяется одинаково к обеим формам, сохраняя все IDs/provenance и различая пробелы/подстроки. Preview не обещает ускорения и требует проверки полезности на фактическом прогнозе.
