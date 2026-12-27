import {closeSync,linkSync,lstatSync,mkdirSync,renameSync,rmSync,unlinkSync} from 'node:fs';
import {basename,join} from 'node:path';
import {isDeepStrictEqual} from 'node:util';
import {visualizerCardOp} from './visualizer-card.mjs';
import {tableSurface} from './visualizer-table-browser.mjs';
import {makeStudioBrowserCode,makeStudioReceipt,makeStudioVerifyCode,prepareStudioScenario,studioObjectSchema} from './shared-browser.mjs';
import {previewWireSize,USER_PREVIEW_WIRE_BUDGET} from '../user-preview-budget.mjs';
import {layoutSurface,runTableLayout} from './visualizer-table-layout-browser.mjs';
import {
  editFormat,previewFormatSample,prepareTableExport,downloadTable,tableSignature,readExportEvidence,tableExportError,
  openTableExportDirectory,requireExportDirectory,checkExportTarget,checkExportDirectory,openExportFile,checkExportEvidence,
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
const switches=Object.fromEntries(['show_all','hide_all','restore_order','unpin_all','reset_format','reset_width',
  'reset_all_formats','reset_all_widths','overwrite','confirm_large_export'].map(flag=>[flag,{...bool,default:false}]));
const formatColumn=shape({
  column:name,width:{oneOf:[{type:'number'},{const:null}]},decimals:{type:'integer'},thousands_separator:bool,
  currency:str,scientific:bool,date_preset:name,custom_mask:name,sample_value:{oneOf:[name,{type:'number'}]},
  reset_format:switches.reset_format,reset_width:switches.reset_width,
  alignment:str,horizontal_alignment:str,vertical_alignment:str,negative_values_red:bool,
},['column']);
const exportFormat={enum:['xlsx','html']};
const columns=shape({
  hide:names,show:names,show_all:switches.show_all,hide_all:switches.hide_all,order:names,restore_order:switches.restore_order,
  pin:names,unpin:names,unpin_all:switches.unpin_all,...optionalFlags,
},[]);
const format=shape({
  columns:{type:'array',items:formatColumn},reset_all_formats:switches.reset_all_formats,
  reset_all_widths:switches.reset_all_widths,restore_order:switches.restore_order,
},[]);
const downloaded={
  format:exportFormat,file_name:name,size_bytes:{...count,minimum:1},
  signature_verified:{const:true},format_signature:{enum:['zip_ooxml','html']},
};
// Recovery validates the browser's downloaded receipt before host publication.
const exported={oneOf:[shape(downloaded),shape({...downloaded,
  relative_path:name,sha256:{...str,pattern:'^[a-f0-9]{64}$'},temp_cleaned:{const:true},
})]};
const common={...identity,port_guid:view_guid,view_guid,returned_to_scenario:bool,package_saved:{const:false}};
const column=shape({
  name:str,label:str,data_type:count,visible:bool,pinned:bool,order_index:count,width:{oneOf:[{type:'number'},{const:null}]},
  auto_width:bool,use_custom_format:bool,display_format:{oneOf:[str,{const:null}]},sample_value:str,sample_result:str,
},['name','label','data_type','visible','pinned','order_index','width','auto_width','use_custom_format','display_format']);
const output={oneOf:[
  shape({...common,applied:bool,flags:shape(optionalFlags),columns:{type:'array',items:column},
    columns_total:count,columns_truncated:bool},[...Object.keys(common),'flags','columns','columns_total','columns_truncated']),
  shape({...common,export:exported}),
]};
const surface='(rt,state)=>('+layoutSurface+')(rt,state,'+tableSurface+','+layoutPlan+','+editFormat+','+previewFormatSample+','
  +JSON.stringify(flagButtons)+','+JSON.stringify(formatKeys)+','+exportWarning+')';
const args=[surface,makeStudioReceipt,downloadTable,tableSignature];

function withExportDirectory(paths,run) {
  try {
    const dir=openTableExportDirectory(paths);
    try { return run(dir.ref); }
    finally { dir.close(); }
  } catch (error) {
    throw tableExportError(error,uncertain);
  }
}

export const visualizerTableLayoutOp={
  tool:{
    name:'dock_visualizer_table_layout',
    description:[
      'Layout, Format and local export for an existing Table (BrowseView) on an active tabular output of a writable prepared Studio 7.4.2 scenario.',
      'Required operation_id, document_id, workflow_id, node_id, output_port and action (read/columns/format/export).',
      'view_guid selects an existing card and is required when the output has multiple Tables. return_to_scenario defaults true.',
      'read returns grid flags and columns (technical name, label, type, visibility, pinning, order, width, auto width, custom format and display format), with a truncation flag and total.',
      'columns:{hide,show,show_all=false,hide_all=false,order,restore_order=false,pin,unpin,unpin_all=false,show_row_number,show_record_number,header_word_wrap,show_type_icons,show_nulls}.',
      'Column lists use exact technical names. order is a full permutation of the columns, including hidden ones. Omitted settings persist.',
      'Pinned columns stay on the left. Order and restore_order preserve the requested order within each group.',
      'A new Table starts with # and type icons on, and №, word wrap and null markers off. Keep # or № enabled. Hiding all data columns is allowed when none remain pinned; otherwise keep a visible unpinned data column and show a field before pinning it.',
      'apply (columns/format only, default true): false stages Format-dialog changes (hide/show/show_all/hide_all/order/restore_order or format), previews samples, cancels and verifies live state is unchanged.',
      'format:{columns:[{column,width,decimals,thousands_separator,currency,scientific,date_preset,custom_mask,sample_value,reset_format=false,reset_width=false}],reset_all_formats=false,reset_all_widths=false,restore_order=false}.',
      'Width 0..1000 px. Use 0 or null for automatic width. Standard number options are for Integer/Float; date_preset is an exact Studio DateTime preset such as DD/MM/YYYY.',
      'custom_mask is for Integer/Float or DateTime and is exclusive with standard number options and date_preset. Use reset_format or a custom_mask to clear a currency symbol.',
      'Formatting String/Boolean, alignment and coloring negative values red are unsupported in BrowseView. sample_value tests Integer/Float/DateTime in edtSampleSource; receipts include sample_value and sample_result when available.',
      'export:{format:xlsx|html,file_name="table",overwrite=false,confirm_large_export=false}. Writes only to artifacts/table-exports/.',
      'file_name: 1–64 ASCII letters, digits, dots, underscores or hyphens, with no leading dot or consecutive dots. Use a matching .xlsx or .html/.htm extension, or omit it.',
      'Existing targets require overwrite=true, which accepts regular files only. Warnings above 100 MB or for Excel dimensions require confirm_large_export=true.',
      'Exports the current table and reports file_name, relative_path (relative to artifacts), size_bytes, sha256, signature_verified, format_signature and temp_cleaned. package_saved is always false.',
      'Refusals: VISUALIZER_SCENARIO_REQUIRED, VISUALIZER_VARIABLE_PORT, VISUALIZER_TREE_PORT, VISUALIZER_INACTIVE, VISUALIZER_CARD_NOT_FOUND, VISUALIZER_CARD_REQUIRED, VISUALIZER_FIELD_UNAVAILABLE.',
      'TABLE_LAYOUT_INVALID, TABLE_FORMAT_INVALID, TABLE_FORMAT_UNSUPPORTED, TABLE_EXPORT_FILE_NAME_INVALID, TABLE_EXPORT_DIRECTORY_INVALID, TABLE_EXPORT_EXISTS, TABLE_EXPORT_CONFIRMATION_REQUIRED, TABLE_EXPORT_INVALID_SIGNATURE, TABLE_EXPORT_INTERRUPTED, TABLE_LAYOUT_UNCONFIRMED.',
      'Inspect the original operation if its result is unconfirmed.',
    ].join(' '),
    inputSchema:shape({
      operation_id,...identity,view_guid,return_to_scenario:{...bool,default:true},
      action:{enum:['read','columns','format','export']},apply:{...bool,default:true},columns,format,
      export:shape({format:exportFormat,file_name:str,overwrite:switches.overwrite,
        confirm_large_export:switches.confirm_large_export},['format']),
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
    const normalized={return_to_scenario:true,
      ...(request.action==='columns' || request.action==='format'?{apply:true}:{}),...request};
    const exportPaths=request.export && prepareTableExport(
      {...request.export,operation_id:request.operation_id},context.studioWorkspace?.metadata);
    if (exportPaths) {
      normalized.export={overwrite:false,confirm_large_export:false,...request.export,file_name:exportPaths.fileName};
    }
    let prepared;
    try {
      prepared=prepareStudioScenario(normalized,context,{extraTask:{actionKey:key,uncertain,budget}});
    } catch (error) {
      throw Error('VISUALIZER_SCENARIO_REQUIRED: prepare the matching writable Studio 7.4.2 scenario',{cause:error});
    }
    if (exportPaths) prepared.exportPaths=exportPaths;
    return prepared;
  },
  browserCode:task=>makeStudioBrowserCode(runTableLayout,task,...args),
  verifyCode:task=>makeStudioVerifyCode(runTableLayout,task,...args),
  beforeExecute(operation) {
    const paths=operation.exportPaths;
    if (!paths) return;
    try {
      requireExportDirectory(paths.artifactDir);
      try { mkdirSync(paths.exportDir,{mode:0o700}); }
      catch (error) { if (error.code!=='EEXIST') throw error; }
      const dir=openTableExportDirectory(paths);
      try {
        checkExportTarget(join(dir.ref,paths.fileName),operation.parameters.export.overwrite);
        mkdirSync(join(dir.ref,basename(paths.tempDir)),{mode:0o700});
        operation.ownsExportTemp=true;
        operation.exportTempAdmitted=true;
        requireExportDirectory(paths.tempDir);
      } finally {
        dir.close();
      }
    } catch (error) {
      throw tableExportError(error);
    }
    operation.browserTask.exportStaging=paths.tempDownloadPath;
  },
  cleanup(operation,{force=false}={}) {
    if (!operation.ownsExportTemp && !(force && operation.exportTempAdmitted)) return;
    const paths=operation.exportPaths;
    withExportDirectory(paths,ref=>{
      const temp=join(ref,basename(paths.tempDir));
      rmSync(temp,{recursive:true,force:true});
      if (lstatSync(temp,{throwIfNoEntry:false})) throw Error('TABLE_EXPORT_CLEANUP_UNCONFIRMED');
      operation.ownsExportTemp=false;
    });
  },
  validateDownload(operation,receipt) {
    const {export:e}=receipt.output;
    const q=operation.parameters.export;
    if (!q || receipt.phase!=='downloaded' || receipt.operation_id!==operation.id
      || receipt.output.package_saved!==false || !receipt.cleanup_complete
      || e?.file_name!==operation.exportPaths?.fileName || e?.format!==q.format || e.signature_verified!==true
      || e.format_signature!==(e.format==='xlsx'?'zip_ooxml':'html') || !Number.isSafeInteger(e.size_bytes) || e.size_bytes<1
      || Object.keys(identity).some(k=>receipt.output[k]!==operation.parameters[k])
      || operation.parameters.view_guid && receipt.output.view_guid!==operation.parameters.view_guid
      || receipt.output.returned_to_scenario!==operation.parameters.return_to_scenario)
      throw Error('TABLE_EXPORT_INVALID_SIGNATURE');
  },
  finalize(operation,receipt) {
    const paths=operation.exportPaths;
    if (!paths) return receipt;
    if (receipt.status!=='SUCCEEDED') {
      this.cleanup(operation,{force:true});
      return receipt;
    }
    const verified=()=>({...receipt,phase:'verified',effect_possible:true,
      output:{...receipt.output,export:operation.verifiedExport}});
    if (operation.verifiedExport) return verified();
    this.validateDownload(operation,receipt);
    const complete=published=>{
      operation.verifiedExport={...published,temp_cleaned:true};
      return verified();
    };
    if (operation.publishedExport) {
      this.cleanup(operation);
      const published=operation.publishedExport;
      operation.publishedExport=null;
      return complete(published);
    }
    const refuse=code=>{
      this.cleanup(operation,{force:true});
      return makeStudioReceipt({operationId:operation.id},{actionKey:key,status:'NOT_APPLIED',code});
    };
    if (!operation.ownsExportTemp) return refuse('TABLE_EXPORT_INTERRUPTED');

    const {format,overwrite}=operation.parameters.export;
    const {size_bytes,format_signature}=receipt.output.export;
    return withExportDirectory(paths,ref=>{
      const target=join(ref,paths.fileName);
      const temp=join(ref,basename(paths.tempDir));
      const staged=join(temp,basename(paths.tempDownloadPath));
      let fd;
      try {
        requireExportDirectory(temp);
        try { fd=openExportFile(staged); }
        catch (error) {
          if (error.code==='ENOENT') return refuse('TABLE_EXPORT_INTERRUPTED');
          if (error.code==='ELOOP' || error.code==='EISDIR') return refuse('TABLE_EXPORT_INVALID_SIGNATURE');
          throw error;
        }
        const evidence=checkExportEvidence(fd,format,size_bytes);
        const stagedStat=lstatSync(staged,{throwIfNoEntry:false});
        if (!evidence || stagedStat?.dev!==evidence.dev || stagedStat?.ino!==evidence.ino)
          return refuse('TABLE_EXPORT_INVALID_SIGNATURE');
        checkExportDirectory(ref,paths.exportDir);
        checkExportTarget(target,overwrite);
        const published={format,file_name:paths.fileName,relative_path:'table-exports/'+paths.fileName,
          size_bytes,sha256:evidence.sha256,signature_verified:true,format_signature};
        if (overwrite) renameSync(staged,target);
        else linkSync(staged,target);
        operation.publishedExport=published;
        try {
          this.cleanup(operation);
        } catch (error) {
          if (!overwrite) {
            try {
              const current=lstatSync(target,{throwIfNoEntry:false});
              if (current?.dev===evidence.dev && current?.ino===evidence.ino) unlinkSync(target);
              operation.publishedExport=null;
            } catch {
              // Inspect must retain the publication evidence when rollback is unconfirmed.
            }
          }
          throw error;
        }
        operation.publishedExport=null;
        return complete(published);
      } catch (error) {
        if (error.code==='EEXIST' || error.message==='TABLE_EXPORT_EXISTS') return refuse('TABLE_EXPORT_EXISTS');
        throw error;
      } finally {
        if (fd!==undefined) closeSync(fd);
      }
    });
  },
  validateReceipt(operation,receipt) {
    if (receipt.status!=='SUCCEEDED') return;
    const {parameters:q,exportPaths}=operation;
    const r=receipt.output;
    if (r.export && receipt.phase==='downloaded' && operation.transportUncertain===true) {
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
      if (q.action==='read' && r.applied!==undefined) throw Error(uncertain);
      if ((q.action==='columns' || q.action==='format')
        && (r.applied!==(q.apply!==false) || q.apply===false && receipt.effect_possible))
        throw Error(uncertain);
      if (q.action==='format' && !r.columns_truncated && q.format.columns?.some(patch=>
        patch.sample_value!==undefined && !r.columns.some(col=>col.name===patch.column
          && typeof col.sample_value==='string' && col.sample_value.length>0
          && typeof col.sample_result==='string' && col.sample_result.length>0)))
        throw Error(uncertain);
      return;
    }
    const e=r.export;
    if (!isDeepStrictEqual(e,operation.verifiedExport))
      throw Error('TABLE_EXPORT_INVALID_SIGNATURE');
    withExportDirectory(exportPaths,ref=>{
      const target=join(ref,exportPaths.fileName);
      let evidence;
      try { evidence=readExportEvidence(target,e.format,e.size_bytes); }
      catch (error) {
        if (['ENOENT','ELOOP','EISDIR'].includes(error.code)) throw Error('TABLE_EXPORT_INVALID_SIGNATURE',{cause:error});
        throw error;
      }
      if (evidence?.sha256!==e.sha256) throw Error('TABLE_EXPORT_INVALID_SIGNATURE');
      checkExportDirectory(ref,exportPaths.exportDir);
    });
  },
};
