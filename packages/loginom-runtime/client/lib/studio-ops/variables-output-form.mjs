import {
  STUDIO_ID_SCHEMA, makeStudioBrowserCode, makeStudioReceipt, makeStudioVerifyCode, prepareStudioScenario, studioObjectSchema,
} from './shared-browser.mjs';

const actionKey = 'studio.variables.output_form';
const uncertainCode = 'VARIABLES_OUTPUT_FORM_UNCONFIRMED';
const inspectInstruction = 'Inspect the original operation_id, then observe the original graph and use accept_observed_state to verify cancellation.';
const id = STUDIO_ID_SCHEMA;
const bool = { type: 'boolean' };
const name = { type: 'string', minLength: 1, maxLength: 128 };
const text = { type: 'string', maxLength: 5000 };
const identity = {
  document_id: id, workflow_id: id, node_id: id,
  port: { type: 'integer', minimum: 0, maximum: 99 }, port_guid: id, name,
};

export const variablesOutputFormOp = {
  mutates_package: false,
  tool: {
    name: 'dock_variables_output_form',
    description: 'Inspect and cancel the derived output Add form. Supply native output index, GUID, and exact row Name for Edit, Clone and Move. ' +
      'The SUCCEEDED receipt already confirms definitions_unchanged: true, returned_to_graph: true, package_saved: false. ' +
      'Report from the receipt. ' +
      'After SUCCEEDED, do not reopen the wizard via dock_variables_mapping to check for changes. ' +
      'Use it with kind: derived_output and change: inspect only beforehand if the exact row name is unknown, or for a separate mapping request.',
    inputSchema: studioObjectSchema({ operation_id: id, ...identity }),
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  action: {
    action_key: actionKey, revision: '1', capability: actionKey, timeout_ms: 30_000,
    output_schema: studioObjectSchema({
      ...identity,
      commands: studioObjectSchema({ edit: bool, clone: bool, move_up: bool, move_down: bool }),
      form: studioObjectSchema({
        name, display_name: text, description: text, data_type: { type: 'integer' },
        usage_type: { type: 'integer' }, value_present: bool, null_present: bool,
      }),
      definitions_unchanged: { const: true }, returned_to_graph: { const: true }, package_saved: { const: false },
    }),
  },
  enabled: ({ userProfile }) => userProfile,
  connectionGuard: 'in-receipt',
  prepare: (request, context) => prepareStudioScenario(request, context, { extraTask: { actionKey, uncertainCode } }),
  browserCode: task => makeStudioBrowserCode(runOutputForm, task, inspectOutputForm, makeStudioReceipt),
  verifyCode: task => makeStudioVerifyCode(runOutputForm, task, inspectOutputForm, makeStudioReceipt),
  validateReceipt({ parameters }, { status, output }) {
    if (status === 'SUCCEEDED' && Object.keys(identity).some(key => output[key] !== parameters[key]))
      throw Error('The inspected output form differs from the admitted request');
  },
  redactForLog(record) {
    return {
      ...record,
      ...(record.parameters && { parameters: { ...record.parameters, name: undefined } }),
      ...(record.output?.form && { output: { ...record.output, name: undefined, form: undefined } }),
    };
  },
  uncertainCode,
  inspectInstruction,
};

async function runOutputForm(page, task, runtime, poll, evaluate, surface, receipt) {
  const reserve = Math.min(6000, Math.floor((task.deadline - Date.now()) / 2));
  const formDeadline = task.deadline - reserve;
  const inspect = (stage, details) => evaluate(page, task, runtime, surface, {
    stage, parameters: task.parameters, operationId: task.operationId,
    waitForStore: stage === 'cleanup' && Date.now() < formDeadline, ...details,
  });
  const success = ({ commands, form }) => receipt(task, {
    actionKey: task.actionKey, status: 'SUCCEEDED', output: {
      ...task.parameters, commands, form, definitions_unchanged: true, returned_to_graph: true,
    },
  });
  const unavailable = (message, cleanupComplete = true) => receipt(task, {
    actionKey: task.actionKey, status: 'NOT_APPLIED', code: 'VARIABLES_OUTPUT_FORM_UNAVAILABLE',
    message, cleanupComplete,
  });
  const unconfirmed = () => receipt(task, {
    actionKey: task.actionKey, status: 'AMBIGUOUS', cleanupComplete: false,
    code: task.uncertainCode, message: 'Return to the original graph could not be confirmed',
  });
  if (task.verifyOnly) {
    const proof = await inspect('verify', { verifyCleanupOnly: task.verifyCleanupOnly }).catch(() => null);
    if (!proof) return unconfirmed();
    if (task.verifyCleanupOnly) return proof.form ? unconfirmed() : unavailable(proof.failure);
    return proof.form && proof.commands ? success(proof) : unconfirmed();
  }
  const wait = (stage, deadline = formDeadline) =>
    poll(page, deadline, () => inspect(stage), { label: stage });
  const click = ({ x, y }, options) => page.mouse.click(x, y, options);
  let started = false;
  let commands, form, failure;
  try {
    const port = await wait('port');
    started = true;
    await click(port, { button: 'right' });
    await click(await wait('configure'));
    await wait('select row');
    const add = await wait('add');
    commands = add.commands;
    await click(add.point);
    form = await wait('read form');
  } catch (error) {
    failure = error.message;
  }

  if (started) {
    try {
      for (;;) {
        const next = await wait('cleanup', task.deadline);
        if (next.closed) {
          if (form && next.definitionsUnchanged) return success({ commands, form });
          failure ??= 'The output definitions could not be verified after Cancel';
          break;
        }
        await click(next.point);
      }
    } catch (error) {
      const cleanupTimedOut = error?.message === 'Timed out waiting for cleanup' && Date.now() >= task.deadline;
      const recoverable = await inspect('release', {
        commands, form, failure, cleanupTimedOut, sourceOperation: task.sourceOperation, prefix: task.workflowRef.prefix,
      }).catch(() => false);
      if (recoverable && !form) return unavailable(failure, false);
      return unconfirmed();
    }
  }
  return unavailable(failure);
}

async function inspectOutputForm(studio, {
  stage, parameters, operationId, waitForStore, commands: readCommands, form: readForm, failure,
  cleanupTimedOut, sourceOperation, prefix: releasePrefix, verifyCleanupOnly,
}) {
  const { node_id, port: index, port_guid, name } = parameters;
  const { need, all, exact, one, inside, native, control, hitPoint, text, visible } = studio;
  const key = Symbol.for('loginom-dock.variables-output-form.v1');
  const prep = globalThis.__loginomDockPreparationV1;
  const owner = prep?.[key];
  if (stage === 'release') {
    // The session check requires time remaining, even when only releasing the observer.
    if (prep?.document === document && owner?.operationId === operationId) {
      const cancellation = owner.cancellation;
      cancellation?.restore?.();
      if (owner.definitionsUnchanged === true && ['pending', 'completed'].includes(cancellation?.status)) {
        // The in-flight native promise can still settle after the hook is removed.
        owner.recovery = { commands: readCommands, form: readForm, failure };
        return true;
      }
      delete owner.cancellation;
      if (cleanupTimedOut && owner.configure === true && !owner.wizard && !owner.closing && !owner.declined && !readForm) {
        // The deadline has passed, so check the live binding directly.
        const prepare = prep.receipts?.get(sourceOperation);
        const main = globalThis.bg?.app?.Application?.FInstance?.FMainForm;
        const conn = main?.FMapTree?.FServerConnection;
        const card = main?.Items?.Workspace?.getActiveTab?.();
        const controller = card?.Controller;
        const workflow = prepare?.nodeTargetWorkflowNode ?? prepare?.stepWorkflowNode;
        if (prepare?.phase === 'verified' && conn?.Connected === true && main.FReconnecting !== true
          && prepare.packageNode?.ReadOnly === false && card?.tab?.el?.dom === prepare.tab
          && quietPreWizard({
            prep, prepare, conn, workflow, active: controller?.Node?.data?.node,
            model: controller?.FController, prefix: releasePrefix,
          })) {
          owner.recovery = { kind: 'pre_wizard', failure, settled: false };
          return true;
        }
      }
    }
    return false;
  }
  const session = studio.requireSession({ allowNested: true });
  const { app, prepare, conn, workflow, active, model, prefix } = session;
  const requireInactiveNode = async node => {
    // Studio can remember confirmation and deactivate without showing a prompt.
    const status = await node.data.Status;
    const current = studio.requireSession();
    need(current.model === model && node.FLocked === false && node.FRunning !== true
      && [0, 1, 2, 3].includes(status), 'An inactive output node is required');
  };
  if (stage === 'verify' && owner?.recovery?.kind === 'pre_wizard') {
    if (!verifyCleanupOnly || !quietPreWizard(session)) return null;
    const recovery = owner.recovery;
    await requireInactiveNode(owner.node);
    if (!quietPreWizard(studio.requireSession()) || owner.recovery !== recovery) return null;
    recovery.settled = true;
    return recovery;
  }
  const base = prefix + ';WizrdMCF';
  const formTid = base + ';DerivedVariablesOutputSocketWizard';
  const wrapper = one(exact(base), 'variable wizard');
  const overlays = expectedModal => studio.classifyOverlays({ prep, ownedWizard: wrapper, expectedModal });
  const ui = overlays();
  const graph = active === workflow && model instanceof app.ModelForm ? model.FDiagram.FmxGraph : null;
  const canvas = one(exact(prefix + ';ModelForm;cmpDiagram'), 'scenario canvas');
  const button = (root, tid) => hitPoint(control(root, tid));

  if (stage === 'port') {
    // The executor admits a new operation only after the pending receipt has settled.
    const previousSettled = owner?.recovery && owner.operationId !== operationId
      && (owner.cancellation?.status === 'completed'
        || (owner.recovery.kind === 'pre_wizard' && owner.recovery.settled === true));
    need((!owner || previousSettled) && !wrapper && !ui.hasBlockingOverlay && graph && canvas === graph.container,
      'A quiet prepared scenario graph is required');
    const node = one(model.FDiagram.FNodes.FCollection.filter(item => item.FGuid === node_id), 'output node');
    need(node?.FLocked === false && node.FRunning !== true && node.data, 'An unlocked output node is required');
    await requireInactiveNode(node);
    need(!overlays().hasBlockingOverlay, 'A quiet prepared scenario graph is required');
    need(index !== 4 || node.FIconCls !== 'bg-vendor-icon-modelvariables', 'This port opens the values wizard');
    const port = one(node.FPorts.flatMap(group => group.FCollection).filter(item =>
      item.FType === 1 && item.FSubType === 3 && (item.FPortIndex === index || item.FGuid === port_guid)),
    'variable output port');
    need(port?.FGuid === port_guid && matchesPortIndex(node, port) && port.data && port.parent === node
      && port.FCell?.parent === node.FCell, 'The output port does not match the observed index and GUID');
    const nodeShape = graph.view.getState(node.FCell)?.shape?.node;
    const nodeTid = nodeShape?.getAttribute('data-tid');
    need(nodeTid && canvas.contains(nodeShape), 'The output node drawing is unavailable');
    const drawing = inside(canvas, nodeTid + ';Output_Var-' + index);
    const point = hitPoint(drawing);
    if (!point) return null;
    const box = canvas.getBoundingClientRect();
    need(graph.getCellAt(point.x - box.x + canvas.scrollLeft, point.y - box.y + canvas.scrollTop) === port.FCell,
      'The output drawing belongs to another port');
    prep[key] = {
      operationId, prepare, nativeSession: conn.Session, model, graph, node, port,
      nodeData: node.data, portData: port.data,
      portIndexExplicit: port.FPortIndex != null,
    };
    return point;
  }

  need(ownsInspection(session), 'The original output inspection was lost');
  need(sameOutput(), 'The original output changed');
  if (graph && !wrapper) {
    need(graph === owner.graph && model === owner.model, 'The original scenario graph changed');
    if (stage === 'verify') {
      if (!owner.recovery || owner.cancellation.status !== 'completed' || owner.wizardRoot?.isConnected !== false
        || !quietOriginalGraph(ui, canvas)) return null;
      return owner.recovery;
    }
    if (ui.menus.length) {
      const menu = one(ui.menus, 'port context menu');
      const component = native(menu);
      need(menu.getAttribute('data-tid') === 'mn' && component && component === model.FPortContextMenu
        && model.FCurrentPortMenu === owner.port && !ui.dialogs.length && !ui.blockingMasks.length,
      'A different Studio context menu is open');
      if (stage === 'configure') {
        await requireInactiveNode(owner.node);
        need(sameOutput(), 'The original output changed');
        const current = overlays();
        need(current.menus.length === 1 && current.menus[0] === menu && !current.dialogs.length
          && !current.blockingMasks.length && model.FCurrentPortMenu === owner.port, 'The output menu changed');
        const point = button(menu, 'mn;mniConfigurePort');
        if (point) owner.configure = true;
        return point;
      }
      if (stage === 'cleanup' && !owner.configure) component.hide();
      return null;
    }
    const dialog = one(ui.dialogs, 'Studio dialog');
    if (dialog && owner.configure && !owner.wizard && model.FCurrentPortMenu === owner.port
      && text(dialog).includes('Настройка порта приведет к деактивации узла. Вы действительно хотите начать настраивать порт?')) {
      need(stage === 'cleanup', 'Studio requires deactivating the node before inspecting this port');
      if (owner.declined || overlays(dialog).hasBlockingOverlay) return null;
      const point = hitPoint(control(dialog, 'msgbox;tlb;cancel', 'Нет'));
      if (point) owner.declined = true;
      return point && { point };
    }
    if (stage !== 'cleanup' || !quietOriginalGraph(ui, canvas)
      || (owner.configure && !owner.closing && !owner.declined)) return null;
    if (owner.closing) {
      need(owner.cancellation.status !== 'failed', 'Studio failed to finish cancelling the output wizard');
      if (owner.cancellation.status !== 'completed') return null;
    }
    // A lost browser reply makes the executor verify even an on-time success.
    if (owner.definitionsUnchanged && owner.form) owner.recovery = { commands: owner.commands, form: owner.form };
    else delete prep[key];
    return { closed: true, definitionsUnchanged: owner.definitionsUnchanged };
  }

  if (stage === 'verify' || !wrapper || graph) return null;
  const portTree = active?.ParentNode;
  const nodeTree = portTree?.ParentNode?.ParentNode;
  need(owner.configure && active instanceof app.WizardTreeNode && model?.constructor?.name === 'WizardModelComponentForm'
    && model.FView?.el?.dom === wrapper && (model.FModelSocket || model.FModelEnginePort) && !model.FModelNode
    && nodeTree?.ParentNode === workflow && nodeTree.FGuid === node_id && nodeTree.FModelNode === owner.nodeData
    && portTree.FModelNodePort === owner.portData && (!owner.wizard || owner.wizard === model),
  'The wizard belongs to another output');
  owner.wizard = model;
  const form = inside(wrapper, formTid);
  if (!form && stage !== 'cleanup') {
    need(!inside(wrapper, base + ';DerivedVariablesMappingEngineOutputPortWizard'),
      'This port opens a different output wizard');
    return null;
  }
  const dialog = one(ui.dialogs, 'Studio dialog');
  const editorTid = 'EditVariableForm';
  const editor = owner.add && dialog?.getAttribute('data-tid') === editorTid
    && native(dialog)?.$className === 'bg.wizards.variables.view.EditVariableForm' ? dialog : null;
  if (editor) {
    if (overlays(editor).hasBlockingOverlay) return null;
    if (stage === 'cleanup' && !owner.cancelled) {
      const point = button(editor, editorTid + ';btnCancel');
      if (point) owner.cancelled = true;
      return point && { point };
    }
    if (stage !== 'read form') return null;
    const value = field => native(inside(editor, editorTid + ';' + field))?.getValue?.();
    const result = {
      name: value('edtName'), display_name: value('edtDisplayName'), description: value('edtDescription'),
      data_type: value('cbxDataType'), usage_type: value('cbxUsageType'),
      value_present: false, null_present: false,
    };
    if (typeof result.name !== 'string' || typeof result.display_name !== 'string'
      || typeof result.description !== 'string' || !Number.isInteger(result.data_type)
      || !Number.isInteger(result.usage_type)) return null;
    for (const element of all('[data-tid]', editor)) {
      const tid = element.getAttribute('data-tid');
      if (/^EditVariableForm;pgcValue(?:;|$)/.test(tid)) result.value_present = true;
      if (/^EditVariableForm;cbxNullValue(?:;|$)/.test(tid)) result.null_present = true;
    }
    owner.form = result;
    return result;
  }
  if (stage !== 'cleanup' && ui.hasBlockingOverlay) return null;
  const gridTid = formTid + ';grdTargetColumns';
  const gridElement = inside(form, gridTid);
  const grid = native(gridElement);
  const store = grid?.getStore?.();
  if (stage === 'cleanup' && owner.closing && dialog) {
    if (owner.confirmed) return null;
    const yesButton = owner.closingWithTableMask ? maskedCloseConfirmButton()
      : studio.findCloseConfirmDialog({ prep, ownedWizard: wrapper })?.yesButton;
    const point = hitPoint(yesButton);
    if (point) owner.confirmed = true;
    return point && { point };
  }

  const tableMasked = ui.blockingMasks.length > 0;
  // Give the table until formDeadline, then use the reserve only to discard the wizard.
  if (ui.hasBlockingOverlay && (!owner.cancelled || waitForStore
    || ui.dialogs.length || ui.menus.length || ui.blockingMasks.length !== 1
    || !isTargetTableMask(ui.blockingMasks[0]))) return null;

  const readRows = source => studio.readCompleteStoreRows(source, { maxItems: 128 });
  const definitions = items => JSON.stringify(items.map(({ data }) => [
    data.ID, data.Name, data.DisplayName, data.DataType, data.UsageType, data.DefaultUsageType, data.Description,
    data.GroupField, data.OriginType, data.Required, data.IsDerived, data.Broken, data.ReverseBroken,
    data.ConnectedRecord?.data?.ID, data.ConnectedRecord?.data?.Name,
  ]));
  if (stage === 'cleanup') {
    if (owner.closing || (owner.add && !owner.cancelled)) return null;
    const point = button(wrapper, base + ';btnClose');
    if (point) {
      const before = owner.before;
      if (owner.cancelled && before && store && !store.destroying && !store.destroyed
        && !grid.destroying && !grid.destroyed && visible(grid.el?.dom)) {
        const loading = store.isLoading?.();
        // Keep the reserved time available for Close and the server rollback.
        if (loading && waitForStore) return null;
        let rows = loading || tableMasked ? null : readRows(store);
        if (rows?.reason === 'store_count_or_limit' && store === before.store
          && (store.loadCount === before.loadCount || store.loadCount === before.loadCount + 1)
          && before.total === before.count
          && store.getCount?.() === before.count && store.getTotalCount?.() === before.count + 1) {
          // Studio 7.4.2 can keep Add's increment in the total after Cancel.
          const localRows = new Proxy(store, {
            get(target, property) {
              if (property === 'getTotalCount') return () => before.count;
              const value = Reflect.get(target, property, target);
              return typeof value === 'function' ? value.bind(target) : value;
            },
          });
          rows = readRows(localRows);
        }
        owner.definitionsUnchanged = rows?.complete === true && definitions(rows.items) === before.signature;
      }
      owner.wizardRoot = wrapper;
      owner.cancellation = observeWizardCancellation(globalThis.bg);
      owner.closingWithTableMask = tableMasked;
      owner.closing = true;
    }
    return point && { point };
  }
  need(model.FException == null && model.IgnoreAbortExceptions !== true
    && !wrapper.classList.contains('bg-wizard-panel-error'), 'The output wizard reports an error');
  const rows = readRows(store);
  if (!rows.complete || !visible(grid?.el?.dom)) return null;
  const selection = grid.getSelectionModel?.();
  if (stage === 'select row') {
    const record = one(rows.items.filter(row => row.isModel && row.data.Name === name), 'output variable Name');
    need(record && typeof selection?.select === 'function', 'The requested output variable is unavailable');
    owner.selected = record;
    selection.select(record);
    return true;
  }
  if (stage !== 'add') return null;
  const selected = selection?.getSelection?.();
  if (selected?.length !== 1 || selected[0] !== owner.selected || !rows.items.includes(owner.selected)) return null;
  const commands = {};
  for (const [command, suffix] of Object.entries({
    edit: 'EditMappingColumn', clone: 'CloneMappingColumn',
    move_up: 'MoveMappingColumnUp', move_down: 'MoveMappingColumnDown',
  })) {
    const element = inside(form, formTid + ';btn' + suffix);
    const cmp = native(element);
    if (!cmp || typeof cmp.isDisabled !== 'function') return null;
    commands[command] = !cmp.isDisabled();
  }
  const point = button(form, formTid + ';btnAddMappingColumn');
  if (!point) return null;
  owner.before = {
    store, loadCount: store.loadCount, count: rows.items.length,
    total: store.getTotalCount?.(), signature: definitions(rows.items),
  };
  owner.add = true;
  owner.commands = commands;
  return { point, commands };

  function ownsInspection(current) {
    return owner?.operationId === operationId && current.prep?.document === document
      && current.prep.id === parameters.document_id && current.prep[key] === owner
      && owner.prepare === current.prepare && owner.nativeSession === current.conn?.Session;
  }

  function matchesPortIndex(node, port) {
    if (port.FPortIndex != null) {
      return port.FPortIndex === index && node.FPorts?.some(group => group.FCollection.includes(port));
    }
    // A reopened package can omit the native index. Use its original output group.
    const outputs = node.FPorts?.[1]?.FCollection;
    if (!Array.isArray(outputs) || outputs[index] !== port || outputs.indexOf(port) !== index) return false;
    if (!node.FPorts.every(group => Array.isArray(group?.FCollection))) return false;
    const ports = node.FPorts.flatMap(group => group.FCollection);
    return ports.filter(item => item === port || item?.FGuid === port_guid).length === 1
      && !ports.some(item => item !== port && item?.FPortIndex === index);
  }

  function sameOutput() {
    return owner.node.data === owner.nodeData && owner.node.FGuid === node_id && owner.port.data === owner.portData
      && owner.port.FGuid === port_guid && owner.port.FType === 1 && owner.port.FSubType === 3
      && owner.portIndexExplicit === (owner.port.FPortIndex != null) && matchesPortIndex(owner.node, owner.port);
  }

  function quietPreWizard(current) {
    if (!ownsInspection(current) || owner.wizard || current.active !== current.workflow
      || current.model !== owner.model || current.model.FDiagram?.FmxGraph !== owner.graph
      || !sameOutput() || exact(current.prefix + ';WizrdMCF').length) return false;
    const canvas = one(exact(current.prefix + ';ModelForm;cmpDiagram'), 'scenario canvas');
    return quietOriginalGraph(studio.classifyOverlays({ prep: current.prep }), canvas);
  }

  function quietOriginalGraph(ui, canvas) {
    return Boolean(canvas) && canvas === owner.graph.container && !ui.hasBlockingOverlay
      && owner.node.FLocked === false
      && owner.node.FRunning !== true && owner.model.FDiagram.FNodes.FCollection.includes(owner.node)
      && owner.port.parent === owner.node && owner.port.FCell?.parent === owner.node.FCell;
  }

  function isTargetTableMask(mask) {
    const component = native(mask);
    const tid = mask.getAttribute('data-tid');
    return grid && !grid.destroying && !grid.destroyed
      && store && store === owner.before?.store && !store.destroying && !store.destroyed
      && component?.$className === 'Ext.LoadMask' && mask.classList.contains('x-mask')
      && (tid === gridTid + ';tbl;loadmask' || tid === 'grdTargetColumns;tbl;loadmask')
      && gridElement.contains(mask);
  }

  function maskedCloseConfirmButton() {
    const message = inside(dialog, 'msgbox;cnt;cnt') ?? inside(dialog, 'msgbox;cnt;cnt;cmp');
    const component = native(dialog);
    const layers = overlays(dialog);
    if (component?.$className !== 'Ext.window.MessageBox' || component.modal !== true
      || text(message) !== 'Вы действительно хотите закрыть мастер настройки?'
      || layers.errorDialogs.length || layers.foreignDialogs.length || layers.menus.length
      || layers.blockingMasks.length > 1) return null;
    const manager = component.zIndexManager ?? globalThis.Ext?.WindowManager;
    const active = typeof manager?.getActive === 'function' ? manager.getActive() : manager?.front;
    if (active && active !== component) return null;
    const backdrop = active === component ? manager.mask?.dom : null;
    // The usual classifier also recognizes backdrops by parent. Require the active dialog's own backdrop here.
    const foreignMask = layers.masks.some(mask => {
      if (layers.blockingMasks.includes(mask)) return !isTargetTableMask(mask);
      return mask !== wrapper && mask !== backdrop;
    });
    if (foreignMask) return null;
    return control(dialog, 'msgbox;tlb;yes', 'Да');
  }

  function observeWizardCancellation(bg) {
    const original = bg.EndOperationExNotify;
    // TabForm passes Out.value to CreateWizardAsync. The end helper clears Out.value before the RPC settles.
    const cookie = owner.wizard.ConfigureCookie;
    if (cookie == null || typeof original !== 'function') return { status: 'failed' };
    const cancellation = {
      status: 'unobserved',
      restore() {
        if (bg.EndOperationExNotify === observe) bg.EndOperationExNotify = original;
      },
    };
    function observe(...args) {
      if (!isWizardCancellation(args)) return Reflect.apply(original, this, args);
      // Only this call can advance the cancellation state used by cleanup and recovery.
      cancellation.restore();
      let result;
      try {
        result = Reflect.apply(original, this, args);
      } catch (error) {
        cancellation.status = 'failed';
        throw error;
      }
      try {
        if (typeof result?.then === 'function') {
          cancellation.status = 'pending';
          Promise.resolve(result).then(
            () => { cancellation.status = 'completed'; },
            () => { cancellation.status = 'failed'; },
          );
        } else {
          cancellation.status = 'failed';
        }
      } catch {
        cancellation.status = 'failed';
      }
      return result;
    }
    function isWizardCancellation(args) {
      if (args[3] !== true || owner.confirmed !== true) return false;
      try {
        if (args[1]?.value !== cookie) return false;
        const current = studio.requireSession({ allowNested: true });
        return current.prepare === prepare && current.conn.Session === owner.nativeSession
          && (current.model === owner.wizard || (current.model === owner.model && current.active === workflow));
      } catch {
        return false;
      }
    }
    // Studio destroys the view without awaiting the cancellation request.
    bg.EndOperationExNotify = observe;
    return cancellation;
  }
}
