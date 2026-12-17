import {lstatSync,realpathSync,mkdtempSync,linkSync,renameSync,rmSync,rmdirSync} from 'node:fs';
import {basename,dirname,join} from 'node:path';
import {isDeepStrictEqual} from 'node:util';
import {visualizerCardOp} from './visualizer-card.mjs';
import {tableSurface} from './visualizer-table-browser.mjs';
import {makeStudioBrowserCode,makeStudioReceipt,makeStudioVerifyCode,prepareStudioScenario,studioObjectSchema} from './shared-browser.mjs';
import {previewWireSize,USER_PREVIEW_WIRE_BUDGET} from '../user-preview-budget.mjs';
import {layoutSurface,runTableLayout} from './visualizer-table-layout-browser.mjs';
import {
  editFormat,exportPath,downloadTable,tableSignature,readExportSignature,
  openExportParent,openExportStaging,checkExportDirectory,checkExportTarget,
  flagButtons,layoutPlan,formatKeys,validateLayoutRequest,exportWarning,
} from './visualizer-table-layout-helpers.mjs';

const key='visualizer.table_layout';
const uncertain='TABLE_LAYOUT_UNCONFIRMED';
const budget=USER_PREVIEW_WIRE_BUDGET-1000;
const {operation_id,document_id,workflow_id,node_id,output_port,view_guid}=visualizerCardOp.tool.inputSchema.properties;
const identity={document_id,workflow_id,node_id,output_port};
const shape=studioObjectSchema;
const str={type:'string'};
const bool={type:'boolean'};
const count={type:'integer',minimum:0};
const name={...str,minLength:1};
const names={type:'array',items:name,uniqueItems:true};
const optionalFlags=Object.fromEntries(Object.keys(flagButtons).map(flag=>[flag,bool]));
const switches=Object.fromEntries(['show_all','restore_order','unpin_all','reset_format','reset_width',
  'reset_all_formats','reset_all_widths','overwrite','confirm_large_export'].map(flag=>[flag,{...bool,default:false}]));
const formatColumn=shape({
  column:name,width:{oneOf:[{type:'number'},{const:null}]},decimals:{type:'integer'},thousands_separator:bool,
  currency:str,scientific:bool,date_preset:name,custom_mask:name,
  reset_format:switches.reset_format,reset_width:switches.reset_width,
  alignment:str,horizontal_alignment:str,vertical_alignment:str,negative_values_red:bool,
},['column']);
const exportFormat={enum:['xlsx','html']};
const columns=shape({
  hide:names,show:names,show_all:switches.show_all,order:names,restore_order:switches.restore_order,
  pin:names,unpin:names,unpin_all:switches.unpin_all,...optionalFlags,
},[]);
const format=shape({
  columns:{type:'array',items:formatColumn},reset_all_formats:switches.reset_all_formats,
  reset_all_widths:switches.reset_all_widths,restore_order:switches.restore_order,
},[]);
const exported=shape({
  format:exportFormat,destination_path:name,size_bytes:{...count,minimum:1},signature_verified:{const:true},
  format_signature:{enum:['zip_ooxml','html']},
});
const common={...identity,port_guid:view_guid,view_guid,returned_to_scenario:bool,package_saved:{const:false}};
const column=shape({
  name:str,label:str,data_type:count,visible:bool,pinned:bool,order_index:count,width:{oneOf:[{type:'number'},{const:null}]},
  auto_width:bool,use_custom_format:bool,display_format:{oneOf:[str,{const:null}]},sample_result:str,
},['name','label','data_type','visible','pinned','order_index','width','auto_width','use_custom_format','display_format']);
const output={oneOf:[
  shape({...common,flags:shape(optionalFlags),columns:{type:'array',items:column},
    columns_total:count,columns_truncated:bool}),
  shape({...common,export:exported}),
]};
const surface='(rt,state)=>('+layoutSurface+')(rt,state,'+tableSurface+','+layoutPlan+','+editFormat+','
  +JSON.stringify(flagButtons)+','+JSON.stringify(formatKeys)+','+exportWarning+')';
const args=[surface,makeStudioReceipt,downloadTable,tableSignature];

export const visualizerTableLayoutOp={
  tool:{
    name:'dock_visualizer_table_layout',
    description:[
      'Layout, Format and local export for an existing Table (BrowseView) on an active tabular output of a writable prepared Studio 7.4.2 scenario.',
      'Required operation_id, document_id, workflow_id, node_id, output_port and action (read/columns/format/export).',
      'view_guid selects an existing card and is required when the output has multiple Tables. return_to_scenario defaults true.',
      'read returns grid flags and columns (technical name, label, type, visibility, pinning, order, width, auto width, custom format and display format), with a truncation flag and total.',
      'columns:{hide,show,show_all=false,order,restore_order=false,pin,unpin,unpin_all=false,show_row_number,show_record_number,header_word_wrap,show_type_icons,show_nulls}.',
      'Column lists use exact technical names. order is a full permutation of the columns, including hidden ones. Omitted settings persist.',
      'Pinned columns stay on the left. Order and restore_order preserve the requested order within each group.',
      'A new Table starts with # and type icons on, and №, word wrap and null markers off. Keep # or № enabled and keep a visible unpinned data column. Show a field before pinning it.',
      'format:{columns:[{column,width,decimals,thousands_separator,currency,scientific,date_preset,custom_mask,reset_format=false,reset_width=false}],reset_all_formats=false,reset_all_widths=false,restore_order=false}.',
      'Width 0..1000 px. Use 0 or null for automatic width. Standard number options are for Integer/Float; date_preset is an exact Studio DateTime preset such as DD/MM/YYYY.',
      'custom_mask is for Integer/Float or DateTime and is exclusive with standard number options and date_preset. Use reset_format or a custom_mask to clear a currency symbol.',
      'Formatting String/Boolean, alignment and coloring negative values red are unsupported in BrowseView. Format receipts include the sample_result when available.',
      'export:{format:xlsx|html,destination_path,overwrite=false,confirm_large_export=false}. Use .xlsx or .html/.htm in an existing directory inside the real current working directory.',
      'Existing targets require overwrite=true, which accepts regular files only. Warnings above 100 MB or for Excel dimensions require confirm_large_export=true.',
      'Exports the current table and reports absolute destination_path, size_bytes, signature_verified and format_signature. package_saved is always false.',
      'Refusals: VISUALIZER_SCENARIO_REQUIRED, VISUALIZER_VARIABLE_PORT, VISUALIZER_TREE_PORT, VISUALIZER_INACTIVE, VISUALIZER_CARD_NOT_FOUND, VISUALIZER_CARD_REQUIRED, VISUALIZER_FIELD_UNAVAILABLE.',
      'TABLE_LAYOUT_INVALID, TABLE_FORMAT_INVALID, TABLE_FORMAT_UNSUPPORTED, TABLE_EXPORT_PATH_INVALID, TABLE_EXPORT_EXISTS, TABLE_EXPORT_CONFIRMATION_REQUIRED, TABLE_EXPORT_INVALID_SIGNATURE, TABLE_EXPORT_INTERRUPTED, TABLE_LAYOUT_UNCONFIRMED.',
      'Inspect the original operation if its result is unconfirmed.',
    ].join(' '),
    inputSchema:shape({
      operation_id,...identity,view_guid,return_to_scenario:{...bool,default:true},
      action:{enum:['read','columns','format','export']},columns,format,
      export:shape({format:exportFormat,destination_path:str,overwrite:switches.overwrite,
        confirm_large_export:switches.confirm_large_export},['format','destination_path']),
    },['operation_id',...Object.keys(identity),'action']),
    annotations:{readOnlyHint:false,destructiveHint:false,idempotentHint:false,openWorldHint:false},
  },
  action:{action_key:key,revision:'1',capability:key,timeout_ms:120_000,output_schema:output},
  enabled:({userProfile})=>Boolean(userProfile),
  connectionGuard:'in-receipt',
  uncertainCode:uncertain,
  inspectInstruction:'Inspect the original Table layout operation before repeating any change.',
  prepare(request,context) {
    validateLayoutRequest(request);
    const normalized={return_to_scenario:true,...request};
    if (request.export) {
      normalized.export={overwrite:false,confirm_large_export:false,...request.export,
        destination_path:exportPath(request.export)};
    }
    let prepared;
    try {
      prepared=prepareStudioScenario(normalized,context,{extraTask:{actionKey:key,uncertain,budget}});
    } catch (error) {
      throw Error('VISUALIZER_SCENARIO_REQUIRED: prepare the matching writable Studio 7.4.2 scenario',{cause:error});
    }
    if (normalized.export) prepared.exportRoot=realpathSync(process.cwd());
    return prepared;
  },
  browserCode:task=>makeStudioBrowserCode(runTableLayout,task,...args),
  verifyCode:task=>makeStudioVerifyCode(runTableLayout,task,...args),
  beforeExecute(operation) {
    if (!operation.exportRoot) return;
    const target=exportPath(operation.parameters.export,operation.exportRoot);
    const parent=dirname(target);
    const dir=openExportParent(operation.exportRoot,parent);
    operation.exportParent=dir;
    const temp=mkdtempSync(join(dir.ref,'.table-export-'));
    operation.exportTempStat=lstatSync(temp);
    operation.exportTemp=join(parent,basename(temp));
    operation.ownsExportTemp=true;
    checkExportDirectory(dir.ref,parent);
    operation.browserTask.exportStaging=join(operation.exportTemp,'export');
  },
  cleanup(operation) {
    const parent=operation.exportParent;
    if (!parent) return;
    let staging;
    try {
      if (!operation.ownsExportTemp) return;
      if (process.platform!=='linux') checkExportDirectory(parent.ref,parent.ref);
      const temp=join(parent.ref,basename(operation.exportTemp));
      staging=openExportStaging(temp,operation.exportTempStat);
      if (!staging) return;
      // Remove only the download owned by this operation, even if its parent moved.
      rmSync(join(staging.ref,'export'),{force:true});
      rmdirSync(temp);
    } finally {
      operation.ownsExportTemp=false;
      operation.exportParent=null;
      staging?.close();
      parent.close();
    }
  },
  validateDownload(operation,receipt) {
    const {export:e}=receipt.output;
    const q=operation.parameters.export;
    if (!q || receipt.phase!=='downloaded' || receipt.operation_id!==operation.id
      || receipt.output.package_saved!==false || !receipt.cleanup_complete
      || e?.destination_path!==q.destination_path || e?.format!==q.format || e.signature_verified!==true
      || e.format_signature!==(e.format==='xlsx'?'zip_ooxml':'html') || !Number.isSafeInteger(e.size_bytes) || e.size_bytes<1
      || Object.keys(identity).some(k=>receipt.output[k]!==operation.parameters[k])
      || operation.parameters.view_guid && receipt.output.view_guid!==operation.parameters.view_guid
      || receipt.output.returned_to_scenario!==operation.parameters.return_to_scenario)
      throw Error('TABLE_EXPORT_INVALID_SIGNATURE');
  },
  finalize(operation,receipt) {
    if (!operation.exportRoot || receipt.status!=='SUCCEEDED') return receipt;
    operation.exportFinalized=true;
    const verified=()=>({...receipt,phase:'verified',effect_possible:true,
      output:{...receipt.output,export:operation.verifiedExport}});
    if (operation.verifiedExport) return verified();
    this.validateDownload(operation,receipt);
    const q=operation.parameters.export;
    const refuse=code=>makeStudioReceipt({operationId:operation.id},{actionKey:key,status:'NOT_APPLIED',code});
    if (!operation.ownsExportTemp) return refuse('TABLE_EXPORT_INTERRUPTED');
    let dir,staging;
    try {
      const target=exportPath(q,operation.exportRoot);
      const parent=dirname(target);
      dir=openExportParent(operation.exportRoot,parent);
      staging=openExportStaging(join(dir.ref,basename(operation.exportTemp)),operation.exportTempStat);
      if (!staging) return refuse('TABLE_EXPORT_INTERRUPTED');
      const staged=join(staging.ref,'export');
      const stat=lstatSync(staged,{throwIfNoEntry:false});
      if (!stat) return refuse('TABLE_EXPORT_INTERRUPTED');
      if (!stat.isFile() || !readExportSignature(staged,q.format,receipt.output.export.size_bytes))
        return refuse('TABLE_EXPORT_INVALID_SIGNATURE');
      const destRef=join(dir.ref,basename(target));
      checkExportTarget(destRef,q.overwrite);
      checkExportDirectory(staging.ref,operation.exportTemp);
      checkExportDirectory(dir.ref,parent);
      if (q.overwrite) renameSync(staged,destRef);
      else linkSync(staged,destRef);
      operation.verifiedExport={...receipt.output.export,destination_path:target};
    } catch (error) {
      if (error.code==='EEXIST' || error.message==='TABLE_EXPORT_EXISTS') return refuse('TABLE_EXPORT_EXISTS');
      if (error.code==='ENOENT') return refuse('TABLE_EXPORT_INTERRUPTED');
      if (error.message==='TABLE_EXPORT_PATH_INVALID') return refuse(error.message);
      throw error;
    } finally {
      staging?.close();
      dir?.close();
    }
    return verified();
  },
  validateReceipt(operation,receipt) {
    if (receipt.status!=='SUCCEEDED') return;
    const {parameters:q,exportRoot}=operation;
    const r=receipt.output;
    if (r.export && receipt.phase==='downloaded' && operation.transportUncertain===true && !operation.exportFinalized) {
      this.validateDownload(operation,receipt);
      return;
    }
    if (receipt.phase!=='verified' || r.package_saved!==false || Object.keys(identity).some(k=>r[k]!==q[k])
      || q.view_guid && q.view_guid!==r.view_guid || r.returned_to_scenario!==q.return_to_scenario
      || Boolean(r.export)!==(q.action==='export')
      || previewWireSize(receipt)+Buffer.byteLength(JSON.stringify(receipt))>budget)
      throw Error(uncertain);
    if (!r.export) {
      if (r.columns.length>r.columns_total || r.columns_truncated!==(r.columns.length<r.columns_total))
        throw Error(uncertain);
      return;
    }
    const e=r.export;
    if (!isDeepStrictEqual(e,operation.verifiedExport))
      throw Error('TABLE_EXPORT_INVALID_SIGNATURE');
    const parent=dirname(e.destination_path);
    const dir=openExportParent(exportRoot,parent);
    try {
      const destRef=join(dir.ref,basename(e.destination_path));
      const stat=lstatSync(destRef,{throwIfNoEntry:false});
      if (!stat?.isFile() || stat.size!==e.size_bytes || !readExportSignature(destRef,e.format,e.size_bytes))
        throw Error('TABLE_EXPORT_INVALID_SIGNATURE');
      checkExportDirectory(dir.ref,parent);
    } finally {
      dir.close();
    }
  },
};
