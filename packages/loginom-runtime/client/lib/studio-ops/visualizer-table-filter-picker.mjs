import {FILTER_OPERATORS,validateFilterValue} from '../filter-parameters.mjs';
import {
  makeStudioBrowserCode,makeStudioReceipt,makeStudioVerifyCode,prepareStudioScenario,studioObjectSchema,
} from './shared-browser.mjs';
import {visualizerCardOp} from './visualizer-card.mjs';
import {tableSurface} from './visualizer-table-browser.mjs';
import {sameFilterGroups,tableFilter} from './visualizer-table-helpers.mjs';
import {pickerSurface,runTableFilterPicker} from './visualizer-table-filter-picker-browser.mjs';

const key='visualizer.table.filter_picker';
const uncertain='TABLE_FILTER_PICKER_UNCONFIRMED';
const operators=['<','<=','>','>=','<>','contains','not_contains','starts_with','not_starts_with','ends_with','not_ends_with'];
const {operation_id,document_id,workflow_id,node_id,output_port,view_guid}=visualizerCardOp.tool.inputSchema.properties;
const identity={document_id,workflow_id,node_id,output_port,view_guid};
const args=[
  '(rt,state)=>('+pickerSurface+')(rt,state,'+tableSurface+','+tableFilter+','+sameFilterGroups+')',
  makeStudioReceipt,sameFilterGroups,
];
const shape=studioObjectSchema;
const str={type:'string'}, bool={type:'boolean'};
const condition={
  field:{...str,minLength:1,maxLength:200},operator:{enum:operators},value:{...str,maxLength:256},
  case_sensitive:{...bool,default:false},
};

export const visualizerTableFilterPickerOp={
  tool:{
    name:'dock_visualizer_table_filter_picker',
    description:'Apply one Table filter by clicking an exact, case-sensitive string Value in the cell dropdown. '
      +'Requires the existing Table view_guid and a prepared writable scenario. Existing conditions require replace_existing:true, '
      +'which explicitly replaces the entire filter, including disabled conditions. case_sensitive sets the predicate, not the picker match. '
      +'Returns the applied condition, row count and a bounded preview, then returns to the scenario. Never saves the package.',
    inputSchema:shape({operation_id,...identity,...condition,replace_existing:{...bool,default:false}},
      ['operation_id',...Object.keys(identity),'field','operator','value']),
    annotations:{readOnlyHint:false,destructiveHint:true,idempotentHint:false,openWorldHint:false},
  },
  action:{action_key:key,capability:key,revision:'1',timeout_ms:90_000,output_schema:shape({
    ...identity,port_guid:view_guid,condition:shape(condition),row_count:{type:'integer',minimum:0},
    page:{type:'integer',minimum:1},columns:{type:'array',items:str,maxItems:6},
    rows:{type:'array',items:{type:'array',items:{oneOf:[str,{const:null}]},maxItems:6},maxItems:6},
    preview_truncated:bool,returned_to_scenario:{const:true},package_saved:{const:false},
  })},
  mutates_package:true,
  enabled:({userProfile})=>Boolean(userProfile),
  connectionGuard:'in-receipt',
  uncertainCode:uncertain,
  inspectInstruction:'Inspect the original Table filter picker operation before repeating any change.',
  prepare(request,context) {
    validateFilterValue(request.value,'string');
    return prepareStudioScenario({
      case_sensitive:false,replace_existing:false,...request,max_rows:6,max_columns:6,return_to_scenario:true,
    },context,{extraTask:{actionKey:key,uncertain,operators:FILTER_OPERATORS}});
  },
  browserCode:task=>makeStudioBrowserCode(runTableFilterPicker,task,...args),
  verifyCode:task=>makeStudioVerifyCode(runTableFilterPicker,task,...args),
  validateReceipt({parameters:q},receipt) {
    if (receipt.status!=='SUCCEEDED') return;
    const r=receipt.output;
    if (receipt.phase!=='verified' || !receipt.effect_possible || !receipt.cleanup_complete || r.package_saved!==false
      || Object.keys(identity).some(name=>q[name]!==r[name])
      || !sameFilterGroups([[r.condition]],[[q]])
      || r.rows.length>r.row_count || r.rows.some(row=>row.length!==r.columns.length))
      throw Error(uncertain);
  },
};
