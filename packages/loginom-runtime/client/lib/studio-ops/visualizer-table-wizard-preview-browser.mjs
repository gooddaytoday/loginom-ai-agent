export async function previewSurface(rt, {task, step, arg, nodeId}) {
  const refuse = suffix => ({refusal: 'WIZARD_PREVIEW_' + suffix});
  const clearRefresh = (prep, keepReady = false) => {
    const refresh = prep.wizardTablePreviewRefresh;
    if (!refresh) return;
    refresh.disarm?.();
    refresh.disarm = undefined;
    if (!keepReady) prep.wizardTablePreviewRefresh = null;
  };
  const disown = prep => {
    clearRefresh(prep);
    prep.wizardTablePreviewOwned?.disarm?.();
    prep.wizardTablePreviewOwned = null;
  };
  if (step === 'disown') {
    const prep = globalThis.__loginomDockPreparationV1;
    if (prep?.document === document && prep.id === task.documentId) disown(prep);
    return true;
  }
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
  if (onGraph) disown(prep);
  const wizardPage = controls => controls.map(el => el.getAttribute('data-tid'))
    .find(tid => /;[^;]+Wizard$/.test(tid)) ?? null;
  function wizardSnapshot(wizard) {
    if (!wizard) return null;
    const primitive = value => ['string', 'number', 'boolean'].includes(typeof value) ? value : null;
    const outsidePreview = selector => [...wizard.querySelectorAll(selector)].filter(el =>
      !el.closest(`[data-tid="${previewTid}"], [data-tid="${previewTid};grdPreview"]`));
    try {
      const page = wizardPage(rt.all('[data-tid]', wizard));
      if (!page) return null;
      const editors = outsidePreview('.CodeMirror').map(el => el.CodeMirror.getValue());
      if (editors.some(value => typeof value !== 'string')) return null;
      const fields = outsidePreview('input, textarea, select, [contenteditable="true"]')
        .filter(el => !el.closest('.CodeMirror')).map(el => [
          el.tagName, el.type, el.value,
          el.type === 'checkbox' || el.type === 'radio' ? el.checked : null,
          el.multiple && el.tagName === 'SELECT' ? [...el.selectedOptions].map(option => option.value) : null,
          el.getAttribute('contenteditable') === 'true' ? el.textContent : null,
        ]);
      const checkOwner = '.x-form-type-checkbox, .x-form-type-radio';
      const extChecks = outsidePreview('[role="checkbox"], [role="radio"], ' + checkOwner).map(el => {
        const owner = el.closest(checkOwner) ?? el;
        const cmp = rt.native(el) ?? rt.native(owner);
        return [
          el.getAttribute('data-tid') ?? owner.getAttribute('data-tid'),
          el.getAttribute('role'),
          el.getAttribute('aria-checked'),
          el.classList.contains('x-form-cb-checked') || owner.classList.contains('x-form-cb-checked'),
          primitive(cmp?.getValue?.()),
        ];
      });
      // Hidden wizard pages stay mounted and can hold edited records.
      const seen = new Set();
      const stores = [];
      for (const el of outsidePreview('[data-tid]')) {
        const store = rt.native(el)?.getStore?.();
        if (!store || seen.has(store)) continue;
        seen.add(store);
        const collection = store.getData();
        const records = collection.getSource?.()?.items ?? collection.items;
        stores.push(records.map(({data}) => Object.keys(data).sort()
          .filter(key => key !== 'id').map(key => [key, primitive(data[key])])));
      }
      return JSON.stringify({page, editors, fields, extChecks, stores});
    } catch {
      return null;
    }
  }
  const targetId = nodeId ?? q.node_id;
  if (wizard && (!ownerId || targetId && targetId !== ownerId)) return refuse('SCENARIO_REQUIRED');
  const dialog = rt.one(rt.exact(previewTid).filter(el => rt.native(el)?.hidden !== true));
  const preview = dialog && rt.native(dialog);
  if (dialog && (!wizard || !preview)) return refuse('UNCONFIRMED');
  const owned = prep.wizardTablePreviewOwned;
  const sameWizard = owned && owned.wizard === wizard && owned.nodeId === ownerId;
  const ownsBaseline = baseline => sameWizard && !owned.previewClosed && owned.snapshot === baseline;
  const armPreview = entry => {
    entry.disarm?.();
    entry.preview = dialog;
    entry.previewClosed = false;
    if (typeof preview.on !== 'function') return;
    const markClosed = () => {
      entry.previewClosed = true;
      if (prep.wizardTablePreviewOwned === entry) disown(prep);
    };
    entry.disarm = () => {
      preview.un?.('hide', markClosed);
      preview.un?.('destroy', markClosed);
      entry.disarm = undefined;
    };
    preview.on('hide', markClosed);
    preview.on('destroy', markClosed);
  };
  const overlays = rt.classifyOverlays({prep, ownedWizard: wizard, expectedModal: dialog});
  const blocking = (o, allowed = []) => o.foreignDialogs.some(el => el !== wizard && !allowed.includes(el))
    || o.menus.length > 0
    || o.blockingMasks.some(el => !wizard || !(
      (el === wizard && el.matches?.('.bg-mask-message:not(.x-mask):not(.x-mask-msg)'))
      || (wizard.contains(el) && el.matches?.('.x-mask:not(.x-mask-msg)')
        && !rt.text(el) && Boolean(el.closest?.('.x-item-disabled')))
    ));
  const modalBlocked = (root, prompt) => {
    const scoped = rt.classifyOverlays({prep, ownedWizard: root, expectedModal: prompt});
    const cmp = rt.native(prompt);
    const manager = cmp?.zIndexManager ?? globalThis.Ext?.WindowManager;
    const activeModal = typeof manager?.getActive === 'function' ? manager.getActive() : manager?.front;
    if (activeModal && activeModal !== cmp) return true;
    // Keep only the modal's own backdrop exempt from the loading-mask check.
    const backdrop = manager?.mask?.dom;
    const masks = scoped.masks.filter(el => el !== backdrop || scoped.blockingMasks.includes(el));
    return blocking({...scoped, blockingMasks: masks.filter(el => el !== root
      || !el.matches('.bg-mask-message:not(.x-mask):not(.x-mask-msg)'))});
  };
  const ready = !blocking(overlays);
  const enabled = el => el && !rt.native(el)?.isDisabled?.()
    && !el.disabled && !rt.native(el)?.disabled
    && !el.closest?.('.x-btn-disabled,.x-item-disabled,[aria-disabled="true"]');
  const button = (root, tid) => rt.inside(root, tid);
  const point = el => enabled(el) ? rt.hitPoint(el) : null;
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
    const {result, baseline} = arg;
    if (!matches(result.output)) return refuse('UNCONFIRMED');
    const stillOwned = ownsBaseline(baseline) && owned.preview === dialog;
    if (!result.output.preview_open || !stillOwned || wizardSnapshot(wizard) !== baseline) disown(prep);
    prep.wizardTablePreviewReceipt = result;
    return true;
  }
  if (step === 'entry' || step === 'setup') {
    if (!ready) return step === 'entry' ? refuse('SCENARIO_REQUIRED') : null;
    if (step === 'entry' && wizard) {
      const snapshot = wizardSnapshot(wizard);
      const toolOwned = Boolean(owned && !owned.previewClosed && sameWizard
        && dialog && owned.preview === dialog && snapshot && owned.snapshot === snapshot);
      if (!toolOwned) disown(prep);
      return {node_id: ownerId, wizard: true, preview: Boolean(preview), tool_owned: toolOwned,
        baseline: toolOwned ? snapshot : null};
    }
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
    return point(setup);
  }
  if (step === 'opened' || step === 'deactivation') {
    if (step === 'opened' && wizard && ready) return {wizard: true};
    if (!onGraph || overlays.dialogs.length !== 1) return null;
    const prompt = overlays.dialogs[0];
    const message = button(prompt, 'msgbox;cnt;cnt;cmp') ?? button(prompt, 'msgbox;cnt;cnt');
    if (!/Настройка узла привед[её]т к его деактивации/i.test(rt.text(message))) return null;
    const selected = model.FDiagram.GetSelectedNodes();
    if (selected.length !== 1 || selected[0].FGuid !== nodeId) return refuse('UNCONFIRMED');
    const tabRoot = rt.one(rt.exact(prefix));
    const graphRoot = model.FView.el.dom;
    if (modalBlocked(tabRoot?.contains(graphRoot) ? tabRoot : graphRoot, prompt)) return null;
    if (step === 'opened') return {confirm: true};
    const tid = q.allow_deactivate ? 'yes' : ['no', 'cancel']
      .find(id => rt.text(button(prompt, 'msgbox;tlb;' + id)) === 'Нет');
    const answer = button(prompt, 'msgbox;tlb;' + tid);
    return rt.text(answer) === (q.allow_deactivate ? 'Да' : 'Нет') ? point(answer) : null;
  }
  if (step === 'close-wizard' || step === 'wizard-closed') {
    if (onGraph && ready) return step === 'close-wizard' ? true : state;
    if (!wizard || preview) return null;
    if (step === 'close-wizard') return ready ? point(button(wizard, wizardTid + ';btnClose')) : null;
    if (arg.answer === 'no' && ready) return state;
    if (arg.answer) return null;
    const prompt = rt.one(overlays.dialogs.filter(el => el !== wizard));
    if (!prompt) return null;
    const message = button(prompt, 'msgbox;cnt;cnt;cmp') ?? button(prompt, 'msgbox;cnt;cnt');
    if (rt.text(message) !== 'Вы действительно хотите закрыть мастер настройки?'
      || modalBlocked(wizard, prompt)) return null;
    const intact = arg.preview_armed ? Boolean(ownsBaseline(arg.baseline)) : Boolean(arg.opened);
    const allowDiscard = arg.allow_discard && intact
      && Boolean(arg.baseline) && wizardSnapshot(wizard) === arg.baseline;
    const choices = allowDiscard ? ['yes'] : ['no', 'cancel'];
    const answer = choices.map(id => button(prompt, 'msgbox;tlb;' + id))
      .find(el => rt.text(el) === (allowDiscard ? 'Да' : 'Нет') && enabled(el));
    const hit = point(answer);
    if (hit) disown(prep);
    return hit ? {answer: allowDiscard ? 'yes' : 'no', point: hit} : null;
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
  const grid = preview && rt.native(button(dialog, previewTid + ';grdPreview'));
  const store = grid?.getStore?.();
  const refresh = prep.wizardTablePreviewRefresh;
  const refreshPending = Boolean(arg?.refresh_token && refresh?.token === arg.refresh_token && !refresh.ready);
  if (step === 'table' && !blocking(overlays, [toast])) {
    const panelError = dialog && rt.one(rt.all('[data-tid]', dialog)
      .filter(el => el.getAttribute('data-tid') === previewTid + ';PreviewPanel;cntErrorInfo'));
    const consoleError = !refreshPending && preview?.Controller?.FLoaded && (!store || store.getCount() === 0)
      && rt.all('[data-tid]', dialog).filter(el => /;CodeConsole;(?:.*;)?colMessage_/.test(el.getAttribute('data-tid')))
        .map(rt.text).filter(Boolean).join(' ');
    const message = rt.text(toast ?? panelError) || consoleError;
    if (message) return {...refuse('ERROR'), message: message.slice(0, 400), toast: Boolean(toast)};
  }
  if (!ready) return null;
  if (step === 'close-preview') {
    if (!preview) return true;
    const hit = point(button(dialog, previewTid + ';p.h;close'));
    // The operation may reopen the preview or confirm closing this same wizard.
    if (hit) owned?.disarm?.();
    return hit;
  }
  if (step === 'preview-closed') return !preview;
  if (step === 'wizard' || step === 'next' || step === 'open') {
    if (step === 'open' && preview) return true;
    if (preview) return step === 'wizard' ? {preview: true} : null;
    const controls = rt.all('[data-tid]', wizard);
    const previewButton = rt.one(controls.filter(el => el.getAttribute('data-tid').endsWith(';btnPreview')));
    const next = button(wizard, wizardTid + ';btnNext');
    if (step === 'open') {
      const hit = point(previewButton);
      if (!hit) return null;
      clearRefresh(prep);
      const hidden = rt.one([...document.querySelectorAll(`[data-tid=${JSON.stringify(previewTid)}]`)]);
      const cached = rt.native(hidden);
      const gridEl = rt.one([...(hidden?.querySelectorAll(`[data-tid=${JSON.stringify(previewTid + ';grdPreview')}]`) ?? [])]);
      const cachedGrid = rt.native(gridEl);
      const cachedStore = cachedGrid?.getStore?.();
      if (cached?.Controller?.FLoaded !== true || typeof cachedStore?.on !== 'function') {
        return {...hit, refresh_token: null};
      }

      // The hidden form can resurface with its old loaded grid before BeginLoading.
      const token = (prep.wizardTablePreviewRefreshSequence ?? 0) + 1;
      prep.wizardTablePreviewRefreshSequence = token;
      const events = ['clear', 'beforeload', 'load'];
      const mark = () => {
        entry.ready = true;
        clearRefresh(prep, true);
      };
      const entry = {token, ready: false, disarm() {
        for (const event of events) cachedStore.un?.(event, mark);
        cachedGrid.un?.('reconfigure', mark);
      }};
      prep.wizardTablePreviewRefresh = entry;
      for (const event of events) cachedStore.on(event, mark);
      cachedGrid.on?.('reconfigure', mark);
      return {...hit, refresh_token: token};
    }
    if (step === 'next') return !previewButton ? point(next) : null;
    return {
      available: Boolean(enabled(previewButton)),
      advance: !previewButton && Boolean(enabled(next)),
      page: wizardPage(controls),
      ...(arg?.capture_baseline ? {baseline: wizardSnapshot(wizard)} : {}),
    };
  }
  if (refreshPending || preview?.Controller?.FLoaded !== true || !store || store.isLoading?.()) return null;
  let items;
  if (store.isBufferedStore) {
    const count = store.getCount?.();
    const total = store.getTotalCount?.();
    if (!Number.isInteger(count) || count < 0 || count > 100 || total !== count) return null;
    items = Array.from({length: count}, (_, i) => store.getAt?.(i));
    if (items.some(record => !record)) return null;
  } else {
    const rows = rt.readCompleteStoreRows(store, {maxItems: 100});
    if (!rows.complete) return null;
    items = rows.items;
  }
  const entries = [grid.lockedGrid, grid.normalGrid].flatMap((part, side) =>
    (part?.headerCt?.getGridColumns() ?? []).filter(col => /^\d+$/.test(col.dataIndex)).map(col => ({
      part, col, index: String(col.dataIndex), label: col.text, visible: !col.hidden, pinned: side === 0,
    })));
  const columns = entries.map(({index, label, visible, pinned}) => ({index, label, visible, pinned}));
  if (items.length && !columns.length) return refuse('UNCONFIRMED');
  if (step === 'table') {
    clearRefresh(prep);
    if (arg?.rearm && columns.length) {
      if (arg.opened && !arg.preview_armed) {
        disown(prep);
        if (arg.baseline && wizardSnapshot(wizard) === arg.baseline) {
          const entry = {wizard, nodeId: ownerId, snapshot: arg.baseline, previewClosed: false};
          prep.wizardTablePreviewOwned = entry;
          armPreview(entry);
        }
      } else if (ownsBaseline(arg.baseline) && (!owned.disarm || owned.preview !== dialog)) {
        armPreview(owned);
      }
    }
    const entry = prep.wizardTablePreviewOwned;
    return {columns, row_count: items.length, armed: Boolean(entry && !entry.previewClosed && entry.preview === dialog)};
  }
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
      if (!view.getNode?.(record)) {
        field.part.ensureVisible(record, {animate: false});
        return null;
      }
      const cell = view.getCell(record, field.col, true);
      const cellEl = cell?.dom ?? cell;
      const inner = cellEl && rt.one(rt.all('.x-grid-cell-inner', cellEl));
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
    if (pin) {
      const item = menu.getComponent(value ? 'lockItem' : 'unlockItem');
      const hit = point(item?.el?.dom);
      if (hit) return hit;
      menu.hide();
      return refuse('UNCONFIRMED');
    }
    try {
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
export async function runWizardPreview(page, task, runtime, poll, evaluate, surface, receipt) {
  const q = task.parameters;
  let nodeId, initial, opened = false, deactivated = false, edited = false, previewRequested = false;
  let wizardOwned = false;
  let previewArmed = false;
  let toast = false, message, baseline;
  const shouldReturn = () => q.return_to_scenario ?? opened;
  const step = (step, arg) => evaluate(page, task, runtime, surface, {task, step, arg, nodeId});
  const checked = result => {
    if (!result?.refusal) return result;
    toast ||= result.toast === true;
    message ??= result.message;
    throw Error(result.refusal);
  };
  const wait = (fn, cleanup = false) => poll(page, task.deadline - (cleanup ? 0 : 5000), fn, {label: 'wizard preview'});
  const get = (name, arg, cleanup = false) => wait(async () => checked(await step(name, arg)), cleanup);
  const click = async point => {
    if (point !== true) await page.mouse.click(point.x, point.y);
  };
  const act = async (name, arg, cleanup = false) => click(await get(name, arg, cleanup));
  const outcome = (status, output, code, cleanupComplete = true) => receipt(task, {
    actionKey: task.key, status, output: {...output, package_saved: false}, code, message, cleanupComplete,
    effectPossible: status === 'AMBIGUOUS' || deactivated || edited,
  });
  const fits = (output, {assumeFullRows = false} = {}) => {
    const json = JSON.stringify(outcome('SUCCEEDED', {
      ...output,
      columns_truncated: output.columns.length < output.columns_total,
      rows_truncated: !assumeFullRows && (output.rows.length < output.row_count || output.row_cap_reached),
    }));
    return utf8Bytes(JSON.stringify({result: json})) + utf8Bytes(json) <= task.budget;
  };
  function utf8Bytes(text) {
    let length = 0;
    for (const char of text) {
      const code = char.codePointAt(0);
      length += code < 128 ? 1 : code < 2048 ? 2 : code < 65536 ? 3 : 4;
    }
    return length;
  }
  let previewClose, wizardClose;
  const closePreview = () => previewClose ??= (async () => {
    await act('close-preview', null, true);
    await get('preview-closed', null, true);
  })();
  const closeWizard = (forReopen = false) => wizardClose ??= (async () => {
    await act('close-wizard', null, true);
    const allowDiscard = wizardOwned || Boolean((q.return_to_scenario === true || forReopen) && initial?.tool_owned);
    const state = await get('wizard-closed', {
      allow_discard: allowDiscard, opened: wizardOwned, baseline, preview_armed: previewArmed,
    }, true);
    if (!state.answer) return state;
    await click(state.point);
    return get('wizard-closed', {answer: state.answer}, true);
  })();
  const unsavedChanges = state => outcome(deactivated || edited ? 'FAILED' : 'NOT_APPLIED',
    state, 'WIZARD_PREVIEW_UNSAVED_CHANGES');
  const openWizard = async (initialOpen = false) => {
    const setup = await get('setup');
    if (initialOpen) opened = true;
    wizardOwned = true;
    wizardClose = undefined;
    await click(setup);
    const opening = await get('opened');
    if (!opening.confirm) return;
    deactivated = q.allow_deactivate;
    await act('deactivation');
    if (!q.allow_deactivate) {
      await get('finish', {wizard: false, preview: false}, true);
      throw Error('WIZARD_DEACTIVATION_REQUIRED');
    }
    await wait(async () => checked(await step('opened'))?.wizard === true);
  };
  const openPreview = async () => {
    const captureBaseline = wizardOwned && !previewRequested;
    const wizardArgs = {capture_baseline: captureBaseline};
    let current = await get('wizard', wizardArgs);
    if (captureBaseline) baseline = current.baseline ?? null;
    const visited = new Set();
    while (!current.available && !current.preview) {
      if (!current.advance || visited.has(current.page)) throw Error('WIZARD_PREVIEW_UNAVAILABLE');
      visited.add(current.page);
      await act('next');
      current = await poll(page, Math.min(task.deadline - 5000, Date.now() + 2500), async () => {
        const observed = checked(await step('wizard', wizardArgs));
        return observed && (observed.page !== current.page || observed.available) ? observed : null;
      });
      if (captureBaseline) baseline = current.baseline ?? null;
    }
    previewRequested = true;
    previewClose = undefined;
    let refreshToken = null;
    if (!current.preview) {
      const hit = await get('open');
      refreshToken = hit.refresh_token ?? null;
      await click(hit);
    }
    const table = await get('table', {
      rearm: true, opened: wizardOwned, baseline, preview_armed: previewArmed, refresh_token: refreshToken,
    });
    previewArmed ||= Boolean(table.armed);
    return table;
  };
  if (task.verifyOnly) return await step('verify') ?? outcome('AMBIGUOUS', {}, task.uncertain, false);
  try {
    initial = checked(await step('entry'));
    nodeId = initial.node_id;
    baseline = initial.baseline;
    if (!initial.wizard) await openWizard(true);
    let table = await openPreview();
    let plan;
    try {
      plan = planColumns(table.columns, q.columns, task.commands);
      if (!plan) throw Error('WIZARD_PREVIEW_INVALID');
    } catch (error) {
      const refusals = ['WIZARD_PREVIEW_INVALID', 'WIZARD_PREVIEW_COLUMN_UNAVAILABLE',
        'WIZARD_PREVIEW_COLUMN_AMBIGUOUS'];
      if (!refusals.includes(error.message) || !initial.preview || q.close_preview || shouldReturn() || edited)
        throw error;
      const state = await get('finish', {wizard: true, preview: true}, true);
      return outcome('NOT_APPLIED', state, error.message);
    }
    for (const {command, index, key, value} of plan) {
      await act('column', {command, index});
      edited = true;
      table = await wait(async () => {
        // The table surface waits for the header menu to close.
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
      const layoutDirty = table.columns.some(col => !col.visible || col.pinned)
        || table.columns.some((col, index) => index > 0 && Number(col.index) < Number(table.columns[index - 1].index));
      if (layoutDirty) {
        await closePreview();
        if (!wizardOwned && !initial.tool_owned) {
          const state = await get('finish', {wizard: true, preview: false}, true);
          return unsavedChanges(state);
        }
        const state = await closeWizard(true);
        if (state.wizard_open) return unsavedChanges(state);
        await step('disown');
        previewRequested = false;
        previewArmed = false;
        baseline = undefined;
        await openWizard();
        table = await openPreview();
      }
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
    while (data.columns.length && !fits(data, {assumeFullRows: true})) data.columns.pop();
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
    checked(await step('record', {result, baseline}));
    return result;
  } catch (error) {
    const code = /^WIZARD_(?:PREVIEW_[A-Z_]+|DEACTIVATION_REQUIRED)$/.test(error.message) ? error.message : task.uncertain;
    let state = {};
    try {
      try {
        if (!wizardOwned) await step('disown');
        if (toast) await get('error-toast', null, true);
        if (previewRequested) await closePreview();
        if ((initial?.wizard || wizardOwned) && shouldReturn()) state = await closeWizard();
        else if (wizardClose) state = await wizardClose;
      } finally {
        await step('disown');
      }
    } catch {
      return outcome('AMBIGUOUS', {}, code, false);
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
        const byIndex = intended.filter(col => col.index === name);
        const matches = byIndex.length ? byIndex : intended.filter(col => col.label === name);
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
