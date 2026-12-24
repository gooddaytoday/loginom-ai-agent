import {STUDIO_ID_SCHEMA, studioObjectSchema} from './shared-browser.mjs';
import {canvasBool, canvasText, canvasEnum, canvasRuntimeOp,
  wouldCollapseCycle} from './canvas-runtime-browser.mjs';

const modes = ['inspect_command', 'safe_collapse', 'inspect_ports', 'reorder_port', 'delete_port', 'insert_port'];
const ids = {type: 'array', uniqueItems: true, maxItems: 200, items: STUDIO_ID_SCHEMA};
const array = items => ({type: 'array', items});
const endpoint = studioObjectSchema({node: STUDIO_ID_SCHEMA, port: STUDIO_ID_SCHEMA, kind: {type: 'integer'}});
const edge = studioObjectSchema({id: STUDIO_ID_SCHEMA, from: endpoint, to: endpoint});
const boundary = studioObjectSchema({direction: canvasEnum('input', 'output'), outside: endpoint, kind: {type: 'integer'}});
const ports = array(studioObjectSchema({
  name: canvasText, display_name: canvasText, port_kind: canvasEnum('table', 'variables', 'tree'),
  optional: canvasBool, inherited: canvasBool, optional_editable: canvasBool, index: {type: 'integer', minimum: 0},
}));

const fieldsByMode = {
  inspect_command: ['node_ids'], safe_collapse: ['node_ids'], inspect_ports: ['node_id'],
  reorder_port: ['node_id', 'action', 'port_direction', 'port_name', 'direction'],
  delete_port: ['node_id', 'action', 'port_direction', 'port_name'],
  insert_port: ['node_id', 'action', 'port_direction', 'port_kind', 'before_port_name', 'name', 'display_name', 'optional'],
};

export const canvasRuntimeSubmodelOp = canvasRuntimeOp('submodel', modes, {
  node_ids: ids, node_id: STUDIO_ID_SCHEMA, port_direction: canvasEnum('input', 'output'), port_name: canvasText, before_port_name: canvasText,
  port_kind: canvasEnum('table', 'variables', 'tree'), name: {type: 'string', pattern: '^(?:[A-Za-z_][A-Za-z0-9_]{0,127})?$'},
  display_name: canvasText, optional: canvasBool, direction: canvasEnum('up', 'down'), action: canvasEnum('apply', 'cancel'),
}, submodel, {
  description: 'Inspect the compose/expand command and its boundary links, collapse selected nodes with cycle protection, and read or edit submodel ports.',
  writable: p => !['inspect_command', 'inspect_ports'].includes(p.mode),
  validate(p) {
    const fields = fieldsByMode[p.mode];
    const required = p.mode === 'insert_port' ? fields.slice(0, 4) : fields;
    if (!fields || required.some(key => p[key] === undefined)
      || (p.mode === 'safe_collapse' && !p.node_ids.length)
      || (p.node_ids && new Set(p.node_ids).size !== p.node_ids.length)
      || Object.keys(p).some(key => !['operation_id', 'document_id', 'workflow_id', 'mode', ...fields].includes(key))) {
      throw Error('Supply only the submodel parameters required by the mode');
    }
  },
  output: {
    node_ids: ids, node_id: STUDIO_ID_SCHEMA, submodel_id: STUDIO_ID_SCHEMA, enabled: canvasBool, tooltip: canvasText,
    expected_action: canvasEnum('collapse', 'expand', 'disabled'), would_cycle: canvasBool, boundary_paths: array({oneOf: [edge, boundary]}),
    graph_links: array(edge), applied: canvasBool, input: ports, output: ports,
  },
  helpers: [runPorts, wouldCollapseCycle],
});

async function submodel(ui, p, api, ports, cycle) {
  if (!['inspect_command', 'safe_collapse'].includes(p.mode)) return ports(ui, p, api);
  const {diagram, graph, model, form, main, app, workflow} = ui;
  const writable = p.mode === 'safe_collapse';
  const generic = node => node.FIconCls === 'bg-vendor-icon-modelgeneric';
  const ready = () => ui.idle() && !graph.isMouseDown && !graph.cellEditor?.editingCell
    && !model.FCreateDraggedNodeStarted && !model.FDraggingOverGraph && !(model.FSynchronizeCount > 0)
    && !(graph.model?.updateLevel > 0);
  await ui.poll(ready);
  const before = api.readGraph();
  const nodes = p.node_ids.map(id => before.byId.get(id));
  if (nodes.some(node => !node)) return api.refuse('CANVAS_RUNTIME_NODE_UNAVAILABLE');

  const would_cycle = cycle(p.node_ids, before.edges);
  if (writable && would_cycle) return api.refuse('SUBMODEL_COLLAPSE_CYCLE_BLOCKED');
  if (writable && (nodes.length === 1 && generic(nodes[0])
    || nodes.some(node => node.FLocked || node.FRunning || node === diagram.GenericInputNode
      || node === diagram.GenericOutputNode || node.FIconCls === 'bg-vendor-icon-modelvariables'
      || globalThis.mx?.Graph?.IsSideNode?.(node)))) return api.refuse('SUBMODEL_COLLAPSE_SELECTION_REFUSED');
  const restore = ui.selectionCheckpoint();
  const button = model.Items?.btnComposeExpandGenericModel;
  const control = () => {
    const el = ui.inside(form, ui.prefix + ';ModelForm;btnComposeExpandGenericModel');
    ui.need(el && button?.el?.dom === el && ui.native(el) === button, 'The compose command is unavailable');
    return el;
  };
  const exactSelection = () => {
    const selected = diagram.GetSelectedNodes();
    return selected.length === nodes.length && nodes.every(node => selected.includes(node))
      && graph.getSelectionCells().length === nodes.length;
  };
  control();
  if (!exactSelection()) ui.mutate(() => diagram.SelectItems(nodes, []));
  const el = await ui.poll(() => ready() && exactSelection() && control());
  ui.need(before.stamp === api.readGraph().stamp, 'The diagram changed');
  const enabled = ui.usable(el);
  const tooltip = api.diagnostic(button.getTooltip?.() ?? button.tooltip).slice(0, 400);
  const moved = new Set(p.node_ids);
  if (!writable || !enabled) {
    if (ui.effect()) await restore();
    if (writable) return api.refuse('SUBMODEL_COLLAPSE_COMMAND_DISABLED');
    return {node_ids: p.node_ids, enabled, tooltip, would_cycle,
      graph_links: before.edges.filter(edge => moved.has(edge.from.node) || moved.has(edge.to.node)),
      expected_action: !enabled ? 'disabled' : nodes.length === 1 && generic(nodes[0]) ? 'expand' : 'collapse'};
  }

  ui.need(ui.hitPoint(el), 'The compose command is obstructed');
  ui.click(el);
  const boundary = (edges, inside) => edges
    .filter(edge => inside.has(edge.from.node) !== inside.has(edge.to.node))
    .map(edge => inside.has(edge.from.node)
      ? {direction: 'output', outside: edge.to, kind: edge.from.kind}
      : {direction: 'input', outside: edge.from, kind: edge.to.kind});
  const sorted = rows => rows.map(row => JSON.stringify(row)).sort().join('\n');
  const outsideEdges = (edges, inside) => edges.filter(edge => !inside.has(edge.from.node) && !inside.has(edge.to.node));
  const boundary_paths = boundary(before.edges, moved);
  return ui.poll(async () => {
    if (!ready()) return null;
    const after = api.readGraph();
    const additions = [...after.byId.values()].filter(node => !before.byId.has(node.FGuid));
    if (additions.length !== 1 || !generic(additions[0])) return null;
    const [submodel] = additions, submodel_id = submodel.FGuid;
    const expected = [...before.byId.keys()].filter(id => !moved.has(id));
    if (after.byId.size !== expected.length + 1 || !expected.every(id => after.byId.has(id))) return null;
    const composed = new Set([submodel_id]);
    const occupied = after.edges.flatMap(edge => edge.from.node === submodel_id ? ['1:' + edge.from.port]
      : edge.to.node === submodel_id ? ['0:' + edge.to.port] : []);
    const declared = submodel.FPorts?.flatMap(group => group.FCollection)
      .filter(port => port.FGuid && port.FSubType !== 10);
    if (!declared || declared.length !== new Set(occupied).size
      || declared.some(port => !occupied.includes(port.FType + ':' + port.FGuid))) return null;
    if (sorted(boundary(after.edges, composed)) !== sorted(boundary_paths)
      || sorted(outsideEdges(after.edges, composed)) !== sorted(outsideEdges(before.edges, moved))) return null;
    const tree = main.FMapTree.FindInNodesLocator(submodel.data, app.ModelGenericNodeTreeNode);
    const inner = tree?.UnitTreeNode?.WorkflowNode;
    if (!(tree instanceof app.ModelGenericNodeTreeNode) || tree.ParentNode !== workflow
      || tree.FModelNode !== submodel.data || tree.FGuid !== submodel_id
      || !(inner instanceof app.WorkFlowTreeNode) || inner.ParentNode?.ParentNode !== tree) return null;
    const collection = await inner.FWorkFlow?.Nodes;
    if (await collection?.Count !== moved.size) return null;
    const innerIds = await Promise.all(p.node_ids.map(async (_, i) => (await collection.Items(i)).Guid));
    if (new Set(innerIds).size !== moved.size || !innerIds.every(id => moved.has(id))
      || !ready() || api.readGraph().stamp !== after.stamp) return null;
    return {submodel_id, node_ids: p.node_ids, boundary_paths};
  });
}

async function runPorts(ui, p, api) {
  const entry = ui.node(p.node_id);
  if (p.mode === 'inspect_ports') {
    const status = await entry.data.Status;
    const locked = await entry.data.Locked;
    const statuses = bg.TBGModelNodeStatus;
    const activeStatus = statuses?.mnsActive ?? 4;
    // Opening Setup can deactivate the submodel even if the wizard is later cancelled.
    if (!Number.isInteger(status) || status === activeStatus || status === statuses?.mnsVendorMalfunction || locked === true) {
      return api.refuse('CANVAS_RUNTIME_ACTIVE_NODE_READ_BLOCKED');
    }
  }
  const scope = {node_id: p.node_id};
  const restore = ui.selectionCheckpoint();
  const open = () => ui.openWizard(entry, name => name === 'GenericModelComponentWizard');
  const read = ({page, wizard}) => {
    const grid = ui.cmp('GenericModelComponentWizard;grdModelPorts', wizard);
    const store = grid?.getStore();
    if (!store || store.isLoading?.() || store.updating > 0) return null;
    ui.need(!page.FSocketStore || store === page.FSocketStore, 'Wrong port store');
    const data = store.getData();
    const records = data.items;
    const source = data.getSource?.();
    ui.need(Array.isArray(records) && records.length === store.getCount() && records.length <= 402
      && (!source || source.items.length === records.length && records.every(record => source.items.includes(record))),
    'Incomplete port store');
    const fake = record => bg.ext.fakegrouping.IsFakeRecord(record);
    const groups = {input: [], output: []};
    for (const record of records) {
      if (fake(record)) continue;
      const d = record.data;
      const direction = ['input', 'output'][d.SocketType];
      const port_kind = {'Таблица': 'table', 'Переменные': 'variables', 'Дерево данных': 'tree'}[d.Caption];
      ui.need(direction && port_kind && typeof d.IsDerived === 'boolean' && typeof d.Name === 'string'
        && typeof d.DisplayName === 'string' && typeof d.Optional === 'boolean', 'Invalid port row');
      groups[direction].push({record, value: {
        name: d.Name, display_name: d.DisplayName, port_kind, optional: d.Optional, inherited: d.IsDerived,
        optional_editable: !d.IsDerived && direction === 'input' && port_kind === 'table',
        index: groups[direction].length,
      }});
    }
    return {grid, records: [...records], groups, fake};
  };
  const values = ({groups}) => Object.fromEntries(Object.entries(groups)
    .map(([direction, rows]) => [direction, rows.map(row => row.value)]));
  const links = () => api.readGraph().edges.filter(edge => edge.from.node === p.node_id || edge.to.node === p.node_id);
  const beforeLinks = links();
  const readStatus = async () => {
    const current = ui.node(p.node_id);
    const status = await current.data.Status;
    return Number.isInteger(status)
      ? {status, uiStatus: Number.isInteger(current.FStatus) ? current.FStatus : null}
      : null;
  };
  const beforeStatus = await readStatus();
  const opened = await open();
  const {wizard} = opened;
  const options = {wizard};
  const state = await ui.poll(() => ui.idle(options) && read(opened));
  const before = values(state);
  const restoreChecked = async () => {
    await restore();
    // Selection restoration cannot undo a node deactivation.
    ui.mutate(() => {});
    const afterStatus = await readStatus();
    if (beforeStatus && afterStatus && afterStatus.status === beforeStatus.status
      && afterStatus.uiStatus === beforeStatus.uiStatus) ui.restored();
  };
  const refuse = async reason => {
    await ui.closeWizard(wizard);
    await restoreChecked();
    ui.need(!ui.effect(), 'Opening Setup changed the node status before refusing');
    return api.refuse(reason);
  };
  if (p.mode === 'inspect_ports') {
    await ui.closeWizard(wizard);
    await restoreChecked();
    return {...scope, ...before, boundary_paths: beforeLinks};
  }

  const rows = state.groups[p.port_direction];
  const find = name => ui.one(rows.filter(row => row.value.name === name), 'port name within its group');
  const insert = p.mode === 'insert_port';
  const port = insert ? p.before_port_name === undefined ? rows.at(-1) : find(p.before_port_name) : find(p.port_name);
  if (!insert && (!port || port.value.inherited)) return refuse('SUBMODEL_PORT_PROTECTED');
  const fake = insert && !port && p.before_port_name === undefined
    ? ui.one(state.records.filter(record => state.fake(record)
      && record.data.SocketType === (p.port_direction === 'input' ? 0 : 1)), 'empty port group') : null;
  if (!port && !fake) return refuse('SUBMODEL_PORT_UNAVAILABLE');
  if (insert && p.optional !== undefined && !(p.port_direction === 'input' && p.port_kind === 'table')) {
    return refuse('SUBMODEL_OPTIONAL_PORT_UNEDITABLE');
  }
  const index = port?.value.index ?? 0;
  let to = index, insertedIndex;
  if (p.mode === 'reorder_port') {
    to += p.direction === 'up' ? -1 : 1;
    if (!rows[to] || rows[to].value.inherited) return refuse('SUBMODEL_PORT_POSITION_UNAVAILABLE');
  }
  let removed = [];
  if (p.mode === 'delete_port') {
    const directions = p.port_direction === 'input' ? 0 : 1;
    const subtype = {table: 1, variables: 3}[port.value.port_kind];
    const nativePorts = (entry.FPorts ?? []).flatMap(group => group.FCollection)
      .filter(socket => socket.FType === directions && socket.FGuid && socket.FSubType !== 9 && socket.FSubType !== 10
        && (subtype === undefined ? ![1, 3].includes(socket.FSubType) : socket.FSubType === subtype));
    const sameKindIndex = rows.slice(0, index).filter(row => row.value.port_kind === port.value.port_kind).length;
    const socket = nativePorts.find(candidate => candidate.FPortIndex === sameKindIndex) ?? nativePorts[sameKindIndex];
    ui.need(socket && nativePorts.length === rows.filter(row => row.value.port_kind === port.value.port_kind).length,
      'Cannot prove which graph socket belongs to the row');
    removed = beforeLinks.filter(edge => (directions === 0 ? edge.to : edge.from).port === socket.FGuid);
  }

  const append = insert && p.before_port_name === undefined;
  const header = fake && ui.tid('grdModelPorts;tbl;GroupHeader;' + fake.data.SocketType, wizard);
  const menu = header ? await ui.menuFor(header, () => ui.cmp('mnContextMenu'), options)
    : await ui.rowMenu(state.grid, port?.record ?? fake, options);
  const deleteCommand = () => {
    const explicit = ui.tid('mniDelete', menu);
    if (explicit && ['', 'Удалить'].includes(ui.text(explicit))) return explicit;
    return ui.one(ui.all('.x-menu-item', menu).filter(el => ui.text(el) === 'Удалить'), 'delete port menu item');
  };
  const names = p.direction === 'up' ? ['btnMoveUp', 'MoveUp', 'mniMoveUp'] : ['btnMoveDown', 'MoveDown', 'mniMoveDown'];
  const command = insert ? ui.tid(append ? 'mniAdd' : 'mniInsert', menu)
    : p.mode === 'delete_port' ? deleteCommand()
    : ui.one(names.map(name => ui.tid(name, menu)).filter(Boolean), 'port context command');
  if (p.mode === 'delete_port') ui.need(ui.text(command) !== 'Удалить все...', 'Unsafe port deletion command');
  if (!ui.usable(command)) {
    await ui.closeMenu(menu, options);
    return refuse('SUBMODEL_PORT_COMMAND_UNAVAILABLE');
  }
  const expected = structuredClone(before);
  const group = expected[p.port_direction];
  const menuOptions = {...options, menu};
  if (!insert) ui.click(command, menuOptions);
  if (insert) {
    const cmdCmp = ui.native(command);
    if (cmdCmp?.menu) {
      if (!ui.visible(cmdCmp.menu.el?.dom)) {
        if (typeof cmdCmp.expandMenu === 'function') {
          ui.need(ui.idle(menuOptions), 'Port menu blocked');
          ui.mutate(() => {
            command.dispatchEvent(new MouseEvent('mouseover', {bubbles: true}));
            cmdCmp.expandMenu(null, 0);
          });
        } else ui.click(command, menuOptions);
      }
      const submenu = await ui.poll(() => {
        const submenu = cmdCmp.menu.el?.dom;
        return ui.visible(submenu) && ui.idle({...options, menu: [menu, submenu]}) ? submenu : null;
      });
      const label = {table: 'Таблица', variables: 'Переменные', tree: 'Дерево данных'}[p.port_kind];
      const item = ui.one(ui.all('.x-menu-item', submenu).filter(el => ui.text(el) === label), 'port kind');
      ui.click(item, {...options, menu: [menu, submenu]});
    } else ui.click(command, menuOptions);
    await ui.poll(() => !ui.visible(menu) && ui.idle(options));
    const inserted = await ui.poll(() => {
      if (!ui.idle(options)) return null;
      const draft = read(opened);
      const candidates = draft && Object.values(draft.groups).flat().filter(row => !state.records.includes(row.record));
      return candidates?.length === 1 ? candidates[0] : null;
    });
    const readInserted = () => read(opened)?.groups[p.port_direction].find(row => row.record === inserted.record);
    ui.need(readInserted() && inserted.value.port_kind === p.port_kind
      && inserted.value.index === (append ? rows.length : index), 'Inserted port differs from request');
    const plugin = state.grid.findPlugin?.('rowediting');
    const rowEditor = () => ui.tid('grdModelPorts;roweditor', wizard);
    let {editor} = await ui.poll(() => {
      if (!ui.idle(options)) return null;
      const editor = rowEditor();
      if (editor) return {editor};
      return !plugin?.editing && (ui.usable(ui.tid('btnNext', wizard)) || ui.usable(ui.tid('btnDone', wizard)))
        ? {editor: null} : null;
    });
    if (!editor && (p.name !== undefined || p.display_name !== undefined)) {
      ui.need(typeof plugin?.startEdit === 'function' && ui.idle(options), 'Row editor unavailable');
      const nameColumn = state.grid.getColumnManager?.()?.getHeaderByDataIndex?.('Name');
      ui.mutate(() => plugin.startEdit(inserted.record, nameColumn ?? 0));
      editor = await ui.poll(() => ui.idle(options) && rowEditor());
    }
    const optional = inserted.value.optional_editable ? p.optional ?? false : undefined;
    if (editor) {
      if (p.name !== undefined) ui.setField(ui.cmp('colName_cbx', editor), p.name, options);
      if (p.display_name !== undefined) ui.setField(ui.cmp('colDisplayName_txt', editor), p.display_name, options);
      const checkbox = ui.cmp('colOptional_chb', editor);
      if (optional !== undefined && ui.usable(checkbox?.el?.dom)) ui.setField(checkbox, optional, options);
      const update = await ui.poll(() => {
        const button = ui.tid('roweditorbuttons;update', wizard);
        return ui.idle(options) && ui.usable(button) ? button : null;
      });
      ui.click(update, options);
      await ui.poll(() => !rowEditor() && !plugin?.editing && ui.idle(options));
    }
    let edited = await ui.poll(() => ui.idle(options) && readInserted());
    ui.need((!p.name || edited.value.name === p.name)
      && (p.display_name === undefined || edited.value.display_name === p.display_name), 'Edited port differs from request');
    if (optional !== undefined && edited.value.optional !== optional) {
      const view = state.grid.getView();
      const row = view.getNode(inserted.record);
      ui.need(row && view.getRecord(row) === inserted.record, 'Inserted port row unavailable');
      const cell = ui.one(ui.all('[data-tid]', row).filter(el => el.getAttribute('data-tid').includes('colOptional')),
        'optional checkbox');
      const target = cell?.querySelector('.x-grid-checkcolumn') ?? cell;
      ui.need(ui.idle(options) && ui.usable(target), 'Optional checkbox unavailable');
      const point = ui.hitPoint(target);
      const event = {button: 0, bubbles: true, cancelable: true, ...(point && {clientX: point.x, clientY: point.y})};
      ui.mutate(() => {
        target.dispatchEvent(new MouseEvent('mousedown', {...event, buttons: 1}));
        target.dispatchEvent(new MouseEvent('mouseup', {...event, buttons: 0}));
      });
      if (readInserted()?.value.optional !== optional) ui.click(target, options);
      edited = await ui.poll(() => {
        const current = ui.idle(options) && readInserted();
        return current?.value.optional === optional ? current : null;
      });
    }
    insertedIndex = inserted.value.index;
    group.splice(insertedIndex, 0, edited.value);
  } else if (p.mode === 'delete_port') group.splice(index, 1);
  else group.splice(to, 0, ...group.splice(index, 1));
  group.forEach((value, i) => { value.index = i; });
  const comparable = inventory => JSON.stringify(inventory);
  await ui.poll(() => {
    const draft = ui.idle(options) && read(opened);
    return draft && comparable(values(draft)) === comparable(expected);
  });
  const apply = p.action === 'apply';
  if (!apply) await ui.closeWizard(wizard);
  else {
    const ready = name => {
      const button = ui.tid(name, wizard);
      return ui.usable(button) ? button : null;
    };
    const first = await ui.poll(() => ui.idle(options) && (ready('btnNext') ?? ready('btnDone')));
    const advances = first === ui.tid('btnNext', wizard);
    ui.click(first, options);
    if (advances) {
      const done = await ui.poll(() => ui.idle(options) && ready('btnDone'));
      ui.click(done, options);
    }
    await ui.poll(() => ui.wizardClosed(wizard));
  }
  const reopened = await open();
  const after = await ui.poll(() => ui.idle({wizard: reopened.wizard}) && read(reopened));
  const result = values(after);
  const wanted = apply ? expected : before;
  if (apply && insert && !p.name) {
    // Studio may assign a unique technical name only when committing the row.
    const expectedGroup = wanted[p.port_direction];
    const inserted = expectedGroup[insertedIndex];
    if (!inserted.name) inserted.name = result[p.port_direction][insertedIndex]?.name;
  }
  await ui.closeWizard(reopened.wizard);
  ui.need(comparable(result) === comparable(wanted), 'Reopened port inventory differs');
  const afterLinks = links();
  const intended = apply ? beforeLinks.filter(edge => !removed.includes(edge)) : beforeLinks;
  const edgeStamp = list => list.map(edge => JSON.stringify(edge)).sort().join('\n');
  ui.need(edgeStamp(afterLinks) === edgeStamp(intended), 'External port links differ');
  if (!apply) await restoreChecked();
  return {...scope, ...result, boundary_paths: afterLinks, applied: apply};
}
