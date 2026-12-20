export async function statisticsSurface(rt, {task, step, arg, port, view}, operate, viewContext) {
  const {need, requireSession, visible, inside, one, all, native, hitPoint} = rt;
  const {prepare, app, model, active, workflow, prefix} = requireSession({allowNested: true});
  const q = task.parameters;
  const tid = el => el?.getAttribute('data-tid') ?? '';
  const dom = cmp => cmp?.el?.dom;
  const graph = active === workflow && model instanceof app.ModelForm ? model.FDiagram?.FmxGraph : null;
  const graphRoot = graph?.container;
  const onGraph = visible(graphRoot) && tid(graphRoot) === prefix + ';ModelForm;cmpDiagram';
  const form = dom(model?.FView);
  const formTid = prefix + ';ViewsForm';
  const binding = prepare.statisticsTarget;
  const inViews = model?.constructor?.name === 'ViewsForm' && visible(form) && tid(form) === formTid;
  let ancestor = active;
  while (ancestor && ancestor !== workflow && ancestor.ParentNode !== workflow) ancestor = ancestor.ParentNode;
  const matches = binding?.node.FGuid === q.node_id && binding?.outputTid.endsWith(';' + q.output_port);
  const boundForm = inViews && matches && model.FModelNode === binding.node.data
    && ancestor?.FGuid === binding.node.FGuid && ancestor.FModelNode === binding.node.data;
  const panel = boundForm ? model.FPortList?.[binding.output.FGuid] : null;
  const portRoot = dom(panel?.Panel);
  const boundPanel = panel?.Type === 0 && portRoot && form.contains(portRoot)
    && tid(portRoot) === formTid + ';cntPorts;' + binding.output.FGuid;
  const entries = Object.entries(boundPanel ? model.FViewDescList ?? {} : {});
  const cards = entries.filter(([, card]) =>
    card.PortPanel === panel.Panel && card.Vendor?.constructor?.name === 'StatViewVendor');
  const current = model?.FActiveViewGuid;
  const desc = cards.find(([id]) => id === (step === 'card' ? arg : current))?.[1];
  const base = desc?.BaseView;
  const root = dom(base?.FView);
  const live = base?.constructor?.name === 'StatView' && visible(root) && form.contains(root)
    && /^;StatView(?:-\d+)?$/.test(tid(root).slice(formTid.length)) && tid(root).startsWith(formTid + ';');
  const context = viewContext(rt, {task, step, arg, base, root, form});
  const {clear} = context;
  const activePort = async ({node, output, socket}) =>
    !node.FRunning && await node.data.Status === 4 && await output.data.Socket === socket && await socket?.Status === 3;
  const refusal = code => ({refusal: code});

  if (step === 'target') {
    if (!onGraph && !inViews) return refusal('VISUALIZER_SCENARIO_REQUIRED');
    if (!clear()) return null;
    if (inViews) {
      if (!boundPanel || current && (!live || q.view_guid && q.view_guid !== current)) {
        return refusal('STATISTICS_TARGET_CHANGED');
      }
      if (!await activePort(binding)) return refusal('VISUALIZER_INACTIVE');
      if (requireSession({allowNested: true}).model !== model || model.FActiveViewGuid !== current || !clear()) return null;
      if (current && !q.view_guid && cards.length > 1) return refusal('VISUALIZER_CARD_REQUIRED');
      return {port: binding.output.FGuid, gallery: true, view: current ?? null};
    }
    const diagram = model.FDiagram;
    const node = one(diagram.FNodes.FCollection.filter(node => node.FGuid === q.node_id), 'Statistics node');
    if (!node) return refusal('VISUALIZER_PREFLIGHT');
    const drawing = graph.view.getState(node.FCell)?.shape?.node;
    const nodeTid = tid(drawing);
    if (!nodeTid.startsWith(prefix + ';Graph;') || inside(graphRoot, nodeTid) !== drawing) {
      return refusal('VISUALIZER_PREFLIGHT');
    }
    const outputTid = nodeTid + ';' + q.output_port;
    const outputEl = inside(graphRoot, outputTid);
    const output = one(node.FPorts.flatMap(list => list.FCollection).filter(candidate =>
      candidate.FType === 1 && candidate.parent === node && candidate.FCell?.parent === node.FCell
      && (diagram.TestIdentifier?.GetId(candidate.FCell) === outputTid
        || outputEl && graph.view.getState(candidate.FCell)?.shape?.node === outputEl)), 'Statistics output');
    if (!output) return refusal('VISUALIZER_PREFLIGHT');
    const next = {node, output, nodeTid, outputTid, socket: await output.data.Socket};
    if (!await activePort(next)) return refusal('VISUALIZER_INACTIVE');
    need(requireSession().model === model && clear(), 'Statistics source changed');
    prepare.statisticsTarget = next;
    return {port: output.FGuid};
  }

  if (step === 'stable_graph') return onGraph && clear();
  if (step === 'breadcrumb') {
    if (!boundPanel || !clear()) return null;
    const breadcrumb = task.workflowRef.navigation_path?.at(-1)?.tid;
    const el = breadcrumb ? one(rt.exact(breadcrumb)) : null;
    return native(el)?._node?.data?.node === workflow ? hitPoint(el) : null;
  }
  if (step === 'remember' || step === 'recover') {
    const proof = prepare.statisticsProof;
    const result = step === 'remember' ? arg : proof?.result;
    if (!result || !matches || !clear() || binding.output.FGuid !== result.output.port_guid
      || !(result.output.returned_to_scenario ? onGraph : live && current === result.output.view_guid)) return null;
    if (step === 'recover') {
      need(proof.id === task.operationId && proof.request === JSON.stringify(q), 'Statistics receipt changed');
      return result;
    }
    prepare.statisticsProof = {id: task.operationId, request: JSON.stringify(q), result};
    return true;
  }

  const {node, output, nodeTid} = binding ?? {};
  need(matches && output.FGuid === port && output.parent === node && output.FCell?.parent === node.FCell
    && node.FPorts.some(list => list.FCollection.includes(output)), 'Statistics output changed');
  const isActive = await activePort(binding);
  if (requireSession({allowNested: true}).model !== model) return null;
  need(isActive, 'Statistics output inactive');
  if (step === 'select_node' || step === 'launch') {
    if (!onGraph || !clear() || !model.FDiagram.FNodes.FCollection.includes(node)) return null;
    const selected = graph.getSelectionCells();
    const isSelected = selected.length === 1 && selected[0] === node.FCell;
    const drawing = graph.view.getState(node.FCell)?.shape?.node;
    if (!drawing || inside(graphRoot, nodeTid) !== drawing) return null;
    const graphPoint = element => {
      const direct = hitPoint(element);
      if (direct || !visible(element)) return direct;
      const rect = element.getBoundingClientRect();
      const bounds = graphRoot.getBoundingClientRect();
      const x = rect.x + rect.width / 2, y = rect.y + rect.height / 2;
      const hit = document.elementFromPoint(x, y);
      if (!graphRoot.contains(hit) || hit?.closest?.('button,a,input,[role="button"],[role="menuitem"]')) return null;
      const cell = graph.getCellAt?.(x - bounds.x + graphRoot.scrollLeft, y - bounds.y + graphRoot.scrollTop);
      const owned = element === drawing ? cell === node.FCell
        : cell?.parent === node.FCell && model.FDiagram.TestIdentifier?.GetId(cell) === tid(element);
      return owned ? {x, y} : null;
    };
    const launcher = graphPoint(inside(graphRoot, nodeTid + ';Visualizers'));
    if (step === 'launch') return isSelected ? launcher : null;
    if (isSelected && launcher) return {point: null};
    const point = graphPoint(drawing);
    return point ? {point} : null;
  }

  if (!boundPanel) return null;
  if (['inventory', 'vendor', 'add_card', 'new_card', 'card'].includes(step)) {
    if (!clear() || current) return null;
    if (step === 'inventory') return model.FCardsContextMenu && visible(dom(model.Items?.pnlVendors))
      ? {all: entries.map(([id]) => id), matches: cards.map(([id]) => id)} : null;
    if (step === 'vendor') return hitPoint(inside(form,
      formTid + ';colVendors_Визуализаторы>Табличное_представление>Статистика;TreeText'));
    if (step === 'card') {
      const el = dom(desc?.ViewerCard?.FView);
      return portRoot.contains(el) && /;ViewerCard(?:-\d+)?$/.test(tid(el)) ? hitPoint(el, {double: true}) : null;
    }
    need(arg.every(id => Object.hasOwn(model.FViewDescList, id)), 'Statistics inventory changed');
    const added = entries.filter(([id]) => !arg.includes(id));
    if (step === 'new_card') {
      if (!added.length) return null;
      need(added.length === 1 && cards.some(([id]) => id === added[0][0]), 'Unexpected visualizer card');
      return added[0][0];
    }
    const selected = model.Items?.pnlVendors?.getSelectionModel().getSelection();
    if (added.length || selected?.length !== 1 || selected[0].data.text !== 'Статистика'
      || !selected[0].data.vendor) return null;
    return hitPoint(one(all('[data-tid]', portRoot).filter(el => /;ViewerAddCard(?:-\d+)?$/.test(tid(el)))));
  }

  if (!live || current !== view || model.FActiveViewGuid !== view
    || model.FViewDescList?.[view] !== desc || desc.BaseView !== base) return null;
  return operate({...context, prepare});
}

export function statisticsViewContext(rt, {task, step, arg, base, root, form}) {
  const {all, one, native, visible, hitPoint, classifyOverlays} = rt;
  const tid = el => el?.getAttribute('data-tid') ?? '';
  const dom = cmp => cmp?.el?.dom;
  const overlays = expectedModal => {
    const state = classifyOverlays({expectedModal});
    const masks = [...new Set([...state.blockingMasks, ...all('.bg-mask-slow')])].filter(mask => {
      if ((mask === form || mask === root) && mask.matches('.bg-mask-message:not(.x-mask):not(.x-mask-msg)')
        && native(mask)?.isMasked?.() === false) return false;
      return true;
    });
    return {...state, blockingMasks: masks,
      blocked: Boolean(state.foreignDialogs.length || state.menus.length || masks.length || state.errorDialogs.length)};
  };
  const clear = () => !overlays().blocked;
  const find = (scope, suffix) => one(all('[data-tid]', scope).filter(el => tid(el).endsWith(';' + suffix)), suffix);
  const component = id => {
    const own = base.Items?.[id];
    return visible(dom(own)) && root.contains(dom(own)) ? own : native(find(root, id));
  };
  const control = id => {
    const cmp = component(id);
    return cmp?.isDisabled?.() ? null : hitPoint(dom(cmp));
  };
  return {rt, task, q: task.parameters, step, arg, base, root, form, overlays, clear, find, component, control};
}
