export async function tableManageSteps(rt, context) {
  const {state:{step,arg}, session, binding, root, views, getName, clear, ownedDialog} = context;
  if (!views) return null;
  const {model, workflow} = session;
  const panel = model.FPortList?.[binding.port]?.Panel;
  const viewDescs = model.FViewDescList ?? {};
  const isTable = desc => desc?.Vendor?.constructor?.name === 'BrowseViewVendor';
  const bg = globalThis.bg;
  const clip = bg?.viewers?.common?.ModelViewsClipboard;

  const incompatible = step === 'report_table_incompatible' || step === 'report_table_paste_result'
    ? rt.hitPoint(rt.inside(ownedDialog(/не\s*совместим/i), 'msgbox;tlb;ok'))
    : null;
  if (step === 'report_table_incompatible') return incompatible;
  if (incompatible) {
    const current = Object.keys(viewDescs).filter(id => viewDescs[id].PortPanel === panel);
    if (current.length === arg.existing.length && current.every(id => arg.existing.includes(id)))
      return {incompatible:true};
    return null;
  }
  if (!clear || model.FActiveViewGuid || !panel) return null;

  if (step === 'report_table_vendor') {
    const tid = root.getAttribute('data-tid');
    return rt.hitPoint(rt.inside(root, tid+';colVendors_Визуализаторы>Табличное_представление>Таблица;TreeText'));
  }
  if (step === 'report_table_create') {
    const selected = model.Items?.pnlVendors?.getSelectionModel()?.getSelection();
    const portRoot = panel.el?.dom;
    if (selected?.length !== 1 || selected[0].data?.text !== 'Таблица' || !selected[0].data?.vendor ||
        !root.contains(portRoot) ||
        portRoot.getAttribute('data-tid') !== root.getAttribute('data-tid')+';cntPorts;'+binding.port)
      return null;
    return rt.hitPoint(rt.one(rt.all('[data-tid]', portRoot).filter(el =>
      /;ViewerAddCard(?:-\d+)?$/.test(el.getAttribute('data-tid')))));
  }
  if (step === 'report_table_created') {
    const added = Object.keys(viewDescs).filter(id => viewDescs[id].PortPanel === panel && !arg.existing.includes(id));
    rt.need(added.length <= 1 && Object.keys(viewDescs).length === arg.total + added.length &&
      arg.existing.every(id => viewDescs[id]?.PortPanel === panel), 'Unexpected Table card inventory');
    if (!added.length) return null;
    const id = added[0];
    rt.need(isTable(viewDescs[id]), 'Unexpected visualizer vendor');
    const label = getName(id);
    return label ? {view_guid:id, name:label.textContent.trim(), kind:'Table'} : null;
  }
  if (step === 'report_table_clipboard_warm') {
    if (!clip || typeof bg?.selectAsyncValue !== 'function' || typeof bg?.objectId !== 'function') return true;
    // ClosePackage needs the ObjectId cached even when Cut's IsPastable() returns false.
    let timer;
    try {
      const flows = new Set([clip.WorkFlow, await clip.GetWorkflow?.(), workflow?.FWorkFlow ?? workflow].filter(Boolean));
      const reads = [...flows].map(flow => new Promise(resolve => {
        Promise.resolve(bg.selectAsyncValue(flow, value => [bg.objectId(value)], () => resolve())).catch(resolve);
      }));
      await Promise.race([
        Promise.allSettled(reads),
        new Promise(resolve => {
          timer = setTimeout(resolve, 1500);
        }),
      ]);
    } catch {
      // Cache warmup is best-effort; the clipboard result is checked separately.
    } finally {
      clearTimeout(timer);
    }
    return true;
  }

  const peekClipboard = () => {
    const buffer = clip?.GetBuffer?.();
    // In Studio 7.4.2 a readiness read consumes a Cut buffer.
    if (buffer?.Cut && typeof clip?.SetBuffer === 'function') clip.SetBuffer(buffer);
    return buffer;
  };
  if (step === 'report_table_paste_result') {
    const added = Object.keys(viewDescs).filter(id => viewDescs[id].PortPanel === panel && !arg.existing.includes(id));
    rt.need(added.length <= arg.count, 'Unexpected Table paste count');
    const samePortCut = arg.cut && !added.length && arg.guids.every(id => arg.existing.includes(id));
    const ids = samePortCut ? arg.guids : added;
    if (ids.length !== arg.count || !ids.every(id =>
      viewDescs[id]?.PortPanel === panel && isTable(viewDescs[id]) && getName(id))) return null;
    if (arg.cut && peekClipboard()?.Nodes?.length) return null;
    return {ids};
  }
  if (step !== 'report_table_clipboard_ready' && step !== 'report_table_clipboard_check') return null;
  const buffer = peekClipboard();
  const nodes = buffer?.Nodes;
  if (step === 'report_table_clipboard_ready') {
    if (!Array.isArray(nodes) || nodes.length !== arg.ids.length || Boolean(buffer.Cut) !== arg.cut) return null;
    const guids = new Set(await Promise.all(nodes.map(node => node?.get_Guid?.())));
    return arg.ids.every(id => guids.has(id) && viewDescs[id]?.PortPanel === panel && isTable(viewDescs[id]) && getName(id));
  }
  if (!Array.isArray(nodes) || !nodes.length) return {refusal:'TABLE_CLIPBOARD_EMPTY'};
  if (nodes.length > 40) return {refusal:'VISUALIZER_PREFLIGHT'};
  const wrongVendor = {refusal:'VISUALIZER_INCOMPATIBLE_OUTPUT'};
  if (!bg.IBGBrowseViewVendor) return wrongVendor;
  try {
    for (const node of nodes) {
      const vendor = await node?.get_Vendor?.();
      if (!await vendor?.QueryInterface?.(bg.IBGBrowseViewVendor)) return wrongVendor;
    }
  } catch {
    return wrongVendor;
  }
  const guids = await Promise.all(nodes.map(node => node?.get_Guid?.()));
  if (guids.some(id => typeof id !== 'string' || !id) || new Set(guids).size !== nodes.length)
    return {refusal:'VISUALIZER_PREFLIGHT'};
  return {count:nodes.length, cut:Boolean(buffer.Cut), guids};
}

export async function runTableManage(page, task, runtime, poll, evaluate, surface, tableSteps,
  tableReportSteps, cubeReportSteps, reportSurface, runReport, runCubeReport, runChartReport, receipt) {
  const q = task.parameters;
  const {document_id, workflow_id, node_id, output_port, action} = q;
  let changed = false, launched = false, returned = false, stage = 'scenario', view;
  const surfaceCode = {toString: () => `(rt,args) => (${surface})(rt,args,(runtime,context) =>
    context.state.step.startsWith('report_table_')
      ? (${tableSteps})(runtime,context)
      : (${tableReportSteps})(runtime,context,${cubeReportSteps},${reportSurface}))`};
  const read = (step, arg) => {
    stage = step;
    return evaluate(page, task, runtime, surfaceCode, {task, step, arg, view});
  };
  const wait = (step, arg, cleanup = false) => poll(page, task.deadline-(cleanup ? 0 : 5000),
    () => read(step, arg), {label:step});
  const mouse = (point, options) => page.mouse.click(point.x, point.y, {clickCount:point.clickCount ?? 1, ...options});
  const click = async (step, arg, options) => mouse(await wait(step, arg), options);
  const markEffect = () => { changed = true; };
  const mutate = async (step, arg) => {
    const point = await wait(step, arg);
    markEffect();
    await mouse(point);
  };
  const source = async (cleanup = false) => {
    await mouse(await wait('report_name', view, cleanup), {button:'right'});
    await mouse(await wait('source', view, cleanup));
    await wait('clean_views', undefined, cleanup);
  };
  const graph = async () => {
    if (!await read('graph')) {
      if (await read('report_hide_context_menu')) await wait('report_clean', undefined, true);
      else await read('report_hide_menus');
      if (await read('report_has_card')) await source(true);
      const crumb = await read('scenario_crumb');
      if (crumb) await mouse(crumb);
      else if (!await read('scenario_tree_return')) await mouse(await wait('scenario_crumb', undefined, true));
      await wait('graph', undefined, true);
    }
    returned = true;
  };
  const settle = (status, code = null, output = {}, clean = true) => receipt(task, {
    actionKey:task.actionKey, status, output, effectPossible:changed, cleanupComplete:clean, code,
    message:code ? code+' (stage='+stage+')' : null,
  });
  const refuse = async code => {
    if (launched && !returned) await graph();
    return settle(changed ? 'AMBIGUOUS' : 'NOT_APPLIED', code);
  };
  const openViews = async () => {
    const bound = await wait('bind_graph');
    if (bound.refusal) return bound;
    const selected = await wait('select_node');
    if (selected.hover) await page.mouse.move(selected.hover.x, selected.hover.y);
    const selection = selected.hover ? await wait('select_node') : selected;
    if (selection.point) await mouse(selection.point);
    const launch = await wait('launch');
    launched = true;
    returned = false;
    await mouse(launch);
    return wait('cards');
  };
  const boundListing = (prefix, rows) => {
    const shown = [];
    let budget = 1800;
    for (const row of rows.slice(0,40)) {
      budget -= JSON.stringify(row).length * 3;
      if (budget < 0) break;
      shown.push(row);
    }
    return {[prefix]:shown, [prefix+'_total']:rows.length, [prefix+'_truncated']:shown.length !== rows.length};
  };
  const rename = async () => {
    await click('button_point', 'btnRename');
    await wait('rename_field');
    await page.keyboard.press('Control+a');
    await page.keyboard.insertText(q.name);
    markEffect();
    await page.keyboard.press('Enter');
  };
  const select = async ids => {
    for (const [index,id] of ids.entries()) {
      if (index) await page.keyboard.down('Control');
      try { await click('card_name', id); }
      finally { if (index) await page.keyboard.up('Control'); }
    }
  };
  const ui = {read, wait, mouse, click, mutate, markEffect, boundListing, graph, openViews, source, rename,
    effect:() => changed, clearEffect:() => { changed = false; }};
  try {
    const entrySurface = async () => {
      if (await read('graph')) return 'graph';
      if (await read('owned_surface')) return 'owned_surface';
      return null;
    };
    const initial = await entrySurface() ?? await poll(page, Math.min(Date.now()+2000,task.deadline-5000),
      entrySurface, {label:'Table Manage entry surface'});
    if (initial === 'owned_surface') {
      launched = true;
      await graph();
    }
    const inventory = await openViews();
    if (inventory.refusal) return await refuse(inventory.refusal);
    const matches = inventory.cards.filter(row => row.kind === 'Browse');
    const existing = inventory.cards.map(row => row.view_guid);
    const ids = q.view_guids ?? (q.view_guid ? [q.view_guid] : matches.slice(0,1).map(row => row.view_guid));
    if (!['cards_list','card_create','card_paste','card_delete_all'].includes(action)) {
      if (!ids.length || ids.some(id => !matches.some(row => row.view_guid === id)))
        return await refuse('VISUALIZER_CARD_NOT_FOUND');
      if (!q.view_guid && !q.view_guids && matches.length > 1) return await refuse('VISUALIZER_CARD_REQUIRED');
      view = ids[0];
    }

    let details;
    if (action.startsWith('report_')) {
      details = await runReport(page, task, ui, view, runCubeReport, runChartReport);
      if (details.refusal) return await refuse(details.refusal);
    } else if (action === 'cards_list') {
      details = boundListing('cards', inventory.cards.map(row => ({...row, kind:row.kind === 'Browse' ? 'Table' : row.kind})));
    } else if (action === 'card_create') {
      if (output_port.startsWith('Output_DataTree-')) return await refuse('VISUALIZER_INCOMPATIBLE_OUTPUT');
      await click('report_table_vendor');
      await mutate('report_table_create');
      details = await wait('report_table_created', {existing, total:inventory.total});
      if (q.name !== undefined) {
        await select([details.view_guid]);
        await rename();
        await wait('card_renamed', {id:details.view_guid, name:q.name});
        details.name = q.name;
      }
    } else if (action === 'card_paste') {
      const clipboard = await wait('report_table_clipboard_check');
      if (clipboard.refusal) return await refuse(clipboard.refusal);
      await wait('report_table_clipboard_warm');
      const button = await wait('button_state','btnPaste');
      if (button.disabled) return await refuse('VISUALIZER_INCOMPATIBLE_OUTPUT');
      if (button.hasMenu) {
        await wait('paste_menu');
        await mutate('paste_port');
      } else {
        if (button.directPort !== q.target_output_port) return await refuse('VISUALIZER_INCOMPATIBLE_OUTPUT');
        await mutate('button_point','btnPaste');
      }
      const result = await wait('report_table_paste_result', {existing, ...clipboard});
      if (result.incompatible) {
        await click('report_table_incompatible');
        await wait('clean_views');
        changed = false;
        return await refuse('VISUALIZER_INCOMPATIBLE_OUTPUT');
      }
      details = {target_node_id:q.target_node_id, target_output_port:q.target_output_port, pasted_view_guids:result.ids};
    } else {
      const all = action === 'card_delete_all';
      const selected = all ? matches.map(row => row.view_guid) : ids;
      if (!selected.length) return await refuse('VISUALIZER_CARD_NOT_FOUND');
      const nativeDeleteAll = all && selected.length === inventory.total;
      if (!nativeDeleteAll) await select(selected);
      if (action === 'card_rename') {
        await rename();
        await wait('card_renamed',{id:view, name:q.name});
        details = {view_guid:view, name:q.name};
      } else if (action === 'card_clone') {
        await mutate('button_point','btnClone');
        const added = await wait('cloned', existing);
        const latest = await wait('cards');
        if (!latest.cards.some(row => row.view_guid === added && row.kind === 'Browse'))
          throw Error('Table clone unconfirmed');
        details = {view_guid:view, cloned_view_guid:added};
      } else if (action === 'card_copy' || action === 'card_cut') {
        const cut = action === 'card_cut';
        await mutate('button_point', cut ? 'btnCut' : 'btnCopy');
        await wait('report_table_clipboard_ready', {ids:selected, cut});
        await wait('report_table_clipboard_warm');
        details = {view_guids:selected};
      } else {
        await click('button_point', nativeDeleteAll ? 'btnDeleteAll' : 'btnDelete');
        await mutate('delete_yes');
        await wait('deleted', selected);
        details = all ? {deleted_total:selected.length} : {deleted_view_guids:selected};
      }
    }
    if (q.return_to_scenario) await graph();
    return settle('SUCCEEDED', null, {document_id,workflow_id,node_id,output_port,action,
      returned_to_scenario:returned, ...details});
  } catch {
    const failedStage = stage;
    let clean = !launched;
    if (launched) {
      try {
        await graph();
        clean = true;
      } catch {}
    }
    stage = failedStage;
    return changed || !clean ? settle('AMBIGUOUS',task.uncertain,{},clean) : settle('NOT_APPLIED','VISUALIZER_PREFLIGHT');
  }
}
