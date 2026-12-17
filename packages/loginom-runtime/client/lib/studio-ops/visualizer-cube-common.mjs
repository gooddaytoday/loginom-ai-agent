import { STUDIO_ID_SCHEMA } from './shared-browser.mjs';

export const CUBE_IDENTITY_SCHEMA = {
  document_id: STUDIO_ID_SCHEMA,
  workflow_id: STUDIO_ID_SCHEMA,
  node_id: STUDIO_ID_SCHEMA,
  output_port: { type: 'string', pattern: '^Output_(?:Data|DataTree|Var)-[0-9]{1,2}$' },
};
export const CUBE_VIEW_GUID_SCHEMA = {
  type: 'string',
  pattern: '^[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}$',
};
export const CUBE_COMMON_REFUSALS = [
  'VISUALIZER_SCENARIO_REQUIRED', 'VISUALIZER_VARIABLE_PORT', 'VISUALIZER_TREE_PORT',
  'VISUALIZER_INACTIVE', 'VISUALIZER_CARD_NOT_FOUND', 'VISUALIZER_CARD_REQUIRED',
  'VISUALIZER_PREFLIGHT', 'CUBE_FIELD_UNAVAILABLE', 'CUBE_RESULT_UNCONFIRMED',
];

export function selectCubeCard(matches, { view_guid, create_if_missing }) {
  if (view_guid) return matches.includes(view_guid)
    ? { view: view_guid } : { refusal: 'VISUALIZER_CARD_NOT_FOUND' };
  if (matches.length > 1) return { refusal: 'VISUALIZER_CARD_REQUIRED' };
  if (matches.length === 0 && !create_if_missing) return { refusal: 'VISUALIZER_CARD_NOT_FOUND' };
  return { view: matches[0] ?? null };
}

export async function openCubeCard(target, request, { selectNode, click, wait, select = selectCubeCard }) {
  if (target.view) return { view: target.view, created: false };
  if (!target.gallery) {
    await selectNode();
    await click('launch');
  }
  const inventory = await wait('inventory');
  const selection = select(inventory.matches, request);
  if (selection.refusal) return selection;
  let view = selection.view;
  const created = !view;
  if (created) {
    await click('vendor');
    await click('add_card', inventory.all, true);
    view = await wait('new_card', inventory.all);
  }
  await click('card', view);
  return { view, created };
}

export function boundCubeReceipt(receipt, trim, budget) {
  const bytes = text => {
    let total = 0;
    for (const character of text) {
      const point = character.codePointAt(0);
      total += point <= 0x7f ? 1 : point <= 0x7ff ? 2 : point <= 0xffff ? 3 : 4;
    }
    return total;
  };
  const fits = () => {
    const json = JSON.stringify(receipt);
    return bytes(json) + bytes(JSON.stringify({ result: json })) <= budget - 1000;
  };
  while (!fits()) {
    if (!trim?.(receipt.output)) throw Error('Cube receipt exceeds the preview budget');
  }
  return receipt;
}

// Serialized with shared-browser. The binding is owned by the prepared workflow.
export async function createCubeSurface(rt, { task, step, arg, port, view }, useCube) {
  const { need, requireSession, visible, inside, one, all, native, hitPoint, classifyOverlays } = rt;
  const { prepare, app, model, active, workflow, prefix } = requireSession({ allowNested: true });
  const q = task.parameters;
  const tag = el => el?.getAttribute('data-tid');
  const dom = cmp => cmp?.el?.dom;
  const viewsTid = prefix + ';ViewsForm';
  const binding = prepare.cubeTarget;
  const diagram = active === workflow && model instanceof app.ModelForm ? model.FDiagram : null;
  const graph = diagram?.FmxGraph;
  const graphRoot = graph?.container;
  const onGraph = visible(graphRoot) && tag(graphRoot) === prefix + ';ModelForm;cmpDiagram';
  const root = dom(model?.FView);
  let nodeContext = active;
  while (nodeContext && nodeContext !== workflow && nodeContext.ParentNode !== workflow) {
    nodeContext = nodeContext.ParentNode;
  }
  const inViews = binding && model?.constructor?.name === 'ViewsForm' && visible(root) && tag(root) === viewsTid
    && model.FModelNode === binding.node.data && nodeContext?.ParentNode === workflow
    && nodeContext.FGuid === binding.node.FGuid && nodeContext.FModelNode === binding.node.data;
  const entries = Object.entries(inViews ? model.FViewDescList ?? {} : {});
  const panel = model?.FPortList?.[binding?.output.FGuid];
  const portRoot = dom(panel?.Panel);
  const portPanelBound = panel?.Type === 0 && root?.contains(portRoot)
    && tag(portRoot) === viewsTid + ';cntPorts;' + binding.output.FGuid;
  const cards = portPanelBound ? entries.filter(([, card]) =>
    card.PortPanel === panel.Panel && card.Vendor?.constructor?.name === 'CubeViewVendor') : [];
  const activePort = async ({ node, output, socket }) =>
    !node.FRunning && await node.data.Status === 4 && await output.data.Socket === socket && await socket?.Status === 3;
  const matches = () => binding?.node.FGuid === q.node_id && binding.outputTid.endsWith(';' + q.output_port);
  const selectedView = step === 'card' ? arg : view ?? model?.FActiveViewGuid;
  const card = cards.find(([id]) => id === selectedView)?.[1];
  const base = card?.BaseView;
  const cubeRoot = dom(base?.FView);
  const inCube = inViews && card === model.FViewDescList?.[model.FActiveViewGuid]
    && base?.constructor?.name === 'CubeView' && visible(cubeRoot)
    && root.contains(cubeRoot) && /;CubeView(?:-\d+)?$/.test(tag(cubeRoot));
  const clear = () => {
    const overlay = classifyOverlays();
    if (!overlay.hasBlockingOverlay && !overlay.foreignWidgets?.length) return true;
    return inCube && base.FCachedCubeView?.FSuspendUpdate === true
      && !overlay.dialogs.length && !overlay.menus.length && !overlay.errorDialogs.length
      && !overlay.foreignDialogs.length && !overlay.foreignWidgets?.length
      && overlay.blockingMasks.every(mask => {
        const parent = mask.parentElement;
        return mask.matches('.x-mask.x-border-box') && cubeRoot.contains(parent)
          && tag(parent)?.endsWith(';cmpPivotGrid')
          && parent.matches('.bg-viewers-cube-monochrome.x-item-disabled') && !rt.text(mask);
      });
  };

  if (step === 'stable_graph') return onGraph && clear();
  if (step === 'target') {
    if (!onGraph && (!inViews || !matches() || !portPanelBound)) return null;
    if (!clear()) return { busy: true };
    if (!onGraph) {
      if (!await activePort(binding)) return { refusal: 'VISUALIZER_INACTIVE' };
      if (q.view_guid && !cards.some(([id]) => q.view_guid === id)) return { refusal: 'VISUALIZER_CARD_NOT_FOUND' };
      if (!q.view_guid && cards.length > 1) return { refusal: 'VISUALIZER_CARD_REQUIRED' };
      const current = model.FActiveViewGuid;
      if (current && !cards.some(([id]) => id === current && (!q.view_guid || q.view_guid === id)))
        return { port: binding.output.FGuid, gallery: true, switchView: true };
      return { port: binding.output.FGuid, view: current ?? null, gallery: true };
    }
    const node = one(diagram.FNodes.FCollection.filter(node => node.FGuid === q.node_id), 'Cube node');
    const drawing = node && graph.view.getState(node.FCell)?.shape?.node;
    const tid = tag(drawing);
    if (!tid?.startsWith(prefix + ';Graph;') || inside(graphRoot, tid) !== drawing) return null;
    const outputTid = tid + ';' + q.output_port;
    const outputEl = inside(graphRoot, outputTid);
    const output = one(node.FPorts.flatMap(list => list.FCollection).filter(candidate =>
      candidate.FType === 1 && candidate.parent === node && candidate.FCell?.parent === node.FCell &&
      (diagram.TestIdentifier?.GetId(candidate.FCell) === outputTid ||
        outputEl && graph.view.getState(candidate.FCell)?.shape?.node === outputEl)), 'Cube output');
    if (!output) return null;
    if (q.output_port.startsWith('Output_Var-')) return { refusal: 'VISUALIZER_VARIABLE_PORT' };
    if (q.output_port.startsWith('Output_DataTree-')) return { refusal: 'VISUALIZER_TREE_PORT' };
    const next = { node, output, tid, outputTid, socket: await output.data.Socket };
    if (!await activePort(next)) return { refusal: 'VISUALIZER_INACTIVE' };
    need(requireSession().model === model && clear(), 'Cube source changed');
    prepare.cubeTarget = next;
    return { port: output.FGuid };
  }

  if (step === 'breadcrumb') {
    if (!inViews || !matches() || !clear()) return null;
    const tid = task.workflowRef.navigation_path?.at(-1)?.tid;
    const el = tid ? one(rt.exact(tid)) : null;
    return native(el)?._node?.data?.node === workflow ? hitPoint(el) : null;
  }

  if (step === 'remember') {
    const { result } = arg;
    if (!clear() || (result.output.returned_to_scenario ? !onGraph : !inCube)) return false;
    prepare.cubeProof = { operation: task.operationId, request: JSON.stringify(q), result };
    return true;
  }
  if (step === 'recover') {
    const proof = prepare.cubeProof;
    need(proof?.operation === task.operationId && proof.request === JSON.stringify(q) && clear() && matches(),
      'Cube proof unavailable');
    const { result } = proof;
    need(binding.output.FGuid === result.output.port_guid && (result.output.returned_to_scenario
      ? onGraph : inCube && result.output.view_guid === model.FActiveViewGuid), 'Cube surface changed');
    return result;
  }

  const { node, output, tid } = binding ?? {};
  need(matches() && port === output?.FGuid && output.parent === node && output.FCell?.parent === node.FCell
    && node.FPorts.some(list => list.FCollection.includes(output)), 'Cube output changed');
  const isActive = await activePort(binding);
  if (requireSession({ allowNested: true }).model !== model) return null;
  need(isActive, 'Cube output changed');
  if (step === 'select_node' || step === 'launch') {
    if (!onGraph || !clear()) return null;
    const selected = graph.getSelectionCells();
    const isSelected = selected.length === 1 && selected[0] === node.FCell;
    const drawing = graph.view.getState(node.FCell)?.shape?.node;
    const launcher = inside(graphRoot, tid + ';Visualizers');
    const point = el => {
      const direct = hitPoint(el);
      if (direct || !visible(el)) return direct;
      const rect = el.getBoundingClientRect(), box = graphRoot.getBoundingClientRect();
      const x = rect.x + rect.width / 2, y = rect.y + rect.height / 2;
      if (!graphRoot.contains(document.elementFromPoint(x, y))) return null;
      const cell = graph.getCellAt?.(x - box.x + graphRoot.scrollLeft, y - box.y + graphRoot.scrollTop);
      const matchesCell = el === drawing ? cell === node.FCell
        : cell?.parent === node.FCell && diagram.TestIdentifier?.GetId(cell) === tag(el);
      return matchesCell ? { x, y } : null;
    };
    if (step === 'launch') return isSelected ? point(launcher) : null;
    if (isSelected && point(launcher)) return { point: null };
    const select = point(drawing);
    return select ? { point: select, hover: isSelected ? select : null } : null;
  }

  if (!inViews || !portPanelBound) return null;
  if (['inventory', 'vendor', 'add_card', 'new_card', 'card'].includes(step)) {
    if (!clear() || model.FActiveViewGuid) return null;
    if (step === 'inventory') return model.FCardsContextMenu && visible(dom(model.Items?.pnlVendors))
      ? { all: entries.map(([id]) => id), matches: cards.map(([id]) => id) } : null;
    if (step === 'vendor') return hitPoint(inside(root,
      viewsTid + ';colVendors_Визуализаторы>Табличное_представление>Куб;TreeText'));
    if (step === 'card') {
      const el = dom(card?.ViewerCard?.FView);
      return portRoot.contains(el) && /;ViewerCard(?:-\d+)?$/.test(tag(el)) ? hitPoint(el, { double: true }) : null;
    }
    need(arg.every(id => Object.hasOwn(model.FViewDescList, id)), 'Cube card inventory changed');
    const added = entries.filter(([id]) => !arg.includes(id));
    if (step === 'new_card') {
      if (!added.length) return null;
      need(added.length === 1 && cards.some(([id]) => id === added[0][0]), 'Unexpected new visualizer');
      return added[0][0];
    }
    const selected = model.Items?.pnlVendors?.getSelectionModel().getSelection();
    if (added.length || selected?.length !== 1 || selected[0].data.text !== 'Куб' || !selected[0].data.vendor) return null;
    return hitPoint(one(all('[data-tid]', portRoot).filter(el => /;ViewerAddCard(?:-\d+)?$/.test(tag(el)))));
  }

  if (!inCube || view !== model.FActiveViewGuid || !useCube) return null;
  return useCube({ base, root: cubeRoot, clear, rt, task, step, arg });
}

export async function readCubeSummary(base) {
  const cache = base.FCachedCubeView;
  const studio_status = base.FStatus ?? null;
  if (studio_status !== 4 || !cache) return { ready: false, studio_status };
  const filter = cache.CaseFilter;
  const enabled = filter ? await filter.get_Enabled() : false;
  const record = async (item, theirFields) => item ? Object.fromEntries(await Promise.all(
    Object.entries(theirFields).map(async ([key, getter]) => [key, await item['get_' + getter]()]),
  )) : null;
  const identity = { name: 'Name', source_name: 'SourceName', label: 'DisplayName' };
  const fn = filter ? await filter.get_CubeFunction() : null;
  const cs = await fn?.get_CubeCase();
  const [dimension, fact, cube_function, values] = await Promise.all([
    filter ? filter.get_Dimension().then(dim => record(dim, identity)) : null,
    record(cs, { ...identity, custom: 'IsCustomCase' }),
    record(fn, { function_type: 'FunctionType', display_function_type: 'DisplayFunctionType' }),
    record(filter, { relation: 'FilterRelation', top_bottom_n: 'TopBottomN', part_of_total: 'PartOfTotal',
      value: 'Value', min: 'Min', max: 'Max' }),
  ]);
  const grid = base.FPivotGrid;
  const inGrid = fact && [grid?.FRowHeadersRaw, grid?.FColHeadersRaw].some(headers => headers?.some(parts =>
    parts.some(({ CaseNode }) => CaseNode?.CaseName === fact.name
      && CaseNode.DisplayFunctionType === cube_function.display_function_type)));
  let hidden_fact_filter = enabled ? null : false;
  if (inGrid) hidden_fact_filter = false;
  if (enabled && !inGrid && fn && fact) {
    const caseUsable = typeof cs.get_Usable === 'function' ? await cs.get_Usable() : true;
    const subs = await fn.get_SubFunctions();
    const length = await subs.get_Count();
    if (!Number.isSafeInteger(length) || length < 0) throw Error('Cube subfunctions unavailable');
    const usable = await Promise.all(Array.from({ length }, async (_, i) => (await subs.getItem(i)).get_Usable()));
    hidden_fact_filter = !caseUsable || !usable.some(value => value === true);
  }
  const case_filter = filter ? { enabled, dimension, fact, cube_function, ...values } : null;
  const warnings = hidden_fact_filter === null ? ['case_filter_visibility_unavailable'] : [];
  const { FShowRowsTotal: rows, FShowColsTotal: columns } = cache;
  return {
    ready: true, studio_status, case_filter, hidden_fact_filter, warnings,
    totals: rows ? columns ? 'all' : 'rows' : columns ? 'columns' : 'none',
    repeat_headers: cache.FRepeatHeaders,
    hide_single_fact: cache.FHideSingleCaseHeader,
    column_width_mode: cache.FColumnWidthMode === 0 ? 'equal_facts' : 'equal_columns',
    auto_calculate: !cache.FSuspendUpdate,
  };
}
