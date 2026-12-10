# Точное сохранение исходного inherited-контекста

Optional immutable contract регистрируется только до `begin`:

```json
"retained_inherited_preservation": {
  "source_sha256": "<initial source SHA256>",
  "owners": [{"module":"Unit_0","id":"<original materialized owner scoped ID>","basis":"<accepted original unknown API limitation>"}]
}
```

Owners — непересекающиеся исходные материализованные Generic-модели из selected own modules. Наличие WorkFlow внутри DerivedSchemeType не делает owner материализованным. Полный состав raw inherited веток и их unknown API выводится из оригинала; ручного списка descendants нет. Unrelated external invocation без binding внутри того же owner не получает покрытия.

Полное дерево owner, identities, подписи, child order, внутренние позиции, computation/control/catalog/bindings, текст и comments сохраняются точно на каждом этапе. Допустимы только прямые outer Position Left/Top. Независимая декомпозиция идёт вне owners; целый owner переносится только отдельным поддержанным native оператором. Контракт не даёт movement permission. Inner grouping, rename, notes, layout, split и internalization protected дерева запрещены.

Finish один раз свежо проверяет фактическую цепочку: immutable initial contract, исходный SHA, managed delivery context, все snapshots/plan/design hashes, receipts и counters; native inverse внутри `check_design`, correctness/topology до доверия ledger; lineage/membership каждого owner и всего дерева; exact References.xml bytes/presence без открытия внешних файлов. Последний output сверяется с исходным baseline, не с самим собой. Inspect/stage не запускает этот дополнительный полный replay.

Только фактическая осмысленная D и все остальные structural goals, modules/elements/depth, known ports, required results, layout/routes и обещанные D steps позволяют `finish --accept-partial` с конкретным ограничением. Пределы этого маршрута: max_elements ≤10, max_depth ≤5, max_ports=4. Missing cosmetic step допускает прежний partial; missing D и одни labels/notes — нет. Unregistered/new/changed unknown и известная ширина остаются барьерами; consumer alternative сохраняет собственный proof.

`PORT_LIMIT_UNVERIFIED` остаётся в quality/metrics; unknown effective counts остаются null. Отдельная `structural_assessment` исключает только точно покрытые unknown findings и не доказывает физический port goal. `effective_api_verified`, `schema_verified`, `movement_permission`, `physical_port_goal_verified`, `original_goal_achieved` остаются false; `design_valid` false. Итог всегда `partial_original_goal`, с явным непроверенным port/API ограничением. Omitted contract сохраняет строгий прежний finish.
