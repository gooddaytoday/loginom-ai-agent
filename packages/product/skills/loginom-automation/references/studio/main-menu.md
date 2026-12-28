# Studio main menu, Navigator and address bar

Use `dock_main_menu` in a prepared Studio 7.4.2 web session. Every call takes
a new `operation_id`, the prepared `document_id` and `workflow_id`, and the
exact active `tab_tid` (for example `MF;cntMain;cntWorkspace;Workspace;t.br;tb-1`).
After navigation use the returned `tab_tid`. Before editing or saving a
different workflow, prepare that workflow and observe its graph.

- `inspect` reads toolbar and open panel controls, console, breadcrumbs, history,
  Save and Share. `toolbar_width` takes `expanded`. `toolbar_resize` drags the
  expanded splitter to the requested `width_px` and verifies the width, panel
  and console state. `inspect` returns the stored width and preference state.
- `panel` takes `panel: "app" | "packages" | "navigator"` and `open`.
  `processes` takes `open` and verifies console visibility and the toggle.
- `section` takes `target: "home" | "web_services" | "scheduler" | "files" |
  "admin" | "about"`. `about` also returns edition and version. `close_about`
  closes the verified active About tab. Use `external` with `external_page:
  "help" | "forum"` from the open app panel to verify a new browser tab.
- `dock_main_menu_lifecycle(lock)` requires `confirm_lock: true` and an explicit
  lock request. The lifecycle tool is available in interactive profiles without
  automatic package shutdown; a user can unlock the same browser session.

## Package menu

`package_dialog_cancel` takes `dialog: "create" | "open" | "save_as" | "address_save_as"`. It enters
the matching file dialog, checks its action and uses Cancel. The Save control
in the address bar may open Save As on a read-only package. The
`address_save_as` mode requires that active prepared read-only package.

`package_close` takes the exact prepared personal `package_path` and
`close_mode: "cancel"` to keep a modified package open. Use the lifecycle tool
for `close_mode: "clean" | "discard"`, only on explicit request for that file.
All modes require a persisted writable package with no running nodes. With
a selected storage binding the package must be in its assigned package directory.
`discard` selects “Не сохранять” on the confirmation naming that package.
`tree_close` uses the same guards and also takes the exact package `path` in the
open Navigator. A draft can close without a prompt. For Ctrl+Create Draft from
`Начало`, use the lifecycle command `create_draft_control` with
`confirm_create_draft: true` only on request. Prepare the new draft before editing.

For real package creation/opening use `loginom_dock_prepare` and the existing
package opening flows. Use `package.save_checkpoint` or `package.save_as`
only for an explicit save request. For Save All and package state, use
[Collaboration session](collaboration-session.md) and its existing safeguards.

## Navigator

Open `panel: "navigator"` first. `path` and `destination` are arrays of exact
labels beginning with `"Сервер"`, for example `["Сервер","Пакеты"]`.
`tree_inspect` lists rendered rows and the native selection.

- `tree_context` reads the commands for one path and dismisses its menu.
  An enabled action is an availability observation.
- `tree_expand` takes `path` and `expanded`. `tree_expand_to` also takes the
  exact descendant `destination` used to confirm expansion or collapse.
- `tree_route` takes a target `path`, expected breadcrumb `destination` and
  `route: "show" | "configure" | "views"`. It verifies the reached address.
- `tree_ports` takes `path`, `open`, and the exact descendant port path as
  `destination`. It checks the rendered port and native filter state.
- `tree_form_cancel` takes `path` and `form: "link" | "publish" | "visibility" |
  "package_job" | "node_job" | "package_properties" | "module_properties"`.
  It checks the form and cancels. It can return a visible object GUID, package
  locale or a known scheduler permission denial.
- `tree_find` takes a context `path`, a `node_type: "all" | "scenario" |
  "derived" | "connection"`, `criterion: "label" | "name" | "guid"`, a
  `query`, `from_selection` and the expected selected row `destination`.
  It verifies the selection and keeps the active working view. Use
  `tree_find_miss` without `destination` to verify a miss and cancel the form.
  `tree_find_cancel` tests empty-form cancellation with just `path`.
  `tree_find_reset` takes `path`, `node_type`, and `criterion` and verifies
  automatic reset to label and subsequent explicit criterion selection.

For module changes and package properties updates use
[Access modifiers](access-modifiers.md). Obtain explicit authorization for
the exact owned target before deletion.

## Address bar

Close the Navigator first. `breadcrumb` takes an exact ancestor `path`.
`breadcrumb_child` takes the parent `path` and `child: "Сценарий" |
"Подключения" | "Компоненты"`. `history` takes `direction: "up" | "back" |
"forward"` and the expected `path`.

`address_edit` takes `mode: "read" | "cancel"`. It reads the native address
field and leaves the original view active after Escape. `address_apply`
takes a Studio `address` with a leading backslash and the expected breadcrumb
`path`. `address_reject` takes a nonempty invalid `address` and checks that
the editor remains open. Use `address_edit` to cancel it. `address_empty`
checks the separate empty-root outcome.

Use [Collaboration Share](collaboration.md) to read or copy browser
links for the current object. After changing targets, confirm the new
package, module and route before returning either link.

For an ambiguous receipt inspect the same `operation_id` before another
gesture. Successful `dock_main_menu` receipts report `package_saved: false`.
