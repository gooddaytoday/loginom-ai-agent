export async function bigQueryBindingId(source, guid, expected, kind) {
  const data = await source.GetData?.() ?? source.data;
  const bg = globalThis.bg;
  const id = async model => guid(model) ?? guid(await model?.Guid) ?? guid(await model?.FConnectionNode?.Guid);
  if (kind !== 'reference') {
    const vendor = await data?.Vendor;
    const info = vendor && bg.IBGVendorInfo && await globalThis.safeCast(vendor, bg.IBGVendorInfo);
    if (guid(await info?.Guid) === expected) return expected;
    if (kind === 'derived') return null;
  }
  const direct = await (data?.SourceNode ?? source.SourceNode);
  if (direct && (kind !== 'reference' || source.constructor?.name === 'ConnectionReference')) return id(direct);
  const component = await data?.Component;
  const type = bg.IBGModelConnectionReferenceComponent;
  const reference = component && type && await globalThis.safeCast(component, type);
  return id(await (await reference?.Engine)?.ReferencedNode);
}

export function bindBigQueryNode(task, ui, canvasSurface, guid, selector, bindingId) {
  const { action, node_id, connection_id, consumer, missing_source, sqlite_connection_id, origin_marker } = task.parameters;
  const applyImport = action === 'apply_import';
  const applying = applyImport || action === 'apply_export';
  const original = ui.requireSession();
  const diagram = original.model.FDiagram;
  const rootTid = original.prefix + ';WizrdMCF';
  const focus = document.activeElement;
  const icon = 'bg-vendor-icon-bigqueryodbcunidacdbconnection';
  const graphStamp = () => {
    const nodes = diagram.FNodes?.FCollection, links = diagram.FLinks?.FCollection;
    if (!Array.isArray(nodes) || !Array.isArray(links)) throw Error('BIGQUERY_GRAPH_UNAVAILABLE');
    return JSON.stringify([
      nodes.map(node => action === 'open_origin' ? [node.FGuid, node.FLabel?.FRawValue] : node.FGuid).sort(),
      links.map(link => [link.FGuid, link.FSourcePort?.parent?.FGuid, link.FSourcePort?.FGuid,
        link.FTargetPort?.parent?.FGuid, link.FTargetPort?.FGuid]).sort(),
    ]);
  };
  let target, baseline, consumerLink, consumerEdge, consumerSource, reset;
  const portOn = (port, node, direction) => port?.parent === node && port.FCell?.parent === node.FCell &&
    port.FType === direction;
  const importSourceInactive = async source => {
    const statuses = globalThis.bg.TBGModelNodeStatus;
    const status = await source?.data?.Status;
    return Number.isInteger(status) && (status === statuses?.mnsInactive || status === statuses?.mnsNotInitialized) &&
      source.FRunning === false && source.FStatus !== 1;
  };

  return async (command, arg) => {
    const session = ui.requireSession({ allowNested: true });
    const { active, workflow, model, app } = session;
    if (command === 'consumerGraphStable') {
      if (applyImport && !await importSourceInactive(consumerSource)) return false;
      const source = consumerEdge?.FSourcePort?.parent;
      return Boolean(consumerEdge && baseline === graphStamp() && diagram.FLinks.FCollection.includes(consumerEdge) &&
        diagram.FNodes.FCollection.includes(target) && consumerEdge.FTargetPort.parent === target &&
        diagram.FNodes.FCollection.includes(source) && !source.FRunning && source.FStatus !== 1 &&
        (!applyImport || source === consumerSource && source.FIconCls === icon &&
          portOn(consumerEdge.FSourcePort, source, 1) && consumerEdge.FSourcePort.FSubType === 6 &&
          portOn(consumerEdge.FTargetPort, target, 0) && consumerEdge.FTargetPort.FSubType === 6) &&
        consumerEdge.FCell?.source === consumerEdge.FSourcePort.FCell && consumerEdge.FCell?.target === consumerEdge.FTargetPort.FCell);
    }
    if (active !== workflow) {
      const owner = active?.ParentNode;
      const root = model?.FView?.el?.dom;
      return command === 'ownedWizard' && target && active instanceof app.WizardTreeNode &&
        owner?.ParentNode === workflow && guid(owner.FGuid) === node_id &&
        owner.FModelNode && owner.FModelNode === model.FModelNode && root === ui.inside(document, rootTid) && ui.visible(root);
    }
    if (command === 'ownedWizard') return false;
    const state = canvasSurface(ui, task);
    if (state?.view !== 'graph' || state.model !== original.model ||
        globalThis.Ext?.Ajax?.isLoading?.() !== false) return null;
    if (command === 'sourceNode') return consumerLink;
    if (command === 'resetStatus') return reset;
    if (['openNode', 'resetNode', 'openOrigin'].includes(command)) {
      const nodes = diagram.FNodes?.FCollection;
      const node = Array.isArray(nodes) && ui.one(nodes.filter(item => guid(item.FGuid) === node_id), 'BigQuery node');
      const selected = state.graph.getSelectionCells();
      if (!node?.FCell || node.FLocked || node.FRunning || node.FStatus === 1 ||
          selected.length !== 1 || selected[0] !== node.FCell)
        throw Error('BIGQUERY_NODE_NOT_SELECTED');
      const stamp = graphStamp();
      if (consumer) {
        const links = diagram.FLinks.FCollection;
        const edge = ui.one(links.filter(link => portOn(link.FTargetPort, node, 0) && link.FTargetPort.FSubType === 6),
          'BigQuery consumer input');
        const source = edge?.FSourcePort?.parent;
        const ownedSource = source && nodes.includes(source) && portOn(edge.FSourcePort, source, 1) &&
          edge.FCell?.source === edge.FSourcePort.FCell && edge.FCell?.target === edge.FTargetPort.FCell;
        if (edge && !ownedSource) throw Error('BIGQUERY_CONSUMER_SOURCE_MISMATCH');
        const connected = ownedSource && edge.FSourcePort.FSubType === 6;
        const provider = sqlite_connection_id ? 'bg-vendor-icon-sqliteunidacdbconnection' : icon;
        const expectedSource = sqlite_connection_id ?? connection_id;
        if (connected && source.FIconCls !== provider) throw Error('BIGQUERY_WRONG_PROVIDER');
        if (applying && (source?.FRunning || source?.FStatus === 1))
          throw Error('BIGQUERY_ACTIVE_CONNECTION');
        const id = connected && await bindingId(source, guid, expectedSource);
        const drawing = ownedSource && state.graph.view.getState(edge.FSourcePort.FCell)?.shape?.node;
        const orphan = ownedSource && edge.FSourcePort.FSubType === 0 && state.canvas.contains(drawing) &&
          drawing.getAttribute('data-tid')?.endsWith(';Output_Undefined-0');
        if (missing_source ? Boolean(id) || Boolean(edge && !orphan && !connected) : id !== expectedSource)
          throw Error('BIGQUERY_CONSUMER_SOURCE_MISMATCH');
        const sourceId = ownedSource && guid(source.FGuid);
        if (edge && (!sourceId || typeof edge.FGuid !== 'string')) throw Error('BIGQUERY_CONSUMER_SOURCE_MISMATCH');
        if (applying && consumerEdge && (consumerEdge !== edge || applyImport && consumerSource !== source))
          throw Error('BIGQUERY_CONSUMER_SOURCE_MISMATCH');
        if (applyImport && !await importSourceInactive(source))
          throw Error('BIGQUERY_INACTIVE_IMPORT_REQUIRED');
        consumerEdge = edge;
        consumerSource = source;
        consumerLink = edge ? { source_node_id: sourceId, link_id: edge.FGuid } : {};
      } else {
        if (node.FIconCls !== icon) throw Error('BIGQUERY_WRONG_PROVIDER');
        const kind = origin_marker === 'reference' ? 'reference' : 'derived';
        if (await bindingId(node, guid, connection_id, kind) !== connection_id) throw Error('BIGQUERY_DERIVED_SOURCE_MISMATCH');
      }
      const after = ui.requireSession();
      if (after.model !== state.model || diagram.FNodes.FCollection !== nodes || !nodes.includes(node) || stamp !== graphStamp() ||
          state.graph.getSelectionCells().length !== 1 ||
          state.graph.getSelectionCells()[0] !== node.FCell) return null;
      if (baseline && ((target !== node && reset !== 'done') || baseline !== graphStamp())) throw Error('BIGQUERY_GRAPH_CHANGED');
      if (command === 'resetNode') {
        const item = model.FNodeContextMenu?.getComponent?.('mniResetConfiguration');
        if (task.parameters.action !== 'reset_derived' || !baseline || reset || !item || item.disabled ||
            typeof item.handler !== 'function' || item.handler !== app.ModelForm.prototype.OnResetConfiguration ||
            item.scope !== model) throw Error('BIGQUERY_RESET_UNAVAILABLE');
        reset = 'pending';
        const result = item.handler.call(model, item);
        Promise.resolve(result).then(
          () => { reset = 'done'; },
          () => { reset = 'unconfirmed'; },
        );
        return true;
      }
      let control;
      if (command === 'openOrigin') {
        const drawing = state.graph.view?.getState(node.FCell)?.shape?.node;
        const tid = drawing?.getAttribute('data-tid');
        const graphPrefix = original.prefix + ';Graph;';
        const label = tid?.startsWith(graphPrefix) && tid.slice(graphPrefix.length).match(/^([^;]+)(?:;Vertex)?$/)?.[1];
        if (!label || !state.canvas.contains(drawing) || ui.inside(state.canvas, tid) !== drawing) return null;
        const suffix = origin_marker === 'reference' ? 'ReferenceInfo' : 'InheritanceInfo';
        control = selector(ui.inside(state.canvas, graphPrefix + label + ';' + suffix));
      } else control = selector(state.control('btnSetup'));
      if (control) {
        target = node;
        baseline ??= graphStamp();
      }
      return control;
    }
    if (command === 'restoreFocus') {
      if (ui.visible(focus)) focus.focus?.();
      return true;
    }
    if (!['listQuiet', 'quiet', 'at'].includes(command) || (command === 'at' && arg !== 'scenario')) return null;
    if (!target) return true;
    const selected = state.graph.getSelectionCells();
    return baseline === graphStamp() && selected.length === 1 && selected[0] === target.FCell;
  };
}

export function bigQueryVariableControl(ui, selector, isolated, panel, base, command, name, manualControl) {
  const control = suffix => ui.inside(panel, base + ';' + suffix);
  const sw = control('SwitchButton');
  const variable = control('VariableControl');
  const combo = ui.native(variable);
  const mode = ui.native(sw)?.pressed;
  const visible = el => ui.visible(el) && !el.closest('.x-hidden-offsets');
  const matches = text => typeof text === 'string' && (text === name || text.startsWith(name + ' ( '));
  if (command === 'variableChoice' || command === 'variableEscape') {
    const picker = combo?.isExpanded && combo.getPicker?.();
    const list = picker?.el?.dom;
    if (!visible(variable) || !ui.visible(list) || !isolated(null, list)) return null;
    if (command === 'variableEscape') return selector(combo.inputEl?.dom ?? variable);
    const store = combo.getStore?.();
    const options = store?.getRange?.();
    if (!Array.isArray(options) || store.isLoading?.() !== false || store.getCount?.() !== options.length) return null;
    const record = ui.one(options.filter(item => matches(item.data?.field2)), 'BigQuery variable choice');
    const row = record && picker.getNode?.(record);
    return row && list.contains(row) && picker.getRecord?.(row) === record ? selector(row) : null;
  }
  if (!isolated()) return null;
  if (command === 'variableSwitch') return typeof mode === 'boolean' && selector(sw);
  if (command === 'variableMode') {
    const literal = visible(manualControl ?? control('ValueControl'));
    if (mode === true && visible(variable) && (manualControl || !literal)) return 'variable';
    if (mode === false && !visible(variable) && literal) return 'literal';
    return null;
  }
  if (mode !== true || !visible(variable)) return null;
  if (command === 'variablePicker') return selector(control('VariableControl;trg_picker'));
  if (command === 'variableMatches') return matches(combo?.getRawValue?.());
  return null;
}
