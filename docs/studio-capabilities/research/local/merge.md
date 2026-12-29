# local — Phase 1 reconciliation and live program

A = author, G = independent reviewer. Every source ID refers to the frozen offline inventory. All outcomes are expectations until exercised. Each row specifies the reason for grouping by starting state, operation and distinct observable effect. Keep preserves a one-family finding. Merge joins equivalent observations, split preserves distinct branches of a broader source, conflict requires an explicit control. IDs repeated across rows must be checked for their indicated sub-outcomes. No source entry was discarded. Purely mechanical steps in related maps are prerequisites only.

## Batch 1

| Check | Origin | Source IDs | Decision | Scope and rationale |
| --- | --- | --- | --- | --- |
| P001 | A+G | A-001, A-002, A-003, G-004, G-008, G-059 | split | Server defaults, unset/root, installation vs service and restart boundaries. Observe non-admin availability only, never restart or change server. |
| P002 | A+G | A-004, G-001 | merge | Locale-specific entry with zero or one package selection. No generic package menu tests. |
| P003 | A+G | A-005, G-005, G-006 | merge | Compare initial locale in named and draft packages. |
| P004 | A+G | A-006, G-010, G-011 | split | Match per-package list values to Properties, including unset style vs pending warning. |
| P005 | A+G | A-007, A-008, G-057, G-058 | split | Writable vs restricted access, published/read-only. Record only available role boundaries, no publication or extra users. |
| P006 | A+G | A-009, G-013, G-028, G-059 | merge | Catalogue, current choice, list limits, rare scripts, invalid/blank input, clear, Linux labels and stored keys. |
| P007 | A+G | A-010, G-027 | conflict | Explicit Russian vs Unset vs invariant root. Determine whether each is actually offered and persisted. |
| P008 | A+G | A-011, A-012, G-039 | conflict | Existing explicit locale vs missing, unsupported or legacy metadata. Use strictly authorized fixtures only. |
| P009 | A+G | A-013, A-016, G-009 | merge | Use inspector reading as baseline only. Cross-reference PI-29, PI-38, SCNC-23/24 for common reading and copying. |
| P010 | A+G | A-014, A-015, G-003, G-029, G-056 | split | Locale availability for mixed selection and locks, then recovery. Reuse generic inspector coverage. |
| P011 | A+G | A-017, G-007 | split | Look for differences between ordinary nodes, modules and submodels at setup and execution. |
| P012 | A+G | A-018, A-019, G-002 | conflict | Test for any actual node-level locale editor/clear/inheritance control. If absent record checked surfaces and stop conditional edit cases. |
| P013 | A | A-020 | keep | Distinguish an actual locale binding from a display or formatting parameter. Cross-check text export in batch 3. |
| P014 | A | A-021 | keep | Reactivation and changed input compared with inactive siblings; stale vs recomputed outputs. |
| P015 | A+G | A-022, A-023, G-021 | conflict | New draft immediate switch vs first locale use. Separate inspection, setup, execution and two changes before first use. |
| P016 | A+G | A-024, G-005, G-006 | split | Named new vs draft at first save, first reopen and second change. |
| P017 | A+G | A-025, G-036 | merge | Cancel without applying in Properties, re-open to verify. |
| P018 | A+G | A-026, G-035 | merge | Decline locale warning, record default focus and effects distinct from form cancel. |
| P019 | A+G | A-027, G-013, G-023 | split | Accept warning, document offered branches and ordering relative to save prompts. |
| P020 | A+G | A-028, A-029, G-011, G-024, G-054 | split | Defer, inspect active vs configured vs fresh results on old/new nodes, leave page and return. Distinguish PI-99 baseline. |
| P021 | A | A-030 | keep | Independent packages R/E, reverse first-use order and defer only one. |
| P022 | A+G | A-031, G-032 | merge | Same choice, cancel third choice, accept third, then reopen. Check replacement of pending value. |
| P023 | A+G | A-032, G-025 | merge | Revert pending choice to still-active value, inspect markers and saved result. |
| P024 | A+G | A-033, G-023 | merge | Immediate reopen with no dependents and second load. Check against PI-100 gap. |
| P025 | A+G | A-034, G-024, G-038, G-054, G-059 | merge | Save vs Save All, refresh vs full close and reopen, compare active value and clearing of warnings. |
| P026 | A+G | A-035, A-036, G-037 | split | Yes, No and Cancel when closing dirty package. Compare retained changes and reopening from disk. |
| P027 | A+G | A-037, G-058 | split | Safe failed-save behavior, including contention only if permitted fixture. No second login. |
| P028 | A+G | A-038, G-041 | merge | Distinguish original and autosave on saved vs draft/read-only if already enabled. No policy changes or timed waits. |
| P029 | A+G | A-039, G-022, G-026 | merge | Change back after full load, verify repeat durability and execution. Compare concrete consumer effects in batch 3. |
| P030 | A+G | A-065, G-042 | merge | Save As, reopen and diverge one copy without changing the original. |

## Batch 2

| Check | Origin | Source IDs | Decision | Scope and rationale |
| --- | --- | --- | --- | --- |
| P031 | A+G | A-040, G-017 | merge | Order of closing source and direct dependent with a pending change. Extend SCNC-25 with real dependency. |
| P032 | A+G | A-041, G-030 | split | Multiple direct and indirect dependents, partial vs last closure. Keep unrelated control. |
| P033 | A | A-042 | keep | Switch only consuming package and reopen it while upstream source stays open. |
| P034 | A+G | A-043, G-055 | split | Missing, incompatible or inaccessible package reference, restore access and compare effective locale. |
| P035 | A+G | A-044, A-045, A-068, G-018 | merge | Shared reference first run, lock, stale data and recalculation after release or opening the base first. Do not equate pool size with cache state. |
| P036 | A+G | A-046, A-047, G-007, G-048 | split | Check component eligibility, scope and visibility for cross-locale inheritance only. Common derived creation is a prerequisite. |
| P037 | A+G | A-048, A-049, G-007, G-048 | conflict | Compare base, host, two derived instances and ordinary sibling. Test alleged disabled host selector separately from node inheritance. |
| P038 | A+G | A-050, G-030 | merge | Second-generation base vs direct sibling after upstream locale change and complete reload. |
| P039 | A+G | A-051, G-046 | split | Derived submodel, inherited inner node, local insertion and external sibling, before and after reload. |
| P040 | A+G | A-052, G-048 | split | Distinguish reference, execute and loop wrappers from the locale actually used by their target. |
| P041 | A+G | A-053, G-017, G-034 | merge | Change base through a third locale, partial then total closure and reversal. Compare existing, fresh and updated instances. |
| P042 | A+G | A-054, G-019 | split | Configuration update triggers only where effective locale or local format differs. Reuse SCNC-169. |
| P043 | A+G | A-055, G-019 | merge | Override a comparison or separator, change same and other base units, compare sibling and base after refresh. |
| P044 | A | A-056 | keep | Override date operand vs operator independently, preserving typed value and checking actual locale. |
| P045 | A+G | A-057, G-019 | merge | Update vs restore after locale-related edits, confirmation/cancel if offered, then verify inheritance after reopening. Reuse SCNC-170. |
| P046 | A | A-058 | keep | Manually match the base vs restore, change base again and compare inheritance. |
| P047 | A | A-059 | keep | Restore local formatting while base locale pending. Compare before and after full reload. |
| P048 | A+G | A-060, G-034, G-040 | merge | Save/reopen modified host with source present, change base again. Confirm persisted local settings and inherited locale separately. |
| P049 | A+G | A-061, A-063, G-043 | split | Ordinary clone, same and cross-package copy or move, unset vs explicit formats. Compare independence. |
| P050 | A+G | A-062, G-044 | merge | Derived clone/copy to own or other referencing host. Change or restore clone only and reopen. |
| P051 | A+G | A-064, G-047, G-055 | split | Move instance alone vs group, cancel or force if offered using disposable data only, repair missing reference. |
| P052 | A | A-066 | keep | Remove/reconnect consumer or link. Verify surviving values and replacement locale. |
| P053 | A+G | A-067, A-070, G-045 | split | Delete or cancel removal of base, component or inherited source connection. Test locale-specific recovery only. |
| P054 | A+G | A-069, A-071, G-046 | merge | Derived submodel deletion/insertion, repeated restore, regrouping and loop boundaries. Check actual retained base association and mixed-locale output. |
| P055 | G | G-047 | keep | Remove the package reference itself. Observe orphan vs guard and re-establish the link. |
| P056 | G | G-058 | keep | If an authorized encrypted fixture exists, inspect exposed derived locale independently of content visibility. |

## Batch 3

| Check | Origin | Source IDs | Decision | Scope and rationale |
| --- | --- | --- | --- | --- |
| P057 | A+G | A-072, G-049 | conflict | Browser vs package in Quick View, table/variable/tree precision, seconds and Boolean labels. Compare underlying typed values. |
| P058 | A+G | A-073, A-077, G-049, G-052 | conflict | Entry editor vs Condition and Calculator under mismatched locales. Check thresholds, expression grammar, cancellation and corrected inputs. |
| P059 | A+G | A-074, G-026, G-049, G-052 | split | Table/Cube and other available visualizers vs browser preview. Distinguish number, date, boolean, date-period and cluster rendering. |
| P060 | A+G | A-075, G-026, G-050, G-053 | merge | Numeric import both ways, comma/dot swap, empty vs null, magnitude and recovery. |
| P061 | A+G | A-076, G-026, G-050, G-053 | merge | Date/time import, swapped month/day vs rejected or null and recovery. |
| P062 | A+G | A-078, A-079, G-016, G-051 | conflict | Sorting locale source: fixed service vs R/E packages and derived base. Use discriminating strings, stable row identities and control. |
| P063 | A+G | A-080, A-081, G-016, G-020, G-051 | split | Binary vs locale, case flags Latin/Cyrillic, direction, tie breaker and reversal. |
| P064 | A+G | A-082, G-031 | merge | Empty/singleton vs buffered single-key and multi-key consistency. |
| P065 | A+G | A-083, G-040 | merge | Sort choice persistence, cancel and commit reversal after reopening. |
| P066 | A+G | A-084, G-016 | split | Table view ordering vs actual node output on identical input. |
| P067 | A+G | A-085, G-014 | merge | Vary package binary unique-string comparison independently of node option. Check impact on stored/trained consumers if available. |
| P068 | A+G | A-086, G-015, G-026, G-050, G-059 | merge | Default text export, actual bytes vs preview and reimport after locale change. Linux newline/encoding. |
| P069 | G | G-031 | keep | Empty dataset export with locale defaults, verify actual output. |
| P070 | A+G | A-087, G-015, G-050 | merge | Individual separator overrides, restore unspecified and verify inheritance. |
| P071 | A+G | A-088, G-015 | merge | Default vs explicit date/time patterns and precision across locales. |
| P072 | A+G | A-089, G-026 | merge | Boolean and null labels, unset vs explicit, empty vs literal. |
| P073 | A+G | A-090, G-050 | merge | Bound format settings vs package locale, valid, null, empty, unsupported and disconnected states. |
| P074 | A | A-091 | keep | Decimal mark colliding with delimiter, quoting vs data loss and matching reimport. |
| P075 | A+G | A-092, G-040 | merge | Cancel, accept, save and reopen explicit overrides on one copy; compare default after package locale changes. |
| P076 | A+G | A-093, G-039, G-059 | split | Legacy automatic code page vs explicit and current Linux export defaults. No manufacturing legacy files. |
| P077 | A+G | A-094, G-052 | split | Spreadsheet, SQL and warehouse effects only for supplied synthetic prerequisites. No external connections or real data. |
| P078 | A+G | A-095, G-012, G-052 | conflict | Actual JavaScript getLocale vs inspector, ordinary and derived, editor availability vs runtime. Compare with no explicit locale call. |
| P079 | A+G | A-096, G-012, G-033, G-056 | split | Exact tag, repeated reads, unset and extra arguments; distinguish returned tag from OS setting. |
| P080 | A+G | A-097, G-022, G-033 | merge | Stale vs fresh runtime query before and after deferred reload and reversal. |
| P081 | A+G | A-098, G-052 | conflict | Explicit Intl formatting, dates and collation vs language runtime defaults. |
| P082 | A+G | A-099, G-012, G-033, G-052 | merge | Flat vs tree Calculator and initialization with changed input. Separate JS from standard expressions. |
| P083 | A+G | A-100, G-012, G-033, G-052, G-059 | split | Only permitted existing Python modes, locale retrieval, optional ICU formatting and process restart behavior. No setup. |
| P084 | A+G | A-101, G-056 | merge | Missing callback or unavailable function vs empty value, recovery if existing safe fixture permits. |
