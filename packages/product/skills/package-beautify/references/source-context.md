# Сохранённый исходный контекст

`retained_source_context` — optional immutable поле run-contract **до begin** для явно порученной best-effort декомпозиции при исходных opaque/known-wide API. Legacy без поля и `retained_inherited_preservation` сохраняют строгие правила; два режима не совмещаются.

```json
"retained_source_context": {
  "source_sha256": "<SHA256 исходника>",
  "contexts": [{"module": "Unit_0", "id": "<исходный scoped ID>", "basis": "Конкретное исходное ограничение и зависимая область"}]
}
```

Python `retained_source_context.inspect(source, quality_goal)` показывает исходные unknown/known-wide кандидаты; `registration(source, quality_goal, selected_modules)` возвращает объект точной формы выше. Проверь смысл contexts перед begin. `validate(source, contract)` выводит closure, baseline и digest из source. Ручной basis не создаёт waiver. Stale source, отсутствующие адреса и overlap запрещены. Читается только собственный ZIP/XML: внешние `.lgp` из References не открываются, stat/lstat/resolve/hash не вызываются.

Полное дерево context, потомки, идентичности и исходный module/scoped address точны. Binding/code/catalog observers входят в консервативную closure; root catalog/module metadata, относящиеся service bindings и References сохраняются. Только наружные Left/Top owner могут меняться через штатную native проверку. Обычный data-сосед может войти в поддержанную независимую группу через прежние inverse/topology/routing guards. Unknown API остаётся unknown/null; API/schema/runtime/movement authority retention не создаёт.

Исходные одинаковые local Guid в разных scoped адресах входят в closure с сохранением каждого дерева и адреса. Source-derived число таких Guid проверяется отдельно по каждому модулю, включая потомков; новая копия в прежнем scope, другой области или новом модуле запрещена. Legacy inherited-проверка без этого режима сохраняет требование уникального owner Guid.

Исходный baseline выводится без layout. Неизменённые `empty_group` и `source_product_proof` могут остаться pending только внутри точной protected closure с теми же исходными findings и product passports; физические evidence IDs сопоставляются по module/scoped link Guid и полному XML связи, а не изменяемому sibling index. Новые, изменённые и посторонние findings блокируют finish. Geometry поддерживает legacy flat attributes заметки и дочерний Position, сохраняя исходную форму XML; смешанная/неполная flat форма даёт конкретный отказ до записи.

Public plan `structure_goal:"independent-regions"` допускает ROOT и/или вложенные scopes при оставшихся исходных raw nodes/перегрузке. Каждый selected scope полностью partitioned, защищённые узлы остаются в исходных members. Отдельная native ветка проверяет selected/unselected XML; `module-roots` и `nested-only` прежние. Standalone validation не даёт partial waiver: для finish нужен sealed managed contract.

Новые группы materialized, input≤4 и output≤4 отдельно, elements≤10, depth≤5. Исходный перегруженный экран не ухудшается; caps не повышаются. Known-wide pending допустим только внутри точной исходной closure; новый/изменённый unknown либо новое превышение запрещены. Исходные screen/depth debt, ROOT raw nodes и неизменившееся число модулей могут остаться pending, не PASS.

Конкретный безопасный отказ **до apply**: запиши diagnostic и зависимую область, сохрани её исходной, исключи неподдержанный кандидат из ближайшего плана и продолжай независимые группы с новым source-bound bind/preflight. Не повторяй полный анализ без новых данных и не повторяй тот же отказ. Protected payload/address/binding, pin, corruption/correctness либо неизвестный apply → STOP/recovery зависимого продолжения; pruning/blind retry после такого отказа запрещены.

Finish использует существующий fresh chain replay: original pin, stage plan/design/output/attempt/receipt, native inverse, actual topology, exact trees/address на каждом этапе. Required results, layouts, consumer routes и structural steps обязательны. Actual meaningful D требует минимум двух исходных вычислительных членов в содержательной новой группе вне closure. Labels-only, no-op, singleton transport wrapper не подходят; число членов не заменяет semantic basis.

Root metadata сравнивается через native `restore_metadata` на копии только по свежим proof-covered переносам. После успешного inverse/точного сравнения ожидаемые metadata продвигаются лишь внутри текущего replay; protected trees/address и исходный baseline не меняются. Guard отдельно проверяет pinned текущий источник и прогноз Structure через свежий native rebuild. Изменённые observers/bindings, лишние ModelViews/catalog objects и неподтверждённые переносы не исключаются из проверки.

Только такая D с конкретным accept_partial даёт `partial_original_goal`; `original_goal_achieved=false`, `design_valid=false`, исходные findings сохраняются. `.changes.md`/evidence перечисляют contexts/closure, retained baseline caps, выполненную D, pending ROOT/modules и непроверенные API/schema/runtime.

Если обещанный Modules шаг имеет конкретный неподдержанный boundary после actual Structure, вызови `record_blocked_step(work, raw_plan, choices, step_id)`: helper сначала проверяет step/op/source/идентичности/форму, затем реально воспроизводит native pre-apply отказ и сохраняет pinned evidence. Поддержанный кандидат следует выполнить; malformed/unknown IDs/stale source/contract/implementation/correctness/unknown apply не создают pending. Finish заново воспроизводит зарегистрированный отказ на его исходном snapshot; только этот missing Modules step может остаться pending после meaningful D. Обязательные results/layout/routes не пропускаются. Простой диагностический текст не заменяет это evidence.


### Структурированная диагностика Modules

Нативный отказ до записи переносится как ValueError-совместимая диагностика
`package-beautify-preapply-diagnostic-1`: стабильный code, phase=pre_apply,
operation, source_sha256, plan_sha256, affected_scopes и точные XML witnesses.
Текст сообщения предназначен для человека и не определяет разрешение partial.
Версия плана 1 по умолчанию и её явная запись имеют одну diagnostic identity.

`record_blocked_step` сохраняет `package-beautify-source-limitation-2` с
человекочитаемым diagnostic и отдельным diagnostic_data. При finish повторяется
сам кандидат и сравнивается структурированное evidence. Переформулировка текста
не меняет классификацию. Изменение source/plan/scope/witness или implementation
не принимается; старые receipts не мигрируются и не переписываются.

Признаются только реализованные owning guards: исходный public/protected owner,
зафиксированный контекст, который предложено переместить, либо prerequisite
STRUCTURE_MATERIALIZATION_REQUIRED с конкретным protected raw ROOT witness.
Обычные необработанные ROOT-узлы требуют Structure и не дают частичного waiver.
Незарегистрированный ValueError, даже с текстом unsupported, не является evidence.
Все проверки сохранности, API caps, обязательных результатов и геометрии действуют.

Witness использует module, полный scoped id и scope родительского WorkFlow;
для ROOT scope пустой. XML path и SHA256 привязаны к текущему проверенному source.

Разрешение на конкретный best-effort объём получается в составе одного конечного
проекта после исследования альтернатив. Read-only inspect/registration/prepare
не требуют предварительного разрешения на неопределённый partial. До begin
проект и его точные ограничения должны быть согласованы; guards неизменны.
