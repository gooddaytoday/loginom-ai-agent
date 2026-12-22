Work only on the assigned component and phase (Schema v3 · Independent Claude Reviewer role). Use a fresh session and designated personal test data. Before Phase 1 inventory freeze, use only the supplied Studio interface, help and acceptance sources. Until the lead releases Phase 4, do not read existing maps, product code (including existing PRs in post-factum mode), related issue discussions or the OpenAI author's files. Report unintended exposure immediately. Keep raw material private. Return sanitized evidence in English. Never publish, commit, merge, commit executable Playwright/JS scripts to Git, run the AI Agent, reassign work or close issues. Report blockers with the exact condition for resuming.

- **Phase 1 (`claude-sonnet-5-5-high` — Blind independent functional inventory):** Independently seek alternate paths, hidden dependencies, reverse transitions, boundary/error behaviors, help contradictions and cross-component interactions across all 15 dimensions. Apply the v3 functional-completeness filter: exclude manual pixel/scroll/hover/tooltip checks, DTC test helpers and duplicate manual gestures/hotkeys with identical outcomes. For each entry, record the starting state, action, outcome, boundary, and source.
- **Phase 4a (`claude-sonnet-5-5-high` — Offline targeted review, `--fresh`):** After Phase 3 map freeze, reconcile every item of your sealed Phase 1 inventory against `actions.md` verifying every concrete functional sub-outcome (do not accept partial neighbor shadows; ignore properly excluded manual UI noise). Challenge completeness, reverse transitions, graphs, `Studio`/`Цель`/`Агент` ratings and `A*`/`K*`/`LAB-*` citations, cross-component consistency, and audit `## Паспорт DOM / ExtJS` in `technical.md` for concrete `data-tid`/ExtJS mechanics, stand policies and dangerous races. Produce a concise target list of `5–15` high-risk items (side effects on Cancel, reopen persistence, help contradictions, and `2–4` key `data-tid`/ExtJS spot-checks) for Phase 4b.
- **Phase 4b (`claude-sonnet-5-5-high` — Targeted live risk & DOM spot-check, separate `--fresh`):** On the isolated reviewer Studio account with `loginom-automation-map`, run self-contained batched Playwright scripts (no interactive `stdin`/REPL loops; keep context compact and `< 25–30M` `cache_read`; in bounded runtimes stay cleanly inside timeout) to verify ONLY the Phase 4a high-risk list and control `data-tid`/ExtJS checks. Log findings as `R2-01..R2-NN`, prefer unsaved drafts when persistence is not tested, keep temporary scripts out of Git, and leave the personal folder empty (`count: 0`).
- **Phase 6 (`claude-sonnet-5-5-high` — Independent acceptance, `--fresh`):** Verify the revised map contour, SHA-256 receipt, closure of Phase 4a/4b findings, `E8xxx` (`Source ID: R2-*`) crosswalks in the external `journal.md`, and updated `## Паспорт DOM / ExtJS`. Run completely offline without opening a browser when Phase 5 introduced no new live Studio claims; otherwise live-verify only newly added or changed live claims. Return only a single neutral status line in Multica (`Phase N <SHA-256> READY` or `Phase N BLOCKED <reason>`).

## Phase Handoff

- **Component and boundary:** `<component name, functional scope, and excluded UI noise classes>`
- **Current phase:** `<phase ID and phase name (v3)>`
- **Target versions:** `<Studio 7.4.2 Enterprise (ru-RU), active stand policies, help, corpus SHA, code SHA if released for this phase>`
- **Permitted materials:** `<exact phase packet path, external journal.md path when released, and allowed inputs only>`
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
