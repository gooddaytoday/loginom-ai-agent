# Wizards, visualizers, execution, and recovery · Studio 7.4.2

Use these recipes with live DOM verification against Russian Studio 7.4.2 Enterprise. Never treat a click, vanished spinner, or toast alone as proof of state change.

## Opening and using node wizards

1. **Reliable open:** verify no loading mask is active and the node body `[data-tid="${prefix}Graph;${label}"] rect` (`.first()`) is inside the visible `cmpDiagram` viewport, then compute its center `(cx, cy)`. Right-click `(cx, cy)` directly (`page.mouse.click(cx, cy, { button: "right" })`) and click `[data-tid="mn;mniSetupNode"]:visible` — this works whether the node is already selected (`#71b1e4`) or unselected (`#9a9faf`), without needing a prior left-click (note that a newly dropped node is already selected, and left-clicking its center hits `NodesControls` and toggles it back to `#9a9faf`). If `mn;mniSetupNode` does not appear (e.g. after reopening a package or when focus is on the graph), confirm the node is selected (`#71b1e4`) and press `Shift+Enter`. Do **not** shrink Playwright's default timeout below `15000` ms (only use short ~1000 ms waits for intentionally absent controls), do **not** use locator `.click()` on SVG nodes, and do **not** double-click a node body.
2. **Wait for wizard:** wait on `[data-tid$="WizrdMCF;cardWizardPanel;p.h;p.t"]:visible` (the visible heading) rather than only the `WizrdMCF` wrapper. Check whether a disconnected node rejects configuration or opens its column-setup step; capture that condition without inventing workarounds.
3. **Edit controls:** record initial values before editing, make one change, and observe dependent fields.
   - Text/number inputs: `fill` the visible `<input>`, then blur or press `Tab`; verify committed value (`SpinnerUp`/`SpinnerDown` for steppers).
   - Combobox: click `;trg_picker`, wait for visible `;boundlist`, select the exact matching option, and read the committed value back.
   - Checkbox: inspect `x-form-cb-checked` (form) or `x-grid-checkcolumn-checked` (grid) and disabled state before clicking `;DisplayEl` (or cell), then confirm state changed.
4. **Navigate, apply, or cancel:**
   - `WizrdMCF;btnNext` / `btnPrev` change pages: verify the new page heading, wait for zero visible `.bg-mask-message` overlays (`count === 0` / `waitForFunction`, never `.waitFor({ state: "hidden" })` on a multi-match locator and never global `.x-mask` while the modal wizard is open), and check `WizrdMCF;btnError` is absent.
   - `WizrdMCF;btnDone` applies; `WizrdMCF;btnExecute` runs; `WizrdMCF;btnClose` cancels/closes (icon button with empty inner text — match by `data-tid`, not text `"Отмена"`). After clicking `WizrdMCF;btnClose`, wait briefly (~300 ms) for a possible discard-confirmation dialog (`[data-tid^="msgbox"]:visible`): if shown and its text asks to cancel/discard wizard changes, click `[data-tid$="msgbox;tlb;yes"]:visible` (or confirm button), then wait for `WizrdMCF;cardWizardPanel;p.h;p.t` to become hidden.
   - Reopen the same node to distinguish pending edits from applied state. Saving the package to storage is separate.

## Execution, quick preview, and visualizers

- **Execute:** left-click `[data-tid="${prefix}Graph;${label}"] rect`, then right-click it -> `mn;mniActivateNode` (or `F9` with graph focus / enabled `ModelForm;btnToggleActivateCurrent` / `ModelForm;btnActivateAll`). Wait for target output port `image[href]` to show `_active` (or stop with diagnostics on `_error`/`_warning` and read `;Status` or `btnProgress`). Remember a selected node's `#71b1e4` outline masks `#39b54a`.
- **Quick preview:** right-click an active output port -> `mn;mniShowDataPreview` (or `F3`), wait for `PreviewWindow;PreviewForm;DataSetForm` (or `DataTreeForm`) and loaded rows, verify expected shape/values, then close via `PreviewForm;p.h;btnClose`.
- **Visualizers and virtual grids:** require an active node and output port (`_active`), select the node (`rect[stroke] === "#71b1e4"`) so `[data-tid="${prefix}Graph;${label};Visualizers"]` appears, and click it to open `ViewsForm`. In `ViewsForm`, select the visualizer leaf (`[data-tid*="colVendors_Визуализаторы>"][data-tid$=">{Format(name)};TreeText"]:visible`), click the port panel's `[data-tid*="ViewerAddCard"]:visible` to add the card (do not guess `[data-tid*="Visualiz"][data-tid*="btnAdd"]`), and open/verify the created card. Virtual grids render only a viewport window of rows; scroll the grid container, wait for visible keys to shift, match rows by business key and columns by header (never rely on recycled DOM row indices). Count distinct keys or read an independent total.
- **Context menus:** right-click the exact cell, header, node body `rect`, or port; scope to `[data-tid="mn"]:visible`; check item disabled state (`x-menu-item-disabled` / `x-item-disabled`); compare underlying value vs formatted display; close (`Escape`) and re-resolve controls.
- **Variables and submodels:** configure variable ports via port context menu (`mniConfigurePort`) and confirm mapping/type/value on reopen. Inside nested models (`Enter` to enter, `Backspace` to leave, `btnComposeExpandGenericModel` to expand), verify the breadcrumb before each step.

## Batching, error checks, and recovery

- Group related checks into one browser session/script to minimize logins, latency, and token overhead. Keep compact checkpoints (`{id, before, step, after, reopen, method}`) and never dump raw HTML, full tables, or secrets.
- After every significant action check console errors, `.x-message-box-error:visible`, `[data-tid^="toast"]:visible`, and `.bg-mask-message:visible`.
- **Dialogs:** distinguish native browser `beforeunload` (invisible in DOM; handled via Playwright `dialog` API or clearing `onbeforeunload` before deliberate reload) from ExtJS `[data-tid^="msgbox"]` (visible in DOM; read text before clicking; never auto-accept unknown dialogs).
- **Timeouts and recovery:** use short bounded waits when probing intentionally absent controls. On unexpected timeout, inspect active surface, blocking mask, `msgbox`/`toast`, and actual DOM state before retrying. Retry only with a new observation from a verified safe state; stop after 3–4 failed attempts without a new signal and preserve partial verified evidence.

## Personal storage (only when authorized)

- Confirm the assigned personal folder and baseline file list before writing. Copy/paste via `FileStorageForm;btnCopy` / `btnPaste`; save via `btnPackagesMenu` -> `btnSavePackage` + `DialogForm;edtFileName` / `btnOpen` and check overwrite state.
- True persistence requires closing the package and reopening from storage in a fresh session (reopening only the editor tests in-memory state).
- After tests, compare storage against baseline including autosaves (`.~lgp`), remove only positively attributed test artifacts, and verify an empty personal folder on a fresh sign-in.
