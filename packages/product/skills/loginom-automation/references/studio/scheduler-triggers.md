# Scheduler triggers and task variables

In prepared Studio 7.4.2, use `dock_scheduler_jobs` to open and list tasks.
Pass `operation_id`, `document_id`, `workflow_id`, `command`, and exactly one
owned task in `jobs: [{user_name, guid}]`. Use a fresh operation ID per request.

- `inspect_triggers` reads main settings, schedule, dependencies, startup,
  variables, execution, destination selector and OpenID button availability.
- `edit_triggers` applies supplied sections of one task draft.
  `cancel_edit_triggers` exercises the draft and discards it. Both reopen to
  verify the task. Oversized edits omit transient UI metadata.
- All three report `triggers.default_editor_tab` as `main`, `triggers`,
  `variables`, or `execution` before tab traversal. If Triggers opened, read
  `default_trigger_tab` (`schedule`, `dependencies`, `startup`). If schedule
  filters opened, read `default_filter_tab` (`time`, `days_of_week`,
  `days_of_month`, `months`). A disabled task can have null next start.
- `list_predecessors` returns all choices (`Guid`, `DisplayText`) and
  `current_task_available`, then discards its temporary row.
- `list_dest_variables` returns `Index, Name, DisplayName, DataType, Value,
  Selected`. Pass `refresh: true` to reload. An empty package path can cause
  `SCHEDULER_DEST_VARIABLES_UNAVAILABLE`.
- `return` reactivates the prepared scenario. Omit `jobs`.

## Schedule and startup

Dates and DateTime variables use whole-second ISO timestamps (.000 is valid).
Without an offset, the browser time zone applies (`browser_timezone`).
Clear dates with null. `repeat: false` clears an existing end unless the
request supplies `end_time`. Clearing the start disables repeat and
`start_if_missed` (catch-up). To restore repetition, set a start, `repeat: true`,
and the period. Codes 1–7 are milliseconds, seconds, minutes, hours, days,
weeks, months. Minimum count is 10 for milliseconds, otherwise 1.

Use `schedule.filters.collapsed` to exercise panel collapse/expand.
Set `time: {start, end}` in local HH:MM or HH:MM:SS. Overnight windows are
valid. Clear both ends with null. A single bound causes
`SCHEDULER_APPLY_REFUSED`. Time is disabled for days, and all filters are
hidden for weeks and months (`SCHEDULER_FILTER_UNAVAILABLE` if edited).

Pass `verify_period_round_trip: true` on `cancel_edit_triggers` with an hourly
schedule and both bounds set in the task or draft. `period_round_trip` confirms
Time is disabled at days, filters are hidden at weeks, and both bounds return
at hours. The editor closes by Cancel.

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

The tool verifies the status array and mask after leaving the cell. Read
`validation` and `self_reference` for missing, deleted, or self predecessors.
Enabled tasks reject self links, cycles, and unverified chains. Keep every
predecessor visible in the scheduler tree.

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

Set `is_null: true` alone for DataType 0, Value null. To restore a value, set
`is_null: false`, `data_type` and `value`. Types 1–5 are Boolean, DateTime,
Float, Integer and String. Studio may store whole Floats as Integer. False,
0 and empty text are values. Destination labels may persist with a null
destination type. Incompatible destination types, invalid values, blank
names, whitespace and case-insensitive duplicates are refused before Apply.

## Apply and verify

Avoid active millisecond repetition and active repetition under 10 seconds
unless the seconds schedule has an end within 60 seconds of its start. The
tool refuses unsafe active triggers with `SCHEDULER_TRIGGER_UNSAFE`. For an
enabled task with Save package checked, adding or changing triggers requires
`allow_save_package: true` and explicit user intent for the future writes.
The edit itself applies the task definition with `package_saved: false`.

`SCHEDULER_APPLY_REFUSED` includes the validation reason. For ambiguous Apply,
inspect the receipt and task before editing again. Verify actual execution
with the task, session, outcome and independent output of an isolated task.
