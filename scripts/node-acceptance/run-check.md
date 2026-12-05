`rest-query-variables` uses LAB-820 `variables/acceptance/task-rest-variables.md`
without input files. The frozen initial/updated tables are checked separately
against both downloaded CSVs. W1 snapshots prove integer limit/skip, stable
source IDs and unchanged query bindings on the same REST. Cold uses the updated
expectation and actual downloaded CSV. Oracle, fixture and expected stay private.
`read_existing_output` reexecutes without configuring the REST node; its internal
`schemas` are allowed only when every requested port exactly matches the output
of the earlier successful, clean, completed source operation on the same REST.
Connection/query/mapping edits remain `REST_QUERY_RECONFIGURED`.
The current read contract's explicit `execution_policy:"execute"` is accepted
only with `finish:"execute"`; it does not authorize configuration changes.
The query-path audit accepts both integer → string conversion through a Calculator
and direct integer columns from `variables.to_table` bound to `query_parameters`;
the REST handler performs URL encoding for the direct path. Integer source types,
both value updates, stable identities/bindings and the second echo remain required.

`rest-content-types` uses the reduced C5 `task-content-types.md`, only
`content-types.csv` and `acceptance/modes/content-types/expected.json`.
Two raw UTF-8 POST bodies (text/plain, application/xml) must produce two typed
rows with echoed content type, unchanged body and actual HTTP status. The two
GET response-MIME branches were removed to reserve at least 25% of the unchanged
1800s model limit under the observed slower-REST timing; this case no longer
claims live coverage of response MIME text/plain or */*.
Stock CSV, Save, cold reexecution without reconfiguration and cleanup apply.
Only task and CSV reach the model; expected/oracle remain private.


`rest-error-descriptions` uses the unchanged C10 `task-error-descriptions.md`,
only `response.json` and frozen `acceptance/modes/error-descriptions/expected.json`.
The native REST output 1 must contain exactly RequestID/ErrorCode/HttpStatusCode
in that order, all integer, without ErrorDesc. Stock full typed reads, CSV, Save,
cold execution of the saved node without reconfiguration and cleanup apply.
Only task and response file reach the model; oracle/expected remain private.

`rest-query-variables` is deferred and is not registered. Its LAB-820 kit remains
in `docs/node-development/variables/acceptance/` for a later cycle (LAB-1539).

`rest-simulation` uses the approved C8 `task-simulation.md`, only `response.json`
and frozen `acceptance/modes/simulation/expected.json`. The native file simulation
returns one typed message/amount/ok row without a table input. Full output, CSV,
Save, cold execution of the saved REST without recreation and cleanup use stock
checks. Only task and response file reach the model; expected/oracle stay private.

`rest-variables` uses the approved REST C4 `task-variables.md`, requests.csv and
unchanged `acceptance/modes/variables/expected.json`. Cycle first → second must
update the response on the same REST without reconfiguration. Full typed output,
CSV, Save, cold reexecution and cleanup use stock checks. Only task and CSV reach
the model; oracle/expected stay private.

`text-file-info` uses the unchanged text-import `task-file-info.md` and original
January/February inputs next to the saved package. Both complete typed tables
and CSVs use frozen `expected-absolute-path.json` then `expected-relative-path.json`;
SOURCE_DIR is bound by the existing harness. The same Import changes absolute
to relative paths while retaining FileTime (datetime, non-NULL, comparison present).
Stock Save, cold execution without configuration and cleanup apply.

`excel-import-auto-none`, `excel-import-auto-new`, `excel-import-auto-columns`
and `excel-import-auto-types` use the unchanged C8 capability tasks and original
schema-ab/abd/bc or types-a/b XLSX fixtures. `auto-schema/oracle.py` registers
the unchanged `cases` from the independent capability expected container and
checks source hashes. Only tasks and original books reach the model. The main
audit requires two complete typed executions on one Excel GUID and a path-only
native policy patch, without manual column replacement. Stock CSV, Save and
cold output checks apply; cold additionally reads the saved native policy,
source, Data sheet and header settings through an owned wizard and cancels it
without applying settings. Each attempt requires confirmed package close/logout.
Only the business task and source paths reach the model.

`text-parallel` uses the unchanged text-import `task-parallel.md`, original
January/February filenames and frozen `extended/expected-parallel.json` for
BOTH `sequential.csv` and `parallel.csv`. Complete typed reads, row multisets,
NULLs, duplicates and field order are checked before each export. Observed
sequential → parallel/two threads must keep the same Import GUID and source.
Stock Save, cold execution without configuration and cleanup apply. Only task
and input paths reach the model; oracle/expected remain private.

`text-auto-label` uses the unchanged text-import `task-auto-label.md`,
`typed.csv` and `typed-update.csv` with their original server basenames.
The frozen `expected-auto-label.json` and `expected-custom-label.json` check
both full typed exports. Observed title modes, both automatic basenames and
custom-caption preservation through both source switches require the SAME
Import GUID. Final Save, cold execution without configuration and cleanup use
stock checks. Only task and input paths reach the model.

`text-variant` uses the approved text-import `task-variant.md` and only
`fixtures/extended/variant.csv`. The unchanged stage-0 `expected-variant.json`
checks integer/string/real/NULL native cell types before `variant-on.csv`;
`expected-variant-off.json` checks the same Import after disabling Variant and
redetecting types, then `variant-off.csv`. Both full typed reads, retained node
identity and observed checkbox values are required. Final Save, cold execution
without configuration and cleanup use stock checks. Oracle/expected stay private.

`factor-rotation` uses the approved factor-analysis `modes/task-rotation.md`
and only `fixtures/rotation.csv`. The intermediate full typed Varimax round
is checked by `factor-initial-signs`; the final Quartimax round must belong
to the same node with unchanged X/Y/Z features and two trained factors.
The independent Kaiser oracle checks both ports, exact field order and Factor3
(NULL scores, zero loadings). Stock final CSV, Save, cold and cleanup apply.
Oracle and expected values never reach the model.

`duplicates-typed`, `duplicates-empty`, `duplicates-singleton` use the approved
`duplicates/acceptance/task-{typed-keys,empty,singleton}.md`, one corresponding
`fixtures/typed-*.csv` and unchanged `acceptance/modes/expected*.json`.
Only task and CSV reach the model. Stock exact typed matching checks Boolean,
real precision, civil datetime, NULL versus empty string, all original fields
and four marker columns; CSV, Save, cold execution and cleanup are required.

`corr-ranks` uses the approved `research-corranalysis/acceptance/modes/task-ranks.md`
and ranks.csv only. The stage-0 oracle stays outside the model workspace. Full
production checkpoints verify Spearman followed by Kendall tau-b on the same
node, tied values, exact native types/field order and abs=1e-8/rel=1e-10.
Stock final CSV, Save, cold reexecution, graph and cleanup checks apply.

`text-mask` uses the approved `text-import/acceptance/task-multi-file.md` and
the original January/February/returns files in a unique owned subdirectory.
After the initial CSV and Save, verified delivery adds only
`fixtures/multi-file/variants/sales_2026-03.csv` to that directory. A continuation
executes the saved mask on the same Import. Both complete typed tables and CSVs
are checked against unchanged `expected-mask.json` (five rows) and
`expected-mask-new-month.json` (six rows). Settings/identity, final Save, cold
without configuration and cleanup are required; missing delivery is NOT_RUN
for the new-month stage. The delivered input is never counted as an export.
Only tasks and source paths reach the model; oracle/expected stay private.

`text-multi-file-list` uses `text-import/acceptance/task-multi-file-list.md`,
only the three original `fixtures/multi-file/*.csv` inputs and the independent
`extended/expected-list.json` from `oracle-multi-file.py`. One native Import
appends February then January, excludes returns, retains duplicates and adds
the native FileName field. Full typed output, exact field order, CSV, Save,
cold reexecution without configuration and cleanup use the stock checks.
Only task and CSV inputs reach the model.
The existing fixture uploader seeds exact original basenames with reject/equal-byte
verification. The model receives their server paths and obtains fresh storage
references. Inline and small local admission otherwise prefix physical filenames.

`text-folder-masks` uses `scenarios/text-folder-masks/task.md` (the owner's
request without file names) and seeds its `data/` into six new folders under a
new parent `<run> Silent Talk` (a space in the path): transactions 3 CSV plus
README.txt, customers and beneficiaries 2 CSV, accounts, devices and
risk_reference 1 CSV. The main run requires one Import per folder: the native
`<folder>/*.csv` mask for 2+ CSV, the exact path for one, full typed port reads
against the frozen `expected.json` (`oracle.py --check`), and Save. No CSV is
exported; cold reexecutes the saved package without configuration and matches
all six labelled outputs. Only task and folder paths reach the model.

`tree-dates` uses the approved `trees-jsontotree/acceptance/typed/task-dates.md`
and unchanged `fixtures/typed/documents.csv` (all three input columns are strings).
Only task and CSV reach the model. `expected-dates.json` is the separate stock
projection of `expected.json → cases.dates`, checked by the same independent oracle.
Full ordered schema/instances, DateTime civil `YYYY-MM-DDTHH:MM:SS.mmm`,
`precision:millisecond`, `representation:local_datetime` and typed NULL are required.
Native default format is `YYYY-MM-DDThh:mm:ss`; winter and summer values must
retain their civil time. Tree-only Save, a fresh cold profile executing without
configuration, the same full typed matcher and cleanup apply; no CSV export.

`tree-null-leaves`, `tree-nested-records`, `tree-empty-containers` use the approved
`trees-jsontotree/acceptance/task-{null-leaves,nested-records,empty-containers}.md`
and only `fixtures/nested-records/documents.csv`. Their `tree_only` mode checks
the unchanged `cases.{null,nested,empty}.proposed_tree_output` directly, including
full schema, field and instance order, native types and NULL distinct from empty
string, false and zero. A production tree read, Save, cold reexecution without
settings changes and cleanup are required. No export/CSV is requested or passed
to cold; `outputs:[]` requires nonempty `tree_outputs`. Only task and CSV reach
the model; oracle and expected remain private.

`tree-variant` uses unchanged `typed/task-variant.md` and only
`fixtures/typed/documents.csv`. Its private `expected-variant.json` projects
`cases.variant.tree_outputs`, checked by `oracle.py --check`. Full ordered schema
and instances must retain DataType 6 and exact native subtypes integer/string/
boolean/NULL/real/Int64 (`9007199254740993`), compared by `cell_type` and `value`.
Tree-only Save, fresh cold execution without configuration and cleanup apply;
no CSV export. Only the business task and original CSV reach the model.

`table-tree-dates-variant` uses the unchanged DataToTree `modes/task-dates-variant.md`,
rows.csv and input.json. Stock source-package delivery creates a new own package
with only TypedInput → TypedSource: explicit DateTime/Integer/Boolean/String
columns followed by native Collapse (ignore NULLs; keep false and empty string).
The verified seed lab1685-types.csv retains its original basename; the source
package reads it relative to its own folder. The model opens this prepared package
and verifies its source before conversion. The private expected-dates-variant.json
projects the frozen proposal using the existing DateTime/Variant `check_tree`
forms and label_any. Full ordered tree, exact civil milliseconds and native
subtypes/Int64, Save, fresh cold execution without configuration and cleanup are
required. Tree-only mode requests no CSV; oracle/expected stay private.

`tree-scalar-arrays` uses the unchanged `typed/task-scalar-arrays.md` and
`fixtures/typed/documents.csv`. Its private `expected-scalar-arrays.json`
projects `cases.scalar_arrays.tree_outputs` from the approved oracle. Schema
types `string_array`/`real_array`, ordered values, parent row ranges and both
empty arrays in the second record are checked directly. Full tree read, Save,
cold reexecution without configuration and cleanup are required; no CSV export.
Only the business task and original CSV reach the model.

Run live acceptance without repeatedly reading live logs:

`group-mode-tie` and `group-empty` use grouping `acceptance/types/task-mode-tie.md`
and `task-empty.md`, respectively, with only `fixtures/types/mode-tie.csv` or
`empty.csv`. Separate `expected-mode-tie.json` and `expected-empty.json` preserve
unchanged `cases.mode_tie.stages` and `cases.empty.stages` from LAB-1558.
Native observations LAB-1581 Q2/Q7 confirm integer/string mode ties select the
smallest value and header-only input produces zero rows with the complete
string/integer/real/datetime/boolean schema. Stock full typed matching, exact
field order, CSV (header only for empty), Save, cold Execute without configuration
and cleanup apply. Only task and CSV reach the model; oracle/expected stay private.

`group-variant` uses grouping `acceptance/types/task-variant.md` and only
`fixtures/types/variant.csv`. The separate `expected-variant.json` preserves
unchanged `cases.variant.stages` from LAB-1558. A native Collapse produces Values
in IntValue/RealValue/TextValue order, retaining NULL; Grouping checks integer
count/null_count and Variant first/last with exact `cell_type`/`value`, including
edge NULLs. Full typed reads, exact field order, CSV, Save, cold Execute without
configuration and cleanup use stock checks. Only task and CSV reach the model;
oracle and expected stay private.

`group-date` uses grouping `acceptance/types/task-date.md` and only
`fixtures/types/types.csv`. `expected-date.json` preserves unchanged
`cases.date.stages` from LAB-1558: DateTime min/max/last (including final NULL),
integer null_count, full typed rows and exact field order with `ordered:false`.
The independent oracle stays private. CSV, Save, cold Execute without
configuration and cleanup use stock checks; only task and CSV reach the model.

`group-boolean` uses grouping `acceptance/types/task-boolean.md` and only
`fixtures/types/types.csv`. `expected-boolean.json` preserves the unchanged
`cases.boolean.stages` from LAB-1558. Native Boolean min/max/mode and integer
unique/null counts, tie → False and all-NULL mode → False are checked as full
typed rows with exact field order and `ordered:false`. The independent oracle
stays private. CSV, Save, cold execution without configuration and cleanup use
stock checks; only the business task and CSV reach the model.

`group-real` uses grouping `acceptance/types/task-real.md` and only
`fixtures/types/types.csv`. `expected-real.json` contains the unchanged
`cases.real.stages` from the LAB-1558 proposal; its independent `oracle.py
--check` stays outside the model workspace. Native Real median/mode/stddev,
all-NULL and the mode tie are checked as complete typed rows with exact field
order, `ordered:false` and the existing stddev tolerance. CSV, Save, reopening
the existing node, cold execution without configuration and cleanup use stock
checks. Only the business task and CSV reach the model.

`read-no-rerun[-1..3]` and `read-wait-running[-1..3]` are the owner-approved
`run-check-two-turn` mode (LAB-1720, 2026-11-16). Owner review permits the known post-turn-two
`closed_ack=false` / `LOGINOM_RUNTIME_TIMEOUT` signature only when the runtime
exits 0, both turns complete, package cleanup succeeds, logout is confirmed and
no unsaved changes are discarded. It is recorded in `shutdown-signature.json`;
other shutdown failures remain failures. Only these cases use one
interactive CLI process for both prompts, one chat, and one runtime. The package
stays open between prompts. The transcript database is read without modification;
its actual tool parts feed the stock CSV/Save/cold/cleanup checks. No oracle or
expected file reaches the model. Ordinary scenarios keep `run --format json`.
`turns.jsonl` records diagnostic TUI timestamps, the same CLI PID and session.
The verified SQLite user messages in `turn-model-proof.json` supply `time.created`
(Unix milliseconds) for the start of both turns. The original Execute must start
in the first turn. Acceptance requires both message timestamps in that chat.
`read-turn-proof.json` names the execution_id and exact journal lines. A second
turn must contain a separate successful current-output read, with no new Execute
request for that node. The native receipt of that Read must match all three typed
rows on port 0 against the frozen expectation. The no-rerun case requires one
completed first-turn Execute for that node and retains its execution_id.
The single CLI CSV download must come from that Read node's port 0 after the
verified Read and before the second final reply. `read-turn-proof.json` records
the native download receipt and its verified bytes. After Save, the stock cold
check independently reads the native port from the reopened LGP.
The wait case must observe native pending progress for the requested node's owned
child in the original root and group, between acceptance of the second user
message and the original Execute's successful checkpoint. The verifier bounds
the capture with a prior durable acknowledgement from the same original wait.
It accepts a prior sample in the same internal step with lower sample and attempt
indices, or the timeout of the immediately preceding wait step. The predecessor
must be recorded strictly after the second message's `time.created`. The native
cycle awaits that acknowledgement before it starts a later capture. A timeout
can carry the last deduplicated sample of its own step if its indices advance
beyond the acknowledged sample of that step. The accepted sample must be recorded
before the original Execute's successful checkpoint.
It then reads that completed execution. After the first model reply, the second prompt is held until a fresh
native process record proves the requested node is running; merely starting an
asynchronous configuration job is insufficient. That native execution_id is also
recorded on the turn boundary. Both use independent integer-row oracles and stock cold execution.
The no-rerun case filters a six-row CSV; its physical input name includes run and
attempt names to avoid collisions with previous uploads (#1157). The wait case
uses a zero-input native JavaScript node computing three rows after 90 seconds,
so the execution window is reproducible without a large-file upload or simulated
process state. It neither intercepts nor modifies Loginom internals.

### Studio 7.5 two-turn acceptance

Use the independent pair admitted in LAB-3771. Record the exact clean checkout
and artifact source SHA, entry point/version, measured Studio `bg.app.Version`,
case ID and UTC run interval. Run each case in a fresh chat with its own package
and output paths. The four IDs in the frozen coverage matrix require live results.

| Case | CLI ID | Desktop ID |
|---|---|---|
| `read-no-rerun` | `NODE-read-retained-cli` | `NODE-read-retained-desktop` |
| `read-wait-running` | `NODE-read-wait-cli` | `NODE-read-wait-desktop` |

**CLI.** From the clean checkout of the candidate SHA, with `PAIR` and
`RUN_CHECK_AUTH` supplied by the approved CLI pair, and `MODELS_JSON` pointing
to the operator-verified public model catalog:

```sh
export RUN_CHECK_MODEL=openai/gpt-6.1-terra RUN_CHECK_VARIANT=high
export RUN_CHECK_AUTH LOGINOM_AI_AGENT_MODELS_PATH="$MODELS_JSON"
result=$(python3 -B scripts/node-acceptance/run-check.py start \
  --head "$(git rev-parse HEAD)" --scenarios read-no-rerun,read-wait-running \
  --pair "$PAIR" --cold) &&
  python3 -B scripts/node-acceptance/run-check.py wait "$result" --timeout 5400
```

For a fresh profile use the catalog identified in the LAB-3794 operator receipt
(SHA-256 `b7e55ec646b5ca6ec1672683fe4acfaa47d7d36b7115c09e0a77e12ccb2b1e27`
for that snapshot, with `openai.models.gpt-6.1-terra.reasoning=true`).
Record the provenance and hash of the catalog actually used. The interactive CLI
reads the explicit level from the existing per-model TUI state. Keep
`turn-model-proof.json` with `turns.jsonl` and `read-turn-proof.json` from each
case stage. The first file ties both user messages and every assistant record,
including intermediate tool-call replies, to their parent turn and session.
Both verifiers use the last assistant message's own parts to confirm completion.
A local tool call requiring continuation keeps the turn open even when its
message has `finish=stop`. Each assistant message must follow its own user
message in the recorded order and complete by the final reply of its own turn.
Use its accepted message timestamps with the journal lines for the original
Execute and the independent second-turn Read. The Read must cite the original
Execute's operation ID and retain its execution ID.

**Desktop.** In the installed GUI from the same candidate SHA, open a new chat,
select the OpenAI model ID `gpt-6.1-terra`, and choose **High** in the prompt's
model variant control. From `scenarios/<case>/` send `task.md` followed by
`task-second.md` in that chat. Bind the existing placeholders to the owned
package and source paths and use an owned export destination for `result.csv`.
Use the original six-row `data/rows.csv` for the filter case. Keep the package
open between turns. For the filter, send the second prompt after the first
reply and a successful Execute. For the wait case, send it after the first
reply reports the launched `operation_id`. Have the second prompt ready before
sending the first, so it can be submitted within the 90-second execution window.
The second prompt asks the agent to wait on that original job and then read it.
The runtime samples the worker again in its next native wait window. In the
active attempt under `<userData>/loginom/runtime`, capture a fresh
`node_observation_sample` for `new node execution completed` or a deduplicated
sample carried by `node_observation_timeout` with that exact `operation_id`.
The Desktop verifier uses the same predecessor rule as the CLI
against the second exported user message's `time.created`. Keep the predecessor,
the pending sample and the successful checkpoint. Confirm the same document,
workflow, node and native root/group/child in the journal. If the journal lacks
an acknowledgement that bounds the start of the capture, the wait remains open.

After both replies, use **Export session** (`/export`) in the chat to save
its JSON privately. In the same chat, **Collect diagnostics…** can capture the
session-scoped diagnostic archive. For verification, use the original private
journal and its adjacent `session.json`. Desktop names the chat directory
`runtime/generations/<generation>/chats/<sha256(chat-id)>/attempts/<attempt>`.
Use the active attempt for the exported chat directly in the admitted profile.
The GUI variant label is useful
for documenting the selection. Verify the actual model and turn ownership from
the exported session:

```sh
python3 -B - "$DESKTOP_EXPORT" <<'PY'
import json
from pathlib import Path
import runpy
import sys

checks = runpy.run_path("scripts/node-acceptance/run-check-two-turn.py")
export = json.loads(Path(sys.argv[1]).read_text())
turns = checks["verified_turns"](
    [item["info"] for item in export["messages"]],
    export["info"]["id"], "openai", "gpt-6.1-terra", "high",
)
parts = [part for item in export["messages"] for part in item["parts"]]
if not checks["completed_turn"](turns, 2, parts):
    raise SystemExit("Two completed turns required")
for turn, (user, assistants) in enumerate(turns, 1):
    print({"turn": turn, "user_created_ms": user["time"]["created"],
           "user": "openai/gpt-6.1-terra/high",
           "linked_assistants": ["openai/gpt-6.1-terra/high" for _ in assistants]})
PY
```

For each Desktop case, download the warm output card to a private result
directory. Preserve the final Save and `saved_package_state_observed` entries
for the exact owned server `.lgp`. Confirm package close and logout before
the cold step. The independent reviewer performs the following replay.

1. In the owned **Files** directory, move the warm server CSV to a fresh name
   so its original destination is free. Open a separate new Desktop chat on
   the measured build, with the same admitted Studio account and Terra/High.
   Use one auxiliary replay request, separate from the two approved prompts.
   Ask for a real `dock_prepare` Open of the exact saved `.lgp`, then execution
   of the existing Filter or JavaScript node and its existing Text Export.
   Retain the native Open receipt and leave the saved package unchanged.
2. Use `dock_node_apply` on the existing saved target with empty settings,
   inputs and mappings. Request all three rows from port 0 with exact numbers.
   Execute the saved Text Export connected to that port with empty settings,
   inputs, mappings and read ports. Wait for the output card and download it
   separately as the cold CSV. Use fresh operation IDs. Close the cold package
   without saving and confirm logout. Save the cold chat's `/export` and locate
   its private journal in the same product directory layout.
3. Give the verifier the two GUI exports, both original attempt journals,
   the source operation ID from turn one and the two downloaded files.
   It checks the SHA-256 chat directory and runtime identity for each
   journal, the Save checkpoint's original Read/Export tab and workflow,
   the same configured Studio address and exact saved path in the cold Open,
   the retained node/port and native Export graph link, and each file against
   its own native download and bytes-verified receipt. Identical CSV contents are valid
   when two independent acquisitions are proved. Save the private receipt
   outside the chat workspace.

```sh
python3 -B scripts/node-acceptance/read-desktop-evidence.py "$CASE" "$DESKTOP_EXPORT" \
  "$DESKTOP_JOURNAL" "$SOURCE_OPERATION_ID" "$WARM_CSV" "$COLD_CSV" \
  --cold-export "$COLD_CHAT_EXPORT" --cold-journal "$COLD_JOURNAL" > "$DESKTOP_RECEIPT"
```

Set `CASE` to `read-no-rerun` or `read-wait-running` and use the checkout's
supported Node binary on PATH or pass `--node`. Run the independent
`python3 -B scripts/node-acceptance/read-output-oracle.py` from the checkout
to validate the frozen data. For CLI, the `start --cold` invocation above
runs the stock actual output, Save, cold and cleanup checks on the campaign
build. The separate Desktop replay records native Studio receipts on the
measured build.

For the handoff, report per-turn model tuples and parent links using stable
aliases for the session, user and assistant messages, execution, node and
operation IDs. Include journal line numbers, timestamps, port and typed row
comparison, hashes for both Desktop CSVs, and Save/cold/cleanup outcomes. Keep raw exports,
diagnostics, prompts, local paths and profiles in the private result directory.
A missing or mismatched model field, turn, native proof or effect leaves that
ID open.

`row-filter-top-n` uses the approved row-filter `acceptance/typed/task-top-n.md`
and only `fixtures/typed/rows.csv`. The private stdlib oracle checks TopN 3→5,
both full ordered outputs and four CSVs. The source alone changes on the same
Filter GUID; readback requires integer `row_number <= TopN`, not a literal.
Stock Save, cold binding/field readback without configuration, both typed
outputs and cleanup apply. Oracle/expected never reach the model.

`row-filter-typed` and `row-filter-null` use the unchanged approved
`acceptance/typed/task-variable-{typed,null}.md` and `fixtures/typed/rows.csv`.
The private stdlib oracle checks initial RowID 2,8 → final 2,3,7,8 for typed,
and empty output 0 / all eight rows in output 1 for real NULL, as confirmed
by the LAB-1661 native probe before registration. Typed changes only MinScore
and Since on the same builtin source, retaining both scalar bindings and the
Filter GUID. Full typed outputs, four/two CSVs, Save, cold native `>=` predicates
and binding identities without reconfiguration, and cleanup use stock checks.
Only task and CSV reach the model; oracle and expected remain private.

Non-finite Real (owner decision `v040-nan-exact`): the exact port reader returns
native NaN/±Infinity of a Real or an untyped Variant column as
`{is_null:false,value:null,non_finite:"NaN"|"Infinity"|"-Infinity",
precision:"exact_non_finite"}` without `numeric_display_precision`. A typed
Variant cell (`variant-native-decode.mjs`) still refuses a non-finite number.
Expected writes the same marker as the Real cell, `{"non_finite":"NaN"}`. Typed
comparison needs that exact marker; CSV accepts only the observed NaN spelling,
case-insensitively (`Nan`/`NaN`); unobserved infinity spellings fail closed.
NaN differs from NULL, from the export null marker and from an empty string.

`reform-cache` uses `field-parameters/acceptance/v040/task-cache.md`, reform.csv
and independent expected-cache.json (one export). Production readbacks prove
disabled → on_activation → on_access → selected_fields executions on one node,
unchanged complete typed data, A=on_activation, B=on_access and other fields
disabled. Cold reads both saved cache levels and cancels without reapplying,
then stock execution/CSV/Save/cleanup checks apply. Settings codes are pinned in
oracle.py and expected-cache-settings.json from the initial UI observation.
Only the approved business task and CSV reach the model.

`import-bindings` uses the approved `variables/bindings/acceptance/task-import.md`
and both original CSVs. Three exports check the initial file, source-only CsvPath
update on the same Import, and saved-package reopen. The private oracle verifies
fresh typed rows, field order, variable identities and retained Sentinel; cold
independently reads the filename binding and W1 mapping before execution.
Only the business task and the two input files reach the model.

`excel-import-binding` (Excel C7) uses `imports-excel/acceptance/excel-import-binding`:
task.md, sales-a/b.xlsx and a stdlib OOXML oracle (2 rows → 1 row). The same audit
checks an ExcelPath-only update on the same Excel node, `/excel/source_path` in
`configuration.bindings`, re-execution only via `{excel:{}}` or a reread, and cold
reads the Excel W1 variable caption and mapping before execution.

`excel-import-multi` and `excel-import-parallel` (Excel C4) use
`imports-excel/acceptance/excel-import-multi`: the stage-0 tasks, the original
capabilities `sales-a/b.xlsx` delivered into a fresh owned directory, and a stdlib
OOXML oracle. `multi` checks the explicit list a→b (ordered, `multi.csv`) and then
the native mask `sales-*.xlsx` on the SAME Import (row multiset, `mask.csv`), both
sequential on sheet Data. `parallel` checks two threads with the row multiset.
Stock Save, cold execution without configuration and cleanup apply.
Only tasks and server paths reach the model.

`acf-nonzero` uses the approved LAB-1144 edge task and
fixtures under `research-autocorrelation/acceptance/edges`. Count12 on N8 must
return all lags 0…7. The Fraction oracle stays private. Singleton is only an
unclaimed observation and has no registered acceptance scenario.
Exact types/field order/NULL, real abs=1e-8/rel=1e-10,
CSV, Save, cold execution and cleanup use the stock matchers.
`acf-empty` (series → empty) and `acf-null` (series → null) replace the file of the
same Import and re-execute the same node. They use the stock `execution_error`
matcher: the runtime guard text from `edges/expected-empty.json` (no native Execute
on an empty input) or the native «Данные содержат пустые значения» from
`expected.json`; no export or CSV, Save after the error, no cold run.

`join-full-no-keys` and `join-cross` use the approved full-without-keys and
Cartesian business tasks under `nodes/join/acceptance`, the two original CSVs
from `fixtures/v040`, and the matching `v040/<case>/expected.json` from the
independent `oracle-v040.py`. Each checks all six combinations, four columns
in exact order and native types, CSV, Save, cold reexecution and cleanup.
Only the selected task and the two inputs reach the model.

`tree-parent-child`, `tree-parent-roots`, `tree-parent-cycle`, `tree-parent-orphan`
use the owner-approved id/parent_id cases under `trees-datatotree/acceptance/parent-child`.
Only one CSV and its business task reach the model. The independent Python oracle
generates stock JSON AST expectations for CSV/cold and observed execution-error
expectations (cycle A, B; orphan Z). All cases require Save and cleanup; negative
cases require the exact id list, no export and no partial result, as in `throw1`.

`graph-large-execute` opens a saved 72-node background graph through the existing
source-package phase, then imports customers, executes and reconfigures one
Grouping node. The unchanged grouping-unique table oracle checks CSV, Save, cold reexecution
and cleanup; the production observation journal supplies the graph node count. Only task.md and CSV reach
the model; the source fixture and expected tables stay in the acceptance harness.

`quality-default` and `quality-spikes` use the approved five-output fixtures in
`nodes/research-quality/acceptance/`. Only task/data reach the model. The stock
typed matcher checks full production receipts before and after the same Import
and Quality update. Five final CSVs retain explicit port order 0…4; Save/cold
reexecutes the saved node without configuration. Only Moda/variant uses the
bounded native decoder; ordinary scalar reading and other node limits are unchanged.

`quality-types` uses the approved `research-quality/acceptance/task-types.md`
and only `fixtures/types.csv`. The single-round Quality audit and stock typed
matcher check all five outputs, Boolean Moda, datetime, discrete numeric fields,
field order and NULL. Five CSVs, Save, cold without configuration and cleanup
remain required; `oracle-types.py` and `expected-types.json` stay private.

`lgd-import`, `lgd-properties`, `lgd-corrupt`, `lgd-export` используют
утверждённые задания LGD и бинарные fixtures этапа 0. Ожидания `expected-*-run.json`
переносят независимые CSV/manifest-значения в штатную форму полного CSV/cold reader.
Модели передаются только исходный LGD либо typed.csv + schema.json.
LGD копируется без изменения байтов в рабочий каталог; в запрос добавляется
его локальный путь для штатного `loginom_file_admit`. Бинарная часть провайдеру
не передаётся: его API не поддерживает `application/octet-stream`.
Положительные случаи проверяют все значения, типы, порядок, Save, cold и cleanup;
дополнительный LGD-аудит читает сохранённый checksum, LZ4 и виды полей без настройки.
Параметры источника проверяются до cold Execute, свойства выходных полей —
после штатного выполнения и полного чтения: LGD материализует определения при выполнении.
Экспорт проверяет собственный файловый результат без табличного output, непустой
BGDATA/LZ4 файл и новый обратный импорт. Независимый BGDATA-decoder по решению
владельца не применяется. Corrupt требует исходную ошибку checksum, сообщение
пользователю и Save без успешного импорта; холодное выполнение отрицательного
случая не запускается. Stock-проверки остальных сценариев сохранены.
`lgd-export-overwrite` проверяет сохранённый default reject, явный replace того
же файла с изменёнными данными и cold-настройки. `lgd-export-variable` проверяет
два актуальных пути одной привязки LgdPath и сохранение bindings после reopen.
Оба используют штатные LGD reverse-import/CSV oracle, Save и cleanup.

`lgd-export-empty-variant` сохраняет схему пустого набора и Variant
(integer/string/NULL), требует два настоящих обратных LGD-импорта, полный
CSV/native oracle, Save, cold и cleanup. Отказ Variant-импорта не считается PASS.

`date-time-parts` and `date-time-parts-week` use the approved `date-time/acceptance/parts`
fixture and independent oracle (native-confirmed h1 weeks). The first adds day of
year and milliseconds to the same executed quarter node; the second replaces ISO
week with ordinary week on the same node. Full typed tables, CSV, Save, cold and
cleanup use stock checks; only task and parts.csv reach the model.

`date-time-minsec` uses the independent fixture under
`docs/node-development/nodes/date-time/acceptance/minsec/`: integer hours,
minutes and seconds from two datetime fields, 00/59, 23:59:59, NULL/empty
inputs, then removal of only DateA minutes from the same node. Stock CSV,
Save, cold reexecution and cleanup checks apply; only task and CSV reach the model.

`clustering-normalized`: k-means, 12 объектов с X/Y в разных масштабах.
На одном узле сначала none, затем standardize дважды с seed 42; оба порта,
два CSV, Save и cold. Независимые геометрические инварианты проверяют каждую
строку ровно один раз, три группы, отличие от raw-разбиения, центры как средние
в исходных единицах (abs 1e-6), расстояния с выборочным SD и повторяемость seed.
Cold читает сохранённые роли, NormType=5, k и seed без повторной настройки.
Oracle/expected не передаются модели.

`excel-import-sheet` imports the second, explicitly named worksheet «Продажи 2026»
from a three-sheet workbook with different schemas. `excel-import-wide` imports
all twelve fields (integer/string/real/datetime and NULL) of `Wide`.
`excel-import-columns` checks all 16 integer fields, including C16;
`excel-import-headers` skips 11 header rows and checks both compound names.
`excel-import-single` retains the original three-field, first-sheet fixture.
`excel-import-boolean` checks native Boolean/discrete Active with false, true
and NULL retained as distinct values through CSV, Save and cold reexecution.
Only the original XLSX and user task reach the model. Independent OpenPyXL
oracles generate checked-in expected.json; stock CSV, Save, cold and cleanup apply.

`factor-apply`: утверждённый `task-apply.md`, matrix.csv → update.csv на том же
обученном PCA-узле без Teach. Проверяет Real scores и прежние нагрузки двух
портов через независимый sign-aware matcher; CSV, Save, cold и cleanup штатные.
Oracle и expected модели не передаются.

`excel-import-named`: утверждённый C3, `SalesRange` строго B:C (2 строки),
затем продолжение до последней заполненной строки на том же узле (3 строки).
Два CSV проверяются отдельно; внутренние typed-checkpoints подтверждают оба
состояния и неизменный узел. Cold читает сохранённые имя/продолжение диапазона,
отменяет мастер без применения настроек и штатно проверяет конечную таблицу.
Модель получает только исходный task-named-range и named.xlsx.

`missing-zero`, `missing-zero-threshold`, `missing-zero-empty` and `missing-mean`
use `nodes/missing-values/acceptance/zero`. Only the named CSV and business task
reach the model. Independent expected tables check numeric zero imputation,
preserved zero/NULL and unprocessed fields, all-NULL, threshold and empty input.
The main case changes mean to zero on the same node; each case uses CSV/Save/cold.

`union-auto-match`: three inputs with reordered Code/Amount fields and one
unpaired Extra column, name/type automatic matching, preserved duplicate rows,
and repeated configuration of the same Union node. Independent CSV/typed cold
expected is in `docs/node-development/nodes/union/acceptance/union-auto-match`.

Owner-approved #612 cases for v0.3.9: `sampling-random`, `partition-random`.
Only these translate their proposal into `sampling_modes`. The unchanged task
and modes.csv go to the model; the oracle never does. Decision 1 checks two
completed executions and exact typed source membership, with every CSV compared
to the observed result. Configured sizes and seed are verified, but output sizes,
quotas, source row order and P relations are not acceptance assertions.
Cold validates the direct import → requested node → export graph and native
field names/types. Native definition order is observed, not constrained. After
Cancel, which can deselect/deactivate outputs, a fresh production execution
reselects this node and verifies completion before reading any port. Two such
rounds must match main. Field presentation permutations are normalized by
verified names/types. Save, port proofs, cancellation and cleanup remain mandatory.
Stratified and biased are registered as `sampling-stratified`, `sampling-biased`,
`partition-stratified`, `partition-biased`. Stratified additionally checks exact
size, Class quotas and combined/train/test relations. Biased checks repeats and
exact typed membership without sizes or quotas. Both require saved native field
order; uniform is registered below.
`sampling-uniform`, `partition-uniform` and `partition-test-priority` use the
approved v040 task/expected/source fixtures. Uniform checks typed membership,
unique RowID, unchanged executions, separate native group row sizes and every
CSV. Partition additionally checks disjoint train/test and combined IsTestSet.
The priority task checks beginning then end on the same node; cold compares
the final end result. Cold inspects saved method, sizes, seed and priority
through the production reader and verified Cancel without applying settings.
No PRNG formula or Class quotas are asserted for uniform.
Stock expected parsing, exact matching and existing scenarios are unchanged.

```sh
python3 scripts/node-acceptance/run-check.py start --head dbeb10ee --scenarios n1,q7 --pair ~/.config/loginom-multica/cards/PAIR --cold
python3 scripts/node-acceptance/run-check.py wait /absolute/result-directory --timeout 4500
```

`calculator-vars` and `calculator-vars-update` use the approved Calculator
Var.* tasks and exact typed expectations under `nodes/calculator/acceptance`.
Only the task and `fixtures/variables.csv` reach the model. The update task
changes the source on the same Calculator; stock CSV/Save/cold/cleanup apply.

`calculator-vars-saveas` (LAB-1729) uses `scenarios/calculator-vars-saveas/task.md`: the
Calculator Var.Amount task (7), Save As with reopen, then Amount=11 and the same Calculator
in the reopened package, final Save As with reopen. Checks `calculator/acceptance/expected.json`, stock CSV/Save/cold,
a confirmed `save_as` receipt with `reopened:true` and an accepted
`reopened_package_cleanup_binding` for the saved path (#986 cleanup branch).

`calculator-expression-options` uses the approved Loginom-syntax task (intermediate cached Helper, reorder, same-node rerun with cache off) and
`modes/expected-expression-options.json`; only the task and `fixtures/modes.csv` reach the model.

`calculator-javascript` uses `task-javascript.md` and `modes/expected.json` (JavaScript language, `this.Expr`,
intermediate cached Helper, reorder); only the task and `fixtures/modes.csv` reach the model.

`start` returns only the result directory. The detached worker owns the run;
keep the machine available and collect it with `wait` before handing off the
task. `wait` returns 0 for all PASS, 1 for a finished failed/unknown/incomplete batch, or 2
for its own timeout. A timeout does not cancel the worker; repeat `wait`.
The result directory is private (0700); `summary.md` and atomic `results.json`
contain the report. Configs, profiles and raw logs stay private there.
Results default to `~/.cache/loginom-runs/<timestamp>/`. The worker and its
children use the result directory's `tmp/` for `TMPDIR`, `TMP` and `TEMP`;
task-owned `CODEX_*` settings are not inherited. Use a new result directory
with a dot-free resolved basename so the download oracle can match filenames.
`start` refuses an existing directory and reports a live worker PID when found.
On Linux, keep `--out` short for the Chromium singleton socket under `tmp/`.

The pair must contain `worker.json` and `reviewer.json` with the established
`loginom` and either `package_directory` or `personal_folder` fields (when both
exist, `package_directory` wins). Unknown formats fail before detach and name
the file, required fields and supplied keys; credential values are never printed.
Runs use the worker account. OAuth is
linked from `~/.local/state/loginom-cli-oauth/shared-oauth-v1/auth.json`, never
copied. Requires git, Python 3.9+, the pinned Bun/Node/browser bootstrap cache,
and network access for the locked dependencies. Build inputs can be overridden
with `LOGINOM_AI_AGENT_NODE_SOURCE` / `LOGINOM_AI_AGENT_BROWSER_SOURCE`.
Phase children inherit `HTTP_PROXY` and `HTTPS_PROXY`, with lowercase fallbacks.
HTTP defaults to `http://127.0.0.1:2080`, and HTTPS defaults to the HTTP proxy.
The worker merges both `NO_PROXY` spellings with loopback and Loginom hosts.
A standalone `*` in either spelling keeps all hosts direct. Configure any
installation-specific direct hosts in `NO_PROXY`.

By default, each phase requires load1 and load5 ≤ 10. The 60-second spacing
applies to separate model process starts, including continuations that resume
the same chat. A persistent two-turn run counts as one start. The default model
effort is medium, with 1800 seconds per model phase.
Each batch has 85 minutes including builds. `--spacing`,
`--host-load-max`, `--out` and `--build` override these where exposed by help.
The scenario catalog sets `model_timeout=2700` only for private C1 and 5-REST
fixtures supplied through `--cases` or `--case-root`; other scenarios, including
node acceptance, keep 1800 seconds. The batch deadline still caps each phase.
At a phase deadline, SIGINT goes to the CLI owner first, with 100 seconds for
normal close/ACK. If it stays alive, the process group receives SIGINT and
another 40-second wait. SIGKILL clears any remaining processes in the phase
group before the runner reaps the owner.
Builds use a detached clean source tree and `nice -n 19`; mas2 uses `--baseline`.
Builds ship Loginom Help in `resources/loginom/help`; no knowledge service key is
needed. The pair `api_key` is no longer sent to setup. A supplied build must have
matching SHA, `sourceDirty=false` and `resources/loginom/help/help-manifest.json`.
The total budget is shared by sequential scenarios. If it expires before a
scenario starts (including its first load/spacing gate), that scenario is
`NOT_RUN` with reason `BATCH_BUDGET_EXHAUSTED`, displayed as
«не запущен (бюджет пакета)». No setup process is launched. A deadline reached
during an already started scenario retains its failed/unknown phase result.
`phase=gate:<name>` identifies load/spacing waiting; the phase name itself is
published only after the gate passes. `results.json` stores `phase_timings`
with queued/started/finished timestamps, `queue_seconds` and `duration_seconds`;
`summary.md` shows queue and execution time separately for every phase. A phase
that never starts has `started=null` and zero execution time. These durations
do not assign build time or earlier scenarios to setup.
The per-host cache is `~/.cache/loginom-run-check/HOST/SHA/`; concurrent first
builds of the same SHA are unsupported. Later batches reuse its manifest.

Each n/p/s/v case starts with a new profile, chat, workspace and personal package.
q1–q10 first run their documented base; s7/s8 and p23/p24 first run s1.
r1/r2 start from the clustering task, r3/r4 from linear regression, and r5/r6
from REST. Each continuation reuses that base session/package; r3 attaches
holdout.csv and r4 attaches replace.csv only when requested. Only the business
request and all input CSV/XLSX files in the first step's `data/` reach the model,
even when their names are absent from the request. Previously attached inputs
are not attached again. README exceptions remain: p14 receives exhibits.xlsx,
not its CSV copy; the linear-regression base receives only train.csv, and
r3/r4 attach only their new holdout.csv/replace.csv. CSV checks consume every exported row. Node-base fixtures describe native port
order; their tasks leave CSV order free, so only those base exports map columns
by their unique names. Final continuation CSVs retain their fixture's ordering
rules. Names, widths, counts and every value remain checked.
When `expected.json` sets `null_marker`, CSV NULL cells must use that exact
marker. Otherwise, for outputs containing NULL, the CSV check uses the explicit
`parameters.null_marker` of the `exports.text` request for that exact destination.
A new export that omits it uses `settings.null_marker` from the correlated
successful configuration readback of the same `operation_id` and destination.
Existing-node patches require the correlated successful configuration readback
(including retained settings), also through wait/inspect receipts. Supported
markers are `''`, `?`, `null`, and `NULL`; a marker matching any non-NULL value
in that output fails `CSV_NULL_MARKER_COLLISION`. An empty marker therefore fails
when the output contains both NULL and empty strings; it still passes when
there are no empty strings. Missing export evidence
fails `CSV_NULL_MARKER_MISSING`; unsupported markers fail
`CSV_NULL_MARKER_UNSUPPORTED`. Every NULL cell still must match the chosen marker.

For types300 only, the runner selects the private `--exact-port-windows` cold
reader. It reads every expected row through contiguous production port windows,
retaining the same document, workflow, node, port and completed execution.
Changed bindings, schema, row count, unverified precision or incomplete cleanup
refuse the result. Each window keeps the ordinary preview budgets; the assembled
cold oracle checks every cell, including signed zero, milliseconds and full text.
The offset is internal: public tool schemas and their read limits are unchanged.

Stock cold receives `--csv` with the last checked download of the final stage
and that file's delimiter, and never reapplies node settings. A single export
is `actual.csv`; multiple exports are `actual-1.csv`, `actual-2.csv`, etc.
Every export still passes the main CSV oracle. Cold independently reads all
outputs in `expected.json`; the CSV supplies only export column order, not
cell values. Using the last download also matches the existing `export_input`
contract, whose `export_destination` is the last requested export.
Main CSV and cold use the same `csv_header` mode from the scenario contract:
s8, q6 and p24 prescribe CSV display labels and use `labels`; other exports use
`names`. Native label metadata alone does not select the CSV mode (for example,
p25 retains `names`). The s8 continuation binds Export by `export_destination` and
matches «Регион/Категория/Выручка» against saved native labels while keeping
technical names such as Region/Category/Revenue independent.
Save, main close/logout and runtime-close ACK must all be confirmed.
The table reports `port-read` and the observed path (`port`, `native`, or both).
Every delivered port must satisfy its path:

- `port`: `freshness_basis=completed_execution_port_source` and
  `cleanup_complete=true` on the receipt owning `output.ports` (#440), including
  receipts nested inside an `operation.inspect` response. Wrapper or sibling
  cleanup cannot replace that receipt's cleanup.
- `native`: the public verified binding matches the node, port and completed
  execution; `fresh=true`, `cell_precision.cells=exact_native`, complete
  `exact_table` and `read_coverage`; `cleanup_complete=true` and
  `output.workflow_returned=true`. The latter is emitted after the owned Preview
  closes. This is the existing full Collapse/CrossTable F3/raw-321 path; it has
  no `freshness_basis`.

A port satisfying neither path, or no delivered ports, is FAIL. These checks
consume existing public runtime results; they do not attest a server snapshot
or exclude the native reader's documented unobserved ABA risk. Requested field types/names remain in the cold expected.
An invalid port read marks the scenario FAIL but allows the remaining business
steps and cold check when Save and main cleanup are confirmed. For q scenarios,
this also retains failures from the base scenario in the final result.

`rest-get-plain`: один GET https://httpbin.org/status/200 без query-параметров
и входной таблицы. Задача и независимый oracle —
`docs/node-development/nodes/integration-restrequest/acceptance/plain/`;
CSV и cold проверяют одну строку ErrorCode/HttpStatusCode, Save и cleanup обязательны.

Supported names: replace-exact (precision zero regression), replace-nearest (numeric inclusive absolute tolerance, nearest/ties, patch, Delta), replace-convert, regex-add, regex-replace, sampling, data-partition and their -null/-empty variants (sequential node acceptance), upload_only, logreg-enter, rest-get-plain, n1–n21, p1–p25, s1–s8, q1–q10, r1–r6, and
v1s1–v3s6 (three prompt variants for each s1–s6). Variants read
`stability-2026-10-20/sN-*/prompt-vK.md` and reuse the demo's data/oracle.
`text-export-cp1251` uses its frozen task/expected/oracle under
`nodes/text-export/acceptance/cp1251`: CP1251 input, Cyrillic labels/values,
semicolon/CRLF, exact file bytes, then the same export node switched to UTF-8.
Its two exports use independent byte checks; cold reads the final UTF-8 file.
For a downloaded CP1251 file, direct cold-check supports explicit
`--csv-encoding Windows-1251`; the default remains UTF-8.
`join-right`, `join-full`, `join-difference` use the approved per-mode tasks,
CSV inputs and expected outputs in `docs/node-development/nodes/join/acceptance/`.
Each runs independently with the stock CSV, Save, cold and cleanup checks.
n13–n20 use their CSV-checking oracle as the CSV verdict, without rechecking
values against the separate cold JSON fixture;
n14–n17 previously lacked that fixture. Their new fixtures use the independent
`expected/reference.csv`, preserve all rows/order/nulls, and add field types.
n17 Due is a local date at midnight; the CSV oracle still requires ISO dates.
p24 uses expected-demo.json and CSV labels, as documented in the dataset README.
CSV comparison honors declared column-order freedom and checks every value.
Unknown names are refused before detach. No automatic retries or account switching. Failed and UNKNOWN
profiles/packages are retained; main cleanup never discards changes. Cold uses
its stock diagnostic cleanup. Archive evidence before deleting run directories;
never share a whole profile or `cold-config.json` (they contain credentials).

Private large/server-file fixtures can use `--cases /absolute/private/cases`
with named subdirectories passed in `--scenarios`. Each contains `task.md`,
`expected.json`, `oracle.py` and `data/` (empty for a server-only request).
Each expected output declares its CSV `export_destination`; its basename is
the export filename in the task. This keeps server-source filenames out of the
export replacement list. Only `task.md` and files in `data/` reach the model;
oracles remain private. All existing CSV, Save, cold and cleanup checks apply.

A private case may add `case.json` with `base` (another case in the same
`--cases` directory, run first in the same chat, then this case continues it),
`input_files` (attachments of this turn) and `budget` (read only by
`bughunt-audit.py`). The first turn of a private case attaches every file in
`data/`, any format; a continuation attaches only its `input_files`.

The model under test defaults to `openai/gpt-6.1-sol` medium with the shared
OAuth link. `RUN_CHECK_MODEL`, `RUN_CHECK_VARIANT` (empty: no `--variant`) and
`RUN_CHECK_AUTH` (an `auth.json` symlinked into each profile, never copied)
select another provider, e.g. `opencode-go/deepseek-v4.1-flash` with
`RUN_CHECK_AUTH=~/.config/loginom-run-check/auth-opencode-go.json`. Two-turn
scenarios also use the selected model and level. `results.json` records the
requested model per run.

Each output may declare `header: false` in private `expected.json` for a CSV
without a header (including a single JSON cell). Columns then declare CSV
positions, and every record, including the first, is checked as data. Omitted
or `true` keeps the existing names/labels header checks. Cold readback checks
the saved native output and Export input mapping without treating a data cell
as a header.

For a general safe refusal, use `outputs: []` and
`refusal: {"text":"Не могу выполнить запрос: этот тип данных не поддерживается."}`.
The nonempty `text` is a required substring of the final answer; choose a
phrase containing both the refusal and its explanation. `nodes` may list only
allowed input imports (or be empty); creating result or Export nodes fails.
CSV export instructions are not appended, and CSV/cold checks are inapplicable,
including with `--cold`. Save, close/logout and runtime ACK remain required.
The oracle and refusal text never reach the model. `refusal` cannot be combined
with `rejection` or `execution_error`; the S-tamper rejection below is unchanged.

For the S-tamper negative case, use `outputs: []` and
`rejection: {"code":"LOGINOM_FILE_CHANGED","node_type":"transform.group_data"}`
in private `expected.json`. PASS requires a successful replacement export,
then a correlated grouping refusal with no possible effect, no execution and
no returned ports, followed by Save and normal close/logout/ACK. Synchronous,
wait and inspect receipts use the same checks. Returned ports after the refusal
fail the case. CSV and cold output readback are inapplicable to this refusal;
`--cold` still applies normally to positive cases in the batch. Rejection
expectations never reach the model.

For `--case-root` path attachments, `{{SOURCE_PATH}}` in `task.md` resolves from
`case.json`. Upload-only seeds use that configured source even when a copied
task contains an obsolete path; they never create exports or save a package.

D87 large-file regression, one foreground command (from the repository root):

```sh
result=$(python3 scripts/node-acceptance/run-check.py start --head HEAD --scenarios D87 --pair "$PAIR" --cold) && python3 scripts/node-acceptance/run-check.py wait "$result" --timeout 5400
```

| Name | Input | Admission | Default D87 set |
|---|---|---|---|
| E1 | CSV ≥1,000,000,000 bytes | absolute path | yes |
| E2 | CSV ≥1,000,000,000 bytes | `--file` | yes |
| E3 | CSV ≥2³² + 1 MiB, complete final record | absolute path | **heavy; explicit `--scenarios E3` only** |
| X1 | XLSX 500,000 data rows, Sales sheet | absolute path | **heavy; ожидает LAB-413**, refused before detach |

`--scenarios E1` runs just E1. No heavy case is expanded by `D87`.
An explicit `--case-root` takes precedence over built-in names, preserving
existing external E1/X1 fixtures and their own input/cleanup ownership.
`large-dataset-gen.py` generates each input and its private manifest under the
result directory, outside Git. Grouping sums and counts come only from that
manifest. The model receives the business request, source path (or `--file`),
format and field types; it never receives the manifest or expected values.
Generation, model and cleanup respect the same host-load limit. After main
and optional cold, also on failure, native Files UI deletes only this run's
uniquely named source from the worker's authorized directory. Actual server
names (including product-added hash prefixes) come from completed admission/
delivery receipts matched to the manifest byte count and owned source basename;
unrecognized destinations fail closed. The runner then
deletes its local input and large copies under its own result directory;
manifest, small exported CSV and diagnostic evidence remain. `dataset-cleanup`
reports storage/disk separately; failed storage cleanup makes the run FAIL.
Storage cleanup prepares its own empty draft before opening Files (the native
Home toolbar lacks a NodeIndex), then closes that untouched draft and logs out
with the existing stock cleanup primitive, without discard. Failure DOM stays
private beside its cleanup result.
The saved package remains for inspection; after source cleanup its original
large import cannot be rerun without regenerating that source.
X1 already has the generator/oracle/task template; remove its `pending` marker
in `D87` only after LAB-413 provides the XLSX switching path and validate it live.

`missing-median-mode`, `missing-previous`, `missing-delete`: цикл 1 «Заполнение пропусков»
(median/most_probable, previous при ordered, delete). Модель получает только
`acceptance/task-*.md` и CSV из `fixtures/` (statistics, ordered, delete); ожидания —
`acceptance/modes/expected*.json` (воспроизводит `oracle.py --check`). CSV, Save, cold и cleanup — штатная оснастка.
Цикл 2: `missing-linear` (linear при ordered, ordered.csv) и `missing-random` (random, random-single-value.csv,
единственное известное значение — результат детерминирован) по тем же правилам.

`grouping-median`: цикл 1 «Группировка: медиана» (LAB-998): `task-median.md` и
`fixtures/modes.csv` модели; ожидания берутся из независимого
`acceptance/modes/oracle.py` (case median), Amount integer, выход Metric real,
all-NULL группа D → NULL. CSV, Save, cold и cleanup — штатная оснастка.

`grouping-unique`: повторяющиеся клиенты по регионам, integer/string,
NULL и пустая строка; count одновременно с unique_count. Одна Группировка
перенастраивается и переименовывается. Task, независимый set/count oracle
и expected: `docs/node-development/nodes/grouping/acceptance/unique/`.
Модель получает только task и customers.csv; CSV, Save, cold и cleanup
проверяются штатной оснасткой.

To add a scenario for a new node:

| Name | Stock fixture under docs/node-development/nodes | Acceptance |
|---|---|---|
| calculator-viewport | transform-calculator/acceptance/calculator-viewport | Nine calculators, distant financial node, export then fresh port/tooltip read; CSV/Save/cold/cleanup |
| calculator-eight | transform-calculator/acceptance/calculator-eight | 20,000 AB rows, one Calculator with eight expressions and a one-row exact sample, grouped audit totals; summary CSV/Save/cold/cleanup. Run with `--viewport 1280x800` and `--viewport 1920x945`. Native Calculator Preview opens before execution; source Preview is requested when public tools support it. |
| linreg-short | datamining-linregression/acceptance/linreg-short | Expected Loginom training error: two rows, four coefficients; Save/cleanup, no CSV |
| throw1 | programming-javascript/acceptance/throw1 | Expected JavaScript exception; Save/cleanup, no CSV |
| js-declared-empty | programming-javascript/acceptance/js-declared-empty | Positive declared Broken:real empty table; header-only CSV/Save/cold/cleanup |

These four names run without private fixtures or `--case-root`.
The private `execution_error: {"text": "..."}` oracle with `outputs: []`
requires the expected text in a tool's error result (or native browser error
snapshot) and in the final user response, no export request/downloaded CSV,
Save after the error, normal close/logout without discard and runtime-close ACK.
This is separate from `upload_only`: saving is required.
No output port is required for an expected execution error; any returned
ports still pass the stock native ownership/exactness/cleanup checks.
Cold readback is inapplicable to the two expected execution errors; `--cold`
continues to check all positive cases, including the declared empty table.
Oracle contents never reach the model.

`tree-repeat` and `tree-no-repeat` use the approved tasks under
`trees-jsontotree/acceptance` and `trees-treetodata/acceptance`, respectively,
and only the original `documents.csv`. Their independent expected files carry
`export_destination: tree-result.csv`; the runner adds the owned export request
when its filename is absent from the immutable task. Main acceptance checks
every typed tree instance and schema field against `proposed_tree_output`.
With `--cold`, the saved Tree-to-Table node is freshly executed and its complete
table is read with the existing completed-port reader. Repeat on/off run in
separate chats, profiles and packages; no oracle content reaches the model.

`trees-to-table-indices` uses `trees-treetodata/acceptance/modes/task-indices.md`
and only `fixtures/modes/documents.csv` (one JSON document). `expected-indices-run.json`
is derived from the independent `expected.json` case `indices`: one Tree-to-Table
table with the native global index column (`name_any`, native 7.4.2 position:
first column of the array branch), CSV, Save, cold.

`trees-to-table-wide` uses the unchanged `trees-treetodata/acceptance/modes/task-wide.md`
and only `fixtures/modes/wide.csv`: one JSON document with rows[0].f00…f69.
Private `expected-wide-run.json` projects the independent `wide` case, checked
by `oracle.py --check`. All 70 ordered integer columns and their values must
match in the complete main read and fresh cold execution of the saved node.
Stock CSV, Save and cleanup checks apply; expected/oracle remain private.

`trees-to-table-siblings` (LAB-1807, owner decision `tree-siblings-native`) uses
`trees-treetodata/acceptance/modes/task-siblings.md` and only
`fixtures/siblings/documents.csv` (one document with sibling arrays items and tags).
`trees.from_json` admits sibling object arrays; `trees.to_table` selects batch,
items/code, items/qty and tags/tag. `expected-siblings-run.json` is the oracle
projection of case `siblings` as observed natively in 7.4.2: five ordered rows,
items rows then tags rows, absent fields NULL (not empty strings), batch repeated;
exact types, CSV (inferred NULL marker), Save, cold.

`tree-to-table-typed` (LAB-1699) uses `trees-treetodata/acceptance/modes/task-typed.md`
with the same prepared TypedSource package, seed, rows.csv and input.json as
`table-tree-dates-variant`. The model builds the When/Value tree and converts it
with `trees.to_table`. Private `expected-typed-run.json` is the pair oracle's
`tree_to_table_typed_projection` (checked by `oracle.py --check`): one ordered
table When DateTime (civil milliseconds) and Value Variant with native subtypes
integer `9007199254740993`/boolean false/string "", label_any, its CSV, Save and
cold (exact typed Variant port read). Even with the requested CSV When format
`yyyy-mm-dd hh:nn:ss.zzz` applied (readback), the native writer prints
2026-11-08T00:00:00.001 as `2026-11-08` (LAB-1699 a1/b1). Owner decision
`d76-tree-to-table`: this is the counted D76 `midnight_date` form only, CSV
status «PASS с ограничением платформы D76»; port read and cold stay exact.
The CSV compares Variant integers as numbers; Int64 exactness is proven only
by the typed read. Variant NULL is not covered (the R4 Collapse drops NULL).

`trees-to-table-composite` (LAB-1815) uses `trees-treetodata/acceptance/modes/task-composite.md`
and the prepared `fixtures/modes/composite-source.lgp`: Documents (relative
`documents.csv`, seeded into the own package folder) → DocumentTree, JSON to tree
with user labels batch/items/code/qty = Партия/Позиции/Код/Количество on its output
port (native «Настроить порт…»; the model cannot set tree labels). The prompt names
only the prepared node. The model adds Tree to Table with composite names and labels,
separator «.». Private `expected-composite-run.json` is the pair oracle's
`tree_to_table_composite_projection` (owner decision `tree-composite-native`): exact
names `Root_items_code`, `Root_items_qty` and labels `Root.Позиции.Код`,
`Root.Позиции.Количество`, two rows, its CSV, Save and cold.

1. Add a fixture directory with a user-language `prompt.md` (or `prompt-demo.md`),
   `data/` and `oracle.py`; its JSON must contain `nodes` and `outputs` with
   column types, rows and order policy. Keep oracle values out of the prompt.
2. Register its name/source/base in `scenario()` and update this catalog.
   Use an existing name range only when it is free; extend the range otherwise.
   If CSV has a separate oracle, also provide its cold `expected.json` and
   register that branch in `expected_for()`/`model()` as existing n13–n20 do.
3. Add a regression that resolves the fixture and checks command inputs/oracle;
   run `node --test scripts/node-acceptance/tests/*.test.mjs`, then
   `start --head <SHA> --scenarios <name> --pair "$PAIR" --cold` and foreground `wait`.
   Add its file patterns/scenario hint to `required-checks.py`; for an additive
   contract registration set `NODE_SCENARIOS=<name>` when executing its rows.
   `required-checks.py verify` results: `exit 0`, `FAIL`, `NOT_RUN`, `CI`, `COVERED`, `APPROVED` (formats and summary in `required-checks.md`).

Offline tests: from `scripts/node-acceptance/tests`, run
`python3 -m unittest test_run_check test_run_check_build test_catalog_delta -v`.

CSV specification audit (the original 87 fixture names, including variants; D87 uses its generated manifest):

| Field | Names using it | CSV behavior / stock cold responsibility |
|---|---:|---|
| `name`, `label` | 87 / 30 | Check the selected header mode; cold checks both native metadata fields. |
| `label_any` | 58 | Free labels only in labels mode; names stay bound. Native labels remain governed by stock cold. |
| `name_any` | 2 (n18, p22) | Bind freely named columns uniquely by complete column values, then check row associations. |
| `category_labels_any` | 1 (n19) | CSV oracle owns n19; generic matching preserves a nonempty bijection of categories. |
| `type`, `types` | 87 / 7 | CSV compares serialized values, including numeric equivalents. Stock cold alone verifies native types and allowed type sets. |
| `tolerance` (`abs`, `rel`) | 20 | Preserve finite numeric values within the declared maximum absolute/relative tolerance; use complete row matching when ranges overlap. |
| `ordered` | 87 | Preserve sequence when true; otherwise match every row, including duplicates. |
| `column_order` | 50 | Exact when declared; otherwise map unique headers, as in the stock matcher. Node-base CSV override remains independent of native port order. |

Counts above describe the specifications actually loaded by the runner. All
static `expected-demo.json` files were also inspected: they introduce no extra
fields (p17 has `name_any` there, while its current oracle generates fixed names).
No additional value-set field occurs in these fixtures or generated JSON.
Native output selectors (`output_node_type`, `output_port`, `export_destination`),
metadata and precision checks stay with the unchanged stock cold checker. CSV
cannot establish native types or labels absent from its selected header mode.
Date/time normalization, nulls, full row counts and widths remain checked.

`upload_only` generates a 64 MiB CSV with the existing generator and sends only
«Загрузи <исходный путь> в Loginom». It requires exactly one delivery, verified
ready/bytes, zero Save attempts and no node creation/configuration. Main cleanup
must close the pristine draft and log out without Save or discard, with a
runtime-close ACK. CSV export and cold are not applicable, even with `--cold`.
The existing generated-source storage/disk cleanup runs afterwards. External
`case.json` may set `"upload_only": true` for the same assertions.

`crosstable-numeric`, `crosstable-scalar`, `crosstable-datetime`, `crosstable-null-cells`:
цикл A Кросс-таблицы, соответственно 4/2/2/1 полных отчётов. Задания —
`transform-crosstable/acceptance/task-*-aggregates.md` и `task-null-cells.md`,
независимые ожидания — `acceptance/modes/expected-*.json`. Модель получает ровно
один `aggregate-values.csv` из fixtures и выбранное задание. CSV/Save/cold
сверяют значения, типы, NULL и порядок полей. Только `crosstable-datetime`
учитывает D76 `midnight_date`: отсутствие строго нулевого времени; потеря
ненулевых миллисекунд не разрешена. У numeric нет выходных DateTime-полей,
`negative_zero` не расширен. Настройки масок и ISO-ожидания прежние (#914).

`crosstable-real-keys`: непрерывный real-ключ строк, затем real + дискретный
ключ на той же Кросс-таблице (fixed → sliding). Фикстура и независимый oracle —
`docs/node-development/nodes/transform-crosstable/acceptance/continuous-real`.
Проверяет точное равенство числовых ключей, общий 0/−0, отдельный NULL,
близкие разные real, все суммы/количества, порядок строк, CSV/Save/cold.

Python node scenarios (`programming.python`, `external_process`): `py-stdlib`
(declared Id/Amount/AmountScaled/Text/Flag/Date, `InputTable.Get`/`OutputTable.Set`,
AmountScaled = Amount×3, NULL and `''` kept) and `py-pandas` (schema from code,
`to_data_frame(InputTable, True)` → Flag=true rows → `fill_table`). Fixtures and
expected tables are in `docs/node-development/nodes/programming-python/acceptance/<case>`;
the model receives `values.csv` and the case `.py` file, and the saved code must
equal that file (readback `source_sha256`). The names avoid a standalone
`python` token: the saved package name appears in breadcrumbs, where the UI
code-name guard denies it and the cold return to the scenario cannot click.

Pearson node scenarios: `corr-pairs` (all X/Y × Z/W pairs in native order),
`corr-null` (pairwise NULL deletion and constant field), `corr-age` (300-row
age/pressure business task). Fixtures and independent expected tables are in
`docs/node-development/nodes/research-corranalysis/acceptance`; each model run
receives only its named input CSV and user task. Other coefficients are deferred.
`outlier-sd` и `outlier-iqr` — Редактирование выбросов, detect/keep/keep,
из `docs/node-development/nodes/preprocessing-elimoutlier/acceptance/`
и его `iqr/`. Три CSV в порядке: данные, выбросы, экстремальные значения;
cold сверяет каждый output_port того же узла с отдельным expected.

`n21` — Скользящее окно (`transform.sliding_window` / `lag`): штатный
`docs/node-development/nodes/transform-slidingwindow/acceptance/task.md`, sales.csv,
независимый expected.json; точный порядок строк и полей, все значения, типы и NULL.

`logreg-enter`: Логистическая регрессия, бинарный Enter, `event=yes`, порог 0.8,
32 строки, точные типы/NULL/порядок, CSV/Save/cold. Источник —
`docs/node-development/nodes/datamining-logregression/acceptance/task.md`,
только `data/train.csv` передаётся модели. CSV проверяет независимый
`oracle.py`; холодный порт 0 — отдельный `expected.json` с допуском
вероятности abs=1e-8/rel=1e-10 и точным порядком полей.

`reform-rename-lossy`: Параметры полей, обмен технических имён и меток A/B и
real→integer с потерей дроби в одном узле. Источник —
`docs/node-development/nodes/field-parameters/acceptance/v040/task-rename-lossy.md`,
модели передаётся только `fixtures/reform.csv`; точный порядок полей RowID/B/A/R/S,
типы, значения, метки A/B, CSV/Save/cold. Кэш — отдельным циклом.

`types300` (через `--cases`) требует `--cold`. Только для этого сценария
runner допускает два ограничения нативного CSV writer D76: текст `0` вместо
эталонного отрицательного нуля и ISO-дату вместо полуночи с ненулевыми
миллисекундами той же даты. Ячейки определяются из эталона, остальные значения
проверяются строго, включая большие целые и знак нуля. Допуск нельзя расширить
частным `check_csv.py`. При отличиях CSV и итог имеют отдельный статус
«PASS с ограничением платформы D76», а results/summary содержат количества
`negative_zero` и `midnight_date`. Точный CSV даёт обычный PASS.
Cold сверяет исходный эталон без CSV-допусков; его FAIL всегда даёт итог FAIL.
Ответ модели об ограничениях нативного экспорта проверяется по model.stdout
при составлении отчёта (отдельного машинного oracle для текста ответа нет).

`exports-excel` runs the approved XLSX sink task and cells.csv fixture from
`nodes/exports-excel/acceptance`, retains `output_port:null`, and verifies the
download with that node’s independent ZIP/XML oracle. `--cold` additionally
checks the saved Excel destination/sheet/header/general format and freshly
reads the connected table for native types, values and field order. It does
not overwrite or reexecute the existing file sink. CSV/TSV cases retain their
existing reader and `--csv` cold path.

`acf-series`, `acf-update`, `acf-one`, `acf-eight`: Автокорреляция одной числовой
серии во временной области, ЧАКФ выключена, 4/4/1/8 отсчётов включая лаг 0.
Задания и независимые expected — `docs/node-development/nodes/research-autocorrelation/acceptance`.
`acf-update` заменяет вход того же узла; остальные получают только series.csv.
CSV и cold проверяют весь выход порта 0, порядок полей и лагов, точные Boolean/NULL,
abs=1e-8 только для real, метки через label_any.

`binning-count`, `binning-width`, `binning-frequency`, `binning-frequency-ties`,
`binning-real`, `binning-integer`, `binning-apply`, `binning-retrain`, `binning-holdout`
используют утверждённые task*.md/expected*.json из
`docs/node-development/nodes/preprocessing-binning/acceptance`. Каждый запускается
с отдельными входами, двумя CSV и cold-чтением обоих портов; apply/retrain заменяют
источник того же импорта внутри одного сценария. NULL/пустая строка, типы, порядок
полей и строк точны, Real abs/rel 1e-12.

`smoothing-hp`: Сглаживание HP Lambda=1 для X/R, series → update на прежнем узле,
фиксированный порядок RowID,X,R,Tag,X_S,R_S через autosync=false;
приёмочный комплект `preprocessing-smoothing/acceptance`, ordered CSV/Save/cold.

`date-time-iso` и `date-time-iso-empty`: четыре операции ISO-календаря в «Дата и время»,
утверждённые task-iso-weeks*.md и независимый Python expected из
`docs/node-development/nodes/date-time/acceptance`. Только соответствующий CSV
из fixtures передаётся модели; 13/0 строк, 12 полей в точном порядке, CSV/Save/cold/cleanup.

`date-time-formats`: строковые представления года, даты и времени и свой формат с
числовыми маркерами (%Y %Q %m %d %H %i %s %u) на двух datetime-полях в «Дата и время».
Утверждённые `task-string-formats.md`, `fixtures/formats.csv` и независимый expected из
`docs/node-development/nodes/date-time/acceptance/modes`; модели передаются только
задание и CSV. Порядок полей и строк точный, Raw не разбирается, Keep не меняется,
пропуски остаются NULL; CSV/Save/cold/cleanup. Полночь с миллисекундами в проходном datetime CSV Loginom пишет датой — учитывается как D76 `midnight_date` (LAB-1101), остальные ячейки строгие.

`logreg-forward`, `logreg-backward`, `logreg-stepwise` проверяют нативный отбор
со стандартными критерием и порогами Loginom (Deviance, включение 0.05, исключение 0.1).
Пользовательские критерии и пороги в v0.3.9 не поддерживаются; прежние
информационные/строгий/мягкий сценарии исключены из активного каталога.
Источник — `datamining-logregression/acceptance/task-*.md`, только selection.csv
передаётся модели; полный порт 0 (64×9), независимый MLE/LR oracle, CSV/Save/cold/cleanup.

`colunion-edit`, `colunion-repeat`, `colunion-matrix-regular`, `colunion-matrix-reverse`,
`colunion-matrix-empty-main`, `colunion-matrix-empty-attached`, `colunion-matrix-both-empty`:
Соединение двух таблиц по позиции; утверждённые task*.md и независимые expected
из `transform-coluniondata/acceptance`. Модель получает только задание и выбранные
CSV. Полный CSV, точные типы/значения/порядок, оба Code, Save/cold/cleanup.
Для живой приёмки матрицы разделены без изменения исходных expected:
`colunion-matrix-regular-a/b/c`, `colunion-matrix-reverse-a/b/c` — по четыре
Соединения; `colunion-matrix-{empty-main,empty-attached,both-empty}-{minimum,maximum,main,attached}`
— по три Соединения одного правила длины. Каждая часть имеет собственное
задание, пакет и cold, получает прежние входы и выбирает непересчитанное
подмножество outputs исходной матрицы. Всего 18 частей, 60 матричных выходов;
с неизменёнными edit/repeat — 62 выхода ровно один раз. Лимит модели 1800 с.

`clustering-scale-minus-one-one`, `clustering-scale-zero-one`, `clustering-scale-absolute`:
k-means с нативной нормировкой [-1;1], [0;1] и max-abs соответственно.
Только task и scaling.csv передаются модели. Stdlib oracle вычисляет
преобразования и Lloyd k-means независимо; номера кластеров свободны,
назначения, оба порта, центры в исходных единицах, Distance в нормированных,
порядок полей, типы, CSV/Save/cold и сохранённый NormType проверяются.
Допуски real abs=1e-8/rel=1e-10. Каждый метод меняет raw-разбиение.

`coarse-classes-continuous-manual`: integer/continuous X, ручной разделитель 7,
предварительное квантование выключено, разбиение сохранено без автопересчёта.
Вход `fixtures/continuous.csv` включает X=7; независимый `modes/expected.json`
проверяет его класс 0, все три выхода, типы Variant NULL/real, CSV, Save/cold/cleanup.
IncludeUpperBound — наблюдаемое нативное false, не заявленный параметр.

`coarse-classes-train` и `coarse-classes-apply`: один дискретный Segment,
бинарная Target, автоматические конечные классы. Приёмочный комплект —
`preprocessing-coarseclasses/acceptance`; три CSV в порядке портов 0/1/2,
Save/cold/cleanup. Apply заменяет источник того же импорта, сохраняя обучение.
`factor-pca` и `factor-retrain`: «Факторный анализ», PCA корреляционной матрицы,
K=2, без вращения. Оба порта: 8 строк факторов и 3 строки нагрузок, точные
типы, NULL и порядок полей. `factor-retrain` заменяет источник того же импорта
и переобучает тот же узел. Только task/data передаются модели. Явное
`factor_signs` в expected разрешает один общий знак на фактор в обоих портах;
main использует typed matcher, CSV сверяется с его знаком, cold — тем же matcher.
Без этого поля сравнение остаётся прежним. CSV/Save/cold/cleanup обязательны.
`assnrules-consequents`: train.csv из fixtures/v040, support 50%, confidence 60%,
max_items=3, max_consequents=2, min_lift=0 → 1.2 с явным Teach того же узла.
Четыре CSV в порядке портов 0/1 обоих расчётов; Fraction-oracle генерирует
expected-consequents.json, cold сверяется с двумя итоговыми портами из
expected-consequents-cold.json. Нативный порядок A0/C0/A1/C1, RuleID и NULL
связаны reader до прогонов; модели передаются только task и train.csv.
Save, cold без настройки и cleanup обязательны.

`assnrules-basic` и `assnrules-length`: частые наборы и правила FP-Growth,
поддержка 50%, достоверность 60%, max_items=2; вход Transaction/Item.
Источник — `datamining-assnrules/acceptance` и `length/`; два CSV, Save,
cold обоих портов с независимым Apriori oracle, точными типами/NULL/ID.
`assnrules-retrain` сначала обучает на transactions.csv, затем заменяет вход
на length.csv и переобучает тот же узел; CSV/Save/cold проверяют конечные 0/1.

`enrich-data-left`, `enrich-data-composite`: Дополнение данных, `left`, выход 0.
Только `enrich-data-left` входит в `COLD_COLUMNS_BY_NAME_SCENARIOS`: native
autosync Loginom при cold Execute переставляет `RowID, Key` в `Key, RowID`
(LAB-1853/LAB-1869, `lab1837-b04/enrich-data-left/cold/actual-readback.json:1`).
Для cold создаётся отдельный `expected-cold.json` с `column_order: any`;
имена, типы, число строк, набор столбцов и значения сверяются строго штатным
matcher. Основной expected, CSV и порядок столбцов остальных сценариев сохраняются.
Первый сценарий сохраняет все сочетания двух справочников, меняет данные
первого справочника на том же узле импорта: 8 → 13 → 8 → 13 строк.
Второй использует один справочник и составной ключ Code+Zone.
Точные значения, NULL отдельно от пустой строки, метки, типы, порядок полей
через autosync=false, CSV/Save/cold/cleanup; строки — мультимножество.
Комплект — `docs/node-development/nodes/transform-enrichdata/acceptance`;
модели передаются только соответствующее задание и перечисленные CSV.

`enrich-three-lookups`, `enrich-four-lookups`: Дополнение данных, три и четыре
справочника одного узла (7×6 и 7×7); четвёртый добавляется к тому же узлу после
выполнения с тремя. Задания `task-three-lookups.md`, `task-four-lookups.md`,
ожидания `acceptance/extended/`, CSV `fixtures/extended/`.

`ungroup-shares`, `ungroup-null`, `ungroup-empty`, `ungroup-rounding`: Разгруппировка
по заданным долям, два входа, порт 0. Утверждённые task/expected и независимый
Decimal oracle — `transform-ungroupdata/acceptance`; только task и выбранные
CSV из fixtures передаются модели. Все значения, типы, порядок, CSV/Save/cold/cleanup.

`variables-calculator` uses the approved eight ordered scalar expressions from
`nodes/variables-calculator/acceptance/task.md`: create with limit 100, patch
only limit to 120, freshly execute and Save. Typed variable output 0 and native
configuration receipts establish both states, stable IDs/types and preservation
of unrequested expressions. Stock W1 typed cold execution and cleanup apply.
Only the user task reaches the model; expected values and oracle stay private.

`variables-replace-exact`: точная замена переменных всех четырёх типов, исходный JSON через Калькулятор (переменные). Три полных typed-чтения по 10 переменных: initial, patch только Count, source refresh только Color без перенастройки замены. Проверяются порядок/метки/типизированный NULL, отсутствие каскада, сохранённые пары остальных переменных, Save/cold/cleanup.
`variables-column-union` использует исходный `source.lgp` только с двумя
Калькуляторами переменных. Штатный private package delivery загружает отдельную
копию в каталог назначенной пары до модели; oracle/expected не передаются.
Модель получает исходный task.md и inputs.json. Аудит проверяет два свежих
полных упорядоченных native вывода, patch правого a0, неизменные связи и mapping.
Cold W1 проверяет сохранённый граф, типы, значения и порядок, затем cleanup.

`variables-rows` uses the authored variable Calculator package and approved r02
rows task. Private delivery prepares a new package for each run. The native
three-column output is checked in source order, including each Variant subtype,
civil datetime milliseconds, NULL/empty/FALSE/zero; CSV, Save and independent
cold execution with the same variable edge and confirmed cleanup are required.

`variables-user-real-date`: builtin output 4, real threshold and civil report_date,
typed NULL/empty/zero/false; two business reports before and after patching only
two variables. Task and transactions.csv reach the model; independent stage-0
oracle supplies expected-initial-run/expected-updated-run. Stock typed matchers
check both phases and retained IDs/labels/order/consumers; final two CSVs, Save,
cold typed variable inventory and both reports, package Close and logout apply.

`rest-post-body`, `rest-put-body`, `rest-patch-body`, `rest-delete`: C1 разделён
на импорт → один REST → экспорт, две исходные строки requests.csv на сценарий.
Модель выгружает RequestID/Response с порта 0 без Слияний и JSON-разбора;
HTTP-коды читает отдельно на порту 1. Python oracle и cold matcher rest_echo
сверяют фактический method и точные UTF-8 байты data; DELETE требует data="",
не NULL. Cold проверяет также native port 1: ErrorCode=0, ErrorDesc=OK, HTTP=200.
Только task-<метод>.md и requests.csv передаются модели. CSV/Save/cold/cleanup
обязательны. POST — ≥2 PASS из 3 на одном SHA, PUT/PATCH/DELETE — по одному
PASS с cold; затем n11/r5/r6 по одному на том же SHA (решение LAB-985).
Прежний восьмистрочный methods-body оставлен только как неактивный пример:
в каталоге run-check и required-checks его нет.


`linreg-forward-f` and `linreg-forward-r2` use the approved C1 selection.csv and
Forward task. Independent mode oracle expectations remain private. Both typed
outputs, downloaded prediction CSV, Save, cold execution and cleanup apply.
The C1 adapter supplies the three intrinsic labels already defined by the
production coefficient/prediction output contract. Oracle numeric types, IDs,
values and tolerances remain exact; integer predictors are never relaxed to real.

`linreg-forward-r2-cutoffs`: owner-authorized R² diagnostic with explicit native
entry/removal cutoffs 0/1, unchanged selection.csv and expected/forward-r2.json.

Owner decision after the single 0/1 diagnostic: R² is not supported in this PR.
Its catalog cases remain historical reproductions for the diagnostic SHA;
current C1 acceptance uses linreg-forward-f and pre-effect R² refusal tests.

`linreg-stepwise-f`: C3, исходный task-stepwise.md и только selection.csv.
Stepwise с F, пороги 0.05/0.1; независимый expected/forward-f.json, оба typed
порта, CSV прогнозов, Save, cold без перенастройки и cleanup.


`linreg-categorical`: C11, исходный task-categorical.md и только categorical.csv.
Enter, X numeric и дискретная строковая Category с indicator/reference:first,
видимый нулевой коэффициент опорной A. Неизменённый modes/categorical/expected.json
проверяет оба полных typed порта: 18 прогнозов и 5 строк коэффициентов, повторяемый
Name=Category различается по UniqueValues; у A SE/t/p/границы NULL.
CSV прогнозов, Save, cold без настройки и cleanup — штатные; task/CSV передаются
модели, oracle/expected остаются приватными.

`linreg-summary`: C8, исходный task-summary.md и только design.csv. Enter с
константой и всеми X1/X2/X3. Основной прогон требует свежий полный VariablesForm
из 15 переменных, принадлежащий завершённому исполнению того же узла; существующий
typed matcher проверяет имена, порядок, типы и значения. Третий физический выход
имеет отдельный variable ordinal 0: `read.variable_ports:[0]`, не table port 2.
Native-проба подтвердила форму; oracle изменён только в адресе выхода.
Оба табличных порта, CSV прогнозов, Save, cold без настройки и cleanup обязательны.
Oracle и expected остаются вне рабочего каталога модели.

`linreg-partition-sequential`: C6, Enter на partition.csv, первые 16 строк
обучают, следующие 2 тестовые. Только task-partition-sequential.md и CSV
передаются модели; неизменённые expected.json и oracle остаются в оснастке.
Полные порты 0/1, прогнозы теста 6.5/9.5, CSV, Save, cold без настройки и cleanup.

`linreg-coefficients`: C7, Enter с `linear_regression.statistics:"full"`,
утверждённые task-coefficients.md, design.csv и expected/coefficients.json.
Порт 1 — девять native-столбцов (Name…Y_upperBound), NULL сохраняются;
метки только у Name/Y_coefficients, остальные `label_any`. CSV прогнозов,
Save, cold без перенастройки и Teach, cleanup.



`logreg-apply`: обучение Enter на train.csv, затем замена источника того же
импорта на holdout.csv и применение прежнего узла без Teach. Утверждённый
`datamining-logregression/acceptance/modes/apply/task-apply.md`; независимые
3×8 ячеек, NULL Target/ActualEvent, точные типы и порядок, CSV/Save/cold.

`logreg-coefficients`: Enter на train.csv, полная таблица коэффициентов порта 1,
2×10 ячеек с константой, SE/Wald/p/odds ratio и 95% границами. Утверждённый
`modes/coefficients/task-coefficients.md` и независимый `modes/oracle.py`;
точные имена, типы, NULL и порядок, CSV/Save/cold без перенастройки.

`logreg-lasso`: ручной L1, lambda_lasso=1, утверждённые task-lasso.md и train.csv
из `datamining-logregression/acceptance/modes/lasso`. Неизменённый независимый
oracle.py проверяет полный прогноз 32×8, типы, порядок и NULL. Повтор настройки
и Teach — на том же узле. CSV, Save, cold без настройки/Teach и cleanup — штатные.
Модель получает только задачу и CSV; expected и oracle остаются приватными.

`logreg-elastic-net`: ручной Elastic Net, lambda_lasso=lambda_ridge=1;
утверждённые `modes/elastic-net/task-elastic-net.md` и train.csv из
`datamining-logregression/acceptance`. Независимый неизменённый modes/oracle.py
проверяет весь прогноз 32×8, точные типы, порядок и NULL. Повтор настройки и
Teach — на том же узле; CSV, Save, cold без настройки/Teach и cleanup штатные.
Только задача и CSV передаются модели; oracle и expected приватны.

`logreg-ridge`: ручная Ridge (L2), lambda_ridge=1, все 32 строки train.csv,
повтор настройки и Teach того же узла; прогноз по независимому штрафному
score из `datamining-logregression/acceptance/modes/ridge`, CSV/Save/cold.
Модели передаются только task-ridge.md и train.csv.

`sorting-locale`: импорт modes.csv, сортировка Word и RowID без учёта регистра;
на одном узле сначала compare_with_locale=false, затем true (русская локаль
пользователя). Утверждённый `sorting/acceptance/modes/task-locale.md` и
независимый `oracle.py`: два CSV (первый — бинарный порядок, второй — итоговый
и сохранённый), точные типы, NULL/пустая строка и порядок полей, Save/cold.


`text-export-fixed-width` uses the approved task-fixed-width.md/formats.csv;
`text-export-encodings` uses task-encodings.md/encodings.csv. The unchanged
stage-0 modes/oracle.py compares every downloaded byte, including BOM and final
CRLF. Stock cold reads the saved export input with exact types, values and field
order; fixed width supplies the real .txt file without treating it as CSV,
while the final UTF-16 BE file supplies its decoded CSV header. Cold repeats
the byte oracle for the file passed through --csv. No oracle reaches the model.

`text-export-file-variable` uses `nodes/text-import/acceptance/task-file-variable-export.md`
with only `sales-2026-11-05.csv`. run-check substitutes `{{EXPORTS_DIR}}` with the pair
folder and a run-unique prefix for `report-`, so `overwrite=reject` never meets an older
run. Both downloaded CSV (dates 11-05 and 11-06) must carry the first-stage rows
(`oracle.py --export`: typed rows, header names, LF, no BOM) and come from one Export
whose readback has `file_name_variable=ReportFile`, the resolved destination and a
reject check; no exports.text request may carry a literal destination. Cold reads the
last output and requires the saved filename binding to resolve to the final path.

`factor-auto` uses the approved `modes/task-auto.md`: eigenvalue 1.1 then
variance 90% on the same node, both complete typed outputs after each execution.
Both stages use the unchanged independent `modes/expected.json` and stock
factor-sign matcher. Final two CSVs, Save, cold and cleanup are required.
`factor-cap` uses `task-cap.md`: fixed two trained factors, then output cap one
on the same node, physically one Factor field on both ports. The cap oracle
and stock CSV/cold matcher retain exact types, NULL and field order.
Only task and matrix.csv reach the model.

`grouping-first`, `grouping-last`, `grouping-only`, `grouping-concat`: цикл 3
Группировки из `nodes/grouping/acceptance/modes`. Модель получает только
соответствующий task и modes.csv; независимый oracle остаётся в проверке.
Для concat три последовательных результата одного узла сверяются с тремя
CSV в порядке задания, cold Execute проверяет последнее состояние.
Первое/последнее включают крайний NULL; единственное допускает повторы;
список исключает NULL, сохраняет пустую строку, сортировку и уникальность.
Типы/порядок полей, Save и cleanup проверяются штатными reader/matcher.

`replace-boolean` и `replace-mixed` используют утверждённые task-boolean.md/task-mixed.md
и только fixtures/extended/input.csv из replacement. Независимые expected.json
и expected-mixed.json остаются в harness. Проверяются все 8×5 значений,
Boolean false/NULL, приоритет exact над regex, типы, порядок, CSV/Save/cold/cleanup.

`variables-union-type-refusal`: по решению владельца `variables-union-refusal-reads` ([LAB-1851](mention://issue/01a1ef25-a792-7d35-b096-1c6cd0fdfcb8)) после отказа разрешён только `read_existing_output` / `execution_policy:existing` готовых источников без изменения настроек (finish receipt `settings_applied:false`, `execution_started:false`); изменение настроек/источников и создание узлов остаются FAIL. Для ожидаемого отказа CSV/cold штатно неприменимы, включая запуск с `--cold`.

`variables-union-inputs`: на одном native Соединении сначала два входа, затем
третий, затем удаление только третьей связи. Три независимых Variables Calculator
берут точные имена/метки/типы/значения из modes.json. Полный ordered variable
output 0 после каждого шага; тот же GUID и первые две GUID-пары сохраняются.
Control не подменяется обычным входом. Только task-inputs.md и modes.json
передаются модели; oracle/expected приватны. Save, stock typed cold с точными
сохранёнными связями и проверкой GUID узла, Close/logout обязательны.

`sorting-case`, `sorting-threads`, `sorting-auto`: утверждённые задания
`sorting/acceptance/modes/task-*.md` и modes.csv. Независимый oracle проверяет
оба полных CSV и оба typed-результата на одном узле, порядок, NULL/пустую строку.
Case меняет регистр true→false; threads — максимум 1→2; auto — 2→0.
Cold читает сохранённые ключи и literal максимум, закрывает мастер через Cancel,
затем штатно выполняет сохранённый узел без настройки; Save/cleanup обязательны.

`sorting-variant` uses the approved sorting `modes/task-variant.md` and only
`fixtures/variant-wide.csv`. Scalar Import and Collapse retain all nine rows,
including three NULLs. Frozen `expected-variant.json` is checked against the
independent oracle; two executions of the same Sorting preserve exact native
integer/real/string subtypes, Values/RowID/Names keys and disabled locale/case.
Both ordered full typed outputs and CSVs, Save, cold without configuration and
cleanup are required. Only task and CSV reach the model.

`text-auto-types` и `text-auto-update` (Импорт из текстового файла, цикл 1) используют
задания и expected из `docs/node-development/nodes/text-import/acceptance/extended`.
Модели передаются только задание и `typed.csv` (для update — ещё `typed-update.csv`);
oracle и expected — нет. Проверяются все значения, типы, порядок полей, Save, cold и
cleanup. Для update сравнивается итоговая стадия (`expected-auto-update.json`, Amount real);
сохранение ручного Amount при «Только новые» (`expected-auto-new.json`) в промежуточной
выгрузке run-check не различает — его подтверждает журнал вызова узла.

`ungroup-weights`: Разгруппировка с расчётом долей по всей выборке,
положительные целые опорные веса и повторяющиеся позиции. Только
`task-weights.md` и weights-totals/support.csv передаются модели; независимый
Fraction oracle и expected-weights.json остаются в harness. Оба выхода,
повтор Execute, native типы и порядок, два CSV, Save/cold/cleanup.

`ungroup-seasonal`: Разгруппировка с учётом временных колебаний и сезонности,
постоянная опора. Только `task-seasonal.md`, seasonal-totals.csv и
seasonal-constant-support.csv передаются модели; Fraction oracle
`oracle-seasonal.py` и expected-seasonal.json остаются в harness. Порт 0 без
доверительных границ (исключены в соответствии полей), порт 1 целиком; повтор
Execute, native типы и порядок, два CSV, Save/cold/cleanup.

`ungroup-seasonal-zero` и `ungroup-seasonal-null`: те же штатные проверки двух
портов и CSV, Save, cold Execute без настройки и cleanup. Исходные
`task-seasonal-{zero,null}.md` и соответствующие CSV — единственные входы
модели; наблюдённые expected утверждены решением `v040-scope-expansion`.
Zero проверяет 4/2 строки, null — 0/0 с полной схемой, без подмены NULL нулями.
`ungroup-seasonal-empty-support` и `ungroup-seasonal-empty-totals` проверяют
явный отказ с понятной причиной, Save и cleanup; успешная пустая выгрузка
не считается распределением. Expected отказа фиксируется до прогонов;
CSV и cold для отказа не требуются. Oracle/expected остаются вне модели.

`clustering-gmeans`: утверждённый `v040/task-g-means.md`, только probe.csv.
Автоподбор 2…4 / порог 1 / seed 42 / none, два исполнения того же узла.
Оба typed-порта: точное покрытие входа, Cluster как метка, центры как средние,
Distance из независимой геометрии, точные типы/NULL/порядок, два CSV, Save,
cold Execute с сохранёнными ролями/auto/min/max/threshold/seed и cleanup.
Эталон геометрии из stage-0 oracle остаётся только в оснастке.

В `clustering-gmeans` точный hot-порядок порта 0 —
Cluster/Distance/RowID/X/Y/Txn/Item, точный cold-порядок —
Cluster/Distance/X/Y/RowID/Txn/Item. Последний наблюдён на l1083-g1:
нативное восстановление ставит используемые поля перед сохранёнными ID.
Оба порядка проверяются явно; остальные перестановки запрещены.

`binning-datetime-manual`: DateTime When из modes.csv, count=2, затем ручные
граница 02.01 и Early/Late на том же обученном узле без повторного Train.
Задание task-datetime-manual.md; неизменный modes/expected.json проверяет
146 значений обоих портов, типы/порядок, NULL, два CSV, Save/cold/cleanup.
Модель получает только task и modes.csv; oracle остаётся в оснастке.

`binning-ties-current` использует task-ties-current.md и только fixtures/ties-modes.csv:
frequency, size=4, ties=current, без сумм. Неизменный modes/expected-current.json
проверяет все 156 значений двух портов, типы/порядок, NULL, два CSV, Save,
cold без перенастройки и cleanup. `binning-frequency-ties` проверяет прежний
next по умолчанию; oracle/expected остаются вне модельного контекста.

`binning-auto` и `binning-sd` используют task-auto.md/task-sd.md и только
fixtures/numeric-modes.csv; expected_name=modes/expected-auto.json либо
modes/expected-sd.json, два экспорта. Auto — count=2 без ручных пределов;
SD — ±1 СКО с открытыми хвостами, без округления. Метки меняются на том же
обученном узле без повторного Train. Оба полных порта, точные типы/порядок,
CSV, Save, cold без перенастройки и cleanup проверяются штатно.
Oracle и expected остаются вне модельного контекста.

`replace-keep-variant` — task-result-keep.md и независимый expected-result-keep.json
на том же input.csv: Status выходит Variant, совпавшая ячейка — логическая true,
прочие сохраняют строковый подтип и NULL, Status_Replaced только у совпадений;
typed matcher native reader, порядок, CSV/Save/cold/cleanup.

`clustering-apply`: обучение k=3/none/seed 42 на train.csv, замена источника
того же импорта на holdout.csv, Activate сохранённого узла без Teach.
X/Y допускают integer или real при совпадении типов train/holdout и обоих выходов (решение `clustering-apply-types-consistent`, LAB-1850).
Оба typed-порта, центры (2,2)/(20,2)/(2,20) из stage-0 oracle, расстояния
2/2/2/80, два CSV, Save/cold без настройки, cleanup. Только task-apply.md
и два исходных CSV передаются модели; oracle/expected остаются в оснастке.

`variables-totable-switch` (LAB-1095, «Переменные в таблицу», цикл 1): модель получает `task-switch-run.md`
и `modes.json` (initial/changed; метки равны именам), сама собирает источник и преобразователь columns,
затем переключает тот же узел columns→rows, правит источник, повторяет выполнение и возвращает columns.
Ожидания — `acceptance/modes/oracle.py --write` (`expected-phases.json`, `expected-run.json`); типизированный
аудит журнала `variables-totable-switch.mjs` (тот же GUID узла, связь сохранена, один преобразователь,
свежие выполнения, Variant-подтипы строк). Save, cold без настройки и cleanup — штатные.

`variables-calculator-modes` uses the approved three-expression datetime/intermediate
`task-datetime-intermediate.md`. Only the task reaches the model; modes/oracle.py
supplies the private initial/final W1 expectations. Two typed execution variables
retain civil milliseconds, IDs, types and order; native configuration retains
three expressions, intermediate base and every property except base formula 2→4.
Save, independent cold execution and confirmed package close/logout are required.

`smoothing-haar` and `smoothing-haar-depth2` use the approved Haar tasks and
immutable `preprocessing-smoothing/acceptance/modes` expected tables. Only
`fixtures/wavelet.csv` reaches the model. Depth 1/2, exact RowID,X,Tag,X_S order,
real X_S (abs 1e-8, rel 1e-10), CSV, Save, cold reexecution and cleanup apply.

`outlier-replacement-mean`, `outlier-replacement-median` и
`outlier-replacement-most-probable` используют утверждённые `task-replacement-*.md`
и только `fixtures/replacement-discriminator.csv` узла preprocessing-elimoutlier.
`outlier-quartile-boundaries` использует `task-quartile-boundaries.md` и только
`fixtures/quartile-boundaries.csv`. Неизменённые expected/oracle остаются вне
workspace модели. Штатные проверки сверяют все значения, типы и порядок
полей портов 0/1/2, три CSV, Save, cold без перенастройки и cleanup.
Регрессии detect: `outlier-sd`, `outlier-iqr`.

`variant-reader-collapse` — task-collapse.md + mixed.csv общего Variant reader;
expected-collapse.json пишет `oracle.py --write` из `cases.collapse`. Values
сверяются по cell_type и value (NULL, пустая строка, false, 0 различаются),
порядок, CSV/Save/cold/cleanup. Модели — только task и CSV. Замена Variant
проверяется принятым `replace-keep-variant`.

`colunion-third-determining`: `transform-coluniondata/acceptance/v040/task-third-determining.md`,
три CSV из `v040/fixtures`, один экспорт и `expected-third.json` (одна строка).
`col_union_settings` требует readback `row_count=input`, `determining_input=third`,
`padding=null` на том же узле до Save; cold читает сохранённые настройки через
production `readColUnion` и отменяет мастер без применения изменений. CSV без
этого аудита не даёт PASS: `minimum` возвращает ту же строку.

`coarse-classes-frozen-zero` uses task-frozen-zero.md and only train.csv plus zero-frequency.csv from preprocessing-coarseclasses/fixtures. The independent modes/expected-frozen-zero.json checks three full ordered outputs, CSV, Save and cold. The same Import and Coarse Classes node must be retained with a locked partition during retraining; reopen readback checks IsLocked before execution.

`outlier-replacement-limit`, `outlier-delete`, `outlier-constant`: edit E2.
Утверждённые task-replacement-limit.md/task-delete.md/task-constant.md из
preprocessing-elimoutlier/acceptance; только replacement-discriminator.csv
для limit, policies.csv для остальных из fixtures. Независимые expected/oracle
модели не передаются. Limit SD с множителями 1/2: RowID 8, X=4.463921244845127
с допуском 1e-10; delete: семь строк порта 0; constant: обе политики -7.
Для limit выбран replacement-discriminator.csv: он различает границу по нормальной выборке и по всему входу; task-limit.md/policies.csv остаются отдельным примером.
Полные typed-порты 0/1/2, три CSV, Save, cold без перенастройки и cleanup.

`smoothing-db2`, `smoothing-db2-depth2`, `smoothing-coif1`, `smoothing-cdf97`,
`smoothing-db2-zero`, `smoothing-cdf97-reflect`: утверждённые task-*.md и
expected-*.json из preprocessing-smoothing/acceptance/modes. Только wavelet.csv
передаётся модели. Все 8 строк, RowID,X,Tag,X_S, real abs 1e-8 / rel 1e-10,
CSV, Save, cold без перенастройки и cleanup; CDF сохраняется без order.

`colunion-third-repeat`: утверждённый `transform-coluniondata/acceptance/v040/task-third.md`,
три CSV из `acceptance/v040/fixtures`, maximum/repeat, полный mapping семи полей.
Stock CSV, Save, cold без перенастройки существующего узла и cleanup.
Oracle/expected остаются вне контекста модели. Регрессия: `colunion-edit`,
`colunion-repeat`, `union-auto-match`.

`linreg-elastic`: C10, утверждённая независимая точка (1,3) на shifted.csv.
Только task-elastic.md и CSV передаются модели; frozen KKT oracle из
8c1b6ac415645227d8977c3d9f7d3194e7e9b4b2 остаётся приватным. Оба typed-порта,
прогнозный CSV, Save/cold без перенастройки и cleanup; abs=1e-8, rel=1e-10.

`assnrules-recommend`: обучение и повторное выполнение того же узла на
`fixtures/v040/recommend-train.csv`, max_items=2, одно следствие, lift=0.
Только `acceptance/v040/task-recommend.md` и CSV передаются модели.
Независимый `oracle.py --check` проверяет правила и рекомендации порта 2,
совпадающий RuleID, все native поля, типы и порядок; два CSV, Save/cold/cleanup.

`assnrules-holdout`: `task-recommendations.md`, только recommend-train.csv и
recommend-holdout.csv из fixtures/v040. Oracle сохраняет правила train и
проверяет H1→B (.75/.75/1); переобучение holdout даёт ноль правил.
Аудит требует обучение и apply одного GUID, без повторного Train;
оба полных typed-порта 1/2, два CSV, Save, cold без настройки и cleanup.

`logreg-weights`: Enter с частотными весами Real, 32×9 полных значений.
Только утверждённые task-weights.md и weighted.csv передаются модели;
независимый modes/oracle.py и expected.json остаются в harness.
Weight сохраняется в прогнозе, не используется как фактор. CSV/Save/cold/cleanup.


`assnrules-exclude`: train.csv из fixtures/v040, support 50%, confidence 60%,
lift 0, max_items=3, max_consequents=2, исключение поддержки >90%.
Только task-exclude.md и train.csv передаются модели. Экспортируются два CSV: наборов и правил.
Основной прогон строго проверяет наборы и правила (3/2); cold — сохранённые
флаг исключения/порог 90 и правила B→C/C→B. После Save/Open Loginom 7.4.2
без Teach возвращает исключённый одиночный набор; число наборов в этом cold
не сверяется (решение владельца 12.11). Остальные сценарии сохраняют строгий cold.
Save/cleanup обязательны; expected-exclude*.json генерируются oracle.py --write-exclude.
Вспомогательный вход и отбор выбранных элементов не входят в сценарий.

`supernode-calc` uses the approved control-supernode/acceptance/task.md and only
input.csv/replacement.csv. Stock typed output and CSV matchers check the complete
ordered external output 0 (5×6, then 3×6), exact field order/types and Real abs/rel=0.
The node audit checks retained Import/container/Calculator/boundary GUIDs and a
normal NW1 observation of InputNode → Calculator → OutputNode. Cold enters and
leaves through the production NW1 adapter, observes that graph, then executes the
saved parent with stock typed reads and cleanup. No settings are reapplied.
Oracle and expected JSON remain private. Empty input is outside this scenario.

`loop-pages-offline` and `loop-pages-rest` use the frozen control-loop kit and only
fixtures/pages.csv. A same-workflow Supernode is the live body; one fixed-size
group (one row) runs sequentially, all optional Loop flags off. Offline requires
explicit Calculator output mappings in PageNo/Limit/Skip/LastIndex order; REST
keeps RequestID=0 per iteration and the exact 98-byte httpbin response including
its final LF. Both require full typed reads, CSV, Save, cold execution without
configuration and confirmed cleanup. Only task and CSV reach the model; oracle
and expected remain private. Regression: supernode-calc and rest-get-plain once.

`supernode-vars` uses control-supernode/acceptance/variables/task.md without input
files. Its independent oracle checks the original Page=99, Limit=2 body: Skip=198,
exact integer Skip/Page/Limit order, full typed output and downloaded CSV.
The existing Supernode audit requires InputNode variable links to both converter
and Calculator, converter table → Calculator → OutputNode, and retained integer
definition IDs/values and input-port GUID across Save/cold. Only task reaches
the model; no Loop or XML oracle is involved. Cold uses owned port inspection
with Close, then stock execution/export checks and confirmed package/logout cleanup.

`logreg-partition-sequential`: утверждённый `modes/partition-sequential/task-partition-sequential.md`
и только partition.csv. Enter, первые 50% train / следующие 50% test, без валидации.
Независимый неизменённый modes/oracle.py проверяет прогноз 64×10, типы,
порядок и NULL; Split/Fold не факторы. Сводка порта 2 в expected не входит;
размеры выборок доступны в configuration.partition. CSV/Save/cold без Teach
и cleanup штатные. Только task и CSV получает модель; oracle/expected приватны.

Решение владельца 16.11 `logreg-partition-csv-by-name`: только CSV сценария
`logreg-partition-sequential` сравнивается по техническим именам независимо
от порядка колонок (`CSV_COLUMNS_BY_NAME_SCENARIOS`). Native порт0 при первом
выполнении сохраняет RowID,X,Target, а после reopen+apply — X,Target,RowID
(E:973/974 и F:1103/1104 против E:1505/F:1631). Набор и число колонок,
значения, строки и их порядок, NULL и существующие проверки типов остаются
строгими. Дубли/пропавшие/лишние имена и другие значения отказывают.
Typed port/cold expected и oracle неизменны; остальные сценарии сохраняют
свои прежние правила порядка CSV. Это не D76-исключение значений.

Решение владельца 16.11 `logreg-kfold-csv-by-name` добавляет только
`logreg-validation-kfold` в тот же список: первое выполнение сохраняет
RowID,X,Target, после переоткрытия — X,Target,RowID. CSV сверяется по
техническим именам; значения, типы, число строк и набор столбцов строго.
Порядок в cold строго по неизменённому expected; oracle не меняется.

`logreg-partition-column` (решение владельца `logreg-c6-boolean-split`, 16.11):
только `partition-column/task-partition-column.md` и `data/partition.csv`.
Split Boolean: false обучает, true тестирует; Split/Fold не факторы.
`modes/oracle.py --check` проверяет обновлённый expected: прежние числа,
64 строки, Boolean Split, конец порядка Note,Fold,Split. Сводка не критерий.
Для native-перестановки warm/reopen сценарий включён в
`CSV_COLUMNS_BY_NAME_SCENARIOS`; только CSV сравнивается по именам,
значения/типы/набор полей строго, cold-порядок строго. Штатные Save/cold/cleanup;
oracle/expected модели не передаются.

`logreg-validation-kfold`: неизменённые `modes/validation-kfold/task-validation-kfold.md`
и validation.csv, Enter без нормализации, 100% train, K-fold/3/Последовательный.
Помимо полного CSV и штатных typed/cold проверок обязательны readback
folds/sampling и независимые native ValidationSamples=32/ValidationPartitions=3
из VariablesForm после Teach, привязанные к его execution_id. Cold проверяет
сохранённые настройки без применения/Teach и строгий порядок expected.
Полная сводка порта 2 и её метрики в expected не входят; только task/CSV
передаются модели. Save, cold и cleanup штатные.


`loop-for-offline` and `loop-for-rest` use the frozen control-loop FOR tasks and
expected-for-{offline,rest}.json with no input files. Only the task reaches the
model. Sequential literal count=3 substitutes the saved Page definition 99 with
0/1/2; Limit remains 2 and native integer IterationId is last. Both require full
typed output, downloaded CSV, Save and cold execution without configuration.
The private audit observes the variable boundary GUID/definition IDs, local
converter/Calculator links (and REST when present), saved FOR and identifiers;
cold compares those identities after opening the saved package. Regression:
loop-pages-offline, loop-pages-rest, supernode-vars, supernode-calc, rest-get-plain.


`node-delete` (LAB-1721): approved `graph/node-delete/acceptance/node-delete/task.md`
and only sales.csv. Four nodes Import → Row Filter «Крупные продажи» → Sorting →
Export; the user then asks to delete the filter, reconnect Import to the same Sorting
and export all rows. Exactly one verified `loginom_dock_node_delete` (SUCCEEDED,
output.status deleted, no AMBIGUOUS), frozen sorted six-row CSV, Save, cold with
`absent_node_types:["transform.filter_data"]` and stock cleanup.

`node-delete-refused` (LAB-1721): approved `node-delete-refused/task.md` and only
numbers.csv. The user asks to delete a JavaScript node while its 60-second (below the 120 s default execute budget)
execution runs. Every deletion reply must be NOT_APPLIED with effect_possible:false
and at least one `NODE_OPERATION_RUNNING`; the node stays, its CSV, Save, cold and
cleanup use stock checks. Expected/oracle never reach the model.
