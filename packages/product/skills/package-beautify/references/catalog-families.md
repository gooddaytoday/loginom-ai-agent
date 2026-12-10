# Перенос локального native catalog family

Дополнительное поле `callers` в существующей строке `catalog_relocations` выбирает перенос полного семейства: base, его declaration, **всех** sibling Exec callers, исходных неактивирующих BaseNode bindings и coowned ModelViews в одну фактическую группу той же Unit.

```json
{
  "catalog_relocations": [{
    "module": "One",
    "scope": "owner",
    "declaration": "template-declaration",
    "base": "owner/template",
    "group": "phase",
    "callers": ["owner/invoke-a", "owner/invoke-b"]
  }]
}
```

Это часть обычного полного Structure partition выбранного scope. Base и каждый caller уже должны быть членами одной и той же группы плана. Все IDs — исходные fully scoped identities; endpoints в XML остаются локальными. `callers:[]` явно доказывает отсутствие callers. Если поле **отсутствует**, действует прежний контракт leaf `TBGCalcData`; его ограничения не расширяются.

Fresh source-bound native proof поддерживает leaf Calc/Filter/Group и целый materialized Generic. Declaration уникальна, локальна и `mvInternal`; весь фактический caller set принадлежит тому же owner WorkFlow. Сохраняются native empty inherited shells и только доказанные table INPUT schema overrides, включая ColumnDefs. Неиспользуемые V/filter/service ports не удаляются. Generic ModelUnit, вложенные каталоги, views и scoped/embedded retained dependencies переносятся целиком; его внутренности не перестраиваются в том же этапе.

Local GUID и уникальная explicit Global BaseNode encoding разрешены только при точном свежем native binding proof: стандартные порты, полный caller set, `Activatable=false`, неизменные link/caller payload и общая группа. Ни произвольные service/control/Sync links, ни перенос между Unit это не разрешает. Новые GlobalNodeID не добавляются; данный вариант не совмещается с legacy `materialize_root_identity`.

Virtual socket views используются **только для маршрутизации**. В пакет не записываются унаследованные sockets, merged Component или копии вычислений. Поле отчёта `catalog_families.api_evidence` отдельно фиксирует source hash, caller/base/declaration/binding/routing API fingerprints и типизированные исходные input/output ports. Known API evidence не является разрешением движения и не снимает context pins или числовые ограничения.

Перед исключением конкретной защиты алгоритм заново проверяет её фактических contributors. Typed identity fields и native binding/data routes не подменяются общим удалением reason string. Для intact Generic native namespace проверяется каждый descendant contributor; независимые public/published, Var/path, unknown identity/service/control причины остаются блокирующими. Retained зависимости вне семейства должны оставаться на доказанном same-Unit source anchor.

Actual-output verification независимо разрешает семейство и retained dependencies заново. Только собственные прямые base/caller XY могут быть восстановлены для position-exact сравнения; Width/Height, nested Position, view/binding coordinates, API/overrides/Engine и значимые text/tails остаются строгими. Unknown Position context отвергается; NBSP и EM SPACE не считаются XML whitespace.

В consumer contract исходный `source_structure_policy:"verified"` сохраняет original source APIs и manifest lineage. Для внутренней группировки anchored vendor source указываются все causal `source_restructures` owners. Перемещаемая family base в этом же этапе не является anchored source-restructure selector. Original descendant/API obligations и exact receipts проверяются через fresh public stage/inverse/design/topology proof; public/reused объекты не retire.

Во всех вариантах сохраняются final element/port/depth/module caps. Поддержка семьи сама по себе не доказывает допустимое разбиение всего экрана. XML proof не подтверждает нативное открытие или выполнение Loginom.

Для intact family каждый descendant pin разбирается по фактическому contributor. Private ordinary leaf с explicit unique GlobalNodeID допустим только при fresh native family/definition/allowed-observation/context proof; наличие GlobalNodeID или reason label сами по себе не дают permission. Public/reused/inherited/control/reference/loop/variable/path/unknown и все независимые причины остаются blockers. Полный actual family inverse повторно проверяет leaf payload/identity и retained BaseNode dependencies.

Canonical template WorkFlow/Links NodeGuid относится только к уникальному узлу своего ACTUAL workflow с единственными matching OutputPorts/InputPorts. Доказанное локальное поле не пинит одноимённый service в другом workflow. Неполные/неоднозначные/неизвестные endpoints и ServiceLinks/GlobalNodeID/BaseNodeGuid сохраняют conservative pins. Это только identity ownership, не schema/effective API/movement authority; global resolver и итоговые caps не меняются.
