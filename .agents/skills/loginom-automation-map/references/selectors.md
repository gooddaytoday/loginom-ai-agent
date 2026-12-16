# Finding controls in Studio 7.4.2 (`data-tid`)

Treat these identifiers as search hints for Russian Loginom Studio 7.4.2 Enterprise and confirm against the live DOM. Start from the active visible surface. Suffix selectors can match hidden tabs, clones, or repeated editors; narrow by active tab prefix and owning container, and require one actionable match.

```js
const vis = (suffix) => page.locator(`[data-tid$="${suffix}"]:visible`)
const graph = vis("ModelForm;cmpDiagram")
await graph.waitFor({ state: "visible" })
const prefix = (await graph.getAttribute("data-tid")).slice(0, -"ModelForm;cmpDiagram".length)
```

Do not interpolate untrusted user labels directly into CSS selectors. Compare `getAttribute("data-tid")` by exact string or match exact text/role inside a scoped container.

## Naming rules

- Segments join with `;` (`MF;TF-1;ModelForm;cmpDiagram`).
- Active document prefix: `MF;TF-N;` for scenario tabs (1..N) or `MF;TF;` for home. Recompute after every tab switch or creation.
- `Format(label)`: spaces become `_`, commas are removed, case is preserved. Duplicate labels can receive suffixes such as `@0`.
- Tree paths join segments with `>` (e.g. `colVendors_Компоненты>Трансформация>Калькулятор`). The component palette duplicates items under `Компоненты>Быстрый_доступ>`; exclude `Быстрый_доступ` or anchor the canonical group and require one match.
- Graph links join four parts with `|`: `Graph;{src}|{outPort}|{dst}|{inPort}`.

## Key surfaces and suffixes

| Surface | Typical `data-tid` or suffix |
| --- | --- |
| Main toolbar | `MF;cntMain;tlbMainToolbar;btnAvatar`, `btnPackagesMenu`, `btnNavigator`, `btnFilestorage`, `btnProgress` |
| Navigation tree | `MF;MapTreeForm;tree`, `;TreeExpander`, `;TreeText`, `;TreeCheckbox` |
| Package menu | `HomePage;btnCreateUnsavedPackage`, `MF;MainMenuForm;btnCreateUnsavedPackage`, `btnOpenPackage`, `btnSavePackage`, `btnClosePackage`, `btnCloseAllPackages` |
| Graph & toolbar | `ModelForm;cmpDiagram`, `ModelForm;pnlWorkarea`, `ModelForm;btnShowVendors`, `ModelForm;txtVendorFilterField`, `ModelForm;btnRemoveSelected`, `ModelForm;btnToggleActivateCurrent`, `ModelForm;btnActivateAll`, `ModelForm;btnHand`, `ModelForm;btnShowOutline` |
| Node (SVG) | `Graph;{label}` (use `Graph;{label} rect` as the always-present body click/right-click target), `Graph;{label};Label;Label`, `Graph;{label};Info`, `Graph;{label};Status`; hover/selection overlays `Graph;{label};Vertex`, `;NodesControls`, `;Launch`, `;Setting`, `;Visualizers`, `;Actions` |
| Ports (SVG) | `Input_Data-N`, `Output_Data-N`, `Input_Var-N`, `Output_Var-N`, `Input_DataTree-N`, `Input_Connection-N`, `Input_Add`, `Output_Add` |
| Wizard | Wait on `WizrdMCF;cardWizardPanel;p.h;p.t` (header); controls `WizrdMCF;btnNext`, `btnPrev`, `btnDone`, `btnExecute`, `btnView`, `btnClose` (icon button, empty text), `btnError`, `WizrdMCF;DoneWizard;edtDisplayName` |
| Editors | `;InputEl`, `;DisplayEl`, `;trg_picker`, `;boundlist`, `;boundlist;{Format(item)}`, `;SpinnerUp`, `;SpinnerDown` |
| Quick preview | `PreviewWindow;PreviewForm;DataSetForm`, `PreviewForm;p.h;btnClose`, `DataTreeForm` |
| Visualizers | `ViewsForm`, `ViewsForm;pnlVendors`, `colVendors_Визуализаторы>{Group}>{Name};TreeText`, `ViewsForm;cntPorts;{portGuid}`, `ViewerAddCard` |
| Context menu | Root `mn`; items `mn;mniSetupNode`, `mn;mniActivateNode`, `mn;mniRename`, `mn;mniDeleteNode`, `mn;mniConfigurePort`, `mn;mniDeletePort`, `mn;mniShowDataPreview` |
| Dialogs & toasts | `msgbox;p.h;p.t`, `msgbox;cnt;cnt;cmp`, `msgbox;tlb;ok\|yes\|no\|cancel`; `toast;p.h;p.t`, `toast;cnt;cnt;cmp`, `toast;p.h;close`; `DialogForm;edtFileName`, `DialogForm;btnOpen`, `DialogForm;btnCancel`, `DialogForm;colName_{folder}` |

## State checks

- **Busy / blocking:** wait for zero visible `.bg-mask-message` loading overlays (`page.waitForFunction(() => [...document.querySelectorAll(".bg-mask-message")].every((el) => el.offsetParent === null))` or `count === 0`). Do **not** call `.waitFor({ state: "hidden" })` directly on `page.locator(".bg-mask-message:visible")` — Studio 7.4.2 can render two visible `.bg-mask-message` nodes at once (`<body data-tid="MF">` and an inner overlay), triggering Playwright strict mode. Do **not** wait for `.x-mask` to disappear while a wizard or `msgbox` is open — ExtJS renders `.x-mask` as the persistent modal backdrop behind open windows. Check `.x-message-box-error:visible` for error dialogs.
- **Disabled / readonly:** an ExtJS wrapper can be visible while its control is disabled (`x-item-disabled`, `x-btn-disabled`, `bg-grid-cell-inner-disabled`) or `readonly`. Inspect both wrapper classes and inner `<input>` attributes.
- **Checked / active:** `x-form-cb-checked`, `x-grid-checkcolumn-checked`, `x-tree-checkbox-checked`, `x-menu-item-checked`, `x-btn-pressed`, `x-tab-active`, `x-grid-item-selected`, `x-grid-cell-selected`, `x-form-invalid-field`.
- **Port status (`image[href]`):** `_active`, `_inactive`, `_warning`, `_error`, `_hover`.
- **Node border (`rect[stroke]`):** `#39b54a` Active, `#ff0000` Error, `#f7931e` Warning, `#9a9faf` Inactive, `#71b1e4` Selected (selection outline hides execution stroke).

For menus and `boundlist` popups rendered outside the triggering container, match the newly opened visible floating element and verify its owner/items. Re-resolve locators after scroll, redraw, tab switch, or dialog closure.
