export async function previewSurface(rt, {task, step, arg, nodeId}) {
  const refuse = suffix => ({refusal: 'WIZARD_PREVIEW_' + suffix});
  let session;
  try { session = rt.requireSession({allowNested: true}); }
  catch (error) {
    if (step === 'entry') return refuse('SCENARIO_REQUIRED');
    throw error;
  }
  const {prep, app, active, workflow, model, prefix} = session;
  const q = task.parameters;
  const wizardTid = prefix + ';WizrdMCF';
  const previewTid = wizardTid + ';JavaScriptOutputPreviewForm';
  const wizard = rt.one(rt.exact(wizardTid));
  const owner = active?.ParentNode;
  const ownerId = wizard && app.WizardTreeNode && active instanceof app.WizardTreeNode
    && owner?.ParentNode === workflow && model?.FView?.el?.dom === wizard
    && model.FModelNode && model.FModelNode === owner.FModelNode && owner.FGuid;
  const onGraph = !wizard && active === workflow && model instanceof app.ModelForm
    && rt.visible(model.FView?.el?.dom);
  const targetId = nodeId ?? q.node_id;
  if (wizard && (!ownerId || targetId && targetId !== ownerId)) return refuse('SCENARIO_REQUIRED');
  const dialog = rt.one(rt.exact(previewTid).filter(el => rt.native(el)?.hidden !== true));
  const preview = dialog && rt.native(dialog);
  if (dialog && (!wizard || !preview)) return refuse('UNCONFIRMED');
  const overlays = rt.classifyOverlays({prep, ownedWizard: wizard, expectedModal: dialog});
  const blocking = (o, allowed = []) => o.foreignDialogs.some(el => el !== wizard && !allowed.includes(el))
    || o.menus.length > 0
    || o.blockingMasks.some(el => !wizard || !(
      (el === wizard && el.matches?.('.bg-mask-message:not(.x-mask):not(.x-mask-msg)'))
      || (wizard.contains(el) && el.matches?.('.x-mask:not(.x-mask-msg)')
        && !rt.text(el) && Boolean(el.closest?.('.x-item-disabled')))
    ));
  const ready = !blocking(overlays);
  const enabled = el => el && !rt.native(el)?.isDisabled?.()
    && !el.disabled && !rt.native(el)?.disabled
    && !el.closest?.('.x-btn-disabled,.x-item-disabled,[aria-disabled="true"]');
  const button = (root, tid) => rt.inside(root, tid);
  const click = el => {
    if (!enabled(el)) return false;
    el.click();
    return true;
  };
  const state = {
    wizard_open: Boolean(wizard), preview_open: Boolean(preview), returned_to_scenario: onGraph,
  };
  const matches = output => ready && (!wizard || ownerId === output.node_id)
    && Object.keys(state).every(key => output[key] === state[key]);
  if (step === 'verify') {
    const record = prep.wizardTablePreviewReceipt;
    return record?.operation_id === task.operationId && matches(record.output) ? record : null;
  }
  if (step === 'finish') {
    if (!ready || !onGraph && !wizard || state.wizard_open !== arg.wizard
      || state.preview_open !== arg.preview) return null;
    return state;
  }
  if (step === 'record') {
    if (!matches(arg.output)) return refuse('UNCONFIRMED');
    prep.wizardTablePreviewReceipt = arg;
    return true;
  }
  if (step === 'entry' || step === 'setup') {
    if (!ready) return step === 'entry' ? refuse('SCENARIO_REQUIRED') : null;
    if (step === 'entry' && wizard) return {node_id: ownerId, wizard: true, preview: Boolean(preview)};
    const diagram = onGraph && model.FDiagram;
    const node = rt.one(diagram?.FNodes?.FCollection?.filter(n => n.FGuid === targetId) ?? []);
    if (!node) return refuse('SCENARIO_REQUIRED');
    if (!q.allow_deactivate && Number(await node.data?.Status) === 4) return {refusal: 'WIZARD_DEACTIVATION_REQUIRED'};
    if (step === 'entry') return {node_id: node.FGuid, wizard: false};
    if (diagram.GetSelectedNodes()[0] !== node || diagram.GetSelectedNodes().length !== 1
      || diagram.GetSelectedAnnotations().length) diagram.SelectItems([node], []);
    const selected = diagram.GetSelectedNodes();
    if (selected.length !== 1 || selected[0] !== node || diagram.GetSelectedAnnotations().length) return null;
    const setup = button(model.FView.el.dom, prefix + ';ModelForm;btnSetup');
    if (!enabled(setup)) return null;
    if (!q.allow_deactivate && Number(await node.data?.Status) === 4) return {refusal: 'WIZARD_DEACTIVATION_REQUIRED'};
    return click(setup);
  }
  if (step === 'opened' || step === 'deactivation') {
    if (step === 'opened' && wizard && ready) return {wizard: true};
    if (!onGraph || overlays.dialogs.length !== 1) return null;
    const prompt = overlays.dialogs[0];
    const message = button(prompt, 'msgbox;cnt;cnt;cmp') ?? button(prompt, 'msgbox;cnt;cnt');
    if (!/Настройка узла привед[её]т к его деактивации/i.test(rt.text(message))) return null;
    const selected = model.FDiagram.GetSelectedNodes();
    if (selected.length !== 1 || selected[0].FGuid !== nodeId) return refuse('UNCONFIRMED');
    const scoped = rt.classifyOverlays({prep, ownedWizard: model.FView.el.dom, expectedModal: prompt});
    if (blocking(scoped)) return null;
    if (step === 'opened') return {confirm: true};
    const tid = q.allow_deactivate ? 'yes' : ['no', 'cancel']
      .find(id => rt.text(button(prompt, 'msgbox;tlb;' + id)) === 'Нет');
    const answer = button(prompt, 'msgbox;tlb;' + tid);
    return rt.text(answer) === (q.allow_deactivate ? 'Да' : 'Нет') && click(answer);
  }
  if (step === 'close-wizard' || step === 'wizard-closed') {
    if (onGraph && ready) return step === 'close-wizard' ? true : state;
    if (!wizard || preview) return null;
    if (step === 'close-wizard') return ready && click(button(wizard, wizardTid + ';btnClose'));
    if (arg.answer === 'no' && ready) return state;
    if (arg.answer) return null;
    const confirm = rt.findCloseConfirmDialog({prep, ownedWizard: wizard});
    if (!confirm) return null;
    if (arg.allow_discard) return click(confirm.yesButton) ? {answer: 'yes'} : null;
    const decline = ['msgbox;tlb;no', 'msgbox;tlb;cancel']
      .map(tid => button(confirm.dialog, tid)).find(el => rt.text(el) === 'Нет' && enabled(el));
    return click(decline) ? {answer: 'no'} : null;
  }
  if (!wizard) return null;
  const toast = rt.one(rt.all('.x-window.bg-notify-msg-color-error')
    .filter(el => rt.native(el)?.$className === 'Ext.window.Toast'));
  if (step === 'error-toast') {
    if (!toast) return true;
    if (blocking(overlays, [toast])) return null;
    rt.native(toast).close();
    return true;
  }
  const store = preview && rt.native(button(dialog, previewTid + ';grdPreview'))?.getStore();
  if (step === 'table' && !blocking(overlays, [toast])) {
    const panelError = dialog && rt.one(rt.all('[data-tid]', dialog)
      .filter(el => el.getAttribute('data-tid') === previewTid + ';PreviewPanel;cntErrorInfo'));
    const consoleError = preview?.Controller?.FLoaded && (!store || store.getCount() === 0)
      && rt.all('[data-tid]', dialog).filter(el => /;CodeConsole;(?:.*;)?colMessage_/.test(el.getAttribute('data-tid')))
        .map(rt.text).filter(Boolean).join(' ');
    const message = rt.text(toast ?? panelError) || consoleError;
    if (message) return {...refuse('ERROR'), message: message.slice(0, 400), toast: Boolean(toast)};
  }
  if (!ready) return null;
  if (step === 'close-preview') return !preview || click(button(dialog, previewTid + ';p.h;close'));
  if (step === 'preview-closed') return !preview;
  if (step === 'wizard' || step === 'next' || step === 'open') {
    if (preview) return {preview: true};
    const controls = rt.all('[data-tid]', wizard);
    const previewButton = rt.one(controls.filter(el => el.getAttribute('data-tid').endsWith(';btnPreview')));
    const next = button(wizard, wizardTid + ';btnNext');
    if (step === 'open') return click(previewButton);
    if (step === 'next') return !previewButton && click(next);
    return {
      available: Boolean(enabled(previewButton)),
      advance: !previewButton && Boolean(enabled(next)),
      page: controls.map(el => el.getAttribute('data-tid')).find(tid => /;[^;]+Wizard$/.test(tid)) ?? null,
    };
  }
  if (!preview?.Controller?.FLoaded) return null;
  const grid = rt.native(button(dialog, previewTid + ';grdPreview'));
  const {complete, items} = rt.readCompleteStoreRows(store, {maxItems: 100});
  if (!complete) return null;
  const entries = [grid.lockedGrid, grid.normalGrid].flatMap((part, side) =>
    (part?.headerCt?.getGridColumns() ?? []).filter(col => /^\d+$/.test(col.dataIndex)).map(col => ({
      part, col, index: String(col.dataIndex), label: col.text, visible: !col.hidden, pinned: side === 0,
    })));
  const columns = entries.map(({index, label, visible, pinned}) => ({index, label, visible, pinned}));
  if (step === 'table') return {columns, row_count: items.length};
  if (step === 'row') {
    const record = items[arg.row];
    const values = [];
    let length = 0;
    for (const index of arg.indices) {
      const field = entries.find(entry => entry.index === index && entry.visible);
      if (!field || !record) return null;
      if (record.data[index] == null) {
        values.push(null);
        continue;
      }
      const view = field.part.getView();
      const cell = view.getCell(record, field.col, true);
      const inner = cell && rt.one(rt.all('.x-grid-cell-inner', cell));
      if (!inner) {
        field.part.ensureVisible(record, {animate: false});
        return null;
      }
      const text = inner.textContent;
      length += text.length;
      if (length > task.budget) return {oversize: true};
      values.push(text === '\u00a0' ? '' : text);
    }
    return {values};
  }
  if (step === 'column') {
    const field = entries.find(entry => entry.index === arg.index);
    if (!field) return refuse('UNCONFIRMED');
    const pin = arg.command === 'pin' || arg.command === 'unpin';
    const value = arg.command === 'pin' || arg.command === 'show';
    const key = pin ? 'pinned' : 'visible';
    if (field[key] === value) return true;
    // Hidden columns are available through a rendered header on the same side.
    const hdr = field.part.headerCt;
    const anchor = field.visible ? field.col : pin ? null : hdr.getVisibleGridColumns().find(col => rt.visible(col.el?.dom));
    if (!rt.visible(anchor?.el?.dom)) return refuse('INVALID');
    hdr.showMenuBy(null, anchor.el.dom, anchor);
    const menu = hdr.getMenu();
    try {
      if (pin) {
        const item = menu.getComponent(value ? 'lockItem' : 'unlockItem');
        return click(item?.el?.dom) ? true : refuse('INVALID');
      }
      const submenu = menu.getComponent('columnItem')?.getMenu();
      const item = submenu?.items.findBy(item => item.headerId === field.col.id);
      if (!item || item.isDisabled?.()) return refuse('INVALID');
      item.setChecked(value);
      return true;
    } finally {
      menu.hide();
    }
  }
  return null;
}
export async function runWizardPreview(page, task, runtime, poll, evaluate, surface, receipt, wireSize) {
  const q = task.parameters;
  let nodeId, initial, opened = false, deactivated = false, edited = false, previewRequested = false;
  let toast = false, message;
  const shouldReturn = () => q.return_to_scenario ?? opened;
  const step = (step, arg) => evaluate(page, task, runtime, surface, {task, step, arg, nodeId});
  const checked = result => {
    if (!result?.refusal) return result;
    toast ||= result.toast === true;
    message = result.message;
    throw Error(result.refusal);
  };
  const wait = (fn, cleanup = false) => poll(page, task.deadline - (cleanup ? 0 : 5000), fn, {label: 'wizard preview'});
  const get = (name, arg, cleanup = false) => wait(async () => checked(await step(name, arg)), cleanup);
  const outcome = (status, output, code, cleanupComplete = true) => receipt(task, {
    actionKey: task.key, status, output: {...output, package_saved: false}, code, message, cleanupComplete,
    effectPossible: status === 'AMBIGUOUS' || deactivated || edited,
  });
  const fits = output => {
    const result = outcome('SUCCEEDED', output);
    return wireSize(result) + Buffer.byteLength(JSON.stringify(result)) <= task.budget;
  };
  const closePreview = async () => {
    await get('close-preview', null, true);
    await get('preview-closed', null, true);
  };
  const closeWizard = async () => {
    await get('close-wizard', null, true);
    let answer;
    return wait(async () => {
      const state = checked(await step('wizard-closed', {answer, allow_discard: opened}));
      if (!state?.answer) return state;
      answer = state.answer;
      return null;
    }, true);
  };
  const unsavedChanges = state => outcome(deactivated || edited ? 'FAILED' : 'NOT_APPLIED',
    state, 'WIZARD_PREVIEW_UNSAVED_CHANGES');
  const openPreview = async () => {
    let current = await get('wizard');
    const visited = new Set();
    while (!current.available && !current.preview) {
      if (!current.advance || visited.has(current.page)) throw Error('WIZARD_PREVIEW_UNAVAILABLE');
      visited.add(current.page);
      await get('next');
      current = await poll(page, Math.min(task.deadline - 5000, Date.now() + 2500), async () => {
        const observed = checked(await step('wizard'));
        return observed && (observed.page !== current.page || observed.available) ? observed : null;
      }).catch(() => { throw Error('WIZARD_PREVIEW_UNAVAILABLE'); });
    }
    previewRequested = true;
    if (!current.preview) await get('open');
    return get('table');
  };
  if (task.verifyOnly) return await step('verify') ?? outcome('AMBIGUOUS', {}, task.uncertain, false);
  try {
    initial = checked(await step('entry'));
    nodeId = initial.node_id;
    if (!initial.wizard) {
      await get('setup');
      opened = true;
      const opening = await get('opened');
      if (opening.confirm) {
        deactivated = q.allow_deactivate;
        await get('deactivation');
        if (!q.allow_deactivate) {
          await get('finish', {wizard: false, preview: false}, true);
          throw Error('WIZARD_DEACTIVATION_REQUIRED');
        }
        await wait(async () => checked(await step('opened'))?.wizard === true);
      }
    }
    let table = await openPreview();
    const plan = planColumns(table.columns, q.columns, task.commands);
    if (!plan) {
      if (initial.preview && !q.close_preview && !shouldReturn()) {
        const state = await get('finish', {wizard: true, preview: true}, true);
        return outcome('NOT_APPLIED', state, 'WIZARD_PREVIEW_INVALID');
      }
      throw Error('WIZARD_PREVIEW_INVALID');
    }
    for (const {command, index, key, value} of plan) {
      await get('column', {command, index});
      edited = true;
      table = await wait(async () => {
        const observed = checked(await step('table'));
        return observed?.columns.some(col => col.index === index && col[key] === value) ? observed : null;
      });
    }
    if (plan.some(({index, key, value}) => !table.columns.some(c => c.index === index && c[key] === value)))
      throw Error(task.uncertain);
    if (q.reopen_preview) {
      await closePreview();
      await get('wizard');
      table = await openPreview();
    }
    const returns = shouldReturn();
    const data = {
      document_id: q.document_id, workflow_id: q.workflow_id, node_id: nodeId,
      wizard_opened_by_tool: opened, wizard_open: !returns, preview_open: !returns && !q.close_preview,
      returned_to_scenario: returns, row_cap: 100, row_count: table.row_count,
      row_cap_reached: table.row_count >= 100, rows_truncated: true,
      columns_total: table.columns.length, columns_truncated: true,
      columns: [...table.columns.filter(c => c.visible), ...table.columns.filter(c => !c.visible)].slice(0, q.max_columns),
      rows: [], capabilities: task.capabilities,
    };
    while (data.columns.length && !fits(data)) data.columns.pop();
    data.columns_truncated = data.columns.length < data.columns_total;
    const indices = data.columns.filter(c => c.visible).map(c => c.index);
    for (let row = 0; indices.length && row < Math.min(q.max_rows, table.row_count); row++) {
      const observed = await get('row', {row, indices});
      if (observed.oversize) break;
      data.rows.push(observed.values);
      if (!fits(data)) {
        data.rows.pop();
        break;
      }
    }
    data.rows_truncated = data.rows.length < data.row_count || data.row_cap_reached;
    if (!data.preview_open) await closePreview();
    if (returns) {
      const state = await closeWizard();
      if (state.wizard_open) return unsavedChanges(state);
    }
    Object.assign(data, await get('finish', {wizard: data.wizard_open, preview: data.preview_open}, true));
    const result = outcome('SUCCEEDED', data);
    checked(await step('record', result));
    return result;
  } catch (error) {
    const code = /^WIZARD_(?:PREVIEW_[A-Z_]+|DEACTIVATION_REQUIRED)$/.test(error.message) ? error.message : task.uncertain;
    let state = {};
    try {
      if (toast) await get('error-toast', null, true);
      if (previewRequested) await closePreview();
      if ((initial?.wizard || opened) && shouldReturn()) {
        state = await closeWizard();
        if (state.wizard_open) return unsavedChanges(state);
      }
    } catch {
      return outcome('AMBIGUOUS', {}, task.uncertain, false);
    }
    const status = code === task.uncertain ? 'AMBIGUOUS' : deactivated || edited ? 'FAILED' : 'NOT_APPLIED';
    return outcome(status, state, code, state.returned_to_scenario || status !== 'AMBIGUOUS');
  }
  function planColumns(columns, changes, commands) {
    const plan = [];
    const resolved = [];
    const intended = columns.map(col => ({...col}));
    for (const command of commands) {
      const key = command === 'pin' || command === 'unpin' ? 'pinned' : 'visible';
      const value = command === 'pin' || command === 'show';
      const seen = new Set();
      for (const name of changes?.[command] ?? []) {
        const matches = intended.filter(col => col.label === name || col.index === name);
        if (!matches.length) throw Error('WIZARD_PREVIEW_COLUMN_UNAVAILABLE');
        if (matches.length > 1) throw Error('WIZARD_PREVIEW_COLUMN_AMBIGUOUS');
        const col = matches[0];
        if (seen.has(col.index) || resolved.some(p => p.index === col.index
          && (p.key === key && p.value !== value || p.command === 'pin' && command === 'hide'))) {
          throw Error('WIZARD_PREVIEW_INVALID');
        }
        if (key === 'pinned' && !col.visible) return null;
        seen.add(col.index);
        const change = {command, index: col.index, key, value};
        resolved.push(change);
        if (col[key] !== value) plan.push(change);
        col[key] = value;
      }
    }
    if (plan.length) {
      for (const pinned of [true, false]) {
        const side = intended.filter(col => col.pinned === pinned);
        // A hidden column needs a visible header on its own side to be restored.
        if (side.length && !side.some(col => col.visible)) return null;
      }
    }
    return plan;
  }
}
