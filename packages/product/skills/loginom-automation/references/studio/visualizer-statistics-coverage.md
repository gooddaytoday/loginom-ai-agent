# Statistics coverage in Studio 7.4.2

This is the command mapping for STAT-01–171. Code and local fixtures cover the
drivers. The component evidence and live acceptance belong to the Studio
test cases. The commands require a prepared writable package.

| STAT | Command evidence and limits |
| --- | --- |
| 01–04 | `cards_list`, `card_add`, Statistics `read` with exact node, port and GUID. Existing `dock_scenario_preview` covers Quick Preview. Drag-and-drop creation uses the same outcome as the add button. |
| 05–07 | Variable and tree refusals before entry. The component port is excluded by the input contract. Native incompatibility dialogs for these rejected paths are outside the command. |
| 08–09 | Inspect or add the card in the gallery. Entering a non-active source can execute it, so matrix entry requires an active output. Use explicit `dock_scenario_execution` where authorized. |
| 10–12 | `cards_list`, exact-GUID `read` and return. Clipboard availability from the list, report navigation from `report_show`. Existing `dock_visualizer_card` and `dock_visualizer_chart_cube` cover the neighboring kinds. The gallery context menu is only partially observed. |
| 13–19 | `read`, `orient` and `histogram` selected field. Matrix axes, captions and row count are read from Studio. Position is the model's selection. |
| 20–21 | Field selector and calculation availability. Last-field protection in the header menu and all six context-menu entries remain live QA. |
| 22–35 | `configure` for fields and all 17 indicator ordinals. Native search, scoped bulk or per-key changes, apply/cancel and reopen. Check both orientations with `orient`. STAT-35 can leave the restored minimum hidden in columns. |
| 36–37 | `read` with `include_graphs` for histogram arrays, plot readiness and indicator values. Inspect native tooltips for point-level text and the observed whisker limit. |
| 38–61 | `read` all 17 slots after selector changes, and `histogram` for distributions. Keep Studio status, native value, formatting and role of string length distinct. |
| 62–65 | `read` across explicit source changes using existing node tools. Compare type, kind, status and per-field conversion warnings. |
| 66–77 | `read`, `configure` and `histogram` with fixtures of the stated size and value type. Use the source preview to investigate rounding already present at the port. |
| 78 | Requires a sparse or streaming input with more than 2,147,483,647 cells. The documented materialized generator could not produce this case. |
| 79–85 | `read`, independent `calculate` groups, and explicit source execution to refresh results. Use the existing scenario execution commands to observe the process tree where available. |
| 86–88 | In-card `calculate` with `cancel: true`, and repeat if still available. Console cancellation uses the existing scenario process tools and must address the exact owned process. |
| 89 | A controlled statistics service failure is required. A failed source is a different case. |
| 90 | Continue both bounded cursors. The matrix uses local count evidence if total is zero and the histogram reads only the cached requested range. |
| 91 | A controlled late page failure is required for Studio QA. Incomplete page evidence refuses in the driver. |
| 92–106 | `histogram` with exact field, show/hide, offset and four sort keys. Read native IsNull, Mark, CountOf and Percentage. After field exclusion or empty selection, stale rows are withheld. |
| 107–109 | `percentage` for column visibility. Hidden rounding and precision controls stay inaccessible. |
| 110–118 | `histogram.settings` for lower, upper, intervals, automatic mode, include_null and cancellation. Invalid reversed bounds are discarded. Fractional or out-of-range interval counts are refused by the command. Compare actual bins and miniature arrays after applying. |
| 119–124 | `card_rename`, cancel and `card_clone`; verify both identities and compare selectors, data and links. Blank names are refused before editing. |
| 125–129 | `dock_scenario_clone_node` plus card inventory. Delete or cancel, with explicit node scope for STAT-127. |
| 130–136 | `cards_list`, `card_copy`, `card_cut`, `card_paste` with explicit destination. Validate new cards on the requested port, then compare their selectors and data. The keyboard's first-port default is a native QA case. |
| 137–140 | Check same-node cut refusal after the actual Studio message. Cross-node buffer loss is refused once the owned buffer no longer matches. Variable, tree and component paste routes are outside the mutation contract. |
| 141 | DataTree was hidden in the catalog. Provide ready-made Statistics and tree cards with a table-only destination. |
| 142–143 | Read new-session clipboard availability and re-enter by ID to compare state in the open package. |
| 144–148 | QA owns save, close, reopen and discard on disposable copies. Use the new reads to compare observed state. |
| 149–156 | Existing submodel, source and scenario execution tools plus card inventories, selectors and matrix reads. Inactive matrix entry is refused to prevent an implicit rerun. |
| 157–160 | `report_add` at root or one top-level group, creation cancellation and duplicate handling, and `report_show` by source GUID. |
| 161–162 | Report view entry and mutation require evidence binding its StatView to the selected report and original card. Direct report editing is outside the current command. |
| 163–166 | `report_reload` with explicit source-rerun authorization, `report_delete` or cancel, `card_delete` with explicit cascade permission, and `card_rename` plus report inventory. |
| 167–169 | Designer + Viewer + AllowPublish is documented. Separate Viewer and read-only package sessions remain unavailable for live verification. |
| 170–171 | Studio offers no export in this Statistics surface. The package-close failure with a pending copy belongs to disposable QA. |
