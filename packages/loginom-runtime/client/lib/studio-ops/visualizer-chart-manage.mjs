import {
  makeStudioBrowserCode,makeStudioReceipt,prepareStudioScenario,studioObjectSchema,
} from './shared-browser.mjs';
import {visualizerCardOp} from './visualizer-card.mjs';
import {
  beforeChartExport,chartExportFormats,cleanupChartExport,downloadChart,finalizeChartExport,prepareChartExport,
} from './visualizer-chart-export.mjs';
import {chartManageSurface} from './visualizer-chart-manage-browser.mjs';
import {reportSurface,runChartReport} from './visualizer-chart-reports.mjs';

const actionKey='visualizer.chart.manage', uncertain='CHART_MANAGE_UNCONFIRMED';
const actions=[
  'export','cards_list','card_rename','card_clone','card_copy','card_cut','card_paste',
  'card_delete','card_delete_all','report_add','report_show','report_rename','report_delete','report_reload',
  'report_move','report_open','report_set_title','report_source',
];
const {operation_id,document_id,workflow_id,node_id,output_port,view_guid}=visualizerCardOp.tool.inputSchema.properties;
const identity={document_id,workflow_id,node_id,output_port};
const shape=studioObjectSchema;
const str={type:'string'}, bool={type:'boolean'}, count={type:'integer',minimum:0};
const list=(items,maxItems)=>({type:'array',items,maxItems});
const guids=list(view_guid,40);
const groupPath=list(str,12);
const multiReportAdd={view_guids:guids,added_view_guids:guids,already_in_group_view_guids:guids};
const range={oneOf:[{...list({oneOf:[{type:'number'},str]},2),minItems:2},{const:null}]};
const viewport=shape({x_range:range,left_range:range,right_range:range});
const cardFields={view_guid,name:str,kind:str};
const card=shape({...cardFields,output_port});
const placement={group_path:groupPath,in_reports:bool};
const listing={cards:list(card,40),cards_total:count,cards_truncated:bool};
const report=shape({report_id:{oneOf:[str,{type:'integer'}]},name:str,kind:str});
const reports={
  ...placement,reports:list(report,40),reports_total:count,reports_truncated:bool,
};
const format={enum:chartExportFormats};
const required={...identity,action:{enum:actions},package_saved:{const:false},returned_to_scenario:bool};
const payloads={
  export:{view_guid,export:shape({format,button_format:format,file_name:str,relative_path:str,size_bytes:count,
    sha256:{type:'string',pattern:'^[0-9a-f]{64}$'},signature_verified:{const:true},temp_cleaned:{const:true}})},
  cards_list:listing,card_rename:{view_guid,name:str},card_clone:{view_guid,cloned_view_guid:view_guid},
  card_copy:{view_guids:guids},card_cut:{view_guids:guids},
  card_paste:{target_node_id:node_id,target_output_port:output_port,pasted_view_guids:guids,incompatible_skipped:bool},
  card_delete:{deleted_view_guids:guids},card_delete_all:{deleted_total:count},
  report_add:{view_guid,...placement,already_in_group:bool},
  report_show:{view_guid,...reports},report_rename:{view_guid,...placement,name:str},
  report_delete:{view_guid,...placement,source_card_retained:{const:true}},
  report_reload:{view_guid,...placement,reloaded:{const:true}},
  report_move:{view_guid,...placement,target_group_path:groupPath},
  report_open:{view_guid,...placement,title:str,series_count:count,series_names:list(str,10000),viewport},
  report_set_title:{view_guid,...placement,title:str},
  report_source:{view_guid,...placement,source_name:str},
};

function validateBinding({parameters:q},outcome) {
  const r=outcome.output;
  const same=(left,right)=>JSON.stringify(left)===JSON.stringify(right);
  if (Object.keys(identity).some(key=>r[key]!==q[key]) || r.action!==q.action || r.package_saved!==false
    || r.returned_to_scenario!==q.return_to_scenario || q.view_guid && r.view_guid!==undefined && r.view_guid!==q.view_guid
    || q.name!==undefined && r.name!==q.name || q.action==='card_paste'
      && (r.target_node_id!==q.target_node_id || r.target_output_port!==q.target_output_port)
    || q.group_path && !same(r.group_path,q.group_path)
    || q.target_group_path && !same(r.target_group_path,q.target_group_path)
    || q.title!==undefined && r.title!==q.title
    || q.action==='report_reload' && Boolean(r.y_reset)!==q.reset_y
    || q.action==='report_open' && r.series_count!==r.series_names?.length)
    throw Error('Chart Manage receipt differs from the admitted request');
  if (q.action==='report_add' && q.view_guids) {
    const partition=[...r.added_view_guids,...r.already_in_group_view_guids];
    if (!same(r.view_guids,q.view_guids) || !same(partition.sort(),[...q.view_guids].sort()))
      throw Error('Chart report add receipt differs from the admitted selection');
  }
}

export const visualizerChartManageOp={
  tool:{
    name:'dock_visualizer_chart_manage',
    description:[
      'Manage Studio charts by operation_id, document_id, workflow_id, node_id, output_port.',
      'export: svg/png/jpg/pdf, optional file_name; artifacts/chart-exports only.',
      'cards_list; card_rename(name), card_clone, card_copy, card_cut, card_delete.',
      'card_copy, card_cut, card_delete and report_add accept view_guids or view_guid.',
      'card_delete_all; card_paste(target_node_id,target_output_port).',
      'Reports use view_guid and group_path ([] for root): report_add, report_show, report_rename(name), report_delete,',
      'report_move(target_group_path), report_open, report_set_title(title), report_source, report_reload(reset_y).',
      'create_groups and return_to_scenario default true. No Save. Export includes button_format.',
      'Inspect CHART_MANAGE_UNCONFIRMED. See references/studio/visualizer-chart-manage.md.',
    ].join(' '),
    inputSchema:shape({
      operation_id,...identity,action:{enum:actions},view_guid,view_guids:{...guids,minItems:1},
      name:str,format,file_name:str,target_node_id:node_id,target_output_port:output_port,
      group_path:groupPath,target_group_path:groupPath,
      title:{...str,maxLength:200},reset_y:bool,
      create_groups:{...bool,default:true},return_to_scenario:{...bool,default:true},
    },['operation_id',...Object.keys(identity),'action']),
    annotations:{readOnlyHint:false,destructiveHint:true,idempotentHint:false,openWorldHint:false},
  },
  action:{action_key:actionKey,revision:'1',capability:actionKey,timeout_ms:75_000,
    output_schema:{oneOf:actions.flatMap(action=>{
      const base={...required,action:{const:action}};
      const schema=shape({...base,...payloads[action]});
      if (action==='report_add') return [schema,shape({...base,...placement,...multiReportAdd})];
      if (action==='report_reload') return [schema,shape({...base,...payloads.report_reload,y_reset:{const:true},viewport})];
      return [schema];
    })}},
  enabled:({userProfile})=>Boolean(userProfile),
  connectionGuard:'in-receipt',
  uncertainCode:uncertain,
  inspectInstruction:'Inspect the original Chart Manage operation before retrying.',
  prepare(request,context) {
    const {action,name,group_path,target_group_path,view_guids}=request;
    const multi=['card_copy','card_cut','card_delete','report_add'].includes(action);
    const allowed={
      name:action.endsWith('_rename'),format:action==='export',file_name:action==='export',
      target_node_id:action==='card_paste',target_output_port:action==='card_paste',
      group_path:action.startsWith('report_'),create_groups:action==='report_add',
      target_group_path:action==='report_move',
      title:action==='report_set_title',reset_y:action==='report_reload',
      view_guids:multi,view_guid:!['cards_list','card_paste','card_delete_all'].includes(action),
    };
    for (const [field,applies] of Object.entries(allowed))
      if (!applies && Object.hasOwn(request,field)) throw Error('Invalid parameter for '+action+': '+field);
    if (view_guids && (request.view_guid || new Set(view_guids).size!==view_guids.length))
      throw Error('Supply unique view_guids or one view_guid.');
    if (allowed.name && (!name?.trim() || name.trim().length>200)) throw Error('CHART_CARD_NAME_INVALID');
    if (allowed.title && request.title===undefined) throw Error('title is required');
    if ([group_path,target_group_path].some(path=>path?.some(part=>!part.trim() || part.trim().length>120)))
      throw Error('CHART_REPORT_GROUP_INVALID');

    const normalized={return_to_scenario:true,...request};
    if (allowed.name) normalized.name=name.trim();
    if (group_path) normalized.group_path=group_path.map(part=>part.trim());
    if (action==='report_move') {
      normalized.group_path??=[];
      normalized.target_group_path=target_group_path?.map(part=>part.trim());
      if (!normalized.target_group_path ||
        JSON.stringify(normalized.group_path)===JSON.stringify(normalized.target_group_path))
        throw Error('CHART_REPORT_GROUP_INVALID');
    }
    if (action==='report_add') {
      normalized.create_groups??=true;
      normalized.group_path??=[];
    }
    if (action==='report_reload') normalized.reset_y??=false;
    if (action==='card_paste') {
      normalized.target_node_id??=request.node_id;
      normalized.target_output_port??=request.output_port;
    }
    const prepared=prepareStudioScenario(normalized,context,{extraTask:{actionKey,uncertain}});
    if (action==='export') {
      prepared.exportPaths=prepareChartExport(normalized,context.studioWorkspace.metadata);
      const {tempDownloadPath,fileName}=prepared.exportPaths;
      Object.assign(prepared.browserTask,{tempDownloadPath,fileName});
    }
    return prepared;
  },
  browserCode:task=>makeStudioBrowserCode(runChartManage,task,chartManageSurface,reportSurface,
    runChartReport,downloadChart,makeStudioReceipt,boundListing),
  beforeExecute:beforeChartExport,
  finalize:finalizeChartExport,
  cleanup:cleanupChartExport,
  validateDownload(operation,outcome) {
    validateBinding(operation,outcome);
    const r=outcome.output.export;
    if (outcome.phase!=='downloaded' || outcome.operation_id!==operation.id || outcome.action_key!==actionKey
      || outcome.action_revision!=='1' || !outcome.cleanup_complete || !outcome.effect_possible
      || !r || r.format!==operation.parameters.format || r.button_format!==r.format
      || r.file_name!==operation.exportPaths.fileName
      || typeof r.suggested_filename!=='string') throw Error('Chart browser download receipt differs');
  },
  validateReceipt(operation,outcome) {
    if (outcome.status!=='SUCCEEDED') return;
    validateBinding(operation,outcome);
    if (outcome.phase!=='verified' || operation.exportPaths
      && (outcome.output.export?.button_format!==operation.parameters.format || !operation.verifiedExport
        || JSON.stringify(outcome.output.export)!==JSON.stringify(operation.verifiedExport)))
      throw Error('Chart Manage result has not been verified');
  },
};

function boundListing(prefix,rows) {
  const visible=[];
  // Bound both row count and escaped text before returning through the MCP wrapper.
  let budget=5000;
  for (const row of rows.slice(0,40)) {
    const cost=JSON.stringify(row).length*3;
    if (cost>budget) break;
    budget-=cost;
    visible.push(row);
  }
  return {[prefix]:visible,[prefix+'_total']:rows.length,[prefix+'_truncated']:visible.length!==rows.length};
}

async function runChartManage(page,task,runtime,poll,evaluate,surface,reportSurface,runReport,download,receipt,boundListing) {
  const q=task.parameters;
  const {document_id,workflow_id,node_id,output_port,action}=q;
  let changed=false, launched=false, returned=false, stage='scenario', view;
  const surfaceCode={toString:()=>`(rt,args)=>(${surface})(rt,args,${reportSurface})`};
  const read=(step,arg)=>{
    stage=step;
    return evaluate(page,task,runtime,surfaceCode,{task,step,arg,view});
  };
  const wait=(step,arg,cleanup=false)=>poll(page,task.deadline-(cleanup?0:5000),()=>read(step,arg),{label:step});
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
      await read('report_hide_menus');
      if (await read('report_has_card')) await ui.source();
      const visualizers=await read('views_crumb');
      if (visualizers) await mouse(visualizers);
      const crumb=await read('scenario_crumb');
      if (crumb) await mouse(crumb);
      else if (await read('reports_navigation')) await wait('scenario_tree_return',undefined,true);
      else await mouse(await wait('scenario_crumb',undefined,true));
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
    const selection=await wait('select_node');
    if (selection.point) await mouse(selection.point);
    const launch=await wait('launch');
    launched=true;
    returned=false;
    await mouse(launch);
    return wait('cards');
  };
  const select=async(ids,step='card_name',verify)=>{
    for (const [index,id] of ids.entries()) {
      if (index) await page.keyboard.down('Control');
      try { await click(step,id); }
      finally { if (index) await page.keyboard.up('Control'); }
      if (verify && (index===0 || index===ids.length-1)) await verify(index>0);
    }
  };
  const ui={read,wait,mouse,click,mutate,markEffect,boundListing,graph,openViews,select,
    effect:()=>changed,clearEffect:()=>{changed=false;},
    async source() {
      await click('report_name',view,{button:'right'});
      await click('source',view);
      await wait('clean_views');
    },
  };
  try {
    if (!await read('graph')) {
      if (!await read('owned_surface')) return settle('NOT_APPLIED','VISUALIZER_SCENARIO_REQUIRED');
      launched=true;
      await graph();
    }
    const inventory=await openViews();
    if (inventory.refusal) return await refuse(inventory.refusal);
    const matches=action==='export'||action.startsWith('report_')?inventory.cards.filter(row=>row.kind==='Chart'):inventory.cards;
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
      details=await runReport(page,task,ui,view);
      if (details.refusal) {
        if (action!=='report_add' && !q.return_to_scenario) return settle('NOT_APPLIED',details.refusal);
        return await refuse(details.refusal);
      }
    } else if (action==='cards_list') {
      details=boundListing('cards',inventory.cards);
    } else if (action==='card_paste') {
      const button=await wait('button_state','btnPaste');
      if (button.disabled) return await refuse('CHART_CLIPBOARD_EMPTY');
      if (button.hasMenu) {
        await read('paste_menu');
        await mutate('paste_port');
      } else {
        if (button.directPort!==q.target_output_port) return await refuse('VISUALIZER_INCOMPATIBLE_OUTPUT');
        await mutate('button_point','btnPaste');
      }
      const before=inventory.cards.map(row=>row.view_guid);
      let result=await wait('paste_result',before);
      if (!result.dialog) {
        // Studio can insert cards and display the warning in separate UI updates.
        await page.waitForTimeout(500);
        const settled=await read('paste_result',before);
        if (settled) result={
          ids:settled.ids??result.ids??[],
          incompatible:Boolean(result.incompatible || settled.incompatible),
          dialog:Boolean(result.dialog || settled.dialog),
        };
      }
      let pasted=result.ids;
      if (result.dialog) {
        await click('message_ok','incompatible');
        pasted=(await wait('paste_partial',before)).ids;
      }
      if (result.incompatible && !pasted.length) {
        changed=false;
        return await refuse('VISUALIZER_INCOMPATIBLE_OUTPUT');
      }
      details={target_node_id:q.target_node_id,target_output_port:q.target_output_port,
        pasted_view_guids:pasted,incompatible_skipped:Boolean(result.incompatible)};
    } else {
      const all=action==='card_delete_all';
      const selected=all?inventory.cards.map(row=>row.view_guid):ids;
      if (!selected.length) return await refuse('VISUALIZER_CARD_NOT_FOUND');
      // Delete All is safe when all the node's cards belong to the requested port.
      const nativeDeleteAll=all && selected.length===inventory.total;
      if (!nativeDeleteAll) {
        await select(selected);
      }
      if (action==='card_rename') {
        await rename();
        await wait('card_renamed',{id:view,name:q.name});
        details={view_guid:view,name:q.name};
      } else if (action==='card_clone') {
        await mutate('button_point','btnClone');
        const added=await wait('cloned',inventory.cards.map(row=>row.view_guid));
        details={view_guid:view,cloned_view_guid:added};
      } else if (action==='card_copy' || action==='card_cut') {
        await mutate('button_point',action==='card_copy'?'btnCopy':'btnCut');
        await wait('clipboard_ready',selected);
        details={view_guids:selected};
      } else {
        await click('button_point',nativeDeleteAll?'btnDeleteAll':'btnDelete');
        await mutate('delete_yes');
        await wait('deleted',selected);
        details=all?{deleted_total:selected.length}:{deleted_view_guids:selected};
      }
    }
    if (q.return_to_scenario) await graph();
    return settle('SUCCEEDED',null,{document_id,workflow_id,node_id,output_port,action,
      returned_to_scenario:returned,...details},true,action==='export'?'downloaded':null);
  } catch {
    const failedStage=stage;
    let clean=!launched;
    if (launched) {
      try {
        await graph();
        clean=true;
      } catch {}
    }
    stage=failedStage;
    if (action==='export' && clean) {
      changed=false;
      return settle('NOT_APPLIED','CHART_EXPORT_FAILED');
    }
    return changed || !clean?settle('AMBIGUOUS',task.uncertain,{},clean):
      settle('NOT_APPLIED','VISUALIZER_PREFLIGHT');
  }
}
