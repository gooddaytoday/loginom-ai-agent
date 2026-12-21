export function schedulerNodeSelector(ui, {stage, modal, selector, task, state}) {
  const {need, native, one, all, visible, hitPoint} = ui;
  const tid = 'MF;ModalWindow_NodeSelector';
  const guid = value => String(value ?? '').replace(/[{}]/g, '').toLowerCase();
  const click = el => {
    need(hitPoint(el), 'The scheduler node selector control is obscured');
    el.click();
  };
  if (stage === 'open') {
    const editorTid = 'MF;ModalWindow_JobEditor;JobEditor';
    const trigger = one(ui.exact(editorTid + ';edtNodeKey;trg_trgSelectNode', modal), 'node picker trigger');
    const packageField = native(ui.inside(modal, editorTid + ';cbxPackageFileName'));
    need(trigger && packageField?.getValue?.(), 'The selected package does not offer a node picker');
    if (trigger.closest('.bg-select-node-trigger-disabled,.x-form-trigger-disabled')) return null;
    click(trigger);
    return true;
  }
  if (!selector && stage === 'closed') {
    const editorTid = 'MF;ModalWindow_JobEditor';
    const main = ui.inside(modal, editorTid + ';JobEditor;t.br;tb');
    const cmp = native(main);
    const tab = cmp?.tab?.el?.dom ?? cmp?.el?.dom ?? main;
    const cancel = ui.inside(modal, editorTid + ';btnCancel');
    return hitPoint(tab) && hitPoint(cancel) ? true : null;
  }
  if (!selector) return null;
  need(!state.selector || state.selector === selector, 'The scheduler node picker was replaced');
  const body = one(all('[data-tid]', selector).filter(el => {
    const cmp = native(el);
    return [cmp, cmp?.Controller].some(value => value?.$className === 'bg.app.scheduler.view.NodeSelector');
  }), 'NodeSelector');
  if (!body) return null;
  state.selector = selector;
  if (stage === 'closed') return null;
  if (stage === 'tree') {
    const treeMode = one(all('[data-tid]', body).filter(el => el.getAttribute('data-tid').endsWith(';btnTreeMode')), 'tree mode');
    need(treeMode && native(treeMode), 'The scheduler node tree mode is unavailable');
    if (!treeMode.classList.contains('x-btn-pressed')) click(treeMode);
    return true;
  }
  if (stage === 'cancel') {
    click(ui.control(selector, tid + ';btnCancel'));
    return true;
  }

  const tree = one(all('[data-tid]', body).filter(el => el.getAttribute('data-tid').endsWith(';TreeNodeSelector')),
    'scheduler node tree');
  if (!tree) return null;
  const view = native(tree)?.getView?.();
  need(view, 'The visible node picker has no bound tree view');
  const match = one(all('[data-tid]', tree).filter(el =>
    /;colTreeGuid(?:_|$)/.test(el.getAttribute('data-tid')) && guid(ui.text(el)) === guid(task.parameters.node_guid)),
    'scheduler GUID cell');
  if (!match) return null;
  const row = match.closest('.x-grid-item');
  const record = row && view.getRecord(row);
  need(record && view.getNode(record) === row, 'The scheduler node cell has no verified record');
  const name = one(all('[data-tid]', row).filter(el => /;colTreeName(?:_|$)/.test(el.getAttribute('data-tid'))),
    'scheduler node name');
  need(visible(name) && ui.text(name) === task.parameters.node_name, 'The node name does not match the requested GUID');
  const icon = one(all('img.x-action-col-icon[role="button"]', match), 'scheduler node checkmark');
  need(icon, 'The node selection checkmark is unavailable');
  if (stage === 'select') {
    if (!icon.classList.contains('bg-node-checked')) {
      need(icon.classList.contains('bg-node-unchecked'), 'The node selection state cannot be verified');
      click(icon);
    }
    return true;
  }
  need(stage === 'apply', 'Unknown scheduler node selector stage');
  if (icon.classList.contains('bg-node-unchecked')) return null;
  need(icon.classList.contains('bg-node-checked'), 'The selected node changed');
  const apply = ui.inside(selector, tid + ';btnApply');
  const component = native(apply);
  if (!apply || apply.disabled || component?.isDisabled?.() === true || component?.disabled === true ||
      apply.closest('.x-item-disabled,.x-btn-disabled,[aria-disabled="true"]')) return null;
  click(ui.control(selector, tid + ';btnApply'));
  return true;
}
