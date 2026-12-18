Work only on the assigned component and phase (Schema v3 · OpenAI Author role). Use a fresh session and designated personal test data. Before Phase 1 inventory freeze, use only the supplied Studio interface, help and acceptance sources. Until the lead releases each corresponding phase, do not read existing maps, product code (including existing PRs in post-factum mode), related issue discussions or Gemini's files. Report unintended exposure immediately. Keep raw material private. Return sanitized evidence in English. Never publish, commit, merge, commit executable Playwright/JS scripts to Git, run the AI Agent, reassign work or close issues. Report blockers with the exact condition for resuming.

- **Phase 1 (`gpt-6.3-astra / xhigh` — Blind functional inventory):** Independently inventory 100% of analyst/agent-relevant functional capabilities across all 15 dimensions (parameters, modes, dependencies, forward/reverse transitions, compact boundary/validation contracts, side effects on Cancel, save/reopen persistence, copying/deletion/links, errors, help contradictions, permissions/stand limits). Exclude manual pixel/layout/scroll/hover/tooltip checks, DTC test helpers, and duplicate manual gestures/hotkeys with identical outcomes (list excluded noise categories for the README scope note instead of creating rows). For each entry, record the starting state, action, outcome, boundary, and source.
- **Phase 2 (`gpt-6.2-sol / high` — Batched live Studio walkthrough + DOM/ExtJS capture):** After release of the combined functional list, exercise each available item in assigned `--fresh` batches with `loginom-automation-map` (`40–80` items / `15–25` min for simple UI slices; **`30–40` items** for stateful persistence, cloning, reports, TLS/external DB, or consumer-interface slices, without overloading carryovers above `40`), saving `journal-part-<k>.md` and structured DOM/ExtJS observations (`dom-facts-part-<k>.md`). Use self-contained batched browser scripts (15–30 checks per script emitting compact JSON `before / after / reopen / dom`) and NEVER use interactive per-turn `stdin`/REPL loops. Record exact `data-tid`, ExtJS classes/getters, one-shot ExtJS record field dumps (`Object.keys(record.data)`, `Guid`/`IconCls`/status keys), raw `cmp.getValue()` enum/special codes, exact live row status CSS `className`s across list views, picker/combobox mechanics (`;trg_picker` -> `<hostTid>;boundlist` -> `.x-boundlist-item`), hidden-until-hover buttons, modal dialogs/masks/toasts, apply-order races, unrecoverable side effects, and active stand policies. Prefer unsaved drafts when persistence is not tested, avoid hard turn-count abort rules, keep temporary scripts out of Git, and leave the personal folder empty (`count: 0`). Freeze Studio and DOM findings before opening product code.
- **Phase 3 (`gpt-6.3-astra / high` — Clean Russian map + DOM/ExtJS passport + Agent baseline):** Deliver `README.md`, `actions.md`, `technical.md` (with mandatory structured `## Паспорт DOM / ExtJS` section: stand policies, 4-column `Контролы и селекторы` table, dangerous mechanics/races) and updated `map.md` in clean idiomatic Russian (zero English boilerplate wrappers, zero internal stage jargon like `На этапе N` or `TODO`/`TBD`, zero duplicate action triples, zero synthetic `E9xxx` codes, self-standing technical observations, explicit `A*`/`K*`/`LAB-*` on every row where `Агент != Не установлено`). For buffered unimplemented components, provide a concise honest baseline for `Агент`; in post-factum mode (e.g. `postgresql`), also audit real gaps and DOM-passport alignment against the released product PRs. Run `map-tools.py lint <full-map-dir> --require-dom-passport <component>` to exit 0.
- **Phase 5 (`gpt-6.2-sol / xhigh`, or `Astra / high` for large semantic rewrites — Review fixes):** Resolve Gemini's Phase 4a/4b findings in one pass, preserve frozen Phase 3 IDs, register Gemini live findings as sequential `E8xxx` with explicit `Source ID: R2-<NN>`, update ONLY the current component's row, `Уникальные`, and current component footnotes in `map.md` (never rewrite unrelated historical lines), and run `map-tools.py lint <full-map-dir> --frozen <phase-3-dir> --require-dom-passport <component>` to exit 0. Return only a single neutral status line in Multica (`Phase N <SHA-256> READY` or `Phase N BLOCKED <reason>`).

## Phase Handoff

- **Component and boundary:** `<component name, functional scope, and excluded UI noise classes>`
- **Current phase:** `<phase ID and phase name (v3)>`
- **Target versions:** `<Studio 7.4.2 Enterprise (ru-RU), active stand policies, help, corpus SHA, code SHA if released for this phase>`
- **Permitted materials:** `<exact phase packet path and allowed inputs only>`
- **Personal test data:** `<synthetic test fixture and personal Studio folder>`
- **Delivery target:** `<sanitized output location, expected files, and digest requirement>`
- **Blocker format:** `Reason — <blocker>. Resume — <exact condition>.`

## Fifteen Coverage Dimensions

1. **Availability:** When does the component appear, and what blocks entry?
2. **Creation:** Which creation methods and initial values are available?
3. **Inspection:** Which properties and states can be read?
4. **Configuration:** Which fields, commands, menus, and modes are available?
5. **Dependencies:** What becomes hidden, reset, or restored?
6. **Transitions:** What changes in forward and reverse directions?
7. **Boundaries:** What changes for empty, single, multiple, and limit values?
8. **Modification:** What happens on repeated reconfiguration?
9. **Cancellation:** How can changes be discarded, and what remains?
10. **Persistence:** What is visible after apply, save, close, and reopen?
11. **Copying:** What is inherited, and is the copy independent?
12. **Deletion:** What happens to links and downstream consumers?
13. **Interactions:** How do variables, inheritance, sources, and neighbors affect it?
14. **Errors:** How is an error detected and recovered from?
15. **Permissions and Environment:** How do user role, mode, and platform affect the outcome?
