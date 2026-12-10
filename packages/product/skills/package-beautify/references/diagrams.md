# Приведение сценария в порядок: от цели к результату

Схемы идут от краткого обзора для обсуждения к единому подробному маршруту и отдельным решениям. Критическая приёмка общего улучшения — фактическая смысловая декомпозиция по лучшему исследованному проекту; без проверенной декомпозиции пакет не обновлён. Неподдержанная косметика не останавливает независимую декомпозицию. [Правила приёмки декомпозиции и косметического ограничения](runs.md#критическая-приёмка-декомпозиции) сохраняют guards, caps и обязательные результаты, геометрию и маршруты. Editorial-only/no-op закрывает свой объём без заявления новой декомпозиции; missing cosmetic step остаётся partial_original_goal, без полного original goal.

## Обозначения

Внутри блоков — только действия. **Цвет рамки** показывает исполнителя:

| Исполнитель | Рамка | Ответственность |
| --- | --- | --- |
| **LLM** | Фиолетовая | Понять назначение, выбрать границы, составить планы, метки и заметки; оценить смысл результата |
| **Алгоритм** | Синяя | Комплектные скрипты и детерминированные инструменты: извлечь факты, проверить условия, изменить XML и измерить результат |
| **Пользователь** | Серая | Задать источник и объём; дать согласие там, где оно необходимо |

Агент вызывает алгоритмические инструменты, но их вычисления и проверки показаны отдельно от его смысловых решений. Блок пользователя учитывает уже данное поручение: он не означает обязательного повторного вопроса.

**Цвет фона** обозначает назначение, независимо от исполнителя: **синий** — работа и обработка; **жёлтый** — условия, согласования и ограничения; **зелёный** — результат доставлен и исходная цель достигнута; **красный** — отказ или остановка. Принятый частичный результат после доставки остаётся жёлтым; готовность до публикации ещё не является зелёным выходом. Формы и подписи сохраняют смысл без цвета.

Сохранность, геометрия и численные критерии проверяются алгоритмически. Соответствие структуры смыслу, качество меток и заметок оценивает LLM; положительный ответ модели не заменяет проверки скриптов. Корректный промежуточный результат может ещё не достигать итогового бюджета, если следующий согласованный этап предусмотрен; исходная цель остаётся обязательной до завершения.

## Файловый вход и единый план

Начальный маршрут из [SKILL.md](../SKILL.md) отделён от сложного дерева операций ниже. Один общий план разрешает технический выбор в согласованном объёме; permissions и source-bound proofs сохраняются.

[Отдельная схема](diagrams/file-entry.mmd)

```mermaid
flowchart TD
  %% Planning evidence: concrete whole proposal; nearest native stage proved separately; later pending; observations never approval.
  FE_TOOLS["Локальный файл: default builtin bash/read/edit/write/skill<br/>Без proactive loginom-automation/package-docs; не запускать Loginom, сервер или браузер"]
  FE_ALLOWED{"Вышестоящие инструкции и permissions допускают файловый маршрут?<br/>Нужные инструменты доступны?"}
  FE_STOP["Остановить зависимую обработку<br/>Назвать операцию и источник ограничения"]
  FE_RUNTIME{"Runtime preflight: Python 3.9–3.15 и lxml доступны?<br/>Без автоматической установки и смены профиля"}
  FE_FACTS["Один propose → prepare → planning-index / точные facts → authoring<br/>Сложные операции: отдельное дерево full-process.mmd"]
  FE_PLAN["Один конкретный общий план с последствиями и ограничениями<br/>Одно согласование; plan-only и явные запреты сохраняются"]
  FE_AGENT["В согласованном объёме агент выбирает поддержанные операции и флаги<br/>Без повторного согласия по объектам; source-bound guards обязательны"]
  FE_TOOLS --> FE_ALLOWED
  FE_ALLOWED -->|нет| FE_STOP
  FE_ALLOWED -->|да| FE_RUNTIME
  FE_RUNTIME -->|нет| FE_STOP
  FE_RUNTIME -->|да| FE_FACTS
  FE_FACTS --> FE_PLAN
  FE_PLAN -->|исполнение согласовано| FE_AGENT

  classDef process_actorLLM fill:#EAF2FF,stroke:#7651A8,color:#17324D,stroke-width:3px;
  classDef decision_actorLLM fill:#FFF3CD,stroke:#7651A8,color:#594400,stroke-width:3px;
  classDef stop_actorLLM fill:#FFCDD2,stroke:#7651A8,color:#762929,stroke-width:3px;
  classDef decision_actorAlgorithm fill:#FFF3CD,stroke:#3572B0,color:#594400,stroke-width:3px;
  classDef decision_actorUser fill:#FFF3CD,stroke:#667085,color:#594400,stroke-width:3px;
  class FE_TOOLS,FE_FACTS,FE_AGENT process_actorLLM;
  class FE_ALLOWED decision_actorLLM;
  class FE_STOP stop_actorLLM;
  class FE_RUNTIME decision_actorAlgorithm;
  class FE_PLAN decision_actorUser;
```

## Передача выхода созданной ссылки

Узкий opt-in Structure: ROOT new_refs из fresh carrier projection, полный fanout и exact binding; public owner/API/callers и upstream source/carrier остаются на месте. Standalone validate/bind условны и не разрешают запись; managed sealed-prefix replay подтверждает birth stage/hash и current location. Настоящий OutputNode, original deliveries/receiving mapping и actual inverse; все caps/counts действуют. [Публичный контракт](reference-output-forwardings.md).

[Отдельная схема](diagrams/reference-output-forwardings.mmd)

```mermaid
flowchart TD
  %% Planning evidence: concrete whole proposal; nearest native stage proved separately; later pending; observations never approval.
  RF_NATIVE["ROOT native Ref → narrow identity carrier<br/>Полный actual fanout и точный исходный binding"]
  RF_BIRTH{"Fresh sealed managed replay:<br/>carrier proof new_refs birth stage/hash + current ledger location?"}
  RF_COND["Standalone validate/bind: conditional<br/>generated_provenance_verified=false; apply LINEAGE_REQUIRED"]
  RF_GROUP["Explicit reference_output_forwardings<br/>Только выбранные Ref; carrier/source/public owner/callers на месте"]
  RF_ROUTE["Настоящий OutputNode → прежний consumer input<br/>Все original delivery IDs/payload; shared endpoint = один output"]
  RF_TRANSIT["Точный ROOT N-selected+groups <= N; original raw остаются<br/>Inherited debt pending; новые группы strict 10/5/4 + scope limits"]
  RF_ACTUAL["Actual inverse и fresh upstream replay<br/>Каждый historical stage: source/actual evaluator; inherited debt pending, counts честные"]
  RF_NATIVE --> RF_BIRTH
  RF_BIRTH -->|нет managed evidence| RF_COND
  RF_BIRTH -->|да| RF_GROUP
  RF_GROUP --> RF_TRANSIT
  RF_TRANSIT --> RF_ROUTE
  RF_ROUTE --> RF_ACTUAL

  classDef process_actorAlgorithm fill:#EAF2FF,stroke:#3572B0,color:#17324D,stroke-width:3px;
  classDef decision_actorAlgorithm fill:#FFF3CD,stroke:#3572B0,color:#594400,stroke-width:3px;
  classDef process_actorLLM fill:#EAF2FF,stroke:#7651A8,color:#17324D,stroke-width:3px;
  class RF_NATIVE,RF_COND,RF_ROUTE,RF_TRANSIT,RF_ACTUAL process_actorAlgorithm;
  class RF_BIRTH decision_actorAlgorithm;
  class RF_GROUP process_actorLLM;
```

## Обзор

Основной маршрут для демонстрации: понять сценарий, согласовать изменения, выполнить проверенные этапы и доставить результат. Исходник и вычисления сохраняются. Ограниченная цель и полное достижение исходной цели различаются.

[Отдельная схема](diagrams/workflow.mmd)

```mermaid
flowchart TD
  %% Planning evidence: concrete whole proposal; nearest native stage proved separately; later pending; observations never approval.
  INPUT["Исходный сценарий и поручение"]
  ANALYZE["Один compact propose по фактическому SOURCE<br/>Весь пакет; явный editorial goal только по поручению"]
  MEANING["Порученный semantic project и source-witness intent DAG<br/>Для необходимых изменений — непустые IDs и проверка ближайшего этапа; иначе verified no-op"]
  LOCAL_SCOPE["Явный локальный выбор пользователя<br/>Не автоматический fallback из-за одного guard"]
  PROJECT_READY{"Готов весь порученный проект?<br/>Объекты + долги + роли; для изменений DAG/first validated/future obligations, иначе verified no-op/byte equality"}
  SUPPORT{"Доказано, что вся порученная работа заблокирована?<br/>Точный witness и полная область зависимости; local guard/unknown не доказательство; достигнутая цель — no-op"}
  AGREE["Представить один конкретный план после исследования<br/>Ближайший этап проверен; согласовать общий план один раз"]
  STAGE["Перед первым этапом: begin в новом отдельном work<br/>Допустима свежая дочерняя папка в папке исходника<br/>Затем свежий источник, prepare и допуск; долгие команды по одной"]
  CHECK{"Сохранность подтверждена?<br/>Критерии этапа оценены?"}
  SEMANTIC{"Изменения соответствуют порученному объёму?<br/>Редакционный объём/no-op не требует новой декомпозиции"}
  CORRECT["Классифицировать отказ и подготовить допустимое продолжение<br/>Безопасная косметика до apply: пропуск; иная диагностика: до3 попыток на step ID"]
  READY{"Порученная цель и обязательные результаты/геометрия/маршруты проверены?<br/>Все обещанные шаги учтены?"}
  DECOMPOSITION{"Фактическая смысловая декомпозиция по лучшему исследованному проекту проверена?"}
  COMPLETE["Готово: результат порученного объёма доставлен<br/>Редакционный объём/no-op: без заявления новой декомпозиции"]
  PARTIAL["Ограничение раскрыто в согласованном плане<br/>Косметика после декомпозиции; partial_original_goal остаётся partial"]
  STOP["Остановлено<br/>Результат не готов к выдаче"]
  DELIVER["Повторно проверить сохранность и исходную цель<br/>Подтвердить фактический пакет, отчёт и две ссылки"]
  PARTIAL_EXIT["Частичный результат доставлен<br/>Принятое ограничение указано"]
  INPUT --> ANALYZE
  WF_PREPARE["Выданный prepare: ближайшая операция и source-facts/authoring scaffold"]
  WF_FACTS["Structure/Modules: planning-index + адресные полные facts; только current selection + whole project<br/>Editorial: fresh full individual facts на transformed head<br/>Worklist/inspect — адресная диагностика при нехватке фактов"]
  WF_AUTHOR["Явный authoring.json: смысловые решения, note homes и основания; точные case refs<br/>Preview заметок до bind; terminal/completion роли по фактам"]
  WF_COMPILE["prepare --authoring/--facts → native plan/choices и provenance"]
  WF_PROOF["Ближайший sizing/check-results/bind/preflight; поздние proofs pending<br/>Самостоятельная проверка смысла по исходным фактам до согласования"]
  ANALYZE --> WF_PREPARE
  WF_PREPARE --> WF_FACTS
  WF_FACTS --> WF_AUTHOR
  WF_AUTHOR --> WF_COMPILE
  WF_COMPILE --> WF_PROOF
  WF_PROOF --> SUPPORT
  SUPPORT -->|да: вся порученная работа доказанно блокирована| STOP
  SUPPORT -->|нет/неизвестно: адресный worklist и whole-package проект| MEANING
  SUPPORT -->|нет/неизвестно, явный локальный выбор пользователя| LOCAL_SCOPE
  SUPPORT -->|нет: исходная цель уже достигнута, verified no-op/byte equality| PROJECT_READY
  LOCAL_SCOPE --> MEANING
  MEANING --> PROJECT_READY
  PROJECT_READY -->|нет: исследование pending, продолжить worklist| ANALYZE
  PROJECT_READY -->|да| AGREE
  AGREE -->|нужны изменения| STAGE
  AGREE -->|согласованный verified no-op: цель и byte equality проверены| READY
  STAGE --> CHECK
  STAGE -->|известный безопасный косметический отказ sizing/bind/preflight до apply| CORRECT
  STAGE -->|pending или неизвестный исход: check и сохранить work; нарушение сохранности: STOP/recovery| STOP
  CHECK -->|да, критерии выполнены| SEMANTIC
  CHECK -->|корректный промежуточный результат с продолжением| SEMANTIC
  SEMANTIC -->|да| READY
  SEMANTIC -->|нужна переработка| CORRECT
  CHECK -->|иная исправимая диагностика качества| CORRECT
  CHECK -->|нарушение источника или сохранности: STOP/recovery| STOP
  CORRECT -->|есть допустимая коррекция| STAGE
  CORRECT -->|безопасно убрана косметика: остаток плана заново sizing/bind/preflight| STAGE
  CORRECT -->|весь шаг неподдержанная косметика, обязательная геометрия не пропущена| READY
  CORRECT -->|лимит исчерпан| STOP
  READY -->|нужен следующий этап| STAGE
  READY -->|общее улучшение| DECOMPOSITION
  READY -->|явный редакционный объём выполнен или no-op: цель и равенство байтов проверены| DELIVER
  DECOMPOSITION -->|декомпозиция проверена, все обещания выполнены| DELIVER
  DECOMPOSITION -->|декомпозиция проверена, принято только косметическое ограничение| PARTIAL
  DECOMPOSITION -->|цель не доказана| STOP
  READY -->|доказанный частичный объём в пределах плана| PARTIAL
  READY -->|непринятый пробел| STOP
  PARTIAL --> DELIVER
  DELIVER -->|цель достигнута и выдача подтверждена| COMPLETE
  DELIVER -->|принята частичная цель и выдача подтверждена| PARTIAL_EXIT
  DELIVER -->|выдача не подтверждена| STOP

  classDef process_actorUser fill:#EAF2FF,stroke:#667085,color:#17324D,stroke-width:3px;
  classDef process_actorAlgorithm fill:#EAF2FF,stroke:#3572B0,color:#17324D,stroke-width:3px;
  classDef process_actorLLM fill:#EAF2FF,stroke:#7651A8,color:#17324D,stroke-width:3px;
  classDef decision_actorLLM fill:#FFF3CD,stroke:#7651A8,color:#594400,stroke-width:3px;
  classDef decision_actorUser fill:#FFF3CD,stroke:#667085,color:#594400,stroke-width:3px;
  classDef decision_actorAlgorithm fill:#FFF3CD,stroke:#3572B0,color:#594400,stroke-width:3px;
  classDef success_actorLLM fill:#C8E6C9,stroke:#7651A8,color:#194D29,stroke-width:3px;
  classDef stop_actorLLM fill:#FFCDD2,stroke:#7651A8,color:#762929,stroke-width:3px;
  class INPUT,LOCAL_SCOPE process_actorUser;
  class ANALYZE,STAGE,WF_PREPARE,WF_COMPILE,WF_PROOF process_actorAlgorithm;
  class MEANING,CORRECT,DELIVER,WF_FACTS,WF_AUTHOR process_actorLLM;
  class PROJECT_READY,SUPPORT,SEMANTIC,DECOMPOSITION,PARTIAL,PARTIAL_EXIT decision_actorLLM;
  class AGREE decision_actorUser;
  class CHECK,READY decision_actorAlgorithm;
  class COMPLETE success_actorLLM;
  class STOP stop_actorLLM;
```

## Публичное исследование native возможностей

search-boundary возвращает только backend candidate; semantic names/basis и public bind/preflight обязательны. Module diagnostics observational, explicit validate JSON source proofs не cached authority. Full semantic project отделён от validated nearest stage, later pending и unavailable final proof. Unknown API не превращается в zero, waiver или общий отказ от доступного проекта. [Публичный контракт](planning-discovery.md).

[Отдельная схема](diagrams/planning-discovery.mmd)

```mermaid
flowchart TD
  %% Planning evidence: concrete whole proposal; nearest native stage proved separately; later pending; observations never approval.
  PD_FACTS["Один propose SOURCE --report NEW_PROPOSAL --compact<br/>Явно редакционная задача: --goal editorial; иначе структурная цель<br/>Весь пакет, полный отчёт на диске, планирование in_progress"]
  PD_WORKLIST["На свежем сохранённом анализе прочитать нужные worklist и facets через detail_command_template<br/>Следовать next_offset; краткая сводка или конец страницы не доказывают покрытия<br/>Global control bounds и InputNode readiness до обещания caps"]
  PD_PROJECT["Один порученный проект: роли, долги, исходный состав и цена границ<br/>Intact owner учитывает сохранность, не закрывает долг; healthy retain без искусственных изменений"]
  PD_VIRTUAL_CUT["Сравнить варианты hierarchy/cut и маршруты flow<br/>ModelViews: замыкание по узлам с точными портами<br/>Выбранный состав: binding_sha256 в graph_cuts<br/>Свежий Structure preflight и actual inverse<br/>Для фиксированного публичного API: локальный конфликт лимита"]
  PD_BLOCKED{"Доказано, что вся порученная работа заблокирована?<br/>Точный witness и полная область зависимости; local guard/unknown не доказательство; достигнутая цель — no-op"}
  STOP["Остановлено по доказанному общему блокеру<br/>Назвать witness и зависимую область; результат не готов"]
  PD_LOCAL_SCOPE["Только явно выбранный пользователем локальный объём<br/>Самостоятельное сужение требует доказанного блокера всей остальной работы"]
  PD_COVERAGE{"Все объекты + каждый долг + каждая роль покрыты?<br/>Маршрут или точное limitation/consent/blocker extent; Для изменений: DAG + first validated + future obligations; иначе verified no-op/byte equality"}
  PD_AGREE["Один конкретный конечный план, существенные последствия и ограничения<br/>Согласовать план один раз; поздние proofs перечислены"]
  PD_SEARCH["search-boundary с явным scoped ID и budgets<br/>Exhaustion/state limit не доказывают невозможность"]
  PD_SELECT["Backend candidate: semantic names/basis обязательны<br/>Public Structure + fresh bind/preflight отдельно"]
  PD_PRESTAGE["Intent DAG: registered carrier первым; pure prestages отдельно<br/>Body до family; shared specialization до child inputs по original deliveries/uses"]
  PD_NATIVE["Whole materialized unused Generic → fresh exact hierarchy_relocations для каждого переносимого owner (module/scope/id/group)<br/>Generic body → source_restructures; internal leaf Calc → catalog_relocations<br/>BaseNodeGuid: подтвердить локальную базу и сохранить её привязку<br/>Pin не permission; native proof refusal, context/lineage и catalog/views/identity/unknown guards обязательны; implicit ROOT identity: fresh promotion proof"]
  PD_MODULES["Module overview: сгруппировать наблюдения; открыть нужные точные факты<br/>Отсутствующий раздел = unavailable; anchors не approval<br/>Explicit modules validate даёт JSON native facts"]
  PD_PREPARE["Source-bound prepare по сохранённому анализу и выбранной операции<br/>Полные source-facts, authoring scaffold и точные argv; snapshot без write authority"]
  PD_NOTES{"Editorial intent notes в выбранных scopes?"}
  PD_NOTE_EFFECTS["Source-bound note_effects и note_display<br/>Сохранить версию формата и указать риск legacy-конвертации Markdown<br/>Новые GUID всех объектов заметок, включая пустые рамки<br/>Дословный текст с provenance, полное покрытие WorkFlow"]
  PD_NOTE_CONSENT["Показать renewal исходных заметок и package-wide Markdown в одном плане<br/>После согласования агент выбирает технический флаг без повторных вопросов<br/>Требование сохранить GUID → исключить renewal из объёма"]
  PD_NEXT["Ближайший DAG stage: sizing только его заметок, fresh bind/preflight<br/>Проверить technical valid и structural_admission отдельно<br/>Следующие proofs — по фактическим входам, позднее"]
  PD_FINAL{"Final strict proof доступен?<br/>Все models/refs и registered alternatives; unknown API не zero"}
  PD_PENDING["Concrete project + ограничения + named evidence obligations<br/>Будущие proofs pending не блокируют согласие; после него ближайший шаг"]
  PD_PLAN_ONLY["Выдать один конкретный план с ближайшим проверенным этапом и будущими proofs<br/>Plan-only: без begin, stage/apply и сборки пакета"]
  PD_DONE["По согласию — нужные этапы либо verified no-op; только ACTUAL checks закрывают цель<br/>Numeric forecast и unchanged XML этого не доказывают"]
  PD_SAVED["Structure/Modules: planning-index всего пакета; node-facts/detail для текущих границ и неясных ролей<br/>Editorial: свежие полные individual facts после преобразования<br/>Global control bounds и InputNode readiness до обещания caps; unknown сохраняется"]
  PD_AUTHOR["Явный authoring.json: только selection текущей operation + whole project/steps<br/>Полные keep/rename, тексты и basis — на свежем Editorial этапе<br/>Точные case refs и текстовые политики; без собственных компиляторов"]
  PD_MATERIALIZE["prepare --authoring/--facts: native plan/choices и provenance автоматически<br/>Без ручных supplemental choices; semantic proof не автоматический"]
  PD_FACTS --> PD_PREPARE
  PD_PREPARE --> PD_SAVED
  PD_SAVED --> PD_AUTHOR
  PD_SAVED -->|не хватает фактов: адресная диагностика| PD_WORKLIST
  PD_AUTHOR --> PD_MATERIALIZE
  PD_WORKLIST -->|исходник или существенный контекст изменился: новый propose| PD_FACTS
  PD_WORKLIST --> PD_BLOCKED
  PD_BLOCKED -->|да: вся порученная работа доказанно блокирована| STOP
  PD_BLOCKED -->|нет/неизвестно: адресный worklist и whole-package проект| PD_PROJECT
  PD_BLOCKED -->|нет/неизвестно, явный локальный выбор пользователя| PD_LOCAL_SCOPE
  PD_BLOCKED -->|нет: исходная цель уже достигнута, verified no-op/byte equality| PD_COVERAGE
  PD_BLOCKED -->|явно редакционный объём доступен: prepare editorial без структурного поиска| PD_PREPARE
  PD_LOCAL_SCOPE --> PD_PROJECT
  PD_PROJECT -->|проект неполон: witness + guard + operator alternative + следующий запрос| PD_WORKLIST
  PD_WORKLIST -->|сравнить варианты границы| PD_VIRTUAL_CUT
  PD_VIRTUAL_CUT --> PD_PROJECT
  PD_PROJECT --> PD_SEARCH
  PD_SEARCH -->|native candidate| PD_SELECT
  PD_SEARCH -->|supported prerequisites| PD_PRESTAGE
  PD_SELECT --> PD_NATIVE
  PD_PRESTAGE --> PD_NATIVE
  PD_NATIVE --> PD_MODULES
  PD_MODULES --> PD_PREPARE
  PD_PRESENT["Прочитать generated proposal: явные module intents и текущие source/group refs<br/>Markdown + bindings созданы prepare; чтение перед одним согласием<br/>Конечные caps — цели; поздние proofs PENDING; LLM отвечает за смысл"]
  PD_MATERIALIZE -->|legacy без proposal| PD_NOTES
  PD_MATERIALIZE -->|proposal присутствует| PD_PRESENT
  PD_PRESENT --> PD_NOTES
  PD_NOTES -->|да| PD_NOTE_EFFECTS
  PD_NOTE_EFFECTS --> PD_NOTE_CONSENT
  PD_NOTE_CONSENT -->|включить последствия в единый план| PD_NEXT
  PD_NOTES -->|нет: rename-layout или иной оператор| PD_NEXT
  PD_NEXT -->|технически проверено; новые blockers исключены| PD_COVERAGE
  PD_NEXT -->|новый или изменённый blocker: переработать проект| PD_PROJECT
  PD_COVERAGE -->|нет: следующий адресный запрос по сохранённому анализу| PD_WORKLIST
  PD_COVERAGE -->|да| PD_FINAL
  PD_FINAL -->|нет| PD_PENDING
  PD_FINAL -->|да| PD_AGREE
  PD_PENDING --> PD_AGREE
  PD_AGREE -->|запрошен только план| PD_PLAN_ONLY
  PD_AGREE -->|исполнение согласовано| PD_DONE

  classDef process_actorAlgorithm fill:#EAF2FF,stroke:#3572B0,color:#17324D,stroke-width:3px;
  classDef process_actorLLM fill:#EAF2FF,stroke:#7651A8,color:#17324D,stroke-width:3px;
  classDef decision_actorLLM fill:#FFF3CD,stroke:#7651A8,color:#594400,stroke-width:3px;
  classDef stop_actorLLM fill:#FFCDD2,stroke:#7651A8,color:#762929,stroke-width:3px;
  classDef process_actorUser fill:#EAF2FF,stroke:#667085,color:#17324D,stroke-width:3px;
  classDef decision_actorAlgorithm fill:#FFF3CD,stroke:#3572B0,color:#594400,stroke-width:3px;
  class PD_FACTS,PD_SEARCH,PD_PRESTAGE,PD_NATIVE,PD_MODULES,PD_PREPARE,PD_NOTE_EFFECTS,PD_NEXT,PD_DONE,PD_MATERIALIZE process_actorAlgorithm;
  class PD_WORKLIST,PD_PROJECT,PD_VIRTUAL_CUT,PD_AGREE,PD_SELECT,PD_NOTE_CONSENT,PD_PENDING,PD_PLAN_ONLY,PD_SAVED,PD_AUTHOR,PD_PRESENT process_actorLLM;
  class PD_BLOCKED,PD_COVERAGE decision_actorLLM;
  class STOP stop_actorLLM;
  class PD_LOCAL_SCOPE process_actorUser;
  class PD_NOTES,PD_FINAL decision_actorAlgorithm;
```

## Весь процесс — единая подробная схема

Здесь собраны входы, смысловые решения, все варианты согласованного объёма, общий цикл выполнения и доставка. Блок последовательности задаёт рецепт этапов, а не готовые планы на один старый источник. Каждый следующий этап заново привязывается к текущему проверенному результату.

[Отдельная схема](diagrams/full-process.mmd)

```mermaid
flowchart TD
  %% Planning evidence: concrete whole proposal; nearest native stage proved separately; later pending; observations never approval.
  subgraph INPUTS["Источник и факты"]
    CHAT["Вложение в чате"]
    PATH["Путь к файлу"]
    STORAGE["Адрес хранилища"]
    D01["Получить исходник и контекст<br/>Сохранить имя; для локального файла проверить Python 3.9–3.15 и lxml<br/>Операторы работают над файлом без запуска сценария Loginom"]
    D02["Один compact propose с новым полным отчётом<br/>Все собственные модули; внешние ссылки только по метаданным"]
    GRAPH["Исследовать worklist, все нужные страницы и выбранные facets<br/>Module overview и точные witnesses; missing facts остаются unknown<br/>API/workload/movement отдельно"]
  end
  subgraph MEANING["Смысл до геометрии"]
    D03["Назначение результатов и границы модулей<br/>Фактические стадии, контракты и управляемая ответственность"]
    ORIGINAL_RESULTS["Выбрать точные исходные обязательные endpoints<br/>Свежий source hash и required_results, остальной проект может быть черновым"]
    RESULT_REQUIRED{"Обязательные исходные результаты явно выбраны?"}
    RESULT_PREFLIGHT["check-results SOURCE --contract DRAFTJSON<br/>Общий endpoint validator; XML один раз; hash до/после<br/>JSON stdout, без run/files; schema/stream только по фактам"]
    RESULT_VALID{"Исходные endpoints поддержаны?<br/>Будущая видимость, project plan и native execution не доказаны"}
    ROLES{"Подготовка данных и последующее бизнес-использование разделимы?<br/>Проверить роли, границы и ограничения пользователя"}
    ROLE_SPLIT["По умолчанию рекомендовать 2–5 собственных содержательных модулей всего<br/>Импорт, подготовка и локальный QC отдельно от бизнес-использования"]
    ROLE_EXCEPTION["Соблюсти явный объём; итоговый nested-only только как согласованная часть<br/>Промежуточный nested сохраняет whole module-roots цель; без пустого модуля; более5 только по запросу"]
    COMPACT["Сравнить крупное и мелкое разбиение в 2–5 собственных модулях<br/>Ответственность, исходная нагрузка и навигация; одно предложение"]
    COHESION{"Как связаны деревья области?"}
    DOMINANT["Неравные ветви требуют смыслового review<br/>Общий метод с готовыми детьми можно сохранить; unknown не доказывает независимость"]
    PARALLEL["Сопоставимые параллельные ветви<br/>Обосновать общее назначение"]
    CONTAINER["Корень модуля и архив — контейнеры<br/>Защиты сохраняются"]
    CONTEXT["Неясные связи, управление, переиспользование и ресурсы<br/>Сохранить контекст и объяснить ограничение"]
    D09["Сохранность каждого объекта: explicit route либо intact owner/subtree<br/>Отдельно каждый долг качества и роль; intact не закрывает долг и не observer waiver"]
    D04{"Global control bounds / InputNode readiness проверены до обещания caps?<br/>После локального отказа проверены независимые ROOT/nested alternatives?<br/>Whole Generic move → fresh exact hierarchy_relocations для каждого переносимого owner; body → source_restructures<br/>Private ordinary GlobalNodeID leaf: fresh unique/unused proof?<br/>Есть точный поддержанный вариант?"}
    REF_FORWARD["Условный ROOT Ref forwarding<br/>Только свежие generated new_refs + managed provenance; anchored owner/API"]
    UNSUPPORTED["Неподдержанный случай<br/>Сохранить объекты и назвать причину"]
    EARLY_LIMIT{"Область блокера и независимые маршруты доказаны?<br/>Один local guard не отменяет остальные долги, роли и функции"}
  end
  subgraph AGREEMENT["Общий план и согласие"]
    OPTIONS["Полный порученный проект применимых функций<br/>Структура, модули, архив, метки модулей и узлов, заметки"]
    LOCAL_SCOPE["Только явный локальный выбор пользователя<br/>Не самостоятельное сужение общего запроса"]
    PROJECT_READY{"Покрыты все объекты, каждый долг качества и каждая роль?<br/>Маршрут или exact limitation/consent/blocker extent; для изменений DAG/first validated/future obligations, иначе verified no-op/byte equality"}
    D05["Один конкретный конечный план после исследования альтернатив<br/>Для изменений: DAG/IDs/first validated; иначе verified no-op; later proofs pending<br/>Существенные последствия и ограничения в том же плане"]
    PERMISSIONS["Один согласованный план раскрывает последствия Archive, доступа и заметок<br/>Агент выбирает поддержанные операции и технические флаги<br/>Явные запреты, source proofs и STOP сохраняются"]
    SMALL{"Обоснован малый сценарий без изменений?"}
    NOOP["Подтвердить отсутствие изменений<br/>Равенство байтов и цель проверены; не обновление структуры"]
    RECIPE_CLEANUP["Сначала согласованный cleanup Archive при нужном точном cut<br/>Иначе пропуск; до основной группировки"]
    RECIPE_STRUCTURE["Затем основная структура<br/>Либо явно исключена объёмом"]
    RECIPE_MODULES["Затем обоснованные модули и их метки<br/>Либо сохранить существующие модули с содержательными подмоделями"]
    RECIPE_ARCHIVE["Затем один порученный рекомендованный набор Archive<br/>Либо исключён объёмом; правдивые основания и строгие защиты"]
    RECIPE_EDITORIAL["Обещать только поддержанные метки/заметки по полным source-facts из prepare<br/>visible_rename_blocker: пропуск; require_renames/require_notes не defaults"]
    RUN_WORK["begin: новый отдельный work и закреплённая идентичность каталога<br/>В папке исходника допустима новая дочерняя папка, включая новый родительский путь<br/>Пути зависимостей, соседних файлов прогона и ссылки исключены"]
  end
  subgraph STAGES["Один общий цикл для каждого технического этапа"]
    CURRENT["Взять текущий проверенный источник<br/>Свежий source-bound prepare по нужному анализу; заполнить смысловые поля"]
    D06["Technical plan ближайшего заранее объявленного step ID<br/>Полный semantic project отдельно; позже pending"]
    STRUCTURE_OP["Виртуальный граф операций, целые producer-processing-consumer ветви<br/>Старые модели исследовать внутри; физическое раскрытие только по proof<br/>Переменные сценария: доказанный литерал остаётся у источника<br/>Без output-role: empty native T/V marker только для ordinary transport, не data-result"]
    TERMINAL{"Каждая рабочая терминальная модель имеет содержательный dataset endpoint?<br/>Completion не заменяет инспекцию данных; Archive/dormant исключены"}
    RESULTS["Выбрать основной существующий T/V/Tree результат для инспекции<br/>Filter true по фактам; дочерний результат передать рабочему родителю"]
    ENDPOINT_NATIVE["Выбранный data-result: native endpoint и authoritative OutputNode<br/>Реальный declared predecessor; whole API 0/0 отдельно, неизменный расчёт не декодируется"]
    ENDPOINT_FACTS{"Какие сведения о потоке доказаны?"}
    ENDPOINT_DYNAMIC["SyncThroughColumns=true: полный динамический поток<br/>Пустой или непустой кеш не является полной схемой"]
    ENDPOINT_FIXED["Объявленный дескриптор: полнота схемы не доказана<br/>T/V declared-descriptor и opaque Tree: schema_verified=false"]
    ENDPOINT_IDENTITY["Сохранить точный endpoint/lineage и emitted mapping + stream flags<br/>Проверить actual receiver/new_output; metadata hash не доказывает тождество"]
    ACTION["Для outputless действия объединить смысловую подготовку<br/>Её data-result плюс существующий completion; не изобретать external-input alias"]
    MODULES_OP["inspect modules: observational anchors, не approval<br/>Explicit validate native context; обоснованные модули и метки<br/>Прямое размещение с source-bound carrier или интеграция<br/>Preserve: API неизменен; internal owner и co-relocated Exec только по proof"]
    ARCHIVE_OP["Выбрать объекты согласованного объёма Archive<br/>Нужные и технически неразрешённые объекты сохраняются"]
    EDITORIAL_OP["Подготовить метки и редакционный план<br/>В пределах согласованного объёма"]
    COSMETIC_SUPPORT{"Поддержка косметики известна до apply?<br/>Legacy title policy либо manual только для explicit rename; external/unresolved hard keep<br/>Остальные guards сохраняются; adaptive не даёт допуск"}
    COSMETIC_SKIP["Сообщить и пропустить неподдержанную косметику<br/>Независимую декомпозицию продолжить; неизменный contract; заметки обновлять только целым модулем"]
    HAS_NOTES{"В этапе есть новые заметки?"}
    NOTE_TEXT["Написать новые заметки на основе исходных<br/>Сохранить оговорки и смысл; заголовки от четырёх решёток"]
    SIZE_NOTES["Измерить текст и объявить размеры рамок<br/>До привязки плана на этом источнике"]
    BIND["bind-design --prediction-report: привязка и технический native preflight<br/>Не повторять отдельно без смены source/plan/context"]
    PREDICTION["Проверенный прогноз ближайшего этапа: все own Unit и ROOT counts<br/>Исходная атомарная работа, новая инфраструктура; поздний проект pending"]
    PREFLIGHT{"Contracted preflight: source, design, полномочия и guards<br/>Technical valid отдельно от structural_admission; конечная косметика ограничена<br/>Действующей незавершённой попытки нет?"}
    APPLY["Применить этап и проверить сохранность<br/>Долгие bind/preflight/stage/check/finish запускать по одному<br/>Поддерживаемый тайм-аут инструмента: metadata, не CLI-флаг"]
    D07{"Фактические данные, граф и контекст сохранены?<br/>Все V-границы: имена и режим передачи, независимо от results"}
    D08{"Прогноз и фактические места/метрики совпали?<br/>Каждый уровень: input≤4 и output≤4 отдельно; итог2–5 own Units"}
    INTERIM["Зафиксировать недостигнутую итоговую цель<br/>Продолжение возможно только обещанным этапом"]
    SEMANTIC_CHECK{"Изменения соответствуют смыслу порученного объёма?<br/>Редакционный объём/no-op не требует новой декомпозиции; оставшиеся правки учтены?"}
    CORRECT{"Есть обоснованная новая коррекция?<br/>По конкретной диагностике"}
    RETRY_ALLOWED{"Лимит одного step ID не исчерпан?<br/>До3 попыток, включая успешные; плановые проходы имеют разные IDs"}
    UNKNOWN_APPLY["Таймаут или неизвестный исход: check показывает pending_attempts<br/>preflighting/applying блокируют продолжение даже при integrity valid=true<br/>Сохранить work и неизвестные файлы; исключить повтор, публикацию и очистку"]
  end
  subgraph READINESS["Готовность по исходной цели"]
    D10{"Каков явно порученный объём и что осталось?<br/>Обязательные результаты/геометрия/маршруты проверены?"}
    DECOMPOSITION_GATE{"Фактическая смысловая декомпозиция по лучшему исследованному проекту проверена?"}
    COSMETIC_GATE{"Пропущена только косметика; quality.original_goal_achieved=true и смысл декомпозиции проверен?<br/>Сохранность и результаты/геометрия/маршруты PASS; конкретное разрешение действует?"}
    COMPLETE["Согласованный объём завершён<br/>Исходная цель достигнута"]
    LIMIT{"Ограничение доказано и поддержано контрактом?"}
    PARTIAL["partial_original_goal: конкретный пробел указан<br/>Декомпозиция и косметика отдельно; полного исполнения обещания нет, недостигнутая структура не обновлена"]
    STOP["Остановлено<br/>Результат не готов к выдаче"]
  end
  subgraph DELIVERY["Проверенная доставка"]
    REPORT["Составить описание изменений и ограничений<br/>По проверенному результату"]
    FINISH["Проверить отсутствие pending и свежий аудит всех этапов<br/>Использовать исходный контекст доставки отдельно от пути снимков<br/>Сверить результаты, геометрию и отчёт; сохранить свободную пару рядом с исходником"]
    REMOTE{"Требуется загрузка в хранилище?"}
    UPLOAD["Вернуть оба файла в исходную папку<br/>Подтвердить загрузку и ссылки"]
    D11["Представить новый пакет и отчёт<br/>Локальный final_answer дословно: две существующие абсолютные ссылки, без черновика"]
    EXIT_FULL["Готово: результат порученного объёма доставлен<br/>Редакционный объём/no-op: без заявления новой декомпозиции"]
    EXIT_PARTIAL["Частичный результат доставлен<br/>Принятое ограничение указано"]
  end
  CHAT --> D01
  PATH --> D01
  STORAGE --> D01
  D01 --> D02
  D01 -->|вход или необходимый runtime недоступен| STOP
  FP_PREPARE["Выданный prepare: source-facts и authoring scaffold ближайшей операции"]
  FP_FACTS["Structure/Modules: planning-index всего пакета + полные facts текущих границ<br/>Editorial: fresh full individual facts после преобразования<br/>Worklist/inspect только для адресной недостающей диагностики"]
  FP_AUTHOR["Явный authoring.json: решения и basis, case refs, текстовые политики"]
  FP_COMPILE["prepare --authoring/--facts: native plan/choices, provenance и mappings<br/>Без custom compiler и supplemental choices"]
  FP_PROOF["Sizing/check-results/bind/preflight и самостоятельная смысловая проверка до согласования<br/>После Editorial: тексты и маршруты по фактическому результату"]
  D02 --> FP_PREPARE
  FP_PREPARE --> FP_FACTS
  FP_FACTS --> FP_AUTHOR
  FP_AUTHOR --> FP_COMPILE
  FP_COMPILE --> FP_PROOF
  FP_PROOF --> D03
  FP_FACTS -->|не хватает фактов: адресная диагностика| GRAPH
  GRAPH --> D03
  D03 --> ORIGINAL_RESULTS
  ORIGINAL_RESULTS --> RESULT_REQUIRED
  RESULT_REQUIRED -->|да| RESULT_PREFLIGHT
  RESULT_REQUIRED -->|нет, legacy без требований| ROLES
  RESULT_PREFLIGHT --> RESULT_VALID
  RESULT_VALID -->|да, только исходные endpoints| ROLES
  RESULT_VALID -->|нет, уточнить исходный выбор| ORIGINAL_RESULTS
  ROLES -->|да, поддержано в объёме задачи| ROLE_SPLIT
  ROLES -->|нет или явно ограничено| ROLE_EXCEPTION
  ROLE_SPLIT --> COMPACT
  ROLE_EXCEPTION --> COMPACT
  COMPACT --> COHESION
  COHESION -->|доминирующая ветка| DOMINANT
  COHESION -->|параллельные деревья| PARALLEL
  COHESION -->|контейнерная роль| CONTAINER
  COHESION -->|защита или неизвестность| CONTEXT
  COHESION -->|связный результат| D09
  DOMINANT --> D09
  PARALLEL --> D09
  CONTAINER --> D09
  CONTEXT --> D09
  D09 --> D04
  D04 -->|да, условные защиты обязательны| OPTIONS
  D04 -->|точная native форма, lineage ещё требуется| REF_FORWARD
  REF_FORWARD --> OPTIONS
  D04 -->|исходная inherited ветка, принятое ограничение| RETAINED_INHERITED
  RETAINED_INHERITED["До begin: immutable retained_inherited_preservation<br/>Материализованные protected owners intact; декомпозиция вне них; raw inherited fragments защищены<br/>Retained route не разрешает движение; native movement proof отдельно"]
  RETAINED_INHERITED --> OPTIONS
  D04 -->|best-effort исходный opaque/known-wide blocker| SOURCE_CONTEXT
  SOURCE_CONTEXT["До begin: immutable retained_source_context<br/>Closure и baseline из source; exact payload/address/bindings<br/>independent-regions: ROOT/вложенная декомпозиция вне closure; новые caps строги"]
  SOURCE_CONTEXT -->|safe pre-apply отказ: удержать зависимую область| OPTIONS
  SOURCE_CONTEXT -->|protected/pin/correctness/unknown apply| STOP
  D10 -->|sealed source-context route| SOURCE_CONTEXT_FINAL
  SOURCE_CONTEXT_FINAL{"Fresh chain/inverse/topology, meaningful декомпозиция вне closure?<br/>Required results/layout/routes; новые caps строги; исходные findings pending"}
  SOURCE_CONTEXT_FINAL -->|да и конкретный accept-partial| PARTIAL
  SOURCE_CONTEXT_FINAL -->|нет| STOP
  D04 -->|нет| UNSUPPORTED
  UNSUPPORTED --> EARLY_LIMIT
  EARLY_LIMIT -->|есть независимая работа: широкий проект с точными ограничениями| OPTIONS
  EARLY_LIMIT -->|исследование не завершено| GRAPH
  EARLY_LIMIT -->|вся порученная работа доказанно блокирована| STOP
  OPTIONS -->|whole-package поручение| PROJECT_READY
  OPTIONS -->|явный локальный выбор пользователя| LOCAL_SCOPE
  LOCAL_SCOPE --> PROJECT_READY
  PROJECT_READY -->|нет: продолжить source-witness worklist| GRAPH
  PROJECT_READY -->|да| D05
  D05 --> PERMISSIONS
  PERMISSIONS -->|общий план согласован| SMALL
  SMALL -->|да, согласовано| NOOP
  SMALL -->|нужны изменения| RECIPE_CLEANUP
  RECIPE_CLEANUP -->|выполнить или пропустить| RECIPE_STRUCTURE
  NOOP -->|без операции записи| SEMANTIC_CHECK
  RECIPE_STRUCTURE -->|выполнить или пропустить| RECIPE_MODULES
  RECIPE_MODULES -->|выполнить или пропустить| RECIPE_ARCHIVE
  RECIPE_ARCHIVE -->|выполнить или пропустить| RECIPE_EDITORIAL
  RECIPE_EDITORIAL -->|порядок этапов зафиксирован| RUN_WORK
  RUN_WORK -->|work зарегистрирован| CURRENT
  CURRENT --> D06
  D06 -->|структура| STRUCTURE_OP
  D06 -->|модули| MODULES_OP
  D06 -->|архив| ARCHIVE_OP
  D06 -->|оформление| EDITORIAL_OP
  STRUCTURE_OP --> TERMINAL
  TERMINAL -->|да, конкретные endpoints проверены| HAS_NOTES
  TERMINAL -->|нет, свой data-output доступен| RESULTS
  RESULTS --> ENDPOINT_NATIVE
  ENDPOINT_NATIVE --> ENDPOINT_FACTS
  ENDPOINT_FACTS -->|явная синхронизация| ENDPOINT_DYNAMIC
  ENDPOINT_FACTS -->|объявленный T/V / закрытый Tree descriptor| ENDPOINT_FIXED
  ENDPOINT_FACTS -->|неизвестная или конфликтная форма| UNSUPPORTED
  ENDPOINT_DYNAMIC --> ENDPOINT_IDENTITY
  ENDPOINT_FIXED --> ENDPOINT_IDENTITY
  ENDPOINT_IDENTITY --> HAS_NOTES
  TERMINAL -->|outputless действие с содержательной подготовкой| ACTION
  ACTION --> TERMINAL
  TERMINAL -->|поддержанного dataset endpoint нет| UNSUPPORTED
  MODULES_OP --> HAS_NOTES
  ARCHIVE_OP --> HAS_NOTES
  EDITORIAL_OP --> COSMETIC_SUPPORT
  COSMETIC_SUPPORT -->|да: только поддержанные операции| HAS_NOTES
  COSMETIC_SUPPORT -->|известный безопасный блокер до apply: удалить часть плана если guards допускают| COSMETIC_SKIP
  COSMETIC_SUPPORT -->|недоказанная поддержка без нарушения источника/сохранности| CORRECT
  COSMETIC_SUPPORT -->|нарушение источника или invariant: STOP/recovery| STOP
  COSMETIC_SKIP -->|поддержанный остаток плана с обязательной геометрией| HAS_NOTES
  COSMETIC_SKIP -->|весь step неподдержанная косметика, без обязательной геометрии| SEMANTIC_CHECK
  HAS_NOTES -->|да| NOTE_TEXT
  NOTE_TEXT --> SIZE_NOTES
  HAS_NOTES -->|нет| BIND
  SIZE_NOTES -->|успех| BIND
  SIZE_NOTES -->|известный безопасный косметический отказ до apply| COSMETIC_SUPPORT
  SIZE_NOTES -->|иная исправимая диагностика без нарушения источника/сохранности| CORRECT
  SIZE_NOTES -->|нарушение источника или invariant: STOP/recovery| STOP
  BIND -->|успех| PREDICTION
  BIND -->|известный безопасный косметический отказ до apply| COSMETIC_SUPPORT
  BIND -->|иная исправимая диагностика без нарушения источника/сохранности| CORRECT
  BIND -->|нарушение источника или invariant: STOP/recovery| STOP
  PREDICTION --> PREFLIGHT
  PREFLIGHT -->|все применимые условия выполнены| APPLY
  PREFLIGHT -->|pending preflighting или applying| UNKNOWN_APPLY
  PREFLIGHT -->|иной исправимый отказ без нарушения источника/сохранности| CORRECT
  PREFLIGHT -->|известный безопасный косметический отказ до apply| COSMETIC_SUPPORT
  PREFLIGHT -->|нарушение источника или invariant: STOP/recovery| STOP
  APPLY -->|известный результат| D07
  APPLY -->|неизвестный исход| UNKNOWN_APPLY
  UNKNOWN_APPLY --> STOP
  D07 -->|да| D08
  D07 -->|нарушена сохранность/correctness: STOP/recovery| STOP
  D08 -->|критерии этапа выполнены| SEMANTIC_CHECK
  D08 -->|корректный промежуточный результат с продолжением| INTERIM
  INTERIM --> SEMANTIC_CHECK
  SEMANTIC_CHECK -->|этап соответствует цели| D10
  SEMANTIC_CHECK -->|нужна переработка| CORRECT
  D08 -->|нужна коррекция| CORRECT
  CORRECT -->|да| RETRY_ALLOWED
  CORRECT -->|нет| STOP
  RETRY_ALLOWED -->|да, заново привязать изменённый план| CURRENT
  RETRY_ALLOWED -->|нет| STOP
  D10 -->|есть следующий согласованный этап| CURRENT
  D10 -->|общее улучшение| DECOMPOSITION_GATE
  D10 -->|явный редакционный объём выполнен или no-op: цель и равенство байтов проверены| COMPLETE
  D10 -->|отдельный явно выбранный структурный partial или source-bound исключение| LIMIT
  DECOMPOSITION_GATE -->|декомпозиция проверена, все обещанные шаги выполнены| COMPLETE
  DECOMPOSITION_GATE -->|декомпозиция проверена, пропущена только косметика| COSMETIC_GATE
  DECOMPOSITION_GATE -->|декомпозиция pending: продолжить независимые обещанные этапы| CURRENT
  DECOMPOSITION_GATE -->|нет допустимого продолжения| STOP
  COSMETIC_GATE -->|да: существующий finish --accept-partial без смены contract| PARTIAL
  COSMETIC_GATE -->|нет: декомпозиция не проверена, обязанности не выполнены или нет разрешения| STOP
  LIMIT -->|да, доказанное source-bound ограничение в рамках плана| PARTIAL
  LIMIT -->|нет| STOP
  COMPLETE --> REPORT
  PARTIAL --> REPORT
  REPORT --> FINISH
  FINISH -->|проверки и свободная пара подтверждены| REMOTE
  FINISH -->|отказ подготовки или публикации| STOP
  REMOTE -->|да| UPLOAD
  REMOTE -->|нет| D11
  UPLOAD -->|объекты и ссылки подтверждены| D11
  UPLOAD -->|загрузка или ссылки не подтверждены| STOP
  D11 -->|доставка подтверждена, исходная цель достигнута| EXIT_FULL
  D11 -->|доставка подтверждена, принятое ограничение указано| EXIT_PARTIAL
  DETAIL_BODY["Проверить ранние решения и editable body<br/>См. early-and-editable.mmd"]
  SOURCE_CONTEXT -.-> DETAIL_BODY
  DETAIL_CONTROL["Проверить common-start/completion<br/>См. control-transports.mmd"]
  STRUCTURE_OP -.-> DETAIL_CONTROL
  DETAIL_TITLE["Проверить title policy и парную доставку<br/>См. title-and-delivery.mmd"]
  EDITORIAL_OP -.-> DETAIL_TITLE
  DETAIL_SAFETY["Проверить структурный допуск, типизированные отказы и незавершённые попытки<br/>См. managed-safety.mmd"]
  PREFLIGHT -.-> DETAIL_SAFETY

  classDef process_actorUser fill:#EAF2FF,stroke:#667085,color:#17324D,stroke-width:3px;
  classDef process_actorAlgorithm fill:#EAF2FF,stroke:#3572B0,color:#17324D,stroke-width:3px;
  classDef process_actorLLM fill:#EAF2FF,stroke:#7651A8,color:#17324D,stroke-width:3px;
  classDef decision_actorAlgorithm fill:#FFF3CD,stroke:#3572B0,color:#594400,stroke-width:3px;
  classDef decision_actorLLM fill:#FFF3CD,stroke:#7651A8,color:#594400,stroke-width:3px;
  classDef stop_actorLLM fill:#FFCDD2,stroke:#7651A8,color:#762929,stroke-width:3px;
  classDef decision_actorUser fill:#FFF3CD,stroke:#667085,color:#594400,stroke-width:3px;
  classDef stop_actorAlgorithm fill:#FFCDD2,stroke:#3572B0,color:#762929,stroke-width:3px;
  classDef success_actorLLM fill:#C8E6C9,stroke:#7651A8,color:#194D29,stroke-width:3px;
  class CHAT,PATH,STORAGE,LOCAL_SCOPE process_actorUser;
  class D01,D02,GRAPH,RESULT_PREFLIGHT,NOOP,RUN_WORK,CURRENT,ENDPOINT_NATIVE,ENDPOINT_DYNAMIC,ENDPOINT_FIXED,ENDPOINT_IDENTITY,SIZE_NOTES,BIND,PREDICTION,APPLY,COMPLETE,FINISH,UPLOAD,FP_PREPARE,FP_COMPILE,FP_PROOF,RETAINED_INHERITED,SOURCE_CONTEXT,DETAIL_BODY,DETAIL_CONTROL,DETAIL_TITLE,DETAIL_SAFETY process_actorAlgorithm;
  class D03,ORIGINAL_RESULTS,ROLE_SPLIT,ROLE_EXCEPTION,COMPACT,DOMINANT,PARALLEL,CONTAINER,D09,REF_FORWARD,OPTIONS,RECIPE_CLEANUP,RECIPE_STRUCTURE,RECIPE_MODULES,RECIPE_ARCHIVE,RECIPE_EDITORIAL,D06,STRUCTURE_OP,RESULTS,ACTION,MODULES_OP,ARCHIVE_OP,EDITORIAL_OP,COSMETIC_SKIP,NOTE_TEXT,REPORT,D11,FP_FACTS,FP_AUTHOR process_actorLLM;
  class RESULT_REQUIRED,RESULT_VALID,D04,ENDPOINT_FACTS,HAS_NOTES,PREFLIGHT,D07,D08,INTERIM,RETRY_ALLOWED,D10,PARTIAL,REMOTE,SOURCE_CONTEXT_FINAL decision_actorAlgorithm;
  class ROLES,COHESION,CONTEXT,EARLY_LIMIT,PROJECT_READY,PERMISSIONS,SMALL,TERMINAL,COSMETIC_SUPPORT,SEMANTIC_CHECK,CORRECT,DECOMPOSITION_GATE,COSMETIC_GATE,LIMIT,EXIT_PARTIAL decision_actorLLM;
  class UNSUPPORTED,STOP stop_actorLLM;
  class D05 decision_actorUser;
  class UNKNOWN_APPLY stop_actorAlgorithm;
  class EXIT_FULL success_actorLLM;
```

## Границы результатов

При разделимых подготовке данных и бизнес-использовании по умолчанию 2–5 собственных содержательных модулей всего: импорт/подготовка/локальный QC, затем использование и бизнес-аналитика. До группировки раздели смешанные семейства по роли; общий источник не делает бизнес-расчёт подготовкой. Дополнительные модули сравни с компактной иерархией: выигрыш, недостаточность подмодели, цена интерфейсов/переходов. Пользовательские ограничения, одна фаза и недоказанная граница дают конкретное исключение без пустых модулей. Крупная собственная подготовка может делиться на Импорт и Подготовку. Новые OutputPorts минимальны: crossing-потоки автоматически, каждая рабочая терминальная модель с доступным data endpoint получает минимум один inspectable результат через results (filter true по фактам, nested forwarding); остальные aliases требуют конкретной цели. Outputless: содержательная подготовка data-result плюс completion, external-input-only guard не расширяется. Внутренний ModelView не требует внешнего alias, исходный API сохраняется. Новый принимающий T всегда SyncThroughColumns=true даже с непустым кешем; fixed carrier не является full identity, исходные mapping/false флаги не меняются. Native выполнение не проверено.

[Отдельная схема](diagrams/boundary-principles.mmd)

```mermaid
flowchart TD
  %% Planning evidence: concrete whole proposal; nearest native stage proved separately; later pending; observations never approval.
  P01["Назвать существующий результат"]
  P02["Разделять подготовку и бизнес-использование по умолчанию<br/>Дополнительные модули требуют отдельного выигрыша"]
  P03["Объяснить контракт результата стадии<br/>Он необходим, но недостаточен для дополнительного модуля"]
  P04["Выбрать связную ответственность<br/>Проверить большие и боковые ветви до раскладки"]
  P05{"Переиспользуется результат или алгоритм?"}
  OWNER["Результат: доказанный владелец и ссылки"]
  CALLS["Переиспользование алгоритма<br/>Сохранить вызовы и параметры"]
  P06["Сохранить необходимый контекст и неизвестность"]
  P07["Оценить все модули и прежние границы"]
  P08["Учесть экспорт, просмотры, ресурсы и управление"]
  P09["Самостоятельные смысловые группы<br/>Без пустых и лишних обёрток"]
  P10["Понятные метки и содержательные заметки"]
  SUPPORT{"Точные проверки допускают перенос?"}
  CHECK["Проверить фактические места и численные критерии"]
  PURPOSE["Оценить границы результатов и достижение смысла задачи"]
  STOP["Сохранить неподдержанный контекст<br/>Сообщить ограничение"]
  P01 --> P02
  P02 --> P03
  P03 --> P04
  P04 --> P05
  P05 -->|результат| OWNER
  P05 -->|алгоритм| CALLS
  OWNER --> P06
  CALLS --> P06
  P06 --> P07
  P07 --> P08
  P08 --> P09
  P09 --> P10
  P10 --> SUPPORT
  SUPPORT -->|да| CHECK
  CHECK --> PURPOSE
  SUPPORT -->|нет| STOP

  classDef process_actorLLM fill:#EAF2FF,stroke:#7651A8,color:#17324D,stroke-width:3px;
  classDef decision_actorLLM fill:#FFF3CD,stroke:#7651A8,color:#594400,stroke-width:3px;
  classDef decision_actorAlgorithm fill:#FFF3CD,stroke:#3572B0,color:#594400,stroke-width:3px;
  classDef process_actorAlgorithm fill:#EAF2FF,stroke:#3572B0,color:#17324D,stroke-width:3px;
  classDef stop_actorLLM fill:#FFCDD2,stroke:#7651A8,color:#762929,stroke-width:3px;
  class P01,P02,P03,P04,OWNER,CALLS,P06,P07,P08,P09,P10,PURPOSE process_actorLLM;
  class P05 decision_actorLLM;
  class SUPPORT decision_actorAlgorithm;
  class CHECK process_actorAlgorithm;
  class STOP stop_actorLLM;
```

## Наследуемые компоненты и непрозрачные внешние ссылки

Анализируются все собственные модули; внешние пакеты не читаются и не проверяются на наличие. Локальный API и исходная preserved opaque обязанность различаются: unknown не становится нулём или схемой, а известные ширины моделей/ссылок проверяются отдельно. Сохранность исходного native Ref к opaque цели требует точной lineage и ациклической локальной привязки. Перенос требует native local context, неизменного payload и точной BaseNode-связи; ROOT-variable и Archive guards независимы.

[Отдельная схема](diagrams/inherited-components.mmd)

```mermaid
flowchart TD
  %% Planning evidence: concrete whole proposal; nearest native stage proved separately; later pending; observations never approval.
  INPUT["Основной пакет и метаданные References.xml"]
  PRIMARY{"Основной пакет допускает безопасное чтение?"}
  REJECT["Отклонить основной пакет с конкретной причиной"]
  RAW{"Самостоятельная raw-запись или inherited delta-область?"}
  INVENTORY["Сохранить Guid/baseGuid inventory и unknown-контекст<br/>Tombstone не live draft; эффективный WorkFlow не материализуется"]
  LIBRARY["Внешняя ссылка: не читать и не проверять файл"]
  UNRESOLVED["external-opaque-not-inspected<br/>exists/readable/sha256 неизвестны; библиотечных доменов нет"]
  NEED{"Нужен перенос внешнего экземпляра?"}
  LIMIT["Сохранить объект на месте<br/>Указать недоказанный локальный контекст"]
  PROOF{"Native local frame, binding и caller context доказаны?<br/>Local alias имеет приоритет; unknown не даёт разрешения"}
  KIND{"Exec invocation или целый derived owner?"}
  EXEC["Внешняя база не исследуется и не перемещается<br/>Проверить собственные caller-dependent overrides"]
  DERIVED["Проверить локальный owner context и binding<br/>Неизменные delta/ModelUnit/порты; никакой standalone перестройки"]
  MOVE["Доказанный целый объект: explicit BaseNode или implicit source-only proof<br/>Structure → Generic-carrier → допустимый Modules; guards неизменны"]
  VERIFY["Свежие local binding, payload, metadata и размещение<br/>Forward/inverse; raw counts не доказывают effective API"]
  ARCHIVE["Допуск Archive проверяется отдельно"]
  API_ASSESS{"Свежие порты и привязки:<br/>что подтверждено сейчас?"}
  API_FULL["Подтверждён полный портовый API<br/>Право переноса проверяется отдельно"]
  API_EXEC["Exec: ограниченное изменение колонок<br/>Подтверждены только число и виды портов"]
  API_LOOP["Цикл по уникальным группам: число и виды портов<br/>Табличный вид статуса — вывод по QA/native-примерам"]
  API_SCHEMA_LIMIT["Схема колонок не подтверждена<br/>schema_verified=false; сокеты не создаются"]
  API_PORTS{"Все известные ширины моделей/ссылок ≤4 по каждой стороне?<br/>Неизвестный сосед не скрывает известное превышение"}
  API_UNKNOWN["PORT_LIMIT_UNVERIFIED: неизвестное не равно нулю<br/>Новый/изменённый opaque API не получает exemption"]
  OPAQUE_ORIGIN{"Истинный original и точная lineage?<br/>Неизменны API/payload/binding/References; native Ref цепь уникальна и ациклична"}
  OPAQUE_KEEP["Сохранить исходную opaque обязанность<br/>effective API остаётся unknown, без автоматического partial<br/>Не schema/native/movement proof; остальные цели проверяются"]
  API_WIDE["Превышение сохраняется в диагностике<br/>Исправить проект; бюджет не повышать<br/>Sealed source-context: exact original excess pending, новые caps строги"]
  CONTINUE["Продолжить поддержанную независимую работу"]
  INPUT --> PRIMARY
  PRIMARY -->|нет| REJECT
  PRIMARY -->|да| RAW
  RAW -->|да| INVENTORY
  INVENTORY --> CONTINUE
  INVENTORY --> API_ASSESS
  API_ASSESS -->|полный API| API_FULL
  API_ASSESS -->|ограниченный Exec| API_EXEC
  API_ASSESS -->|поддержанный групповой Цикл| API_LOOP
  API_ASSESS -->|внешний effective API unknown| OPAQUE_ORIGIN
  API_ASSESS -->|другой неизвестный API| API_UNKNOWN
  OPAQUE_ORIGIN -->|да| OPAQUE_KEEP
  OPAQUE_ORIGIN -->|нет| API_UNKNOWN
  OPAQUE_KEEP --> API_PORTS
  API_FULL --> API_PORTS
  API_EXEC --> API_SCHEMA_LIMIT
  API_LOOP --> API_SCHEMA_LIMIT
  API_SCHEMA_LIMIT --> API_PORTS
  API_PORTS -->|да| CONTINUE
  API_PORTS -->|нет| API_WIDE
  API_WIDE --> CONTINUE
  API_UNKNOWN --> CONTINUE
  RAW -->|нет, полный собственный экземпляр| LIBRARY
  LIBRARY --> UNRESOLVED
  UNRESOLVED --> NEED
  NEED -->|да| PROOF
  NEED -->|нет| CONTINUE
  PROOF -->|нет| LIMIT
  PROOF -->|да| KIND
  KIND -->|Exec| EXEC
  KIND -->|derived owner| DERIVED
  EXEC --> MOVE
  DERIVED --> MOVE
  MOVE --> VERIFY
  VERIFY --> ARCHIVE
  ARCHIVE --> CONTINUE

  classDef process_actorUser fill:#EAF2FF,stroke:#667085,color:#17324D,stroke-width:3px;
  classDef decision_actorAlgorithm fill:#FFF3CD,stroke:#3572B0,color:#594400,stroke-width:3px;
  classDef process_actorAlgorithm fill:#EAF2FF,stroke:#3572B0,color:#17324D,stroke-width:3px;
  classDef decision_actorLLM fill:#FFF3CD,stroke:#7651A8,color:#594400,stroke-width:3px;
  classDef process_actorLLM fill:#EAF2FF,stroke:#7651A8,color:#17324D,stroke-width:3px;
  class INPUT process_actorUser;
  class PRIMARY,RAW,PROOF,KIND,API_ASSESS,API_PORTS,OPAQUE_ORIGIN decision_actorAlgorithm;
  class REJECT,INVENTORY,LIBRARY,UNRESOLVED,EXEC,DERIVED,MOVE,VERIFY,ARCHIVE,API_FULL,API_EXEC,API_LOOP,API_SCHEMA_LIMIT,API_UNKNOWN,OPAQUE_KEEP,API_WIDE process_actorAlgorithm;
  class NEED decision_actorLLM;
  class LIMIT,CONTINUE process_actorLLM;
```

## Исходный, плоский и планируемый граф

Плоскость относится только к машинной аналитической проекции. Это не разрешение произвольно раскрывать XML. Полная человеческая цель остаётся отдельно от прогноза одного проверенного этапа; неизвестность и ограничения обхода явно сохраняются.

[Отдельная схема](diagrams/graph-projections.mmd)

```mermaid
flowchart TD
  %% Planning evidence: concrete whole proposal; nearest native stage proved separately; later pending; observations never approval.
  SOURCE["Собственный пакет, его хеш и метаданные внешних ссылок"]
  HIERARCHY["Как есть: точная иерархия, порты и связи"]
  FLOW["Виртуальный граф операций<br/>Доказанные identity-T швы; старые модели исследуются внутри"]
  BARRIERS["Неизвестный mapping или контекст<br/>Конкретный barrier; cache columns не доказывают projection"]
  REF_TYPE["Сохраняемый узел-ссылка<br/>Сверить поставщика и типы выходов для разреза"]
  STEP["Доказанный nonidentity native mapping — semantic STEP<br/>Source identity + config XML/hash; без move/Archive разрешения"]
  QUERIES["Выбрать адресные запросы к графу<br/>Для объяснения границ готовых результатов"]
  QUERY_FACTS["Вычислить источники, потребителей и разрезы<br/>Вернуть факты и ограничения обхода"]
  HUMAN["Полный semantic project и последовательность этапов<br/>Unknown API: named obligations, не generic refusal"]
  PLAN["План ближайшего этапа на текущем источнике<br/>Размеры заметок уже объявлены"]
  PREDICTION["Привязка и предварительные проверки<br/>Прогноз ближайшего результата"]
  PLANNED["Планируемый граф: покрытие и точные будущие места"]
  ACTUAL["После применения: проверить граф и фактические места"]
  PURPOSE["Оценить соответствие исходной смысловой цели"]
  SOURCE --> HIERARCHY
  HIERARCHY --> FLOW
  HIERARCHY --> BARRIERS
  HIERARCHY --> STEP
  HIERARCHY --> REF_TYPE
  REF_TYPE --> QUERIES
  STEP --> QUERIES
  FLOW --> QUERIES
  BARRIERS --> QUERIES
  QUERIES --> QUERY_FACTS
  QUERY_FACTS --> HUMAN
  HUMAN --> PLAN
  PLAN --> PREDICTION
  PREDICTION --> PLANNED
  PLANNED --> ACTUAL
  ACTUAL --> PURPOSE

  classDef process_actorAlgorithm fill:#EAF2FF,stroke:#3572B0,color:#17324D,stroke-width:3px;
  classDef decision_actorAlgorithm fill:#FFF3CD,stroke:#3572B0,color:#594400,stroke-width:3px;
  classDef process_actorLLM fill:#EAF2FF,stroke:#7651A8,color:#17324D,stroke-width:3px;
  class SOURCE,HIERARCHY,FLOW,REF_TYPE,STEP,QUERY_FACTS,PREDICTION,PLANNED,ACTUAL process_actorAlgorithm;
  class BARRIERS decision_actorAlgorithm;
  class QUERIES,HUMAN,PLAN,PURPOSE process_actorLLM;
```

## Поддержанные изменения

Четыре публичные операции: структура, модули, архив и оформление. Дополнительные варианты имеют узкие доказанные условия. Для новых модульных планов предпочтительно прямое размещение самостоятельных моделей в корне; строгий интеграционный вариант остаётся значением по умолчанию для совместимости. Неподдержанный вариант не получает обход через лишнюю обёртку.

[Отдельная схема](diagrams/operators.mmd)

```mermaid
flowchart TD
  %% Planning evidence: concrete whole proposal; nearest native stage proved separately; later pending; observations never approval.
  CHOICE["Согласованный смысловой выбор"]
  structure["Смысловые подмодели с сохранением контекста"]
  CHOICE --> structure
  structure --> GUARD
  modules["Целые модели между модулями"]
  CHOICE --> modules
  modules --> GUARD
  archive["Один рекомендованный допустимый набор; замкнутый либо отдельно порученный точный T cut"]
  CHOICE --> archive
  archive --> GUARD
  editorial["Метки узлов, полное обновление заметок и раскладка"]
  CHOICE --> editorial
  editorial --> GUARD
  transport_unwrap["Узкое раскрытие неизменных табличных границ"]
  CHOICE --> transport_unwrap
  transport_unwrap --> GUARD
  boundary_split["search-boundary: bounded backend candidates; semantic names/basis<br/>Замена приватной широкой границы узкими смысловыми частями с доказанными T-переходами"]
  CHOICE --> boundary_split
  boundary_split --> GUARD
  carrier_projection["Широкий источник сохранён: T Links → сквозные модели≤4 → узкие ссылки у потребителей"]
  CHOICE --> carrier_projection
  carrier_projection --> GUARD
  reference_output_forwardings["Generated ROOT narrow Ref → OutputNode → anchored consumer; exact inherited debt pending, new groups strict; fresh replay каждого этапа"]
  CHOICE --> reference_output_forwardings
  reference_output_forwardings --> GUARD
  closed_context_unwrap["Closed outputless private context: intact children/catalog/Exec/views и input bypass"]
  CHOICE --> closed_context_unwrap
  closed_context_unwrap --> GUARD
  reference_specialization["Shared native Ref: private distribution, original/residual сохранён, тот же carrier"]
  CHOICE --> reference_specialization
  reference_specialization --> GUARD
  scope_input_projection["Scoped private identity-T input forwarding; parent API и вычисления неизменны"]
  CHOICE --> scope_input_projection
  scope_input_projection --> GUARD
  input_internalization["Private identity-T inputs: existing Ref внутрь consumer или direct deliveries через carrier и Ref"]
  CHOICE --> input_internalization
  input_internalization --> GUARD
  module_root["Самостоятельные модели в корне; ссылки внутри потребителей"]
  CHOICE --> module_root
  module_root --> GUARD
  archive_append["Добавление в один известный существующий архив"]
  CHOICE --> archive_append
  archive_append --> GUARD
  GUARD{"Проверки точного источника допускают вариант?"}
  CHECK["Прогноз, применение и проверка инвариантов<br/>Геометрия и численные критерии"]
  SEMANTIC["Оценить смысловую целостность результата"]
  STOP["Неподдержанный случай: сохранить контекст<br/>Согласовать ограничение или остановить шаг"]
  GUARD -->|да| CHECK
  CHECK --> SEMANTIC
  GUARD -->|нет| STOP

  classDef process_actorLLM fill:#EAF2FF,stroke:#7651A8,color:#17324D,stroke-width:3px;
  classDef process_actorAlgorithm fill:#EAF2FF,stroke:#3572B0,color:#17324D,stroke-width:3px;
  classDef decision_actorAlgorithm fill:#FFF3CD,stroke:#3572B0,color:#594400,stroke-width:3px;
  classDef stop_actorLLM fill:#FFCDD2,stroke:#7651A8,color:#762929,stroke-width:3px;
  class CHOICE,SEMANTIC process_actorLLM;
  class structure,modules,archive,editorial,transport_unwrap,boundary_split,carrier_projection,reference_output_forwardings,closed_context_unwrap,reference_specialization,scope_input_projection,input_internalization,module_root,archive_append,CHECK process_actorAlgorithm;
  class GUARD decision_actorAlgorithm;
  class STOP stop_actorLLM;
```

## Узкие потребительские интерфейсы и итоговый budget

Агент самостоятельно выбирает проверенный physical plan либо поддержанный wired fallback до init. PASS context guards не заменяет доказательство partition; bounded intact-atom barrier относится к текущему оператору, не ко всем возможным преобразованиям. Точный proof-only prestage может временно превышать plan budget, но не меняет исходную quality goal. Следующий Structure организует consumer с его ссылкой и остальные узлы; все реальные carriers/refs входят в final counts. Source плюс десять carriers уже больше ROOT10. Отказ конкретного hierarchy candidate сообщает module/scope/id/reason: защищённый узел сохраняется, остальные переносы пересматриваются. Подробности — [carrier projections](carrier-projections.md).

[Отдельная схема](diagrams/carrier-projections.mmd)

```mermaid
flowchart TD
  %% Planning evidence: concrete whole proposal; nearest native stage proved separately; later pending; observations never approval.
  CP_FACTS["Исходные API, потребители и compute/control контекст"]
  CP_PLAN["Исследовать реальную decomposition<br/>physical split / safe unwrap / переупаковка"]
  CP_PHYSICAL{"Есть проверенный physical plan с узкими интерфейсами?"}
  CP_STRICT["Зафиксировать strict goal до init<br/>Выполнить physical plan без позднего downgrade"]
  CP_FALLBACK_PROOF{"Поддержанный fallback доказан?<br/>Source-bound guard либо bounded intact-atom barrier"}
  CP_COUNT["До init посчитать source + carriers + per-consumer refs<br/>Без лишних carriers; source + 10 carriers = 11 ROOT"]
  CP_CONSUMER["Самостоятельно выбрать consumer goal до init<br/>Без A/B; source_structure_policy=verified для внутренней структуры<br/>Public/reused API сохраняется; omitted — прежняя неизменность"]
  CP_WIRE["Scoped source/carriers; local Guid stays local<br/>Proof-only wiring: full actual inverse + exact node set<br/>Временный count может быть >40; plan budget не повышается"]
  CP_ORGANIZE["Следующий source-bound Structure<br/>Fresh operator verify + check_design/topology до ledger<br/>Initial-descendant API manifest; scoped base: source_restructures<br/>Anchored declarations и exact empty same-owner Exec<br/>Source + carriers вместе; API и leaf payload сохраняются"]
  CP_MOVE_GUARD{"Отказал конкретный hierarchy candidate?"}
  CP_KEEP["Оставить именно protected candidate<br/>Exact module/scope/id/reason; пересмотреть остальных"]
  CP_REMAINING["Применить проверенный план и остальные обещанные этапы<br/>Modules / Editorial / results / adaptive"]
  CP_FINAL["Final ACTUAL counts включают все carriers/refs<br/>Неизменные caps, обязательные результаты и этапы"]
  CP_GOAL{"Все исходные критерии фактически достигнуты?"}
  CP_DONE["Полная цель подтверждена<br/>Native execution офлайн не доказан"]
  CP_PENDING["Конкретное ограничение; цель pending<br/>Caps не повышать, независимые шаги продолжаются"]
  CP_FACTS --> CP_PLAN
  CP_PLAN --> CP_PHYSICAL
  CP_PHYSICAL -->|да| CP_STRICT
  CP_STRICT --> CP_REMAINING
  CP_PHYSICAL -->|нет| CP_FALLBACK_PROOF
  CP_FALLBACK_PROOF -->|да| CP_COUNT
  CP_FALLBACK_PROOF -->|нет| CP_PENDING
  CP_COUNT --> CP_CONSUMER
  CP_CONSUMER --> CP_WIRE
  CP_WIRE --> CP_ORGANIZE
  CP_ORGANIZE --> CP_MOVE_GUARD
  CP_MOVE_GUARD -->|да| CP_KEEP
  CP_KEEP --> CP_ORGANIZE
  CP_MOVE_GUARD -->|нет| CP_REMAINING
  CP_REMAINING --> CP_FINAL
  CP_FINAL --> CP_GOAL
  CP_GOAL -->|да| CP_DONE
  CP_GOAL -->|нет| CP_PENDING
  DETAIL_EXACT["Проверить exact-consumer fallback и immutable demand_map<br/>См. exact-consumer.mmd"]
  CP_PLAN -.-> DETAIL_EXACT

  classDef process_actorAlgorithm fill:#EAF2FF,stroke:#3572B0,color:#17324D,stroke-width:3px;
  classDef process_actorLLM fill:#EAF2FF,stroke:#7651A8,color:#17324D,stroke-width:3px;
  classDef decision_actorAlgorithm fill:#FFF3CD,stroke:#3572B0,color:#594400,stroke-width:3px;
  classDef success_actorAlgorithm fill:#C8E6C9,stroke:#3572B0,color:#194D29,stroke-width:3px;
  classDef decision_actorLLM fill:#FFF3CD,stroke:#7651A8,color:#594400,stroke-width:3px;
  class CP_FACTS,CP_COUNT,CP_WIRE,CP_REMAINING,CP_FINAL,DETAIL_EXACT process_actorAlgorithm;
  class CP_PLAN,CP_STRICT,CP_CONSUMER,CP_ORGANIZE,CP_KEEP process_actorLLM;
  class CP_PHYSICAL,CP_FALLBACK_PROOF,CP_MOVE_GUARD,CP_GOAL decision_actorAlgorithm;
  class CP_DONE success_actorAlgorithm;
  class CP_PENDING decision_actorLLM;
```

## Полное локальное catalog family

Optional catalog_relocations.callers задаёт полный sibling caller set и общий compiled group той же Unit. Fresh native source/actual proof сохраняет leaf или whole Generic, declaration/API/overrides/unused ports, local/global nonactivating bindings, views и retained anchors. Routing-only API evidence не является movement permission; independent pins и final caps неизменны. [Точный контракт](catalog-families.md).

[Отдельная схема](diagrams/catalog-families.mmd)

```mermaid
flowchart TD
  %% Planning evidence: concrete whole proposal; nearest native stage proved separately; later pending; observations never approval.
  CF_FACTS["Native local declaration/base и все sibling Exec callers"]
  CF_CHOOSE["Явный catalog_relocations.callers; [] = no callers<br/>Обычный полный Structure partition, общий group в той же Unit"]
  CF_PROOF{"Fresh hash/alias/API/override/binding/context proof?<br/>Whole Generic и retained source anchors неизменны"}
  CF_ROUTES["Detached routing socket views и exact API fingerprints<br/>Не материализовать sockets и не копировать computation"]
  CF_PINS["Проверить каждый фактический pin contributor<br/>Private GlobalID leaf: fresh native definition/context proof<br/>Template Links: actual local endpoint ownership<br/>Independent public/Var/path/unknown/service/control остаются"]
  CF_MOVE["Перенести original base/callers/declaration/bindings/views целиком<br/>Local/global encoding и unused ports неизменны<br/>Native report viewer identity — только typed field proof"]
  CF_VERIFY["Fresh actual revalidation + complete payload/placement inverse<br/>До inverse: ACTUAL Reports bytes/viewer/links/ports<br/>Только direct family own XY; child origins/API обязательны"]
  CF_FINAL["Fresh goal/design/topology/receipt; прежние final caps<br/>API evidence отдельно от movement permission"]
  CF_STOP["Назвать точный guard; сохранить неподдержанный контекст"]
  CF_FACTS --> CF_CHOOSE
  CF_CHOOSE --> CF_PROOF
  CF_PROOF -->|да| CF_ROUTES
  CF_PROOF -->|нет| CF_STOP
  CF_ROUTES --> CF_PINS
  CF_PINS --> CF_MOVE
  CF_MOVE --> CF_VERIFY
  CF_VERIFY --> CF_FINAL

  classDef process_actorAlgorithm fill:#EAF2FF,stroke:#3572B0,color:#17324D,stroke-width:3px;
  classDef process_actorLLM fill:#EAF2FF,stroke:#7651A8,color:#17324D,stroke-width:3px;
  classDef decision_actorAlgorithm fill:#FFF3CD,stroke:#3572B0,color:#594400,stroke-width:3px;
  class CF_FACTS,CF_ROUTES,CF_PINS,CF_MOVE,CF_VERIFY,CF_FINAL process_actorAlgorithm;
  class CF_CHOOSE,CF_STOP process_actorLLM;
  class CF_PROOF decision_actorAlgorithm;
```

## Представление общего входа native ссылкой

Отдельный scope_input_projections stage сохраняет owner API/outer feed/Sync и вычисления. Полные actual members/index/cache + Unit inverse, fresh native input schema, current-feed/ledger replay через grouping/Modules/Editorial; generated empty allowance отдельно от consumer alternative и без расширения covered_physical_nodes. [Публичный контракт](scope-input-projections.md).

[Отдельная схема](diagrams/scope-input-projections.mmd)

```mermaid
flowchart TD
  %% Planning evidence: concrete whole proposal; nearest native stage proved separately; later pending; observations never approval.
  SI_FACTS["Точный scoped owner InputNode и full identity-T schema"]
  SI_CHOOSE["Отдельный scope_input_projections stage<br/>Private selector; retained source требует initial verified policy"]
  SI_PROOF["Fresh private/all-XML/context proof<br/>Parent API, outer feed, Sync и computation неизменны"]
  SI_BUILD["Native identity carrier + Ref + nonactivating binding<br/>Изменить только выбранные current delivery sources"]
  SI_INVERSE["ACTUAL complete members/index/cache proof<br/>Unit agreement + direct XY adapter + full actual inverse"]
  SI_GROUP["Следующий Structure: carrier upstream, Ref + все consumers downstream<br/>Fresh native schema/feed trace и logical DAG"]
  SI_FINAL["Fresh canonical stage/ledger/current-route replay<br/>Modules/Editorial; только generated empty allowance, caps неизменны"]
  SI_FACTS --> SI_CHOOSE
  SI_CHOOSE --> SI_PROOF
  SI_PROOF --> SI_BUILD
  SI_BUILD --> SI_INVERSE
  SI_INVERSE --> SI_GROUP
  SI_GROUP --> SI_FINAL

  classDef process_actorAlgorithm fill:#EAF2FF,stroke:#3572B0,color:#17324D,stroke-width:3px;
  classDef process_actorLLM fill:#EAF2FF,stroke:#7651A8,color:#17324D,stroke-width:3px;
  class SI_FACTS,SI_PROOF,SI_BUILD,SI_INVERSE,SI_GROUP,SI_FINAL process_actorAlgorithm;
  class SI_CHOOSE process_actorLLM;
```

## Удаление закрытого приватного контекста

Отдельный Structure closed_context_unwraps поднимает outputless private wrapper context целиком. Fresh raw actual inverse допускает только точные direct selected XY; graph/API/leaf/catalog/view/activation и unknown payload строгие. Original native/private shell + exact verified lineage и current full inverse разрешают только unregistered retirement; child origins и все current bypass uses сохраняются; registered source/public/reused API не retire, final caps неизменны. [Точный публичный контракт](closed-contexts.md).

[Отдельная схема](diagrams/closed-contexts.mmd)

```mermaid
flowchart TD
  %% Planning evidence: concrete whole proposal; nearest native stage proved separately; later pending; observations never approval.
  CC_FACTS["Outputless private wrapper и exact scoped inputs<br/>Empty OutputSockets может отсутствовать"]
  CC_CHOOSE["Выбрать отдельный closed_context_unwraps stage<br/>Без grouping и других prestages"]
  CC_PROOF{"Собственный fresh private/native context + all-XML closure?<br/>Current Ref feed: exact canonical carrier в той же Unit"}
  CC_MOVE["Поднять intact children/catalogs/Exec bindings/views<br/>Каждый input заменить всеми bypass uses"]
  CC_VERIFY["Actual position-exact inverse; только direct selected XY<br/>Exact parent scopes/post-node sets и unchanged payload"]
  CC_LEDGER["Original shell/privacy либо proved prior creation stage<br/>Exact verified lineage + current full inverse"]
  CC_NEXT["Отдельный Structure/Modules/Editorial<br/>Неизменные final element/port/depth/module caps"]
  CC_STOP["Назвать точный guard; сохранить неподдержанный wrapper"]
  CC_FACTS --> CC_CHOOSE
  CC_CHOOSE --> CC_PROOF
  CC_PROOF -->|да| CC_MOVE
  CC_PROOF -->|нет| CC_STOP
  CC_MOVE --> CC_VERIFY
  CC_VERIFY --> CC_LEDGER
  CC_LEDGER --> CC_NEXT

  classDef process_actorAlgorithm fill:#EAF2FF,stroke:#3572B0,color:#17324D,stroke-width:3px;
  classDef process_actorLLM fill:#EAF2FF,stroke:#7651A8,color:#17324D,stroke-width:3px;
  classDef decision_actorAlgorithm fill:#FFF3CD,stroke:#3572B0,color:#594400,stroke-width:3px;
  class CC_FACTS,CC_MOVE,CC_VERIFY,CC_LEDGER,CC_NEXT process_actorAlgorithm;
  class CC_CHOOSE,CC_STOP process_actorLLM;
  class CC_PROOF decision_actorAlgorithm;
```

## Специализация shared native ссылок

Отдельный Structure reference_specializations распределяет exact narrow Ref по доказанным private consumers, сохраняя original Ref/residual и тот же carrier. Только инфраструктурные clones; свежие inverse, scopes, counts и document envelope. Далее отдельные recursive private input stages. [Точный публичный контракт](reference-specializations.md).

[Отдельная схема](diagrams/reference-specializations.mmd)

```mermaid
flowchart TD
  %% Planning evidence: concrete whole proposal; nearest native stage proved separately; later pending; observations never approval.
  RS_FACTS["Shared narrow native Ref; current private consumer groups"]
  RS_CHOOSE["Выбрать точные scoped private consumers<br/>Отдельный reference_specializations prestage"]
  RS_PROOF{"Fresh canonical carrier, Ref, bindings и all-XML privacy доказаны?"}
  RS_RETAIN["Сохранить старый Ref/binding с residual deliveries<br/>Без residual — первый selected consumer по id"]
  RS_CLONE["Создать только canonical narrow Ref/binding clones<br/>Тот же carrier; computation и API не копируются"]
  RS_VERIFY["Actual full inverse, exact scope/node sets и counts<br/>Document envelope и исходные payload сохраняются"]
  RS_NEXT["Отдельный scoped input_internalizations<br/>Заменить только current delivery на все inner uses"]
  RS_FINAL["Fresh ledger и actual Ref → carrier → source<br/>Каждый original route/fanout остаётся обязательным"]
  RS_STOP["Назвать точный guard; оставить неподдержанный Ref целиком"]
  RS_FACTS --> RS_CHOOSE
  RS_CHOOSE --> RS_PROOF
  RS_PROOF -->|да| RS_RETAIN
  RS_PROOF -->|нет| RS_STOP
  RS_RETAIN --> RS_CLONE
  RS_CLONE --> RS_VERIFY
  RS_VERIFY --> RS_NEXT
  RS_NEXT --> RS_FINAL

  classDef process_actorAlgorithm fill:#EAF2FF,stroke:#3572B0,color:#17324D,stroke-width:3px;
  classDef process_actorLLM fill:#EAF2FF,stroke:#7651A8,color:#17324D,stroke-width:3px;
  classDef decision_actorAlgorithm fill:#FFF3CD,stroke:#3572B0,color:#594400,stroke-width:3px;
  class RS_FACTS,RS_RETAIN,RS_CLONE,RS_VERIFY,RS_NEXT,RS_FINAL process_actorAlgorithm;
  class RS_CHOOSE,RS_STOP process_actorLLM;
  class RS_PROOF decision_actorAlgorithm;
```

## Приватные входные зависимости

Optional structure.input_internalizations — отдельный proof-only prestage для same-parent-scope private materialized consumer. По references перемещает тот же Ref/binding; по deliveries создаёт один carrier 1/1 и inner native Ref на поставку. По delivery_groups объединяет 2–4 разных T-выхода одного producer для одного consumer. Каждая доставка сохраняет свой исходный output, feed и пару портов carrier. Сохраняет все inner-use Links и потребляет только доказанные full identity-T inputs; неподдержанный Ref остаётся целиком. Собственное unresolved ModelViews declaration требует exact owner/path, unique all-XML identity и closed typed native Link; subtree сохраняет actual inverse. Shared Ref сначала проходит отдельный reference_specializations. Fresh current-delivery map заменяет только exact module/scope/link/target/input на все inner uses, включая повторное consumption; ledger и actual upstream trace сохраняют каждую исходную цель через Structure/Modules. Direct infrastructure требует fresh stage/member/inverse/ledger replay и exact original ordinary output terminal через последующие Structure/Modules; только доказанные generated scopes получают distinct classification и empty_group allowance. Unchanged local ModelViews SourcePort разрешён только exact typed native route, без callers/opaque waiver. Retained source API защищён до записи; final counts/caps неизменны. [Точный контракт и план](input-internalizations.md).

[Отдельная схема](diagrams/input-internalizations.mmd)

```mermaid
flowchart TD
  %% Planning evidence: concrete whole proposal; nearest native stage proved separately; later pending; observations never approval.
  PI_FACTS["Широкие входы private scoped consumer<br/>Existing narrow Ref или ordinary direct T delivery"]
  PI_CHOOSE["Самостоятельно выбрать input_internalizations<br/>Output carrier при необходимости — отдельный предыдущий этап"]
  PI_PRIVATE{"Outer API приватен, materialized, без reuse/public/unknown?<br/>Retained source: исходный source_structure_policy=verified"}
  PI_VIEWS["Own ModelViews definition: exact unresolved observation и unique all-XML identity<br/>Closed typed native inner→viewer Link; весь subtree сохраняет inverse"]
  PI_KIND{"Выбран references или deliveries?<br/>Смешанный план: только непересекающиеся inputs"}
  PI_DIRECT{"Direct ordinary output + полный identity-T receiver доказаны?<br/>Точный module/scope/node/port; исходный producer остаётся"}
  PI_CREATE["Один carrier и Ref/binding на доставку или группу 2–4 T-выходов одного producer<br/>Отдельные порты и feed для каждой доставки"]
  PI_PROOF{"Каждый выбранный Ref целиком доказан?<br/>Wired carrier, binding, все feeds и inner uses, нет observers"}
  PI_RETAIN["Оставить весь неподдержанный Ref с зависимостями<br/>Проверить независимые Ref отдельно"]
  PI_MOVE["Переместить те же Ref и binding внутрь consumer<br/>Сохранить GUID, targets, Links и computation/control"]
  PI_REMOVE["Удалить только доказанные deliveries и четыре input records<br/>Scoped aliases: отдельный native owner и повторное all-XML доказательство<br/>Fresh full actual inverse + exact parent/inner scopes и node sets"]
  PI_NEXT["Новый source-bound Structure и Modules<br/>Ledger отслеживает current targets каждого original route"]
  PI_FINAL["Fresh stage/inverse/ledger и каждый actual Ref → carrier → original endpoint<br/>Direct: generated-only empty_group exemption + distinct counts<br/>После Structure/Modules: точный текущий output terminal, caps неизменны"]
  PI_PENDING["Назвать точный guard<br/>Исходная цель остаётся pending"]
  PI_FACTS --> PI_CHOOSE
  PI_CHOOSE --> PI_PRIVATE
  PI_PRIVATE -->|да| PI_VIEWS
  PI_VIEWS --> PI_KIND
  PI_KIND -->|references| PI_PROOF
  PI_KIND -->|deliveries| PI_DIRECT
  PI_DIRECT -->|да| PI_CREATE
  PI_DIRECT -->|нет| PI_PENDING
  PI_CREATE --> PI_REMOVE
  PI_PRIVATE -->|нет| PI_PENDING
  PI_PROOF -->|да| PI_MOVE
  PI_PROOF -->|нет| PI_RETAIN
  PI_RETAIN --> PI_CHOOSE
  PI_MOVE --> PI_REMOVE
  PI_REMOVE --> PI_NEXT
  PI_NEXT --> PI_FINAL

  classDef process_actorAlgorithm fill:#EAF2FF,stroke:#3572B0,color:#17324D,stroke-width:3px;
  classDef process_actorLLM fill:#EAF2FF,stroke:#7651A8,color:#17324D,stroke-width:3px;
  classDef decision_actorAlgorithm fill:#FFF3CD,stroke:#3572B0,color:#594400,stroke-width:3px;
  class PI_FACTS,PI_VIEWS,PI_CREATE,PI_MOVE,PI_REMOVE,PI_NEXT,PI_FINAL process_actorAlgorithm;
  class PI_CHOOSE,PI_RETAIN,PI_PENDING process_actorLLM;
  class PI_PRIVATE,PI_KIND,PI_DIRECT,PI_PROOF decision_actorAlgorithm;
```

## Выбор архива

Агент рекомендует один конкретный исследованный набор, соблюдая исключение Archive/only-NN/no-cut/retain ограничения. Доказанно нужные и технически неразрешённые объекты сохраняются; отсутствие потребителя не доказывает ненужность. При уже разрешённом Archive доказанно ненужная терминальная typed ветка с полной конфигурацией/draft proof, без наблюдаемого результата/observers и required/pins допускает точный source-bound incoming T cleanup без нового вопроса о cut. NN не выводится из возраста, отсутствия потребителей или просто пустого Engine; неизвестная нужность может сохраняться в машинном ledger. Для unknown-purpose/самостоятельного результата требуется конкретное основание cut в согласованном плане и native proof. Запиши точные Link IDs/эффект в один план и отчёт; required/pinned/исходящие/неизвестные контексты не обходятся. Все eligibility/closure/vendor/path guards и старое дерево append-existing сохраняются.

[Отдельная схема](diagrams/archive-decisions.mmd)

```mermaid
flowchart TD
  %% Planning evidence: concrete whole proposal; nearest native stage proved separately; later pending; observations never approval.
  ALL["Рассмотреть каждый компонент"]
  IN_SCOPE{"Archive разрешён в объёме задачи?<br/>Соблюсти явное исключение и редакционные ограничения"}
  DEMAND{"Есть доказанный спрос?"}
  REQUIRED["Экспорт, запись, просмотр или публикация<br/>Спрос следует доказанным портам"]
  UNKNOWN["Спрос неизвестен<br/>Нет линий — не значит не нужен"]
  BASIS{"Кандидат явно не нужен?"}
  PROTECTED{"Защищён поставщик или контекст?"}
  ELIG{"Полные доказательства и guards переноса пройдены?<br/>Точный source-bound T cut без required/pinned/unknown обходов"}
  KNOWN["Явно ненужные кандидаты<br/>С конкретным основанием каждого выбора"]
  OPTIONAL["Дополнительный допустимый набор: назначение или нужность не подтверждены<br/>Зависимости исследованы полностью; использования не обнаружено"]
  LIMIT{"Пользователь ограничил Archive явно ненужными?"}
  RECOMMEND["Рекомендовать один конкретный исследованный набор<br/>Явно ненужные и допустимые unknown; основания, сохранённые объекты и блокировки"]
  CUT{"В предложении нужен точный разрыв входов?"}
  CUT_ALLOWED{"Разрыв допускается текущими ограничениями пользователя?<br/>Явный no-cut имеет приоритет над прежним разрешением"}
  CLEANUP{"Доказанно ненужная терминальная ветка с полным typed proof?<br/>Archive уже разрешён"}
  CUT_AUTH{"Точный разрыв доказан и соответствует согласованной цели?"}
  AUTH{"Общий план согласован и Archive входит в его объём?"}
  AGREE{"Согласовать один конкретный план при отсутствии разрешения<br/>Перечислить Archive и точный cut с его последствиями"}
  RECORD["Записать правдивое основание каждого выбора<br/>Исходный unknown demand и ограничения сохраняются"]
  EXIST{"Архив уже существует?"}
  NEW["Создать новый архив"]
  APPEND_GUARD{"Один известный корневой архив<br/>Без наблюдения и коллизий?"}
  APPEND["Добавить только новый блок<br/>Старые дерево, порядок и координаты сохранить"]
  VERIFY["Проверить фактические объекты и связи<br/>Обратным переносом восстановить исходник"]
  RETAIN["Сохранить объект и объяснить защиту<br/>Или выбрать другой поддержанный объём"]
  ALL --> IN_SCOPE
  IN_SCOPE -->|исключён или вне объёма| RETAIN
  IN_SCOPE -->|в объёме| DEMAND
  DEMAND -->|да| REQUIRED
  DEMAND -->|нет| UNKNOWN
  REQUIRED --> RETAIN
  UNKNOWN --> PROTECTED
  PROTECTED -->|да или неизвестно| RETAIN
  PROTECTED -->|нет| ELIG
  ELIG -->|нет| RETAIN
  ELIG -->|да| BASIS
  BASIS -->|да| KNOWN
  BASIS -->|ненужность не установлена| OPTIONAL
  KNOWN --> RECOMMEND
  OPTIONAL --> LIMIT
  LIMIT -->|да| RETAIN
  LIMIT -->|нет| RECOMMEND
  RECOMMEND --> CUT
  CUT -->|нет| AUTH
  CUT -->|да| CUT_ALLOWED
  CUT_ALLOWED -->|нет, сохранить и объяснить ограничение| RETAIN
  CUT_ALLOWED -->|да| CLEANUP
  CLEANUP -->|да, порученный routine cleanup| AUTH
  CLEANUP -->|нет, unknown/самостоятельный результат либо нет разрешения| CUT_AUTH
  CUT_AUTH -->|да, продолжить в согласованном объёме| AUTH
  CUT_AUTH -->|нет доказанного основания| RETAIN
  AUTH -->|да, повторно не спрашивать| RECORD
  AUTH -->|нет| AGREE
  AGREE -->|конкретный общий план согласован| RECORD
  AGREE -->|отказ или нет ответа| RETAIN
  RECORD -->|точный объём переноса поручен| EXIST
  EXIST -->|нет| NEW
  EXIST -->|да| APPEND_GUARD
  APPEND_GUARD -->|да| APPEND
  APPEND_GUARD -->|нет| RETAIN
  NEW --> VERIFY
  APPEND --> VERIFY

  classDef process_actorLLM fill:#EAF2FF,stroke:#7651A8,color:#17324D,stroke-width:3px;
  classDef decision_actorLLM fill:#FFF3CD,stroke:#7651A8,color:#594400,stroke-width:3px;
  classDef decision_actorAlgorithm fill:#FFF3CD,stroke:#3572B0,color:#594400,stroke-width:3px;
  classDef process_actorAlgorithm fill:#EAF2FF,stroke:#3572B0,color:#17324D,stroke-width:3px;
  classDef decision_actorUser fill:#FFF3CD,stroke:#667085,color:#594400,stroke-width:3px;
  class ALL,KNOWN,OPTIONAL,RECOMMEND,RECORD process_actorLLM;
  class IN_SCOPE,BASIS,LIMIT,CUT_ALLOWED,CLEANUP,CUT_AUTH,AUTH,RETAIN decision_actorLLM;
  class DEMAND,UNKNOWN,PROTECTED,ELIG,CUT,EXIST,APPEND_GUARD decision_actorAlgorithm;
  class REQUIRED,NEW,APPEND,VERIFY process_actorAlgorithm;
  class AGREE decision_actorUser;
```

## Раскладка и читаемые заметки

Размеры измеряются независимо для каждой заметки/области по тексту и рабочему графу до привязки: до32 полных векторов с кешированием оценок текста и scope-signatures; viewport не растягивает рамку по умолчанию. Near-graph Archive выбирается из до5 безопасных right/below мест без note-driven jump; note/exit/service/channel obstacles проверяются. Порядок обоих endpoint ports и до128 двунаправленных оценок уменьшают инверсии; одинаковые anchors не инвертируются, разные side-by-side компоненты не смешиваются. До3 structured/plain вариантов сохраняют64 macro/8192 repair: fanout/join используют BODY envelope уникальных соседей и participating port-span, exclusive ветви снизу вверх. Строго более глубокое продолжение остаётся прямым; BODY span больше usable viewport graph band даёт upper inlet. Longskip использует проверенный свободный коридор своей компоненты и горизонтального интервала, полный safety сохраняется. group_alignment/strategy/span/band/residual и alignment_offsets отделяют group anchor от base body-grid quantization; fanout median port_residual измеряется отдельно. Unsafe вариант уступает fallback; неизбежные инверсии не означают ошибку вычислений, exact native curves/global optimum не заявляются. Общая заметка находится после служебной полосы и резерва выхода вложенной модели; корень не получает резерв выхода. Граф и связанные якоря входов, выходов и переменных лежат ниже заметок. Обязательны числовые проверки геометрии и текста; изображения в обычный маршрут не входят.

[Отдельная схема](diagrams/layout.mmd)

```mermaid
flowchart TD
  %% Planning evidence: concrete whole proposal; nearest native stage proved separately; later pending; observations never approval.
  SEMANTIC["Сначала смысловой review составных областей<br/>Shape/unknown не требуют раскрытия; ROOT показывает крупные области"]
  TEXT["Написать содержательные заметки<br/>На основе авторского контекста и оговорок"]
  SOURCE["Получить текущий проверенный источник<br/>Сверить его актуальность и согласованный объём"]
  SIZE["Независимые размеры note/scope по тексту и графу<br/>До32 полных векторов, кеш/ink; широкая область не растягивает остальные<br/>При обычной геометрии компактную оценку текста сохраняет note_presentation"]
  RESERVE["Оставить левую служебную полосу<br/>Во вложенной модели — место для выхода"]
  NOTES["Общая заметка вверху слева рабочей области<br/>Остальные рамки в последовательном верхнем блоке"]
  GRAPH["Граф ниже заметок, 64px horizontal occupied gap<br/>Порядок обоих endpoint ports; bounded оба среза до128 оценок"]
  ALIGN["До3 безопасных вариантов + fallback, неизменные порты/связи<br/>Уникальный BODY envelope fanout/join, participating port-span; ветви снизу вверх"]
  LONG["Строго более глубокая mainline прямая; longskip в проверенном коридоре<br/>BODY span больше usable graph band — верхний inlet, иначе центр"]
  ROOT["Корень: компоненты на прямоугольной сетке<br/>Вложенные параллельные цепочки — отдельными рядами<br/>Обычная компактная раскладка: высота каждого ряда и проверка связей"]
  ARCHIVE{"Настоящий архив доказанно не подключён?"}
  DETACHED["Архив рядом с рабочим графом: right/below до5 кандидатов<br/>Заметки — препятствия, не anchor; exit/services/channels и бюджет сохраняются"]
  PRESERVED["Связанный, неизвестный или сохранённый архив<br/>Соблюсти защиты дополнения; старые координаты не менять"]
  CHECK["Численно проверить коллизии, навигацию и каналы заметок<br/>Сетку после alignment_offsets, group residual и текст; инверсии мягкие"]
  LIMITS["Сообщить переполнение и ограничения<br/>Сохранённые области получают свой профиль проверки"]
  NATIVE["Нативное открытие, маршрутизация и выполнение<br/>Остаются непроверенными офлайн"]
  SEMANTIC --> TEXT
  TEXT --> SOURCE
  SOURCE --> SIZE
  SIZE --> RESERVE
  RESERVE --> NOTES
  NOTES --> GRAPH
  GRAPH --> ALIGN
  ALIGN --> LONG
  LONG --> ROOT
  LONG --> ARCHIVE
  ROOT --> ARCHIVE
  ARCHIVE -->|да, новое размещение разрешено| DETACHED
  ARCHIVE -->|нет или координаты должны сохраниться| PRESERVED
  DETACHED --> CHECK
  PRESERVED --> CHECK
  CHECK --> LIMITS
  LIMITS --> NATIVE

  classDef process_actorLLM fill:#EAF2FF,stroke:#7651A8,color:#17324D,stroke-width:3px;
  classDef process_actorAlgorithm fill:#EAF2FF,stroke:#3572B0,color:#17324D,stroke-width:3px;
  classDef decision_actorAlgorithm fill:#FFF3CD,stroke:#3572B0,color:#594400,stroke-width:3px;
  classDef decision_actorLLM fill:#FFF3CD,stroke:#7651A8,color:#594400,stroke-width:3px;
  class SEMANTIC,TEXT process_actorLLM;
  class SOURCE,SIZE,RESERVE,NOTES,GRAPH,ALIGN,LONG,ROOT,DETACHED,PRESERVED,CHECK process_actorAlgorithm;
  class ARCHIVE decision_actorAlgorithm;
  class LIMITS,NATIVE decision_actorLLM;
```

## Ранние решения и изменяемое тело

Несовместимые цели отделены от unknown proof и неподдержанного преобразования. Сохраняемая оболочка не запрещает разрешённую независимую декомпозицию; [контракт](source-context.md).

[Отдельная схема](diagrams/early-and-editable.mmd)

```mermaid
flowchart TD
  %% Planning evidence: concrete whole proposal; nearest native stage proved separately; later pending; observations never approval.
  EE_FACTS["Проверить источник, цель и границы операций до длительного apply"]
  EE_KIND{"Различить несовместимые ограничения, неподдержанный operator и unknown proof"}
  EE_FIXED["Назвать противоречащие фиксированные требования<br/>Предложить изменение цели без автоматического ослабления"]
  EE_UNKNOWN["Назвать отсутствующее доказательство либо преобразование<br/>Выбрать независимый поддержанный участок или сохранить ограничение"]
  EE_REGISTER["Запечатать retained_source_context до begin<br/>Зафиксировать exact editable regions и protected shell/API/addresses"]
  EE_STAGE["Группировать только разрешённое тело<br/>Сохранить bindings/catalog/control/closed views и новые caps 4/10/5"]
  EE_VERIFY["Проверить actual inverse, свежий replay и required results/layout<br/>Не заменять исходный долг успешной локальной группой"]
  EE_PARTIAL["Записать explicit partial_original_goal при сохранённом исходном долге"]
  STOP["Остановить запись при нарушении сохранности или неизвестном apply"]
  EE_FACTS --> EE_KIND
  EE_KIND -->|фиксированное противоречие| EE_FIXED
  EE_KIND -->|operator/proof недоступен| EE_UNKNOWN
  EE_KIND -->|независимое тело поддержано| EE_REGISTER
  EE_UNKNOWN -->|локальный scope разрешён| EE_REGISTER
  EE_REGISTER --> EE_STAGE
  EE_STAGE --> EE_VERIFY
  EE_VERIFY -->|guards нарушены| STOP
  EE_VERIFY -->|исходный долг сохранён| EE_PARTIAL

  classDef process_actorAlgorithm fill:#EAF2FF,stroke:#3572B0,color:#17324D,stroke-width:3px;
  classDef decision_actorAlgorithm fill:#FFF3CD,stroke:#3572B0,color:#594400,stroke-width:3px;
  classDef decision_actorLLM fill:#FFF3CD,stroke:#7651A8,color:#594400,stroke-width:3px;
  classDef stop_actorLLM fill:#FFCDD2,stroke:#7651A8,color:#762929,stroke-width:3px;
  class EE_FACTS,EE_REGISTER,EE_STAGE,EE_VERIFY process_actorAlgorithm;
  class EE_KIND decision_actorAlgorithm;
  class EE_FIXED,EE_UNKNOWN,EE_PARTIAL decision_actorLLM;
  class STOP stop_actorLLM;
```

## Общий запуск и завершение экспортов

Операции [общего запуска](common-start.md) и [завершения экспорта](export-completion.md) проверяют маршруты в XML. Native scheduling, effects и cancellation остаются непроверенными.

[Отдельная схема](diagrams/control-transports.mmd)

```mermaid
flowchart TD
  %% Planning evidence: concrete whole proposal; nearest native stage proved separately; later pending; observations never approval.
  CT_PLAN["Выбрать отдельный common_starts либо export_completions stage"]
  CT_MAP["Проверить immutable original IDs и полный current fanout/manifest<br/>Один rewrite на original module/scope/run; caps 4/10/5 сохранены"]
  CT_KIND{"Проверить вид управляющего переноса"}
  CT_START["Проверить каждый префикс общего запуска и его потомков<br/>При retain_data_inputs сверить T/V порты и сохранить связи данных на месте<br/>Нулевой входящий разрез данных, прежние Sync-маршруты"]
  CT_IMPORT["Сверить допустимое семейство собственных импортов<br/>При allow_native_lgd доказать буквальный путь, пустую конфигурацию и табличный выход"]
  CT_EXPORT["Проверить exact Excel/Native grammar и один export/prefix<br/>Только ordinary ancestors; нулевой outgoing data cut"]
  CT_APPLY["Перенести исходные control endpoints<br/>Сохранить original final delivery GUID/target/payload"]
  CT_VERIFY["Проверить actual previous-physical inverse и свежий managed replay<br/>Diagnostic correspondence не принимает новые findings"]
  CT_LIMIT["Зафиксировать offline proof и native scheduling UNVERIFIED<br/>Completion не считать data result; продолжить required results/layout"]
  STOP["Сохранить источник и остановить неподдержанный stage"]
  CT_PLAN --> CT_MAP
  CT_MAP -->|proof недостаточен| STOP
  CT_MAP -->|proof достаточен| CT_KIND
  CT_KIND -->|common_starts| CT_IMPORT
  CT_KIND -->|export_completions| CT_EXPORT
  CT_START -->|cut недопустим| STOP
  CT_EXPORT -->|grammar или cut недопустимы| STOP
  CT_IMPORT -->|импорт подтверждён| CT_START
  CT_START -->|разрез подтверждён| CT_APPLY
  CT_IMPORT -->|импорт не подтверждён| STOP
  CT_EXPORT -->|допуск подтверждён| CT_APPLY
  CT_APPLY --> CT_VERIFY
  CT_VERIFY -->|расхождение| STOP
  CT_VERIFY -->|сохранность доказана| CT_LIMIT

  classDef process_actorLLM fill:#EAF2FF,stroke:#7651A8,color:#17324D,stroke-width:3px;
  classDef process_actorAlgorithm fill:#EAF2FF,stroke:#3572B0,color:#17324D,stroke-width:3px;
  classDef decision_actorAlgorithm fill:#FFF3CD,stroke:#3572B0,color:#594400,stroke-width:3px;
  classDef decision_actorLLM fill:#FFF3CD,stroke:#7651A8,color:#594400,stroke-width:3px;
  classDef stop_actorLLM fill:#FFCDD2,stroke:#7651A8,color:#762929,stroke-width:3px;
  class CT_PLAN process_actorLLM;
  class CT_MAP,CT_START,CT_IMPORT,CT_EXPORT,CT_APPLY,CT_VERIFY process_actorAlgorithm;
  class CT_KIND decision_actorAlgorithm;
  class CT_LIMIT decision_actorLLM;
  class STOP stop_actorLLM;
```

## Сквозные интерфейсы по потребителям

Поддержанный fallback сохраняет широкого владельца. Предпочтительная physical replacement не реализована/не квалифицирована; [точный контракт](modules.md#exact-consumer-offline-fallback).

[Отдельная схема](diagrams/exact-consumer.mmd)

```mermaid
flowchart TD
  %% Planning evidence: concrete whole proposal; nearest native stage proved separately; later pending; observations never approval.
  EC_FACTS["Зафиксировать source SHA и каждую occurrence доставки<br/>Сохранить scoped consumer, endpoints и payload hash"]
  EC_PHYSICAL{"Проверить поддержку физической замены оболочки"}
  EC_PROOF["Проверить catalog/binding closure, observers и actual inverse<br/>Не выводить native binding из одного XML совпадения"]
  EC_FALLBACK["Выбрать согласованный exact_consumer_fallback<br/>Сохранить исходный широкий owner и вычисления"]
  EC_COHORT["Разделить used ports по одинаковым scoped consumer incidence<br/>Каждая сквозная группа ≤4 выхода; unused ports оставить исходнику"]
  EC_CURRENT["Проверить immutable original demand_map и current source<br/>Разрешить только verified Editorial* перед одной projection"]
  EC_VERIFY["Проверить exact reference API, все original deliveries и actual inverse<br/>Сохранить required steps/results/layout и meaningful decomposition"]
  EC_PARTIAL["Доставить только explicit partial_original_goal<br/>Зафиксировать physical_split=false и native debt"]
  STOP["Сохранить контекст и назвать недостающий operator/proof<br/>Не объявлять неизвестность математической невозможностью"]
  EC_FACTS --> EC_PHYSICAL
  EC_PHYSICAL -->|исследовать предпочтительный вариант| EC_PROOF
  EC_PROOF -->|нет квалифицированного оператора| EC_FALLBACK
  EC_PROOF -->|требуется отдельное доказательство| STOP
  EC_PHYSICAL -->|согласован запасной вариант| EC_FALLBACK
  EC_FALLBACK --> EC_COHORT
  EC_COHORT --> EC_CURRENT
  EC_CURRENT -->|map/prelude не подтверждены| STOP
  EC_CURRENT -->|подтверждены| EC_VERIFY
  EC_VERIFY -->|расхождение| STOP
  EC_VERIFY -->|проверено| EC_PARTIAL

  classDef process_actorAlgorithm fill:#EAF2FF,stroke:#3572B0,color:#17324D,stroke-width:3px;
  classDef decision_actorAlgorithm fill:#FFF3CD,stroke:#3572B0,color:#594400,stroke-width:3px;
  classDef process_actorLLM fill:#EAF2FF,stroke:#7651A8,color:#17324D,stroke-width:3px;
  classDef decision_actorLLM fill:#FFF3CD,stroke:#7651A8,color:#594400,stroke-width:3px;
  classDef stop_actorLLM fill:#FFCDD2,stroke:#7651A8,color:#762929,stroke-width:3px;
  class EC_FACTS,EC_PROOF,EC_COHORT,EC_CURRENT,EC_VERIFY process_actorAlgorithm;
  class EC_PHYSICAL decision_actorAlgorithm;
  class EC_FALLBACK process_actorLLM;
  class EC_PARTIAL decision_actorLLM;
  class STOP stop_actorLLM;
```

## Метки, повторная проверка и доставка

Диагностика XML policy не заменяет native title matrix. Точная парная доставка проверяет исходную цель отдельно от сохранности; [переименование](naming.md), [runs](runs.md).

[Отдельная схема](diagrams/title-and-delivery.mmd)

```mermaid
flowchart TD
  %% Planning evidence: concrete whole proposal; nearest native stage proved separately; later pending; observations never approval.
  TD_POLICY["Прочитать GenerateNodeTitle presence/raw/state, origin, inherited и reserved"]
  TD_ADMIT{"Local: explicit false либо authored title_mode=manual<br/>External/unresolved: сохранить метку и title flag; inherited/reserved закрыты"}
  TD_RENAME["Проверить полный rename plan; manual меняет флаг только выбранных rename на false"]
  TD_KEEP["Сохранить flag/метку; назвать точную причину политики<br/>Absent/true/raw не объявлять доказанным native UI lock"]
  TD_NATIVE["Отметить native title save/reopen UNVERIFIED<br/>Offline proof не подтверждает native UI; guards и original goal сохраняются"]
  TD_REPLAY["Проверить implementation pin, source/context hashes и свежий replay, включая Editorial<br/>Исходная папка доставки задаёт контекст; папка evidence только хранит снимки<br/>При смене версии создать новый run из исходника"]
  TD_READY{"Проверить required steps/results/layout и исходную цель"}
  TD_REPORT["Подготовить текст отчёта и обоснование full/partial статуса"]
  TD_PAIR["Собрать и проверить пару пакет + отчёт; оба файла и две прямые ссылки<br/>Сверить сохранность исходника<br/>Recover продолжает зарегистрированную выдачу или её очистку"]
  EXIT_FULL["Завершить доставку с подтверждённой исходной целью"]
  EXIT_PARTIAL["Завершить согласованную partial_original_goal доставку с явным долгом"]
  STOP["Сохранить источник; отклонить stale/tampered или недоставленную пару"]
  TD_POLICY --> TD_ADMIT
  TD_ADMIT -->|допуск возможен| TD_RENAME
  TD_ADMIT -->|blocker| TD_KEEP
  TD_KEEP --> TD_NATIVE
  TD_RENAME --> TD_REPLAY
  TD_NATIVE --> TD_REPLAY
  TD_REPLAY -->|pin/hash/replay не совпали| STOP
  TD_REPLAY -->|проверены| TD_READY
  TD_READY -->|полная цель либо явно принятая допустимая часть| TD_REPORT
  TD_READY -->|обязательные критерии не выполнены| STOP
  TD_REPORT --> TD_PAIR
  TD_PAIR -->|пара проверена, цель достигнута| EXIT_FULL
  TD_PAIR -->|пара проверена, partial принят| EXIT_PARTIAL
  TD_PAIR -->|доставка не подтверждена| STOP

  classDef process_actorAlgorithm fill:#EAF2FF,stroke:#3572B0,color:#17324D,stroke-width:3px;
  classDef decision_actorAlgorithm fill:#FFF3CD,stroke:#3572B0,color:#594400,stroke-width:3px;
  classDef decision_actorLLM fill:#FFF3CD,stroke:#7651A8,color:#594400,stroke-width:3px;
  classDef process_actorLLM fill:#EAF2FF,stroke:#7651A8,color:#17324D,stroke-width:3px;
  classDef success_actorLLM fill:#C8E6C9,stroke:#7651A8,color:#194D29,stroke-width:3px;
  classDef stop_actorLLM fill:#FFCDD2,stroke:#7651A8,color:#762929,stroke-width:3px;
  class TD_POLICY,TD_RENAME,TD_REPLAY,TD_PAIR process_actorAlgorithm;
  class TD_ADMIT,TD_READY decision_actorAlgorithm;
  class TD_KEEP,TD_NATIVE,EXIT_PARTIAL decision_actorLLM;
  class TD_REPORT process_actorLLM;
  class EXIT_FULL success_actorLLM;
  class STOP stop_actorLLM;
```

## Допуск этапа, отказ и незавершённая попытка

Прогноз структурного допуска ограничен продуктами данных. Исходный долг требует точного source-bound доказательства. Разрыв маршрута completion в записанном XML блокирует принятие этапа или выпуск. Допустимый отказ Modules и незавершённая попытка имеют разные последствия. См. [проверки плана](decisions.md), [сохраняемый контекст](source-context.md) и [управление прогоном](runs.md).

[Отдельная схема](diagrams/managed-safety.mmd)

```mermaid
flowchart TD
  %% Planning evidence: concrete whole proposal; nearest native stage proved separately; later pending; observations never approval.
  MS_ADMISSION{"Отдельный structural_admission в prediction/preflight<br/>Ограниченная проверка продуктов данных rebuilt candidate; technical valid отдельно"}
  MS_DEBT["requires_repair: переработать структуру<br/>Текущий input_debt и новый finding сами по себе не дают права оставить долг"]
  MS_ORIGINAL["retained_original_pending только из проверенного ORIGINAL baseline<br/>Точные witnesses и действующие условия; generic prediction не переносит managed authority"]
  MS_TERMINAL{"Зарегистрирован retained_source_context со строгой структурной целью?<br/>Editorial или Modules moves=[]; впереди нет незакрытого Structure/Modules/Archive?"}
  MS_REFUSE["Известный preflight refusal до apply<br/>Терминальный косметический шаг не устраняет структурный долг"]
  MS_ORDINARY["Fresh authored: полный terminal_role / principal / completion review; actual XML и adaptive fit обязательны<br/>Применимые обычные guards и строгий finish<br/>Будущий структурный шаг — возможность исправить, а не доказательство допуска"]
  MS_ROUTE_CHECK{"В записанном XML подтверждены выбранные completion paths?<br/>У каждого WorkFlow проверены стандартный выход источника и вход узла вывода"}
  MS_ROUTE_OK["Продолжить проверки принятия этапа или финального пакета"]
  MS_ROUTE_MISSING["Сохранить work и фактический снимок<br/>Вернуть module, scope, XML path, ожидаемые и найденные маршруты с GUID портов"]
  MS_DIAGNOSTIC["Известный pre-apply отказ обещанного Modules после фактической Structure<br/>Проверить точный step, операцию, исходник и план"]
  MS_PROTECTED{"Native отказ воспроизводится с разрешённым кодом и защищённым witness?"}
  MS_RECORD["record_blocked_step: закрепить типизированное доказательство<br/>Повторить на исходном snapshot при finish; только этот Modules шаг может остаться pending"]
  MS_UNSUPPORTED["Разобрать конкретную причину: поддержанный кандидат выполнить<br/>Malformed, stale, corruption или unknown apply не дают допустимого ограничения"]
  MS_TIMEOUT["Долгие bind/preflight/stage/check/finish — по одному оператору<br/>recommended_tool_timeout_ms=600000 — metadata харнесса при поддержке"]
  MS_PENDING{"При таймауте проверить run_manager check<br/>pending_attempts: preflighting/applying даже при integrity valid=true?"}
  MS_HOLD["blocked_pending_attempt: сохранить work, файлы и резервную копию runtime<br/>Не повторять stage, не публиковать, не восстанавливать пару и не очищать"]
  MS_QUIESCENT{"Старый процесс завершён; ORIGINAL, контекст и зависимости проверены заново?"}
  MS_RESTART["При необходимости один отдельный run с новым work/ID и текущим implementation pin<br/>Свежие bind/stage из ORIGINAL; прежнее конкретное согласие в силе"]
  MS_STOP["Сохранить состояние и остановить зависимые действия"]
  MS_ADMISSION -->|requires_repair: хотя бы один finding без допустимого ORIGINAL proof, включая неизменённый input_debt| MS_DEBT
  MS_ADMISSION -->|retained_original_pending: все findings подтверждены как точный защищённый ORIGINAL долг| MS_ORIGINAL
  MS_ADMISSION -->|нет source-product blockers или не применимо| MS_ORDINARY
  MS_ADMISSION -->|неизвестно| MS_STOP
  MS_ORIGINAL --> MS_ORDINARY
  MS_DEBT --> MS_TERMINAL
  MS_TERMINAL -->|все условия выполнены| MS_REFUSE
  MS_TERMINAL -->|вне области этого guard| MS_ORDINARY
  MS_ORDINARY -->|Structure после записи или финальная сверка reviewed interfaces| MS_ROUTE_CHECK
  MS_ROUTE_CHECK -->|все участники подтверждены| MS_ROUTE_OK
  MS_ROUTE_CHECK -->|маршрут разорван| MS_ROUTE_MISSING
  MS_DIAGNOSTIC --> MS_PROTECTED
  MS_PROTECTED -->|да| MS_RECORD
  MS_PROTECTED -->|нет| MS_UNSUPPORTED
  MS_TIMEOUT -->|исход не подтверждён| MS_PENDING
  MS_PENDING -->|да или статус неизвестен| MS_HOLD
  MS_PENDING -->|нет и исход доказан| MS_ORDINARY
  MS_HOLD --> MS_QUIESCENT
  MS_QUIESCENT -->|да и требуется технический перезапуск| MS_RESTART
  MS_QUIESCENT -->|нет или работа не продолжается| MS_STOP

  classDef decision_actorAlgorithm fill:#FFF3CD,stroke:#3572B0,color:#594400,stroke-width:3px;
  classDef process_actorLLM fill:#EAF2FF,stroke:#7651A8,color:#17324D,stroke-width:3px;
  classDef process_actorAlgorithm fill:#EAF2FF,stroke:#3572B0,color:#17324D,stroke-width:3px;
  classDef stop_actorAlgorithm fill:#FFCDD2,stroke:#3572B0,color:#762929,stroke-width:3px;
  classDef stop_actorLLM fill:#FFCDD2,stroke:#7651A8,color:#762929,stroke-width:3px;
  class MS_ADMISSION,MS_TERMINAL,MS_ROUTE_CHECK,MS_PROTECTED,MS_PENDING,MS_QUIESCENT decision_actorAlgorithm;
  class MS_DEBT,MS_UNSUPPORTED,MS_TIMEOUT process_actorLLM;
  class MS_ORIGINAL,MS_ORDINARY,MS_ROUTE_OK,MS_DIAGNOSTIC,MS_RECORD,MS_RESTART process_actorAlgorithm;
  class MS_REFUSE,MS_ROUTE_MISSING,MS_HOLD stop_actorAlgorithm;
  class MS_STOP stop_actorLLM;
```

## Замкнутая группировка в исходном модуле

Только поддержанный same_module_relocations и точные native catalog/view co-moves. Неизвестный внешний API не становится известным; [Structure](structure.md), [Supported native options](authoring.md#supported-native-options).

[Отдельная схема](diagrams/same-module-context.mmd)

```mermaid
flowchart TD
  %% Planning evidence: concrete whole proposal; nearest native stage proved separately; later pending; observations never approval.
  SC_SELECT["Явный same_module_relocations: ROOT group внутри того же Unit<br/>Не произвольное сокращение external Reference"]
  SC_CONTEXT["Полный local envelope, исходные deliveries, Component/defaults/порты<br/>Canonical ROOT PackageVariables V и известный T: identity relay к прежнему inlet<br/>Sync, FileName binding, Global/BaseNode continuity; activation/order сохраняются"]
  SC_PROOF{"Fresh closed source-bound proof всех затронутых контекстов?<br/>Native catalog zero callers: exact declaration/base и closed views co-move<br/>Без access promotion и alias normalization"}
  SC_KEEP["Сохранить неподдержанный контекст и точный guard<br/>External API остаётся unknown; unknown control не разрешён"]
  SC_MOVE["Совместно сгруппировать доказанный состав в том же Unit<br/>Исходные computation/API/payload и bindings сохраняются"]
  SC_ACTUAL["Fresh ACTUAL revalidation и полный inverse к ORIGINAL<br/>Проверить current routes, контекст и final caps; raw ROOT не закрывает require_submodels"]
  SC_LIMIT["Отдельно проверить whole original goal и ограничения<br/>Offline proof не подтверждает native execution или неизвестный API"]
  SC_SELECT --> SC_CONTEXT
  SC_CONTEXT --> SC_PROOF
  SC_PROOF -->|нет| SC_KEEP
  SC_PROOF -->|да| SC_MOVE
  SC_MOVE --> SC_ACTUAL
  SC_ACTUAL --> SC_LIMIT

  classDef process_actorLLM fill:#EAF2FF,stroke:#7651A8,color:#17324D,stroke-width:3px;
  classDef process_actorAlgorithm fill:#EAF2FF,stroke:#3572B0,color:#17324D,stroke-width:3px;
  classDef decision_actorAlgorithm fill:#FFF3CD,stroke:#3572B0,color:#594400,stroke-width:3px;
  class SC_SELECT,SC_KEEP,SC_LIMIT process_actorLLM;
  class SC_CONTEXT,SC_MOVE,SC_ACTUAL process_actorAlgorithm;
  class SC_PROOF decision_actorAlgorithm;
```

## Выбранные T-модели и точный контекст переменных

Явный verified-subset сохраняет package variables и неподдержанные контексты. Проверенный граф учитывает ссылки совместно переносимых моделей и реальный цикл. [Modules](modules.md), [Authoring](authoring.md#supported-native-options).

[Отдельная схема](diagrams/verified-subset-modules.mmd)

```mermaid
flowchart TD
  %% Planning evidence: concrete whole proposal; nearest native stage proved separately; later pending; observations never approval.
  VM_SELECT["Явный context_policy=verified-subset<br/>destination_placement=root + root_input_strategy=preserve<br/>По умолчанию прежние пустой context и acyclic quotient guards"]
  VM_CONTEXT["Все затронутые ROOT ordinary материализованы; выбранные целые T-модели<br/>Variables.xml byte-exact, прежние owners/bindings; новые UserVariables пусты<br/>V/opaque/catalog и ROOT Connection остаются в исходном модуле<br/>PackageVariables marker питает только прежних local consumers; без cross-module V"]
  VM_PROOF{"Fresh unique native reference target/access/output и typed port-aware multiset?<br/>Canonical identity carriers и полный affected node prerequisite graph доказаны?<br/>Существующие Ref: точные T-порты, привязки и общий конечный модуль<br/>Quotient return допустим только без реального цикла, recursion и unknown needed dependency"}
  VM_KEEP["Сохранить неподдержанные контексты; назвать точный guard<br/>Не подгонять ответственность под число модулей"]
  VM_MOVE["Перенести только доказанный выбранный T subset<br/>Сохранить исходные endpoints, package context и остальные guards"]
  VM_ACTUAL["Независимый fresh source/ACTUAL proof и полный inverse<br/>Не только quotient/counts; проверить current dependencies и binding continuity"]
  VM_LIMIT["Проверить ORIGINAL goal, actual caps и ограничения<br/>Manual titles: только explicit допустимые rename; external/unresolved hard keep<br/>Native открытие/исполнение отдельно UNVERIFIED"]
  VM_SELECT --> VM_CONTEXT
  VM_CONTEXT --> VM_PROOF
  VM_PROOF -->|нет| VM_KEEP
  VM_PROOF -->|да| VM_MOVE
  VM_MOVE --> VM_ACTUAL
  VM_ACTUAL --> VM_LIMIT

  classDef process_actorLLM fill:#EAF2FF,stroke:#7651A8,color:#17324D,stroke-width:3px;
  classDef process_actorAlgorithm fill:#EAF2FF,stroke:#3572B0,color:#17324D,stroke-width:3px;
  classDef decision_actorAlgorithm fill:#FFF3CD,stroke:#3572B0,color:#594400,stroke-width:3px;
  class VM_SELECT,VM_KEEP,VM_LIMIT process_actorLLM;
  class VM_CONTEXT,VM_MOVE,VM_ACTUAL process_actorAlgorithm;
  class VM_PROOF decision_actorAlgorithm;
```

## Условия, которые остаются обязательными

При общем улучшении оцениваются применимые функции. Разделимые подготовка и бизнес-использование по умолчанию получают 2–5 собственных содержательных модулей всего: первый импорт/подготовка/локальный QC, затем использование/аналитика. Дополнительные модули требуют сравнения компактной иерархии, выигрыша против цены интерфейсов/переходов. Общий импорт не оправдывает смешанный producer с бизнес-аналитикой; ролевые семейства выбираются до группировки. Пользовательские ограничения, одна фаза и технически недоказанная граница дают честное конкретное исключение; пустые модули, новые вычисления и raw ROOT обходы запрещены. Контракт необходим, но недостаточен для дополнительных модулей; новый проект рассматривает 2–5 собственных модулей всего, вспомогательные и невыбранные Unit входят в число, библиотеки исключены. Более пяти требуют явного запроса пользователя и user_request_basis расширенной module_count, обычные исключения не подходят. Бюджеты экранов не повышаются ради PASS. После выбора исходных required_results до подробного bind/прогноза/согласования check-results проверяет только исходные endpoints со свежим hash; JSON stdout без run/files, будущая видимость и проект не доказаны. Технический PASS не доказывает назначение и нативное выполнение. Новые принимающие identity-T границы всегда SyncThroughColumns=true независимо от кеша, исходные mapping/drop/rename/false настройки сохраняются; V/Tree и marker sockets не меняются. У каждой рабочей терминальной модели должен быть конкретный inspectable T/V/Tree endpoint либо честная блокирующая limitation; completion не является dataset. Working-terminal роль обосновывает один основной results, для filter true выход устанавливается по конфигурации/портам/связям, а не первому порту/regex. Вложенный результат передаётся рабочему родителю; outputless экспорт группируется с реальной подготовкой (data-results плюс completion), external input не превращается в новый публичный alias. Archive/dormant не активируются, оригинальные API не режутся; остальные aliases только по цели. ROOT — крупные области, бюджет не fill-target; составной метод с готовыми детьми допустим при неравных весах, shape/unknown не требуют раскрытия и не отменяют source-product/pins/control guards. Для локальной канонической выдачи finish/recover.final_answer вставляется дословно после проверки обеих существующих абсолютных ссылок на пакет и отчёт; без относительных outputs, непрошенных копий и черновых записок.

Новые defaults: max_elements=10, max_ports=4, max_depth=5, require_submodels=true, require_port_limit=true, module_count={min:2,max:5}. Total own Unit включает вспомогательные и невыбранные модули, исключает внешние библиотеки. Max>5 требует конкретного user_request_basis явного запроса; generic exceptions/accept_partial не расширяют диапазон. require_port_limit охватывает все собственные модели/reference на любой глубине, включая retained/unselected; PORT_LIMIT_REQUIRED и новый/изменённый/недоказанный effective API PORT_LIMIT_UNVERIFIED блокируют finish даже с accept_partial. Точно сохранённый исходный external opaque при fresh lineage/payload/binding/References proof остаётся unknown без автоматического partial или PORT_LIMIT_UNVERIFIED; известная ширина >4 и новые границы остаются строгими. Широкие промежуточные этапы остаются pending. Приватные native границы реально делятся через structure.boundary_splits с сохранением mapped sockets и доказанными T cuts. Legacy goals без optional полей сохраняются; no-new-modules/editorial scopes не получают навязанного split. Корректный Structure этап может оставить один модуль pending; промежуточный nested этап сохраняет whole module-roots цель, итоговый nested-only остаётся честным частичным результатом при доказанной зависимости и поддержанном контракте. Пустой второй модуль запрещён. Сравни крупное/мелкое разбиение по ответственности, нагрузке и навигации; при равном качестве предпочитай меньше внутри 2–5, одна рекомендация после выбора.

На каждом exposed уровне input≤4/output≤4 отдельно, сервисы отдельно. Аудит охватывает interior/distribution/convergence/wrapper и retained wide API с реальным basis, исследованной перегруппировкой и quality exception/ограничением. Balanced candidate k=ceil(n/4), возрастающие floor/ceil группы: 5→[2,3],6→[3,3],7→[3,4],8→[4,4],12→[4,4,4]; это не разрешение резать вычисления. Общий вход распространяется один раз, выходы сходятся содержательно, импорты/расчёты не клонируются; новые Join/Union/вычисления ради метрик запрещены. Источник/Archive допускают нулевые интерфейсы по роли; data-result/completion сохраняются. Новых доказанных screen/depth/workload caps и общего бюджета новых портов нет, 10/5 остаются локальными настройками.

До обещания caps D04 проверяет весь пакет через analyze --summary: control_grouping_bounds и wide_owner_input_readiness выведены перед объёмными метриками; control_observations каждого экрана содержит scoped ordinary sync-якоря, точные Links SyncOut→SyncIn endpoints и отдельные InputNode sync links. Service endpoints не обычные элементы; известный owner API отделён от declared, unknown остаётся null. ordinary_grouping_lower_bound условен: сохранение этих endpoints в scope при обычной группировке, не минимум всех операторов и не доказательство нативного выполнения. Сравни активный element_limit и поддержанные prestages до согласования; локальное ограничение фиксируется по критерию/witness и зависимой области; независимые долги и роли остаются в широком проекте. Узкий partial не является ответом по умолчанию, исходная цель pending. Старый анализ без наблюдений требует reanalysis, не нулевые ограничения. Неиспользуемый private ordinary GlobalNodeID сам по себе не исключает Structure: обычная явно выбранная группировка автоматически проверяет fresh unique/unused identity proof по всему own XML; дополнительные relocation permissions не включаются; identity сохраняется. Public/control/unknown/observed контекст остаётся защищённым, native preflight не заменяет actual inverse и итоговые caps.

Локальный sync/grouping отказ не исключает независимые ROOT/nested Structure candidates. До выбора одних меток/Archive/заметок проверь typed discovery alternatives: ROOT_CATALOG_BASE_ANCHORED сохраняет direct Modules guard, перенос целого materialized unused Generic требует fresh exact hierarchy_relocations:[{module,scope,id,group}] для каждого фактически переносимого существующего владельца; переработка его тела — source_restructures; unique mvInternal leaf TBGCalcData — catalog_relocations с actual module/scope/declaration/base и semantic target group отдельно. Implicit ROOT identity требует materialize_root_identity:true и fresh unique promotion/native context proof; conditional observation и pin не proof и не write authority. Отказ native proof обязателен; catalog/views/identity/unknown guards неизменны, raw inherited fragments защищены, optional retained route не разрешает движение. Public/ambiguous/unsupported leaf не получает ложной поддержки. Исходная неустранённая цель остаётся pending; existing partial route требует честного раскрытия ограничения в согласованном плане.

humanplan.md включает module_plan_table каждого собственного модуля: ROOT total/business/submodel/reference/archive/technical, original atomic workload один раз без суммы предков, new infrastructure и raw inherited unknown. package_metrics добавляет экраны/глубину, overloaded scopes, per-model input/output/service отдельно, new/retained wide, source endpoints/reference infra. Raw delta не доказывает effective API. Только validated_next_stage_prediction скомпилирован и покрыт hash; later_project_state=pending. Единый gate перед согласованием отдельно покрывает сохранность объектов, каждый диагностированный долг качества и каждую смысловую роль: содержательный маршрут с witness/улучшением/operator/step ID/зависимостями/следующим proof либо точное retained limitation с исходным критерием/witness/конкретным согласием, либо блокер с доказанной зависимой областью. Intact owner не закрывает долг; здоровую область не меняй искусственно. Whole-package проект не сводится к одному локальному PASS/guard: независимые Structure/Modules/notes/Archive остаются в порученном объёме. Узкий объём — явный выбор пользователя либо доказанная блокировка всей остальной работы, не автоматический fallback. При необходимых изменениях gate требует конечный содержательный DAG, validated первый этап и future evidence obligations; уже достигнутая исходная цель допускает verified no-op/byte equality без dummy stage/IDs; недоисследованное возвращается к worklist. Поздние later_project_state=pending/human_target.fully_compiled=false не требуют компиляции всех successors до согласования. [Единый gate и процедура](planning-discovery.md#обязательный-цикл-планирования). check-design независимо проверяет результат. Bind/preflight/prediction переиспользуют один свежий analyze/rebuild внутри вызова, без глобального кеша.

Explicit Modules root_input_strategy=preserve допустим только с destination_placement=root. Один native carrier на source producer/target module сохраняет consumer Component и четыре input элемента: reference всего source API, OutputNode только distinct used endpoints с full source schema. Omitted/default identity-consumption не меняется, fallback запрещён. Source-bound forward/inverse, IDs, actual same-folder и свежие libraries обязательны. Preserve допускает доказанный internal owner/self-declaration и co-relocated Exec по exact catalog/local binding/global service proof в одном исходном и целевом модуле; недоказанные external observers/callers, public/protected и unknown контекст блокируются. Static FileName только известной vendor/engine пары исключён лишь из name match; GUID/global/context проверки сохраняются. Новые technical Names — безопасные identifiers, существующие Name/русские поля/DisplayName не чистятся; PackageIndex pointers непусты и существуют.

Полное обновление заметок потребляет все исходные объекты выбранных модулей и покрывает каждый фактический экран, включая корень и архив. Авторские оговорки остаются видимыми; нерешённая задача не объявляется исправленной. Markdown-заголовки допускаются только уровней `####`, `#####`, `######`: уровни крупнее `####`, Setext и HTML-заголовки запрещены. Включение Markdown действует на весь пакет и отражается в отчёте. Необходимый default/private ROOT Connection → `mvProtected` агент выбирает самостоятельно по source-bound proof, фиксирует основание и точные from/to, использует технический флаг и сообщает изменение в отчёте. Явный запрет изменения доступа и plan-only соблюдаются. Renewal заметок и Markdown раскрываются в общем плане; после его согласования отдельные вопросы не нужны.

Измерение рамок возвращает план с явными размерами и метрики, не меняет текст, происхождение или разрешения. Общая stdlib-модель Unicode консервативно оценивает текст; неполные/nonfinite оценки останавливают подбор. Реальные шрифты не измеряются, точная нативная типографика остаётся непроверенной. Явный preview создаёт SVG/HTML без графических зависимостей. После изменения источника нельзя использовать старую привязку или один прежний расчёт размеров для последующих этапов. Нативные размеры виджетов и оформление не доказаны офлайн.

Раскладка использует центры тел, регулярный шаг и ранги/ряды; координаты целые на сетке 8 px. Идеальные и фактические базовые центры различаются: допустимый остаток нового размещения до4px после вычитания объявленных alignment_offsets, а не обещание одинаковых body rows или точного нативного совпадения. Порядок обеих сторон портов оптимизируется ограниченно до128 оценок; группы центрируются по уникальному BODY envelope/participating port-span, длинные относительно usable graph band получают upper inlet. Структурная mainline и проверенный longskip corridor сохраняют читаемый поток; положительные неизбежные endpoint-order инверсии сообщаются как мягкая метрика. Корневые компоненты образуют прямоугольную сетку; связанные цепочки не оборачиваются ради ширины. Проверяются коллизии, навигационные резервы, каналы заметок, центры/шаг/сетка и помещение текста по общей консервативной оценке. Переполнение сообщается численно. Только доказанно неподключённая настоящая модель архива при разрешённом новом размещении выбирает безопасное близкое right/below место относительно рабочего графа из до пяти кандидатов с 88px separation; ширина заметок не задаёт anchor; она остаётся в бюджетах. Linked/unknown и append-existing сохраняют точные guards. Изменённые области с сохранёнными координатами получают базовые проверки и явный preserved-статус; новый согласованный editorial layout включает строгий профиль. Старые невыбранные области не получают его автоматически.

Корректность сохранения XML, данных, связей и контекста проверяется отдельно от качества границ, экранов и заметок. Проверенный промежуточный этап может продолжиться обещанным следующим этапом при ещё недостигнутой итоговой цели. Каждый плановый технический проход получает свой обязательный step ID до begin, без запасных/optional/dummy/no-op IDs. Лимит одного ID — три попытки, включая успешные: первоначальная и две содержательно изменённые коррекции по конкретной диагностике; это не бюджет плановых итераций и не разрешение фиктивного correction-basis. Неизвестный исход применения блокирует зависимое продолжение и автоматическую очистку; слепого повтора нет.

Полное исполнение порученного объёма требует всех обещанных шагов и фактической исходной цели. Принятое ограничение остаётся `partial_original_goal`, а завершённый согласованный объём — `completed_agreed_scope`; эти статусы не взаимозаменяемы. Публикуется свободная пара `<source_stem>_beautified.lgp` и `<source_stem>_beautified.changes.md` рядом с исходником; коллизия любого файла выбирает суффикс `_2`, `_3` и далее. Если разрешённый адрес требует удалённой загрузки, оба файла возвращаются в ту же фактическую папку; локальное подтверждение не доказывает загрузку. Доставка заканчивается двумя прямыми проверенными ссылками. Нативное открытие, выполнение, маршрутизация и эффективная активация остаются непроверенными офлайн.

## Техническое приложение

Идентификаторы узлов скрыты из видимых подписей и связывают подробную схему с [реестром решений](decisions.md) и [принципами границ](design-principles.md). Проекции: `hierarchy` — как есть, `flow` — аналитическая плоскость доказанных native identity-T швов, `planned` — прогноз конкретного этапа. Диагностика ответственности: `scope_cohesion_diagnostics`, затем смысловое решение в `basis`; она не является разрешением операции.

Маршрут каждого этапа: `analyze` → graph overview и адресные `upstream/downstream/consumers/shared-sources/cut` → план на текущем источнике → для новых заметок `size-notes` и объект `plan` из отчёта → `bind-design --prediction-report` → `planned coverage` → обязательный contracted preflight внутри `stage` → contracted `stage` → `check-design` и quality. Совмещённый bind/prediction включает технический native validate/preflight; отдельный повтор не нужен без изменения source/plan/context. Contracted preflight внутри run_manager stage всё равно проверяет контракт, design, разрешения и зарегистрированный текущий источник. Результат без изменений доказывается равенством байтов и проверкой цели, без нового оператора записи. Полный исходный contract и порядок этапов фиксируются до записи; `finish` сверяет receipts и итоговые метрики.

| Решение | Назначение в реестре | Команда |
| --- | --- | --- |
| D01 | `whole-package-analysis` | `analyze` |
| D02 | `requested-scope` | `preflight` |
| D03 | `result-boundaries` | `propose` |
| D04 | `operator-support` | `preflight` |
| D05 | `source-bound-design` | `preflight` |
| D06 | `technical-plan` | `preflight` |
| D07 | `preservation` | `check-design` |
| D08 | `actual-quality` | `check-design` |
| D09 | `total-demand-ledger` | `preflight` |
| D10 | `completion` | `check-design` |
| D11 | `delivery` | `check-design` |

| Оператор | Точные проверки |
| --- | --- |
| `retain` | `source-bytes`, `location` |
| `structure` | `quality.validate`, `quality.verify` |
| `modules` | `modules.validate`, `modules.verify` |
| `archive` | `archive.validate`, `archive.verify` |
| `editorial` | `editorial.validate`, `editorial.verify` |
| `transport_unwrap` | `transport.validate`, `transport.verify_inverse`, `quality.verify` |
| `boundary_split` | `boundary_split.validate`, `boundary_split.verify_inverse`, `quality.verify` |
| `carrier_projection` | `carrier_projection.validate`, `carrier_projection.verify_inverse`, `quality.verify` |
| `reference_output_forwardings` | `reference_forwarding.prove`, `reference_forwarding.evaluate_transit`, `quality.verify_scope`, `projection_contracts.check` |
| `closed_context_unwrap` | `closed_context.validate`, `closed_context.verify_inverse`, `quality.verify` |
| `reference_specialization` | `reference_specialization.validate`, `reference_specialization.verify_inverse`, `quality.verify` |
| `scope_input_projection` | `scope_input_projection.validate`, `scope_input_projection.verify_inverse`, `quality.verify` |
| `input_internalization` | `input_internalization.validate`, `input_internalization.verify_inverse`, `quality.verify` |
| `module_root` | `modules.validate`, `modules.verify`, `module_inputs.prove`, `module_inputs.inverse`, `root_carriers.prove`, `root_carriers.inverse` |
| `archive_append` | `archive.validate`, `archive.verify` |

Публичные подварианты: `structure.transport_unwraps`, `modules.destination_placement="root"`, `archive.archive_policy="append-existing"`, `archive.modules[].detach_data_links` (только новый Archive, точные входящие ROOT T Links). Согласованный cleanup с cut предшествует основной группировке Structure module-roots, затем Modules/Editorial; общий контракт цели сохраняется. Они не разрешают произвольное раскрытие моделей, преобразование/проекцию входной таблицы, неизвестный архив или перенос защищённого поставщика. [Контракты структуры](structure.md), [модулей](modules.md), [архива](archive.md), [заметок](notes.md) и [этапов/доставки](runs.md) определяют точные условия.

Схемы поясняют выбор операций и их ограничения; точные условия определены в связанных контрактах. Наличие схемы не даёт разрешения изменять пакет и не заменяет проверки перед применением. Точный состав и SHA256 включённых файлов указаны в [product-manifest.json](../product-manifest.json).

В consumer_interface_goal поле source_structure_policy="verified" фиксируется до init вместе с digest исходного контракта. Оно допускает внутреннюю Structure/Modules/Editorial реорганизацию при fresh stage proofs, check_design correctness/topology и public_api_manifest каждого этапа. Omitted сохраняет прежний immutable режим. Приватные retained source inputs сокращаются только fresh private proof; public/reused/unknown API и все исходные outputs сохраняются. Consumer alternative относится только к зарегистрированному source API: public/reused wide inputs явно отражаются в отчёте, private wide inputs, потомки и новые группы остаются под обычным max_ports. Elements/depth/module caps не меняются. Whole implicit ROOT source переносится с carriers по Guid и verified ledger без добавления GlobalNodeID; native reference resolver остаётся строгим.

Канонический max_interface_ports относится только к моделям/references, каждую сторону отдельно; raw max_boundary_ports всех узлов остаётся диагностикой. Unknown API даёт null, без fallback к raw/declared counts. Новый/изменённый unknown API даёт PORT_LIMIT_UNVERIFIED; точная source-bound сохранность исходного opaque вызова/native Ref цепи учитывается отдельно, не превращая unknown в verified API и не скрывая известную ширину. Analyze/prediction/check-design/original_metrics используют fresh current roots/context/source metadata proof; raw_inherited_unknown и workload uncertainty сохраняются, портовый API не разрешает перенос. Native API-only proof сохраняет обязательный BaseNode binding с уникальной Guid/GlobalNodeID целью; полное равенство local/declared источников даёт только API consensus с unresolved invocation identity. Local declaration имеет приоритет перед external alias, unsupported local остаётся unknown. [Точный контракт](interface-api.md).

Native service ControlVariables считается отдельно только при точном port/socket proof; Connection marker требует fresh target/binding и ordered SocketTypes. Узкий endpoint/cardinality proof named primitive column delta явно сохраняет schema_verified=false и не создаёт socket view/movement permission. Native autogenerated same-owner Loop допускает только bounded group-by-unique endpoint/cardinality proof: mandatory local binding, empty derived inputs, valid GroupColumns, explicit canonical flags, inherited typed endpoints и conditional status kind T как semantic inference QA1261/QA1262 + native 7.2.10/7.4.1 contract. schema_verified=false; status_kind_inference не создаёт socket XML/schema/reference/routing/movement authority. Variable outputs, unsupported modes/overrides/identity и недоказанный binding остаются PORT_LIMIT_UNVERIFIED; malformed Loop без alias остаётся unknown model/interface candidate.

Исторические snapshot audits используют source-only reference metadata и actual delivery context, выведенный из проверенной canonical run lineage; внешние пакеты не читаются, evidence directory не заменяет context. Source/snapshot/analysis hashes и explicit plan.delivery_context остаются обязательными. Public check-design использует фактические переданные source/output directories.

Native report_identity.native parser общий для Structure/Modules: VIEW-only unique identity только affected Structure targets; Modules default strict all. Точное ViewGlobalNodeId поле и fresh ACTUAL Reports bytes/viewer/incoming link/producer/port proof до inverse restoration. Intact ancestor remap не меняет report identity. Остальные attrs/text/tails/comments/PI/siblings остаются строгими; source/public APIs и итоговые caps неизменны.

Intact catalog family: все descendant pin contributors проверяются отдельно. Private ordinary GlobalID leaf требует fresh unique definition/native observation/context proof; contains pinned dependency не снимается целиком. Canonical template WorkFlow/Links NodeGuid разрешается только в ACTUAL local workflow с matching data ports; malformed/nonlocal/ServiceLinks/global/unknown fields сохраняют conservative pins. Identity ownership не даёт schema/API/movement authority.

Public planning discovery: search-boundary SOURCE --module MODULE --id SCOPED_ID --max-candidates 128 --max-parts 6. Candidate-only, не public plan; semantic names/basis и fresh bind/preflight обязательны, exhaustion не impossibility. inspect --operation modules / decisions --section modules показывают observational source anchors; старый анализ unavailable, не zero. Explicit modules validate экспортирует source native bindings/views/reports/carriers/injections/results без XML/allowed sets и без cached authority. Scope-input/ref/private-input/closed/body/family stages раздельны; все actual counts/depth сохраняются. Для plan-only предложи один полный semantic project и exact validated next stage, later pending и named final evidence obligations; новый/изменённый unknown effective API остаётся final barrier, но не общий planning refusal. [Полный discovery контракт](planning-discovery.md).

Best-effort source context: optional immutable retained_source_context фиксирует исходные unknown/known-wide contexts; closure/baseline/digest из source. Exact payload/address/bindings/catalog/observers, без unknown movement permission. independent-regions допускает supported ROOT/nested D при исходном pending ROOT/overload/module debt; новые группы materialized input/output<=4, elements<=10, depth<=5. Safe pre-apply отказ локален; protected/pin/correctness/unknown apply требуют STOP/recovery. Fresh chain, meaningful D и required results/layout/routes обязательны; только partial_original_goal с исходными findings/design_valid=false. [Контракт](source-context.md).

Retained inherited preservation: optional immutable owners до begin; полное дерево и References exact, fresh native inverse/correctness/topology chain только при finish. Только actual meaningful D, все остальные structural/results/layout/routes goals и обязательные D steps дают explicit accept-partial. Unknown API/counts остаются unknown/null; PORT_LIMIT_UNVERIFIED и design_valid=false сохраняются. Отдельная structural_assessment исключает только exact covered unknown; known wide/unregistered/changed unknown запрещены. Итог partial_original_goal, physical port goal unverified. [Контракт](retained-inherited.md).

Shared native endpoint contract отделяет тип/направление сокета от схемы и полного потока. TBGDerivedDataSourceOutputSocket и TBGDataSetOutputSocket читаются независимо от вычислительного Engine/подписи; missing vendor допустим только у точной native family, конфликты и неоднозначность отклоняются. SyncThroughColumns=true всегда dynamic-full-stream, даже с непустым ColumnDefs; schema_verified=false. Непустой T/V descriptor без синхронизации остаётся declared-descriptor/schema_verified=false; метаданные не доказывают замкнутую полную схему или типы. Native API frame проверяется и при 0/0: контейнеры/identities/grammar, ControlVariables и reference extras остаются отдельными proof. Native model marker требует настоящего OutputNode и единственного ordinary predecessor; opaque Tree descriptor сохраняется без утверждения полной схемы. schema_sha256 — hash проецируемых метаданных, не идентичность endpoint: original endpoint/current verified lineage и full identity seam проверяются отдельно. Count-only Loop API, контекст и разрешение переноса остаются отдельными.

Общие старты (common_starts): полный current direct fanout и original editable-region common_start_link_ids; один rewrite на original module/scope/run, shared nested prefix seams, actual полный workflow inverse и fresh managed replay. Каждый start-bearing prefix, включая nonstart descendants, требует нулевого incoming data cut; unsupported cut → operator proof required до dependent apply. В режиме retain_data_inputs сохраняются исходные T/V порты, связи и места получателей. При allow_native_lgd дополнительно доказаны буквальный путь, незадействованный Connection и пустой контекст управляющих переменных. Полный список Sync доставок и режимы совпадают с регистрацией. Internal import→calc и отдельные ordinary groups с inputs допустимы по прежним guards. Connection не становится typed transport, caps 4/10/5 и независимые pins сохраняются. Post-route lower bound не является feasibility; native scheduling equivalence UNVERIFIED. [Точный контракт](common-start.md).

Завершение исходных экспортов (export_completions): полный current manifest включая retained exports; immutable original editable-region export_completion_link_ids; один rewrite/original scope/run. Exact Excel/Native closed grammar, один export/prefix, только ordinary ancestors и нулевой output cut; исходная final delivery и полный previous-physical inverse сохраняются. Completion не data result. Fresh inverse diagnostic passport correspondence; native equivalence UNVERIFIED. [Контракт и ограничения](export-completion.md).

Точная проекция потребителей (exact_consumer_fallback): public callable carrier_projection.plan_exact_consumer(source, sources) returns existing carrier plan plus immutable occurrence demand_map before begin. Ports partition by identical scoped consumer incidence into cohorts<=4; every Ref exposes exactly needed ports and all original deliveries survive. Fresh original-map and actual inverse proofs remain mandatory. Wide original source retained, physical_split=false, preferred physical/native debt explicit; required steps/results/layout/meaningful D are not waived. Only explicit partial_original_goal, never whole physical completion. [Exact offline contract](modules.md#exact-consumer-offline-fallback).

Компактный файловый маршрут: один propose --compact --report, затем выданный prepare, полные compact node-facts/detail recovery и /scopes с NoteRef; complete NotePolicy с basis и явный authoring.json; prepare --authoring/--facts создаёт native plan/choices. Compiled recipe ведёт к size-notes --plan-output/bind/preflight, без повторного fact dump. Worklist — адресная диагностика. Технические альтернативы исследуются до одного конечного согласования; неопределённый partial заранее не запрашивается. Полный report сохраняется, краткая сводка не заменяет evidence или guards. См. SKILL.md.

Генерируемое предложение: optional proposal в authoring создаёт proposal.md и JSON bindings; прочитать до одного согласования. Legacy маршрут сохраняется. Пределы — цели, будущие proofs PENDING; алгоритм связывает факты, LLM выбирает смысл. [Маршрут](proposal.md).
