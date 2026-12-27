import {visualizerCardOp} from './visualizer-card.mjs';
import {studioObjectSchema,prepareStudioScenario,makeStudioBrowserCode,makeStudioVerifyCode,makeStudioReceipt} from './shared-browser.mjs';
import {tableSurface} from './visualizer-table-browser.mjs';
import {detailSurface,runTableDetail} from './visualizer-table-detail-browser.mjs';
import {previewWireSize,USER_PREVIEW_WIRE_BUDGET} from '../user-preview-budget.mjs';

const key='visualizer.table.detail';
const uncertain='TABLE_DETAIL_UNCONFIRMED';
const budget=USER_PREVIEW_WIRE_BUDGET-1000;
const {operation_id,document_id,workflow_id,node_id,output_port,view_guid}=visualizerCardOp.tool.inputSchema.properties;
const identity={document_id,workflow_id,node_id,output_port};
const shape=studioObjectSchema;
const bool={type:'boolean'}, str={type:'string'};
const count={type:'integer',minimum:0};
const row={type:'integer',minimum:1};
const name={...str,minLength:1};
const surface={enum:['grid','detail'],default:'grid'};
const actions={enum:['read','configure','go_to_row','copy_cell']};
const inputSchema=shape({
  operation_id,...identity,view_guid,return_to_scenario:{...bool,default:true},action:actions,
  open:bool,show_labels:bool,show_names:bool,
  move_field:shape({column:name,direction:{enum:['up','down']},steps:{...row,maximum:50,default:1}},['column','direction']),
  row:{type:'integer',description:'One-based row number; required when action is "go_to_row".'},
  open_detail:bool,
  column:{...name,description:'Exact visible column name; required when action is "copy_cell".'},
  surface,
},['operation_id',...Object.keys(identity),'action']);
const common={...identity,port_guid:view_guid,view_guid,returned_to_scenario:bool,package_saved:{const:false}};
const panel={
  open:bool,show_labels:bool,show_names:bool,row_count:count,selected_row:{oneOf:[row,{const:null}]},
  rows:{type:'array',items:shape({
    kind:{enum:['row_number','record_number','field']},name,label:str,display_value:str,is_null:bool,value_truncated:bool,
  })},
  rows_total:count,rows_truncated:bool,
};
const output_schema={oneOf:[
  shape({...common,...panel}),
  shape({...common,...panel,field_order:{type:'array',items:name},moved:bool}),
  shape({...common,surface,row_index:row,column:name,label:str,display_text:str,copied_text:str,is_null:bool,value_truncated:bool}),
]};
const browserSurface='(rt,state)=>('+detailSurface+')(rt,state,'+tableSurface+')';
const args=[browserSurface,makeStudioReceipt];

export const visualizerTableDetailOp={
  tool:{
    name:'dock_visualizer_table_detail',
    description:[
      'Work with an existing Table (BrowseView) in a writable prepared Studio 7.4.2 scenario.',
      'Use view_guid when the output has multiple Tables. return_to_scenario defaults to true.',
      'read returns the Details panel settings, selected row and display values.',
      'configure accepts open, show_labels, show_names and move_field:{column,direction,steps=1}. Keep labels or names visible.',
      'go_to_row uses a one-based row in the current table and can open the panel with open_detail:true.',
      'copy_cell uses an exact visible column name, optional one-based row and surface grid (default) or detail (panel open).',
      'Display and copied text are limited to 512 characters. is_null distinguishes null from an empty string.',
      'package_saved is always false. Inspect an unconfirmed operation before repeating any change.',
    ].join(' '),
    inputSchema,
    annotations:{readOnlyHint:false,destructiveHint:false,idempotentHint:false,openWorldHint:false},
  },
  action:{action_key:key,revision:'1',capability:key,timeout_ms:120_000,output_schema},
  enabled:({userProfile})=>Boolean(userProfile),
  connectionGuard:'in-receipt',
  uncertainCode:uncertain,
  inspectInstruction:'Inspect the original Table details operation before repeating any change.',
  prepare(request,context) {
    if (request.action==='go_to_row' && !Number.isInteger(request.row))
      throw Error('TABLE_DETAIL_ARGUMENTS: go_to_row requires row');
    if (request.action==='copy_cell' && (typeof request.column!=='string' || !request.column.length))
      throw Error('TABLE_DETAIL_ARGUMENTS: copy_cell requires column');
    try {
      return prepareStudioScenario({return_to_scenario:true,...request},context,{
        headlessOnly:request.action==='copy_cell',extraTask:{actionKey:key,uncertain,budget},
      });
    } catch (error) {
      if (error.message==='This Studio operation requires an isolated headless CLI browser') throw error;
      throw Error('VISUALIZER_SCENARIO_REQUIRED: prepare the matching writable Studio 7.4.2 scenario',{cause:error});
    }
  },
  browserCode:task=>makeStudioBrowserCode(runTableDetail,task,...args),
  verifyCode:task=>makeStudioVerifyCode(runTableDetail,task,...args),
  validateReceipt({parameters:q},receipt) {
    if (receipt.status!=='SUCCEEDED') return;
    const r=receipt.output;
    if (receipt.phase!=='verified' || !receipt.cleanup_complete || r.package_saved!==false
      || Object.keys(identity).some(k=>r[k]!==q[k]) || q.view_guid && q.view_guid!==r.view_guid
      || r.returned_to_scenario!==q.return_to_scenario
      || previewWireSize(receipt)+Buffer.byteLength(JSON.stringify(receipt))>budget)
      throw Error(uncertain);
    if (q.action==='copy_cell') {
      if (r.surface!==(q.surface??'grid') || r.column!==q.column || q.row!==undefined && r.row_index!==q.row)
        throw Error(uncertain);
      return;
    }
    if (!r.rows || r.rows.length>r.rows_total || r.rows_truncated!==(r.rows.length<r.rows_total)
      || r.selected_row!==null && r.selected_row>r.row_count
      || q.action==='go_to_row' && (r.selected_row!==q.row || q.open_detail===true && !r.open)
      || q.action==='configure' && (!r.field_order || ['open','show_labels','show_names']
        .some(flag=>q[flag]!==undefined && q[flag]!==r[flag])))
      throw Error(uncertain);
  },
};
