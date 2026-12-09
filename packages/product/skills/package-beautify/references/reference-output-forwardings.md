# Передача выхода созданной ссылки

`structure.reference_output_forwardings` — узкий opt-in для полной ROOT partition. Он группирует только свежие narrow native Ref, созданные предыдущим `carrier_projections` stage. Source, carrier, публичный consumer, declaration и callers остаются на прежнем месте с прежними identity/API/payload. Пересылка scoped input и generic/full-source Ref не поддержана. Исходный carrier и source по-прежнему должны оставаться в одной области.

```json
"reference_output_forwardings": [{
  "module": "One", "scope": "", "reference": "created-ref",
  "group": "prepared-inputs", "deliveries": ["original-link", "parallel-link"]
}]
```

`group` — новая непосредственная ROOT-группа в полном обычном Structure plan. Все её members — перечисленные доказанные Ref. `deliveries` в точности равен полному actual fanout ссылки; каждый consumer остаётся ROOT. Остальные original nodes не перемещаются. Не совмещай с другими prestages/relocations/results/completion. Native shape требует exact Ref/carrier/binding/feed, отсутствие unknown/control/observers. Каждая группа имеет ≤4 distinct исходных `(Ref, output)`; fanout одного endpoint использует один новый output. Element/depth/input/output limits и immutable quality goal сохраняются; все carriers/Refs/groups считаются физически.

Новая граница содержит настоящий OutputNode и full identity T receiver (`SyncThroughColumns=true`). Все original delivery GUID, непрозрачный payload и receiving endpoint/mapping сохраняются. Native marker/кеш не означает полную известную схему (`schema_verified=false`). Actual verify заново проверяет boundary, все deliveries, binding и inverse исходных объектов.

Самостоятельные `validate`, `bind` и prediction подтверждают только native форму: `generated_provenance_verified:false`, `requires_managed_provenance:true`, `write_ready:false`. Самостоятельный `apply` отказывает с `REFERENCE_FORWARDING_LINEAGE_REQUIRED`. Это conditional path, не доказательство выполнимости всего проекта.

Запись доступна только через managed stage с исходным `consumer_interface_goal.source_structure_policy="verified"`. До записи fresh sealed-prefix replay проверяет исходник, plans/snapshots/design hashes, stage receipts, topology, actual inverse carrier projection и точные `proofs[].new_refs`. Typed birth хранит stage, snapshot hash, original created identity и current location; все последующие ledger entries проверяются заново. Общий created-object set, похожая authored оболочка, receipt flag или JSON boolean не дают provenance. Stage replay повторяет birth proof; Modules/Editorial сохраняют upstream trace до каждого исходного source output. Только эти созданные forwarding-группы получают роль `reference_output_forwarding` в финальном source-bound учёте. Это не расширяет source-port alternative и не снимает численные ограничения.

Если whole-owner перенос заблокирован `ROOT_CATALOG_BASE_ANCHORED`, отдельно исследуй существующий `structure.source_restructures`: owner/declaration/callers сохраняются, а тело меняется лишь при fresh полном native proof. Отказ выбранного продолжения не доказывает невозможность всей задачи; оставшиеся этапы и исходная цель остаются pending.

Точный managed-переход может предшествовать обычному Structure даже при ROOT >40 и оставшихся исходных raw nodes. Только после полного native proof откладываются проверки бюджета и submodels-only затронутого ROOT: actual identities равны исходным минус выбранные Ref плюс детерминированные группы, `N - k + g <= N`. Остальные экраны/глубины/counts и annotation homes неизменны; никакого общего transient budget или разрешающего plan flag нет. Без opt-in действуют прежние проверки.

Общий `reference_forwarding.evaluate_transit` сравнивает исходный и actual inventory с неизменной quality_goal после fresh typed birth proof и заново для **каждого исторического forwarding stage**. Перегрузка/глубина допустимы только как неизменный исходный долг; новые группы сразу проходят effective element/depth/scope_limits и независимые input/output ≤4. Inverse остаётся обязательным доказательством содержимого. Все physical counts и violation flags сохраняются: состояние `pending_final_quality`, последующий обычный Structure и окончательная проверка цели обязательны. `check_contract`/`finish` не ослаблены: неустранённый долг не даёт завершить задачу. Standalone bind/prediction остаются conditional и `write_ready:false`; XML-проверки не доказывают native выполнение.
