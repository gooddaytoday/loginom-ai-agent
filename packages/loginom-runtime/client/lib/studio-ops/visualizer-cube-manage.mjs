import {
  makeStudioBrowserCode,makeStudioReceipt,prepareStudioScenario,studioObjectSchema,
} from './shared-browser.mjs';
import {visualizerCardOp} from './visualizer-card.mjs';
import {
  beforeCubeExport, cleanupCubeExport, cubeExportFilePattern, cubeExportFormats, cubeExportMaxSize,
  downloadCubeExport, finalizeCubeExport, prepareCubeExport, validateCubeExport,
} from './visualizer-cube-export.mjs';
import {chartManageSurface} from './visualizer-chart-manage-browser.mjs';
import {reportSurface, runChartReport} from './visualizer-chart-reports.mjs';
import {cubeManageSteps, runCubeManage} from './visualizer-cube-manage-browser.mjs';
import {cubeReportSteps, runCubeReport} from './visualizer-cube-reports.mjs';
import {CUBE_LAYOUT_TOOL, visualizerCubeLayoutOp} from './visualizer-cube-layout.mjs';
import {cubeLayoutSurface} from './visualizer-cube-layout-browser.mjs';
import {normalizeCubeHeaderId, readCubeMatrix, trimCubeMatrix} from './visualizer-cube-layout-helpers.mjs';
import {boundCubeReceipt} from './visualizer-cube-common.mjs';
import {USER_PREVIEW_WIRE_BUDGET} from '../user-preview-budget.mjs';

const actionKey='visualizer.cube.manage', uncertain='CUBE_MANAGE_UNCONFIRMED';
const actions=[
  'export','cards_list','card_rename','card_clone','card_copy','card_cut','card_paste',
  'card_delete','card_delete_all','report_add','report_show','report_open','report_rename','report_delete','report_reload',
];
const {operation_id,document_id,workflow_id,node_id,output_port,view_guid}=visualizerCardOp.tool.inputSchema.properties;
const identity={document_id,workflow_id,node_id,output_port};
const shape=studioObjectSchema;
const str={type:'string'}, bool={type:'boolean'}, count={type:'integer',minimum:0};
const list=(items,maxItems)=>({type:'array',items,...(maxItems === undefined ? {} : {maxItems})});
const guids=list(view_guid,40);
const groupPath=list({type:'string',minLength:1,maxLength:120},12);
const cardFields={view_guid,name:str,kind:str};
const card=shape({...cardFields,output_port});
const placement={group_path:groupPath,in_reports:bool};
const listing={cards:list(card,40),cards_total:count,cards_truncated:bool};
const report=shape({report_id:{oneOf:[str,{type:'integer'}]},name:str,kind:str});
const reports={
  ...placement,reports:list(report,40),reports_total:count,reports_truncated:bool,
};
const format={enum:cubeExportFormats};
const {max_rows,max_cols}=CUBE_LAYOUT_TOOL.inputSchema.properties;
const {matrix}=visualizerCubeLayoutOp.action.output_schema.properties;
const required={...identity,action:{enum:actions},package_saved:{const:false},returned_to_scenario:bool};
const payloads={
  export:{view_guid,export:shape({format,file_name:str,relative_path:str,size_bytes:{...count,minimum:1,maximum:cubeExportMaxSize},repeat_headers:bool,
    sha256:{type:'string',pattern:'^[0-9a-f]{64}$'},signature_verified:{const:true},temp_cleaned:{const:true}})},
  cards_list:listing,card_rename:{view_guid,name:str},card_clone:{view_guid,cloned_view_guid:view_guid},
  card_copy:{view_guids:guids},card_cut:{view_guids:guids},
  card_paste:{target_node_id:node_id,target_output_port:output_port,pasted_view_guids:guids},
  card_delete:{deleted_view_guids:guids},card_delete_all:{deleted_total:count},
  report_add:{view_guid,...placement,already_in_group:bool},
  report_show:{view_guid,...reports},
  report_open:{view_guid,...placement,axes:shape({rows:list(str),columns:list(str),filters:list(str)}),matrix},
  report_rename:{view_guid,...placement,name:str},
  report_delete:{view_guid,...placement,source_card_retained:{const:true}},
  report_reload:{view_guid,...placement,reloaded:{const:true}},
};

function validateBinding({parameters:q},outcome) {
  const r=outcome.output;
  if (Object.keys(identity).some(key=>r[key]!==q[key]) || r.action!==q.action || r.package_saved!==false
    || r.returned_to_scenario!==q.return_to_scenario || q.view_guid && r.view_guid!==undefined && r.view_guid!==q.view_guid
    || q.name!==undefined && r.name!==q.name || q.action==='card_paste'
      && (r.target_node_id!==q.target_node_id || r.target_output_port!==q.target_output_port)
    || q.group_path && JSON.stringify(r.group_path)!==JSON.stringify(q.group_path))
    throw Error('Cube Manage receipt differs from the admitted request');
}

const codes = [
  'VISUALIZER_CARD_NOT_FOUND', 'VISUALIZER_CARD_REQUIRED', 'VISUALIZER_INCOMPATIBLE_OUTPUT',
  'VISUALIZER_PREFLIGHT', 'CUBE_CLIPBOARD_EMPTY', 'CUBE_CARD_NAME_INVALID', 'CUBE_EXPORT_UNAVAILABLE',
  'CUBE_EXPORT_FAILED', 'CUBE_EXPORT_INTERRUPTED', 'CUBE_EXPORT_INVALID_SIGNATURE',
  'CUBE_EXPORT_FILE_NAME_INVALID', 'CUBE_EXPORT_FORMAT_INVALID', 'CUBE_EXPORT_DIRECTORY_INVALID',
  'CUBE_REPORT_GROUP_INVALID', 'CUBE_REPORT_GROUP_NOT_FOUND', 'CUBE_REPORT_GROUP_CONFLICT',
  'CUBE_REPORT_NOT_FOUND', 'CUBE_REPORT_SHARED_AXES', uncertain,
];

const inputSchema = shape({
  operation_id, ...identity, action:{enum:actions}, view_guid, view_guids:{...guids,minItems:1},
  name:{type:'string',minLength:1,maxLength:200}, format, file_name:{type:'string',pattern:cubeExportFilePattern},
  target_node_id:node_id, target_output_port:output_port,
  transpose:{...bool,default:false,description:'Swap the shared axes of the report and its source Cube.'},
  preserve_source_axes:{...bool,description:'Set true if the source Cube axes must stay unchanged. Refuses transpose before any browser action.'},
  max_rows, max_cols,
  group_path:groupPath, create_groups:{...bool,default:true}, return_to_scenario:{...bool,default:true},
}, ['operation_id', ...Object.keys(identity), 'action']);

export const visualizerCubeManageOp={
  tool:{
    name:'dock_visualizer_cube_manage',
    description: [
      'Studio 7.4.2 Cube. Supply operation_id, document_id, workflow_id, node_id, output_port.',
      'cards_list (≤40), card_rename(name), card_clone, card_copy, card_cut, card_delete, card_delete_all.',
      'Use view_guid or the only Cube. Copy/cut/delete allow view_guids (1–40).',
      'card_paste(target_node_id,target_output_port).',
      'report_add, report_show, report_rename(name), report_delete, report_reload (group_path, up to 12 names).',
      'report_open opens the placed Cube report (group_path), returning axes and a bounded matrix (max_rows, max_cols).',
      'Before calling report_open with transpose: true, tell the user that Studio swaps the axes of both the report and its source Cube with the same view_guid.',
      'After the warning, proceed with an explicitly requested transpose.',
      'If the user asks to keep the source axes unchanged, refuse to transpose. preserve_source_axes: true rejects transpose: true with CUBE_REPORT_SHARED_AXES.',
      'create_groups and return_to_scenario default true. No Save.',
      'export(format=xlsx/html,file_name,25 MiB,artifacts/cube-exports).',
      codes.join(', '),
    ].join(' '),
    inputSchema:{...inputSchema,description:'transpose, preserve_source_axes, max_rows and max_cols apply to report_open. Refusals: '+codes.join(', ')},
    annotations:{readOnlyHint:false,destructiveHint:true,idempotentHint:false,openWorldHint:false},
  },
  action:{action_key:actionKey,revision:'1',capability:actionKey,timeout_ms:75_000,
    output_schema:{oneOf:actions.map(action=>shape({...required,action:{const:action},...payloads[action]}))}},
  enabled:({userProfile})=>Boolean(userProfile),
  connectionGuard:'in-receipt',
  uncertainCode:uncertain,
  inspectInstruction:'Inspect the original Cube Manage operation before retrying.',
  prepare(request,context) {
    const {action,name,group_path,view_guids}=request;
    const multi=['card_copy','card_cut','card_delete'].includes(action);
    const allowed={
      name:action.endsWith('_rename'),format:action==='export',file_name:action==='export',
      target_node_id:action==='card_paste',target_output_port:action==='card_paste',
      group_path:action.startsWith('report_'),create_groups:action==='report_add',
      transpose:action==='report_open',preserve_source_axes:action==='report_open',
      max_rows:action==='report_open',max_cols:action==='report_open',
      view_guids:multi,view_guid:!['cards_list','card_paste','card_delete_all'].includes(action),
    };
    for (const [field,applies] of Object.entries(allowed))
      if (!applies && Object.hasOwn(request,field)) throw Error('Invalid parameter for '+action+': '+field);
    if (view_guids && (request.view_guid || new Set(view_guids).size!==view_guids.length))
      throw Error('Supply unique view_guids or one view_guid.');
    if (allowed.name && (!name?.trim() || name.trim().length>200)) throw Error('CUBE_CARD_NAME_INVALID');
    if (group_path?.some(part=>!part.trim() || part.trim().length>120)) throw Error('CUBE_REPORT_GROUP_INVALID');

    const normalized={return_to_scenario:true,...request};
    if (allowed.name) normalized.name=name.trim();
    if (group_path) normalized.group_path=group_path.map(part=>part.trim());
    if (action==='report_add') {
      normalized.create_groups??=true;
      normalized.group_path??=[];
    }
    if (action==='report_open') {
      if (request.transpose && request.preserve_source_axes)
        throw Error('CUBE_REPORT_SHARED_AXES: Transposing the report also changes the source Cube axes.');
      normalized.transpose??=false;
      normalized.max_rows??=max_rows.default;
      normalized.max_cols??=max_cols.default;
    }
    if (action==='card_paste') {
      normalized.target_node_id??=request.node_id;
      normalized.target_output_port??=request.output_port;
    }
    let prepared;
    try {
      prepared=prepareStudioScenario(normalized,context,{extraTask:{actionKey,uncertain}});
    } catch {
      throw Error('VISUALIZER_PREFLIGHT');
    }
    if (action==='export') {
      prepared.exportPaths=prepareCubeExport(normalized,context.studioWorkspace.metadata);
      const {tempDownloadPath,fileName}=prepared.exportPaths;
      Object.assign(prepared.browserTask,{tempDownloadPath,fileName});
    }
    return prepared;
  },
  browserCode:task=>makeStudioBrowserCode(runCubeManage,task,chartManageSurface,cubeManageSteps,
    reportSurface,cubeReportSteps,runChartReport,runCubeReport,downloadCubeExport,makeStudioReceipt,
    cubeLayoutSurface,readCubeMatrix,normalizeCubeHeaderId,boundCubeReceipt,trimCubeMatrix,USER_PREVIEW_WIRE_BUDGET),
  beforeExecute:beforeCubeExport,
  finalize:finalizeCubeExport,
  cleanup:cleanupCubeExport,
  validateDownload(operation,outcome) {
    validateBinding(operation,outcome);
    const r=outcome.output.export;
    if (outcome.phase!=='downloaded' || outcome.operation_id!==operation.id || outcome.action_key!==actionKey
      || outcome.action_revision!=='1' || !outcome.cleanup_complete || !outcome.effect_possible
      || !r || r.format!==operation.parameters.format || r.file_name!==operation.exportPaths.fileName
      || typeof r.repeat_headers!=='boolean' || Object.keys(r).length!==3) throw Error('Cube browser download receipt differs');
  },
  validateReceipt(operation,outcome) {
    if (outcome.status!=='SUCCEEDED') return;
    validateBinding(operation,outcome);
    if (outcome.phase!=='verified' || !outcome.cleanup_complete)
      throw Error(uncertain);
    if (operation.exportPaths) validateCubeExport(operation,outcome.output.export);
  },
};
