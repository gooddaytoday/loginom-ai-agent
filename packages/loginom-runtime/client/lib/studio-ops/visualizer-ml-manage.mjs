import {STUDIO_GUID_SCHEMA} from './shared-browser.mjs';
import {mlOperation, mlBool, mlText, mlEnum, mlList, mlVendors} from './visualizer-ml-common.mjs';
import {runChartReport} from './visualizer-chart-reports.mjs';

const kind = mlEnum(...Object.keys(mlVendors));
const port = {oneOf:[STUDIO_GUID_SCHEMA,{const:'component'}]};
const many = {...mlList(STUDIO_GUID_SCHEMA,20), minItems:1, uniqueItems:true};
const group = mlList(mlText,6);
const report = {group_path:group};
const cards = {view_guids:many};

export const visualizerMlManageOp = mlOperation({
  key:'visualizer.ml.manage', tool:'dock_visualizer_ml_manage',
  description:'List ML vendors and manage visualizer cards and report placements on a prepared Studio node. '
    + 'Defaults to the Component port. Use a GUID to distinguish cards or explicitly choose a destination port. '
    + 'card_delete_all removes every card on the node.',
  actions:{
    catalog:{}, cards_list:{kind}, card_add:{kind}, card_open_check:{allow_untrained:mlBool},
    card_rename:{name:mlText, cancel:mlBool}, card_clone:{}, card_copy:cards, card_cut:cards,
    card_paste:{target_port:port}, card_delete:cards, card_delete_all:{confirm_all:mlBool},
    report_add:{...report, create_groups:mlBool}, report_show:report, report_rename:{...report,name:mlText},
    report_delete:report, report_reload:report,
  },
  fields:{port},
  defaults:q=>({
    port:'component', ...(q.action === 'card_paste' ? {target_port:q.port ?? 'component'} : {}),
    ...(q.action.startsWith('report_') ? {group_path:[]} : {}),
  }),
  validate(q) {
    if (q.view_guid && (q.view_guids || ['catalog','cards_list','card_add','card_paste','card_delete_all'].includes(q.action))
      || q.action === 'card_add' && !q.kind
      || q.action === 'card_delete_all' && q.confirm_all !== true
      || ['card_rename','report_rename'].includes(q.action) && !q.cancel && !q.name?.trim())
      throw Error('ML_VISUALIZER_INVALID_ACTION_OPTIONS');
  },
  driver:manage, helpers:[runChartReport],
});

async function manage(page,task,ui,inventory,reportAction) {
  const q = task.parameters;
  const {action} = q;
  if (action === 'catalog' || action === 'card_add') await ui.wait('ml_expand_catalog');
  if (action === 'catalog') {
    return {vendors:await ui.wait('ml_catalog'),ports:inventory.ports.map(({port_guid,type})=>({port_guid,type}))};
  }
  const {port_guid} = inventory;
  const matches = inventory.cards.filter(row=>q.kind ? row.kind === q.kind : row.kind !== 'other');
  if (action === 'cards_list') return {port_guid,...ui.boundListing('cards',q.port === 'component' ? matches
    : inventory.cards.filter(row=>!q.kind || row.kind === q.kind))};
  if (action === 'card_add') {
    const vendor = await ui.wait('ml_vendor',q.kind);
    if (vendor.refusal) return vendor;
    await ui.mouse(vendor);
    await ui.mutate('ml_add',q.kind);
    const added = await ui.wait('ml_added',{kind:q.kind,before:inventory.ids});
    if (added.incompatible) {
      await ui.mouse(added.incompatible);
      const after = await ui.wait('ml_inventory',q.port);
      if (JSON.stringify(after.ids) !== JSON.stringify(inventory.ids)) throw Error('Incompatible add changed cards');
      ui.clearEffect();
      return {port_guid,compatible:false};
    }
    return {port_guid,...added,compatible:true};
  }
  if (action === 'card_delete_all') {
    const affected_ports = inventory.ports.filter(port=>port.cards.length)
      .map(port=>({port_guid:port.port_guid,deleted_total:port.cards.length}));
    if (affected_ports.reduce((sum,port)=>sum+port.deleted_total,0) !== inventory.ids.length)
      return {refusal:'VISUALIZER_PREFLIGHT'};
    if (inventory.ids.length) {
      await ui.click('button_point','btnDeleteAll');
      await ui.mutate('delete_yes');
      await ui.wait('ml_deleted_all');
    }
    return {deleted_total:inventory.ids.length,affected_ports};
  }
  if (action === 'card_paste') {
    const clip = await ui.wait('ml_clipboard');
    if (clip.empty) return {refusal:'ML_CLIPBOARD_EMPTY'};
    if (!port_guid) return {refusal:'VISUALIZER_PORT_NOT_FOUND'};
    const button = await ui.wait('button_state','btnPaste');
    if (button.disabled) return {refusal:'ML_CLIPBOARD_UNAVAILABLE'};
    if (button.hasMenu || inventory.ports.length > 1) {
      await ui.wait('paste_menu');
      await ui.mutate('paste_port');
    } else await ui.mutate('button_point','btnPaste');
    const result = await ui.wait('ml_pasted',{before:inventory.cards.map(row=>row.view_guid),clip});
    if (result.incompatible) await ui.mouse(result.incompatible);
    return {port_guid,compatible:Boolean(result.ids?.length),pasted_view_guids:result.ids ?? []};
  }

  const selectable = q.view_guids ? inventory.ports.flatMap(port=>port.cards) : matches;
  const ids = q.view_guids ?? (q.view_guid ? [q.view_guid] : matches.slice(0,1).map(row=>row.view_guid));
  if (!ids.length || ids.some(id=>!selectable.some(row=>row.view_guid === id)))
    return {refusal:'VISUALIZER_CARD_NOT_FOUND'};
  if (!q.view_guid && !q.view_guids && matches.length > 1) return {refusal:'VISUALIZER_CARD_REQUIRED'};
  const view = ids[0];
  ui.setView(view);
  if (action.startsWith('report_')) {
    if (action !== 'report_reload') return reportAction(page,task,ui,view);
    if (!(await ui.wait('ml_node_execution_state')).executed) return {refusal:'ML_REPORT_RELOAD_REQUIRES_EXECUTION'};
    const {mutate,wait} = ui;
    let refused, reload, reportId;
    const refuse = code => {
      refused = code;
      throw Error(code);
    };
    ui.wait = async (step,arg) => {
      const value = await wait(step,arg);
      if (step === 'report_command') {
        if (value.refusal) refuse(value.refusal);
        if (value.disabled) {
          if (reportId != null || value.entryStatus !== 2) refuse('VISUALIZER_PREFLIGHT');
          reportId = value.reportId;
        }
      }
      if (step === 'report_inventory' && reportId != null && !value.refusal
        && value.rows[value.guids.indexOf(view)]?.report_id !== reportId)
        return {refusal:'VISUALIZER_PREFLIGHT'};
      if (step === 'report_reloaded') reload = value;
      return value;
    };
    ui.mutate = async (step,arg) => {
      if (step !== 'reload_yes') return mutate(step,arg);
      const decision = await ui.wait(step,arg);
      if (decision.refusal) {
        await ui.mouse(decision.cancel);
        refuse(decision.refusal);
      }
      ui.markEffect();
      await ui.mouse(decision);
    };
    try {
      let result = await reportAction(page,task,ui,view);
      if (reportId != null) {
        await ui.click('report_enter');
        const deadline = Date.now() + 10000;
        const opened = await ui.waitFor('ml_report_opened',async probe =>
          await probe('ml_report_opened')
            || (Date.now() >= deadline ? {refusal:'VISUALIZER_PREFLIGHT'} : null));
        if (opened.refusal) return opened;
        await ui.graph();
        const reopened = await ui.openViews();
        if (reopened.refusal) return reopened;
        if (!(await ui.wait('ml_node_execution_state')).executed) return {refusal:'ML_REPORT_RELOAD_REQUIRES_EXECUTION'};
        result = await reportAction(page,task,ui,view);
      }
      return reload?.unchanged ? {...result,reloaded:false,unchanged:true} : result;
    } catch (error) {
      if (!refused) throw error;
      return {refusal:refused};
    }
  }
  if (action === 'card_open_check') {
    await ui.click('enter_chart',view);
    const status = await ui.wait('ml_status');
    if (!status.ready && q.allow_untrained === false) return {refusal:'VISUALIZER_UNTRAINED'};
    return {...status,view_guid:view,port_guid};
  }
  await ui.select(ids);
  if (action === 'card_rename') {
    const name = q.cancel ? matches.find(row=>row.view_guid === view).name : q.name.trim();
    await ui.rename(q.cancel);
    await ui.wait('ml_rename_done',{id:view,name});
    return {view_guid:view,name,cancelled:Boolean(q.cancel)};
  }
  if (action === 'card_clone') {
    await ui.mutate('button_point','btnClone');
    return {view_guid:view,cloned_view_guid:await ui.wait('cloned',inventory.cards.map(row=>row.view_guid))};
  }
  if (action === 'card_delete') {
    await ui.click('button_point','btnDelete');
    await ui.mutate('delete_yes');
    await ui.wait('ml_deleted_exactly',inventory.ids.filter(id=>!ids.includes(id)));
    return {deleted_view_guids:ids,deleted_total:ids.length};
  }
  const cut = action === 'card_cut';
  await ui.mutate('button_point',cut ? 'btnCut' : 'btnCopy');
  await ui.wait('ml_clipboard',{cut,ids});
  return {view_guids:ids,cut};
}
