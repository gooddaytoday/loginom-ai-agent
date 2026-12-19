// Uses the ViewsForm/graph binding and overlay checks of the card driver.
export async function cubeManageSteps(rt, context) {
  const {state, session, binding, root, views, clear, menuClear, menuItem, getName, ownedDialog} = context;
  if (!views) return null;
  const {step, view, arg} = state;
  const {model} = session;
  const peekClipboard = () => {
    const clip = globalThis.bg?.viewers?.common?.ModelViewsClipboard;
    const buf = clip?.GetBuffer?.();
    // Studio 7.4.2 consumes Cut buffers on GetBuffer, even during a readiness probe.
    if (buf?.Cut && typeof clip?.SetBuffer === 'function') clip.SetBuffer(buf);
    return {clip, buf};
  };
  if (step === 'report_paste_result') {
    const panel = model.FPortList?.[binding.port]?.Panel;
    if (!panel) return null;
    const byPort = Object.entries(model.FViewDescList ?? {})
      .filter(([, desc]) => desc.PortPanel === panel)
      .map(([id]) => id);
    if (rt.hitPoint(rt.inside(ownedDialog(/несовместим/i), 'msgbox;tlb;ok'))) {
      return byPort.length === arg.existing.length && byPort.every(id => arg.existing.includes(id))
        ? {incompatible: true} : null;
    }
    if (!clear || model.FActiveViewGuid) return null;
    const added = byPort.filter(id => !arg.existing.includes(id));
    if (added.length >= arg.expected && added.every(id => getName(id))) return {ids: added};
    if (arg.cut && arg.cutGuids.length === arg.expected
        && arg.cutGuids.every(id => arg.existing.includes(id) && byPort.includes(id) && getName(id))) {
      const {clip, buf} = peekClipboard();
      // IsPastable alone can be false while a Cut buffer is still populated.
      if (!clip?.IsPastable?.() && !buf?.Nodes?.length) return {ids: arg.cutGuids};
    }
    return null;
  }
  if (!menuClear) return null;
  if (step === 'report_clipboard_ready') {
    if (!clear || model.FActiveViewGuid) return null;
    const {buf} = peekClipboard();
    const panel = model.FPortList?.[binding.port]?.Panel;
    if (!Array.isArray(buf?.Nodes) || buf.Nodes.length !== arg.count || Boolean(buf.Cut) !== arg.cut) return null;
    const guids = new Set(await Promise.all(buf.Nodes.map(node => node?.get_Guid?.())));
    return panel && arg.ids.every(id => guids.has(id) && model.FViewDescList?.[id]?.PortPanel === panel && getName(id));
  }
  if (step === 'report_clipboard_cube_check') {
    if (!clear || model.FActiveViewGuid) return null;
    const bg = globalThis.bg;
    const {buf} = peekClipboard();
    const nodes = buf?.Nodes;
    // Studio 7.4.2 reports IsPastable() as false for Cut even when Paste is enabled.
    if (!Array.isArray(nodes) || !nodes.length) {
      return {refusal: 'CUBE_CLIPBOARD_EMPTY'};
    }
    const incompatible = {refusal: 'VISUALIZER_INCOMPATIBLE_OUTPUT'};
    if (!bg.IBGCubeViewVendor) return incompatible;
    try {
      for (const node of nodes) {
        const vendor = await node?.get_Vendor?.();
        if (!await vendor?.QueryInterface?.(bg.IBGCubeViewVendor)) return incompatible;
      }
      const guids = (await Promise.all(nodes.map(node => node?.get_Guid?.())))
        .filter(id => typeof id === 'string' && id.length > 0);
      return {count: nodes.length, cut: Boolean(buf.Cut), guids};
    } catch {
      return incompatible;
    }
  }
  const cube = model.FViewDescList?.[view]?.BaseView;
  const cubeRoot = cube?.FView?.el?.dom;
  if (model.FActiveViewGuid !== view || cube?.constructor?.name !== 'CubeView'
      || cube.FStatus !== 4 || !rt.visible(cubeRoot) || !root.contains(cubeRoot)) return null;
  const button = rt.one(rt.all('[data-tid]', cubeRoot).filter(el => el.getAttribute('data-tid')?.endsWith(';btnExport')));
  const cmp = rt.native(button);
  if (step === 'report_export_button') {
    const disabled = !cmp || cmp.disabled || cmp.isDisabled?.() || !rt.hitPoint(button);
    const grid = cube.FPivotGrid;
    const rows = cube.FPivotDataSource?.RowHeaderStore?.ItemsCount > 0;
    const cols = cube.FPivotDataSource?.ColHeaderStore?.ItemsCount > 0;
    // FStatus reaches 4 before the pivot grid has rendered the data used by export.
    if (!disabled && grid && (rows || cols)
        && (!Array.isArray(grid.FRowHeadersRaw) || !Array.isArray(grid.FColHeadersRaw)
          || (rows && !grid.FRowHeadersRaw.length) || (cols && !grid.FColHeadersRaw.length)
          || (rows && cols && !grid.FCellEls?.length))) return null;
    return {disabled, repeat_headers: Boolean(cube.FCachedCubeView?.FRepeatHeaders)};
  }
  if (step === 'report_export_menu') {
    if (!clear || !cmp || !rt.hitPoint(button)) return null;
    cmp.showMenu();
    return true;
  }
  if (step === 'report_export_close') {
    cmp?.hideMenu?.();
    return true;
  }
  const label = 'Экспорт в ' + arg.toUpperCase();
  const item = menuItem(cmp?.menu, label);
  if (item?.disabled || item?.isDisabled?.()) return null;
  return rt.hitPoint(item?.el?.dom ?? rt.one(rt.all('[data-tid]').filter(el =>
    el.getAttribute('data-tid').includes(';btnExport;CheckedMenu;') && rt.text(el) === label)));
}

export async function runCubeManage(page, task, runtime, poll, evaluate, surface, cubeSteps,
  reportSurface, cubeReportSteps, runChartReport, runReport, download, receipt,
  layout, matrix, normalizeHeaderId, bound, trimMatrix, wireBudget) {
  const boundListing = (prefix, rows) => {
    const visible = [];
    let budget = 1800;
    for (const row of rows.slice(0, 40)) {
      budget -= JSON.stringify(row).length * 3;
      if (budget < 0) break;
      visible.push(row);
    }
    return {[prefix]: visible, [prefix + '_total']: rows.length, [prefix + '_truncated']: visible.length !== rows.length};
  };
  const q=task.parameters;
  const {document_id,workflow_id,node_id,output_port,action}=q;
  let changed=false, launched=false, returned=false, stage='scenario', view;
  const surfaceCode = {toString: () => `(rt,args) => (${surface})(rt,args,(runtime,context) =>
    (context.state.step.startsWith('report_export_') || context.state.step.startsWith('report_clipboard_')
      || context.state.step === 'report_paste_result')
      ? (${cubeSteps})(runtime,context)
      : (${cubeReportSteps})(runtime,context,${reportSurface},${layout},(grid,options,totals)=>{
        const normalizeCubeHeaderId=${normalizeHeaderId};
        return (${matrix})(grid,options,totals);
      }))`};
  const read=(step,arg)=>{
    stage=step;
    const nativeStep = step === 'enter_view' ? 'enter_chart' : step.startsWith('export_') ? 'report_' + step : step;
    return evaluate(page,task,runtime,surfaceCode,{task,step:nativeStep,arg,view});
  };
  const pollStep=(step,probe,cleanup=false)=>poll(page,task.deadline-(cleanup?0:5000),probe,{label:step});
  const wait=(step,arg,cleanup)=>pollStep(step,()=>read(step,arg),cleanup);
  const mouse=(point,options)=>page.mouse.click(point.x,point.y,{clickCount:point.clickCount??1,...options});
  const markEffect=()=>{changed=true;};
  const click=async(step,arg,options)=>mouse(await wait(step,arg),options);
  const mutate=async(step,arg)=>{
    const point=await wait(step,arg);
    markEffect();
    await mouse(point);
  };
  const graph=async()=>{
    if (!await read('graph')) {
      if (await read('report_hide_context_menu')) await wait('report_clean',undefined,true);
      if (await read('report_has_card')) await ui.source(true);
      const visualizers=await read('views_crumb');
      if (visualizers) await mouse(visualizers);
      const crumb=await read('scenario_crumb');
      if (crumb) await mouse(crumb);
      else if (!await read('scenario_tree_return')) await mouse(await wait('scenario_crumb',undefined,true));
      await wait('graph',undefined,true);
    }
    returned=true;
  };
  const settle=(status,code=null,output={},clean=true,phase=null)=>receipt(task,{
    actionKey:task.actionKey,status,output,effectPossible:changed,cleanupComplete:clean,code,phase,
    message:code?code+' (stage='+stage+')':null,
  });
  const refuse=async code=>{
    if (launched && !returned) await graph();
    return settle(changed?'AMBIGUOUS':'NOT_APPLIED',code);
  };
  const openViews=async()=>{
    const bound=await wait('bind_graph');
    if (bound.refusal) return bound;
    const selected=await wait('select_node');
    if (selected.hover) await page.mouse.move(selected.hover.x,selected.hover.y);
    const selection=selected.hover?await wait('select_node'):selected;
    if (selection.point) await mouse(selection.point);
    const launch=await wait('launch');
    launched=true;
    returned=false;
    await mouse(launch);
    return wait('cards');
  };
  const ui={read,wait,pollStep,mouse,click,mutate,markEffect,boundListing,graph,openViews,
    effect:()=>changed,clearEffect:()=>{changed=false;},
    async source(cleanup=false) {
      await mouse(await wait('report_name',view,cleanup),{button:'right'});
      await mouse(await wait('source',view,cleanup));
      await wait('clean_views',undefined,cleanup);
    },
  };
  try {
    const entrySurface=async()=>{
      if (await read('graph')) return 'graph';
      if (await read('owned_surface')) return 'owned_surface';
      return null;
    };
    const initial=await entrySurface() ?? await poll(page,Math.min(Date.now()+2000,task.deadline-5000),
      entrySurface,{label:'Cube Manage entry surface'});
    if (initial==='owned_surface') {
      launched=true;
      await graph();
    }
    const inventory=await openViews();
    if (inventory.refusal) return await refuse(inventory.refusal);
    const matches=inventory.cards.filter(row=>row.kind==='Cube');
    const ids=q.view_guids??(q.view_guid?[q.view_guid]:matches.slice(0,1).map(row=>row.view_guid));
    if (!['cards_list','card_paste','card_delete_all'].includes(action)) {
      if (!ids.length || ids.some(id=>!matches.some(row=>row.view_guid===id)))
        return await refuse('VISUALIZER_CARD_NOT_FOUND');
      if (!q.view_guid && !q.view_guids && matches.length>1) return await refuse('VISUALIZER_CARD_REQUIRED');
      view=ids[0];
    }
    const rename=async()=>{
      await click('button_point','btnRename');
      await wait('rename_field');
      await page.keyboard.press('Control+a');
      await page.keyboard.insertText(q.name);
      markEffect();
      await page.keyboard.press('Enter');
    };
    ui.rename=rename;
    let details;
    if (action==='export') {
      details=await download(page,task,ui,view);
      if (details.refusal) return await refuse(details.refusal);
      details={view_guid:view,...details};
    } else if (action.startsWith('report_')) {
      details=await runReport(page,task,ui,view,runChartReport);
      if (details.refusal) {
        if (action!=='report_add' && !q.return_to_scenario) return settle('NOT_APPLIED',details.refusal);
        return await refuse(details.refusal);
      }
    } else if (action==='cards_list') {
      details=boundListing('cards',inventory.cards);
    } else if (action==='card_paste') {
      const button=await wait('button_state','btnPaste');
      if (button.disabled) return await refuse('CUBE_CLIPBOARD_EMPTY');
      const clipboard=await wait('report_clipboard_cube_check');
      if (clipboard.refusal) return await refuse(clipboard.refusal);
      if (button.hasMenu) {
        await read('paste_menu');
        await mutate('paste_port');
      } else {
        if (button.directPort!==q.target_output_port) return await refuse('VISUALIZER_INCOMPATIBLE_OUTPUT');
        await mutate('button_point','btnPaste');
      }
      const result = await wait('report_paste_result', {
        existing: inventory.cards.map(row => row.view_guid),
        expected: clipboard.count,
        cut: clipboard.cut,
        cutGuids: clipboard.guids,
      });
      if (result.incompatible) {
        await click('message_ok','incompatible');
        await wait('clean_views');
        changed=false;
        return await refuse('VISUALIZER_INCOMPATIBLE_OUTPUT');
      }
      const pasted = await wait('cards');
      if (result.ids.some(id => !pasted.cards.some(row => row.view_guid === id && row.kind === 'Cube')))
        throw Error('Cube paste unconfirmed');
      details={target_node_id:q.target_node_id,target_output_port:q.target_output_port,pasted_view_guids:result.ids};
    } else {
      const all=action==='card_delete_all';
      const selected=all?matches.map(row=>row.view_guid):ids;
      if (!selected.length) return await refuse('VISUALIZER_CARD_NOT_FOUND');
      // Delete All is safe when all the node's cards are Cubes on the requested port.
      const nativeDeleteAll=all && selected.length===inventory.total;
      if (!nativeDeleteAll) {
        for (const [index,id] of selected.entries()) {
          if (index) await page.keyboard.down('Control');
          try { await click('card_name',id); }
          finally { if (index) await page.keyboard.up('Control'); }
        }
      }
      if (action==='card_rename') {
        await rename();
        await wait('card_renamed',{id:view,name:q.name});
        details={view_guid:view,name:q.name};
      } else if (action==='card_clone') {
        await mutate('button_point','btnClone');
        const added=await wait('cloned',inventory.cards.map(row=>row.view_guid));
        const latest=await wait('cards');
        if (!latest.cards.some(row=>row.view_guid===added && row.kind==='Cube')) throw Error('Cube clone unconfirmed');
        details={view_guid:view,cloned_view_guid:added};
      } else if (action==='card_copy' || action==='card_cut') {
        await mutate('button_point',action==='card_copy'?'btnCopy':'btnCut');
        await wait('report_clipboard_ready', {
          ids: selected,
          count: selected.length,
          cut: action === 'card_cut',
        });
        details={view_guids:selected};
      } else {
        await click('button_point',nativeDeleteAll?'btnDeleteAll':'btnDelete');
        await mutate('delete_yes');
        await wait('deleted',selected);
        details=all?{deleted_total:selected.length}:{deleted_view_guids:selected};
      }
    }
    if (q.return_to_scenario) await graph();
    const success=settle('SUCCEEDED',null,{document_id,workflow_id,node_id,output_port,action,
      returned_to_scenario:returned,...details},true,action==='export'?'downloaded':null);
    return action==='report_open'?bound(success,trimMatrix,wireBudget):success;
  } catch {
    const failedStage=stage;
    const exportFailed=action==='export' && (failedStage==='enter_view' || failedStage.startsWith('export_'));
    let clean=!launched;
    if (launched) {
      try {
        if (exportFailed) await read('export_close');
        await graph();
        clean=true;
      } catch {}
    }
    stage=failedStage;
    if (exportFailed && clean) {
      changed=false;
      return settle('NOT_APPLIED','CUBE_EXPORT_FAILED');
    }
    return changed || !clean?settle('AMBIGUOUS',task.uncertain,{},clean):
      settle('NOT_APPLIED','VISUALIZER_PREFLIGHT');
  }
}
