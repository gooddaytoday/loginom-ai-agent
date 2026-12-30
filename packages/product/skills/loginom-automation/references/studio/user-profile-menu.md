# Current profile menu and installation

Use `dock_user_profile` in the same prepared Studio 7.4.2 session as
`dock_main_menu`. Supply a fresh `operation_id`, the prepared `document_id` and
`workflow_id`, and the current `tab_tid`. Use the tab identifier returned by
`section` after navigation. The profile tool can observe a read-only package.

| UPROF | Route and confirmation |
| --- | --- |
| 01, 08 | Read `menu_state` for the avatar and width. Open `dock_main_menu(command="panel", panel="app", open=true)` and confirm `menu_open` with `menu_state` at each width. |
| 02 | In `menu_state`, `menu.title_status` compares the visible header with the verified prepared account. Report `matches`, `differs` or `missing` without quoting the header or account. A different display name can produce `differs`. |
| 03 | Check `menu.commands_match` and the fixed command map. The seven observed commands must be enabled. Appearance, Quit and their separator are hidden. The older version controls are absent. An unexpected visible command makes the match false. Observe password, lock and logout availability only. |
| 04 | Use `panel` with `panel="app", open=false` and verify `menu_open=false`. This covers pressing the avatar again. A workspace click and switching to a neighboring panel are outside this route. |
| 05 | With the profile menu visible, request `probe_escape` once. Focus may be on the menu, its avatar or the non-editable canvas itself in the active prepared scenario. From that canvas, the probe focuses the menu’s available Home button without clicking it and sends Esc only after verifying that focus. Require `escape_kept_menu_open=true`. |
| 06, 26 | Use `section(target="about")`, read `about_state` and retain `about.form_tid`. Use `section(target="home")`, then confirm `menu_open=false`, `home.title_matches=true` and the retained About form ID in `home.retained_about_form_tids`. Use `section(target="about")` again and compare `about.form_tid`. The identifiers establish the observed Studio form across the transitions. |
| 07 | Record `menu_state` before and after each `dock_main_menu(command="toolbar_width", expanded=false/true)`. Verify `toolbar.expanded`, `toolbar.width` and `toolbar.caption_visible`. Observe changes to `menu_open` and `floating_processes_visible` when these panels were present initially. Restore the original toolbar preference through `toolbar_width`. |
| 27, 33 | On the active About tab with the profile menu closed, read edition, version and copyright using `about_state`. Wait for the visible update state. A newer release can expose `latest_version` without opening its link. |

For an update result, `checking` means the loader or checking label was still
visible at the end of the observation. `unavailable` means Studio displayed
the failed check label. `unobserved` means there was no confirmed visible
status. The other results are `new_version` and `up_to_date`. About reports
the visible installation fields in the documented form.

The only accepted menu backdrop belongs to the active profile menu. A
blocking dialog, foreign mask or foreign keyboard focus requires attention in
Studio before an Escape probe. For an ambiguous response, inspect the original
operation and current menu before another gesture. Restrict this route to the
listed commands. Keep personal names, package names, paths and raw previews
out of the user-facing result. Successful profile receipts report
`package_saved=false`.
