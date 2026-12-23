import {
  STUDIO_ID_SCHEMA, STUDIO_GUID_SCHEMA, studioObjectSchema, prepareStudioScenario,
  makeStudioReceipt, makeStudioBrowserCode, makeStudioVerifyCode,
} from './shared-browser.mjs';
import {USER_PREVIEW_WIRE_BUDGET, previewWireSize} from '../user-preview-budget.mjs';
import {boundCubeReceipt} from './visualizer-cube-common.mjs';
import {chartManageSurface} from './visualizer-chart-manage-browser.mjs';
import {reportSurface} from './visualizer-chart-reports.mjs';
import {mlViewsSurface} from './visualizer-ml-manage-browser.mjs';

export const mlVendors = {
  duplicates: ['duplicatesview', 'DuplicatesView', 'Дубликаты и противоречия'],
  cluster_profiles: ['clusterprofilesview', 'ClusterProfilesView', 'Профили кластеров'],
  coarse_classes: ['coarseclassesview', 'CoarseClassesView', 'Конечные классы'],
  lin_regression_report: ['linregressreportview', 'LinRegressReportView', 'Отчет по регрессии'],
  log_regression_report: ['logregressreportview', 'LogRegressReportView', 'Отчет по регрессии'],
  binary_classification: ['rocview', 'ROCView', 'Качество бинарной классификации'],
};
const identity = {document_id: STUDIO_ID_SCHEMA, workflow_id: STUDIO_ID_SCHEMA, node_id: STUDIO_ID_SCHEMA};
export const mlBool = {type:'boolean'};
export const mlText = {type:'string', minLength:1, maxLength:256, pattern:'\\S'};
export const mlInt = (minimum, maximum) => ({type:'integer', minimum, maximum});
export const mlEnum = (...values) => ({enum:values});
export const mlList = (items, maxItems) => ({type:'array', items, maxItems});

export function mlOperation({key, tool, description, actions, fields = {}, defaults, validate, driver, surface,
  helpers = [], kind, exportHooks = {}}) {
  const uncertain = 'ML_VISUALIZER_UNCONFIRMED';
  const actionFields = Object.assign({}, ...Object.values(actions));
  const output = studioObjectSchema({
    ...identity, action:mlEnum(...Object.keys(actions)), returned_to_scenario:mlBool,
    package_saved:{const:false}, save:{const:0}, save_as:{const:0}, wizard:{const:0},
    data:{type:'object', additionalProperties:true},
  });
  const browserSurface = `(rt,state)=>(${mlViewsSurface})(rt,state,${chartManageSurface},${reportSurface},
    ${JSON.stringify(mlVendors)},${surface ?? null},${mlControls},${mlWindow})`;
  const args = [browserSurface, driver, makeStudioReceipt, boundCubeReceipt, USER_PREVIEW_WIRE_BUDGET, ...helpers];
  return {
    tool:{
      name:tool, description,
      inputSchema:studioObjectSchema({
        operation_id:STUDIO_ID_SCHEMA, ...identity, action:mlEnum(...Object.keys(actions)),
        return_to_scenario:mlBool, view_guid:STUDIO_GUID_SCHEMA, ...fields, ...actionFields,
      }, ['operation_id', ...Object.keys(identity), 'action']),
      annotations:{readOnlyHint:false, destructiveHint:!kind, idempotentHint:false, openWorldHint:false},
    },
    action:{action_key:key, revision:'1', capability:key, timeout_ms:90_000, output_schema:output},
    enabled:({userProfile})=>Boolean(userProfile),
    connectionGuard:'in-receipt',
    uncertainCode:uncertain,
    inspectInstruction:'Inspect the original operation and Studio visualizer state before retrying.',
    prepare(request, context) {
      const q = {return_to_scenario:true, ...defaults?.(request), ...request};
      const allowed = actions[q.action];
      if (!allowed || Object.keys(request).some(field => Object.hasOwn(actionFields,field) && !Object.hasOwn(allowed,field)))
        throw Error('ML_VISUALIZER_INVALID_ACTION_OPTIONS');
      validate?.(q);
      return prepareStudioScenario(q, context, {extraTask:{key, kind:kind ?? null, uncertain}});
    },
    validateReceipt({parameters:q}, receipt, phase = 'verified') {
      if (receipt.status !== 'SUCCEEDED') return;
      const out = receipt.output;
      if (receipt.phase !== phase || !receipt.cleanup_complete
        || Object.keys(identity).some(k => out[k] !== q[k]) || out.action !== q.action
        || out.returned_to_scenario !== q.return_to_scenario || out.package_saved !== false
        || out.save !== 0 || out.save_as !== 0 || out.wizard !== 0
        || kind && (q.view_guid && q.view_guid !== out.data.view_guid
          || out.data.created && (!q.create_if_missing || q.view_guid))
        || previewWireSize(receipt) + Buffer.byteLength(JSON.stringify(receipt)) > USER_PREVIEW_WIRE_BUDGET - 1000)
        throw Error(uncertain);
    },
    browserCode:task=>makeStudioBrowserCode(runMl,task,...args),
    verifyCode:task=>makeStudioVerifyCode(runMl,task,...args),
    ...exportHooks,
  };
}

async function runMl(page, task, runtime, poll, evaluate, browserSurface, driver, receipt, bound, budget, ...helpers) {
  const q = task.parameters;
  let changed = false, launched = false, returned = false, view, stage;
  const surface = {toString:()=>browserSurface};
  const observe = (step,arg) => evaluate(page,task,runtime,surface,{task,step,arg,view});
  const read = (step,arg) => {
    stage = step;
    return observe(step,arg);
  };
  const waitFor = (step,probe,cleanup = false) => {
    stage = step;
    return poll(page,task.deadline - (cleanup ? 0 : 5000),()=>probe(observe),{label:step});
  };
  const wait = (step,arg,cleanup = false) => waitFor(step,()=>observe(step,arg),cleanup);
  const mouse = (point,options) => page.mouse.click(point.x,point.y,{clickCount:point.clickCount ?? 1,...options});
  const click = async (step,arg,options) => mouse(await wait(step,arg),options);
  const markEffect = () => { changed = true; };
  const mutate = async (step,arg) => {
    const point = await wait(step,arg);
    markEffect();
    await mouse(point);
  };
  const cleanup = async failed=>{
    for (let count=0; count<6; count++) {
      const next = await read('ml_cancel_dialog',{failed});
      if (!next) return;
      if (next.point) await mouse(next.point);
      await wait('ml_cleanup_settled',undefined,true);
    }
    throw Error('ML visualizer cleanup exceeded its step limit');
  };
  const graph = async (failed = false) => {
    if (!await read('graph')) {
      if (task.kind) await cleanup(failed);
      else await read('report_hide_menus');
      const views = await read('views_crumb');
      if (views) await mouse(views);
      const crumb = await read('scenario_crumb');
      if (crumb) await mouse(crumb);
      else if (await read('reports_navigation')) await wait('scenario_tree_return',undefined,true);
      else await mouse(await wait('scenario_crumb',undefined,true));
      await wait('graph',undefined,true);
    }
    returned = true;
  };
  const openViews = async () => {
    const binding = await wait('bind_ml_graph');
    if (binding.refusal) return binding;
    const selection = await wait('select_node');
    if (selection.point) await mouse(selection.point);
    const launch = await wait('launch');
    launched = true;
    returned = false;
    await mouse(launch);
    return wait('ml_inventory',q.action === 'card_paste' ? q.target_port : q.port);
  };
  const settle = (status,code,data = {},clean = true) => receipt(task,{
    actionKey:task.key, status, code, message:code ? code + ' (stage=' + stage + ')' : null,
    effectPossible:changed, cleanupComplete:clean,
    output:status === 'SUCCEEDED' ? {document_id:q.document_id, workflow_id:q.workflow_id, node_id:q.node_id,
      action:q.action, returned_to_scenario:returned, save:0, save_as:0, wizard:0, data} : {},
    phase:status === 'SUCCEEDED' && q.action === 'export' ? 'downloaded' : null,
  });
  const ui = {
    read, wait, waitFor, mouse, click, mutate, markEffect, graph, openViews,
    effect:()=>changed, clearEffect:()=>{ changed = false; },
    setView:id=>{ view = id; },
    async select(ids, step = 'card_name', verify) {
      for (const [index,id] of ids.entries()) {
        if (index) await page.keyboard.down('Control');
        try { await click(step,id); }
        finally { if (index) await page.keyboard.up('Control'); }
        if (verify && (index === 0 || index === ids.length - 1)) await verify(index > 0);
      }
    },
    async toggle(button,value) {
      if (value === undefined) return;
      const target = await wait('detail_button',[button,value]);
      if (target.matched) return;
      await mouse(target).finally(markEffect);
      await wait('detail_pressed',[button,value]);
    },
    async menu(button,item) {
      if (await read('detail_mode',[button,item])) return;
      const point = await waitFor('detail_menu_point',async probe=>{
        const current = await probe('detail_menu_point',[button,item]);
        if (current) return current;
        // Opening is safe only while the overlay is clear. Recheck ownership after showMenu.
        if (await probe('detail_menu',button)) return probe('detail_menu_point',[button,item]);
        return null;
      });
      markEffect();
      await mouse(point);
      await wait('detail_mode',[button,item]);
    },
    async rename(cancel = false) {
      await click('button_point','btnRename');
      await wait('rename_field');
      await page.keyboard.press('Control+a');
      if (q.name) await page.keyboard.insertText(q.name);
      if (!cancel) markEffect();
      await page.keyboard.press(cancel ? 'Escape' : 'Enter');
    },
    async source() {
      await click('report_name',view,{button:'right'});
      await click('source',view);
      await wait('clean_views');
    },
    boundListing(name,rows) {
      return {[name]:rows.slice(0,40), [name+'_total']:rows.length, [name+'_truncated']:rows.length > 40};
    },
  };
  if (task.verifyOnly) return read('ml_recover');
  try {
    let inventory;
    if (!await read('graph')) {
      const resumed = task.kind && await read('ml_resume');
      if (resumed) {
        launched = true;
        view = resumed;
        inventory = {resumed};
      } else {
        if (!await read('owned_surface')) return settle('NOT_APPLIED','VISUALIZER_SCENARIO_REQUIRED');
        launched = true;
        await graph();
      }
    }
    inventory ??= await openViews();
    const data = inventory.refusal ? inventory : await driver(page,task,ui,inventory,...helpers);
    if (data.refusal) {
      const refusedStage = stage;
      const keepOpen = task.kind === 'cluster_profiles' && !q.return_to_scenario
        && inventory?.resumed && !changed;
      if (launched && !returned && !keepOpen) await graph();
      stage = refusedStage;
      return settle(changed ? 'AMBIGUOUS' : 'NOT_APPLIED',data.refusal);
    }
    if (q.return_to_scenario && !returned) await graph();
    const result = bound(settle('SUCCEEDED',null,data),output=>{
      const windows = [output.data.table,output.data.fields,output.data.intervals,output.data.matrix,output.data.detail,
        output.data.detailing,output.data.comparison?.indicators,output.data.comparison?.discrete]
        .filter(win=>win?.rows?.length).sort((a,b)=>b.rows.length-a.rows.length);
      const slice = windows[0];
      if (slice) {
        slice.rows.pop();
        slice.rows_truncated = true;
        return true;
      }
      for (const key of ['cards','reports']) {
        if (output.data[key]?.length) {
          output.data[key].pop();
          output.data[key+'_truncated'] = true;
          return true;
        }
      }
      return false;
    },budget);
    await wait('ml_remember',result,true);
    return result;
  } catch {
    const failed = stage;
    let clean = !launched;
    try {
      if (launched && !returned) await graph(true);
      clean = true;
    } catch {}
    stage = failed;
    return settle(changed || !clean ? 'AMBIGUOUS' : 'NOT_APPLIED',
      changed || !clean ? task.uncertain : 'VISUALIZER_PREFLIGHT',{},clean);
  } finally {
    if (q.action === 'report_reload') await observe('ml_cancel_dialog').catch(()=>{});
  }
}

export async function runMlDetail(page,task,ui,inventory,action,...helpers) {
  const q = task.parameters;
  let view = inventory.resumed ?? q.view_guid;
  let created = false;
  if (!inventory.resumed) {
    const matches = inventory.cards.filter(row=>row.kind === task.kind);
    if (view && !matches.some(row=>row.view_guid === view)) return {refusal:'VISUALIZER_CARD_NOT_FOUND'};
    if (!view && matches.length > 1) return {refusal:'VISUALIZER_CARD_REQUIRED'};
    view ??= matches[0]?.view_guid;
    if (!view && !q.create_if_missing) return {refusal:'VISUALIZER_CARD_NOT_FOUND'};
    if (!view) {
      await ui.wait('ml_expand_catalog');
      const vendor = await ui.wait('ml_vendor',task.kind);
      if (vendor.refusal) return vendor;
      await ui.mouse(vendor);
      await ui.mutate('ml_add',task.kind);
      const result = await ui.wait('ml_added',{kind:task.kind,before:inventory.ids});
      if (result.incompatible) {
        await ui.mouse(result.incompatible);
        ui.clearEffect();
        return {refusal:'VISUALIZER_INCOMPATIBLE_OUTPUT'};
      }
      view = result.view_guid;
      created = true;
    }
    ui.setView(view);
    await ui.click('enter_chart',view);
  }
  const state = await ui.wait('ml_ready');
  if (!state.ready && (!q.allow_untrained || q.action !== 'read')) return {refusal:'VISUALIZER_UNTRAINED'};
  const data = state.ready ? await action(page,task,ui,...helpers) : {};
  return {...data, view_guid:view, created, ready:state.ready};
}

// Ext controls are scoped to the verified card or one explicitly owned dialog.
function mlControls(rt, root, owner) {
  const tag = el=>el?.getAttribute('data-tid') ?? '';
  const dom = cmp=>cmp?.el?.dom;
  const el = (id,scope=root) => scope ? rt.one(rt.all('[data-tid]',scope)
    .filter(node=>tag(node) === id || tag(node).endsWith(';'+id)),id) : null;
  const cmp = (id,scope=root) => (scope===root ? owner?.Items?.[id] : null) ?? rt.native(el(id,scope));
  const point = (id,scope=root) => {
    const control = cmp(id,scope);
    const node = dom(control) ?? el(id,scope);
    return node && scope?.contains(node) ? rt.hitPoint(node) : null;
  };
  const grid = id=>cmp(id);
  const store = component=>component?.getStore?.() ?? component?.store;
  const partColumns = part=>part?.headerCt?.getGridColumns?.()
    ?? part?.getColumnManager?.()?.getColumns?.() ?? part?.getColumns?.() ?? [];
  const columns = component=>{
    const locking = [...partColumns(component?.lockedGrid),...partColumns(component?.normalGrid)];
    return locking.length ? [...new Set(locking)] : partColumns(component);
  };
  const mode = button=>button?.getActiveItem?.()?.itemId ?? button?.activeItem?.itemId
    ?? (button?.menu?.items?.items ?? []).find(item=>item.checked)?.itemId ?? null;
  const menuPoint = (button,id,itemTid) => {
    const menu = button?.getMenu?.() ?? button?.menu;
    if (!rt.visible(dom(menu))) return null;
    const item = rt.one((menu.items?.items ?? []).filter(i=>i.itemId === id || i.getItemId?.() === id
      || i.text === id || rt.text(dom(i)) === id
      || itemTid && (tag(dom(i)) === itemTid || tag(dom(i)).endsWith(';'+itemTid))),id)
      ?? (itemTid ? cmp(itemTid,dom(menu)) : null);
    return disabled(item) ? null : rt.hitPoint(dom(item));
  };
  const disabled = c=>!c || c.disabled === true || c.isDisabled?.() === true;
  const controlStep = (step,arg,overlay)=>{
    if (step === 'detail_menu_point') {
      if (overlay.dialogs.length || overlay.blockingMasks.length) return null;
      const button = cmp(arg[0]);
      const menu = button?.getMenu?.() ?? button?.menu;
      if (overlay.menus.length !== 1 || overlay.menus[0] !== dom(menu)) return null;
      if (arg[0] === 'btnExport' && arg[2]) {
        const item = cmp(arg[2],dom(menu));
        const label = String(item?.getText?.() ?? item?.text ?? rt.text(item?.textEl?.dom ?? dom(item))).trim();
        return disabled(item) || label !== arg[1] ? null : rt.hitPoint(dom(item));
      }
      return menuPoint(button,arg[1],arg[2]);
    }
    if (overlay.hasBlockingOverlay) return null;
    if (step === 'detail_button') {
      const [id,value] = Array.isArray(arg) ? arg : [arg];
      const button = cmp(id);
      if (button && value !== undefined && Boolean(button.pressed) === value) return {matched:true};
      return disabled(button) ? null : point(id);
    }
    if (step === 'detail_mode') return mode(cmp(arg[0])) === arg[1];
    if (step === 'detail_pressed') {
      const button = cmp(arg[0]);
      return button && Boolean(button.pressed) === arg[1];
    }
    if (step === 'detail_menu') {
      const button = cmp(arg);
      if (disabled(button) || !point(arg) || !button.showMenu) return null;
      if (rt.visible(dom(button.getMenu?.() ?? button.menu))) return null;
      button.showMenu();
      return true;
    }
    return null;
  };
  const cell = raw=>{
    const value = raw && typeof raw === 'object' && !(raw instanceof Date)
      ? raw.IsNull === true ? null : raw.Value ?? raw.ValueText ?? null
      : raw;
    if (typeof value === 'string') return value.slice(0,120);
    if (typeof value === 'boolean' || Number.isFinite(value)) return value;
    return value instanceof Date && Number.isFinite(+value) ? value.toISOString() : null;
  };
  const data = (record,fields)=>Object.fromEntries(fields.filter(key=>Object.hasOwn(record.data,key))
    .map(key=>[key,cell(record.data[key])]));
  const localOverlays = (roots,options)=>{
    const current = rt.classifyOverlays(options);
    const blockingMasks = current.blockingMasks.filter(mask=>{
      if (!mask.matches('.bg-mask-message:not(.x-mask):not(.x-mask-msg)')) return true;
      if (rt.all('.x-mask,.x-mask-msg,.x-mask-loading,.x-loading-spinner,[role="progressbar"]',mask).length)
        return true;
      if (roots.includes(mask)) {
        // Some panel roots keep this class. Their controls still need their own hit-test.
        const loading = /^(?:загрузка|подготовка данных|пожалуйста, подождите|loading)(?:\.{3}|…)?$/i;
        return Array.from(mask.childNodes ?? []).some(node=>node.nodeType === 3 && node.textContent.trim())
          || (!mask.children?.length && Boolean(rt.text(mask)))
          || rt.all('span,div',mask).some(el=>loading.test(rt.text(el)));
      }
      const style = typeof getComputedStyle === 'function' ? getComputedStyle(mask) : mask.style;
      return !(roots.some(root=>root?.contains(mask)) && !rt.text(mask) && style?.pointerEvents === 'none');
    });
    return {...current,blockingMasks,
      hasBlockingOverlay:Boolean(current.foreignDialogs.length || current.menus.length || blockingMasks.length)};
  };
  return {tag,dom,el,cmp,point,grid,store,columns,mode,menuPoint,disabled,controlStep,cell,data,localOverlays};
}

function mlWindow(rt,store,q,project,{allowUnloaded=false}={}) {
  if (!store || store.isLoading?.() || store.updating > 0 || !allowUnloaded && store.isLoaded?.() === false)
    return null;
  const items = store.getRange?.() ?? store.getData?.()?.items;
  const loaded = store.getCount?.();
  const rawTotal = store.getTotalCount?.();
  const total = Number.isSafeInteger(rawTotal) && rawTotal >= loaded ? rawTotal : loaded;
  const offset = q.row_offset ?? 0;
  const limit = q.max_rows ?? 10;
  if (Array.isArray(items) && items.length === loaded) {
    if (offset >= loaded && offset < total) return {rows:[],row_offset:offset,row_count:total,rows_truncated:true};
    const rows = items.slice(offset,offset+limit).map(project);
    return {rows,row_offset:offset,row_count:total,rows_truncated:rows.length < total};
  }
  if ((Array.isArray(items) && items.length !== 0)
    || !Number.isSafeInteger(loaded) || loaded <= 0 || typeof store.getAt !== 'function') return null;
  if (offset >= loaded && offset < total) return {rows:[],row_offset:offset,row_count:total,rows_truncated:true};
  const slice = [];
  for (let i = offset; i < Math.min(loaded,offset+limit); i++) {
    const row = store.getAt(i);
    if (!row) return null;
    slice.push(row);
  }
  const rows = slice.map(project);
  return {rows,row_offset:offset,row_count:total,rows_truncated:rows.length < total};
}
