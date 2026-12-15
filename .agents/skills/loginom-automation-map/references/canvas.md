# Scenario canvas and links · Studio 7.4.2

Verify the visible graph (`ModelForm;cmpDiagram`) and active tab prefix (`MF;TF-N;`). For a disposable draft use `HomePage;btnCreateUnsavedPackage`, or `MF;cntMain;tlbMainToolbar;btnPackagesMenu` -> `MF;MainMenuForm;btnCreateUnsavedPackage`. Use realistic Studio 7.4.2 timeouts (keep `page.setDefaultTimeout` at `15000` ms or higher; wait up to `45000` ms for a new draft graph and up to `60000` ms for startup masks). Wait for layout before dropping: the graph's bounding box must intersect the viewport with room to drop (`rect.height > 200 && rect.bottom <= innerHeight + 2`). Close via `btnPackagesMenu` -> `btnClosePackage` and explicitly choose discard (`msgbox;tlb;no` if the confirmation dialog appears — an unmodified draft closes without a prompt) or save as instructed.

## Place and identify a node

1. Reveal the palette if the filter input is absent (`ModelForm;btnShowVendors`). Fill `[data-tid$="ModelForm;txtVendorFilterField"]:visible input:visible` with the full Russian component name (e.g. `Калькулятор`).
2. Match the visible leaf `[data-tid*="colVendors_"][data-tid$=">{Format(name)};TreeText"]:not([data-tid*="Быстрый_доступ"]):visible` (or anchor the canonical parent group `Компоненты>{Group}>{Format(name)};TreeText`) and require `count === 1` — `Быстрый_доступ` duplicates components from canonical groups and causes ambiguous matches. Wait for unrelated prior rows to hide or the tree to settle; expand the matching group if collapsed. Scroll the leaf into view and hover it before **each** drag, including repeated drops of the same component. Drag from the leaf text/icon, not an expander or empty margin.
3. Read visible `Graph;…;Label;Label` entries and bounding boxes before dropping. Pick an empty point inside the visible intersection of `cmpDiagram` and `pnlWorkarea`, clear of the palette, minimap, existing nodes, and auto-link zones.
4. Drag with real pointer motion in CSS viewport pixels (`boundingBox()`), never ref-drag or raw SVG coordinates (which shift with pan/zoom). Hold `Ctrl` for a derived node or `Shift` for a loop only when intended.

```js
const box = await source.boundingBox()
if (!box) throw new Error("Source outside viewport")
const sx = box.x + box.width / 2
const sy = box.y + box.height / 2
await page.mouse.move(sx, sy)
await page.mouse.down()
await page.waitForTimeout(80)
try {
  await page.mouse.move((sx + targetX) / 2, (sy + targetY) / 2, { steps: 8 })
  await page.mouse.move(targetX, targetY, { steps: 8 })
  await page.waitForTimeout(120)
} finally {
  await page.mouse.up()
}
```

5. Require exactly one new graph object by diffing `Graph;…;Label;Label` identities and positions (duplicates can receive `@0`). If a wizard opens automatically on drop, resolve it before further canvas clicks. Check whether an automatic link was created.
6. **Select / move / rename / delete:** a newly dropped node starts **already selected** (`rect[stroke] === "#71b1e4"`). Always check `rect[stroke]` of `[data-tid="${prefix}Graph;${label}"] rect` (`.first()`) before left-clicking — left-clicking the center of an already-selected node hits `NodesControls` and can deselect it back to `#9a9faf`. `;Vertex` and `;NodesControls` appear only while selected/hovered. Move from the node body `rect` to a free point and recheck position and attached edges. Rename via `F2` on the focused node (or double-click `;Label;Label`) + `Enter`, then resolve the new label. Delete via select + `ModelForm;btnRemoveSelected` + `msgbox;tlb;yes`. Deselect by clicking blank graph space near `(10, 10)` inside `cmpDiagram`.

## Connect, reconnect, and delete links

1. Read exact visible port `data-tid`s on both nodes (e.g. `Output_Data-0` -> `Input_Data-0`; match compatible type and direction). Record existing edges `[data-tid*="Graph;"][data-tid*="|"]` first.
2. A visible port can still be covered by an overlay immediately after render. Wait until `document.elementFromPoint` hits each SVG port group or its descendant:

```js
await page.waitForFunction((ids) => ids.every((id) => {
  const el = document.querySelector('[data-tid="' + CSS.escape(id) + '"]')
  if (!el) return false
  const r = el.getBoundingClientRect()
  return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2))
}), [outputId, inputId], { timeout: 8000 })
```

3. Drag between fresh `boundingBox()` port centers using the pointer pattern above. On miss, verify the graph did not change and retry with small target offsets (`dx` in `[-1, 0, 1]`, `dy` in `[0, 1]`, recomputing boxes each attempt; cap retries and check overlays/compatibility). For dynamic `+` ports (`Input_Add`/`Output_Add`), diff the node's port list before and after drop to get the created port ID.
4. Confirm the new edge by its `Graph;{src}|{out}|{dst}|{in}` ID. If an unexpected link appears, stop and record both endpoints.
5. **Delete or reconnect:** click the edge to expose `SourceBend` / `TargetBend`. Delete via enabled `ModelForm;btnRemoveSelected` + `msgbox;tlb;yes` (do not drag into blank space). Reconnect by dragging the exposed bend handle onto the target port, then verify every affected edge.

## Pan, zoom, and multi-tab canvas

- Pan via `ModelForm;btnHand`; zoom via `ModelForm;btnShowOutline` minimap controls. Always recompute `boundingBox()` after scroll, pan, or zoom.
- When multiple package tabs exist, all remain in the DOM. Activate the target tab (`x-tab-active`), recompute the `MF;TF-N;` prefix, and click blank graph space before `Ctrl+C`/`Ctrl+V`. Do not close the source tab until pasted nodes are verified in the target tab (pasted coordinates near `y ≈ -9500` indicate a hidden tab).
