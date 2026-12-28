# Studio main menu, Navigator and address bar

Use `dock_main_menu` in prepared Studio 7.4.2. Supply a new `operation_id`,
the prepared `document_id` and `workflow_id`, and the active `tab_tid`.
Use the returned `tab_tid` after navigation. Prepare and observe a different
workflow before editing or saving it.

- `inspect` reads toolbar and open panel controls, console, breadcrumbs, history,
  Save and Share. `toolbar_width` takes `expanded`. `toolbar_resize` drags the
  expanded splitter to `width_px`. It checks that the floating console closes
  and the current panel stays open. Close a docked console before resizing.
- `panel` takes `panel: "app" | "packages" | "navigator"` and `open`.
  `processes` takes `open` and verifies console visibility and the toggle.
- `section` takes `target: "home" | "web_services" | "scheduler" | "files" |
  "admin" | "about"`. `about` also returns edition and version. `close_about`
  closes the verified active About tab. Use `external` with `external_page:
  "help" | "forum"` from the open app panel to verify a new browser tab.
- `dock_main_menu_lifecycle(lock)` requires an explicit request,
  `confirm_lock: true` and a visible Studio browser window. The lifecycle tool
  requires a profile without automatic package shutdown.

## Package menu

`package_dialog_cancel` takes `dialog: "create" | "open" | "save_as" |
"address_save_as"`. It checks the file dialog before cancelling. Address Save
As requires the active prepared read-only package.

`package_close` takes the exact prepared personal `package_path` and
`close_mode: "cancel"` to keep a modified package open. Use the lifecycle tool
for `close_mode: "clean" | "discard"`, only on explicit request for that file.
All modes require a persisted writable package with no running nodes. With
a selected storage binding the package must be in its assigned package directory.
`discard` selects “Не сохранять” on the confirmation naming that package.
`tree_close` also takes the exact package `path` in open Navigator.
`packages_close_all_cancel` takes `package_paths` for exactly two open clean
personal packages, cancels the first question and verifies both tabs.
For Ctrl+Create Draft from `Начало`, use the lifecycle command
`create_draft_control` with `confirm_create_draft: true` on request.
Prepare the new draft before editing.

Use `loginom_dock_prepare` and the existing package opening flows.
Use `package.save_checkpoint` or `package.save_as` on explicit request.
See [Collaboration session](collaboration-session.md) for Save All and state.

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
  It cancels the form and can report an object GUID or package locale. For the
  prepared draft, publication and scheduler can return `save_required`.
  Scheduler can also report `scheduler_denied` or `editor_not_observed`.
- `tree_find` takes a context `path`, a `node_type: "all" | "scenario" |
  "derived" | "connection"`, `criterion: "label" | "name" | "guid"`, a
  `query`, `from_selection` and the expected selected row `destination`.
  `tree_find_miss` omits `destination`, verifies a miss, clears the query and
  cancels. `tree_find_cancel` tests empty Enter before cancelling.
  `tree_find_backspace` takes `path` and a label `query`, checks removal of the
  last character and cancels.
  `tree_find_reset` takes `path`, `node_type`, and `criterion`. It verifies
  reset via Derived or Connection, then selects the requested type and criterion.

For module changes and package properties updates use
[Access modifiers](access-modifiers.md). Obtain explicit authorization for
the exact owned target before deletion.

## Address bar

Close the Navigator first. `breadcrumb` takes an exact ancestor `path`.
`breadcrumb_child` takes the parent `path` and `child: "Сценарий" |
"Подключения" | "Компоненты"`. `history` takes `direction: "up" | "back" |
"forward"` and the expected `path`.

`address_edit` takes `mode: "read" | "cancel"` and exits with Escape.
`address_apply` takes a Studio `address` with a leading backslash and the
expected breadcrumb `path`. `address_reject` checks that an invalid address
leaves the editor open. `address_empty` checks the empty-root outcome.
`address_cancel` types an `address` and checks restoration via
`cancel_with: "escape" | "cursor"`. `address_backspace` types an `address`,
checks deletion of its last character and cancels.
`backspace_outside` checks an unchanged Home or Packages route with body
focus and no Studio or browser Back history.

Use [Collaboration Share](collaboration.md) to read or copy browser
links for the current object. After changing targets, confirm the new
package, module and route before returning either link.

For an ambiguous receipt inspect the same `operation_id` before another
gesture. Successful `dock_main_menu` receipts report `package_saved: false`.
