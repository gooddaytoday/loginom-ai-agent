import {
  makeStudioBrowserCode,makeStudioReceipt,prepareStudioScenario,studioObjectSchema,
} from './shared-browser.mjs';
import {visualizerCardOp} from './visualizer-card.mjs';
import {
  beforeQualityExport,cleanupQualityExport,downloadQuality,finalizeQualityExport,prepareQualityExport,
} from './visualizer-data-quality-export.mjs';
import {chartManageSurface} from './visualizer-chart-manage-browser.mjs';
import {reportSurface,runChartReport} from './visualizer-chart-reports.mjs';
import {qualityReportSurface,runQualityReport} from './visualizer-data-quality-reports.mjs';
import {qualityManageSurface,runQualityManage} from './visualizer-data-quality-manage-browser.mjs';

const actionKey='visualizer.data_quality.manage', uncertain='DQ_MANAGE_UNCONFIRMED';
const actions=[
  'export','cards_list','card_add','card_rename','card_clone','card_copy','card_cut','card_paste',
  'card_delete','card_delete_all','report_add','report_show','report_rename','report_delete','report_reload',
];
const {operation_id,document_id,workflow_id,node_id,output_port,view_guid}=visualizerCardOp.tool.inputSchema.properties;
const identity={document_id,workflow_id,node_id,output_port};
const shape=studioObjectSchema;
const str={type:'string'}, bool={type:'boolean'}, count={type:'integer',minimum:0};
const list=(items,maxItems)=>({type:'array',items,maxItems});
const guids=list(view_guid,40);
const groupPath=list(str,12);
const cardFields={view_guid,name:str,kind:str};
const card=shape({...cardFields,output_port});
const placement={group_path:groupPath,in_reports:bool};
const listing={cards:list(card,40),cards_total:count,cards_truncated:bool};
const report=shape({report_id:{oneOf:[str,{type:'integer'}]},name:str,kind:str});
const reports={
  ...placement,reports:list(report,40),reports_total:count,reports_truncated:bool,
};
const format={enum:['xlsx','html']};
const target={enum:['summary','discrete','continuous','detail']};
const saveCounts={save:{const:0},save_as:{const:0}};
const noSave={package_saved:{const:false},...saveCounts};
const required={...identity,action:{enum:actions},...noSave,returned_to_scenario:bool};
const payloads={
  export:{view_guid,export:shape({format,target,file_name:str,relative_path:str,size_bytes:{...count,minimum:1},
    format_signature:{enum:['zip_ooxml','html']},
    sha256:{type:'string',pattern:'^[0-9a-f]{64}$'},signature_verified:{const:true},temp_cleaned:{const:true}})},
  cards_list:listing,card_add:{view_guid},card_rename:{view_guid,name:str},card_clone:{view_guid,cloned_view_guid:view_guid},
  card_copy:{view_guids:guids},card_cut:{view_guids:guids},
  card_paste:{target_node_id:node_id,target_output_port:output_port,pasted_view_guids:guids},
  card_delete:{deleted_view_guids:guids},card_delete_all:{deleted_total:count},
  report_add:{view_guid,...placement,already_in_group:bool},
  report_show:{view_guid,...reports},report_rename:{view_guid,...placement,name:str},
  report_delete:{view_guid,...placement,source_card_retained:{const:true}},
  report_reload:{view_guid,...placement,reloaded:{const:true}},
};

function validateBinding({parameters:q},outcome) {
  const r=outcome.output;
  if (Object.keys(identity).some(key=>r[key]!==q[key]) || r.action!==q.action
    || r.package_saved!==false || r.save!==0 || r.save_as!==0
    || r.returned_to_scenario!==q.return_to_scenario || q.view_guid && r.view_guid!==undefined && r.view_guid!==q.view_guid
    || q.name!==undefined && r.name!==q.name || q.action==='card_paste'
      && (r.target_node_id!==q.target_node_id || r.target_output_port!==q.target_output_port)
    || q.group_path && JSON.stringify(r.group_path)!==JSON.stringify(q.group_path))
    throw Error('Data Quality Manage receipt differs from the admitted request');
}

export const visualizerDataQualityManageOp={
  tool:{
    name:'dock_visualizer_data_quality_manage',
    description:[
      'Manage Data Quality cards on an active prepared Studio output. Use view_guid to select among cards with the same name.',
      'cards_list, card_add, card_rename(name), card_clone, card_copy, card_cut, card_paste(target_node_id,target_output_port), card_delete, card_delete_all.',
      'report_add, report_show, report_rename(name), report_delete, report_reload accept group_path.',
      'export(format:xlsx/html, target:summary/discrete/continuous/detail) writes artifacts/data-quality-exports.',
      'Use field and metric together for detail selection. create_groups, calculate_if_needed and return_to_scenario default true. No Save.',
      'See references/studio/visualizer-data-quality-manage.md.',
    ].join(' '),
    inputSchema:shape({
      operation_id,...identity,action:{enum:actions},view_guid,view_guids:{...guids,minItems:1},
      name:str,format,target:{...target,default:'summary'},file_name:str,
      overwrite:{...bool,default:false},calculate_if_needed:{...bool,default:true},field:str,metric:str,
      target_node_id:node_id,target_output_port:output_port,
      group_path:groupPath,create_groups:{...bool,default:true},return_to_scenario:{...bool,default:true},
    },['operation_id',...Object.keys(identity),'action']),
    annotations:{readOnlyHint:false,destructiveHint:true,idempotentHint:false,openWorldHint:false},
  },
  action:{action_key:actionKey,revision:'1',capability:actionKey,timeout_ms:75_000,
    output_schema:{oneOf:actions.map(action=>shape({...required,action:{const:action},...payloads[action]}))}},
  enabled:({userProfile})=>Boolean(userProfile),
  connectionGuard:'in-receipt',
  uncertainCode:uncertain,
  inspectInstruction:'Inspect the original Data Quality Manage operation before retrying.',
  prepare(request,context) {
    const {action,name,group_path,view_guids}=request;
    const exporting=action==='export';
    const multi=['card_copy','card_cut','card_delete'].includes(action);
    const allowed={
      name:action.endsWith('_rename'),format:exporting,file_name:exporting,target:exporting,
      overwrite:exporting,calculate_if_needed:exporting,field:exporting,metric:exporting,
      target_node_id:action==='card_paste',target_output_port:action==='card_paste',
      group_path:action.startsWith('report_'),create_groups:action==='report_add',
      view_guids:multi,view_guid:!['cards_list','card_add','card_paste','card_delete_all'].includes(action),
    };
    for (const [field,applies] of Object.entries(allowed))
      if (!applies && Object.hasOwn(request,field)) throw Error('Invalid parameter for '+action+': '+field);
    if (view_guids && (request.view_guid || new Set(view_guids).size!==view_guids.length))
      throw Error('Supply unique view_guids or one view_guid.');
    if (allowed.name && (!name?.trim() || name.trim().length>200)) throw Error('DQ_CARD_NAME_INVALID');
    if (group_path?.some(part=>!part.trim() || part.trim().length>120)) throw Error('DQ_REPORT_GROUP_INVALID');

    const normalized={return_to_scenario:true,...request};
    if (exporting) {
      normalized.target??='summary';
      normalized.calculate_if_needed??=true;
      normalized.overwrite??=false;
      if (!request.format) throw Error('DQ_EXPORT_UNAVAILABLE: supply format xlsx or html');
      if ((request.field!==undefined || request.metric!==undefined)
        && (normalized.target!=='detail' || !request.field?.trim() || !request.metric?.trim()
          || request.field.length>200 || request.metric.length>120))
        throw Error('DQ_EXPORT_UNAVAILABLE: detail selection requires both field and metric');
    }
    if (allowed.name) normalized.name=name.trim();
    if (group_path) normalized.group_path=group_path.map(part=>part.trim());
    if (action==='report_add') {
      normalized.create_groups??=true;
      normalized.group_path??=[];
    }
    if (action==='card_paste') {
      normalized.target_node_id??=request.node_id;
      normalized.target_output_port??=request.output_port;
    }
    let prepared;
    try {
      prepared=prepareStudioScenario(normalized,context,{extraTask:{actionKey,uncertain}});
    } catch (error) {
      throw Error('VISUALIZER_SCENARIO_REQUIRED',{cause:error});
    }
    if (exporting) {
      prepared.exportPaths=prepareQualityExport(normalized,context.studioWorkspace.metadata);
      const {tempDownloadPath,fileName}=prepared.exportPaths;
      Object.assign(prepared.browserTask,{tempDownloadPath,fileName});
    }
    return prepared;
  },
  browserCode:task=>makeStudioBrowserCode(runQualityManage,task,qualityManageSurface,chartManageSurface,
    qualityReportSurface,reportSurface,runChartReport,runQualityReport,downloadQuality,makeStudioReceipt,boundListing),
  beforeExecute:beforeQualityExport,
  finalize:finalizeQualityExport,
  cleanup:cleanupQualityExport,
  validateDownload(operation,outcome) {
    validateBinding(operation,outcome);
    const r=outcome.output.export;
    if (outcome.phase!=='downloaded' || outcome.operation_id!==operation.id || outcome.action_key!==actionKey
      || outcome.action_revision!=='1' || !outcome.cleanup_complete || !outcome.effect_possible
      || !r || r.format!==operation.parameters.format || r.file_name!==operation.exportPaths.fileName
      || r.target!==operation.parameters.target) throw Error('DQ_EXPORT_FAILED');
  },
  validateReceipt(operation,outcome) {
    if (outcome.status!=='SUCCEEDED') return;
    validateBinding(operation,outcome);
    if (outcome.phase!=='verified' || operation.exportPaths
      && (!operation.verifiedExport || JSON.stringify(outcome.output.export)!==JSON.stringify(operation.verifiedExport)))
      throw Error('Data Quality Manage result has not been verified');
  },
};

function boundListing(prefix,rows) {
  const visible=[];
  // Bound both row count and escaped text before returning through the MCP wrapper.
  let budget=1800;
  for (const row of rows.slice(0,40)) {
    const cost=JSON.stringify(row).length*3;
    if (cost>budget) break;
    budget-=cost;
    visible.push(row);
  }
  return {[prefix]:visible,[prefix+'_total']:rows.length,[prefix+'_truncated']:visible.length!==rows.length};
}
