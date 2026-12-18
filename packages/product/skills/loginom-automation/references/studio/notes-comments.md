# Scenario notes and node comments

Use `dock_scenario_notes` in Loginom Studio 7.4.2. Pass a new `operation_id`,
the prepared `document_id` and `workflow_id`, and the requested `action`.
Read the active canvas first. The operation works within that canvas,
including an open submodel. Changes require an editable package.

## Read and preview

`read` returns the package's `markdown_enabled`, standalone `annotations`,
node `comments`, and `clipboard_has_annotations`. Use the annotation GUID
`annotation_id` and the node's `node_id` from fresh observation. The temporary
SVG `tid` can change after navigation and reopening. Texts are source values.
`text_length` counts UTF-16 units. `text_truncated: true` marks a text prefix.
On crowded canvases, `annotations_truncated` or `comments_truncated` marks
a partial list. The corresponding `annotations_total` or `comments_total`
gives the full count. A requested Markdown preview is kept in the reply.

For rendered Markdown, give `include_preview: true` with exactly one
`annotation_id` or `node_id`. With Markdown enabled the tool opens the
matching editor, reads preview text and link/image indicators, and cancels
the editor. `link_enabled` and `image_enabled` reflect Studio's current policy.
Reading does not dirty the package.

## Standalone canvas notes

- `annotation_create` creates one note. Optional `text` defaults to an empty
  string and `style` defaults to 6. Set `position: {x, y}` and
  `size: {width, height}` in graph units when needed. The canvas uses an
  8-unit grid. The minimum size is 64 × 40. Notes can exceed 1280 × 720.
- `annotation_update` accepts `annotation_id` or `annotation_ids` (1–50 unique
  GUIDs). For one note, set `text`, `style`, `position`, `size`, or a relative
  `delta: {dx, dy}`. Use either absolute position or delta. For a group, set
  `style`, `delta`, or both. Supply `expected_text` for one note to refuse a
  change when the full source differs.
- `annotation_delete` accepts `annotation_ids`. Studio must confirm deletion
  of exactly that selection of notes. The tool refuses a dialog involving
  nodes or any unexpected selection.
- `annotation_clipboard` uses `clipboard_action` `copy`, `cut`, or `paste`.
  Give `annotation_ids` to copy or cut through this tool before pasting.
  Paste can optionally position the first pasted note at `{x, y}`. A cut
  leaves the originals in place until the first confirmed paste. A new copy
  replaces the pending cut. Ordinary copy supports repeated paste. Read the
  active canvas again for `pasted_annotation_ids` and their geometry.

Annotation text may be empty or whitespace. An edit accepts up to 100,000
UTF-16 units. Markdown writes use the editor's «Сохранить» button. In plain
text mode the inline editor applies on blur. Enter inserts a line break.

### Style IDs

Pick a numeric `style`. The table shows aliases and the colors for each
preset. Fill styles have no border. Border styles have a transparent fill.

| Color | Fill ID and hex | Solid border ID and hex | Dashed border ID and hex |
| --- | --- | --- | --- |
| Pink / розовый | 0 `#fae1e4` | 7 `#f5c4cb` | 14 `#f5c4cb` |
| Peach / персиковый | 1 `#fae6dc` | 8 `#f5ceb9` | 15 `#f5ceb9` |
| Yellow / жёлтый | 2 `#ffefc9` | 9 `#ffe093` | 16 `#ffe093` |
| Pale green / бледно-зелёный | 3 `#e1f0e1` | 10 `#c3e2c4` | 17 `#c3e2c4` |
| Pale blue / голубой | 4 `#dff0f4` | 11 `#bfe1ea` | 18 `#bfe1ea` |
| Lavender / сиреневый | 5 `#e5e1f4` | 12 `#cbc3e9` | 19 `#cbc3e9` |
| Gray / серый | 6 `#ecedf2` | 13 `#ecedf2` | 20 `#ecedf2` |

## Node callouts and Markdown mode

`comment_set` takes `node_id`. For a new callout, give nonblank `text` (up
to 100,000 UTF-16 units). Pass only `node_id` and `text` for a new callout unless
the user explicitly asks to move or resize it.
Existing callouts can also receive `visible`,
`expanded`, absolute `position` or relative `offset: {dx, dy}`, and `size`.
The size range is 100 × 40 to 1280 × 720. Editing a hidden callout restores
its visibility unless `visible` was requested. `comment_delete` removes only
the node's comment. To remove an existing comment, use that action.

`set_markdown` takes `markdown_enabled`. It changes the package-wide
«Синтаксис Markdown для заметок и комментариев» checkbox and returns to the
active canvas. `changed: false` confirms the mode was already set.

## Refusals and persistence

A missing target, system, locked or running node, empty comment, stale
`expected_text`, non-note clipboard, invalid style, invalid geometry,
overlong text or blocked view can refuse the action. Reobserve the canvas
and correct the input after `NOT_APPLIED`. For `AMBIGUOUS` /
`NOTES_RESULT_UNCONFIRMED`, inspect the original `operation_id` and check
the actual canvas before issuing another mutation.

Successful replies report `package_saved: false`. Save and Save As are
separate explicit actions.
