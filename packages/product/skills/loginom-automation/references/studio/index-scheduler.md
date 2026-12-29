# Studio Operations: Scheduler

Operations for scheduled task definitions, execution/sessions/history, and triggers/task variables.

| Area | Reference |
| --- | --- |
| Scheduler jobs | [Browse and manage scheduled task definitions](scheduler-jobs.md) |
| Scheduler execution | [Manage execution, sessions and history](scheduler-sessions.md) |
| Scheduler limits preview | [Check limits in an owned task draft](#limits-preview) |
| Scheduler triggers | [Inspect and edit schedules, completion events, startup and task variables](scheduler-triggers.md) |

## Limits preview

Call `dock_scheduler_jobs` with `command="open"`, then `command="list"`, to obtain the exact owned `job: {user_name, guid}`. Omit `entry_source`. Pass the current `document_id`, `workflow_id`, a fresh `operation_id`, and one mode to `dock_scheduler_preview_limits`.

| Mode | Draft check |
| --- | --- |
| `history_count` | SCHED-155. Pass `input` as a string, including `""`, `"0"`, `"-1"` or `"2147483648"`. Read `number.raw`, `number.value`, `number.valid` and `number.errors` after blur. |
| `timeout_toggle` | SCHED-163/167. With the timeout disabled, enable it and read the default hour and availability of both controls. With an enabled five-minute timeout, verify both controls become unavailable and that re-enabling retains 5 minutes. |
| `timeout_count` | SCHED-165. Pass literal `input` such as `"1,5"` and optionally `unit` (2 seconds, 3 minutes, 4 hours, 5 days). Read the number and validation after blur. |
| `blank_timeout_refusal` | SCHED-166. Explicitly request the modal rejection on a writable prepared workspace and an owned task with an enabled timeout. Omit `input` and `unit`. The probe attempts one Apply only after confirming the blank field and other settings, acknowledges the exact timeout error and verifies zero in the open form. Stop on an ambiguous result and inspect Studio. |

A successful preview cancels its draft and reopens the same task to verify the original settings. Field rejection in a count preview is reported in `number.valid` and `number.errors`.

Use [the execution commands](scheduler-sessions.md) for SCHED-147/160/164/168/169. `inspect_execution` reads stored settings. `edit_execution` applies the explicit skip-overlap flag, deactivation mode, timeout count or unit. Applying a disabled timeout resets its pair to one hour. `cancel_edit_execution` checks discarding a change to valid integer settings, such as changing a saved second to three days.
