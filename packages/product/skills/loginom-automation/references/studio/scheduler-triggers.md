# Scheduler triggers and task variables

Use `dock_scheduler_triggers` in a prepared Studio 7.4.2 workspace. First use
`dock_scheduler_jobs` to open the scheduler and locate the exact visible task.
Pass `operation_id`, `document_id`, `workflow_id`, `command`, and
`jobs: [{user_name, guid}]`. The owner must be the authenticated user. Expand the loaded tree if needed.
For `return`, omit `jobs`.

- `inspect_triggers` reads the four editor tabs and closes the editor. Read
  `triggers.main`, `schedule`, `dependencies`, `startup`, `variables`, and
  `execution` before deciding what to edit. It reports destination selector
  availability and OpenID button visibility. A disabled task may show a null
  `schedule.next_start_time`.
- `list_predecessors` returns the complete available choices as `Guid` and
  `DisplayText`, plus `current_task_available`. It discards its temporary row.
- `list_dest_variables` returns `Index, Name, DisplayName, DataType, Value,
  Selected`. Pass `refresh: true` to reload. An empty package path can disable
  the selector with `SCHEDULER_DEST_VARIABLES_UNAVAILABLE`.
- `edit_triggers` edits the supplied sections in a single draft and applies
  the task definition. `cancel_edit_triggers` tests the same draft actions and
  discards them. Both reopen the task to verify its state, including neighboring
  fields and the next start. Large edit receipts may omit transient UI metadata.
  Use a fresh operation ID for each request.
- `return` reactivates the prepared scenario.

## Schedule and startup

Pass `schedule` with the fields to change. Dates are ISO timestamps. An offset
sets an absolute instant. A timestamp without an offset uses the browser zone,
returned as `browser_timezone`. Use null to clear a date. Set `repeat: false`
for one start and `start_if_missed: true` for catch-up. Clearing the start
disables both switches. Set `period_count` and `period_type` for a repeated
start. Codes 1–7 mean milliseconds, seconds, minutes, hours, days, weeks, and
months. The minimum count is 10 for milliseconds and 1 for other units.

In `schedule.filters`, pass `collapsed` to exercise panel collapse/expand.
Use `time: {start, end}` with local HH:MM or HH:MM:SS. An overnight window
such as 22:00–06:00 is valid. Clear both ends with null. Time filters are
available through hours, disabled for days, and the panel is hidden for weeks
and months. `SCHEDULER_FILTER_UNAVAILABLE` means the draft was discarded.

Use `days_of_week` with `mon` through `sun` or `btnMonday` through
`btnSunday`, `days_of_month` with integers 1–31, and `months` with 1–12.
Each group accepts `select_all` or `deselect_all`. Set `last_day_of_month`
separately, even for bulk day selections. Panel collapse is a UI state.
At the top level, `startup` sets the task's start-on-server-startup switch.

## Completion dependencies

Pass an ordered `dependencies` array with one or more commands.

- `{op:"add", predecessor_guid, statuses:[3,4,5]}` adds a link. Supply the
  actual set of statuses. 3 means completed, 4 cancelled, and 5 error.
- `{op:"update", index, predecessor_guid?, statuses?}` changes that row.
- `{op:"move_up", index}`, `{op:"move_down", index}`, and
  `{op:"remove", index}` use the grid's current `Index`.
- `{op:"replace_all", entries:[{predecessor_guid,statuses}]}` replaces the
  links in order. An empty array removes all links.

The tool finishes editing by leaving the cell and checks the stored status
array and mask. Read `validation` and `self_reference` to distinguish a
missing, deleted, or self predecessor. On enabled tasks the tool refuses
self links, cycles, and predecessor chains it cannot prove. Keep every
predecessor in the chain visible in the scheduler tree during the edit.

## Task variables

Pass an ordered `variables` array. Address a row by the exact `Name` or
current `Index`.

- `{op:"select_dest", names, refresh?, cancel?}` chooses the exact destination
  names. In place of `names` use `selection` with `select_all`,
  `deselect_all`, or `invert`. `cancel: true` discards the selector draft.
  An empty selection disables Apply.
- `{op:"add", name, name_source?, data_type?, is_null?, value?}` creates a row.
  `name_source:"destination"` selects a name from the editor picker.
- `{op:"edit", target, name?, data_type?, is_null?, value?}` changes one row.
  `{op:"edit_multi", targets, data_type?, is_null?, value?}` requires a
  common `value` or `is_null: true` for at least two rows. Names stay unchanged.
- `{op:"filter", value:"part of name"}` filters rows. Use null to clear it.
  Address filtered rows by exact visible name. Review `filters[].after.hidden_selection`
  for rows still selected outside the visible set.
- `{op:"move_up", target}`, `{op:"move_down", target}`, and
  `{op:"remove", target}` operate on a single row.

Set `is_null: true` alone for a missing value (DataType 0, Value null).
Types 1–5 mean Boolean, DateTime, Float, Integer, and String. Preserve false,
0, and empty text as values. Use ISO text for DateTime. Blank names, spaces,
and case-insensitive duplicates are refused. Destination display names can
persist even when Studio returns a null destination type on reopening.

## Apply and verify

Avoid active millisecond repetition and active repetition under 10 seconds
unless the seconds schedule has an end within 60 seconds of its start. The
tool refuses unsafe active triggers with `SCHEDULER_TRIGGER_UNSAFE`. For an
enabled task with Save package checked, adding or changing triggers requires
`allow_save_package: true` and explicit user intent for the future writes.
The edit itself applies the task definition with `package_saved: false`.

`SCHEDULER_APPLY_REFUSED` means Studio refused the draft. For an ambiguous
Apply, inspect the receipt and task before any further edit. To establish
actual execution, correlate the exact task, session, outcome and independent
output using the scheduler execution tools and an isolated control task.
