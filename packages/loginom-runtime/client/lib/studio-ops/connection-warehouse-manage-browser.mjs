export async function runWarehouseManage(page, task, runtime, poll, _evaluate, bind, receipt, guid, auth) {
  const {action, document_id, workflow_id, target_node_id, consumer_kind = 'auto', inspect_object} = task.parameters;
  const {connection_id} = task.parameters;
  const input = 'Input_Connection-0', live = 'Output_Connection-0';
  let handle, result, failure, cleanupComplete = false, effect = false;
  let palette = false, cleaning = false, promptFilled = false;
  const cleanupReserve = Math.min(8_000, Math.floor((task.deadline - Date.now()) / 4));
  const fail = code => { throw Error(code); };
  const read = (command, value) => handle.evaluate((dispatch, [command, value]) => dispatch(command, value), [command, value]);
  const wait = (command, value) => until(() => read(command, value));
  const until = (fn, limit = 8_000) =>
    poll(page, Math.min(task.deadline - (cleaning ? 0 : cleanupReserve), Date.now() + limit), fn);
  const activationResult = (ignorePrompt = false) => until(async () => {
    const state = await read('activationResult');
    return ignorePrompt && state === 'prompt' ? null : state;
  }, 65_000);
  async function click(command, value, options = {}, effectful = false) {
    const selector = await wait(command, value);
    const locator = page.locator(selector);
    const timeout = () => Math.max(1, Math.min(5_000, task.deadline - Date.now()));
    await locator.click({...options, trial: true, timeout: timeout()});
    if (Date.now() >= task.deadline || await read(command, value) !== selector) throw Error();
    if (effectful) effect = true;
    await locator.click({...options, timeout: timeout()});
  }
  async function closeWizard() {
    const where = await until(async () => await read('canvas') ? 'canvas' : await read('wizard') && 'wizard');
    if (where === 'canvas') return;
    if (await read('prompt')) {
      if (promptFilled) await read('fillPrompt', {password: ''});
      await click('promptButton', 'btnCancel');
    }
    if (!await read('closeConfirm')) await click('wizardButton', 'btnClose');
    const closed = await until(async () => await read('canvas') ? 'closed' : await read('closeConfirm') && 'confirm');
    if (closed === 'confirm') await click('closeConfirm');
    await wait('canvas');
  }
  async function openConsumer() {
    const {found} = await wait('onCanvasNode', target_node_id);
    if (!found) fail('WAREHOUSE_NOT_DW_CONSUMER');
    const point = await wait('setupPoint', target_node_id);
    await page.mouse.click(point.x, point.y, {button: 'right'});
    await click('setupMenu', target_node_id);
    const first = await wait('wizardStep');
    const kind = first === 'object' ? 'import' : first === 'tune' ? 'export' : null;
    if (!kind || consumer_kind !== 'auto' && consumer_kind !== kind) fail('WAREHOUSE_NOT_DW_CONSUMER');
    if (kind === 'export') {
      await click('wizardButton', 'btnNext');
      if (await until(async () => {
        const step = await read('wizardStep');
        return step !== 'tune' && step;
      }) !== 'object') fail('WAREHOUSE_NOT_DW_CONSUMER');
    }
    return kind;
  }
  async function consumer() {
    const kind = await openConsumer();
    if (inspect_object !== undefined && kind !== 'import') fail('WAREHOUSE_NOT_DW_CONSUMER');
    const initial = await wait('consumerState');
    const activating = action === 'activate_consumer';
    let state = initial, prompt_cancelled = false;
    if (activating && !state.activated) {
      if (state.connection_state === 'none' || !state.connect_enabled) fail('WAREHOUSE_CONSUMER_UNCONNECTED');
      await click('connect', undefined, {}, true);
      state = await activationResult();
      if (state === 'prompt') {
        prompt_cancelled = auth?.action === 'cancel';
        if (auth?.password) {
          promptFilled = true;
          if (!await read('fillPrompt', auth)) throw Error();
          await click('promptButton', 'btnApply');
        } else {
          await click('promptButton', 'btnCancel');
        }
        state = await activationResult(true);
        promptFilled = false;
        if (!auth?.password) {
          if (state.connection_state !== 'error' || !state.connect_enabled || state.activated) throw Error();
          const empty = await wait('objects');
          if (empty.processes.length || empty.dimensions.length || empty.loaded) throw Error();
          if (!auth) {
            effect = false;
            fail('WAREHOUSE_PASSWORD_PROMPT_REQUIRED');
          }
        }
      }
    }
    for (const group of [0, 1]) {
      if (await read('expandGroup', group)) await click('expandGroup', group);
    }
    const {processes, dimensions} = await wait('objects');
    let object_fields;
    if (inspect_object !== undefined && state.activated) {
      if (!await read('object', inspect_object)) fail('WAREHOUSE_OBJECT_NOT_FOUND');
      await click('object', inspect_object);
      await click('wizardButton', 'btnNext');
      object_fields = await wait('importFields');
      await click('wizardButton', 'btnPrev');
      await wait('consumerState');
    }
    const privateValues = [auth?.password, auth?.login].filter(Boolean);
    const scrub = rows => rows.map(({id, label, ...flags}) => ({
      id: privateValues.some(value => id?.includes(value)) ? null : id,
      label: privateValues.some(value => label?.includes(value)) ? null : label,
      ...flags,
    }));
    return {target_node_id, consumer_kind: kind, ...state, processes: scrub(processes), dimensions: scrub(dimensions),
      ...(activating ? {already_activated: initial.activated, prompt_cancelled} : {}),
      ...(object_fields ? {object_fields: {saved: scrub(object_fields.saved), source: scrub(object_fields.source)}} : {})};
  }
  const same = (left, right) => JSON.stringify(left) === JSON.stringify(right);

  async function restorePalette() {
    await wait('paletteRestore');
    palette = false;
  }

  async function replace(before) {
    await openConsumer();
    await closeWizard();
    if (!same(before, await wait('graph'))) throw Error();
    const incoming = before.edges.filter(edge => edge.target === target_node_id && edge.input === input);
    const [old] = incoming;
    const previous = before.references.find(ref => ref.node_id === old?.source);
    if (incoming.length > 1 || old && (!previous || previous.output_port !== old.output) ||
        !before.nodes.find(node => node.id === target_node_id)?.input) fail('WAREHOUSE_INVALID_INPUT');
    const base = {connection_id, target_node_id, old_reference_node_id: old?.source ?? null};
    if (previous?.connection_id === connection_id && !previous.orphaned)
      return {...base, new_reference_node_id: previous.node_id};

    palette = true;
    const {open} = await wait('paletteCapture');
    if (!open) await click('paletteToggle');
    await click('paletteRow', connection_id, {button: 'right'});
    await click('paletteMenu', connection_id, {}, true);
    await restorePalette();

    const added = await until(async () => {
      const current = await read('graph');
      const nodes = current?.nodes.filter(node => !before.nodes.some(entry => entry.id === node.id));
      if (!nodes?.length) return null;
      const reference = current.references.find(ref => ref.node_id === nodes[0].id);
      if (nodes.length !== 1 || !same(before.nodes, current.nodes.filter(node => node !== nodes[0]))
          || !same(before.edges, current.edges)) throw Error();
      return reference && !reference.orphaned && reference.connection_id === connection_id && {current, reference};
    });
    let current = added.current;
    const new_reference_node_id = added.reference.node_id;
    const move = () => ({source: new_reference_node_id, target: target_node_id, expected: current});
    await wait('linkPoints', move());
    if (old) {
      await wait('selectEdge', {id: old.id, expected: current});
      await click('removeEdge');
      await click('confirmEdge', 'yes', {}, true);
      const expected = current.edges.filter(edge => edge.id !== old.id);
      current = await until(async () => {
        const after = await read('graph');
        return after && same(after.nodes, current.nodes) && same(after.edges, expected) && after;
      });
    }
    const {from, to} = await wait('linkPoints', move());
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    try {
      let pointer = to;
      await page.mouse.move(pointer.x, pointer.y, {steps: 16});
      await until(async () => {
        const drop = await read('dropReady');
        if (!drop) return false;
        if (drop.incompatible) fail('WAREHOUSE_LINK_INCOMPATIBLE');
        const {targetCenter, ready} = drop;
        if (targetCenter.x === pointer.x && targetCenter.y === pointer.y) return ready;
        await page.mouse.move(targetCenter.x, targetCenter.y, {steps: 1});
        pointer = targetCenter;
        return false;
      });
    } catch (error) {
      await page.mouse.move(from.x, from.y).catch(() => {});
      throw error;
    } finally {
      await page.mouse.up();
    }
    await until(async () => {
      const after = await read('graph');
      if (!after || !same(after.nodes, current.nodes)) return null;
      const added = after.edges.filter(edge => !current.edges.some(prior => prior.id === edge.id));
      const [edge] = added;
      return added.length === 1 && edge.source === new_reference_node_id && edge.target === target_node_id
        && edge.output === live && edge.input === input
        && same(current.edges, after.edges.filter(item => item !== edge))
        && after.references.some(ref => ref.node_id === new_reference_node_id && ref.connection_id === connection_id && !ref.orphaned);
    });
    return {...base, new_reference_node_id};
  }

  try {
    handle = await page.evaluateHandle(`(${bind})(${JSON.stringify(task)},${runtime},${guid})`);
    if (action === 'inspect_references') {
      result = {references: (await wait('graph')).references};
    } else if (action === 'replace_reference') {
      result = await replace(await wait('graph'));
    } else {
      result = await consumer();
    }
  } catch (error) {
    failure = typeof error.message === 'string' && /^WAREHOUSE_[A-Z_]+$/.test(error.message)
      ? error.message : 'WAREHOUSE_MANAGE_UNCONFIRMED';
  } finally {
    if (auth) Object.assign(auth, {login: '', password: ''});
    if (handle) {
      cleaning = true;
      try {
        if (palette) {
          if (await read('ownPaletteMenu')) await page.keyboard.press('Escape');
          await restorePalette();
        }
        if (await read('ownSetupMenu')) await page.keyboard.press('Escape');
        if (await read('confirmEdge', 'no')) await click('confirmEdge', 'no');
        await closeWizard();
        cleanupComplete = true;
      } catch {
        failure = 'WAREHOUSE_MANAGE_UNCONFIRMED';
      }
      await handle.dispose().catch(() => {});
    }
  }
  const status = !cleanupComplete || failure && effect ? 'AMBIGUOUS' : failure ? 'NOT_APPLIED' : 'SUCCEEDED';
  return receipt(task, {actionKey: task.key, cleanupComplete, status, effectPossible: effect,
    output: status === 'SUCCEEDED' ? {action, document_id, workflow_id, ...result} : {},
    code: failure ?? (cleanupComplete ? null : 'WAREHOUSE_MANAGE_UNCONFIRMED')});
}

export function bindWarehouse(task, runtime, guid) {
  const ui = runtime(task);
  const writable = !task.parameters.action.startsWith('inspect_');
  const session = ui.requireSession({writable});
  const {workflow, pkg, model, prefix, app} = session;
  const module = workflow?.ParentNode, diagram = model?.FDiagram, graph = diagram?.FmxGraph;
  const connections = module?.FConnectionsNode;
  const icon = 'bg-vendor-icon-fbddwconnection';
  const live = 'Output_Connection-0', orphan = 'Output_Undefined-0', input = 'Input_Connection-0';
  const outputs = [live, orphan];
  ui.need(connections && module.FWorkflowNode === workflow && module.ParentNode === pkg
    && graph && diagram.FIsSubmodel !== true, 'Root scenario required');
  const canvas = graph.container, graphRoot = model.FView?.el?.dom;
  const wizardTid = prefix + ';WizrdMCF';
  const objectTid = wizardTid + ';DWObjectWizard';
  const treeTid = objectTid + ';trpObjectsTree';
  const importTid = wizardTid + ';DWImportWizard';
  let setupArmed = false, connectArmed = false, closeArmed = false;
  let palette, removal, drag;
  const exact = (tid, root) => ui.one(ui.exact(tid, root));
  const tid = el => el?.getAttribute('data-tid');
  const controls = root => ui.all('[data-tid]', root);
  const suffix = (root, ending) => controls(root).filter(el => tid(el).endsWith(ending));
  const onscreen = el => {
    const rect = el.getBoundingClientRect();
    return ui.visible(el) && rect.width > 0 && (rect.left ?? rect.x) > -1000;
  };
  const classifyOverlays = options => {
    const overlay = ui.classifyOverlays(options);
    const dialogs = overlay.dialogs.filter(onscreen);
    const foreignDialogs = dialogs.filter(dialog => dialog !== options?.expectedModal);
    return {...overlay, dialogs, foreignDialogs,
      hasBlockingOverlay: Boolean(foreignDialogs.length || overlay.menus.length || overlay.blockingMasks.length)};
  };
  const messagePrefix = /^msgbox(?:-\d+)?;/;
  const messageControl = (dialog, name) => ui.one(controls(dialog).filter(el =>
    messagePrefix.test(tid(el)) && tid(el).replace(messagePrefix, '') === name && onscreen(el)));
  const messageBody = dialog =>
    messageControl(dialog, 'cnt;cnt;cmp') ?? messageControl(dialog, 'cnt;cnt');
  const emptyTuneMask = (mask, tuneStep) =>
    tuneStep?.contains(mask) && mask.matches('.x-mask:not(.x-mask-msg)') && !ui.text(mask);
  const confirmDialog = (ownedWizard, prep, tuneStep = null) => {
    const {dialogs} = classifyOverlays({prep, ownedWizard});
    if (dialogs.length !== 1) return null;
    const [dialog] = dialogs;
    const overlay = classifyOverlays({prep, ownedWizard, expectedModal: dialog});
    return !overlay.foreignDialogs.length && !overlay.menus.length
      && overlay.blockingMasks.every(mask => (mask === graphRoot
        && mask.matches('.bg-mask-message:not(.x-mask):not(.x-mask-msg)')) || emptyTuneMask(mask, tuneStep)) ? dialog : null;
  };
  const shape = cell => cell && graph.view.getState(cell)?.shape?.node;
  const portName = port => {
    const drawing = shape(port?.FCell);
    return drawing && canvas.contains(drawing) ? tid(drawing)?.split(';').at(-1) : null;
  };
  const portsOf = node => (node?.FPorts ?? []).flatMap(group => group.FCollection ?? []);
  const idOf = async source => guid(source) ?? guid(await source?.Guid) ?? guid(await source?.FConnectionNode?.Guid);
  const stillOnCanvas = expectedModal => ui.requireSession({writable}).model === model
    && canvas === exact(prefix + ';ModelForm;cmpDiagram')
    && !classifyOverlays({ownedWizard: graphRoot, expectedModal}).hasBlockingOverlay
    && !graph.isMouseDown && !model.FCreateDraggedNodeStarted;
  async function readGraph(expectedModal) {
    const nativeNodes = diagram.FNodes?.FCollection, nativeLinks = diagram.FLinks?.FCollection;
    ui.need(Array.isArray(nativeNodes) && Array.isArray(nativeLinks), 'Graph unavailable');
    const nodes = [...nativeNodes], links = [...nativeLinks];
    const byId = new Map(nodes.map(node => [node.FGuid, node]));
    ui.need(byId.size === nodes.length, 'Ambiguous graph nodes');
    const edges = links.map(link => {
      const from = link.FSourcePort, to = link.FTargetPort, cell = link.FCell;
      const source = from?.parent?.FGuid, target = to?.parent?.FGuid;
      ui.need(typeof link.FGuid === 'string' && source && target
        && byId.get(source) === from?.parent && byId.get(target) === to?.parent && cell
        && cell.source === from.FCell && cell.target === to.FCell, 'Graph endpoints unavailable');
      const output = portName(from), inputPort = portName(to);
      if (inputPort === input && outputs.includes(output)) {
        const fromTid = tid(shape(from.FCell)), toTid = tid(shape(to.FCell)), edgeTid = tid(shape(cell));
        const marker = fromTid?.slice(0, fromTid.indexOf(';Graph;') + 7);
        const end = (term, name) => term?.slice(marker.length, -name.length - 1);
        ui.need(marker?.endsWith(';Graph;') && toTid?.startsWith(marker)
          && edgeTid === marker + [end(fromTid, output), output, end(toTid, input), input].join('|'),
        'Warehouse link drawing differs from its native endpoints');
      }
      return {id: link.FGuid, source, target, output, input: inputPort};
    });
    const references = await Promise.all(nodes.filter(n => n.FIconCls === icon).map(async node => {
      const ports = portsOf(node);
      const output_port = ports.length === 1 && portName(ports[0]);
      ui.need(outputs.includes(output_port), 'Warehouse reference output unavailable');
      const data = output_port === orphan ? node.data : await node.GetData?.() ?? node.data;
      const cached = await (data?.SourceNode ?? node.SourceNode);
      const component = output_port === live ? await data?.Component : null;
      const type = globalThis.bg?.IBGReferenceNodeComponent;
      const reference = component && type && await globalThis.safeCast?.(component, type);
      const engine = await reference?.Engine;
      const source = engine && 'ReferencedNode' in engine ? await engine.ReferencedNode : cached;
      const parent = await source?.ParentNode;
      const sourceId = await idOf(source);
      const inModule = !parent || parent === connections;
      const orphaned = output_port === orphan || !sourceId;
      const connection_id = inModule
        ? sourceId ?? await idOf(data?.SourceNodeId ?? node.FReferenceGuid) ?? await idOf(cached) : null;
      return {node_id: node.FGuid, canvas_label: null, connection_id, orphaned,
        card_active: !orphaned && await source?.Active === true, output_port,
        consumer_node_ids: [...new Set(edges.filter(edge => edge.source === node.FGuid
          && edge.input === input && edge.output === output_port).map(edge => edge.target))].sort()};
    }));
    if (!stillOnCanvas(expectedModal) || diagram.FNodes.FCollection !== nativeNodes || diagram.FLinks.FCollection !== nativeLinks
        || nodes.length !== nativeNodes.length || links.length !== nativeLinks.length
        || !nodes.every((node, i) => node === nativeNodes[i]) || !links.every((link, i) => link === nativeLinks[i])) return null;
    ui.need(new Set(edges.map(edge => edge.id)).size === edges.length, 'Ambiguous graph links');
    return {references: references.sort((a, b) => a.node_id.localeCompare(b.node_id)),
      edges: edges.sort((a, b) => a.id.localeCompare(b.id)),
      nodes: nodes.map(node => ({id: node.FGuid, type: node.FIconCls, locked: node.FLocked === true,
        position: node.FCell?.geometry && [node.FCell.geometry.x, node.FCell.geometry.y],
        input: portsOf(node).filter(port => portName(port) === input).length === 1,
      })).sort((a, b) => a.id.localeCompare(b.id))};
  }
  const selector = el => {
    if (!ui.visible(el) || el.disabled || ui.native(el)?.disabled ||
        el.closest('.x-item-disabled,.x-btn-disabled,.x-menu-item-disabled,[aria-disabled="true"]')) return null;
    if (el.id) return '[id=' + JSON.stringify(el.id) + ']:visible';
    return tid(el) && exact(tid(el)) === el ? '[data-tid=' + JSON.stringify(tid(el)) + ']:visible' : null;
  };
  const caption = (el, text) => ui.text(el) === text && selector(el);
  const target = id => ui.one(diagram.FNodes.FCollection.filter(node => node.FGuid === id));
  const metadataText = value => typeof value === 'string' && value.length > 0 && value.length <= 512
    && !/[\p{Cc}:/\\@=]|(?:[\w-]+\.)+[a-z]{2,}\b/iu.test(value) ? value : null;

  const form = prefix + ';ModelForm';
  const singleton = cell => {
    const cells = graph.getSelectionCells();
    return cells.length === 1 && cells[0] === cell;
  };
  const sameGraph = async (expected, modal) => JSON.stringify(await readGraph(modal)) === JSON.stringify(expected);
  const ownMenu = (overlay, name) => {
    const [menu] = overlay.menus;
    return overlay.menus.length === 1 && !overlay.dialogs.length && !overlay.blockingMasks.length
      ? ui.one(suffix(menu, ';' + name)) : null;
  };
  const cardFrom = async (tree, connectionId) => {
    const store = tree.getStore(), view = tree.getView(), root = store?.getRoot?.();
    if (!root || !view || store.isLoading?.()) return null;
    const group = ui.one((root.childNodes ?? []).filter(record =>
      [record.data?.text, record.data?.Title].includes('Текущий модуль')));
    if (!group) return null;
    if (group.isExpanded?.() === false) {
      if (!palette.expanded.includes(group)) palette.expanded.push(group);
      group.expand(false);
      return null;
    }
    const records = [];
    const collect = record => {
      records.push(record);
      for (const child of record.childNodes ?? []) collect(child);
    };
    for (const node of group.childNodes ?? []) collect(node);
    const matches = await Promise.all(records.map(async record => {
      const data = record.data;
      const source = data?.modelNode ?? data?.node ?? data?.Data;
      return await idOf(source) === connectionId ? {record, source} : null;
    }));
    const found = ui.one(matches.filter(Boolean));
    if (!found || tree.getStore()?.getRoot?.() !== root || !stillOnCanvas()) return null;
    const {record, source} = found;
    if (palette.record && palette.record !== record) return null;
    for (let parent = record.parentNode; parent && parent !== group; parent = parent.parentNode) {
      if (parent.isExpanded?.() !== false) continue;
      if (!palette.expanded.includes(parent)) palette.expanded.push(parent);
      parent.expand(false);
    }
    const row = view.getNode(record);
    if (!row || view.getRecord(row) !== record || !tree.el.dom.contains(row)) return null;
    const correctType = [record.data.IconCls, record.data.iconCls, await source?.IconCls].includes(icon)
      || row.matches('.' + icon) || ui.all('.' + icon, row).length !== 0;
    if (!correctType || !stillOnCanvas()) return null;
    palette.record = record;
    palette.row = row;
    return selector(ui.one(suffix(row, ';TreeText')));
  };

  return async (command, value) => {
    const current = ui.requireSession({writable, allowNested: true});
    if (current.active === workflow) {
      if (command === 'confirmEdge') {
        if (!removal?.armed || !singleton(removal.cell)) return null;
        const dialog = confirmDialog(graphRoot, current.prep);
        if (!dialog || ui.text(messageBody(dialog)) !== 'Удалить выделенную связь?'
            || value === 'yes' && !await sameGraph(removal.expected, dialog)) return null;
        return caption(messageControl(dialog, 'tlb;' + value), value === 'yes' ? 'Удалить' : 'Нет');
      }
      const overlay = classifyOverlays();
      if (command === 'dropReady') {
        const handler = graph.connectionHandler;
        if (!drag || !graph.isMouseDown || !handler?.first || handler.previous?.cell !== drag.from) return null;
        const compatible = diagram.FValidatedConnectionsCache?.FCache?.[drag.from.id]?.[drag.to.id];
        if (compatible === false) return {incompatible: true};
        if (overlay.hasBlockingOverlay) return null;
        // The mxGraph drag preview can cover the target port during hit testing.
        const drawing = shape(drag.to);
        if (!ui.visible(drawing)) return null;
        const {x, y, width, height} = drawing.getBoundingClientRect();
        if (!(width > 0 && height > 0)) return null;
        const targetCenter = {x: x + width / 2, y: y + height / 2};
        if (!(targetCenter.x >= 0 && targetCenter.x < innerWidth
          && targetCenter.y >= 0 && targetCenter.y < innerHeight)) return null;
        return {
          targetCenter,
          ready: compatible === true && handler.marker?.validState?.cell === drag.to && handler.error == null,
        };
      }
      if (command === 'ownPaletteMenu' || command === 'paletteMenu') {
        const item = palette?.record && ownMenu(overlay, 'mniAddConnectionReferenceNode');
        if (command === 'ownPaletteMenu') return Boolean(item);
        const selected = palette?.tree.getSelectionModel?.().getSelection?.();
        return item && selected?.length === 1 && selected[0] === palette.record ? selector(item) : null;
      }
      if (command === 'setupMenu' || command === 'ownSetupMenu') {
        const menu = model.FNodeContextMenu?.el?.dom;
        const cells = graph.getSelectionCells?.() ?? [];
        if (!setupArmed || overlay.menus.length !== 1 || overlay.menus[0] !== menu
            || overlay.dialogs.length || overlay.blockingMasks.length) return null;
        if (command === 'ownSetupMenu') return true;
        return cells.length === 1 && cells[0] === target(value)?.FCell
          ? selector(ui.one(suffix(menu, ';mniSetupNode'))) : null;
      }
      if (!stillOnCanvas() || exact(wizardTid)) return null;
      if (command === 'canvas') return true;
      if (command === 'graph') return readGraph();
      if (command === 'onCanvasNode') return {found: Boolean(target(value))};
      if (command === 'paletteCapture') {
        const {pnlConnections: tree, pnlConnectionsContainer: section, pnlVendorsAccordeon: accordion} = model.Items ?? {};
        if (!tree || !section) return null;
        const open = ui.visible(tree.el?.dom), accordionClosed = Boolean(accordion?.collapsed);
        palette = {tree, section, accordion, open, accordionClosed, expanded: []};
        if (accordionClosed) accordion.expand(false);
        return {open};
      }
      if (command === 'paletteToggle') {
        return selector(exact(form + ';pnlConnectionsContainer;p.h;expand-bottom', graphRoot)
          ?? exact(form + ';pnlConnectionsContainer;p.h;p.t', graphRoot));
      }
      if (command === 'paletteRow') return palette && ui.visible(palette.tree.el?.dom) && cardFrom(palette.tree, value);
      if (command === 'paletteRestore') {
        if (!palette) return true;
        for (const group of palette.expanded.toReversed()) {
          if (group.isExpanded()) group.collapse(false);
        }
        if (!palette.open && !palette.section.collapsed) palette.section.collapse(null, false);
        if (palette.accordionClosed && !palette.accordion.collapsed) palette.accordion.collapse(null, false);
        const restored = palette.open === ui.visible(palette.tree.el?.dom)
          && palette.expanded.every(group => !group.isExpanded());
        if (restored) palette = null;
        return restored;
      }
      if (command === 'linkPoints') {
        if (!await sameGraph(value.expected)) return null;
        const endpoint = (id, name) => ui.one(portsOf(target(id)).filter(port => portName(port) === name))?.FCell;
        const from = endpoint(value.source, live), to = endpoint(value.target, input);
        const fromPoint = ui.hitPoint(shape(from)), toPoint = ui.hitPoint(shape(to));
        if (!fromPoint || !toPoint) return null;
        drag = {from, to};
        return {from: fromPoint, to: toPoint};
      }
      if (command === 'selectEdge') {
        if (!await sameGraph(value.expected)) return null;
        const edge = diagram.FLinks.FCollection.find(link => link.FGuid === value.id);
        if (!edge || edge.FCell?.edge !== true) return null;
        graph.setSelectionCell(edge.FCell);
        removal = {cell: edge.FCell, expected: value.expected};
        return singleton(edge.FCell);
      }
      if (command === 'removeEdge') {
        if (!removal || !singleton(removal.cell) || !await sameGraph(removal.expected)) return null;
        removal.armed = true;
        return selector(exact(form + ';btnRemoveSelected', graphRoot));
      }
      if (command !== 'setupPoint') return null;
      const node = target(value), drawing = shape(node?.FCell);
      if (!drawing || !canvas.contains(drawing) || node.FRunning) return null;
      const rect = drawing.matches('rect') ? drawing : ui.one(ui.all('rect', drawing));
      if (!rect) return null;
      const bounds = rect.getBoundingClientRect();
      if (bounds.width <= 12 || bounds.height <= 12) return null;
      const point = {x: bounds.x + 6, y: bounds.y + bounds.height - 6};
      if (!rect.contains(document.elementFromPoint(point.x, point.y))) return null;
      setupArmed = true;
      return point;
    }

    if (setupArmed && current.active?.FGuid === task.parameters.target_node_id
        && current.active.ParentNode === workflow) return null;
    const owner = current.active?.ParentNode;
    ui.need(setupArmed && current.active instanceof app.WizardTreeNode && owner?.ParentNode === workflow
      && owner.FGuid === task.parameters.target_node_id && owner.FModelNode, 'Unowned warehouse wizard');
    const rendered = exact(wizardTid);
    if (!rendered && (current.model == null || current.model === model)) return null;
    ui.need(owner.FModelNode === current.model?.FModelNode, 'Unowned warehouse wizard');
    const wizard = current.model?.FView?.el?.dom;
    if (!wizard || rendered !== wizard) return null;
    if (command === 'wizard') return true;
    const tuneStep = exact(wizardTid + ';TuneDataSourceInputPortWizard', wizard);
    if (command === 'closeConfirm') {
      if (!closeArmed) return null;
      const dialog = confirmDialog(wizard, current.prep, tuneStep);
      if (!dialog || !ui.text(messageBody(dialog) ?? dialog).includes('Вы действительно хотите закрыть мастер настройки?')) return null;
      return caption(messageControl(dialog, 'tlb;yes'), 'Да');
    }

    const objectStep = exact(objectTid, wizard);
    const dialog = connectArmed && objectStep && exact('DBLoginPromptForm');
    const overlay = classifyOverlays({ownedWizard: wizard, expectedModal: dialog || null});
    const ownedPrompt = dialog && ui.native(dialog)?.$className === 'bg.app.view.DBLoginPromptForm'
      && overlay.dialogs.includes(dialog) && !overlay.foreignDialogs.length && !overlay.menus.length
      && overlay.blockingMasks.every(mask => mask === graphRoot);
    if (ownedPrompt) {
      if (command === 'prompt' || command === 'activationResult') return 'prompt';
      const promptControl = name => exact('DBLoginPromptForm;' + name, dialog);
      if (command === 'promptButton') {
        return caption(promptControl(value), value === 'btnApply' ? 'Подключиться' : 'Отмена');
      }
      if (command === 'fillPrompt') {
        const login = ui.native(promptControl('edtLogin')), password = ui.native(promptControl('edtPassword'));
        if (!password?.setValue || value.login !== undefined && !login?.setValue) return false;
        try {
          if (value.login !== undefined) login.setValue(value.login);
          password.setValue(value.password);
          return true;
        } finally {
          value.login = '';
          value.password = '';
        }
      }
      return null;
    }
    const tuneCommand = command === 'wizardStep'
      || command === 'wizardButton' && (value === 'btnNext' || value === 'btnClose');
    const tuneMaskOnly = tuneStep && tuneCommand && !overlay.foreignDialogs.length && !overlay.menus.length
      && overlay.blockingMasks.every(mask => emptyTuneMask(mask, tuneStep));
    if (dialog || overlay.hasBlockingOverlay && !tuneMaskOnly) return null;
    if (command === 'wizardButton') {
      const control = selector(exact(wizardTid + ';' + value, wizard));
      if (value === 'btnClose' && control) closeArmed = true;
      return control;
    }
    if (command === 'wizardStep') {
      if (objectStep) return 'object';
      if (tuneStep) return 'tune';
      return exact(wizardTid + ';btnClose', wizard) ? 'other' : null;
    }
    if (command === 'importFields') {
      const step = exact(importTid, wizard), grid = step && exact(importTid + ';grdFields;tbl', step);
      if (!grid) return null;
      const saved = controls(grid).filter(el => tid(el).includes(';colField_')).map(el => {
        const key = tid(el).split(';colField_').at(-1);
        const checkbox = ui.one(ui.all('[data-tid]', grid).filter(e => tid(e).endsWith(';colChecked_' + key)));
        const checked = checkbox?.getAttribute('aria-checked');
        return {id: metadataText(key), label: metadataText(ui.text(el)),
          checked: checkbox ? checked === 'true' || checkbox.matches('.x-grid-checkcolumn-checked')
            || ui.all('.x-grid-checkcolumn-checked', checkbox).length > 0 : null};
      });
      const source = suffix(step, ';TreeText').filter(el => tid(el).includes(';colMDNode_')).map(el => ({
        id: metadataText(tid(el).split(';colMDNode_').at(-1).slice(0, -';TreeText'.length)),
        label: metadataText(ui.text(el)),
      }));
      return {saved, source};
    }
    if (!objectStep
        || !['consumerState', 'activationResult', 'connect', 'expandGroup', 'object', 'objects'].includes(command)) return null;
    const connection = exact(objectTid + ';edtConnection', objectStep);
    const button = exact(objectTid + ';btnConnect', objectStep);
    const tree = exact(treeTid, objectStep);
    const raw = ui.native(connection)?.getValue?.();
    if (typeof raw !== 'string' || !button || !tree) return null;
    const rawState = raw.trim();
    const connection_state = !rawState || rawState === 'Нет подключения' ? 'none' : rawState === 'Ошибка' ? 'error' : 'configured';
    const connect = caption(button, 'Активировать');
    const texts = suffix(tree, ';TreeText');
    const groups = [0, 1].map(i => ui.one(texts.filter(el => tid(el).endsWith(';colTree_0>' + i + ';TreeText'))));
    const nativeTree = ui.native(tree);
    const treeView = nativeTree?.getView?.();
    const records = groups.map(el => {
      const row = el?.closest('[data-recordid]');
      return row && treeView?.getRecord?.(row);
    });
    const loaded = groups.every(Boolean) && nativeTree?.getStore?.()?.isLoading?.() !== true;
    const activated = ui.text(button) === 'Активировано' && !selector(button);
    const state = {connection_state, activated, connect_enabled: Boolean(connect)};
    if (command === 'consumerState') return (!activated || loaded) && state;
    if (command === 'activationResult') {
      return (activated && loaded || connection_state === 'error' && !activated && connect) ? state : null;
    }
    if (command === 'connect' && connect && connection_state !== 'none') {
      connectArmed = true;
      return connect;
    }
    if (command === 'expandGroup') {
      const row = groups[value]?.closest('[data-recordid]');
      if (!row || records[value]?.isExpanded?.() !== false) return null;
      return selector(ui.one(suffix(row, ';TreeExpander')));
    }
    const entries = group => texts.flatMap(el => {
      const match = new RegExp(';colTree_0>' + group + '>([^>]+);TreeText$').exec(tid(el));
      return match ? [{el, id: match[1]}] : [];
    });
    if (command === 'object' && loaded && activated) {
      return selector(ui.one([0, 1].flatMap(entries)
        .filter(({el, id}) => id === value || ui.text(el) === value).map(({el}) => el)));
    }
    if (command === 'objects') {
      if (activated && (!loaded || records.some((record, i) => record?.isExpanded?.() === false
          || record?.isLoading?.() === true || record?.childNodes && entries(i).length !== record.childNodes.length))) return null;
      const rows = group => entries(group).map(({el, id}) => ({id: metadataText(id), label: metadataText(ui.text(el))}));
      return {loaded: groups.some(Boolean), processes: rows(0), dimensions: rows(1)};
    }
    return null;
  };
}
