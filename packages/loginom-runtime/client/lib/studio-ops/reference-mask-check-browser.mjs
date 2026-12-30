export async function referenceMaskCheckInStudio(api) {
  const {ui, task, context, entry, active, guard, wait, matching, ready, click, navigate,
    close, refuse, unavailable, readStoreRows} = api;
  const {pkg, controller, prefix} = context;
  const input = task.parameters;
  const nodes = (pkg.FSubNodes?.FItems ?? []).filter(node => node.constructor.name === 'ReferencesTreeNode');
  if (nodes.length !== 1) refuse('ACCESS_REFERENCE_LIST_UNAVAILABLE');
  const references = nodes[0];
  await navigate(references);
  const root = await wait(() => {
    const view = matching(prefix + ';ReferencesListForm');
    return view && controller.FController?.FView?.el?.dom === view && ready() ? view : null;
  }, 'ACCESS_REFERENCE_LIST_UNAVAILABLE');

  const read = () => wait(() => {
    if (active() !== references || controller.FController?.FView?.el?.dom !== root || !ready()) return null;
    const list = ui.native(matching('ListView', root));
    const store = readStoreRows(list?.getStore?.());
    return store.complete ? {list, rows: store.items} : null;
  }, 'ACCESS_REFERENCE_STORE_INCOMPLETE');
  const matches = rows => rows.filter(({data}) =>
    input.name === undefined ? data?.HintPath === input.hint_path : data?.Title === input.name);
  const {list, rows} = await read();
  const candidates = matches(rows);
  if (candidates.length !== 1) refuse('ACCESS_REFERENCE_NOT_UNIQUE');
  const target = candidates[0];
  const {Title: name, HintPath: hint_path, VersionMask: version_mask} = target.data;
  if (typeof name !== 'string' || !name || typeof hint_path !== 'string' || typeof version_mask !== 'string')
    refuse('ACCESS_REFERENCE_ROW_UNVERIFIED');

  const view = list.getView?.() ?? list;
  const selection = list.getSelectionModel?.() ?? view.getSelectionModel?.();
  if (!selection?.getSelection) refuse('ACCESS_REFERENCE_SELECTION_UNVERIFIED');
  const selected = () => {
    const records = selection.getSelection();
    return records?.length === 1 && records[0] === target;
  };
  if (!selected()) {
    const item = view.getNode?.(target);
    const cell = item
      ? ui.one(ui.all('[data-tid]', item).filter(el => el.getAttribute('data-tid').split(';').at(-1).startsWith('title_')))
      : matching('title_' + rows.indexOf(target), root);
    if (!cell || !root.contains(cell) || ui.text(cell) !== name.replace(/\s+/g, ' ').trim())
      refuse('ACCESS_REFERENCE_ROW_UNVERIFIED');
    click(cell);
  }
  const setup = await wait(() => {
    const button = matching('btnSetup', root);
    return button && !unavailable(button) && ready() ? button : null;
  }, 'ACCESS_REFERENCE_EDITOR_UNAVAILABLE');
  if (!selected() || matching('PackageLinkForm')) refuse('ACCESS_REFERENCE_EDITOR_UNAVAILABLE');
  click(setup);
  const modal = await wait(() => matching('PackageLinkForm'), 'ACCESS_REFERENCE_EDITOR_UNAVAILABLE');
  const cancel = () => {
    const button = matching('btnCancel', modal);
    return button && !unavailable(button) && ready(modal) ? button : null;
  };
  let cancelStarted = false;
  const cancelEditor = async () => {
    if (!ui.visible(modal)) return;
    if (cancelStarted) {
      await wait(() => !ui.visible(modal), 'ACCESS_REFERENCE_CANCEL_UNCONFIRMED');
      return;
    }
    const button = await wait(cancel, 'ACCESS_REFERENCE_CANCEL_UNAVAILABLE');
    cancelStarted = true;
    await close(modal, button);
  };
  // The shared session returns to the scenario after this owned editor has been dismissed.
  entry.restoreView = cancelEditor;
  await wait(cancel, 'ACCESS_REFERENCE_CANCEL_UNAVAILABLE');

  const field = id => ui.native(matching(id, modal));
  const version = field('edtVersion');
  if (field('edtName')?.getValue?.() !== name || field('edtPath')?.getValue?.() !== hint_path
    || version?.getValue?.() !== version_mask) refuse('ACCESS_REFERENCE_EDITOR_TARGET_UNVERIFIED');
  const editor = version.inputEl?.dom;
  if (version.vtype !== 'versionmask' || !editor || unavailable(version.el.dom, version) || unavailable(editor)
    || version.readOnly || editor.readOnly || typeof version.setValue !== 'function'
    || typeof version.validate !== 'function') refuse('ACCESS_REFERENCE_MASK_FIELD_UNAVAILABLE');

  guard();
  editor.focus();
  if (document.activeElement !== editor) refuse('ACCESS_REFERENCE_MASK_INPUT_UNVERIFIED');
  version.setValue(input.version_mask);
  editor.blur();
  guard();
  if (document.activeElement === editor || editor.value !== input.version_mask || version.getValue() !== input.version_mask
    || !ready(modal) || unavailable(editor) || unavailable(version.el.dom, version))
    refuse('ACCESS_REFERENCE_MASK_INPUT_UNVERIFIED');
  const valid = version.validate();
  const empty = input.version_mask === '';
  let validation = 'valid';
  if (valid !== true) {
    const fieldRoot = version.el.dom;
    const errorTip = [fieldRoot, ...ui.all('[data-errorqtip]', fieldRoot)]
      .some(el => el.getAttribute('data-errorqtip')?.trim());
    if (valid !== false || !errorTip) refuse('ACCESS_REFERENCE_MASK_VALIDATION_UNVERIFIED');
    validation = empty ? 'required' : 'invalid_format';
  }
  if (valid === true && empty) refuse('ACCESS_REFERENCE_MASK_VALIDATION_UNVERIFIED');

  if (!ui.visible(modal)) refuse('ACCESS_REFERENCE_CANCEL_UNCONFIRMED');
  await cancelEditor();
  delete entry.restoreView;
  const after = (await read()).rows;
  const remaining = matches(after);
  if (after.length !== rows.length || remaining.length !== 1 || remaining[0].data.Title !== name
    || remaining[0].data.HintPath !== hint_path || remaining[0].data.VersionMask !== version_mask) {
    entry.effect = true;
    refuse('ACCESS_REFERENCE_CHANGED_AFTER_CANCEL');
  }
  return {action: 'reference_mask_check', version_mask: input.version_mask, validation,
    reference: {name, hint_path, version_mask}};
}
