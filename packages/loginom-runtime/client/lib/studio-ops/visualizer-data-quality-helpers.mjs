export const QUALITY = {
  indicators: [
    'qvitQualityIndex', 'qvitNullCount', 'qvitHistogram', 'qvitBoxUnique', 'qvitExtrCount', 'qvitOutCount',
    'qvitEmptyCount', 'qvitSpaceCount', 'qvitSpaceEnding', 'qvitStrLen', 'qvitValuesRange', 'qvitNegativeCount',
    'qvitZeroCount', 'qvitInfinityCount', 'qvitBoxPlot', 'qvitUniqueCount', 'qvitMin', 'qvitMax', 'qvitMean',
    'qvitMedian', 'qvitModa', 'qvitMonotonique',
  ],
  thresholds: {
    std_outlier: 'fldStdOutValue', std_extreme: 'fldStdExtremalValue',
    iqr_outlier: 'fldQuartileOutValue', iqr_extreme: 'fldQuartileExtremalValue', max_nulls_percent: 'fldMaxNullsPercent',
  },
  dataset: ['method', 'columns', 'rows', 'full_columns', 'full_records', 'useful_columns', 'rpv'],
  tabs: {
    summary: ['btnOverview', 'grdOverviewFields'],
    discrete: ['btnDiscreteFields', 'grdDiscreteFields'],
    continuous: ['btnContinueFields', 'grdContinueFields'],
  },
  detailModes: {table: 'dtBrowse', form: 'dtForm', statistics: 'dtStatistics'},
  histogramModes: {
    all: 'qvhdtAll', frequent: 'qvhdtFrequent', rare: 'qvhdtRare', frequent_and_rare: 'qvhdtFrequentAndRare',
  },
};

export function planQualitySelection(q, records) {
  const exact = q.selected_fields && new Set(q.selected_fields);
  const added = new Set(q.select_fields), removed = new Set(q.deselect_fields);
  const known = new Set(records.map(({data}) => data.Name));
  if ([...(exact ?? []), ...added, ...removed].some(name => !known.has(name))) return null;
  return records.map(({data}) => [data.Name, exact ? exact.has(data.Name)
    : (added.has(data.Name) || q.select_all && !removed.has(data.Name))
      || !q.deselect_all && !removed.has(data.Name) && data.Selected === true]);
}

// The statistics arrays follow indicator order even when Studio renders shifted cells.
export function projectQualityData(kind, data, config) {
  const json = (value, depth = 0) => {
    if (value == null || typeof value === 'string' || typeof value === 'boolean') return value ?? null;
    if (typeof value === 'number') return Number.isFinite(value) ? value : String(value);
    if (value instanceof Date) return Number.isFinite(value.valueOf()) ? value.toISOString() : null;
    if (depth >= 4) return null;
    if (Array.isArray(value)) return value.map(value => json(value, depth + 1));
    if (Object.prototype.toString.call(value) !== '[object Object]') return null;
    return Object.fromEntries(Object.entries(value).map(([key, value]) => [key, json(value, depth + 1)]));
  };
  if (kind === 'detail') return Object.fromEntries(config.map(key => {
    const cell = data[key];
    const value = cell && typeof cell === 'object'
      && ('ValueText' in cell || 'IsNull' in cell || 'Style' in cell || 'HorizontalAlignment' in cell)
      ? (cell.IsNull ? null : cell.ValueText ?? null) : cell;
    return [key, json(value)];
  }));
  if (kind === 'histogram') {
    return {
      index: data.Index, mark: data.ValueType === 5 ? 'Пустое' : json(data.Mark),
      normal_weight: json(data.NormalWeight), count: json(data.RefCount),
      percentage: json(data.Percentage), weight: json(data.Weight), value_type: data.ValueType,
    };
  }
  const field = {
    index: data.Index, name: data.Name, label: data.DisplayName ?? data.Name, selected: data.Selected === true,
    data_type: data.DataType, data_kind: data.DataKind,
  };
  if (kind === 'summary') return {
    ...field, summary_problems: json(data.SummaryProblems), count_problems: json(data.CountProblems),
    problems_count: json(data.ProblemsCount), problems_list: json(data.ProblemsList),
  };
  const metrics = Object.fromEntries(config.indicators.map((id, i) => {
    const calculated = Boolean(data.Calculated & (1 << i));
    const not_available = Boolean(data.NotAvailable & (1 << i));
    return [id, {
      calculated, not_available,
      text: calculated && !not_available ? json(data[id] ?? data.StatisticStrings?.[i]) : null,
      value: calculated && !not_available ? json(data.StatisticValues?.[i]) : null,
    }];
  }));
  return {
    ...field, moda_type: data.ModaType ?? null, metrics,
    unique_box_values: json(data.UniqueBoxValues), box_plot_values: json(data.BoxPlotValues),
    preview_values: json(data.PreviewValues), preview_marks: json(data.PreviewMarks),
  };
}

export function drawQualitySnapshot({base, items, records, panelOpen, activeTab, plan, q, layout, quality, project}) {
  const ready = base.FReadyFlag === true;
  const calculating = base.FCalculating === true;
  const data = records(base.FDataSetQualityStore ?? items('grdDataSetQuality')?.getStore?.());
  const fields = records(items('grdOverviewFields')?.getStore?.());
  if (!data || !fields) return null;
  const byId = new Map(data.map(({data}) => [Number(data.ParamId), data.ProgressValue]));
  if (ready && !calculating && quality.dataset.some((_, id) => !byId.has(id))) return null;
  const dataset = Object.fromEntries(quality.dataset.map((key, id) => {
    const value = byId.get(id);
    const text = value?.Text ?? value;
    return [key, ['string', 'number'].includes(typeof text) ? String(text) : null];
  }));
  const out = {
    ready, calculating, active_tab: activeTab, units: items('btnPercentAbsolute')?.pressed ? 'absolute' : 'percent',
    dataset_panel_collapsed: Boolean(items('grdDataSetQuality')?.collapsed),
    detail_open: panelOpen('pnlPreview'), histogram_open: panelOpen('pnlHistogram'),
    dataset, fields: fields.slice(0, q.max_rows).map(row => project('summary', row.data, quality)),
    fields_total: fields.length, fields_truncated: fields.length > q.max_rows,
    warnings: layout && !ready ? ['column_visibility_requires_recalculation'] : [],
  };
  const tab = q.action === 'read' ? q.tab ?? activeTab : activeTab;
  if (ready && !calculating && tab !== 'summary') {
    const rows = records(items(quality.tabs[tab][1])?.getStore?.());
    if (!rows) return null;
    out.results = {
      tab, rows: rows.slice(q.row_offset, q.row_offset + q.max_rows).map(row => project('result', row.data, quality)),
      row_offset: q.row_offset, row_count: rows.length, rows_truncated: rows.length > 0
        && (q.row_offset > 0 || q.max_rows < rows.length),
    };
  }
  if (plan.selected && plan.selected.some(([name, value]) =>
    fields.find(row => row.data.Name === name)?.data.Selected !== value)) return null;
  return out;
}

export function trimQualityReceipt(out) {
  const choices = [
    [out, 'fields', 'fields_truncated'],
    ...[out.results, out.detail, out.histogram].filter(Boolean).map(window => [window, 'rows', 'rows_truncated']),
  ].filter(([scope, key]) => scope[key]?.length);
  choices.sort(([a, x], [b, y]) => JSON.stringify(b[y].at(-1)).length - JSON.stringify(a[x].at(-1)).length);
  const candidate = choices[0];
  if (!candidate) return false;
  const [scope, key, flag] = candidate;
  scope[key].pop();
  scope[flag] = true;
  return true;
}

export async function qualityCardSurface(rt, {task, step, arg, port, view}, operate) {
  const {need, requireSession, visible, inside, one, all, native, hitPoint, classifyOverlays} = rt;
  const refusal = code => ({refusal: code});
  let session;
  try { session = requireSession({allowNested: true}); }
  catch (error) {
    if (step === 'target') return refusal('VISUALIZER_SCENARIO_REQUIRED');
    throw error;
  }
  const {prepare, app, model, active, workflow, prefix} = session;
  const q = task.parameters;
  const tag = el => el?.getAttribute('data-tid') ?? '';
  const dom = cmp => cmp?.el?.dom;
  const graph = active === workflow && model instanceof app.ModelForm ? model.FDiagram?.FmxGraph : null;
  const graphRoot = graph?.container;
  const onGraph = visible(graphRoot) && tag(graphRoot) === prefix + ';ModelForm;cmpDiagram';
  const viewsRoot = dom(model?.FView);
  const viewsTid = prefix + ';ViewsForm';
  const inViews = model?.constructor?.name === 'ViewsForm' && visible(viewsRoot) && tag(viewsRoot) === viewsTid;
  const binding = prepare.qualityTarget;
  const matches = binding?.node.FGuid === q.node_id && binding?.outputTid.endsWith(';' + q.output_port);
  let ancestor = active;
  while (ancestor && ancestor !== workflow && ancestor.ParentNode !== workflow) ancestor = ancestor.ParentNode;
  const boundViews = inViews && matches && model.FModelNode === binding.node.data
    && ancestor?.FGuid === binding.node.FGuid && ancestor.FModelNode === binding.node.data;
  const panel = boundViews ? model.FPortList?.[binding.output.FGuid] : null;
  const portRoot = dom(panel?.Panel);
  const boundPanel = panel?.Type === 0 && portRoot && viewsRoot.contains(portRoot)
    && tag(portRoot) === viewsTid + ';cntPorts;' + binding.output.FGuid;
  const entries = Object.entries(boundPanel ? model.FViewDescList ?? {} : {});
  const cards = entries.filter(([, card]) =>
    card.PortPanel === panel.Panel && card.Vendor?.constructor?.name === 'QualityViewVendor');
  const current = model?.FActiveViewGuid;
  const card = cards.find(([id]) => id === (step === 'card' ? arg : current))?.[1];
  const base = card?.BaseView;
  const root = dom(base?.FView);
  const liveCard = base?.constructor?.name === 'QualityView' && visible(root)
    && viewsRoot.contains(root) && /;QualityView(?:-\d+)?$/.test(tag(root));
  // Studio leaves an empty placeholder mask in the overview until calculation.
  const isEmptyOverviewMask = mask => liveCard && base.FStatus === 4 && base.FReadyFlag === false
    && !base.FCalculating && mask.matches('.x-mask:not(.x-mask-msg)') && !rt.text(mask)
    && root.contains(mask) && (mask.closest('.grid-quality-overview.empty-mask')
      || tag(mask.parentElement).endsWith(';grdOverviewFields;grd-1'));
  const isUnmaskedContainer = mask => (mask === root || mask === viewsRoot)
    && mask.matches('.bg-mask-message:not(.x-mask):not(.x-mask-msg)')
    && !native(mask)?.isMasked?.();
  const overlays = options => {
    const overlay = classifyOverlays(options);
    const blockingMasks = overlay.blockingMasks.filter(mask => !isEmptyOverviewMask(mask) && !isUnmaskedContainer(mask));
    const hasBlockingOverlay = overlay.foreignDialogs.length > 0 || overlay.menus.length > 0
      || blockingMasks.length > 0;
    return {...overlay, blockingMasks, hasBlockingOverlay};
  };
  const clear = () => !overlays().hasBlockingOverlay;
  const quietRead = () => {
    if (q.action !== 'read' || !liveCard || !base.FCalculating) return false;
    const o = overlays();
    return !o.dialogs.length && !o.menus.length && o.blockingMasks.every(el => root.contains(el));
  };
  const portActive = async ({node, output, socket}) =>
    !node.FRunning && await node.data.Status === 4 && await output.data.Socket === socket && await socket?.Status === 3;

  if (step === 'stable_graph') return onGraph && clear();
  if (step === 'breadcrumb') {
    if (!inViews || !clear()) return null;
    const tid = task.workflowRef.navigation_path?.at(-1)?.tid;
    const el = tid ? one(rt.exact(tid)) : null;
    return native(el)?._node?.data?.node === workflow ? hitPoint(el) : null;
  }
  if (step === 'target') {
    if (!inViews && !onGraph) return refusal('VISUALIZER_SCENARIO_REQUIRED');
    if (!clear() && !quietRead()) return null;
    if (inViews) {
      if (!boundPanel || current && (!liveCard || q.view_guid && q.view_guid !== current)) return {returnToGraph: true};
      if (!await portActive(binding)) return refusal('VISUALIZER_INACTIVE');
      if (q.view_guid && !cards.some(([id]) => id === q.view_guid)) return refusal('VISUALIZER_CARD_NOT_FOUND');
      if (!q.view_guid && cards.length > 1) return refusal('VISUALIZER_CARD_REQUIRED');
      return {port: binding.output.FGuid, gallery: true, view: current ?? null};
    }
    const diagram = model.FDiagram;
    const node = one(diagram.FNodes.FCollection.filter(node => node.FGuid === q.node_id), 'Data Quality node');
    if (!node) return refusal('VISUALIZER_PREFLIGHT');
    const drawing = graph.view.getState(node.FCell)?.shape?.node;
    const tid = tag(drawing);
    if (!tid.startsWith(prefix + ';Graph;') || inside(graphRoot, tid) !== drawing) return refusal('VISUALIZER_PREFLIGHT');
    const outputTid = tid + ';' + q.output_port;
    const outputEl = inside(graphRoot, outputTid);
    const output = one(node.FPorts.flatMap(list => list.FCollection).filter(candidate =>
      candidate.FType === 1 && candidate.parent === node && candidate.FCell?.parent === node.FCell
      && (diagram.TestIdentifier?.GetId(candidate.FCell) === outputTid
        || outputEl && graph.view.getState(candidate.FCell)?.shape?.node === outputEl)), 'Data Quality output');
    if (!output) return refusal('VISUALIZER_PREFLIGHT');
    const next = {node, output, tid, outputTid, socket: await output.data.Socket};
    if (!await portActive(next)) return refusal('VISUALIZER_INACTIVE');
    need(requireSession().model === model && clear(), 'Data Quality source changed');
    prepare.qualityTarget = next;
    return {port: output.FGuid};
  }
  if (step === 'remember' || step === 'remember_calculation' || step === 'recover') {
    const proof = prepare.qualityProof;
    const recovering = step === 'recover';
    const beforeReturn = step === 'remember_calculation';
    const result = recovering ? proof?.result : arg;
    const sameCard = liveCard && current === result?.output?.view_guid;
    need(result && matches && binding.output.FGuid === result.output.port_guid
      && (result.output.returned_to_scenario && !beforeReturn ? onGraph : sameCard),
    'Data Quality evidence unavailable');
    if (!clear() && !quietRead()) {
      need(!recovering, 'Data Quality evidence unavailable');
      return null;
    }
    if (beforeReturn && (base.FReadyFlag !== true || base.FCalculating || !result.output.ready || result.output.calculating)) return null;
    if (recovering) {
      need(proof.id === task.operationId && proof.request === JSON.stringify(q), 'Data Quality receipt changed');
      if (proof.beforeReturn) {
        need(graph && model.FDiagram.FNodes.FCollection.includes(binding.node)
          && binding.node.FPorts.some(list => list.FCollection.includes(binding.output))
          && await portActive(binding) && requireSession().model === model && clear(), 'Data Quality source changed');
      }
      return result;
    }
    prepare.qualityProof = {id: task.operationId, request: JSON.stringify(q), result, beforeReturn};
    return true;
  }
  const {node, output, tid} = binding ?? {};
  need(matches && port === output?.FGuid && output.parent === node && output.FCell?.parent === node.FCell
    && node.FPorts.some(list => list.FCollection.includes(output)), 'Data Quality output changed');
  const isActive = await portActive(binding);
  if (requireSession({allowNested: true}).model !== model) return null;
  need(isActive, 'Data Quality output inactive');

  if (step === 'select_node' || step === 'launch') {
    if (!onGraph || !clear()) return null;
    const selected = graph.getSelectionCells();
    const isSelected = selected.length === 1 && selected[0] === node.FCell;
    const drawing = graph.view.getState(node.FCell)?.shape?.node;
    const pointFor = el => {
      const direct = hitPoint(el);
      if (direct || !visible(el)) return direct;
      const rect = el.getBoundingClientRect(), box = graphRoot.getBoundingClientRect();
      const x = rect.x + rect.width / 2, y = rect.y + rect.height / 2;
      if (!graphRoot.contains(document.elementFromPoint(x, y))) return null;
      const cell = graph.getCellAt?.(x - box.x + graphRoot.scrollLeft, y - box.y + graphRoot.scrollTop);
      const sameCell = el === drawing ? cell === node.FCell
        : cell?.parent === node.FCell && model.FDiagram.TestIdentifier?.GetId(cell) === tag(el);
      return sameCell ? {x, y} : null;
    };
    const launcher = pointFor(inside(graphRoot, tid + ';Visualizers'));
    if (step === 'launch') return isSelected ? launcher : null;
    if (isSelected && launcher) return {point: null};
    const point = pointFor(drawing);
    return point ? {point, hover: isSelected ? point : null} : null;
  }
  if (!boundPanel) return null;
  if (['inventory', 'vendor', 'add_card', 'new_card', 'card'].includes(step)) {
    if (!clear() || current) return null;
    if (step === 'inventory') return model.FCardsContextMenu && visible(dom(model.Items?.pnlVendors))
      ? {all: entries.map(([id]) => id), matches: cards.map(([id]) => id)} : null;
    if (step === 'vendor') return hitPoint(inside(viewsRoot,
      viewsTid + ';colVendors_Визуализаторы>Табличное_представление>Качество_данных;TreeText'));
    if (step === 'card') {
      const el = dom(card?.ViewerCard?.FView);
      return portRoot.contains(el) && /;ViewerCard(?:-\d+)?$/.test(tag(el)) ? hitPoint(el, {double: true}) : null;
    }
    need(arg.every(id => Object.hasOwn(model.FViewDescList, id)), 'Data Quality inventory changed');
    const added = entries.filter(([id]) => !arg.includes(id));
    if (step === 'new_card') {
      if (!added.length) return null;
      need(added.length === 1 && cards.some(([id]) => id === added[0][0]), 'Unexpected visualizer card');
      return added[0][0];
    }
    const selected = model.Items?.pnlVendors?.getSelectionModel().getSelection();
    if (added.length || selected?.length !== 1 || selected[0].data.text !== 'Качество данных'
      || !selected[0].data.vendor) return null;
    return hitPoint(one(all('[data-tid]', portRoot).filter(el => /;ViewerAddCard(?:-\d+)?$/.test(tag(el)))));
  }

  if (!liveCard || current !== view) return null;
  return operate({rt, task, step, arg, base, root, prepare, overlays});
}
