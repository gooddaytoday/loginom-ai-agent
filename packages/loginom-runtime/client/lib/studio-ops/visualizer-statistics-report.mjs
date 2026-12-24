export async function statisticsReportView(rt, ctx, operate, viewContext) {
  const {state: {task, step, arg, view}, session, binding, root, views, reports, reportView, clear} = ctx;
  const {model, active, controller, prepare, prefix, pkg} = session;
  const {need, hitPoint, all, one, visible} = rt;
  const tag = el => el?.getAttribute('data-tid') ?? '';
  const guid = async data => await (await data?.get_ViewNode?.())?.get_Guid?.();
  if (binding.id !== task.operationId || pkg.ReadOnly !== false) return null;
  let proof = prepare.statisticsReport;

  if (step === 'report_stat_view_source') {
    if (!views || !clear) return null;
    const desc = model.FViewDescList?.[view];
    const output = one(binding.node.FPorts.flatMap(list => list.FCollection).filter(port =>
      port.FGuid === binding.port && port.FType === 1 && port.parent === binding.node
      && port.FCell?.parent === binding.node.FCell), 'Statistics report port');
    const socket = await output?.data.Socket;
    if (!output || !socket || binding.node.FRunning || await binding.node.data.Status !== 4
      || await socket.Status !== 3) return {refusal: 'VISUALIZER_INACTIVE'};
    if (controller.FController !== model || model.FViewDescList?.[view] !== desc) return null;
    const linked = Object.values(model.FLinksList ?? {}).some(link => link?.ViewGuid === view);
    if (!linked || desc?.ViewerCard?.FId !== view || desc.PortPanel !== model.FPortList?.[binding.port]?.Panel
      || desc.Vendor?.constructor?.name !== 'StatViewVendor') return {refusal: 'STATISTICS_REPORT_SOURCE_CHANGED'};
    if (proof?.operation !== task.operationId) {
      proof = prepare.statisticsReport = {operation: task.operationId, port: binding.port};
    }
    need(proof.port === binding.port, 'Statistics report output changed');
    Object.assign(proof, {output, socket});
    return {linked: true};
  }

  if (proof?.operation !== task.operationId) return null;
  if (step === 'report_stat_view_card' || step === 'report_stat_view_enter') {
    if (!reports || !clear) return null;
    const id = binding.reportTarget?.id;
    const entry = one(Object.values(model.FReportCards ?? {}).filter(card => card.FId === id), 'Statistics placement');
    const data = entry?.FData;
    need(id != null && data && await guid(data) === view, 'Statistics placement source changed');
    if (controller.FController !== model || !Object.values(model.FReportCards ?? {}).includes(entry)
      || entry.FId !== id || entry.FData !== data) return null;
    need(!proof.data || proof.id === id && proof.data === data, 'Statistics placement changed');
    Object.assign(proof, {id, data});
    const card = entry.FView?.el?.dom;
    if (!root.contains(card) || !/;ReportAnalyticCard(?:-\d+)?$/.test(tag(card))) return null;
    if (step === 'report_stat_view_card') return hitPoint(card);
    const enter = one(all('[data-tid]', card).filter(el => tag(el).endsWith(';btnEnter')));
    return hitPoint(enter);
  }

  if (step.startsWith('report_stat_view_original_')) {
    if (!views) return null;
    const desc = model.FViewDescList?.[view];
    const panel = model.FPortList?.[binding.port];
    if (desc?.ViewerCard?.FId !== view || panel?.Type !== 0 || desc.PortPanel !== panel.Panel
      || desc.Vendor?.constructor?.name !== 'StatViewVendor') return null;
    if (step === 'report_stat_view_original_enter') {
      const card = desc.ViewerCard.FView?.el?.dom;
      return clear && !model.FActiveViewGuid && panel.Panel.el.dom.contains(card)
        && /;ViewerCard(?:-\d+)?$/.test(tag(card)) ? hitPoint(card, {double: true}) : null;
    }
    const base = desc.BaseView;
    const viewRoot = base?.FView?.el?.dom;
    if (model.FActiveViewGuid !== view || base?.constructor?.name !== 'StatView'
      || !visible(viewRoot) || !root.contains(viewRoot) || !tag(viewRoot).startsWith(tag(root) + ';')
      || !/^;StatView(?:-\d+)?$/.test(tag(viewRoot).slice(tag(root).length))) return null;
    return operate(viewContext(rt, {task, step: step.slice('report_stat_view_original_'.length),
      arg, base, root: viewRoot, form: root}));
  }

  if (!reportView) return null;
  const base = model.FViewer;
  const viewRoot = base?.FView?.el?.dom;
  if (base?.constructor?.name !== 'StatView' || !visible(viewRoot)
    || tag(viewRoot) !== prefix + ';ReportsView;StatView' || !root?.contains(viewRoot)) return null;
  const node = model.FViewNode;
  const samePlacement = () => controller.Node?.data?.node === active && controller.FController === model
    && proof.data && active.FReportView === proof.data && model.FReport === proof.data
    && model.FViewer === base && model.FViewNode === node && base.FModelViewNode === node
    && pkg.ReadOnly === false;
  need(samePlacement() && await node?.get_Guid?.() === view && await guid(proof.data) === view,
    'Active Statistics report changed');
  need(await proof.output.data.Socket === proof.socket && await proof.socket.Status === 3
    && !binding.node.FRunning && await binding.node.data.Status === 4
    && binding.node.FPorts.some(list => list.FCollection.includes(proof.output)) && samePlacement(),
    'Statistics report source is inactive or changed');
  if (base.FStatus !== 4) return null;
  const action = step.slice('report_stat_view_'.length);
  const viewState = viewContext(rt, {task, step: action, arg, base, root: viewRoot, form: root});
  if (action === 'write') return {writable: viewState.clear() && Boolean(viewState.control('btnShowTuneColumns'))};
  const state = operate(viewState);
  return action === 'snapshot' && state && !state.refusal ? {...state, report_id: proof.id} : state;
}

export async function runStatisticsReportView(page, task, ui, view, report, configure, poll) {
  const q = task.parameters;
  const {read, wait, mouse, click, graph, openViews, source, markEffect} = ui;
  const verifySource = () => wait('report_stat_view_source');
  const linked = await verifySource();
  if (linked.refusal) return linked;

  const viewWait = (step, arg) => wait('report_stat_view_' + step, arg);
  const viewClick = async (step, arg, effect = false) => {
    const point = await viewWait(step, arg);
    if (effect) markEffect();
    await mouse(point);
  };
  const snapshot = () => poll(page, task.deadline - 5000, async () => {
    const first = await viewWait('snapshot');
    if (first.refusal) return first;
    const second = await read('report_stat_view_snapshot');
    return JSON.stringify(first) === JSON.stringify(second) ? first : null;
  }, {label: 'stable Statistics report matrix'});
  const reportUi = {
    ...ui,
    async click(step, arg, options) {
      if (step !== 'report_enter') return click(step, arg, options);
      const point = await viewWait('card');
      await page.mouse.move(point.x, point.y);
      await viewClick('enter');
    },
    wait: (step, arg) => step === 'report_chart' ? snapshot() : wait(step, arg),
  };
  const openReport = action => report(page, {...task, parameters: {...q, action}}, reportUi, view);
  const initial = await openReport('report_open');
  if (initial.refusal || q.action === 'report_open') return initial;
  if (!(await viewWait('write')).writable) return {refusal: 'STATISTICS_REPORT_FIELDS_READ_ONLY'};
  const configured = await configure(q, viewWait, viewClick, mouse, page, ui.setDraftPending);
  if (configured.refusal) return configured;
  await viewWait('selection_applied', configured.expected);
  const applied = await snapshot();
  if (applied.refusal) return applied;

  const reopen = async action => {
    await graph();
    if ((await openViews()).refusal || (await verifySource()).refusal) {
      throw Error('Statistics report source unavailable');
    }
    const result = await openReport(action);
    if (result.refusal) throw Error('Statistics report placement unavailable');
    return result;
  };
  await reopen('report_show');
  await viewWait('card');
  await source();
  if ((await verifySource()).refusal) throw Error('Statistics report source changed');
  await viewClick('original_enter');
  ui.setDraftPending?.(true);
  await viewClick('original_control', 'btnShowTuneColumns');
  const original = await viewWait('original_selector_state');
  await viewClick('original_selector_button', 'btnCancel');
  await viewWait('original_snapshot');
  ui.setDraftPending?.(false);
  const actual = new Map(original.records.map(({key, visible}) => [key, visible]));
  if (actual.size !== configured.flags.length
    || configured.flags.some(([key, visible]) => actual.get(key) !== visible)) {
    throw Error('Statistics source field readback differs from the report');
  }

  if (!q.return_to_scenario) await reopen('report_open');
  return {...initial, ...applied, selection: configured.selection, source_fields_verified: true};
}
