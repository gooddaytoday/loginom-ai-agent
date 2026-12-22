# Studio collaboration session

Use `document_id` and `workflow_id` from the prepared Studio 7.4.2 workflow and a fresh `operation_id`. Both tools work from writable and read-only packages. They return to the prepared workflow after inspection.

## `dock_collaboration_autosave`

- `read` reads the timer, displayed period, period-field availability, toolbar pressed state and validation. When `button_available: false`, the timer state is unknown for this login.
- `configure` takes `enabled` and optional integer `period_minutes` from 1 through 35000. `apply` defaults to true. Use `apply: false` to test and cancel. Check the returned values after Studio reopens the panel. Disabling the timer can reset the period displayed by Studio.
- `recovery_files` reads file metadata next to the saved package. `files` lists existing `.lgp`, `.lgp.autosave`, `.~lgp` and `.~autosave` files with size and modification time. A draft gives `AUTOSAVE_UNSAVED_DRAFT`. This operation never restores or deletes a file.

## `dock_collaboration_workspace`

- `inspect_state` reports open packages by path and their active, persisted, read-only, modified and running states. It also reports available package and user menu commands, toolbar buttons, toasts and visible standard storage roots. Set `dismiss_read_only_toast: true` only to dismiss the standard warning about opening a package for reading.
- `inspect_publish` observes the Web Services page and its current command availability. `can_publish` describes the Add control for this login. The operation never adds or updates a publication.
- `inspect_password_dialog` observes input metadata and cancels. `probe_focus: true` checks the HTML read-only state after focusing the first new-password field. Never collect or supply password values.
- `inspect_library_candidates` reads the list of open packages in the Add Package Link dialog and cancels. Candidates with `selectable_path: false` did not offer a file path. No link is added.

## Explicit Save All

Call `save_all` with `confirm_save: true` **only when the user explicitly asks to save all open packages**. The preflight rejects the entire request if any package is running or any draft has no saved path. Studio skips read-only packages. Report `saved_packages`, `skipped_read_only_packages` and relevant `notices`. `package_saved` is true only when at least one save was confirmed.

For an ambiguous receipt, inspect the original `operation_id` and current Studio state before taking another action. Never repeat an unconfirmed Save All.
