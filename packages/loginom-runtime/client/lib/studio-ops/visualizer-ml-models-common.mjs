import {
  STUDIO_GUID_SCHEMA, STUDIO_ID_SCHEMA, makeStudioBrowserCode, makeStudioReceipt, makeStudioVerifyCode,
  prepareStudioScenario, studioObjectSchema,
} from './shared-browser.mjs';
import {previewWireSize, USER_PREVIEW_WIRE_BUDGET} from '../user-preview-budget.mjs';

const identity = {document_id: STUDIO_ID_SCHEMA, workflow_id: STUDIO_ID_SCHEMA, node_id: STUDIO_ID_SCHEMA};
const bool = {type: 'boolean'};
const action = {enum: ['read', 'configure']};
const guid = STUDIO_GUID_SCHEMA;

export function modelVisualizerOp({key, description, fields, options = {}, providers, surface, validate, panelButtons}) {
  const name = key.split('.').at(-1);
  const uncertain = 'VISUALIZER_UNCONFIRMED';
  return {
    tool: {
      name: 'dock_visualizer_' + name,
      description,
      annotations: {readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false},
      inputSchema: studioObjectSchema({
        operation_id: STUDIO_ID_SCHEMA, ...identity, action,
        view_guid: guid, create_if_missing: {...bool, default: false},
        allow_untrained: {...bool, default: false}, return_to_scenario: {...bool, default: true},
        ...fields, ...options,
      }, ['operation_id', ...Object.keys(identity), 'action']),
    },
    action: {
      action_key: key, revision: '1', capability: key, timeout_ms: 60_000,
      output_schema: studioObjectSchema({
        ...identity, action, port_guid: guid, view_guid: guid, created: bool, trained: bool,
        returned_to_scenario: bool, package_saved: {const: false}, save: {const: 0}, save_as: {const: 0},
        wizard: {const: 0}, report: {type: 'object', additionalProperties: true},
      }),
    },
    enabled: ({userProfile}) => Boolean(userProfile),
    connectionGuard: 'in-receipt',
    uncertainCode: uncertain,
    inspectInstruction: 'Inspect the original visualizer operation and verify the current Studio state before retrying.',
    prepare(request, context) {
      const panels = Object.keys(panelButtons ?? {show_settings: true, show_ratings: true});
      const changes = [
        ...panels.filter(panel => request[panel] === true),
        ...Object.keys(fields).filter(key => Object.hasOwn(request, key) && !panels.includes(key)),
        ...panels.filter(panel => request[panel] === false),
      ];
      if ((request.action === 'configure') !== Boolean(changes.length))
        throw Error('Supply visualizer settings only for configure.');
      if (request.view_guid && request.create_if_missing)
        throw Error('Choose a view_guid or permit creation of a missing card.');
      validate?.(request);
      const normalized = {allow_untrained: false, return_to_scenario: true, create_if_missing: false, ...request};
      return prepareStudioScenario(normalized, context, {
        extraTask: {key, uncertain, providers, changes, panelButtons, wireBudget: USER_PREVIEW_WIRE_BUDGET, guidPattern: guid.pattern},
      });
    },
    browserCode: task => makeStudioBrowserCode(runModelVisualizer, task, modelSurface, surface, makeStudioReceipt),
    verifyCode: task => makeStudioVerifyCode(runModelVisualizer, task, modelSurface, surface, makeStudioReceipt),
    validateReceipt({parameters}, outcome) {
      if (outcome.status !== 'SUCCEEDED') return;
      const r = outcome.output;
      if (outcome.phase !== 'verified' || outcome.cleanup_complete !== true
        || [...Object.keys(identity), 'action'].some(key => r[key] !== parameters[key])
        || r.returned_to_scenario !== parameters.return_to_scenario
        || (parameters.view_guid && parameters.view_guid !== r.view_guid)
        || (r.created && (!parameters.create_if_missing || !outcome.effect_possible))
        || (!r.trained && !parameters.allow_untrained)
        || (parameters.model_index !== undefined && r.report.model_index !== parameters.model_index))
        throw Error('Visualizer receipt differs from the admitted request.');
      if (previewWireSize(outcome) + Buffer.byteLength(JSON.stringify(outcome)) > USER_PREVIEW_WIRE_BUDGET - 1000)
        throw Error('Visualizer response exceeds budget');
    },
  };
}

async function runModelVisualizer(page, task, runtime, poll, evaluate, modelSurface, details, receipt) {
  const q = task.parameters;
  let entered = false, changed = false, created = false, returning = false, returned = false, keepBinding = false;
  let port, view;
  let stage;
  const surface = {toString: () => '(rt,args)=>(' + modelSurface + ')(rt,args,' + details + ')'};
  const read = (step, extra) => evaluate(page, task, runtime, surface, {task, step, port, view, ...extra});
  const wait = (step, extra, deadline = task.deadline - (returning ? 0 : 5000)) => {
    stage = step;
    return poll(page, deadline, () => read(step, extra), {label: step});
  };
  const click = p => page.mouse.click(p.x, p.y, {clickCount: p.clickCount ?? 1});
  async function restore() {
    returning = true;
    const target = await wait('return');
    if (!target.done) {
      await click(target.point);
      if (target.up) {
        const after = await wait('after_up');
        if (after.cards) await click((await wait('return')).point);
      }
    }
    await wait('graph');
    returned = true;
  }
  const settle = (status, code, output, clean = true) => receipt(task, {
    actionKey: task.key, status, code, output, cleanupComplete: clean, effectPossible: changed || !clean,
    message: code ? code + ' (' + stage + ')' : null,
  });
  const refuse = async code => {
    if (entered) await restore();
    return settle(changed ? 'FAILED' : 'NOT_APPLIED', code, {});
  };
  const readReport = (deadline, panels) => {
    let previous, stableSince;
    return poll(page, deadline, async () => {
      stage = 'snapshot';
      const snapshot = await read('snapshot');
      if (!snapshot || snapshot.refusal
        || (q.model_index !== undefined && snapshot.model_index !== q.model_index)
        || Object.entries(panels ?? {}).some(([field, initial]) => snapshot[field] !== (q[field] ?? initial))) {
        previous = undefined;
        return null;
      }
      for (const field of task.changes) {
        if (!(await read('option', {field, verify: true}))?.done) { previous = undefined; return null; }
      }
      const signature = JSON.stringify(snapshot);
      if (previous !== signature) {
        previous = signature;
        stableSince = Date.now();
      }
      if (Date.now() - stableSince >= 160) return snapshot;
      return null;
    });
  };
  const applyOption = async (field, control, extra = {}, deadline = task.deadline - 5000) => {
    if (control.refusal) return control.refusal;
    if (control.done) return;
    changed = true;
    if (control.point) await click(control.point);
    else if (!(await read('option', {field, ...extra, apply: true}))?.applied) throw Error('Control changed');
    if (control.input !== undefined) {
      if (!(await read('option', {field, checkFocus: true}))?.focused) throw Error('Input focus changed');
      await page.keyboard.press('ControlOrMeta+a');
      await page.keyboard.insertText(control.input);
      await page.keyboard.press('Tab');
    }
    await poll(page, deadline, async () => (await read('option', {field, ...extra}))?.done, {label: field});
  };
  const configure = async field => {
    const control = await wait('option', {field});
    if (!control.temporarySteps) return applyOption(field, control);
    const setSteps = async (value, deadline) => {
      const field = 'show_model_steps', extra = {value};
      const button = await wait('option', {field, ...extra}, deadline);
      return applyOption(field, button, extra, deadline);
    };
    try {
      const refusal = await setSteps(true);
      if (refusal) return refusal;
      return await applyOption(field, await wait('option', {field}));
    } finally {
      if (await setSteps(false, task.deadline - 2500)) throw Error('Could not restore the steps panel');
    }
  };
  const finish = (report, trained) => {
    const result = settle('SUCCEEDED', null, {
      document_id: q.document_id, workflow_id: q.workflow_id, node_id: q.node_id, action: q.action,
      port_guid: port, view_guid: view, trained, created, returned_to_scenario: q.return_to_scenario,
      save: 0, save_as: 0, wizard: 0, report,
    });
    const bytes = text => encodeURIComponent(text).replace(/%[\da-f]{2}/gi, 'x').length;
    const fits = () => {
      const json = JSON.stringify(result);
      return bytes(json) + bytes(JSON.stringify({result: json})) <= task.wireBudget - 1000;
    };
    // MCP sends both copies of the receipt, with extra space needed for the envelope.
    while (!fits()) {
      if (!report.coefficients?.rows.length) throw Error('Visualizer response exceeds budget');
      report.coefficients.rows.pop();
      report.coefficients.truncated = true;
    }
    return result;
  };
  if (task.verifyOnly) {
    const state = await poll(page, task.deadline, () => read('recover'), {label: 'visualizer proof'});
    if (state.receipt) return state.receipt;
    ({port, view, created} = state);
    changed = q.action === 'configure' || created;
    return finish(await readReport(task.deadline, state.panels), state.trained);
  }
  try {
    const start = await wait('bind');
    if (start.refusal) return await refuse(start.refusal);
    let select = await wait('node', {allowHover: true});
    if (select.hover) {
      await page.mouse.move(select.point.x, select.point.y);
      select = await wait('node');
    }
    if (select.point) await click(select.point);
    const launch = await wait('launch');
    entered = true;
    await click(launch);
    const card = await wait('inventory');
    if (card.refusal) return await refuse(card.refusal);
    ({port, view} = card);
    if (!view) {
      await click(await wait('vendor'));
      const add = await wait('add');
      changed = true;
      await click(add);
      view = await wait('added');
      created = true;
    }
    await click(await wait('card'));
    const ready = await wait('ready');
    if (ready.refusal) return await refuse(ready.refusal);
    for (const field of task.changes) {
      const refusal = await configure(field);
      if (refusal) return await refuse(refusal);
    }
    const report = await readReport(task.deadline - 5000, ready.panels);
    const result = finish(report, ready.trained);
    // Record the readback while the report is live. Recovery checks the requested final surface.
    await wait('remember', {receipt: result});
    if (q.return_to_scenario) await restore();
    return result;
  } catch {
    const failed = stage;
    if (entered && !returning) {
      try { await restore(); } catch {}
    }
    stage = failed;
    const clean = !entered || returned;
    keepBinding = changed || !clean;
    return settle(keepBinding ? 'AMBIGUOUS' : 'NOT_APPLIED',
      keepBinding ? task.uncertain : 'VISUALIZER_UNAVAILABLE', {}, clean);
  } finally {
    if (!keepBinding) await read('release').catch(() => {});
  }
}

async function modelSurface(rt, args, details) {
  const {task, step} = args, q = task.parameters;
  const {visible, all, one, inside, hitPoint, need} = rt;
  const {app, prepare, model, workflow, prefix} = rt.requireSession({allowNested: true});
  const request = JSON.stringify(q);
  const matches = proof => proof?.operationId === task.operationId && proof.key === task.key && proof.request === request;
  const proof = task.verifyOnly && matches(prepare.modelVisualizerProof) ? prepare.modelVisualizerProof : null;
  const binding = proof?.binding ?? prepare.modelVisualizerBinding;
  if (step === 'release') {
    if (matches(binding)) delete prepare.modelVisualizerBinding;
    return true;
  }
  if (rt.classifyOverlays().hasBlockingOverlay) return null;
  const dom = cmp => cmp?.el?.dom;
  const tag = el => el?.getAttribute('data-tid') ?? '';
  const usable = cmp => cmp && !cmp.disabled && !cmp.isDisabled?.();
  const suffix = (root, id) => root ? one(all('[data-tid]', root).filter(el => tag(el).endsWith(';' + id)), id) : null;
  const diagram = model instanceof app.ModelForm ? model.FDiagram : null;
  const graph = diagram?.FmxGraph, canvas = graph?.container;
  const onGraph = visible(canvas) && tag(canvas) === prefix + ';ModelForm;cmpDiagram';
  const refuse = refusal => ({refusal});
  if (step === 'bind') {
    if (!onGraph) return refuse('VISUALIZER_SCENARIO_REQUIRED');
    const node = one(diagram.FNodes.FCollection.filter(row => row.FGuid === q.node_id), 'model node');
    const provider = task.providers[node?.FIconCls];
    if (!provider) return refuse('VISUALIZER_NODE_TYPE');
    const nodeActive = (await node.data.Status) === 4;
    if (node.FRunning || ((!q.allow_untrained || q.action === 'configure') && !nodeActive))
      return refuse('VISUALIZER_INACTIVE');
    const drawing = graph.view.getState(node.FCell)?.shape?.node;
    const tid = tag(drawing);
    if (!tid.startsWith(prefix + ';Graph;') || !canvas.contains(drawing)) return null;
    prepare.modelVisualizerBinding = {operationId: task.operationId, key: task.key, request,
      model, node, nodeActive, canvas, tid, provider};
    return {bound: true};
  }
  if (!matches(binding)) return null;
  const {node, tid, provider} = binding;
  const sameGraph = onGraph && model === binding.model && canvas === binding.canvas
    && diagram.FNodes.FCollection.includes(node);
  if (step === 'recover' && onGraph)
    return proof && sameGraph && !node.FRunning && q.return_to_scenario
      ? {receipt: proof.receipt} : null;
  if (step === 'recover' && q.return_to_scenario) return null;
  const {port, view} = step === 'recover' ? binding : args;
  if (step === 'graph') return sameGraph;
  if (step === 'node' || step === 'launch') {
    if (!sameGraph || node.FRunning) return null;
    const drawing = graph.view.getState(node.FCell)?.shape?.node;
    if (tag(drawing) !== tid || !canvas.contains(drawing)) return null;
    const launch = inside(canvas, tid + ';Visualizers');
    const selected = graph.getSelectionCells();
    const isSelected = selected.length === 1 && selected[0] === node.FCell;
    const point = (el, isLaunch, hover = false) => {
      if (!visible(el)) return null;
      const box = el.getBoundingClientRect(), parent = canvas.getBoundingClientRect();
      const x = box.x + box.width / 2, y = box.y + box.height / 2;
      const hit = document.elementFromPoint(x, y);
      const interactive = hit?.closest?.('button,a,input,[role="button"],[role="menuitem"]');
      const owner = hit?.closest?.('[data-tid]');
      if (interactive && interactive !== el) return null;
      if (el.contains(hit) && owner === el) return hitPoint(el);
      if (!canvas.contains(hit) || (owner && owner !== canvas && owner !== drawing)) return null;
      const cell = graph.getCellAt?.(x - parent.x + canvas.scrollLeft, y - parent.y + canvas.scrollTop);
      if (isLaunch && cell?.parent === node.FCell && diagram.TestIdentifier?.GetId(cell) === tag(el)) return {x, y};
      return hover && cell === node.FCell ? {x, y} : null;
    };
    const launchPoint = isSelected ? point(launch, true) : null;
    if (step === 'launch') return launchPoint;
    if (launchPoint) return {point: null};
    const nodePoint = point(drawing, false);
    if (nodePoint) return {point: nodePoint};
    const hover = args.allowHover && isSelected && point(drawing, false, true);
    return hover ? {point: hover, hover: true} : null;
  }
  if (step === 'after_up' && sameGraph) return {cards: false};
  if (step === 'return' && sameGraph) return {done: true};
  const root = dom(model?.FView), viewsTid = prefix + ';ViewsForm';
  if (!visible(root) || tag(root) !== viewsTid || model.constructor.name !== 'ViewsForm'
    || model.FModelNode !== node.data || (binding.views && binding.views !== model)) return null;
  const cardMatches = desc => desc?.PortPanel === binding.panel && desc?.Vendor?.constructor?.name === provider.vendor;
  const viewId = model.FActiveViewGuid;
  if (step === 'return' || step === 'after_up') {
    if (viewId && (viewId !== view || !cardMatches(model.FViewDescList?.[viewId]))) return null;
    if (step === 'after_up') return !viewId ? {cards: true} : null;
    const crumbTid = task.workflowRef.navigation_path?.at(-1)?.tid;
    const crumb = crumbTid && one(rt.exact(crumbTid));
    const point = rt.native(crumb)?._node?.data?.node === workflow && hitPoint(crumb);
    if (point) return {point};
    const up = hitPoint(one(rt.exact(prefix + ';up')));
    return up ? {point: up, up: Boolean(viewId)} : null;
  }
  const inventory = Object.entries(model.FViewDescList ?? {});
  const validGuid = id => new RegExp(task.guidPattern).test(id);
  const ports = Object.entries(model.FPortList ?? {}).filter(([, entry]) => entry.Type === 1);
  if (step === 'inventory') {
    if (viewId || !model.FCardsContextMenu) return null;
    if (ports.length !== 1) return refuse('VISUALIZER_COMPONENT_REQUIRED');
    const [[port, entry]] = ports;
    if (!validGuid(port) || inside(root, viewsTid + ';cntPorts;' + port) !== dom(entry.Panel)
      || !visible(dom(entry.Panel))) return null;
    Object.assign(binding, {views: model, panel: entry.Panel, inventory});
    const cards = inventory.filter(([id, desc]) => cardMatches(desc) && (!q.view_guid || q.view_guid === id));
    if (cards.length > 1) return refuse('VISUALIZER_CARD_AMBIGUOUS');
    const view = cards[0]?.[0] ?? null;
    if (!view && q.view_guid) return refuse('VISUALIZER_CARD_NOT_FOUND');
    if (view ? !validGuid(view) : !q.create_if_missing) return refuse('VISUALIZER_CARD_REQUIRED');
    return {port, view};
  }
  if (ports.length !== 1 || ports[0][0] !== port || ports[0][1].Panel !== binding.panel || node.FRunning) return null;
  const previous = binding.inventory;
  if (!previous) return null;
  need(previous.every(([id, desc]) => model.FViewDescList[id] === desc), 'Visualizer cards changed');
  if (step === 'added') {
    const added = inventory.filter(([id]) => !previous.some(([old]) => old === id));
    if (!added.length) return null;
    need(added.length === 1 && validGuid(added[0][0]) && cardMatches(added[0][1]), 'Unexpected visualizer addition');
    binding.inventory = inventory;
    binding.created = true;
    return added[0][0];
  }
  need(previous.length === inventory.length, 'Visualizer cards changed');
  if (step === 'vendor' || step === 'add') {
    if (viewId) return null;
    const tree = model.Items?.pnlVendors, vendorRoot = dom(tree);
    if (!visible(vendorRoot) || !root.contains(vendorRoot)) return null;
    if (step === 'vendor') return hitPoint(one(all('.' + provider.icon, vendorRoot), 'visualizer vendor'));
    const selected = tree.getSelectionModel?.().getSelection();
    const record = selected?.[0]?.data;
    if (selected?.length !== 1 || (record?.vendor?.constructor?.name !== provider.vendor
      && record?.iconCls !== provider.icon)) return null;
    const button = one(all('[data-tid]', dom(binding.panel)).filter(el =>
      /^ViewerAddCard(?:-\d+)?$/.test(tag(el).slice(viewsTid.length + 1))), 'add card');
    return hitPoint(button);
  }
  const desc = model.FViewDescList?.[view];
  if (!cardMatches(desc)) return null;
  if (step === 'card') {
    const el = dom(desc.ViewerCard?.FView);
    return !viewId && el && dom(binding.panel).contains(el) ? hitPoint(el, {double: true}) : null;
  }
  const base = desc.BaseView, reportRoot = dom(base?.FView);
  if (viewId !== view || base?.constructor?.name !== provider.base || !visible(reportRoot)
    || !root.contains(reportRoot)) return null;
  const status = base.FStatus;
  const trained = status === 4;
  if (!trained && (binding.nodeActive || status !== 2)) return null;
  if (!trained && (!q.allow_untrained || q.action === 'configure')) return refuse('VISUALIZER_INACTIVE');
  if (step === 'ready') {
    const panels = Object.fromEntries(Object.entries(task.panelButtons ?? {})
      .map(([field, id]) => [field, base.Items?.[id]?.pressed ?? null]));
    Object.assign(binding, {base, trained, port, view, panels});
    return {trained, panels};
  }
  if (binding.base !== base || binding.trained !== trained) return null;
  if (step === 'remember') {
    prepare.modelVisualizerProof = {operationId: task.operationId, key: task.key, request,
      binding, receipt: args.receipt};
    return true;
  }
  if (step === 'recover') return {port, view, trained, panels: binding.panels, created: !!(proof?.binding?.created ?? binding.created)};
  const item = id => base.Items?.[id];
  const val = cmp => cmp?.getValue?.() ?? null;
  const data = (record, key) => record?.get?.(key) ?? record?.data?.[key];
  const safe = value => typeof value === 'string' || typeof value === 'boolean' || Number.isFinite(value)
    ? value : value === Infinity ? '∞' : value === -Infinity ? '−∞' : null;
  const storeRows = store => {
    if (!store || store.isLoading?.() || store.updating > 0) return null;
    const checked = rt.readCompleteStoreRows(store, {maxItems: Number.MAX_SAFE_INTEGER});
    if (checked.complete) return checked.items;
    // Local grids may use loadData without a proxy-load receipt.
    if (checked.reason !== 'store_not_loaded') return null;
    const collection = store.getData?.(), items = collection?.items;
    const count = store.getCount?.(), source = collection?.getSource?.();
    if (!Array.isArray(items) || items.length !== count || store.isFiltered?.()
      || (store.getTotalCount?.() ?? count) > count) return null;
    if (source) {
      if (!Array.isArray(source.items) || source.items.length !== count) return null;
      const remaining = new Set(source.items);
      if (!items.every(record => remaining.delete(record)) || remaining.size !== 0) return null;
    }
    return items;
  };
  const columns = cmp => (cmp?.getVisibleColumns?.() ?? cmp?.headerCt?.getGridColumns?.() ?? [])
    .filter(col => !(col.isHidden?.() ?? col.hidden));
  const colId = col => col.getItemId?.() ?? col.itemId;
  const cell = (cmp, record, col) => {
    if (!col) return null;
    const el = (col.getView?.() ?? cmp?.getView?.())?.getCell?.(record, col, true);
    return el?.dom ?? el ?? null;
  };
  const done = {done: true};
  const unavailable = refuse('VISUALIZER_SETTING_UNAVAILABLE');
  const click = el => {
    const point = el && reportRoot.contains(el) && hitPoint(el);
    return point ? {point} : unavailable;
  };
  const button = (cmp, value) => cmp?.pressed === value ? done : usable(cmp) ? click(dom(cmp)) : unavailable;
  const combo = (cmp, value, valueField = cmp?.valueField ?? 'Value') => {
    const matches = storeRows(cmp?.getStore?.())?.filter(record => data(record, valueField) === value);
    if (matches?.length !== 1) return unavailable;
    if (val(cmp) === value) return done;
    if (!usable(cmp) || !visible(dom(cmp)) || !reportRoot.contains(dom(cmp)) || !cmp.setValue) return unavailable;
    if (!args.apply) return {native: true};
    cmp.setValue(value);
    if (val(cmp) === value) cmp.fireEvent?.('select', cmp, matches[0]);
    return {applied: true};
  };
  return details({rt, args, q, base, provider, trained, reportRoot, dom, usable, item, suffix, button,
    val, data, safe, storeRows, columns, colId, cell, combo, click, unavailable, done});
}
