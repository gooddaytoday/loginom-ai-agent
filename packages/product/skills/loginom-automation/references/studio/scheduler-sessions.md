# Scheduler execution, sessions and log

Prepare the intended Studio 7.4.2 workflow. Pass its `document_id` and
`workflow_id` and a unique `operation_id` to each tool. From the scenario tab,
first call `dock_scheduler_jobs(command:"open")`, then
`dock_scheduler_jobs(command:"list")` for exact `{user_name, guid}` addresses.
Omit `entry_source` on `open`/`list`. Calling `list` directly from the
scenario tab returns an error. Use the addresses with
`dock_scheduler_sessions` or `dock_scheduler_run`. See
[the scheduler jobs guide](scheduler-jobs.md). Commands that change a job
or session require the signed-in owner. Use `return` to restore the
prepared scenario tab, including a nested workflow node.

## Sessions and history

Call `dock_scheduler_sessions` with a `command`.

- `show_details`, `hide_details`, `panel_state` report visibility, height,
  minimum height, and the active tab (`active` or `log`).
- `list_active`, `list_log` accept `jobs` with 1–8 addresses or
  `root:true` for all visible jobs. The default is the root. A multi-job
  history read walks individual server scopes in request order.
  `list_log` and `sort_log` default to 25 entries (one server page).
  Set `limit` (1–500) or `max_pages` (1–20) to override that default.
  Interpret an empty list as zero only when `complete:true`.
  `total_observed` counts returned records. `store_total` is the server
  count when available. `truncated:true` means the result is partial.
- `sort_active` takes `property` (`colActiveJobCaption`,
  `colActiveSessionID`, `colPercentCompleted`, `colActiveStartTime`,
  `colActiveProcessTime`) and `direction` (`ASC` or `DESC`). Use
  `property:null` to clear the sort. Progress and stop columns have
  no sort.
- `sort_log` uses server order for the root or one exact job. Use
  `colLogJobCaption`, `colLogSessionID`, `colStatus`, `colErrorMessage`,
  `colLogStartTime`, `colLogFinishTime`, or `colLogProcessTime` with
  `ASC` or `DESC`. The history's selection mode is `SINGLE`.
- History status 3 means completed, 4 means canceled or timed out, and 5
  means error. A record with `SessionID:-1`, `Status:0` is a
  `skipped_overlap`. It represents a skipped start. `missing_job:true`
  identifies a log entry whose definition is absent.
- `inspect_error` accepts `entry_guid` or `job_guid` plus `session_id`.
  It reads expanded details, including for deleted jobs, and closes the
  dialog. An empty message gives `SCHEDULER_ERROR_DETAILS_UNAVAILABLE`.
- `go_to_job` takes `job_guid`, `session_id`, and optionally
  `source:"active"` or `source:"log"` (default). Deleted definitions
  return `SCHEDULER_JOB_DELETED`.

## Stop or delete

- `stop_session` takes a positive `session_id` and either `job_guid` or one
  owned `jobs: [{user_name, guid}]` address. If both are given, the GUIDs must
  agree. After the row's stop icon is clicked, the tool checks that the
  session leaves ActiveSessions and searches the job's LogEntries for the
  exact session, including history beyond the listing limits.
  `final_status:4` yields `canceled:true`. A finish (3) or error (5) yields
  `canceled:false`.
- `stop_jobs` confirms stopping sessions for the exact `jobs` selection.
  `cancel_stop_jobs` presses «Нет» and reads the active scope again.
- `delete_running` requires `jobs` and an explicit `mode`.
  `delete_and_stop` removes definitions and stops their running sessions.
  `delete_only` removes the definitions while allowing sessions to continue.
  `cancel` backs out of the dialog. Historical records can remain after
  deletion. Use the root history to inspect them.
- `stop_jobs` and `delete_and_stop` require a fresh, complete ActiveSessions
  snapshot with every targeted job absent. An unconfirmed stop returns
  `AMBIGUOUS / SCHEDULER_SESSIONS_UNCONFIRMED`.

## Execution settings

Use `inspect_execution`, `edit_execution`, or `cancel_edit_execution` with
one owned job in `jobs`. For edits pass only the fields to change.

| Field | Values |
| --- | --- |
| `skip_overlapped_execution`, `teach`, `save_package` | Booleans. Turning off `teach` leaves `save_package` independent. |
| `stop_timeout_enabled` | Boolean. A saved disabled timeout resets to 1 hour. |
| `stop_timeout_count` | Integer 1–2147483647. |
| `stop_timeout_unit` | 2 seconds, 3 minutes, 4 hours, 5 days. |
| `history_count` | Integer 0–2147483647. |
| `deactivate_upstream_on_completion` | 0 package default, 1 enabled, 2 disabled. |

Setting `save_package:true` requires explicit `allow_save_package:true`.
When all requested values already match, `edit_execution` closes via Cancel,
verifies the persisted values, and returns `changed:false` without Apply.
Cancel reopens the editor to verify the original values. Apply reopens it
to verify the requested and neighboring values. A validation refusal
returns `SCHEDULER_APPLY_REFUSED` after closing the message and canceling
the form.

## Manual launch

Call `dock_scheduler_run` with 1–8 exact `jobs`. Confirm that the user
requested the launch and any external outputs it can write. Every job
must be owned and enabled. A job that may save its package requires
explicit `allow_save_package:true`. A launch can change server state and
the package, so use the tool only after agreeing on those effects.

`wait_for_session_ms` (0–10000) bounds optional follow-up observation.
The result includes before/after last-start timestamps, newly observed
active sessions and history. `execution_proven_by_outputs:false` always
holds. Verify actual outputs separately, and inspect the original
operation before deciding how to proceed after an uncertain launch.

Use owned disposable jobs and packages when testing. Permissions, the
global retention policy, dispatcher, BatchLauncher, server pool and load
require separate environments and evidence.
