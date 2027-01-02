export async function runOracleScenario(page, task, runtime, poll, _evaluate, bind, receipt,
  canvasSurface, canvasNodeBody, bindEditors, consumerSurface, variableSurface, bindTest, guid, spec, promptPassword) {
  const request = task.parameters;
  const { action, document_id, workflow_id } = request;
  const consumerAction = action === 'inspect_consumer' || action === 'update_consumer';
  let handle, abortedGraph, clean = true, failure, output = {}, restoring = false, pending = false, changed = false;
  let lastPhase = 'init';
  const trace = [];
  const mark = phase => {
    if (!restoring) lastPhase = phase;
    if (trace.length < 64) trace.push(phase);
  };
  const send = (name, value) => handle.evaluate((dispatch, args) => dispatch(...args), [name, value]);
  const wait = (step, ms = 4500) => poll(page, Math.min(Date.now() + ms, task.deadline - (restoring ? 0 : 8000)), step);
  const until = (name, value) => wait(() => send(name, value));
  const click = async (name, value, effect = false, arm) => {
    const selector = await until(name, value);
    const locator = page.locator(selector);
    const options = { timeout: Math.max(1, Math.min(3000, task.deadline - Date.now())) };
    await locator.click({ ...options, trial: true });
    if (await send(name, value) !== selector) throw Error('ORACLE_SCENARIO_CONTROL_CHANGED');
    if (arm && !await send('oracleTestArm', arm)) throw Error('ORACLE_SCENARIO_CONTROL_CHANGED');
    if (effect) pending = true;
    await locator.click(options);
  };
  const open = async () => {
    const point = await until('setup');
    mark('open:setup');
    await page.mouse.click(point.x, point.y);
    const next = await wait(async () => await send('missingBaseOK') ? 'base_missing'
      : await send('wizard') ? 'wizard' : null);
    if (next === 'base_missing') {
      mark('open:base_missing');
      await click('missingBaseOK');
      await until('graph');
      throw Error('ORACLE_SCENARIO_BASE_MISSING');
    }
    mark('open:wizard');
    if (!consumerAction) {
      await until('oracleReady');
      mark('open:ready');
    }
  };
  const close = async (restore = false) => {
    const mode = restore ? 'restore' : undefined;
    if (await send('closeYes', mode)) {
      mark('close:confirm');
      await click('closeYes', mode);
    } else {
      mark('close:btnClose');
      await click('wizardButton', 'btnClose');
      const next = await wait(async () => await send('graph') ? 'closed' : await send('closeYes', mode) ? 'confirm' : null);
      if (next === 'confirm') {
        mark('close:confirm');
        await click('closeYes', mode);
      }
    }
    await until('graph');
  };
  const inherited = async () => {
    let snapshot = await until('oracleSnapshot');
    mark('snapshot');
    if (action === 'update_inherited') {
      if (!snapshot.editable.connection_string) throw Error('ORACLE_SCENARIO_ADDRESS_DISABLED');
      const selector = await until('oracleInput', 'connection_string');
      const editor = page.locator(selector);
      await editor.fill(request.address);
      await editor.press('Tab');
      await wait(async () => (await send('oracleField', 'connection_string'))?.value === request.address);
      await click('wizardButton', 'btnDone', true);
      await until('graph');
      await open();
      snapshot = await until('oracleSnapshot');
      mark('snapshot:verify');
      if (snapshot.values.connection_string !== request.address) throw Error('ORACLE_SCENARIO_UNCONFIRMED');
    }
    const { values, ...state } = snapshot;
    const settings = { ...state };
    for (const [name, value] of Object.entries(values)) {
      if (spec.privateFields.includes(name)) settings[name + '_present'] = Boolean(value);
      else settings[name] = value;
    }
    const result = { settings };
    const expectedAddress = request.address ?? request.expect_address;
    if (expectedAddress !== undefined) result.address_matched = values.connection_string === expectedAddress;
    if (action === 'reset_inherited' && !result.address_matched) throw Error('ORACLE_SCENARIO_UNCONFIRMED');
    return result;
  };
  const activateLiveImport = async () => {
    const live = request.prompt_auth;
    const address = await until('consumerTestAddress');
    await click('consumerActivate', undefined, true, { address, live, importActivation: true });
    const observe = async () => {
      if (!await send('oracleTestDetails')) return send('oracleTestState');
      await click('oracleTestDetails');
      return until('oracleTestState');
    };
    const first = await wait(observe, 45000);
    const missingLogin = first.prompt && live.login === undefined && !first.loginPresent;
    if (missingLogin) await click('oracleTestCancel');
    else if (first.prompt) {
      const fill = async (field, value) => {
        const selector = await until('oracleTestInput', field);
        if (selector !== await send('oracleTestInput', field)) throw Error('ORACLE_SCENARIO_CONTROL_CHANGED');
        const input = page.locator(selector);
        const options = { timeout: Math.max(1, Math.min(3000, task.deadline - Date.now())) };
        await input.fill(value, options);
        await input.press('Tab', options);
      };
      if (live.login !== undefined) await fill('login', live.login);
      await fill('password', promptPassword);
      await click('oracleTestSubmit');
    }
    let rejected = !first.prompt || missingLogin;
    let quietSince;
    const state = await wait(async () => {
      const result = await observe();
      if (result?.result) {
        rejected ||= result.result !== 'passed';
        await click('oracleTestOK');
        quietSince = undefined;
        return null;
      }
      const state = await send('consumerState');
      if (!state || (!rejected && !(state.tree_count > 0))) {
        quietSince = undefined;
        return null;
      }
      quietSince ??= Date.now();
      return Date.now() - quietSince >= 160 && state;
    }, 45000);
    if (rejected) {
      pending = false;
      throw Error(missingLogin ? 'ORACLE_SCENARIO_PROMPT_LOGIN_REQUIRED' : 'ORACLE_SCENARIO_IMPORT_ACTIVATION_FAILED');
    }
    return { consumer: { ...state, live_verified: true } };
  };
  const inspectConsumer = async () => {
    const observed = {};
    if (request.import_view === 'sql') {
      const state = await until('consumerState');
      if (state.mode !== 'sql') await click('consumerRadio', 'sql');
      await wait(async () => (await send('consumerState'))?.mode === 'sql');
    } else await consumerPage();
    const numberField = request.timeout_entry !== undefined ? 'timeout' : request.batch_size !== undefined ? 'batch_size' : null;
    if (numberField) {
      await until('consumerState');
      const selector = await until('consumerNumberInput', numberField);
      const editor = page.locator(selector);
      const options = { timeout: Math.max(1, Math.min(3000, task.deadline - Date.now())) };
      await editor.fill(String(request.timeout_entry ?? request.batch_size), options);
      await editor.press('Tab', options);
      observed[numberField + '_bounds'] = await until('consumerNumberBounds', numberField);
      await wait(async () => {
        const state = await send('consumerState');
        return state && (numberField === 'timeout' || state.batch_size === request.batch_size) && state;
      });
    }
    if (request.consumer_variable) observed.variable = await inspectVariableChoices();
    if (request.variable_name) observed.export_modes_disabled = await until('consumerExportRadios');
    if (!['activate_cancel', 'activate_live'].includes(request.import_view)) {
      return { consumer: { ...await until('consumerState'), ...observed } };
    }
    const before = await until('consumerState');
    if (before.tree_count !== 0 || !before.can_activate) throw Error('ORACLE_SCENARIO_IMPORT_NOT_READY');
    if (request.import_view === 'activate_live') return activateLiveImport();
    const address = await until('consumerTestAddress');
    await click('consumerActivate', undefined, true, { address });
    await click('oracleTestCancel');
    const state = await wait(async () => {
      if (await send('oracleTestOK')) await click('oracleTestOK');
      return send('consumerState');
    });
    if (state.tree_count !== 0 || !state.can_activate) throw Error('ORACLE_SCENARIO_UNCONFIRMED');
    return { consumer: { ...state, prompt_cancelled: true } };
  };
  const consumerPage = async () => {
    const page = await wait(async () => await send('consumerNext') ? 'next' : await send('consumerState') ? 'parameters' : null);
    if (page === 'next') await click('consumerNext');
  };
  const updateConsumer = async () => {
    await consumerPage();
    const before = await until('consumerState');
    if (before.silent_activation === request.ignore_errors) return { consumer: before };
    await click('consumerIgnoreErrors');
    await wait(async () => (await send('consumerState'))?.silent_activation === request.ignore_errors);
    await click('consumerDone', undefined, true);
    await until('graph');
    await open();
    await consumerPage();
    const consumer = await until('consumerState');
    if (JSON.stringify(consumer) !== JSON.stringify({ ...before, silent_activation: request.ignore_errors })) {
      throw Error('ORACLE_SCENARIO_UNCONFIRMED');
    }
    return { consumer };
  };

  const openVariablePicker = async () => {
    if (!(await until('variableState')).picker_open) await click('variablePicker');
    await wait(async () => (await send('variableState'))?.picker_open);
  };
  const dismissVariablePicker = async () => {
    if (!(await send('variableState'))?.picker_open) return;
    const selector = await until('variableInput');
    await page.locator(selector).press('Escape', { timeout: Math.max(1, task.deadline - Date.now()) });
    await wait(async () => (await send('variableState'))?.picker_open === false);
  };
  const inspectVariableChoices = async () => {
    const { available, bound } = await until('variableState');
    const variable = { available, bound };
    if (available) {
      if (!bound) await click('variableToggle');
      await openVariablePicker();
      variable.choice_count = (await until('variableChoices')).count;
      if (request.variable_name) await click('variableOption', request.variable_name);
      await dismissVariablePicker();
    }
    if (request.variable_name) {
      await until('variableMatched', request.variable_name);
      variable.bound = true;
    }
    return variable;
  };
  const bindDirect = async () => {
    const requested = Boolean(request.variable_name);
    const matches = state => state?.bound === requested && state.effective === request.expect_direct
      && (!requested || state.matched === true);
    const original = await until('variableDirect', request.variable_name);
    if (matches(original)) return { direct: original };
    if (original.bound !== requested) {
      await click('variableToggle');
      await wait(async () => (await send('variableState'))?.bound === requested);
    }
    if (requested) {
      await openVariablePicker();
      await click('variableOption', request.variable_name);
      await dismissVariablePicker();
    }
    await wait(async () => matches(await send('variableDirect', request.variable_name)));
    await click('wizardButton', 'btnDone', true);
    await until('graph');
    await open();
    const direct = await until('variableDirect', request.variable_name);
    if (!matches(direct)) throw Error('ORACLE_SCENARIO_UNCONFIRMED');
    return { direct };
  };

  const linkConsumer = async before => {
    const source = guid(request.source_node_id), target = guid(request.node_id);
    const inputEdges = before.edges.filter(edge => edge[3] === target && edge[4] === 'Input_Connection-0');
    if (inputEdges.length > 1) throw Error('ORACLE_SCENARIO_INPUT_AMBIGUOUS');
    const [existing] = inputEdges;
    const matches = edge => edge[1] === source && edge[2] === 'Output_Connection-0'
      && edge[3] === target && edge[4] === 'Input_Connection-0';
    if (existing && matches(existing)) {
      if (!await send('linkVisible', existing[0])) throw Error('ORACLE_SCENARIO_EDGE_UNCONFIRMED');
      return { source_node_id: source, link_id: existing[0] };
    }
    if (existing && !request.replace_existing) throw Error('ORACLE_SCENARIO_INPUT_OCCUPIED');
    const downstream = new Set([target]);
    for (const id of downstream) {
      for (const edge of before.edges) if (edge[1] === id) downstream.add(edge[3]);
    }
    if (downstream.has(source)) throw Error('ORACLE_SCENARIO_LINK_CYCLE');
    mark('link:points');
    const points = await until('linkPoints', before);
    await page.mouse.move(points.from.x, points.from.y);
    try {
      mark('link:drag');
      await page.mouse.down();
      let pointer = points.to;
      await page.mouse.move(pointer.x, pointer.y, { steps: 12 });
      let rehovers = 0, lastRehoverAt = Date.now();
      mark('link:drop');
      await wait(async () => {
        const drop = await send('dropReady');
        if (!drop) return false;
        if (drop.incompatible) throw Error('ORACLE_SCENARIO_LINK_INCOMPATIBLE');
        const { targetCenter, ready, rehover } = drop;
        if (targetCenter.x === pointer.x && targetCenter.y === pointer.y) {
          if (ready) return true;
          if (rehover && rehovers < 3 && Date.now() - lastRehoverAt >= 250) {
            rehovers += 1;
            lastRehoverAt = Date.now();
            await page.mouse.move(pointer.x + 1, pointer.y, { steps: 1 });
            await page.mouse.move(targetCenter.x, targetCenter.y, { steps: 2 });
          }
          return false;
        }
        await page.mouse.move(targetCenter.x, targetCenter.y);
        pointer = targetCenter;
        lastRehoverAt = Date.now();
        return false;
      });
      pending = true;
    } catch (error) {
      abortedGraph = before;
      try { await page.mouse.move(points.from.x, points.from.y); }
      catch { clean = false; }
      try { await page.keyboard.press('Escape'); }
      catch { clean = false; }
      try { await send('cancelDrag'); }
      catch { clean = false; }
      throw error;
    } finally {
      try { await page.mouse.up(); }
      catch { clean = false; throw Error('ORACLE_SCENARIO_DROP_UNCONFIRMED'); }
    }
    mark('link:proof');
    const unchanged = before.edges.filter(edge => edge !== existing);
    const linkId = await wait(async () => {
      const after = await send('graph');
      if (!after || JSON.stringify(after.nodes) !== JSON.stringify(before.nodes)) return null;
      const updated = after.edges.filter(matches);
      if (updated.length !== 1 || after.edges.length !== unchanged.length + 1
        || !unchanged.every(edge => after.edges.some(next => JSON.stringify(next) === JSON.stringify(edge)))) return null;
      return await send('linkVisible', updated[0][0]) && updated[0][0];
    });
    changed = true;
    pending = false;
    return { source_node_id: source, link_id: linkId };
  };

  try {
    handle = await page.evaluateHandle(`(${bind})(${JSON.stringify(task)},${runtime},${canvasSurface},${canvasNodeBody},${bindEditors},${consumerSurface},${variableSurface},${bindTest},${guid},${JSON.stringify(spec)})`);
    const before = await until('graph');
    mark('graph');
    if (action === 'link_consumer') output = await linkConsumer(before);
    else {
      if (action === 'reset_inherited') {
        const point = await until('resetPoint');
        await page.mouse.click(point.x, point.y, { button: 'right' });
        await click('resetMenuItem', undefined, true);
        await until('graph');
      }
      await open();
      if (action === 'inspect_consumer') output = await inspectConsumer();
      else if (action === 'update_consumer') output = await updateConsumer();
      else if (action === 'inspect_variables') output = { variable: { field: request.variable_field, ...await inspectVariableChoices() } };
      else if (action === 'bind_direct') output = await bindDirect();
      else output = await inherited();
      await close();
      const after = await until('graph');
      mark('graph:after');
      if (JSON.stringify(after) !== JSON.stringify(before)) throw Error('ORACLE_SCENARIO_UNCONFIRMED');
      changed = pending;
      pending = false;
    }
  } catch (error) {
    failure = /^ORACLE_SCENARIO_[A-Z_]+$/.test(error.message) ? error.message : 'ORACLE_SCENARIO_UNAVAILABLE';
  } finally {
    restoring = true;
    if (handle) {
      const cleanup = async step => { try { await step(); } catch { clean = false; } };
      await cleanup(async () => { if (abortedGraph) await until('linkAbortVerified', abortedGraph); });
      await cleanup(async () => { if (await send('oracleTestCancel')) await click('oracleTestCancel'); });
      await cleanup(async () => { if (await send('oracleTestOK')) await click('oracleTestOK'); });
      await cleanup(async () => { if (await send('resetMenuOpen')) await page.keyboard.press('Escape'); });
      await cleanup(async () => { await dismissVariablePicker(); });
      await cleanup(async () => { if (await send('missingBaseOK')) await click('missingBaseOK'); });
      await cleanup(async () => {
        if (await send('closeYes', 'restore') || await send('wizard')) {
          mark('cleanup:wizard');
          await close(true);
        }
      });
      await cleanup(async () => { await until('graph'); });
      await handle.dispose().catch(() => {});
    }
  }
  const ambiguous = pending || !clean || failure === 'ORACLE_SCENARIO_UNCONFIRMED';
  const code = ambiguous ? 'ORACLE_SCENARIO_UNCONFIRMED' : failure;
  return receipt(task, {
    actionKey: 'connection.oracle.scenario',
    status: ambiguous ? 'AMBIGUOUS' : failure ? 'NOT_APPLIED' : 'SUCCEEDED',
    output: failure || ambiguous ? {} : { ...output, document_id, workflow_id, action, node_id: guid(request.node_id) },
    effectPossible: changed || ambiguous, cleanupComplete: clean, code,
    message: code ? `${code} (${lastPhase})` : null,
    trace,
  });
}

export function bindOracleScenario(task, runtime, canvasSurface, canvasNodeBody, bindEditors, consumerSurface, variableSurface, bindTest, guid, spec) {
  const ui = runtime(task);
  const initial = ui.requireSession();
  const { app, workflow, model, prefix } = initial;
  const diagram = model.FDiagram, graph = diagram?.FmxGraph;
  const wizardTid = prefix + ';WizrdMCF';
  const nodeId = guid(task.parameters.node_id);
  const consumerAction = ['inspect_consumer', 'update_consumer'].includes(task.parameters.action);
  const icon = 'bg-vendor-icon-oracleunidacdbconnection';
  const sourceId = guid(task.parameters.source_node_id);
  const node = () => ui.one(diagram.FNodes.FCollection.filter(node => guid(node.FGuid) === nodeId));
  const exact = (tid, root = document) => ui.inside(root, tid);
  const locator = (el, cmp = ui.native(el)) => {
    if (!ui.visible(el) || el.disabled || el.readOnly || cmp?.readOnly || cmp?.disabled
      || el.closest('.x-item-disabled,.x-btn-disabled,[aria-disabled="true"]')) return null;
    const tid = el.getAttribute('data-tid');
    return el.id ? '[id=' + JSON.stringify(el.id) + ']:visible'
      : tid && exact(tid) === el ? '[data-tid=' + JSON.stringify(tid) + ']:visible' : null;
  };
  const shape = cell => graph?.view.getState(cell)?.shape?.node;
  const portName = port => shape(port?.FCell)?.getAttribute('data-tid')?.split(';').at(-1);
  const portsOf = item => (item?.FPorts ?? []).flatMap(group => group.FCollection ?? []);
  const nativeEdges = () => diagram.FLinks.FCollection;
  const stamp = () => ({
    nodes: diagram.FNodes.FCollection.map(item => guid(item.FGuid)).sort(),
    edges: nativeEdges().map(link => [guid(link.FGuid), guid(link.FSourcePort?.parent?.FGuid),
      portName(link.FSourcePort), guid(link.FTargetPort?.parent?.FGuid), portName(link.FTargetPort)]).sort(),
  });
  const nativeStamp = () => ({
    nodes: diagram.FNodes.FCollection.map(item => guid(item.FGuid)).sort(),
    edges: nativeEdges().map(link => [guid(link.FGuid), guid(link.FSourcePort?.parent?.FGuid),
      link.FSourcePort?.FCell?.id ?? null, guid(link.FTargetPort?.parent?.FGuid), link.FTargetPort?.FCell?.id ?? null]).sort(),
  });
  const matchesStamp = before => JSON.stringify(stamp()) === JSON.stringify(before);
  const findSource = () => ui.one(diagram.FNodes.FCollection.filter(item => guid(item.FGuid) === sourceId));
  const graphPort = (item, name) => ui.one(portsOf(item).filter(port => portName(port) === name));
  const onCanvas = element => ui.visible(element) && graph.container.contains(element);
  let drag;
  const linkPoints = before => {
    if (!matchesStamp(before) || before.edges.length >= 400 && !task.parameters.replace_existing) return null;
    const source = findSource(), target = node();
    if (source?.FIconCls !== icon || source.FRunning || source.FLocked || !target || target.FLocked || target.FRunning) return null;
    const output = graphPort(source, 'Output_Connection-0'), input = graphPort(target, 'Input_Connection-0');
    if (!output || !input || !source.FCell || !target.FCell
      || output.FCell?.id == null || output.FCell.id === ''
      || input.FCell?.id == null || input.FCell.id === '') return null;
    for (const port of [output, input]) {
      const el = shape(port.FCell);
      if (!onCanvas(el) || !ui.hitPoint(el)) graph.scrollCellToVisible?.(port.FCell);
    }
    const outputEl = shape(output.FCell), inputEl = shape(input.FCell);
    if (!onCanvas(outputEl) || !onCanvas(inputEl)) return null;
    const from = ui.hitPoint(outputEl), to = ui.hitPoint(inputEl);
    if (!from || !to) return null;
    drag = {
      output,
      input,
      from: output.FCell,
      to: input.FCell,
      sourceCell: source.FCell,
      targetCell: target.FCell,
      fromId: output.FCell.id,
      toId: input.FCell.id,
      nativeStamp: JSON.stringify(nativeStamp()),
    };
    return { from, to };
  };
  const renderedLink = id => {
    const edge = ui.one(nativeEdges().filter(edge => guid(edge.FGuid) === id));
    const { FSourcePort: from, FTargetPort: to, FCell: cell } = edge ?? {};
    if (!cell || !from || !to || cell.source !== from.FCell || cell.target !== to.FCell) return false;
    const source = findSource(), target = node();
    if (source?.FIconCls !== icon || from !== graphPort(source, 'Output_Connection-0')
      || to !== graphPort(target, 'Input_Connection-0')) return false;
    const drawing = shape(cell);
    const fromTid = shape(from.FCell)?.getAttribute('data-tid'), toTid = shape(to.FCell)?.getAttribute('data-tid');
    const prefix = fromTid?.slice(0, fromTid.indexOf(';Graph;') + 7);
    if (!prefix?.endsWith(';Graph;') || !toTid?.startsWith(prefix) || !onCanvas(drawing)) return false;
    const endpoint = tid => tid.slice(prefix.length).replace(/;(Output|Input)_Connection-0$/, '');
    return drawing.getAttribute('data-tid') === prefix
      + [endpoint(fromTid), 'Output_Connection-0', endpoint(toTid), 'Input_Connection-0'].join('|');
  };
  const errorBox = () => globalThis.bg.ext?.errormessage?.ErrorMsg?.FInstance?.FMessageBox;
  let armed, closing, resetNode, priorSetupError;
  const sameProxy = (a, b) => a != null && b != null && (a === b || globalThis.bg?.ObjectEqualsCached?.(a, b) === true);
  const isOwnedMask = (mask, root) => Boolean(mask?.matches?.('.bg-mask-message:not(.x-mask):not(.x-mask-msg)'))
    && (mask === root || mask === initial.card.el?.dom || mask === model.FView?.el?.dom);
  const closeConfirmButton = (current, root) => {
    const direct = ui.findCloseConfirmDialog({ prep: current.prep, ownedWizard: root })?.yesButton;
    if (direct) return direct;
    const { dialogs } = ui.classifyOverlays({ prep: current.prep, ownedWizard: root });
    if (dialogs.length !== 1) return null;
    const [dialog] = dialogs;
    const messageEl = exact('msgbox;cnt;cnt', dialog) ?? exact('msgbox;cnt;cnt;cmp', dialog);
    const yesButton = exact('msgbox;tlb;yes', dialog);
    if (!yesButton || ui.text(yesButton) !== 'Да'
      || !ui.text(messageEl ?? dialog).includes('Вы действительно хотите закрыть мастер настройки?')) return null;
    const verified = ui.classifyOverlays({ prep: current.prep, ownedWizard: root, expectedModal: dialog });
    if (verified.foreignDialogs.length || verified.menus.length
      || verified.blockingMasks.some(mask => !isOwnedMask(mask, root))) return null;
    return yesButton;
  };
  const modalOwner = () => [initial.card.el?.dom, model.FView?.el?.dom, initial.card.Controller.FController?.FView?.el?.dom];
  const test = bindTest(ui, command => command === 'ownedWizard' ? dispatch('wizard') : null, locator, wizardTid, modalOwner);
  function dispatch(command, value) {
    if (command.startsWith('oracleTest')) return test(command, value);
    const current = ui.requireSession({ allowNested: true });
    if (command === 'missingBaseOK') {
      if (!armed || consumerAction || node() !== armed || current.active !== workflow && guid(current.active?.FGuid) !== nodeId) return null;
      const modal = exact('msgbox-1');
      const box = errorBox();
      if (!modal || !box || ui.native(modal) !== box || box.cfg === priorSetupError
        || box.cfg?.title !== 'Loginom ' + task.build) return null;
      const overlays = ui.classifyOverlays({ prep: current.prep, expectedModal: modal });
      if (overlays.foreignDialogs.length || overlays.menus.length || overlays.blockingMasks.some(mask =>
        mask !== model.FView?.el?.dom || !mask.matches('.bg-mask-message:not(.x-mask):not(.x-mask-msg)'))) return null;
      const message = ui.text(box.msg?.el?.dom ?? modal);
      const ok = exact('msgbox-1;tlb;ok', modal);
      return message.includes('При переходе на') && message.includes('не задан компонент')
        && ui.text(ok) === 'OK' && locator(ok);
    }
    if (current.active === workflow) {
      if (command === 'dropReady') {
        if (current.model !== model || model.FDiagram !== diagram || diagram.FmxGraph !== graph || !drag
          || JSON.stringify(nativeStamp()) !== drag.nativeStamp
          || ui.classifyOverlays({ prep: current.prep }).hasBlockingOverlay) return null;
        const source = findSource(), target = node();
        if (!source || !target || source.FIconCls !== icon || source.FRunning || source.FLocked || target.FRunning || target.FLocked
          || source.FCell !== drag.sourceCell || target.FCell !== drag.targetCell
          || !portsOf(source).includes(drag.output) || !portsOf(target).includes(drag.input)
          || (drag.output.parent && drag.output.parent !== source)
          || (drag.input.parent && drag.input.parent !== target)) return null;
        const { from, to } = drag, handler = graph.connectionHandler;
        if (drag.output.FCell !== from || drag.input.FCell !== to
          || from.id !== drag.fromId || to.id !== drag.toId) return null;
        if (!graph.isMouseDown || !handler?.first || handler.previous?.cell !== from) return null;
        const compatible = diagram.FValidatedConnectionsCache?.FCache?.[from.id]?.[to.id];
        if (compatible === false) return { incompatible: true };
        // The drag preview can cover the port during hit testing.
        const drawing = shape(to);
        if (!onCanvas(drawing)) return null;
        const { x, y, width, height } = drawing.getBoundingClientRect();
        const canvasBox = graph.container.getBoundingClientRect();
        const targetCenter = { x: x + width / 2, y: y + height / 2 };
        if (!(width > 0 && height > 0
          && targetCenter.x >= Math.max(0, canvasBox.x) && targetCenter.x < Math.min(innerWidth, canvasBox.x + canvasBox.width)
          && targetCenter.y >= Math.max(0, canvasBox.y) && targetCenter.y < Math.min(innerHeight, canvasBox.y + canvasBox.height))) return null;
        const ready = compatible === true && handler.marker?.validState?.cell === to && handler.error == null;
        return { targetCenter, ready, rehover: compatible === true && !ready };
      }
      if (command === 'cancelDrag') {
        if (current.model !== model || model.FDiagram !== diagram || diagram.FmxGraph !== graph) return false;
        const handler = graph.connectionHandler;
        if (drag && handler?.previous?.cell === drag.from) handler.reset?.();
        return !handler?.first;
      }
      const menuCommand = command === 'resetMenuItem' || command === 'resetMenuOpen';
      const currentCanvas = canvasSurface(ui, task, { allowMenus: menuCommand });
      if (currentCanvas?.view !== 'graph' || currentCanvas.graph !== graph) return null;
      if (menuCommand) {
        const menu = current.model.FNodeContextMenu?.el?.dom;
        const { menus } = currentCanvas.overlays;
        if (!resetNode || node() !== resetNode || menus.length !== 1 || menus[0] !== menu
          || graph.getSelectionCells().length !== 1 || graph.getSelectionCells()[0] !== resetNode.FCell) return null;
        if (command === 'resetMenuOpen') return true;
        const menuTid = menu.getAttribute('data-tid');
        if (!/^mn(?:-\d+)?$/.test(menuTid)) return null;
        const item = exact(menuTid + ';mniResetConfiguration', menu);
        return ui.text(item) === 'Восстановить исходную конфигурацию узла' && locator(item);
      }
      if (command === 'graph') return stamp();
      if (command === 'linkAbortVerified') return !graph.isMouseDown && !graph.connectionHandler?.first && matchesStamp(value);
      if (command === 'linkPoints') return linkPoints(value);
      if (command === 'linkVisible') return renderedLink(value);
      if (command !== 'setup' && command !== 'resetPoint') return null;
      const item = node(), selected = graph.getSelectionCells();
      const names = portsOf(item).map(portName);
      if (!item || item.FLocked || item.FRunning || selected.length !== 1 || selected[0] !== item.FCell) return null;
      if (consumerAction) {
        if (!names.includes('Input_Connection-0')) return null;
        const edges = stamp().edges.filter(edge => edge[3] === nodeId && edge[4] === 'Input_Connection-0');
        const source = findSource();
        if (sourceId ? edges.length !== 1 || edges[0][1] !== sourceId || edges[0][2] !== 'Output_Connection-0'
          || source?.FIconCls !== icon : edges.length) return null;
      } else if (item.FIconCls !== icon || !names.includes('Output_Connection-0') || !names.includes('Input_Var-0')) return null;
      if (command === 'resetPoint') {
        const body = canvasNodeBody(ui, currentCanvas, item, shape(item.FCell));
        const point = body?.points.find(body.hits);
        if (point) resetNode = item;
        return point;
      }
      const point = currentCanvas.point('btnSetup');
      if (point) {
        armed = item;
        closing = null;
        priorSetupError = errorBox()?.cfg;
      }
      return point;
    }
    if (guid(current.active?.FGuid) === nodeId && current.active.ParentNode === workflow) return null;
    const owner = current.active?.ParentNode;
    ui.need(armed && node() === armed && current.active instanceof app.WizardTreeNode && owner?.ParentNode === workflow
      && guid(owner.FGuid) === nodeId && owner.FModelNode,
    'Unowned Oracle scenario wizard');
    if (!current.model?.FModelNode) return null;
    ui.need(sameProxy(owner.FModelNode, current.model.FModelNode), 'Unowned Oracle scenario wizard');
    const root = exact(wizardTid);
    if (!root || root !== current.model.FView?.el?.dom) return null;
    if (command === 'wizard') return true;
    if (command === 'closeYes') {
      return (closing === root || value === 'restore') && locator(closeConfirmButton(current, root));
    }
    if (command === 'wizardButton' && value === 'btnClose') {
      const overlays = ui.classifyOverlays({ prep: current.prep, ownedWizard: root, expectedModal: root });
      if (overlays.foreignDialogs.length || overlays.menus.length
        || overlays.blockingMasks.some(mask => !isOwnedMask(mask, root))) return null;
      const close = locator(exact(wizardTid + ';btnClose', root));
      if (close) closing = root;
      return close;
    }
    if (command.startsWith('variable')) {
      if (consumerAction) return consumerSurface(ui, root, wizardTid, locator, task.parameters, variableSurface, spec)(command, value);
      const panel = exact(wizardTid + ';OracleUniDACDBConnectionWizard', root);
      return panel && variableSurface(ui, root, panel, locator, spec, task.parameters, command, value);
    }
    if (ui.classifyOverlays({ prep: current.prep, ownedWizard: root, expectedModal: root }).hasBlockingOverlay) return null;
    if (consumerAction) return consumerSurface(ui, root, wizardTid, locator, task.parameters, variableSurface, spec)(command, value);
    const panel = exact(wizardTid + ';OracleUniDACDBConnectionWizard', root);
    if (!ui.native(panel)) return null;
    if (command === 'oracleReady') {
      // Visible editors can still contain defaults while the native wizard queue is busy.
      const form = current.model.GetUserFormView?.() ?? current.model.View ?? current.model.FView ?? ui.native(root);
      if (!form || !ui.visible(panel) || root.matches?.('.bg-mask-message')) return null;
      const locks = Object.getOwnPropertySymbols(form).filter(symbol => symbol.description === 'LockQueue');
      const queue = locks.length === 1 ? form[locks[0]] : null;
      if (!(queue?.IsEmpty === true && !queue.FLast)) return false;
      const queuesSymbols = Object.getOwnPropertySymbols(form).filter(symbol => symbol.description === 'LockQueues');
      if (queuesSymbols.length > 1) return false;
      const queues = queuesSymbols.length === 1 ? form[queuesSymbols[0]] : null;
      const modelQueueSymbols = queues && typeof queues === 'object'
        ? Object.getOwnPropertySymbols(queues).filter(symbol => symbol.description === 'ModelFormQueue')
        : [];
      if (modelQueueSymbols.length > 1) return false;
      const modelQueue = modelQueueSymbols.length === 1 ? queues[modelQueueSymbols[0]] : null;
      return modelQueue?.IsEmpty !== false && !modelQueue?.FLast;
    }
    if (command === 'wizardButton' && value === 'btnDone') {
      const done = exact(wizardTid + ';btnDone', root);
      return ui.text(done) === 'Готово' && locator(done);
    }
    return bindEditors(ui, root, panel, locator, spec)(command, value);
  }
  return dispatch;
}
