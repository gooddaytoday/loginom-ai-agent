import {
  makeStudioBrowserCode, makeStudioReceipt, makeStudioVerifyCode, prepareStudioScenario,
  STUDIO_ID_SCHEMA, studioObjectSchema,
} from './shared-browser.mjs';
import {createTextRedactor} from '../redact.mjs';

export const canvasBool = {type: 'boolean'};
export const canvasText = {type: 'string', maxLength: 400};
export const canvasEnum = (...values) => ({enum: values});
export const canvasInt = (minimum, maximum) => ({type: 'integer', minimum, maximum});

export function canvasRuntimeOp(area, modes, fields, driver, {
  description, validate, writable = () => true, output = {}, helpers = [], timeout = 30_000,
}) {
  const key = 'canvas_runtime.' + area;
  const uncertain = 'CANVAS_RUNTIME_' + area.toUpperCase() + '_UNCONFIRMED';
  const scope = {document_id: STUDIO_ID_SCHEMA, workflow_id: STUDIO_ID_SCHEMA, mode: canvasEnum(...modes)};
  const args = [
    dispatchCanvas, requireCanvas, canvasContext, readCanvasGraph, readProgressTree, revalidateCached, readPaletteDestination,
    makeStudioReceipt, createTextRedactor, redactCanvasDiagnostic, driver, key, uncertain, ...helpers,
  ];
  return {
    tool: {
      name: 'dock_canvas_runtime_' + area,
      description: description + ' See references/studio/canvas-runtime-' + area + '.md. Package saving is separate.',
      inputSchema: studioObjectSchema({operation_id: STUDIO_ID_SCHEMA, ...scope, ...fields}, ['operation_id', ...Object.keys(scope)]),
      annotations: {readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false},
    },
    action: {
      action_key: key, revision: '1', capability: key, timeout_ms: timeout,
      output_schema: studioObjectSchema({...scope, package_saved: {const: false}, ...output}, [...Object.keys(scope), 'package_saved']),
    },
    enabled: ({userProfile}) => Boolean(userProfile),
    connectionGuard: 'in-receipt',
    uncertainCode: uncertain,
    inspectInstruction: 'Inspect the original operation before repeating any Studio gesture.',
    prepare(request, context) {
      validate(request);
      const canWrite = writable(request);
      return prepareStudioScenario(request, context, {writable: canWrite, extraTask: {writable: canWrite}});
    },
    browserCode: task => makeStudioBrowserCode(runCanvas, task, ...args),
    verifyCode: task => makeStudioVerifyCode(runCanvas, task, ...args),
    validateReceipt({parameters}, result) {
      if (result.status !== 'SUCCEEDED') return;
      const required = ['document_id', 'workflow_id', 'mode'];
      if (parameters.node_id !== undefined && result.output.node_id !== undefined) required.push('node_id');
      if (parameters.process_id !== undefined && result.output.process_id !== undefined) required.push('process_id');
      const nodesMatch = parameters.node_ids === undefined
        || JSON.stringify(parameters.node_ids) === JSON.stringify(result.output.node_ids);
      if (!nodesMatch || required.some(key => result.output[key] !== parameters[key]) || result.output.package_saved !== false) {
        throw Error('Canvas receipt differs from the admitted request');
      }
    },
  };
}

async function runCanvas(page, task, runtime, _poll, _evaluate, dispatch, ...args) {
  const constants = args.map(value => typeof value === 'function' ? value.toString() : JSON.stringify(value));
  return page.evaluate(`(${dispatch})((${runtime})(${JSON.stringify(task)}),${JSON.stringify(task)},${constants.join(',')})`);
}

async function dispatchCanvas(rt, task, requireCanvas, context, readGraph, readProgress, revalidate, readDestination,
  receipt, redactor, redactDiagnostic, driver, key, uncertain, ...helpers) {
  const {document_id, workflow_id, mode} = task.parameters;
  const diagnostics = new WeakMap();
  // Canvas checks pass static diagnostics here. Studio exceptions never supply receipt messages.
  rt = {...rt, need(condition, diagnostic) {
    if (condition) return;
    const error = Error(diagnostic);
    diagnostics.set(error, diagnostic);
    throw error;
  }};
  let ui;
  const reply = (status, data, code, message) => receipt(task, {
    actionKey: key, status, code, message, output: {document_id, workflow_id, mode, package_saved: false, ...data},
    effectPossible: ui?.effect() || status === 'AMBIGUOUS', cleanupComplete: status !== 'AMBIGUOUS',
  });
  const refuse = (reason, data) => {
    rt.need(!ui.effect(), 'Unverified gesture before refusal');
    return reply('NOT_APPLIED', {...data, reason}, reason);
  };
  try {
    const signature = JSON.stringify(task.parameters);
    const matches = entry => entry?.id === task.operationId && entry.signature === signature;
    const prep = globalThis.__loginomDockPreparationV1;
    const cached = prep?.canvasRuntimeReceipts ?? new Map();
    const previous = cached.get(key);
    if (task.verifyOnly && matches(previous) && previous.navigation) {
      // Navigation can leave the prepared tab while keeping the same Studio session.
      const {initial, sourceOperation, sessionId} = previous.navigation;
      rt.need(Date.now() < task.deadline && location.origin === task.origin && location.pathname === task.pathname
        && (!task.build || initial.app.Version === task.build) && prep.id === task.documentId
        && sourceOperation === task.sourceOperation && sessionId === task.sessionId
        && prep.receipts.get(sourceOperation) === initial.prepare && initial.prepare.phase === 'verified'
        && !prep.stepActivation && !prep.connectionGuard?.get(sessionId)?.pending
        && ![...prep.receipts.values()].some(entry => entry.restore?.pending || entry.restore?.replaced),
      'The original Studio session is unavailable');
      const out = previous.result.output;
      const current = readDestination(rt, initial, out.base_node_id);
      return current?.target_tab_tid === out.target_tab_tid ? previous.result : reply('AMBIGUOUS', {}, uncertain);
    }
    const initial = requireCanvas(rt, task.writable);
    ui = context(rt, task, initial, task.writable);
    const redact = redactor().text;
    const observation = {
      deadline: task.deadline, readProgress: () => readProgress(initial.main),
      diagnostic: text => redactDiagnostic(text, redact).slice(0, 3000),
    };
    if (task.verifyOnly) {
      if (matches(previous) && previous.diagram === initial.diagram) {
        if (previous.result) {
          return await revalidate(ui, initial, key, task.parameters, previous, observation, readGraph)
            ? previous.result : reply('AMBIGUOUS', {}, uncertain);
        }
        if (typeof previous.verify === 'function') {
          const verified = await previous.verify(ui, observation);
          if (verified !== null) {
            return previous.result ??= receipt(task, {
              actionKey: key, status: 'SUCCEEDED',
              output: {document_id, workflow_id, mode, package_saved: false, ...verified},
              effectPossible: true, cleanupComplete: true,
            });
          }
        }
      }
      return reply('AMBIGUOUS', {}, uncertain);
    }
    rt.need(previous?.id !== task.operationId, 'Operation was already dispatched');
    const entry = {id: task.operationId, signature, diagram: initial.diagram};
    (initial.prep.canvasRuntimeReceipts ??= cached).set(key, entry);
    const value = await driver(ui, task.parameters, {
      ...observation, refuse, readGraph: () => readGraph(rt, initial.diagram),
      readDestination: baseId => readDestination(rt, initial, baseId),
      setVerifier: verify => { entry.verify = verify; },
    }, ...helpers);
    entry.result = value.status === 'NOT_APPLIED' ? value : reply('SUCCEEDED', value);
    if (mode === 'palette_navigate' && value.base_node_id) {
      entry.navigation = {initial, sourceOperation: task.sourceOperation, sessionId: task.sessionId};
    }
    if (mode !== 'loop_threads' && initial.main.Items.Workspace.getActiveTab() === initial.card
      && entry.result.status === 'SUCCEEDED') {
      try {
        entry.graphStamp = readGraph(rt, initial.diagram).stamp;
      } catch {
        // Preserve the driver's receipt when this mode did not require a complete graph.
      }
    }
    return entry.result;
  } catch (error) {
    try {
      await ui?.cleanupWizard();
    } catch {
      // Keep the original diagnostic and an ambiguous receipt if cleanup cannot be confirmed.
    }
    const message = diagnostics.get(error) ?? 'Canvas runtime error';
    return ui?.effect() || task.verifyOnly
      ? reply('AMBIGUOUS', {}, uncertain, message)
      : reply('NOT_APPLIED', {reason: 'CANVAS_RUNTIME_REFUSED'}, 'CANVAS_RUNTIME_REFUSED', message);
  }
}

async function revalidateCached(ui, initial, key, p, previous, observation, readGraph) {
  const {status, output: out} = previous.result;
  const preview = key === 'canvas_runtime.preview';
  const pm = preview ? initial.model.FPreviewManager : null;
  const previewWindow = pm?.FPreviewWindow?.FView?.el?.dom;
  const visible = ui.visible(pm?.FPreviewForm?.FView?.el?.dom) && pm?.FPreviewVisible === true;
  const windowVisible = ui.visible(previewWindow);
  const idleOptions = visible && windowVisible ? {modal: previewWindow} : undefined;
  if (!ui.idle(idleOptions)) return false;
  if (status === 'NOT_APPLIED') return true;
  if (status !== 'SUCCEEDED') return false;

  if (preview) {
    if (visible !== out.visible) return false;
    if (!visible) return p.mode !== 'select_tab' && !windowVisible;
    const form = pm.FPreviewForm;
    if (pm.FPreviewPosition !== out.position_code
      || (out.active_node_id !== null && form.FCurrentPreviewNode?.FGuid !== out.active_node_id)) return false;
    if (p.mode !== 'select_tab') return true;

    const tab = form.FView.getActiveTab?.();
    const tabId = tab?.getId?.() ?? tab?.id;
    const buttonId = tab?.tab?.getId?.() ?? tab?.tab?.id;
    const port = form.FTabIdToPort?.[tabId] ?? form.FTabIdToPort?.[buttonId];
    return Boolean(tabId && tabId === out.active_tab_id && port?.FGuid && port.FGuid === out.active_port_id
      && form.FCurrentPreviewPort === port);
  }

  if (key === 'canvas_runtime.processes') {
    const {mode} = p;
    if (mode === 'show_node') return initial.diagram.GetSelectedNodes().some(node => node.FGuid === out.node_id);
    if (['panel', 'list', 'set_show_completed'].includes(mode)) {
      const panel = initial.main.FConsolePanel;
      const panelDom = panel?.el?.dom;
      const open = ui.visible(panelDom) && !panel.collapsed;
      const pinned = Boolean(ui.tid('ConsoleForm;btnPin', panelDom)) && !ui.tid('ConsoleForm;btnUnpin', panelDom);
      if (open !== out.open || pinned !== out.pinned) return false;
      const pin = panel?.Controller?.Items?.btnPin;
      if (mode === 'panel') return p.action !== 'unpin' || open || !pin
        || pin.hidden === true || pin.isVisible?.() === false;
    }

    const tree = observation.readProgress();
    if (!tree) return false;
    const {progress, groups, rows} = tree;
    const menu = progress.Items?.mnContextMenu ?? progress.FContextMenu;
    const showCompleted = menu?.getComponent?.('mniShowCompletedProcesses')?.checked ?? progress.FShowCompletedProcesses;
    const find = (list, id) => list.find(row => String(row.data.id) === id);
    switch (mode) {
      case 'list':
      case 'set_show_completed':
        return showCompleted === out.show_completed;
      case 'toggle_group':
        return find(rows, out.process_id)?.isExpanded?.() === out.process.expanded;
      case 'delete_process':
      case 'clear_terminated':
        return out.affected_process_ids.every(id => Boolean(find(groups, id)) === (out.confirmed === false));
      case 'cancel_all': {
        const hidden = showCompleted === false && rows.every(row => [3, 4, 5, 6, 7].includes(row.data.Status));
        return out.affected_process_ids.every(id => {
          const row = find(rows, id);
          if (!out.confirmed) return row?.data.CanCancelProcess === true;
          return row ? [4, 6].includes(row.data.Status) : hidden;
        });
      }
      case 'read_error_details':
        return Boolean(find(rows, out.process_id));
    }
    return false;
  }

  const graphMatches = () => readGraph(ui, initial.diagram).stamp === previous.graphStamp;
  if (key === 'canvas_runtime.activation') {
    if (p.mode === 'inspect_nodes_state') {
      const current = await Promise.all(out.nodes.map(async node => await ui.node(node.node_id).data.Status === node.status));
      return current.every(Boolean) && ui.idle() && graphMatches();
    }
    const node = ui.node(out.node_id);
    if (p.mode === 'teach_node') {
      const status = await node.data.Status;
      return node.FRunning === false && status === out.node.status && ui.idle();
    }
    const override = await node.data.BatchProcOverrideMode;
    const batchModes = await node.data.BatchProcModes;
    const modes = batchModes === false ? 0 : batchModes;
    const overrides = bg.TBGProcessingOverrideMode;
    const values = bg.TBGProcessingModes;
    const expectedOverride = overrides?.[{default: 'omDefault', always_execute: 'omAlwaysExecute', always_teach: 'omAlwaysTeach'}[out.override_mode]];
    return expectedOverride !== undefined && override === expectedOverride && values?.pmAll !== undefined
      && [values.pmExecute, values.pmTeach, values.pmAll, 0].includes(modes)
      && (modes === values.pmExecute || modes === values.pmAll) === out.run_batch_mode
      && (modes === values.pmTeach || modes === values.pmAll) === out.teach_batch_mode && ui.idle();
  }
  if (key === 'canvas_runtime.submodel') {
    return graphMatches() && (p.mode !== 'safe_collapse'
      || initial.diagram.FNodes.FCollection.some(node => node.FGuid === out.submodel_id));
  }
  if (key === 'canvas_runtime.targets') {
    if (p.mode === 'palette_navigate') return p.action === 'inspect';
    const node = ui.node(out.node_id);
    if (p.mode === 'loop_threads') {
      const data = node.data;
      const type = bg.IBGLoopComponent;
      const component = type && await data?.get_Component?.();
      const loop = component && await globalThis.safeCast?.(component, type);
      if (!loop) return false;
      const [parallel, threads] = await Promise.all([loop.get_ParallelProcessing?.(), loop.get_MaxThreadCount?.()]);
      const autodetect = bg.BG_LoopComponentIntf?.LoopMaxThreadCountAutodetect ?? -1;
      return typeof parallel === 'boolean' && parallel === out.parallel_processing && Number.isInteger(threads)
        && (threads === autodetect ? 'autodetect' : threads) === out.max_threads
        && ui.idle() && ui.node(out.node_id) === node && node.data === data;
    }
    if (['configure_target', 'set_save_own_configuration'].includes(p.mode)) {
      const own = await node.data.SaveOwnConfiguration;
      if ((own !== undefined && own !== out.save_own_configuration)
        || observation.diagnostic(node.FLabel?.FRawValue).slice(0, 400) !== out.label || !ui.idle()) return false;
    }
    return graphMatches();
  }
  return false;
}

function readPaletteDestination(rt, initial, baseId) {
  const {app, prep, main, conn, owner} = initial;
  rt.need(globalThis.__loginomDockPreparationV1 === prep && prep.document === document
    && bg.app === app && app.Application?.FInstance?.FMainForm === main
    && main.FMapTree?.FServerConnection === conn && conn.Connected === true
    && main.FReconnecting !== true && conn.UserName === owner.account
    && conn.Session === owner.nativeSession && conn.FRemoteSession === owner.remote && conn.FSession === owner.local,
  'The Studio session changed during navigation');
  const overlays = rt.classifyOverlays({prep});
  rt.need(!overlays.errorDialogs.length, 'Studio reported an error during navigation');
  if (overlays.hasBlockingOverlay) return null;

  const card = main.Items.Workspace.getActiveTab();
  const canvas = card?.Controller?.FController;
  const diagram = canvas?.FDiagram;
  if (!(canvas instanceof app.ModelForm) || canvas.FSynchronizeCount || diagram?.FmxGraph?.model?.updateLevel
    || !rt.visible(diagram?.FmxGraph?.container)) return null;

  const selected = diagram.GetSelectedNodes?.();
  const base = selected?.length === 1 ? selected[0] : null;
  const tab = card.tab?.el?.dom;
  const tabTid = tab?.getAttribute('data-tid') ?? card.tab?.getId?.();
  return base && diagram.FNodes?.FCollection?.includes(base) && rt.visible(tab) && tabTid
    && String(base.FGuid).toLowerCase() === String(baseId).toLowerCase()
    ? {node_id: base.FGuid, base_node_id: base.FGuid, target_tab_tid: tabTid} : null;
}

export function requireCanvas(rt, writable) {
  const session = rt.requireSession({writable});
  const {model, prefix, app} = session;
  const form = model?.FView?.el?.dom;
  const diagram = model?.FDiagram;
  const graph = diagram?.FmxGraph;
  rt.need(model instanceof app.ModelForm && rt.visible(form) && rt.visible(graph?.container)
    && rt.inside(form, prefix + ';ModelForm;cmpDiagram') === graph?.container,
  'The prepared diagram is unavailable');
  return {...session, diagram, graph, form};
}

export function readCanvasGraph(rt, diagram) {
  const nodes = diagram.FNodes?.FCollection;
  const links = diagram.FLinks?.FCollection;
  rt.need(Array.isArray(nodes) && nodes.length <= 200 && Array.isArray(links) && links.length <= 400,
    'The diagram is unavailable or exceeds its inventory limits');
  const byId = new Map(nodes.map(node => [node.FGuid, node]));
  rt.need(byId.size === nodes.length && nodes.every(node => typeof node.FGuid === 'string' && node.FGuid),
    'The diagram contains ambiguous node identities');

  function endpoint(port, direction) {
    const node = port?.parent;
    rt.need(node && byId.get(node.FGuid) === node && port.FType === direction
      && typeof port.FGuid === 'string' && port.FGuid && Number.isInteger(port.FSubType),
    'A diagram link lacks a native endpoint');
    return {node: node.FGuid, port: port.FGuid, kind: port.FSubType};
  }

  // The graph also draws definition ancestry, which is not an execution edge.
  const InheritanceLink = globalThis.mx?.link?.InheritanceLink;
  const edges = links.filter(link => typeof InheritanceLink !== 'function' || !(link instanceof InheritanceLink))
    .map(link => ({
      id: link.FGuid,
      from: endpoint(link.FSourcePort, 1),
      to: endpoint(link.FTargetPort, 0),
    }));
  rt.need(edges.every(edge => typeof edge.id === 'string' && edge.id)
    && new Set(edges.map(edge => edge.id)).size === edges.length, 'The diagram contains ambiguous link identities');

  const stamp = JSON.stringify([[...byId.keys()].sort(), edges.map(edge => JSON.stringify(edge)).sort()]);
  return {byId, edges, stamp};
}

export function wouldCollapseCycle(ids, edges) {
  const selected = new Set(ids);
  const successors = new Map();
  const outside = [];
  for (const {from, to} of edges) {
    if (selected.has(from.node)) {
      if (!selected.has(to.node)) outside.push(to.node);
    } else {
      const next = successors.get(from.node) ?? [];
      next.push(to.node);
      successors.set(from.node, next);
    }
  }

  const visited = new Set();
  while (outside.length) {
    const node = outside.pop();
    if (selected.has(node)) return true;
    if (visited.has(node)) continue;
    visited.add(node);
    outside.push(...(successors.get(node) ?? []));
  }
  return false;
}

export function canvasContext(rt, task, initial, writable) {
  const {prep, card, diagram, graph, model, form, prefix} = initial;
  const sameCached = (left, right) => {
    if (left === right) return true;
    if (left == null || right == null) return false;
    try {
      return bg.ObjectEqualsCached?.(left, right) === true;
    } catch {
      return false;
    }
  };
  const same = async (left, right) => {
    if (left === right) return true;
    if (left == null || right == null) return false;
    return typeof bg.ObjectEquals === 'function'
      ? await bg.ObjectEquals(left, right) === true
      : sameCached(left, right);
  };
  const sameProxy = async (left, right) => {
    if (left === right) return true;
    if (left == null || right == null) return false;
    return typeof bg.ObjectEquals === 'function'
      ? await bg.ObjectEquals(left, right) === true
      : bg.ObjectEqualsCached(left, right) === true;
  };
  const allowedWindows = new Set();
  const console = initial.main.FConsolePanel;
  if (console && console.Controller?.View === console) allowedWindows.add(console.el?.dom);
  let effect = false;
  let pendingWizard;
  let advancedWizard;
  let closingWizard;
  let cleaningWizard = false;
  // Keep the end of the original deadline available for discarding an owned draft.
  const cleanupReserve = Math.min(1500, Math.max(0, (task.deadline - Date.now()) / 4));
  const gestureDeadline = () => task.deadline - (pendingWizard && !cleaningWizard ? cleanupReserve : 0);
  const mutate = fn => {
    rt.need(Date.now() < gestureDeadline(), 'Canvas operation deadline elapsed');
    effect = true;
    return fn();
  };
  const bound = (nested = false) => {
    const current = rt.requireSession({writable, allowNested: nested});
    rt.need(current.card === card && current.prep === prep
      && (nested || current.model === model && model.FDiagram === diagram), 'Canvas owner changed');
    return current;
  };
  const tid = (suffix, root = document) => root ? rt.one(
    rt.all(`[data-tid=${JSON.stringify(suffix)}],[data-tid$=${JSON.stringify(';' + suffix)}]`, root), suffix,
  ) : null;
  const cmp = (suffix, root) => rt.native(tid(suffix, root));
  const usable = el => rt.visible(el) && !el.disabled && !rt.native(el)?.disabled
    && !el.closest?.('.x-btn-disabled,.x-item-disabled,.x-menu-item-disabled,[aria-disabled="true"]');
  const idle = ({modal, menu, wizard, allowFormLockMask = false} = {}) => {
    bound(Boolean(wizard));
    const overlay = rt.classifyOverlays({prep, expectedModal: modal, ownedWizard: wizard});
    rt.need(overlay.foreignDialogs.every(el => el === wizard || allowedWindows.has(el)) && overlay.menus.every(el => Array.isArray(menu) ? menu.includes(el) : el === menu),
      'An unrelated Studio surface blocks the gesture');
    return overlay.blockingMasks.every(mask =>
      (allowFormLockMask && modal && mask === form
        && mask.matches('.bg-mask-message:not(.x-mask):not(.x-mask-msg)'))
      || (wizard && wizard.contains(mask) && mask.parentElement !== wizard
        && mask.matches('.x-mask:not(.x-mask-msg)') && !rt.text(mask)
        && mask.parentElement?.matches('.x-column-header,.x-item-disabled,[aria-disabled="true"]')));
  };
  const poll = async (read, deadline = task.deadline) => {
    while (Date.now() < Math.min(deadline, gestureDeadline())) {
      const value = await read();
      if (value !== null && value !== undefined && value !== false) return value;
      const remaining = Math.min(deadline, gestureDeadline()) - Date.now();
      if (remaining > 0) await new Promise(resolve => setTimeout(resolve, Math.min(55, remaining)));
    }
    rt.need(false, 'Canvas operation deadline elapsed');
  };
  const click = (el, options) => {
    rt.need(idle(options) && usable(el) && typeof el.click === 'function', 'Studio control unavailable');
    mutate(() => {
      if (options?.wizard && /(?:^|;)btn(?:Next|Done)$/.test(el.getAttribute('data-tid'))) {
        advancedWizard = options.wizard;
      }
      el.click();
    });
  };
  const setField = (field, value, options) => {
    rt.need(idle(options) && usable(field?.el?.dom) && typeof field.setValue === 'function',
      'Studio field unavailable');
    if (field.getValue() !== value) mutate(() => field.setValue(value));
  };
  const node = id => {
    const result = rt.one(diagram.FNodes.FCollection.filter(entry => entry.FGuid === id), 'canvas node');
    rt.need(result?.data, 'Canvas node unavailable');
    return result;
  };
  const select = (entry, options) => {
    rt.need(idle(options), 'Canvas blocked');
    if (entry && diagram.GetSelectedNodes().length === 1 && diagram.GetSelectedNodes()[0] === entry
      && graph.getSelectionCells().length === 1) return;
    if (entry || graph.getSelectionCells().length) mutate(() => diagram.SelectItems(entry ? [entry] : [], []));
  };
  const selectionCheckpoint = () => {
    const cells = graph.getSelectionCells();
    const {scrollLeft: left, scrollTop: top} = graph.container;
    const {view} = graph;
    const scale = view?.scale, x = view?.translate?.x, y = view?.translate?.y;
    const moved = () => view?.scale !== scale || view?.translate?.x !== x || view?.translate?.y !== y;
    return async () => {
      rt.need(idle(), 'Canvas blocked during restoration');
      mutate(() => {
        graph.setSelectionCells(cells);
        if (moved()) view.scaleAndTranslate(scale, x, y);
        graph.container.scrollLeft = left;
        graph.container.scrollTop = top;
      });
      await poll(() => {
        const selected = graph.getSelectionCells();
        return idle() && !moved() && selected.length === cells.length && cells.every(cell => selected.includes(cell))
          && graph.container.scrollLeft === left && graph.container.scrollTop === top;
      });
      effect = false;
    };
  };
  const menuFor = async (el, cmpFor, {pressButton2, ...options} = {}, point = rt.hitPoint(el)) => {
    rt.need(idle(options) && point, 'Context-menu target unavailable');
    await poll(() => {
      const menu = cmpFor();
      return idle(options) && (!menu?.lastHide || Date.now() - menu.lastHide >= (menu.menuClickBuffer ?? 250));
    });
    const hit = document.elementFromPoint(point.x, point.y);
    rt.need(el.contains(hit), 'Context-menu target obscured');
    const events = pressButton2 ? ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'contextmenu'] : ['contextmenu'];
    mutate(() => {
      for (const type of events) {
        hit.dispatchEvent(new MouseEvent(type, {
          bubbles: true, cancelable: true, button: 2, buttons: type.endsWith('down') ? 2 : 0,
          clientX: point.x, clientY: point.y,
        }));
      }
    });
    return poll(() => {
      bound(Boolean(options?.wizard));
      const menu = cmpFor()?.el?.dom;
      return rt.visible(menu) && rt.native(menu) === cmpFor() && idle({...options, menu}) ? menu : null;
    });
  };
  const closeMenu = async (menu, options) => {
    if (!rt.visible(menu)) return;
    const native = rt.native(menu);
    rt.need(idle({...options, menu}) && typeof native?.hide === 'function', 'Cannot hide the owned menu');
    mutate(() => native.hide());
    await poll(() => !rt.visible(menu));
  };
  const nodeMenu = async (entry, port, options) => {
    rt.need(idle(options), 'Canvas blocked');
    // NodesControls can cover a selected node's body.
    if (!port && graph.getSelectionCells().length) select(null, options);
    const target = port ?? entry;
    let drawing = graph.view.getState(target.FCell)?.shape?.node;
    if (!rt.hitPoint(drawing) && typeof diagram.ScrollObjToVisible === 'function') {
      mutate(() => diagram.ScrollObjToVisible(entry));
      drawing = graph.view.getState(target.FCell)?.shape?.node;
    }
    const body = !port && drawing?.querySelector?.('rect[width="56"]');
    const hit = body && rt.hitPoint(body) ? body : drawing;
    const point = rt.hitPoint(hit);
    const bounds = graph.container.getBoundingClientRect();
    rt.need(point && graph.getCellAt(point.x - bounds.x + (graph.container.scrollLeft ?? 0),
      point.y - bounds.y + (graph.container.scrollTop ?? 0)) === target.FCell, 'Canvas hit has the wrong cell');
    const popup = await menuFor(hit, () => port ? model.FPortContextMenu : model.FNodeContextMenu,
      {...options, pressButton2: true}, point);
    rt.need(port ? model.FCurrentPortMenu === port : diagram.GetSelectedNodes().includes(entry),
      'Canvas menu has the wrong owner');
    return popup;
  };
  const rowMenu = async (grid, record, options) => {
    const {menuTid = 'mnContextMenu', ...menuOptions} = options ?? {};
    const view = grid.getView();
    if (record && !view.getNode(record)) mutate(() => grid.ensureVisible(record, {select: false, focus: false}));
    const target = await poll(() => {
      if (!idle(menuOptions) || grid.getStore().updating > 0 || record?.isExpandingOrCollapsing) return null;
      if (!record) return view.el?.dom;
      const row = view.getNode(record);
      if (!row || view.getRecord(row) !== record) return null;
      const cell = row.querySelector('tr.x-grid-row td.x-grid-cell')
        ?? row.querySelector('td.x-grid-cell')
        ?? row.querySelector('td')
        ?? row;
      return rt.hitPoint(cell) ? cell : null;
    });
    if (record) {
      const point = rt.hitPoint(target);
      rt.need(point, 'Grid row is obscured');
      // View selection is handled by the cell's mousedown listener.
      const hit = document.elementFromPoint(point.x, point.y);
      mutate(() => hit.dispatchEvent(new MouseEvent('mousedown', {
        bubbles: true, cancelable: true, button: 0, clientX: point.x, clientY: point.y,
      })));
      click(target, menuOptions);
      await poll(() => grid.getSelection()[0] === record);
    }
    return menuFor(target, () => cmp(menuTid), menuOptions);
  };
  const message = (match, content = 'msgbox;cnt;cnt') => {
    const element = tid(content);
    const modal = element?.closest('.x-message-box,.bg-dialog,[role="dialog"],[role="alertdialog"]');
    return modal && match.test(rt.text(element)) ? modal : null;
  };
  const confirm = async (match, choice, options) => {
    const modal = await poll(() => {
      const dialog = message(match);
      return dialog && idle({...options, modal: dialog}) ? dialog : null;
    });
    click(tid('msgbox;tlb;' + choice, modal), {...options, modal});
    await poll(() => !rt.visible(modal));
  };
  const openWizard = async (entry, pageName) => {
    rt.need(!entry.FRunning && idle(), 'Node wizard is unavailable');
    select(entry);
    const setup = await poll(() => idle() && diagram.GetSelectedNodes().length === 1
      && diagram.GetSelectedNodes()[0] === entry && usable(tid('ModelForm;btnSetup', form))
      ? tid('ModelForm;btnSetup', form) : null);
    let owned;
    const findOwned = () => {
      const active = bound(true);
      const wizard = active.model?.FView?.el?.dom;
      if (!wizard || wizard === form || !rt.visible(wizard)
        || wizard.getAttribute('data-tid') !== prefix + ';WizrdMCF') return null;
      rt.need(active.active instanceof active.app.WizardTreeNode && active.active.ParentNode?.FModelNode
        && sameCached(active.model.FModelNode, entry.data),
      'Wrong node wizard');
      rt.need(!owned || owned.wizard === wizard && owned.controller === active.model, 'The node wizard was replaced');
      return owned ??= {wizard, controller: active.model};
    };
    pendingWizard = findOwned;
    click(setup);
    return poll(() => {
      const owned = findOwned();
      if (!owned) return null;
      const {wizard, controller} = owned;
      const pages = controller.FWizardItems?.FItems?.map(item => item.FWizard) ?? [];
      const page = rt.one(pages.filter(item => pageName(item?.constructor?.name)), 'wizard page');
      return page && idle({wizard}) ? {...owned, page} : null;
    });
  };
  const wizardClosed = wizard => {
    if (rt.visible(wizard) || bound(true).model !== model || !idle()) return false;
    pendingWizard = undefined;
    advancedWizard = undefined;
    closingWizard = undefined;
    return true;
  };
  const closeWizard = async wizard => {
    if (closingWizard !== wizard) {
      const close = await poll(() => {
        const button = tid('btnClose', wizard);
        return idle({wizard}) && usable(button) ? button : null;
      });
      click(close, {wizard});
      closingWizard = wizard;
    }
    const result = await poll(() => wizardClosed(wizard) ? 'closed'
      : message(/Вы действительно хотите закрыть мастер настройки\?/u) ? 'confirm' : null);
    if (result === 'confirm') await confirm(/Вы действительно хотите закрыть мастер настройки\?/u, 'yes', {wizard});
    await poll(() => wizardClosed(wizard));
  };
  const cleanupWizard = async () => {
    if (!pendingWizard) return;
    cleaningWizard = true;
    const {wizard} = await poll(pendingWizard);
    if (advancedWizard === wizard) {
      const errorBox = bg.ext?.errormessage?.ErrorMsg?.FInstance?.FMessageBox;
      const nativeDialog = errorBox?.el?.dom;
      const {dialogs} = rt.classifyOverlays({prep, ownedWizard: wizard});
      const modal = rt.one(dialogs.filter(dialog => {
        const title = tid('p.h;p.t', dialog);
        const text = rt.text(title) || (dialog === nativeDialog ? errorBox.cfg?.title ?? errorBox.title : '');
        return /^Переход запрещ[её]н$/iu.test(text);
      }), 'wizard transition refusal');
      if (modal) {
        const ok = tid('tlb;ok', modal) ?? (modal === nativeDialog ? errorBox.getButton?.('ok')?.el?.dom : null);
        rt.need(modal.contains(ok), 'Wizard refusal control unavailable');
        click(ok, {wizard, modal});
        await poll(() => !rt.visible(modal));
      }
    }
    await closeWizard(wizard);
  };
  return {
    ...initial, ...rt, tid, cmp, bound, idle, usable, mutate, poll, click, setField, node, select, same, sameCached, sameProxy,
    menuFor, nodeMenu, rowMenu, selectionCheckpoint, closeMenu, message, confirm, openWizard, closeWizard, wizardClosed,
    cleanupWizard,
    allowWindow: window => allowedWindows.add(window),
    effect: () => effect, restored: () => { effect = false; },
  };
}

export function readProgressTree(main) {
  const panel = main.FConsolePanel;
  const controller = panel?.Controller;
  const progress = controller?.FProgressForm;
  const store = progress?.FTreeStore;
  const grid = progress?.Items?.trpProgress;
  const root = store?.getRoot?.();
  if (!root || controller.View !== panel || grid?.getStore?.() !== store || store.isLoading?.()
    || store.updating > 0 || root.data?.loading || !Array.isArray(root.childNodes)) return null;
  const groups = [...root.childNodes];
  const rows = [...groups];
  const seen = new Set();
  for (const row of rows) {
    if (rows.length > 2000 || seen.has(row) || !Array.isArray(row.childNodes) || row.data?.loading
      || row.isExpandingOrCollapsing) return null;
    seen.add(row);
    rows.push(...row.childNodes);
  }
  return {panel, controller, progress, store, grid, root, groups, rows};
}

export function redactCanvasDiagnostic(raw, redact) {
  // Consume braced or semicolon-terminated ODBC values before the shared redactor splits them.
  const text = String(raw ?? '')
    .replace(/(?<![\w-])(password|passwd|pwd|secret|token|api[_-]?key|authorization)(["']?[ \t]*[:=])[ \t]*\{(?:[^}\r\n]|\}\})*\}/gi, '$1$2 [redacted]')
    .replace(/(?<![\w-])(password|passwd|pwd|secret|token|api[_-]?key|authorization)(["']?[ \t]*[:=])[ \t]*(?!["'{\[])[^\s"';]+(?=[ \t]*;)/gi, '$1$2 [redacted]')
    .replace(/(["'])(?:file:\/\/|\/|[a-z]:[\\/]|\\\\)(?:(?!\1)[^\r\n])+\1/gi, '$1[redacted-path]$1')
    // Commas can be part of a UNC name. Redact before credential markers can split it.
    .replace(/(?<![\w./\\%-])(?:(?:(?<!:)\/\/|\\\\)(?!\s)[^\r\n"'<>|\];]+|(?:file:\/\/(?:\/[a-z]:)?|\/(?!\/)|[a-z]:[\\/])(?!\s)[^\r\n"'<>|\],;]+)/gi, '[redacted-path]')
    .replace(/\bBearer\s+[^\s"'&,;)}\]]+/gi, '[redacted]');
  return redact(text)
    .replace(/(?<![\w-])(password|passwd|pwd|secret|token|api[_-]?key|authorization)(["']?[ \t]*[:=])[ \t]*(?:\[redacted\]|"[^"\r\n]*"|'[^'\r\n]*'|[^\s"'&,;)}\]]+)/gi, '$1$2 [redacted]');
}
