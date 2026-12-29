// Fixed one-node procedure, not a scenario interpreter. Until native acceptance
// and the independent auditor are complete this module is not catalog-admitted.
import {resolveTextImportEncoding} from './text-import-encoding.mjs';
import {readImportDefinitionPages} from './import-definition-pages.mjs';
import {NodeReadinessTimeout} from './node-procedure.mjs';
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const types = { integer: 'Целый', real: 'Вещественный', string: 'Строковый', boolean: 'Логический', datetime: 'Дата/Время' };
const kinds = ['Неопределенное', 'Непрерывный', 'Дискретный'];
function requireValue(condition, message) { if (!condition) throw new Error(message); }
const titleModes={automatic:'Автоматическая метка',custom:'Пользовательская метка'};
function validateNodeTitle(title,maxLength=120) {
  requireValue(title&&typeof title==='object'&&!Array.isArray(title)
    &&Object.keys(title).every(k=>['mode','label'].includes(k))&&Object.hasOwn(titleModes,title.mode), 'Invalid node_title');
  requireValue(title.mode==='automatic'?!Object.hasOwn(title,'label')
    :typeof title.label==='string'&&title.label.length<=maxLength&&title.label.trim().length>0
      &&!/[;|<>"'\\\x00-\x1f]/.test(title.label), 'Custom node_title requires a safe nonblank label; automatic forbids label');
}

export function configureTextImportTitle(channel,title) {return configureNodeTitle(channel,title);}

// Native Done «Описание узла» of a prepared node wizard. Text Import exposes it as
// node_title; Grouping uses it to keep an explicit target.label (up to 200).
export async function configureNodeTitle(channel,title,{subject='Text Import',maxLength=120}={}) {
  if(title)validateNodeTitle(title,maxLength);
  const ready=s=>s.wizard?.status==='observed'&&s.wizard.stage==='done'&&s.wizard.completion?.ready===true;
  let state=await channel.observe({condition:subject+' title on Done',ready});
  const owner=state.wizard.owner_context,root=state.wizard.root_ref;
  const sameOwner=s=>ready(s)&&s.wizard.root_ref===root&&same(s.wizard.owner_context,owner);
  if(title){
    const mode=titleModes[title.mode];
    if(state.wizard.completion.fields.label_mode.value!==mode){
      // Loginom may replace the custom caption with the file name a tick after
      // the mode readback; Done must not keep the previous custom caption.
      const previous=state.wizard.completion.fields.label.value;
      const captionReady=s=>title.mode!=='automatic'||s.wizard.completion.fields.label.value!==previous;
      const choice=(s,kind)=>{
        const f=s.wizard.completion.fields.label_mode;
        return one(s.ui.elements.filter(e=>e.wizard_combo?.kind===kind
          &&e.wizard_combo.field.scope==='node_title'&&e.wizard_combo.field.name==='label_mode'
          &&e.wizard_combo.field.root_ref===s.wizard.root_ref
          &&e.wizard_combo.field.owner_ref===f.owner_ref&&e.wizard_combo.field.input_ref===f.input_ref
          &&(kind==='picker'||e.wizard_combo.label===mode)), 'Exact '+subject+' title '+kind+' unavailable');
      };
      await channel.perform({condition:subject+' title picker',initialObservation:state,ready:sameOwner,
        identity:s=>s.wizard.owner_context,resolve:s=>({verb:'click',ref:choice(s,'picker').ref})});
      state=await channel.observe({condition:subject+' title choices',ready:s=>sameOwner(s)
        &&s.ui.elements.some(e=>e.wizard_combo?.field.scope==='node_title'&&e.wizard_combo.kind==='option'&&e.wizard_combo.label===mode)});
      await channel.perform({condition:subject+' title mode',initialObservation:state,ready:sameOwner,
        identity:s=>s.wizard.owner_context,resolve:s=>({verb:'select_wizard_option',ref:choice(s,'option').ref})});
      state=await channel.observe({condition:subject+' title mode readback',ready:s=>sameOwner(s)&&s.wizard.completion.fields.label_mode.value===mode&&captionReady(s)});
    }
    if(title.mode==='custom'&&state.wizard.completion.fields.label.value!==title.label){
      const labelReady=s=>sameOwner(s)&&s.wizard.completion.fields.label_mode.value===mode;
      await channel.perform({condition:subject+' custom title',initialObservation:state,ready:labelReady,
        identity:s=>s.wizard.owner_context,resolve:s=>({verb:'fill',ref:s.wizard.completion.fields.label.input_ref,text:title.label})});
      state=await channel.observe({condition:subject+' custom title entered',ready:s=>labelReady(s)&&s.wizard.completion.fields.label.value===title.label});
      await channel.perform({condition:subject+' custom title commit',initialObservation:state,ready:labelReady,
        identity:s=>s.wizard.owner_context,resolve:s=>({verb:'press',ref:s.wizard.completion.fields.label.input_ref,key:'Tab'})});
      state=await channel.observe({condition:subject+' custom title readback',ready:s=>labelReady(s)&&s.wizard.completion.fields.label.value===title.label});
    }
  }
  return structuredClone(state.wizard.completion);
}
// Native «Автоопределение столбцов» labels. An omitted mode keeps native settings.
export const autoDetectLabels={none:'Нет',new:'Только новые',all:'Все'};
const delimiterLabels={';':'Точка с запятой',',':'Запятая','\t':'Символ табуляции',' ':'Пробел'};
const autoDetectMode=label=>Object.keys(autoDetectLabels).find(k=>autoDetectLabels[k]===label);
export const autoTypesRequested=p=>['new','all'].includes(p?.format?.auto_detect_columns)||!!p?.analysis?.refresh;
export const fileInfoLabels={none:'Нет',name:'Имя файла',relative_path:'Относительный путь',absolute_path:'Абсолютный путь',
  name_time:'Имя файла, Время модификации',relative_path_time:'Относительный путь, Время модификации',
  absolute_path_time:'Абсолютный путь, Время модификации'};
export function textImportServiceFields(label) {
  if(label===undefined||label===fileInfoLabels.none)return [];
  const mode=Object.keys(fileInfoLabels).find(k=>fileInfoLabels[k]===label);
  requireValue(mode,'Unknown observed file_info');
  return [{name:'FileName',type:'string'},...(mode.endsWith('_time')?[{name:'FileTime',type:'datetime'}]:[])];
}
const threadChoices=['auto',2,4,8,16,32];
export function textImportSourceMask(source) {
  const mask=source.source_mask;
  requireValue(typeof mask==='string'&&mask.length<=2048&&mask.startsWith('/')&&!mask.startsWith('//')
    &&!Object.hasOwn(source,'source_path')&&!Object.hasOwn(source,'source_paths')
    &&!/[｜|?%\\\x00-\x1f\[\]{}]/.test(mask)
    &&mask.split('/').slice(1).every(p=>p&&p!=='.'&&p!=='..')
    &&!mask.slice(0,mask.lastIndexOf('/')).includes('*')&&mask.slice(mask.lastIndexOf('/')+1).includes('*'),
    'source_mask requires * in the basename of one storage directory; never source_path(s)');
  return mask;
}
export function textImportSourcePaths(source) {
  const list=Object.hasOwn(source,'source_paths');
  requireValue(!list||!Object.hasOwn(source,'source_path'),'Choose source_path or source_paths');
  const paths=list?source.source_paths:[source.source_path];
  requireValue(Array.isArray(paths)&&paths.length>=1&&paths.length<=16&&paths.every(p=>typeof p==='string'),'Explicit source paths required');
  const nonempty=list?paths.filter(p=>p!==''):paths;
  requireValue(nonempty.length>0&&nonempty.join('｜').length<=2048&&new Set(nonempty).size===nonempty.length
    &&nonempty.every(p=>/^\/(?!\/)/.test(p)&&!/[｜|*?%\\\x00-\x1f]/.test(p)
      &&p.split('/').slice(1).every(x=>x&&x!=='.'&&x!=='..')),'Explicit storage paths required; no masks, duplicates or empty list');
  return nonempty;
}
function validateAnalysis(a) {
  requireValue(a&&typeof a==='object'&&!Array.isArray(a)&&Object.keys(a).length>0
    &&Object.keys(a).every(k=>['rows','refresh'].includes(k)),'Invalid analysis settings');
  requireValue(a.rows===undefined||Number.isInteger(a.rows)&&a.rows>=1&&a.rows<=1000000,'Invalid analysis.rows');
  requireValue(a.refresh===undefined||['all','types'].includes(a.refresh),'Invalid analysis.refresh');
}
function one(values, message) { requireValue(values.length === 1, message); return values[0]; }

// Editable combos can display labels longer than their native input limit.
// Resolve a choice only in the current format field; never type that label.
export function textImportFormatChoice(state, name, kind, label) {
  const wizard=state.wizard,field=wizard?.settings?.fields?.[name];
  requireValue(wizard?.status==='observed'&&wizard.stage==='text_import_format'
    &&wizard.root_ref&&field?.status==='observed'&&!field.truncated
    &&field.owner_ref&&field.input_ref,'Import format field ownership unavailable');
  return one(state.ui.elements.filter(e=>{
    const combo=e.wizard_combo,owner=combo?.field;
    return owner&&combo.kind===kind&&(kind!=='option'||combo.label===label)
      &&(owner.scope??'import_format')==='import_format'&&owner.name===name
      &&owner.owner_ref===field.owner_ref&&owner.input_ref===field.input_ref
      &&owner.root_ref===wizard.root_ref;
  }),'Exact import format '+kind+' unavailable or ambiguous');
}

// Inline editors occupy the entire column, including a picker at its right edge.
// A clickable sliver is sufficient for a cell gesture, but not for its editor.
export function importFieldRevealDelta(target, scroller) {
  const cell=target?.bounding_box, view=scroller?.bounding_box;
  requireValue(cell && view && [cell.x,cell.width,view.x,view.width].every(Number.isFinite)
    && cell.width>0 && view.width>0, 'Import field geometry is unobserved');
  requireValue(cell.width<=view.width, 'Import field is wider than its viewport');
  const delta=cell.x<view.x ? cell.x-view.x : Math.max(0,cell.x+cell.width-view.x-view.width);
  return Math.sign(delta)*Math.min(1000,Math.ceil(Math.abs(delta)));
}

export function importFieldHasCompleteLayout(state,target) {
  const columns=state.wizard?.import_columns,coverage=columns?.definition_coverage;
  return coverage?.status==='complete_configured_columns'&&coverage.count===columns.fields?.length
    &&coverage.count>0&&coverage.count<=8&&target?.interaction?.state==='point_observed'
    &&columns.fields.some(c=>c.status==='observed'&&Object.values(c.cell_refs??{}).includes(target.ref));
}

export function isTextImportSourceReady(state) {
  const fields=state.wizard?.import_source?.fields;
  if(state.wizard?.stage!=='text_import_file' || !fields
    || !['source_path','connection','encoding','rows_to_skip','first_line_as_title'].every(name=>
      fields[name]?.status==='observed' && fields[name].truncated!==true))return false;
  return typeof fields.source_path.value==='string' && typeof fields.first_line_as_title.value==='boolean'
    && typeof fields.connection.value==='string' && fields.connection.value.length>0
    && typeof fields.encoding.value==='string' && fields.encoding.value.length>0
    && typeof fields.rows_to_skip.value==='string' && /^[0-9]+$/.test(fields.rows_to_skip.value);
}

function validateSettings(p,maxColumns,previewPending=false) {
  requireValue(p && typeof p === 'object' && !Array.isArray(p), 'Text import parameters are required');
  const auto=autoTypesRequested(p);
  requireValue(Object.keys(p).filter(k=>!['analysis','node_title'].includes(k)).sort().join(',') === (auto&&!Object.hasOwn(p,'columns')?'format,source':'columns,format,source'), 'Unexpected text import parameters');
  if(Object.hasOwn(p,'node_title'))validateNodeTitle(p.node_title);
  if(Object.hasOwn(p,'analysis'))validateAnalysis(p.analysis);
  requireValue(p.source&&['encoding','first_line_as_title',...(previewPending?[]:['rows_to_skip'])].every(k=>Object.hasOwn(p.source,k))
    &&Object.keys(p.source).every(k=>['encoding','first_line_as_title','rows_to_skip','source_path','source_paths','source_mask','file_info','parallel_processing','max_threads'].includes(k)), 'Source parameters are incomplete');
  if(Object.hasOwn(p.source,'source_mask'))textImportSourceMask(p.source);
  else textImportSourcePaths(p.source);
  if(Object.hasOwn(p.source,'file_info'))requireValue(Object.hasOwn(fileInfoLabels,p.source.file_info),'Invalid file_info');
  if(Object.hasOwn(p.source,'parallel_processing'))requireValue(typeof p.source.parallel_processing==='boolean','Invalid parallel_processing');
  if(Object.hasOwn(p.source,'max_threads')){
    requireValue(threadChoices.includes(p.source.max_threads),'Invalid max_threads');
    requireValue(p.source.parallel_processing!==false
      &&(!['source_paths','source_mask'].some(k=>Object.hasOwn(p.source,k))||p.source.parallel_processing===true),
      'max_threads requires parallel_processing:true');
  }
  requireValue(typeof p.source.encoding === 'string' && p.source.encoding.length > 0 && p.source.encoding.length <= 100, 'Encoding is required');
  requireValue(typeof p.source.first_line_as_title === 'boolean' && (previewPending&&!Object.hasOwn(p.source,'rows_to_skip')||Number.isInteger(p.source.rows_to_skip)
    && p.source.rows_to_skip >= 0 && p.source.rows_to_skip <= 1000000), 'Invalid source row settings');
  const formatKeys=['delimiter','decimal_separator','null_marker','text_qualifier'];
  requireValue(p.format && (previewPending||formatKeys.every(k=>Object.hasOwn(p.format,k)))
    &&Object.keys(p.format).every(k=>[...formatKeys,'multiple_delimiters','variant_as_general_type','date_format','date_separator','auto_detect_columns'].includes(k)), 'Format parameters are incomplete');
  if(Object.hasOwn(p.format,'auto_detect_columns'))requireValue(Object.hasOwn(autoDetectLabels,p.format.auto_detect_columns),'Invalid auto_detect_columns');
  for (const name of formatKeys) {
    if(previewPending&&!Object.hasOwn(p.format,name))continue;
    const value=p.format[name];
    requireValue(typeof value === 'string' && value.length <= (name === 'null_marker' ? 256 : 1)
      && !/[\x00\r\n]/.test(value), 'Invalid format value: ' + name);
  }
  if(Object.hasOwn(p.format,'variant_as_general_type'))requireValue(typeof p.format.variant_as_general_type==='boolean','Invalid variant_as_general_type');
  if(Object.hasOwn(p.format,'multiple_delimiters'))requireValue(typeof p.format.multiple_delimiters==='boolean','Invalid multiple_delimiters');
  if(Object.hasOwn(p.format,'date_format'))requireValue(['dd/mm/yyyy','mm/dd/yyyy','yyyy/mm/dd','dd/mm/yy','mm/dd/yy','yy/mm/dd'].includes(p.format.date_format),'Invalid date_format');
  if(Object.hasOwn(p.format,'date_separator'))requireValue(['.','/','\\','-'].includes(p.format.date_separator),'Invalid date_separator');
  requireValue((previewPending&&!Object.hasOwn(p.format,'delimiter')||p.format.delimiter?.length===1)
    &&(previewPending&&!Object.hasOwn(p.format,'decimal_separator')||['.', ','].includes(p.format.decimal_separator)), 'Explicit delimiters are required');
  if(auto&&!Object.hasOwn(p,'columns'))return;
  requireValue(Array.isArray(p.columns) && p.columns.length >= 1 && p.columns.length <= maxColumns,
    maxColumns===8?'The current reader supports 1–8 fully visible configured columns':'Delimited import supports 1–1000 explicitly configured columns');
  requireValue(new Set(p.columns.map(c => c?.name)).size === p.columns.length, 'Duplicate column names');
  for (const c of p.columns) {
    requireValue(c && ['data_kind,label,name,type,used',...(maxColumns!==8?['data_kind,label,name,source_name,type,used']:[])]
      .some(keys=>(previewPending&&!Object.hasOwn(c,'data_kind')?keys.replace('data_kind,',''):keys)===Object.keys(c).sort().join(',')), 'Column parameters are incomplete');
    for (const key of ['name', 'label']) requireValue(typeof c[key] === 'string' && c[key].length > 0 && c[key].length <= 120 && !/[\x00-\x1f]/.test(c[key]), 'Invalid column ' + key);
    // Loginom normalizes non-ASCII names on the next wizard page, after the
    // editor readback. Reject before graph mutation; source labels stay Unicode.
    requireValue(/^[A-Za-z_][A-Za-z0-9_]*$/.test(c.name),
      'Invalid parameters.parameters.settings.columns.name: technical name must use ASCII letters, digits and underscore; keep the original CSV header in source_name and the Russian display title in label');
    if(c.source_name!==undefined)requireValue(typeof c.source_name==='string' && c.source_name.length>0 && c.source_name.length<=120
      && !/[\x00-\x1f]/.test(c.source_name),'Invalid explicit source or renamed field');
    requireValue(Object.hasOwn(types, c.type) && (previewPending&&!Object.hasOwn(c,'data_kind')||kinds.includes(c.data_kind)) && typeof c.used === 'boolean', 'Invalid column semantics');
  }
  if(maxColumns!==8)requireValue(new Set(p.columns.map(c=>c.source_name??c.name)).size===p.columns.length,'Duplicate source column names');
}
export const validateTextImportRequest=p=>validateSettings(p,8);
const validateFieldsCore=p=>{validateSettings(p,1000);resolveTextImportEncoding(p.source.encoding);};
const allModeColumns='Columns cannot be edited while auto_detect_columns=all; omit columns or use new/none';
export const validateTextImportFieldsRequest=p=>{
  validateFieldsCore(p);
  requireValue(!(p.format.auto_detect_columns==='all'&&p.columns!==undefined),allModeColumns);
};

export class ImportInitialSettingsError extends Error {
  constructor(reason) {
    super('Existing import has no saved source. Supply complete settings.source including an explicit source_path matching the verified upload, complete settings.format and either nonempty settings.columns or native auto_detect_columns=new/all without columns; the upload reference does not supply settings. '+reason);
    this.name='ImportInitialSettingsError';
  }
}

// An omitted data kind keeps the parsed one only for the parsed type. A type
// change resets it natively (string: «Дискретный»), so the old kind can be absent
// from the new type's options; use the new type's default instead.
export function initialImportColumnKind(column,field) {
  if(Object.hasOwn(column,'data_kind'))return column;
  const changed=column.type!==undefined&&column.type!==field.type;
  return {...column,data_kind:changed?(['string','boolean'].includes(column.type)?'Дискретный':'Непрерывный'):field.data_kind};
}

export function validateInitialExistingImportSettings(parameters,verifiedSourcePath,previewPending=false) {
  try {
    if(previewPending){validateSettings(parameters,1000,true);resolveTextImportEncoding(parameters.source.encoding);}
    else validateTextImportFieldsRequest(parameters);
    requireValue((Object.hasOwn(parameters.source,'source_mask')?textImportSourceMask(parameters.source):textImportSourcePaths(parameters.source).join('｜'))===verifiedSourcePath,'Existing source does not match the verified upload');
    requireValue(parameters.columns===undefined||parameters.columns.some(c=>c.used),'Import output requires at least one used field');
  } catch(error) {
    throw new ImportInitialSettingsError(error.message+'; verified source path(s): '+verifiedSourcePath);
  }
}

export function validateTextImportPatch(p) {
  const object=value=>value && typeof value==='object' && !Array.isArray(value);
  requireValue(object(p) && Object.keys(p).every(k=>['source','format','columns','analysis','node_title'].includes(k)), 'Invalid import settings patch');
  if(Object.hasOwn(p,'node_title'))validateNodeTitle(p.node_title);
  if(Object.hasOwn(p,'analysis'))validateAnalysis(p.analysis);
  requireValue(!(p.format?.auto_detect_columns==='all'&&p.columns?.length),allModeColumns);
  const source={source_path:'/validation.csv',encoding:'UTF-8',rows_to_skip:0,first_line_as_title:true};
  const format={delimiter:';',decimal_separator:'.',null_marker:'?',text_qualifier:'"'};
  for(const [name,defaults] of Object.entries({source,format})) {
    if(!Object.hasOwn(p,name))continue;
    requireValue(object(p[name]) && Object.keys(p[name]).every(k=>Object.hasOwn(defaults,k)||name==='source'&&['source_paths','source_mask','file_info','parallel_processing','max_threads'].includes(k)||name==='format'&&['multiple_delimiters','variant_as_general_type','date_format','date_separator','auto_detect_columns'].includes(k)), 'Unknown import patch '+name);
    if(name==='source'&&['source_paths','source_mask'].some(k=>Object.hasOwn(p.source,k))&&!Object.hasOwn(p.source,'source_path'))delete defaults.source_path;
    Object.assign(defaults,p[name]);
  }
  requireValue(!Object.hasOwn(p,'columns') || Array.isArray(p.columns)&&p.columns.length<=1000,'Invalid column patch list');
  const keys=new Set();
  for(const c of p.columns??[]) {
    requireValue(object(c) && Object.keys(c).every(k=>['source_name','name','label','type','data_kind','used'].includes(k)), 'Invalid column patch');
    const key=c.source_name??c.name;
    requireValue(typeof key==='string' && key.length>0 && !keys.has(key),'Missing or duplicate patch column identity');keys.add(key);
    validateFieldsCore({source,format,columns:[{name:c.source_name===undefined?key:'Validation',label:key,type:'string',data_kind:'Дискретный',used:true,...c}]});
  }
  validateFieldsCore({source,format,columns:[{name:'Validation',label:'Validation',type:'string',data_kind:'Дискретный',used:true}]});
}

export function mergeImportColumnPatch(fields,changes=[]) {
  validateTextImportPatch({columns:changes});
  requireValue(Array.isArray(fields)&&fields.length>0&&fields.length<=1000
    &&new Set(fields.map(c=>c.name)).size===fields.length,'A complete unique source schema is required');
  const result=fields.map(c=>Object.fromEntries(['name','label','type','data_kind','used'].map(k=>[k,c[k]])));
  for(const change of resolveImportSourceColumns(changes,fields)) {
    const key=change.source_name??change.name,index=fields.findIndex(c=>c.name===key);
    requireValue(index>=0,'Patch column is absent from the observed schema: '+key);
    // String and boolean lists have no «Непрерывный»; Loginom resets an omitted
    // kind to «Дискретный» on that type change (LAB-1866).
    const reset=!Object.hasOwn(change,'data_kind')&&['string','boolean'].includes(change.type)&&result[index].data_kind==='Непрерывный';
    result[index]={...result[index],...Object.fromEntries(Object.entries(change).filter(([k])=>k!=='source_name')),...(reset?{data_kind:'Дискретный'}:{}),
      ...(change.name!==undefined&&change.name!==key?{source_name:key}:{})};
  }
  requireValue(new Set(result.map(c=>c.name)).size===result.length,'Column patch creates duplicate names');
  return result;
}

// A parser change can reorder, remove and introduce source fields. Match old
// settings by the observed name, never by their former ordinal position.
export function reconcileImportColumnPatch(before,parsed,changes=[],{schemaChangeRequested=false,acceptNewFields=false}={}) {
  validateTextImportPatch({columns:changes});
  mergeImportColumnPatch(before);mergeImportColumnPatch(parsed);
  const oldNames=before.map(c=>c.name),newNames=parsed.map(c=>c.name);
  requireValue(schemaChangeRequested||same(oldNames,newNames),'Source schema changed without requested parsing changes');
  changes=resolveImportSourceColumns(changes,parsed);
  const base=parsed.map(field=>{
    const previous=before.find(c=>c.name===field.name);
    if(previous)return previous;
    const change=changes.find(c=>(c.source_name??c.name)===field.name);
    // Native «Только новые»/«Все» defines fields that did not exist before.
    if(!change&&acceptNewFields)return field;
    requireValue(change&&['name','label','type','data_kind','used'].every(k=>Object.hasOwn(change,k)),
      'New source field requires explicit name, label, type, data kind and usage: '+field.name);
    return field;
  });
  return mergeImportColumnPatch(base,changes);
}

// The new phase ends at the configured format page. Mapping, finish and run
// belong to the enclosing node operation; no wizard reopen occurs here.
export const configureTextImportFields=(channel,parameters,owner,{boundSource=false}={})=>configureImport(channel,parameters,owner,true,undefined,boundSource);
export const configureTextImportPatch=(channel,parameters,owner,verifiedSourcePath,{preserveSchema=false,boundSource=false,captureOutputLayout}={})=>configureImport(channel,parameters,owner,true,{verifiedSourcePath,preserveSchema,captureOutputLayout},boundSource);
export const configureTextImportDraft=(channel,parameters,owner)=>configureImport(channel,parameters,owner,false);

// Loginom names the fields of a file without a heading line COL1, COL2… by
// position. A complete list that renames them without any source reference can
// mean only that order; anything else keeps the exact binding below.
function bindHeaderlessColumns(requested,observed,headerless) {
  if(!headerless||requested.length!==observed.length||requested.some(c=>c.source_name!==undefined)
    ||!observed.every((field,index)=>field.name==='COL'+(index+1))
    ||requested.some(c=>observed.some(field=>field.name===c.name||field.label===c.name)))return requested;
  return requested.map((column,index)=>({...structuredClone(column),source_name:observed[index].name}));
}

export function bindImportSourceColumns(requested,observed,{headerless=false}={}) {
  requested=bindHeaderlessColumns(requested,observed,headerless);
  requireValue(requested.length===observed.length&&new Set(observed.map(c=>c.name)).size===observed.length
    &&new Set(requested.map(c=>c.source_name??c.name)).size===requested.length,
    'Every parsed source field requires one unique settings reference');
  requireValue(observed.every((column,index)=>column.status==='observed'&&column.index===index),
    'Parsed source field identity is incomplete');
  const bound=resolveImportSourceColumns(requested,observed);
  return observed.map(column=>one(bound.filter(c=>(c.source_name??c.name)===column.name),
    'Requested source field is missing or ambiguous'));
}

export class ImportColumnBindingError extends Error {
  constructor(key,candidates,observed) {
    super('Requested source field is missing or ambiguous: '+JSON.stringify(key)
      +'; observed name/label: '+JSON.stringify((candidates.length?candidates:observed).slice(0,8).map(({name,label})=>({name,label}))));
    this.name='ImportColumnBindingError';
  }
}

// The file page of an existing import was only read.
export class ImportSourceMismatchError extends ImportColumnBindingError {
  constructor(saved,verified) {
    super(null,[],[]);
    this.name='ImportSourceMismatchError';
    this.message='Existing source does not match the verified upload: parameters.source names '+verified+', and this Import reads '+String(saved).slice(0,300)
      +'. Add settings.source.source_path to switch the file, or the same bindings when a variable names it';
  }
}

// Refused after read-only observations of the existing «Все» node's format page.
export class ImportAllModeColumnsError extends ImportColumnBindingError {
  constructor() {
    super(null,[],[]);
    this.name='ImportAllModeColumnsError';
    this.message=allModeColumns;
  }
}

// Only a complete, owned native definition may produce this binding refusal.
export class ImportColumnCountError extends ImportColumnBindingError {
  constructor(requestedCount,observed) {
    super(null,[],observed);
    this.name='ImportColumnCountError';
    this.message='Import definition count differs: requested '+requestedCount+', observed '+observed.length;
  }
}

function resolveImportSourceColumns(requested,observed) {
  const bound=requested.map(column=>{
    const key=column.source_name??column.name;
    let candidates=observed.filter(field=>field.name===key||field.label===key);
    // A complete list may carry names of its own: then the heading repeated as the label is the reference to the source.
    if(!candidates.length&&column.source_name===undefined&&requested.length===observed.length)
      candidates=observed.filter(field=>field.label===column.label);
    if(candidates.length!==1)throw new ImportColumnBindingError(key,candidates,observed);
    // Later editor checks need the observed technical identity, not a guessed
    // transliteration or the original human-readable CSV heading.
    return {...structuredClone(column),...(key!==candidates[0].name?{source_name:candidates[0].name}:{})};
  });
  requireValue(new Set(bound.map(c=>c.source_name??c.name)).size===bound.length,
    'Multiple settings references resolve to the same parsed source field');
  return bound;
}

// Reuse the shared pre-gesture recovery: only an unchanged, fully bound cell
// may receive a refreshed ref after a proven no-effect epoch refusal.
export async function openImportColumnEditor(channel,initial,index,property) {
  requireValue(['type','data_kind'].includes(property),'Unsupported import editor property');
  const describe=state=>{
    const w=state.wizard,field=w?.import_columns?.fields?.find(f=>f.index===index);
    requireValue(w?.stage==='text_import_format'&&w.owner_context?.status==='observed'
      &&w.owner_context.node?.tid&&w.owner_context.path?.length&&field?.status==='observed','Import editor owner unobserved');
    const cell=one(state.ui.elements.filter(e=>e.ref===field.cell_refs?.[property]),'Import editor cell changed');
    requireValue(cell.tid&&cell.allowed_actions?.includes('double_click'),'Import editor action unavailable');
    return {root:w.root_tid,owner:{node:w.owner_context.node.tid,path:w.owner_context.path.map(({tid,label})=>({tid,label}))},
      field:Object.fromEntries(['index','name','label','type','data_kind','used'].map(k=>[k,field[k]])),
      page:w.import_columns.page??w.import_columns.definition_coverage,property,cell_tid:cell.tid};
  };
  const expected=describe(initial);
  return channel.perform({condition:'open bound import column '+index+'/'+property,initialObservation:initial,
    ready:state=>same(describe(state),expected),identity:describe,
    resolve:state=>({verb:'double_click',ref:state.wizard.import_columns.fields.find(f=>f.index===index).cell_refs[property]})});
}

// Loginom 7.4.2 может закрыть только что открытый редактор колонки отложенной
// перерисовкой грида. Переоткрытие допустимо, лишь когда квитанция жеста
// показала редактор этой колонки, а затем он исчез при неизменной колонке
// в двух одинаковых наблюдениях; иначе остаётся обычный таймаут готовности.
export async function openImportColumnEditorBound(channel,read,initial,index,property,name) {
  const field=state=>state.wizard?.import_columns?.fields?.find(f=>f.index===index);
  const values=state=>Object.fromEntries(['name','label','type','data_kind','used'].map(k=>[k,field(state)?.[k]]));
  const before=values(initial);
  const bound=e=>e?.status==='observed'&&e.index===index&&e.property===property&&e.name===name;
  const open=state=>{
    const e=state.wizard.import_column_editor;
    return bound(e)&&e.picker_status==='observed'&&state.ui.elements.some(item=>item.ref===e.picker_ref&&item.allowed_actions?.includes('click'));
  };
  const closed=state=>state.wizard.import_column_editor==null&&field(state)?.status==='observed'&&same(values(state),before);
  let state=initial;
  for(let reopened=0;;reopened++) {
    const receipt=await openImportColumnEditor(channel,state,index,property);
    const shown=bound(receipt?.output?.wizard?.import_column_editor);
    state=await read('text_import_format','column editor: '+index+'/'+property,s=>open(s)||shown&&closed(s));
    if(open(state))return state;
    if(reopened>=2)throw new NodeReadinessTimeout('import column editor keeps closing: '+index+'/'+property);
    state=await read('text_import_format','column editor closed unchanged: '+index+'/'+property,closed,{confirmIdentity:values});
  }
}

// A menu choice is bound to the same live editor, not merely its option label.
export async function selectImportColumnOption(channel,initial,index,property,label) {
  requireValue(['type','data_kind'].includes(property),'Unsupported import option property');
  const option=state=>{
    const w=state.wizard,e=w?.import_column_editor;
    requireValue(w?.stage==='text_import_format'&&w.owner_context?.status==='observed'
      &&w.owner_context.node?.tid&&w.owner_context.path?.length&&e?.status==='observed'
      &&e.index===index&&e.property===property&&e.owner_ref&&e.input_ref&&w.root_ref,'Import option editor changed');
    return one(state.ui.elements.filter(item=>item.allowed_actions?.includes('select_wizard_option')
      &&item.wizard_combo?.kind==='option'&&item.wizard_combo.label===label
      &&item.wizard_combo.field?.scope==='import_column'&&item.wizard_combo.field.name===property
      &&item.wizard_combo.field.owner_ref===e.owner_ref&&item.wizard_combo.field.input_ref===e.input_ref
      &&item.wizard_combo.field.root_ref===w.root_ref),'Bound import option is absent or ambiguous');
  };
  const describe=state=>{
    const w=state.wizard,e=w.import_column_editor;
    return {root:w.root_tid,owner:{node:w.owner_context.node.tid,path:w.owner_context.path.map(({tid,label})=>({tid,label}))},
      editor:Object.fromEntries(['index','name','label','property','canonical_value','used','other_property','other_value'].map(k=>[k,e[k]])),
      option:option(state).tid,label};
  };
  option(initial);const expected=describe(initial);
  return channel.perform({condition:'select bound import option '+index+'/'+property,initialObservation:initial,
    ready:state=>{option(state);return same(describe(state),expected);},identity:describe,
    resolve:state=>({verb:'select_wizard_option',ref:option(state).ref})});
}

// A delayed parse mask can invalidate a format snapshot before the gesture.
// Only the existing proven no-effect refresh route may reacquire this field.
export function setImportFormatField(channel,initial,name,text) {
  requireValue(['delimiter','text_qualifier','null_marker','decimal_separator','analysis_rows'].includes(name),'Unsupported import format field');
  const describe=state=>{
    const w=state.wizard;
    requireValue(w?.status==='observed'&&w.stage==='text_import_format'&&w.owner_context?.status==='observed','Import format owner is incomplete');
    const f=w.settings?.fields?.[name];
    requireValue(f?.status==='observed'&&f.truncated!==true&&typeof f.value==='string','Import format field is incomplete: '+name);
    const input=one(state.ui.elements.filter(e=>e.ref===f.input_ref&&e.allowed_actions?.includes('set_wizard_field')
      &&e.wizard_field?.scope==='import_format'&&e.wizard_field.name===name
      &&e.wizard_field.owner_ref===f.owner_ref&&e.wizard_field.root_ref===w.root_ref),'Bound import format input unavailable: '+name);
    requireValue(Object.values(w.settings.fields).every(field=>field.status==='observed'&&field.truncated!==true),'Import format settings are incomplete');
    return {root:w.root_tid,root_ref:w.root_ref,owner:{node:w.owner_context.node.tid,path:w.owner_context.path.map(({tid,label})=>({tid,label}))},
      native:state.prepared_node_context?Object.fromEntries(['document_id','workflow_id','node_id'].map(k=>[k,state.prepared_node_context[k]])):null,
      field:{name,owner_ref:f.owner_ref,tid:input.tid,value:f.value},
      settings:Object.fromEntries(Object.entries(w.settings.fields).map(([key,field])=>[key,field.value]))};
  };
  const expected=describe(initial);
  return channel.perform({condition:'set bound import format '+name,initialObservation:initial,
    ready:state=>same(describe(state),expected),identity:describe,
    resolve:state=>({verb:'set_wizard_field',ref:state.wizard.settings.fields[name].input_ref,text})});
}

export async function previousTextImportStep(channel,{from,to,owner,read,ready=()=>true}) {
  const identity=c=>({node:c?.node?.tid,path:c?.path?.map(x=>({tid:x.tid,label:x.label}))});
  const owns=state=>{
    const w=state.wizard;
    if(w?.status==='observed'&&!same(identity(w.owner_context),identity(owner)))throw Error('Text import wizard owner changed');
    return w?.status==='observed';
  };
  const previousReady=state=>owns(state)&&state.wizard.stage===from&&state.ui.elements.filter(e=>
    e.tid===state.wizard.root_tid+';btnPrev'&&e.allowed_actions.includes('wizard_step')).length===1;
  // Complete definitions can precede a late format-card repaint. Confirm an
  // unchanged epoch across the existing readiness window; never replay Back.
  const confirmIdentity=state=>state.dom_epoch;
  const s=await read(from,'Previous control available',previousReady,{confirmIdentity});
  await channel.perform({condition:from+': Previous control available',initialObservation:s,
    ready:previousReady,confirmIdentity,
    identity:state=>({owner:identity(state.wizard.owner_context),root_tid:state.wizard.root_tid,stage:state.wizard.stage}),
    resolve:state=>({verb:'wizard_step',ref:one(state.ui.elements.filter(e=>
      e.tid===state.wizard.root_tid+';btnPrev'&&e.allowed_actions.includes('wizard_step')),'Unique Previous required').ref,expected_stage:to})});
  return read(to,'existing source returned',state=>owns(state)&&ready(state));
}

async function configureImport(channel, parameters, owner,fieldsOnly,patch,boundSource=false,initialSourcePath) {
  if(patch?.preserveSchema)requireValue(Object.keys(parameters).join(',')==='source'
    &&Object.keys(parameters.source??{}).join(',')==='source_path',
    'Full source switch changes source_path only; column and format edits are forbidden');
  if(boundSource)requireValue(parameters.source?.source_path===undefined,'BINDING_CONFLICT');
  if(initialSourcePath)validateInitialExistingImportSettings(parameters,initialSourcePath,true);
  else (patch?validateTextImportPatch:fieldsOnly?validateTextImportFieldsRequest:validateTextImportRequest)(boundSource?{...parameters,source:{...parameters.source,source_path:'/binding-validation.csv'}}:parameters);
  parameters=structuredClone(parameters);
  if(patch)parameters={source:parameters.source??{},format:parameters.format??{},
    ...(autoTypesRequested(parameters)&&!Object.hasOwn(parameters,'columns')?{}:{columns:parameters.columns??[]}),
    ...(parameters.analysis?{analysis:parameters.analysis}:{})};
  const requested=structuredClone(parameters);
  // Serialize only after validation; preflight verifies every path separately.
  // Later initial-settings checks read the requested list or mask, not this join.
  if(parameters.source?.source_paths){parameters.source.source_path=textImportSourcePaths(parameters.source).join('｜');delete parameters.source.source_paths;}
  if(Object.hasOwn(parameters.source??{},'source_mask')){parameters.source.source_path=textImportSourceMask(parameters.source);delete parameters.source.source_mask;}
  requireValue(owner?.status === 'observed' && owner.node?.tid && owner.path?.length, 'An observed wizard owner is required');
  let currentOwner = owner;
  let columnOffset=0;
  const identity = c => ({ node: c?.node?.tid, path: c?.path?.map(x => ({ tid: x.tid, label: x.label })) });
  const read = async (stage, condition = 'stage controls ready', ready = () => true, options = {}) => {
    const s = await channel.observe({ condition: stage + ': ' + condition, ...options,
      ...(fieldsOnly&&stage==='text_import_format'?{importColumnPage:{offset:columnOffset,limit:8}}:{}),ready: state => {
      const w = state.wizard;
      if (w?.status === 'observed' && !same(identity(w.owner_context), identity(currentOwner))) {
        throw new Error('Text import wizard owner changed');
      }
      if (w?.status !== 'observed' || w.stage !== stage) return false;
      const fields = stage === 'text_import_file' ? w.import_source?.fields
        : stage === 'text_import_format' ? w.settings?.fields : null;
      const names = stage === 'text_import_file' ? Object.keys(parameters.source)
        : stage === 'text_import_format' ? Object.keys(parameters.format) : [];
      // A format picker or an open column editor can temporarily hide the new Variant checkbox.
      // Its own mutation still requires field(); the final format readback after editors close stays strict.
      const formatPicker=stage==='text_import_format'&&(w.import_column_editor!=null||state.ui.elements.some(e=>e.wizard_combo?.kind==='option'
        &&(e.wizard_combo.field?.scope??'import_format')==='import_format'&&e.wizard_combo.field?.root_ref===w.root_ref
        &&Object.hasOwn(parameters.format,e.wizard_combo.field.name)&&e.allowed_actions?.includes('select_wizard_option')));
      if (!names.every(name => fields?.[name]?.status === 'observed' && fields[name].truncated !== true
        || name==='variant_as_general_type'&&!Object.hasOwn(fields??{},name)&&formatPicker)) return false;
      if (stage === 'output_mapping' && w.output_columns?.definition_coverage?.status !== 'complete_configured_rows') return false;
      if (stage === 'done' && state.ui.elements.filter(e => e.tid === w.root_tid + ';btnDone'
        && e.allowed_actions?.includes('finish_wizard')).length !== 1) return false;
      return ready(state);
    } });
    requireValue(s.wizard?.status === 'observed' && s.wizard.stage === stage
      && same(identity(s.wizard.owner_context), identity(currentOwner)), 'Text import wizard stage or owner changed');
    return s;
  };
  const act = (s, action) => channel.act(action);
  const field = (s, name, source = false) => {
    const f = (source ? s.wizard.import_source?.fields : s.wizard.settings?.fields)?.[name];
    requireValue(f?.status === 'observed' && f.truncated !== true, 'Field is not completely observed: ' + name);
    return f;
  };
  const control = (s, suffix, verb) => one(s.ui.elements.filter(e => e.tid === s.wizard.root_tid + ';' + suffix
    && e.allowed_actions?.includes(verb)), 'Wizard control is absent or ambiguous: ' + suffix).ref;
  const next = async (from, to) => {
    const s = await read(from, 'Next control available', state => state.ui.elements.filter(e =>
      e.tid === state.wizard.root_tid + ';btnNext' && e.allowed_actions?.includes('wizard_step')).length === 1);
    await act(s, { verb: 'wizard_step', ref: control(s, 'btnNext', 'wizard_step'), expected_stage: to });
    return read(to);
  };
  // Source and format are caller decisions. No automatic type detection result
  // is treated as confirmation of the requested schema.
  const sourceBaseline=patch?(await read('text_import_file','existing source initialized',isTextImportSourceReady)).wizard.import_source:null;
  if(patch&&Object.hasOwn(parameters.source,'max_threads')&&parameters.source.parallel_processing!==true)requireValue(sourceBaseline.fields.max_threads?.enabled!==false,'max_threads requires parallel_processing:true');
  if(patch&&boundSource)requireValue(sourceBaseline.fields.source_path.variable_mode===true,'BINDING_SOURCE_UNVERIFIED');
  // A discarded first configuration leaves a graph node with no source. There
  // is no retained schema to inspect until complete source settings are applied.
  if(patch&&!boundSource&&sourceBaseline.fields.source_path.value==='') {
    requireValue(!patch.preserveSchema,'LOGINOM_IMPORT_SCHEMA_CHANGED: source switch requires a saved configured import');
    // Preview closes without saving its source. The current operation's receipt
    // can supply one exact file, but never choose a list or invent a mask.
    if(!['source_path','source_paths','source_mask'].some(k=>Object.hasOwn(requested.source,k))
      &&typeof patch.verifiedSourcePath==='string'&&!/[｜*]/.test(patch.verifiedSourcePath))
      requested.source.source_path=patch.verifiedSourcePath;
    // Existing patches permit omitted usage. A first configuration has no
    // saved exclusions to preserve; explicitly disabled fields stay disabled.
    if(Array.isArray(requested.columns))requested.columns=requested.columns.map(c=>{
      const column={used:true,...c};
      if(!Object.hasOwn(column,'name')) {
        if(typeof column.source_name!=='string'||!/^[A-Za-z_][A-Za-z0-9_]*$/.test(column.source_name))
          throw new ImportInitialSettingsError('Invalid parameters.parameters.settings.columns.name: supply an explicit ASCII technical name (^[A-Za-z_][A-Za-z0-9_]*$) for source_name '+JSON.stringify(column.source_name)+'; keep the original CSV header in source_name and display title in label');
        column.name=column.source_name;
      }
      if(!Object.hasOwn(column,'label'))column.label=column.source_name;
      return column;
    });
    validateInitialExistingImportSettings(requested,patch.verifiedSourcePath,true);
    return configureImport(channel,requested,owner,true,undefined,false,patch.verifiedSourcePath);
  }
  if(patch && !boundSource && parameters.source.source_path===undefined&&sourceBaseline.fields.source_path.value!==patch.verifiedSourcePath)
    throw new ImportSourceMismatchError(sourceBaseline.fields.source_path.value,patch.verifiedSourcePath);
  let formatBaseline,columnBaseline;
  const capturePatchSchema=async()=>{
    await read('text_import_format','existing file parsing completed',state=>
      state.wizard.import_columns?.initial_layout?.status==='rendered_definition_layout');
    formatBaseline=(await read('text_import_format')).wizard.settings;
    // An existing «Все» node owns its schema natively; refuse before any settings
    // gesture as a binding refusal, so the configure phase discards this draft.
    if(parameters.columns?.length&&parameters.format.auto_detect_columns===undefined
      &&formatBaseline.fields.auto_detect_columns?.value===autoDetectLabels.all)throw new ImportAllModeColumnsError();
    columnBaseline=await readImportDefinitionPages(channel,{ready:state=>same(identity(state.wizard?.owner_context),identity(currentOwner))});
  };
  // Read the existing schema before changing parsing options: Loginom may
  // regenerate definitions when the source, header or delimiter changes.
  const replacingSource=patch&&!patch.preserveSchema&&!boundSource&&parameters.source.source_path!==undefined
    &&parameters.source.source_path!==sourceBaseline.fields.source_path.value;
  if(patch&&Object.keys(parameters.source).length&&!replacingSource) {
    await next('text_import_file','text_import_format');
    await capturePatchSchema();
    await previousTextImportStep(channel,{from:'text_import_format',to:'text_import_file',owner:currentOwner,read,ready:isTextImportSourceReady});
  }

  for (const name of ['source_path', 'encoding', 'rows_to_skip', 'first_line_as_title','file_info','parallel_processing','max_threads']) {
    const sequential=name==='parallel_processing'&&(requested.source?.source_paths||requested.source?.source_mask)
      &&!Object.hasOwn(requested.source,'parallel_processing');
    if(sequential)parameters.source.parallel_processing=false;
    if(['file_info','parallel_processing','max_threads'].includes(name)&&!Object.hasOwn(parameters.source,name))continue;
    if((patch||initialSourcePath||name==='source_path')&&!Object.hasOwn(parameters.source,name))continue;
    let s = await read('text_import_file'), f = field(s, name, true);
    if(name==='max_threads')requireValue(f.enabled!==false,'max_threads requires parallel_processing:true');
    const encoding = fieldsOnly && name==='encoding' ? resolveTextImportEncoding(parameters.source.encoding):null;
    const desired = encoding ? encoding.label : name==='file_info'?fileInfoLabels[parameters.source[name]]:name==='max_threads'?(parameters.source[name]==='auto'?'Автоопределение':String(parameters.source[name])): name === 'rows_to_skip' ? String(parameters.source[name]) : parameters.source[name];
    if (f.value === desired) continue;
    if(encoding||['file_info','max_threads'].includes(name)) {
      const picker=one(s.ui.elements.filter(e=>e.wizard_combo?.kind==='picker'&&e.wizard_combo.field.scope==='import_source'
        &&e.wizard_combo.field.name===name&&e.wizard_combo.field.root_ref===s.wizard.root_ref&&e.wizard_combo.field.owner_ref===f.owner_ref),'Source picker unavailable');
      await act(s,{verb:'click',ref:picker.ref});
      s=await read('text_import_file','code page option visible',state=>state.ui.elements.filter(e=>e.wizard_combo?.kind==='option'
        &&e.wizard_combo.field.scope==='import_source'&&e.wizard_combo.field.name===name&&e.wizard_combo.label===desired).length===1);
      const option=one(s.ui.elements.filter(e=>e.wizard_combo?.kind==='option'&&e.wizard_combo.field.scope==='import_source'
        &&e.wizard_combo.field.name===name&&e.wizard_combo.field.root_ref===s.wizard.root_ref&&e.wizard_combo.field.owner_ref===f.owner_ref&&e.wizard_combo.label===desired),'Exact source option unavailable');
      await act(s,{verb:'select_wizard_option',ref:option.ref});
    } else if (['first_line_as_title','parallel_processing'].includes(name)) await act(s, { verb: 'set_checked', ref: f.display_ref, checked: desired });
    else {
      await act(s, { verb: 'fill', ref: f.input_ref, text: desired });
      s = await read('text_import_file'); f = field(s, name, true);
      await act(s, { verb: 'press', ref: f.input_ref, key: 'Tab' });
    }
    s = await read('text_import_file', 'source value applied: ' + name, state =>
      state.wizard.import_source.fields[name]?.value === desired);
    requireValue(field(s, name, true).value === desired, 'Source value was not applied: ' + name);
  }
  const sourceReadback = (await read('text_import_file')).wizard.import_source;
  const sourcePathChanged=patch&&sourceBaseline.fields.source_path.value!==sourceReadback.fields.source_path.value;
  if(patch)requireValue(Object.keys(sourceBaseline.fields).filter(k=>!Object.hasOwn(parameters.source,k))
    .every(k=>sourceReadback.fields[k]?.value===sourceBaseline.fields[k].value),'Unrequested source parameter changed');
  await next('text_import_file', 'text_import_format');
  if(fieldsOnly)await read('text_import_format','initial file parsing completed',state=>
    state.wizard.import_columns?.initial_layout?.status==='rendered_definition_layout');
  if(initialSourcePath) {
    requireValue(sourceReadback.fields.source_path.value===initialSourcePath,'Existing source does not match the verified upload');
    // An omitted rows_to_skip keeps the observed native integer of this wizard.
    const skip=sourceReadback.fields.rows_to_skip;
    if(!Object.hasOwn(parameters.source,'rows_to_skip')&&skip?.status==='observed'&&/^[0-9]+$/.test(skip.value))
      parameters.source.rows_to_skip=requested.source.rows_to_skip=Number(skip.value);
    const preview=(await read('text_import_format','initial import preview defaults')).wizard.settings;
    const labels={delimiter:Object.fromEntries(Object.entries(delimiterLabels).map(([value,label])=>[label,value])),
      decimal_separator:{'Точка (.)':'.','Запятая (,)':','},
      text_qualifier:{'Двойная кавычка (")':'"',"Одинарная кавычка (')":"'",'Обратная кавычка (`)':'`','Нет':''}};
    for(const name of ['delimiter','decimal_separator','null_marker','text_qualifier']) {
      const f=preview?.fields?.[name];
      if(!Object.hasOwn(parameters.format,name)&&f?.status==='observed'&&f.truncated!==true)
        parameters.format[name]=labels[name]?.[f.value]??f.value;
    }
    // Validate the format now; data kinds still await the parsed definitions
    // after explicit format changes. No value comes from another operation.
    validateInitialExistingImportSettings({...parameters,source:requested.source},initialSourcePath,true);
    if(!['delimiter','decimal_separator','null_marker','text_qualifier'].every(k=>Object.hasOwn(parameters.format,k)))
      throw new ImportInitialSettingsError('Format parameters are incomplete');
  }
  if(patch&&!columnBaseline)await capturePatchSchema();
  // Capture the retained output layout only after the verified replacement
  // file can be parsed, before applying format/type/column changes.
  if(patch?.captureOutputLayout)await patch.captureOutputLayout();
  const formatRequested=k=>Object.hasOwn(parameters.format,k)||k==='analysis_rows'&&parameters.analysis?.rows!==undefined;
  let delimiterChanged=false;
  // Delimiter precedes the dependent layout. Detection mode and analysis
  // remain separate because they can enable controls or replace definitions.
  const formatOrder=name=>name==='delimiter'?-1:name==='auto_detect_columns'?1:0;
  const formatEntries=Object.entries(parameters.format).sort(([a],[b])=>formatOrder(a)-formatOrder(b));
  for (const [name,requested] of formatEntries) {
    const text=name==='auto_detect_columns'?autoDetectLabels[requested]:requested;
    let s = await read('text_import_format'); const f = field(s, name);
    if (f.value === text) continue;
    if(name==='delimiter')delimiterChanged=f.value!==delimiterLabels[requested];
    if(name==='multiple_delimiters'||name==='variant_as_general_type'){
      await act(s,{verb:'set_checked',ref:f.display_ref,checked:text});
      await read('text_import_format','format checkbox applied',state=>state.wizard.settings?.fields[name]?.value===text);
      continue;
    }
    // Native editable combo resolves typed NULL to the first case-insensitive
    // match (null) on blur. Select the exact observed built-in, never retype it.
    if (name === 'date_format' || name === 'date_separator' || name === 'auto_detect_columns' || name === 'null_marker' && ['null', 'NULL'].includes(text)) {
      const label=name==='date_separator'?{'.':'Точка (.)','/':'Слэш (/)','\\':'Обратный слэш (\\)','-':'Дефис (-)'}[text]:text;
      const rootRef = s.wizard.root_ref;
      const owns = e => e.wizard_combo?.field && (e.wizard_combo.field.scope ?? 'import_format') === 'import_format'
        && e.wizard_combo.field.name === name && e.wizard_combo.field.owner_ref === f.owner_ref
        && e.wizard_combo.field.root_ref === rootRef;
      const picker = name!=='null_marker'?textImportFormatChoice(s,name,'picker'):
        one(s.ui.elements.filter(e=>owns(e)&&e.wizard_combo.kind==='picker'),'Exact Null marker picker unavailable');
      await act(s, {verb:'click', ref:picker.ref});
      s = await read('text_import_format', 'exact Null marker option visible', state =>
        state.ui.elements.filter(e => owns(e) && e.wizard_combo.kind === 'option' && e.wizard_combo.label === label).length === 1);
      const option = name!=='null_marker'?textImportFormatChoice(s,name,'option',label):
        one(s.ui.elements.filter(e=>owns(e)&&e.wizard_combo.kind==='option'&&e.wizard_combo.label===label),'Exact Null marker option unavailable');
      await act(s, {verb:'select_wizard_option', ref:option.ref});
      const after = field(await read('text_import_format', 'exact Null marker applied', state =>
        state.wizard.settings.fields[name]?.value === label), name);
      requireValue(after.value === label && after.owner_ref === f.owner_ref && after.input_ref === f.input_ref,
        'Import format field or exact label changed after selection');
    } else await setImportFormatField(channel,s,name,text);
  }
  // Loginom Help / import/txt and E2E sColumnDefsTuning.toolbar: RefreshAll, RefreshData.
  const refreshDefinitions=async(button,what,expectedCount)=>{
    const suffix='ImportTextFileParamsWizard;ColumnDefsTuning;'+button;
    const refreshReady=state=>{
      const w=state.wizard;
      if(w?.status==='observed'&&!same(identity(w.owner_context),identity(currentOwner)))throw Error('Text import wizard owner changed');
      return w?.status==='observed'&&w.stage==='text_import_format'
        &&state.ui.elements.filter(e=>e.tid===w.root_tid+';'+suffix&&e.allowed_actions?.includes('click')).length===1;
    };
    // Refresh can encounter the same late format repaint as Back. Reuse
    // epoch confirmation and the bounded no-effect recovery, never replay a click.
    const confirmIdentity=state=>state.dom_epoch;
    const layoutSettled=state=>expectedCount!==undefined
      &&state.wizard.import_columns?.page?.status==='complete_definition_page'
      &&state.wizard.import_columns.page.total_columns===expectedCount;
    const before=await read('text_import_format',what+' refresh available',
      state=>layoutSettled(state)||refreshReady(state),{confirmIdentity});
    if(layoutSettled(before))return;
    await channel.perform({condition:'text_import_format: '+what+' refresh available',
      initialObservation:before,ready:refreshReady,confirmIdentity,
      identity:state=>({owner:identity(state.wizard.owner_context),root_tid:state.wizard.root_tid,stage:state.wizard.stage,
        fields:Object.fromEntries(Object.entries(state.wizard.settings.fields).map(([name,f])=>[name,{status:f.status,truncated:f.truncated,value:f.value}]))}),
      resolve:state=>({verb:'click',ref:control(state,suffix,'click')})});
    const refreshed=await read('text_import_format',what+' refreshed',state=>
      state.wizard.import_columns?.initial_layout?.status==='rendered_definition_layout');
    requireValue(Object.keys(before.wizard.settings.fields).every(k=>
      refreshed.wizard.settings.fields[k]?.status==='observed'&&refreshed.wizard.settings.fields[k].truncated!==true
      &&refreshed.wizard.settings.fields[k].value===before.wizard.settings.fields[k].value),
      'Source schema refresh changed parsing settings');

  };
  const analysis=parameters.analysis;
  if(analysis?.rows!==undefined) {
    const rows=String(analysis.rows);
    const s=await read('text_import_format','analysis rows field ready',state=>{const f=state.wizard.settings.fields.analysis_rows;return f?.status==='observed'&&f.enabled&&!f.read_only;});
    if(s.wizard.settings.fields.analysis_rows.value!==rows) {
      await setImportFormatField(channel,s,'analysis_rows',rows);
      await read('text_import_format','analysis rows applied',state=>state.wizard.settings.fields.analysis_rows?.value===rows);
    }
  }
  const refreshReplacement=sourcePathChanged&&!patch.preserveSchema&&analysis?.refresh!=='all';
  // A full refresh for a replacement file also recalculates types.
  if(analysis?.refresh&&!refreshReplacement)
    await refreshDefinitions(analysis.refresh==='all'?'btnRefreshAll':'btnRefreshData','requested definitions analysis');
  let parsedColumns;
  if(patch) {
    const after=(await read('text_import_format')).wizard.settings;
    requireValue(Object.keys(formatBaseline.fields).filter(k=>!formatRequested(k))
      .every(k=>after.fields[k]?.value===formatBaseline.fields[k].value),'Unrequested format parameter changed');
    if(refreshReplacement) {
      // With automatic columns disabled, changing the file keeps the old
      // configured definitions. Refresh only this explicitly replaced source;
      // reconcile below restores retained settings by name, not old position.
      await refreshDefinitions('btnRefreshAll','replacement source definitions');
    }
    const parsedSchema=await readImportDefinitionPages(channel,{ready:state=>same(identity(state.wizard?.owner_context),identity(currentOwner))});
    if(patch.preserveSchema)requireValue(parsedSchema.fields.length===columnBaseline.fields.length
      &&parsedSchema.fields.every((c,i)=>['name','label','type','data_kind','used','index'].every(k=>c[k]===columnBaseline.fields[i][k])),
      'LOGINOM_IMPORT_SCHEMA_CHANGED: source switch changed column definitions; execution refused');
    parsedColumns=parsedSchema.fields;
    // Native detection owns the schema after an explicit analysis or in «Все»
    // after a source change; «Только новые» keeps old fields and adds new ones.
    const mode=parameters.format.auto_detect_columns??autoDetectMode(formatBaseline.fields.auto_detect_columns?.value);
    parameters.columns=analysis?.refresh||mode==='all'&&sourcePathChanged
      ?mergeImportColumnPatch(parsedSchema.fields,parameters.columns)
      :reconcileImportColumnPatch(columnBaseline.fields,parsedSchema.fields,parameters.columns,{schemaChangeRequested:
        Object.keys(parameters.source).length>0||Object.keys(parameters.format).length>0,acceptNewFields:['new','all'].includes(mode)});
  } else if(fieldsOnly) {
    const readDefinitions=()=>readImportDefinitionPages(channel,{
      ready:state=>same(identity(state.wizard?.owner_context),identity(currentOwner))});
    let parsed=await readDefinitions();
    // Loginom can acknowledge the new delimiter while retaining the old layout.
    // Rebuild once before applying the caller's explicit column settings.
    if(delimiterChanged&&!autoTypesRequested(parameters)&&parsed.total_columns!==parameters.columns.length){
      await refreshDefinitions('btnRefreshAll','changed delimiter definitions',parameters.columns.length);
      parsed=await readDefinitions();
    }
    parsedColumns=parsed.fields;
    if(initialSourcePath) {
      if(parameters.columns)parameters.columns=resolveImportSourceColumns(bindHeaderlessColumns(parameters.columns,parsed.fields,requested.source?.first_line_as_title===false),parsed.fields).map(c=>{
        const field=parsed.fields.find(f=>f.name===(c.source_name??c.name));
        return initialImportColumnKind(c,field);
      });
      validateInitialExistingImportSettings({...parameters,source:requested.source},initialSourcePath);
    }
    if(autoTypesRequested(parameters)) {
      parameters.columns=mergeImportColumnPatch(parsed.fields,parameters.columns??[]);
    } else {
      if(parsed.total_columns!==parameters.columns.length)
        throw new ImportColumnCountError(parameters.columns.length,parsed.fields);
      parameters.columns=bindImportSourceColumns(parameters.columns,parsed.fields,{headerless:requested.source?.first_line_as_title===false});
    }
  }
  const columns = s => {
    const c = s.wizard.import_columns;
    if(fieldsOnly){
      requireValue(c?.page?.status==='complete_definition_page'&&c.page.total_columns===parameters.columns.length
        &&c.page.offset===columnOffset&&c.fields.every((f,i)=>f.status==='observed'&&f.index===columnOffset+i),
      'Configured import definition page is incomplete');
      return c.fields;
    }
    requireValue(c?.definition_coverage?.status === 'complete_configured_columns' && c.truncated === false
      && c.fields?.length === parameters.columns.length && c.definition_coverage.count === c.fields.length
      && c.fields.every((f, i) => f.status === 'observed' && f.index === i), 'Configured columns are not completely visible');
    return c.fields;
  };
  const revealPreview=async(s,ready)=>{
    const tid=s.wizard.root_tid+';ImportTextFileParamsWizard;ColumnDefsTuning;grdData;grd-1;tbl';
    const grid=s.ui.elements.find(e=>e.tid===tid),box=grid?.bounding_box;
    if(!grid?.scroll||grid.allowed_actions.includes('scroll_horizontal')||!box||!(box.height>0)
      ||!(box.y+box.height>s.geometry?.viewport?.height))return s;
    const fieldRefs=new Set(columns(s).flatMap(c=>Object.values(c.cell_refs??{})));
    const anchors=s.ui.elements.filter(e=>e.tid?.startsWith(s.wizard.root_tid+';ImportTextFileParamsWizard;')
      &&(e.scroll?.ref===grid.scroll.ref||fieldRefs.has(e.ref))
      &&e.scroll&&e.allowed_actions.includes('scroll')&&e.interaction?.state==='point_observed');
    requireValue(new Set(anchors.map(e=>e.scroll.ref)).size<=1,'Import preview vertical scroll owner ambiguous');
    const anchor=one(anchors.slice(0,1),
      'Import preview vertical scroll anchor unavailable');
    const describe=state=>{
      const view=one(state.ui.elements.filter(e=>e.tid===tid),'Import preview disappeared');
      const a=one(state.ui.elements.filter(e=>e.tid===anchor.tid&&e.allowed_actions.includes('scroll')
        &&e.interaction?.state==='point_observed'),'Import preview anchor changed');
      requireValue(state.wizard.stage==='text_import_format'&&view.scroll?.ref===grid.scroll.ref
        &&a.scroll?.ref===anchor.scroll.ref,'Import preview scroll owner changed');
      return {owner:identity(state.wizard.owner_context),root:state.wizard.root_ref,page:state.wizard.import_columns.page,
        fields:columns(state).map(c=>Object.fromEntries(['index','name','label','type','data_kind','used'].map(k=>[k,c[k]]))),scroll:a.scroll};
    };
    const before=describe(s),delta=Math.min(1000,before.scroll.max_top-before.scroll.top);
    requireValue(delta>0,'Import preview vertical scroll boundary reached');
    await channel.perform({condition:'reveal import preview above wizard footer',initialObservation:s,
      ready:state=>same(describe(state),before),identity:describe,
      resolve:state=>({verb:'scroll',ref:one(state.ui.elements.filter(e=>e.tid===anchor.tid),'Import preview anchor changed').ref,delta_y:delta})});
    const fresh=await read('text_import_format','import preview vertically revealed',ready),after=describe(fresh);
    requireValue(after.scroll.top>before.scroll.top,'Import preview vertical scroll made no progress');
    requireValue(after.scroll.ref===before.scroll.ref&&after.scroll.max_top===before.scroll.max_top
      &&same({...after,scroll:before.scroll},before),'Import preview changed during vertical reveal');
    return fresh;
  };
  const scrollField=async(s,c,scroller,delta)=>{
    const describe=state=>{
      const field=state.wizard?.import_columns?.fields?.find(f=>f.index===c.index);
      const owner=one(state.ui.elements.filter(e=>e.tid===scroller.tid&&e.allowed_actions.includes('scroll_horizontal')),
        'Import field scroll owner changed');
      requireValue(state.wizard?.stage==='text_import_format'&&field?.status==='observed'
        &&owner.horizontal_scroll?.ref===owner.ref,'Import field scroll binding is incomplete');
      return {owner:identity(state.wizard.owner_context),field:Object.fromEntries(['index','name','label','type','data_kind','used'].map(k=>[k,field[k]])),
        page:state.wizard.import_columns.page,
        scroll:{tid:owner.tid,left:owner.horizontal_scroll.left,max_left:owner.horizontal_scroll.max_left}};
    };
    const expected=describe(s);
    await channel.perform({condition:'reveal bound import field '+c.index,initialObservation:s,
      ready:state=>same(describe(state),expected),identity:describe,
      resolve:state=>({verb:'scroll_horizontal',ref:one(state.ui.elements.filter(e=>e.tid===scroller.tid),'Unique import scroller required').ref,delta_x:delta})});
  };
  for (let i = 0; i < parameters.columns.length; i++) {
    columnOffset=fieldsOnly?Math.floor(i/8)*8:0;
    // A complete initial page sweep already read these values. A no-op column
    // needs no five extra browser reads. Every edit still starts with fresh refs,
    // and the final complete sweep verifies all fields, including skipped ones.
    if(fieldsOnly&&['name','label','type','data_kind','used'].every(k=>parsedColumns[i][k]===parameters.columns[i][k]))continue;
    for (const property of ['type', 'data_kind']) {
      const definitionReady=state=>fieldsOnly?state.wizard.import_columns?.page?.status==='complete_definition_page'
        :state.wizard.import_columns?.definition_coverage?.status==='complete_configured_columns'
          &&state.wizard.import_columns?.fields?.length===parameters.columns.length;
      let s = await read('text_import_format', 'complete configured columns', definitionReady), c = columns(s).find(f=>f.index===i);
      const desired=parameters.columns[i];
      const wanted=fieldsOnly?{...desired,name:desired.source_name??desired.name,label:c.label,used:c.used}:desired;
      requireValue(c.name === wanted.name && c.label === wanted.label && c.used === wanted.used,
        'Column names, labels or selection differ; this candidate only changes type and data kind');
      if (c[property] === wanted[property]) continue;
      if(fieldsOnly) {
        s=await revealPreview(s,definitionReady);c=columns(s).find(f=>f.index===i);
        // Scroll only through Loginom's observed shared preview scroller.
        // Each bounded move gets a fresh page before selecting a field.
        for(let moves=0;moves<200;moves++) {
          const target=s.ui.elements.find(e=>e.ref===c.cell_refs[property]);
          if(importFieldHasCompleteLayout(s,target))break;
          const scroller=one(s.ui.elements.filter(e=>e.tid===s.wizard.root_tid+';ImportTextFileParamsWizard;ColumnDefsTuning;grdData;grd-1;tbl'
            &&e.allowed_actions.includes('scroll_horizontal')),'Import field has no observed horizontal scroller');
          const delta=importFieldRevealDelta(target,scroller);
          if(delta===0){requireValue(target?.interaction?.state==='point_observed','Import field is covered');break;}
          await scrollField(s,c,scroller,delta);
          s=await read('text_import_format','requested column revealed',definitionReady);c=columns(s).find(f=>f.index===i);
          requireValue(c.name===wanted.name&&c.label===wanted.label&&c.used===wanted.used,'Import field changed while scrolling');
        }
        requireValue(s.ui.elements.find(e=>e.ref===c.cell_refs[property])?.interaction?.state==='point_observed','Import column reveal budget exceeded');
      }
      const editing = await openImportColumnEditorBound(channel,read,s,i,property,wanted.name);
      let editor = editing.wizard.import_column_editor;
      requireValue(editor?.status === 'observed' && editor.index === i && editor.property === property
        && editor.name === wanted.name && editor.picker_status === 'observed', 'Column editor binding is incomplete');
      const picker = await channel.perform({ condition: 'same import column picker: ' + i + '/' + property,
        initialObservation: editing,
        ready: state => state.wizard?.stage === 'text_import_format'
          && state.wizard.import_column_editor?.status === 'observed'
          && state.wizard.import_column_editor.index === i
          && state.wizard.import_column_editor.name === wanted.name
          && state.wizard.import_column_editor.property === property
          && state.wizard.import_column_editor.picker_status === 'observed',
        identity: state => {
          const e=state.wizard.import_column_editor;
          return {owner:identity(state.wizard.owner_context),index:e.index,name:e.name,label:e.label,
            property:e.property,value:e.canonical_value,used:e.used,other_property:e.other_property,other_value:e.other_value};
        },
        resolve: state => ({verb:'click',ref:state.wizard.import_column_editor.picker_ref}),
      });
      editor = picker.output.wizard?.import_column_editor;
      requireValue(editor?.status === 'observed' && editor.index === i && editor.name === wanted.name
        && editor.property === property, 'Opened picker lost its column binding');
      const label = property === 'type' ? types[wanted.type] : wanted.data_kind;
      const choosing = await read('text_import_format', 'column option: ' + i + '/' + property, state =>
        state.ui.elements.filter(e => e.allowed_actions?.includes('select_wizard_option')
          && e.wizard_combo?.kind === 'option' && e.wizard_combo.label === label
          && e.wizard_combo.field?.owner_ref === editor.owner_ref
          && e.wizard_combo.field?.name === property).length === 1);
      await selectImportColumnOption(channel,choosing,i,property,label);
      requireValue(columns(await read('text_import_format', 'column value applied: ' + i + '/' + property, state =>
        state.wizard.import_columns?.fields?.find(f=>f.index===i)?.[property] === wanted[property])).find(f=>f.index===i)[property] === wanted[property], 'Column readback differs');
    }
    if(fieldsOnly) {
      const wanted=parameters.columns[i];
      const ready=s=>s.wizard.import_columns?.page?.status==='complete_definition_page';
      let s=await read('text_import_format','field metadata ready',ready);
      for(const property of ['name','label','used']) {
        let c=columns(s).find(f=>f.index===i);
        if(c[property]===wanted[property])continue;
        s=await revealPreview(s,ready);c=columns(s).find(f=>f.index===i);
        const before={name:c.name,label:c.label,type:c.type,data_kind:c.data_kind,used:c.used};
        const associated=c.label_associated===true;
        for(let moves=0;moves<200;moves++) {
          const target=s.ui.elements.find(e=>e.ref===c.cell_refs[property]);
          if(importFieldHasCompleteLayout(s,target))break;
          const scroller=one(s.ui.elements.filter(e=>e.tid===s.wizard.root_tid+';ImportTextFileParamsWizard;ColumnDefsTuning;grdData;grd-1;tbl'
            &&e.allowed_actions.includes('scroll_horizontal')),'Import field has no observed horizontal scroller');
          const delta=importFieldRevealDelta(target,scroller);
          if(delta===0){requireValue(target?.interaction?.state==='point_observed','Import metadata cell is covered');break;}
          await scrollField(s,c,scroller,delta);
          s=await read('text_import_format','metadata cell revealed',ready);c=columns(s).find(f=>f.index===i);
          requireValue(Object.keys(before).every(k=>c[k]===before[k]),'Import metadata changed while scrolling');
        }
        requireValue(s.ui.elements.find(e=>e.ref===c.cell_refs[property])?.interaction?.state==='point_observed','Import metadata reveal budget exceeded');
        await act(s,{verb:'click',ref:c.cell_refs[property]});
        if(property!=='used') {
          const editorReady=state=>{const e=state.wizard.import_column_editor;return e?.status==='observed' && e.index===i
            && e.property===property && e.name===before.name
            && (e.label===before.label || property==='name' && associated && e.label_associated===true && e.label===e.value)
            && e.type===before.type && e.data_kind===before.data_kind && e.used===before.used && e.original_value===before[property];};
          const editorIdentity=state=>{
            const e=state.wizard.import_column_editor;
            return {owner:identity(state.wizard.owner_context),index:e.index,name:e.name,label:e.label,
              property:e.property,value:e.value,original_value:e.original_value,type:e.type,data_kind:e.data_kind,used:e.used};
          };
          s=await read('text_import_format','bound metadata text editor',editorReady);
          // Native attribute updates can invalidate the snapshot before typing,
          // too. Refresh only a proved no-effect refusal on this unchanged editor.
          await channel.perform({condition:'fill bound import metadata: '+i+'/'+property,initialObservation:s,
            ready:state=>state.wizard?.stage==='text_import_format'&&editorReady(state),
            identity:editorIdentity,
            resolve:state=>({verb:'fill',ref:state.wizard.import_column_editor.input_ref,text:wanted[property]})});
          s=await read('text_import_format','metadata draft text entered',state=>editorReady(state)
            && state.wizard.import_column_editor.value===wanted[property]);
          // A native editor may update DOM attributes after typing. Refresh only
          // a proved pre-gesture refusal, keeping the same owner and draft value.
          await channel.perform({condition:'commit bound import metadata: '+i+'/'+property,initialObservation:s,
            ready:state=>state.wizard?.stage==='text_import_format'&&editorReady(state)
              &&state.wizard.import_column_editor.value===wanted[property],
            identity:editorIdentity,
            resolve:state=>({verb:'press',ref:state.wizard.import_column_editor.input_ref,key:'Enter'})});
        }
        s=await read('text_import_format','metadata cell committed',state=>ready(state)
          && state.wizard.import_columns.fields.find(f=>f.index===i)?.[property]===wanted[property]);
        c=columns(s).find(f=>f.index===i);
        requireValue(c.type===before.type && c.data_kind===before.data_kind
          && (property==='used'||c.used===before.used) && (property==='name'||c.name===before.name)
          && (property==='name'||property==='label'||c.label===before.label),'Metadata editing changed another column property');
      }
    }
  }
  const formatted = await read('text_import_format');
  if(patch)requireValue(Object.keys(formatBaseline.fields).filter(k=>!formatRequested(k))
    .every(k=>formatted.wizard.settings?.fields[k]?.status==='observed'
      &&formatted.wizard.settings.fields[k].truncated!==true
      &&formatted.wizard.settings.fields[k].value===formatBaseline.fields[k].value),
    'Unrequested format parameter changed during column configuration');
  const schemaReadback = columns(formatted);
  if(fieldsOnly) {
    const schema=await readImportDefinitionPages(channel,{expectedCount:parameters.columns.length,
      ready:state=>same(identity(state.wizard?.owner_context),identity(currentOwner))});
    requireValue(schema.fields.every((c,i)=>['name','label','type','data_kind','used'].every(k=>c[k]===parameters.columns[i][k])),
      'Configured import definitions differ');
    return {verified:true,cleanup_complete:true,effect_possible:true,source:sourceReadback,
      format:formatted.wizard.settings,columns:schema.fields,schema_id:schema.schema_id,
      ...(patch?{preservation:{source_before:sourceBaseline,format_before:formatBaseline,columns_before:columnBaseline.fields,source_schema_refreshed:sourcePathChanged&&!patch.preserveSchema}}:{}),
      settings_applied:false,reopen_performed:false,next_stage:'output_mapping',package_saved:false,execution_started:false};
  }
  const mapping = await next('text_import_format', 'output_mapping');
  const output = mapping.wizard.output_columns;
  requireValue(output?.definition_coverage?.status === 'complete_configured_rows'
    && output.definition_coverage.count === parameters.columns.length && output.fields?.length === parameters.columns.length
    && output.fields.every((c, i) => c.status === 'observed' && c.name === parameters.columns[i].name
      && c.label === parameters.columns[i].label && c.type === parameters.columns[i].type
      && c.data_kind === parameters.columns[i].data_kind && c.source?.status === 'rendered_source'
      && c.source.label === parameters.columns[i].label && c.source.type === parameters.columns[i].type),
  'Output mapping does not match the complete requested schema');
  const done = await next('output_mapping', 'done');
  const finished = await act(done, { verb: 'finish_wizard', ref: control(done, 'btnDone', 'finish_wizard') });
  const receipt = one(finished.trace.filter(e => e.event === 'wizard_finish_graph_verified'), 'Wizard finish graph receipt is missing');
  const nodeLabel = receipt.node?.node_label;
  requireValue(typeof nodeLabel === 'string' && nodeLabel.length > 0, 'Finished node identity is absent');
  let graph = await channel.observe({ condition: 'saved node incarnation stable after Done', confirmIdentity: state => state.ui.elements.filter(e =>
    e.graph_node?.node_label === nodeLabel && e.graph_node.part === 'body').map(e => e.ref), ready: state =>
    state.wizard?.status === 'absent' && state.ui.elements.filter(e => e.graph_node?.node_label === nodeLabel
      && e.graph_node.part === 'body' && e.allowed_actions?.includes('click')).length === 1 });
  requireValue(graph.wizard?.status === 'absent', 'Wizard is still open after Done');
  const body = one(graph.ui.elements.filter(e => e.graph_node?.node_label === nodeLabel
    && e.graph_node.part === 'body' && e.allowed_actions?.includes('click')), 'Finished graph node is ambiguous');
  await channel.act({ verb: 'click', ref: body.ref });
  graph = await channel.observe({ condition: 'saved node settings available', ready: state =>
    state.wizard?.status === 'absent' && state.ui.elements.filter(e => e.wizard_open?.node?.node_label === nodeLabel
      && e.allowed_actions?.includes('open_wizard')).length === 1 });
  const settings = one(graph.ui.elements.filter(e => e.wizard_open?.node?.node_label === nodeLabel
    && e.allowed_actions?.includes('open_wizard')), 'Finished node settings control is absent');
  const opened = await channel.act({ verb: 'open_wizard', ref: settings.ref });
  const reopenedOwner = opened.output.wizard?.owner_context;
  requireValue(reopenedOwner?.status === 'observed'
    && reopenedOwner.node.tid === owner.path.at(-3).tid + '>' + nodeLabel
    && same(reopenedOwner.path.slice(0, -2).map(x => ({ tid: x.tid, label: x.label })),
      owner.path.slice(0, -2).map(x => ({ tid: x.tid, label: x.label }))), 'Reopened wizard belongs to a different node');
  currentOwner = reopenedOwner;
  const reopenedSource = await read('text_import_file');
  for (const [name, desired] of Object.entries(parameters.source)) requireValue(
    field(reopenedSource, name, true).value === (name === 'rows_to_skip' ? String(desired) : desired),
    'Saved source differs after reopening: ' + name);
  const reopenedFormat = await next('text_import_file', 'text_import_format');
  const displayValues = {
    delimiter: delimiterLabels,
    text_qualifier: { '"': 'Двойная кавычка (")', "'": "Одинарная кавычка (')", '`': 'Обратная кавычка (`)', '': 'Нет' },
    decimal_separator: { '.': 'Точка (.)', ',': 'Запятая (,)' },
  };
  for (const [name, desired] of Object.entries(parameters.format)) {
    const actual = field(reopenedFormat, name).value;
    requireValue(actual === desired || actual === displayValues[name]?.[desired], 'Saved format differs after reopening: ' + name);
  }
  requireValue(columns(reopenedFormat).every((c, i) => Object.keys(parameters.columns[i]).every(k => c[k] === parameters.columns[i][k])),
    'Saved columns differ after reopening');
  const reopenedMapping = await next('text_import_format', 'output_mapping');
  const projection = c => ({ name: c.name, label: c.label, type: c.type, data_kind: c.data_kind, usage: c.usage,
    source: { status: c.source?.status, label: c.source?.label, type: c.source?.type } });
  const actualOutput = reopenedMapping.wizard.output_columns;
  requireValue(actualOutput?.definition_coverage?.status === 'complete_configured_rows'
    && actualOutput.definition_coverage.count === output.fields.length
    && same(actualOutput.fields.map(projection), output.fields.map(projection))
    && actualOutput.auto_sync?.status === 'observed' && output.auto_sync?.status === 'observed'
    && actualOutput.auto_sync.value === output.auto_sync.value, 'Saved output mapping differs after reopening');
  const readbackDone = await next('output_mapping', 'done');
  await channel.act({ verb: 'finish_wizard', ref: control(readbackDone, 'btnDone', 'finish_wizard') });
  return { source: sourceReadback, format: formatted.wizard.settings, columns: schemaReadback,
    output_columns: output, settings_readback_verified: true, reopen_required: false, node_label: nodeLabel,
    package_saved: false, execution_started: false };
}
