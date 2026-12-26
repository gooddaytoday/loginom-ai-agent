export async function runWebServicesModes(
  page, task, runtime, poll, evaluate, surface, receipt, config, readPreviewRows, canvasNodeBody,
) {
  function utf8ByteLength(text) {
    let bytes = 0;
    for (const character of text) {
      const codePoint = character.codePointAt(0);
      if (codePoint < 0x80) bytes += 1;
      else if (codePoint < 0x800) bytes += 2;
      else if (codePoint < 0x10000) bytes += 3;
      else bytes += 4;
    }
    return bytes;
  }

  const driver = {
    toString: () => `(rt,args)=> (${surface})(rt,args,${poll},${readPreviewRows},${canvasNodeBody})`,
  };
  const step = command => evaluate(page, task, runtime, driver, { task, command, config });
  let next = await step('start');
  while (!next.done) {
    let command = 'next';
    try {
      const { x, y, move } = next.value;
      if (move) await page.mouse.move(x, y);
      else await page.mouse.click(x, y, { button: 'right' });
    } catch {
      command = 'gesture_failed';
    }
    next = await step(command);
  }
  const result = next.value;
  if (result.output?.previews && utf8ByteLength(JSON.stringify(result.output)) > config.budget) {
    return receipt(task, { actionKey: config.key, status: 'NOT_APPLIED', code: 'VARIABLES_PREVIEW_BUDGET',
      output: { package_saved: false } });
  }
  return receipt(task, { actionKey: config.key, output: { package_saved: false }, ...result });
}

export async function webServicesModesSurface(rt, { task, command, config }, poll, readPreviewRows, canvasNodeBody) {
  const p = task.parameters;
  const writable = p.action.endsWith('_set');
  const session = () => rt.requireSession({ writable });
  const prep = globalThis.__loginomDockPreparationV1;
  if (command !== 'start') {
    const owner = prep?.webServicesModes;
    rt.need(owner?.id === task.operationId, 'Web services gesture lost its owner');
    const next = command === 'next'
      ? await owner.flow.next()
      : await owner.flow.throw(Error('WEB_SERVICES_TARGET_UNAVAILABLE'));
    if (next.done) delete prep.webServicesModes;
    return next;
  }

  let state;
  try {
    state = session();
  } catch {
    return { done: true, value: { status: 'NOT_APPLIED', code: 'WEB_SERVICES_SCENARIO_REQUIRED' } };
  }
  const owner = { id: task.operationId, flow: run() };
  prep.webServicesModes = owner;
  const next = await owner.flow.next();
  if (next.done) delete prep.webServicesModes;
  return next;

  async function* run() {
    const { model, prefix, active, controller, pkg, main, card, conn, owner, prepare } = state;
    const diagram = model?.FDiagram;
    const graph = diagram?.FmxGraph;
    const batchForm = 'ConfigureBatchProcModesForm';
    const packageForm = 'PackageForm';
    const properties = p.action.startsWith('deactivation_');
    const pageTimer = { waitForTimeout: ms => new Promise(resolve => setTimeout(resolve, ms)) };
    const wait = (fn, code, cleanup = false) => poll(
      pageTimer, Math.min(task.deadline - (cleanup ? 0 : 1_000), Date.now() + 2_500), fn,
    ).catch(error => {
      if (error.message.startsWith('Timed out waiting for')) throw Error(code);
      throw error;
    });
    let form;
    let pendingForm;
    let menuOwner;
    let previewOwner;
    let batchSelection;
    let closeTid = (properties ? packageForm : batchForm) + ';btnCancel';
    let applyStarted = false;
    const find = tid => rt.one(rt.exact(tid), tid);
    const overlays = expectedModal => rt.classifyOverlays({ prep, expectedModal });
    const quiet = () => !overlays().hasBlockingOverlay;
    const blocksCanvas = ({ dialogs, menus, blockingMasks }) =>
      dialogs.length || menus.length || blockingMasks.some(mask =>
        mask.getAttribute('data-tid') !== prefix + ';ModelForm' ||
        !mask.matches('.bg-mask-message:not(.x-mask):not(.x-mask-msg)'));
    const packageList = pkg.ParentNode;
    const packageFile = pkg.PackageFileName;
    const guard = () => {
      if (!properties || controller.Node?.data?.node === active) return session();
      rt.need(controller.Node?.data?.node === packageList && pkg.ParentNode === packageList &&
        Date.now() < task.deadline && globalThis.__loginomDockPreparationV1 === prep && prep.document === document &&
        prep.receipts.get(task.sourceOperation) === prepare && !prep.stepActivation &&
        !prep.connectionGuard?.get(task.sessionId)?.pending &&
        main.Items.Workspace.getActiveTab() === card && state.tab.classList.contains('x-tab-active') &&
        pkg.PackageFileName === packageFile &&
        main.FMapTree.FServerConnection === conn && conn.Connected === true && !main.FReconnecting &&
        conn.UserName === owner.account && conn.Session === owner.nativeSession &&
        conn.FRemoteSession === owner.remote && conn.FSession === owner.local && (!writable || pkg.ReadOnly === false),
      'WEB_SERVICES_SCENARIO_REQUIRED');
    };

    const checkForm = (allowPreviewLoading = false) => {
      guard();
      rt.need(rt.visible(form), 'WEB_SERVICES_FORM_BLOCKED');
      if (previewOwner) rt.need(previewOwner() === form, 'PREVIEW_UNAVAILABLE');
      const overlay = overlays(form);
      if (!overlay.hasBlockingOverlay) return true;
      rt.need(allowPreviewLoading && previewOwner && !overlay.foreignDialogs.length && !overlay.menus.length &&
        overlay.blockingMasks.every(mask => form.contains(mask) &&
          mask.getAttribute('data-tid') === form.getAttribute('data-tid') + ';PreviewForm' &&
          mask.matches('.bg-preview-form.bg-mask-message')), 'WEB_SERVICES_FORM_BLOCKED');
      return false;
    };
    const closeForm = async (control, cleanup = false) => {
      checkForm(cleanup);
      const button = previewOwner ? rt.inside(form, control) : rt.control(form, control);
      rt.need(rt.hitPoint(button), 'WEB_SERVICES_CLOSE_UNAVAILABLE');
      if (control.endsWith(';btnApply')) applyStarted = true;
      button.click();
      await wait(() => {
        guard();
        return !rt.visible(form) && quiet();
      }, 'WEB_SERVICES_FORM_UNCONFIRMED', cleanup);
      form = null;
      previewOwner = null;
    };

    const menuFor = () => {
      rt.need(session().model === model, 'WEB_SERVICES_TARGET_UNAVAILABLE');
      const { blockingMasks, dialogs, menus } = overlays();
      rt.need(!blockingMasks.length && !dialogs.length, 'WEB_SERVICES_FORM_BLOCKED');
      const menu = find('mn');
      if (!menu && !menus.length) return null;
      const owned = menuOwner?.();
      rt.need(menu && owned?.el?.dom === menu && rt.native(menu) === owned &&
        menus.every(el => el === menu), 'WEB_SERVICES_MENU_OWNER_CHANGED');
      return menu;
    };

    const takeForm = async (tid, code) => {
      pendingForm = tid;
      form = await wait(() => {
        guard();
        return previewOwner ? previewOwner() : find(tid);
      }, code);
      pendingForm = null;
      if (!previewOwner) checkForm();
    };

    async function* openMenu(cell, identify) {
      const point = await wait(() => {
        rt.need(session().model === model, 'WEB_SERVICES_TARGET_UNAVAILABLE');
        const overlay = overlays();
        rt.need(!blocksCanvas(overlay), 'WEB_SERVICES_FORM_BLOCKED');
        if (overlay.hasBlockingOverlay) return null;

        const drawing = graph?.view.getState(cell)?.shape?.node;
        const canvas = graph?.container;
        if (!rt.visible(drawing) || !canvas?.contains(drawing)) return null;
        const frame = canvas.getBoundingClientRect();
        const tid = drawing.getAttribute('data-tid');
        const hitsCell = ({ x, y }) => {
          const hit = document.elementFromPoint(x, y);
          const hitTid = hit?.closest('[data-tid]')?.getAttribute('data-tid');
          return drawing.contains(hit) && (!tid || hitTid === tid) &&
            graph.getCellAt(x - frame.x + (canvas.scrollLeft ?? 0),
              y - frame.y + (canvas.scrollTop ?? 0)) === cell;
        };
        const center = rt.hitPoint(drawing);
        if (center && hitsCell(center)) return center;

        // The node's control strip can obscure its center.
        const box = drawing.getBoundingClientRect();
        for (const [dx, dy] of [[.25, .5], [.75, .5], [.5, .25], [.5, .75], [.25, .25], [.75, .75]]) {
          const candidate = { x: box.x + box.width * dx, y: box.y + box.height * dy };
          if (hitsCell(candidate)) return candidate;
        }
        return null;
      }, 'WEB_SERVICES_TARGET_UNAVAILABLE');
      menuOwner = identify;
      yield point;
    }

    const tryReadBatch = () => {
      checkForm();
      const component = name => rt.native(rt.inside(form, batchForm + ';' + name));
      const flags = Object.fromEntries(Object.entries(config.batchFields).map(([field, name]) =>
        [field, component(name)?.getValue?.()]));
      const modes = Object.entries(config.ownModes).map(([mode, name]) => [mode, component(name)?.getValue?.()]);
      const selected = modes.filter(([, value]) => value === true);
      if (!Object.values(flags).every(value => typeof value === 'boolean') || selected.length !== 1 ||
          !modes.every(([, value]) => typeof value === 'boolean')) return null;
      return { ...flags, own_mode: selected[0][0] };
    };

    const batchNode = () => {
      rt.need(session().model === model && model.FDiagram === diagram && diagram?.FmxGraph === graph,
        'WEB_SERVICES_TARGET_UNAVAILABLE');
      const matches = (diagram?.FNodes?.FCollection ?? []).filter(node => node.FGuid === p.node_id);
      rt.need(matches.length === 1 && matches[0].FCell, 'WEB_SERVICES_NODE_UNAVAILABLE');
      return matches[0];
    };

    const isBatchSelection = (node, selected) => selected.length === 1 && selected[0] != null &&
      (selected[0] === node.FCell || selected[0] === node.FLabel?.FCell);

    async function* showBatch(node) {
      const unavailable = 'WEB_SERVICES_TARGET_UNAVAILABLE';
      const locate = allowMove => wait(() => {
        rt.need(batchNode() === node, unavailable);
        const overlay = overlays();
        rt.need(!blocksCanvas(overlay), 'WEB_SERVICES_FORM_BLOCKED');
        if (overlay.hasBlockingOverlay) return null;

        const selected = graph.getSelectionCells();
        rt.need(!selected.length || isBatchSelection(node, selected), unavailable);
        const canvas = graph?.container;
        const shape = graph?.view?.getState(node.FCell)?.shape?.node;
        const body = canvas && canvasNodeBody(rt, { graph, canvas }, node, shape);
        const point = body?.points.find(body.hits);
        if (point) return { point };
        const away = allowMove && body?.emptyPoint();
        return away ? { away } : null;
      }, unavailable);

      let target = await locate(true);
      if (target.away) {
        yield { ...target.away, move: true };
        target = await locate(true);
        if (target.away) {
          const selected = graph.getSelectionCells();
          rt.need(isBatchSelection(node, selected), unavailable);
          batchSelection ??= { label: selected[0] !== node.FCell };
          if (typeof graph.clearSelection === 'function') graph.clearSelection();
          else diagram.SelectItems([], []);
          target = await locate(false);
        }
      }

      menuOwner = () => isBatchSelection(node, graph.getSelectionCells()) ? model.FNodeContextMenu : null;
      yield target.point;
    }

    function restoreBatchSelection() {
      const node = batchNode();
      const cell = batchSelection.label ? node.FLabel?.FCell : node.FCell;
      const selected = graph.getSelectionCells();
      rt.need(cell && (!selected.length || isBatchSelection(node, selected)), 'WEB_SERVICES_CLEANUP_UNCONFIRMED');
      if (selected[0] !== cell) graph.setSelectionCells([cell]);
      const restored = graph.getSelectionCells();
      rt.need(restored.length === 1 && restored[0] === cell, 'WEB_SERVICES_CLEANUP_UNCONFIRMED');
    }

    async function openBatch() {
      const menu = await wait(menuFor, 'BATCH_MODES_UNAVAILABLE');
      const item = rt.inside(menu, 'mn;mniNodeBatchMode');
      rt.need(rt.hitPoint(item), 'BATCH_MODES_UNAVAILABLE');
      item.click();
      await takeForm(batchForm, 'BATCH_MODES_UNAVAILABLE');
      return wait(tryReadBatch, 'BATCH_MODES_STATE_UNAVAILABLE');
    }

    const show = async target => {
      guard();
      rt.need(quiet(), 'WEB_SERVICES_FORM_BLOCKED');
      const record = controller.FMapStore?.GetNodeByRef(target);
      rt.need(target && record?.data?.node === target, 'PACKAGE_PROPERTIES_UNAVAILABLE');
      await controller.DoShowNode(record);
      await wait(() => controller.Node?.data?.node === target, 'PACKAGE_PROPERTIES_UNAVAILABLE', target === active);
    };

    const readDeactivation = () => {
      checkForm();
      const raw = rt.native(rt.inside(form, packageForm + ';cbxDeactivateUpstreamOnCompletion'))?.getValue?.();
      const code = [0, 1, 2].find(value => raw === value || raw === String(value));
      rt.need(code !== undefined, 'DEACTIVATION_MODE_UNAVAILABLE');
      return code;
    };

    const openProperties = async () => {
      const list = await wait(() => {
        guard();
        return quiet() && controller.Node?.data?.node === packageList && controller.FController?.Items?.grdPackagesList;
      }, 'PACKAGE_PROPERTIES_UNAVAILABLE');
      const row = rt.one(list.getStore().getRange().filter(record => record.data?.PackageNode === pkg), 'package row');
      rt.need(row, 'PACKAGE_PROPERTIES_UNAVAILABLE');
      const selection = list.getSelectionModel();
      selection.select(row);
      const selected = selection.getSelection();
      rt.need(selected.length === 1 && selected[0] === row, 'PACKAGE_PROPERTIES_UNAVAILABLE');
      const root = controller.FController.FView.el.dom;
      rt.control(root, prefix + ';PackagesListForm;btnEdit').click();
      await takeForm(packageForm, 'PACKAGE_PROPERTIES_UNAVAILABLE');
    };

    const runDeactivation = async () => {
      await show(packageList);
      await openProperties();
      const previous_code = readDeactivation();
      if (!writable) return { code: previous_code, mode: config.modes[previous_code] };
      const desired = config.modes.indexOf(p.mode);
      if (desired !== previous_code) {
        const combo = rt.control(form, packageForm + ';cbxDeactivateUpstreamOnCompletion');
        rt.native(combo).setValue(desired);
        rt.need(readDeactivation() === desired, 'DEACTIVATION_EDIT_UNCONFIRMED');
      }
      const applied = p.apply !== false;
      await closeForm(packageForm + (applied ? ';btnApply' : ';btnCancel'));
      await openProperties();
      const code = readDeactivation();
      rt.need(code === (applied ? desired : previous_code), 'DEACTIVATION_READBACK_MISMATCH');
      return { previous_code, code, mode: config.modes[code], applied };
    };

    let result;
    let error;
    let clean = true;
    const initialOverlay = overlays();
    if (properties ? initialOverlay.hasBlockingOverlay : blocksCanvas(initialOverlay)) {
      return { status: 'NOT_APPLIED', code: 'WEB_SERVICES_FORM_BLOCKED' };
    }
    try {
      if (properties) result = await runDeactivation();
      else if (p.action === 'read_request_id') result = yield* runPreviews();
      else result = yield* runBatch();
    } catch (failure) {
      error = /^[A-Z][A-Z_]+$/.test(failure.message) ? failure.message : 'WEB_SERVICES_PREFLIGHT';
    } finally {
      try {
        guard();
        if (pendingForm) clean = false;
        if (rt.visible(form)) await closeForm(closeTid, true);
        if (menuOwner) {
          const menu = menuFor();
          if (menu) rt.native(menu).hide();
        }
        if (properties && controller.Node?.data?.node !== active) await show(active);
        await wait(() => {
          session();
          return quiet();
        }, 'WEB_SERVICES_CLEANUP_UNCONFIRMED', true);
        if (batchSelection) restoreBatchSelection();
      } catch {
        clean = false;
      }
    }
    if (error || !clean) {
      return {
        status: applyStarted || !clean ? 'AMBIGUOUS' : 'NOT_APPLIED',
        code: error ?? 'WEB_SERVICES_CLEANUP_UNCONFIRMED', effectPossible: applyStarted, cleanupComplete: clean,
      };
    }
    const { action, document_id, workflow_id } = p;
    return {
      status: 'SUCCEEDED', effectPossible: applyStarted,
      output: { action, document_id, workflow_id, ...result },
    };

    async function* runPreviews() {
      const previewTid = prefix + ';ModelForm;PreviewWindow';
      rt.need(!find(previewTid) && !model?.FPreviewManager?.FPreviewVisible, 'PREVIEW_UNAVAILABLE');
      const nodes = diagram?.FNodes?.FCollection ?? [];
      const node = rt.one(nodes.filter(n => n.FIconCls === 'bg-vendor-icon-modelvariables' &&
        (p.node_id === undefined || n.FGuid === p.node_id)), 'Scenario Variables node');
      rt.need(node?.FGuid && node.FCell && node.data, 'VARIABLES_NODE_UNAVAILABLE');
      const drawing = cell => graph.view.getState(cell)?.shape?.node;
      const nodeTid = drawing(node.FCell)?.getAttribute('data-tid');
      const port = p.port ?? 'both';
      const previews = [];
      for (const name of port === 'both' ? ['common', 'session'] : [port]) {
        const tid = nodeTid + ';Output_Var-' + (name === 'common' ? 0 : 2);
        const output = rt.one((node.FPorts ?? []).flatMap(group => group.FCollection).filter(candidate =>
          candidate.parent === node && candidate.FCell?.parent === node.FCell &&
          candidate.FType === 1 && candidate.FSubType === 3 &&
          (drawing(candidate.FCell)?.getAttribute('data-tid') ?? diagram.TestIdentifier?.GetId?.(candidate.FCell)) === tid),
        'Scenario Variables port');
        rt.need(output, 'PREVIEW_UNAVAILABLE');
        rt.need(output.FStatus === 1 && !node.FRunning, 'VARIABLES_PORT_NOT_ACTIVE');
        yield* openMenu(output.FCell, () => model.FCurrentPortMenu === output ? model.FPortContextMenu : null);
        const menu = await wait(menuFor, 'PREVIEW_UNAVAILABLE');
        const item = rt.inside(menu, 'mn;mniShowDataPreview');
        rt.need(rt.hitPoint(item), 'PREVIEW_UNAVAILABLE');
        closeTid = previewTid + ';p.h;close';
        previewOwner = () => {
          const manager = model.FPreviewManager;
          const root = find(previewTid);
          return root && root === manager?.FPreviewWindow?.FView?.el?.dom &&
            manager?.FPreviewForm?.FCurrentPreviewNode === node &&
            manager.FPreviewForm.FCurrentPreviewPort === output ? root : null;
        };
        item.click();
        await takeForm(previewTid, 'PREVIEW_UNAVAILABLE');
        previews.push(await wait(() => checkForm(true) && readPreviewRows(rt, form, node, name, previewTid),
          'PREVIEW_UNAVAILABLE'));
        await closeForm(closeTid);
      }
      return { node_id: node.FGuid, port, previews };
    }

    async function* runBatch() {
      const node = batchNode();
      yield* showBatch(node);
      const previous = await openBatch();
      let output = { node_id: node.FGuid, ...previous };
      if (writable) {
        const desired = {
          run_batch_mode: p.run_batch_mode ?? previous.run_batch_mode,
          teach_batch_mode: p.teach_batch_mode ?? previous.teach_batch_mode,
          own_mode: p.own_mode ?? previous.own_mode,
        };
        for (const [field, name] of Object.entries(config.batchFields)) {
          if (desired[field] !== previous[field]) {
            rt.native(rt.control(form, batchForm + ';' + name)).setValue(desired[field]);
          }
        }
        if (desired.own_mode !== previous.own_mode) {
          const radio = rt.control(form, batchForm + ';' + config.ownModes[desired.own_mode]);
          rt.native(radio).setValue(true);
        }
        const same = (left, right) => left && Object.keys(right).every(field => left[field] === right[field]);
        rt.need(same(tryReadBatch(), desired), 'BATCH_MODES_EDIT_UNCONFIRMED');
        const applied = p.apply !== false;
        const expected = applied ? desired : previous;
        await closeForm(batchForm + (applied ? ';btnApply' : ';btnCancel'));
        const verified_reopen = p.verify_reopen !== false;
        if (verified_reopen) {
          yield* showBatch(batchNode());
          rt.need(same(await openBatch(), expected), 'BATCH_MODES_READBACK_MISMATCH');
        }
        output = { ...output, ...expected, previous, applied, verified_reopen };
      }
      return output;
    }
  }
}
