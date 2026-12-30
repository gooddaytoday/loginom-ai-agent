import {sameJsonValues,sameRestEchoValues} from './tree-conversion.mjs';
import {createHash} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {calculatorConfigurationReadback} from '../../packages/loginom-runtime/client/lib/calculator-readback.mjs';
import {alignReadSchema,NODE_READ_MODE} from '../../packages/loginom-runtime/client/lib/node-read-contract.mjs';
const need=(v,m)=>{if(!v)throw Error(m);};
// Read the first CSV record, including quoted separators/newlines and UTF-8 BOM.
// The complete downloaded file is checked by the scenario's file oracle.
export function parseExportCsvHeader(text,delimiter=','){
 need(typeof text==='string'&&text.length<=16777216&&[',',';','\t'].includes(delimiter),'COLD_EXPORT_CSV_INVALID');
 const fields=[];let value='',quoted=false,closed=false;
 if(text.startsWith('\uFEFF'))text=text.slice(1);
 for(let i=0;i<text.length;i++){
  need(i<65536,'COLD_EXPORT_CSV_HEADER_BOUND');
  const c=text[i];
  if(quoted){
   if(c!=='"'){value+=c;continue;}
   if(text[i+1]==='"'){value+='"';i++;continue;}
   quoted=false;closed=true;continue;
  }
  if(c===delimiter){fields.push(value);value='';closed=false;continue;}
  if(c==='\r'||c==='\n'){fields.push(value);return fields;}
  need(!closed,'COLD_EXPORT_CSV_INVALID');
  if(c==='"'){need(value==='','COLD_EXPORT_CSV_INVALID');quoted=true;continue;}
  value+=c;
 }
 need(!quoted&&text.length>0,'COLD_EXPORT_CSV_INVALID');
 fields.push(value);return fields;
}
export function selectStage1SeedTree(graph,label){
 const workflowId=graph.workflow_ref?.workflow_id;
 need(graph.complete===true&&typeof graph.document_id==='string'&&graph.document_id
  &&typeof workflowId==='string'&&workflowId&&Array.isArray(graph.nodes),'COLD_STAGE1_SEED_SOURCE');
 const matches=graph.nodes.filter(node=>node.label===label);
 const [source]=matches;
 need(matches.length===1&&source.ref?.document_id===graph.document_id&&source.ref.workflow_id===workflowId
  &&typeof source.ref.node_id==='string'&&source.ref.node_id&&Array.isArray(source.outputs)
  &&source.outputs.filter(port=>port===0).length===1&&source.output_kinds?.[source.outputs.indexOf(0)]==='tree',
 'COLD_STAGE1_SEED_SOURCE');
 return source;
}
export function verifyStage1NativeTreeRead(read,execution){
 const output=read?.output;
 need(read?.verified===true&&read.cleanup_complete===true
  &&execution?.status==='completed'&&execution.verified===true&&execution.owner_verified===true
  &&typeof execution.execution_id==='string'&&execution.execution_id.length>0
  &&output?.port===0&&output.port_kind==='tree'&&typeof output.port_guid==='string'&&output.port_guid.length>0
  &&output.execution_id===execution.execution_id&&output.fresh===true&&output.sample_complete===true
  &&output.freshness_basis==='completed_execution_port_source','COLD_STAGE1_TREE_READ');
 return output;
}
export function verifyStage1ColdTreeRead(read,execution,binding){
 const output=verifyStage1NativeTreeRead(read,execution);
 need(output.port_guid===binding?.port_guid,'COLD_STAGE1_TREE_READ');
 return output;
}
export function parseExpectedXmlExport(expected){
 const xml=expected.xml_export;
 if(xml===undefined)return null;
 need(expected.nodes.filter(n=>n.type==='exports.xml').length===1
  &&Array.isArray(expected.outputs)&&expected.outputs.length===0
  &&typeof xml?.destination==='string'&&xml.destination.startsWith('/')&&xml.destination.endsWith('.xml')
  &&isDeepStrictEqual(xml.effects,{
   kind:'create_xml',scope:'private_run_directory',before:'destination_absent',
   after:'one_new_complete_xsd_valid_file_at_exact_destination',writes_per_case:1,overwrite_allowed:false,
   other_file_changes_allowed:false,cold_execute_forbidden:true,retry_requires_reconciliation:true,
  }),'EXPECTED_XML_EFFECTS');
 return xml;
}
export function matchColdXmlTableOutputs(actual,expectedOutputs,owner){
 const executionId=actual[0]?.execution?.execution_id;
 const portGuids=new Set(actual.map(a=>a.data?.port_guid));
 need(actual.length===expectedOutputs.length&&typeof executionId==='string'&&executionId.length>0
  &&portGuids.size===actual.length&&actual.every((a,i)=>
   a.node.node_id===owner.node_id&&a.output_port===expectedOutputs[i].output_port
   &&a.data?.port===a.output_port&&typeof a.data.port_guid==='string'&&a.data.port_guid.length>0
   &&a.execution.execution_id===executionId&&a.data.execution_id===executionId),
 'COLD_XML_TABLE_OWNER');
 return actual.map((a,i)=>({expected_index:i,node:a.node,output_port:a.output_port,execution:a.execution}));
}
export function parseExpectedOutputs(expected){
 need(expected&&typeof expected.package_path==='string'&&expected.package_path.endsWith('.lgp'),'EXPECTED_PACKAGE_PATH_REQUIRED');
 need(Array.isArray(expected.nodes),'EXPECTED_SHAPE_INVALID');
 const xmlExport=parseExpectedXmlExport(expected);
 const multiple=Object.hasOwn(expected,'outputs');
 need(!multiple||!['columns','rows','output_node_type'].some(k=>Object.hasOwn(expected,k)),'EXPECTED_MIXED_OUTPUT_FORMS');
 const fields=['output_node_type','output_node_label','columns','rows','ordered','output_port','column_order','export_destination','header'];
 const outputs=multiple?expected.outputs:[Object.fromEntries(fields.filter(k=>Object.hasOwn(expected,k)).map(k=>[k,expected[k]]))];
 need(Array.isArray(outputs)&&outputs.length<=32&&(outputs.length>0||multiple&&(parseExpectedVariableInventory(expected)?.outputs.length>0
  ||Array.isArray(expected.tree_outputs)&&expected.tree_outputs.length>0
  ||parseExpectedExternalEffects(expected)!==null||xmlExport!==null)),'EXPECTED_OUTPUTS_INVALID');
 for(const output of outputs){
  need(output&&Object.keys(output).every(k=>fields.includes(k))
   &&(!Object.hasOwn(output,'ordered')||typeof output.ordered==='boolean')
   &&(!Object.hasOwn(output,'header')||typeof output.header==='boolean')
   &&(!Object.hasOwn(output,'column_order')||['exact','any'].includes(output.column_order))
   &&(!Object.hasOwn(output,'output_port')||Number.isSafeInteger(output.output_port)&&output.output_port>=0)
   &&(output.output_node_label===undefined||typeof output.output_node_label==='string'&&output.output_node_label.length>0)
   &&typeof output.output_node_type==='string'&&output.output_node_type.length>0
   &&Array.isArray(output.columns)&&output.columns.length>0&&output.columns.length<=1000
   &&Array.isArray(output.rows)&&output.rows.length<=100,'EXPECTED_SHAPE_INVALID');
  need(output.output_node_type!=='export_input'||!['output_port','output_node_label'].some(k=>Object.hasOwn(output,k)),
   'EXPECTED_EXPORT_INPUT_OPTIONS_INVALID');
  need(output.output_node_type!=='table_content'||!['output_port','output_node_label'].some(k=>Object.hasOwn(output,k)),
   'EXPECTED_CONTENT_OPTIONS_INVALID');
  if(Object.hasOwn(output,'export_destination'))need(output.output_node_type==='export_input'
   &&typeof output.export_destination==='string'&&/^\/(?:[^/\\\x00-\x1f]+\/)*[^/\\\x00-\x1f]+$/.test(output.export_destination)
   &&!output.export_destination.split('/').some(p=>p==='.'||p==='..'),'EXPECTED_EXPORT_DESTINATION_INVALID');
  const names=output.columns.map(c=>c.name);
  need(new Set(names).size===names.length&&output.columns.every(c=>typeof c.name==='string'&&c.name.length>0
   &&typeof (c.label??c.name)==='string'&&['string','integer','real','boolean','datetime','variant'].includes(c.type)
   &&['label_any','name_any','category_labels_any'].every(k=>!Object.hasOwn(c,k)||typeof c[k]==='boolean')
   &&!(c.name_any&&c.category_labels_any)),'EXPECTED_COLUMNS_INVALID');
  need(output.columns.filter(c=>c.name_any).length<=8,'EXPECTED_NAME_MATCH_BOUND');
  for(const c of output.columns)if(Object.hasOwn(c,'types'))need(Array.isArray(c.types)&&c.types.length>0
   &&new Set(c.types).size===c.types.length&&c.types.includes(c.type)
   &&(c.types.every(t=>['integer','real'].includes(t))
    ||c.types.length===2&&c.types.includes('datetime')&&c.types.includes('string')
    ||c.category_labels_any&&c.types.every(t=>['string','integer','real'].includes(t))),'EXPECTED_TYPES_INVALID');
  for(const c of output.columns)if(c.category_labels_any)need(['string','integer','real'].includes(c.type)
   &&output.rows.every(r=>typeof r[c.name]==='string'&&r[c.name].trim().length>0
    ||typeof r[c.name]==='number'&&Number.isFinite(r[c.name])),'EXPECTED_CATEGORIES_INVALID');
  // v040-c8-filetime: present = typed non-NULL DateTime in every row; the value
  // is never compared. Rows carry only the token true.
  for(const c of output.columns)if(Object.hasOwn(c,'comparison'))need(c.type==='string'&&['json_ast','rest_echo'].includes(c.comparison)
   ||c.comparison==='present'&&c.type==='datetime'&&!['types','tolerance','category_labels_any','name_any'].some(k=>Object.hasOwn(c,k))
    &&output.rows.every(r=>r[c.name]===true),'EXPECTED_COMPARISON_INVALID');
  for(const c of output.columns)if(Object.hasOwn(c,'tolerance')){
   const t=c.tolerance;
   need(c.type==='real'&&t&&typeof t==='object'&&!Array.isArray(t)&&Object.keys(t).length>0
    &&Object.keys(t).every(k=>['abs','rel'].includes(k)&&typeof t[k]==='number'&&Number.isFinite(t[k])&&t[k]>=0),
    'EXPECTED_TOLERANCE_INVALID');
  }
  need(output.rows.every(r=>r&&Object.keys(r).length===names.length&&names.every(n=>Object.hasOwn(r,n))), 'EXPECTED_ROWS_INVALID');
  // v040-nan-exact: a Real value may be the exact non-finite marker only.
  for(const row of output.rows)for(const c of output.columns)if(c.type==='real'&&row[c.name]&&typeof row[c.name]==='object')
   need(Object.keys(row[c.name]).join()==='non_finite'&&['NaN','Infinity','-Infinity'].includes(row[c.name].non_finite),'EXPECTED_NON_FINITE_INVALID');
  for(const row of output.rows)for(const c of output.columns)if(c.type==='variant'&&row[c.name]!==null){
   const v=row[c.name];need(v&&typeof v==='object'&&['string','boolean','real','integer','datetime'].includes(v.cell_type)
    &&(Object.hasOwn(v,'value')||/^[a-f0-9]{16}$/.test(v.bytes_le??'')),'EXPECTED_VARIANT_SUBTYPE_REQUIRED');
  }
 }
 need(!outputs.some(o=>Object.hasOwn(o,'export_destination'))||outputs.filter(o=>o.output_node_type==='export_input').length===1,'EXPECTED_EXPORT_INPUT_OPTIONS_INVALID');
 // Compatibility with the coefficient oracles: once nodes no longer requires
 // Regression, its old port-1 selector must not reintroduce that requirement.
 // Explicit node requirements and unrelated typed outputs retain their meaning.
 return {multiple,outputs:outputs.map(output=>{
  if(output.output_node_type!=='datamining.lin_regression'||output.output_port!==1
   ||output.output_node_label!==undefined||expected.nodes.some(n=>n.type===output.output_node_type)
   ||output.columns.length!==2||!output.columns.some(c=>c.name==='Name'&&c.type==='string')
   ||!output.columns.some(c=>c.name.endsWith('_coefficients')&&c.type==='real'))return output;
  const {output_port,...content}=output;
  return {...content,output_node_type:'table_content'};
 })};
}
export function selectColdOutputReads(graph,outputs,{exportInput,savedNode}={}){
 // Without a prescribed node/port, only reading all exposed tabular outputs
 // can establish both presence and uniqueness. Read failures remain failures.
 const content=outputs.some(o=>o.output_node_type==='table_content');
 const types=new Set(outputs.filter(o=>o.output_node_type!=='table_content').map(o=>o.output_node_type));
 const labelled=n=>outputs.some(o=>o.output_node_type===n.type&&(o.output_node_label===undefined||o.output_node_label===n.label));
 const nodes=graph.nodes.filter(n=>types.has(n.type)&&labelled(n)&&(!savedNode||n.ref.node_id===savedNode)
  ||exportInput&&n.ref.node_id===exportInput.node.ref.node_id||content&&n.outputs.length>0);
 need(nodes.length>0&&(content||nodes.length<=outputs.length),'COLD_EXTRA_OR_MISSING_OUTPUT_NODE');
 return nodes.map(node=>{
  const requested=outputs.filter(o=>o.output_node_type===node.type
   &&(o.output_node_label===undefined||o.output_node_label===node.label)).map(o=>o.output_port??0)
   .concat(exportInput&&node.ref.node_id===exportInput.node.ref.node_id?[exportInput.output_port]:[]);
  const ports=[...new Set(requested.concat(content?node.outputs:[]))];
  need(ports.length>0,'COLD_EXTRA_OR_MISSING_OUTPUT_NODE');
  return {node,ports:ports.map(port=>({port,content_candidate:!requested.includes(port)}))};
 });
}
export function selectDataminingColdRead(graph, plan) {
 need(graph?.complete === true, 'COLD_DATAMINING_GRAPH_INCOMPLETE');
 const nodes = graph.nodes.filter(n => n.type === plan.type);
 need(nodes.length === 1 && nodes[0].ref.node_id === plan.node_id, 'COLD_DATAMINING_NODE');
 const node = nodes[0];
 const links = graph.links.filter(e => e.target === plan.node_id);
 const sources = graph.nodes.filter(n => n.ref.node_id === plan.import_node_id);
 need(links.length === 1 && links[0].source === plan.import_node_id && links[0].input === 0 && links[0].output === 0
  && sources.length === 1 && sources[0].type === 'imports.text'
  && sources[0].ref.document_id === node.ref.document_id && sources[0].ref.workflow_id === node.ref.workflow_id,
  'COLD_DATAMINING_SOURCE_LINK');
 return {node, ports: plan.table_ports.map(port => ({port}))};
}

export function resolveExportInput(graph,{destination,destinations,type='exports.text'}={}){
 const error='COLD_EXTRA_OR_MISSING_OUTPUT_NODE';
 need(graph?.complete===true&&Array.isArray(graph.nodes)&&Array.isArray(graph.links),error);
 need(['exports.text','exports.excel'].includes(type),error);
 let exports=graph.nodes.filter(n=>n.type===type);
 if(destination!==undefined){
  need(Array.isArray(destinations),error);
  // Destination observations include every export type in the package.
  destinations=destinations.filter(d=>exports.some(n=>n.ref.node_id===d.node_id));
  need(destinations.length===exports.length
   &&new Set(destinations.map(d=>d.node_id)).size===exports.length
   &&exports.every(n=>destinations.some(d=>d.node_id===n.ref.node_id&&typeof d.destination==='string')),error);
  exports=exports.filter(n=>destinations.some(d=>d.node_id===n.ref.node_id&&d.destination===destination));
 }
 need(exports.length===1,error);
 const incoming=graph.links.filter(l=>l.target===exports[0].ref.node_id);
 need(incoming.length===1&&incoming[0].input===0&&Number.isSafeInteger(incoming[0].output)&&incoming[0].output>=0,error);
 const sources=graph.nodes.filter(n=>n.ref.node_id===incoming[0].source);
 need(sources.length===1&&Array.isArray(sources[0].outputs)&&sources[0].outputs.includes(incoming[0].output),error);
 const input_fields=destinations?.find(d=>d.node_id===exports[0].ref.node_id)?.input_fields;
 return {node:sources[0],output_port:incoming[0].output,export_node_id:exports[0].ref.node_id,...(input_fields?{input_fields}:{})};
}
// export_input is the saved export's input layout, not the temporary Table's
// display order. Reorder only from the independently observed unchanged mapping.
function exportInputData(data,fields){
 if(!fields)return data;
 if(!Array.isArray(fields)||fields.length!==data.schema?.length||!fields.length
  ||new Set(fields.map(f=>f.source_name)).size!==fields.length)return {...data,schema:[]};
 const indices=fields.map(f=>data.schema.findIndex(c=>c.name===f.source_name&&f.name===f.source_name&&c.type===f.type));
 if(indices.some(i=>i<0)||new Set(indices).size!==indices.length)return {...data,schema:[]};
 return {...data,schema:indices.map((i,index)=>({...data.schema[i],index})),sample:data.sample?.map(row=>indices.map(i=>row[i]))};
}
export function matchesExpectedOutput(data,expected){
 if(data.row_count!==expected.rows.length||!data.sample_complete||!data.precision?.numbers_verified
  ||data.sample?.length!==expected.rows.length||data.schema?.length!==expected.columns.length)return false;
 if(new Set(data.schema.map(f=>f.name)).size!==expected.columns.length)return false;
 const indices=columnIndices(data,expected);if(!indices)return false;
 const categories=expected.columns.flatMap((c,i)=>c.category_labels_any?[i]:[]);
 const matchesRow=(row,want)=>expected.columns.every((c,i)=>row[indices[i]]?.type===data.schema[indices[i]].type
  &&(c.category_labels_any?categoryKey(row[indices[i]],c)!==undefined:matchesCell(row[indices[i]],c,want[c.name],expected.output_node_type==='preprocessing.coarse_classes'&&expected.output_port===1&&['LowerBound','UpperBound'].includes(c.name))));
 if(categories.length){
  const pairs=expected.ordered?expected.rows.map((want,i)=>matchesRow(data.sample[i],want)?i:-1)
   :matchIndices(expected.rows.map(want=>data.sample.flatMap((row,i)=>matchesRow(row,want)?[i]:[])),true);
  if(!pairs||pairs.includes(-1))return false;
  return categories.every(i=>{
   const forward=new Map(),reverse=new Map(),column=expected.columns[i];
   return pairs.every((row,want)=>{
    const value=categoryKey(data.sample[row][indices[i]],column),key=JSON.stringify(expected.rows[want][column.name]);
    if(forward.has(key)&&forward.get(key)!==value||reverse.has(value)&&reverse.get(value)!==key)return false;
    forward.set(key,value);reverse.set(value,key);return true;
   });
  });
 }
 if(expected.ordered)return expected.rows.every((want,i)=>matchesRow(data.sample[i],want));
 // Tolerance ranges can overlap: a greedy first match can consume the only
 // row suitable for a later expectation. Reassign along an augmenting path.
 const owners=new Map();
 const assign=(wantIndex,seen)=>{
  for(const [i,row] of data.sample.entries()){
   if(seen.has(i)||!matchesRow(row,expected.rows[wantIndex]))continue;
   seen.add(i);
   if(!owners.has(i)||assign(owners.get(i),seen)){owners.set(i,wantIndex);return true;}
  }
  return false;
 };
 return expected.rows.every((_,i)=>assign(i,new Set()));
}
function matchesCell(cell,column,want,coarseBound=false){
 // The new discrete coarse-class report has typed Variant NULL bounds. Its
 // ordinary production reader proves exact NULL without native byte claims.
 // Keep native provenance mandatory for every other Variant value/path.

 if(!cell||!allowsType(column,cell.type))return false;
 if(column.comparison==='present')return presentDateTime(cell);
 // Exact non-finite Real: never NULL, never a finite value or display text.
 if(column.type==='real'&&want&&typeof want==='object'&&Object.hasOwn(want,'non_finite'))
  return cell.type==='real'&&cell.is_null===false&&cell.value===null&&cell.precision==='exact_non_finite'&&cell.non_finite===want.non_finite;
 if(column.type==='real'&&cell.precision==='exact_non_finite')return false;
 if(coarseBound&&column.type==='variant'&&want===null&&cell.precision==='exact_null')
  return cell.is_null===true&&cell.value===null&&cell.cell_type===undefined&&cell.native===undefined;
 const nativeRequired=column.type==='variant'||want&&typeof want==='object';
 if(nativeRequired&&cell.type!==column.type)return false;
 if(nativeRequired){
  const tags={null:1,real:5,datetime:7,string:8,boolean:11,integer:column.native_variable===true&&cell.native?.tag===3?3:20};
  if(cell.precision!=='exact_native'||cell.native?.tag!==tags[cell.cell_type])return false;
 }
 if(want===null)return cell.is_null===true&&cell.value===null&&(!nativeRequired||cell.cell_type==='null');
 if(cell.is_null)return false;
 const type=column.type==='variant'?want.cell_type
  :column.types?.includes('datetime')&&column.types?.includes('string')?'datetime':column.type;
 if(nativeRequired){
  if(cell.cell_type!==type)return false;
  if(want.bytes_le!==undefined&&cell.native.bytes_le!==want.bytes_le)return false;
  if(type==='datetime'){
   if(cell.native.temporal_profile!=='loginom-7.4.2-native-oadate')return false;
   if(cell.native.semantic_scope==='browser_civil_time'){
    if(cell.native.civil_time_verified!==true||cell.native.epoch_verified!==true||cell.representation!=='local_datetime'
     ||typeof cell.timezone!=='string'||!cell.timezone||cell.timezone.length>128
     ||typeof cell.value!=='string'||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}$/.test(cell.value)
     ||!Number.isFinite(Number(cell.decimal))||typeof cell.decimal!=='string'
     ||!(/^[a-f0-9]{16}$/.test(cell.native.bytes_le)))return false;
    const serial=new DataView(Uint8Array.from(cell.native.bytes_le.match(/../g),s=>parseInt(s,16)).buffer).getFloat64(0,true);
    if(!Number.isFinite(serial)||String(serial)!==cell.decimal)return false;
   }else if(cell.native.semantic_scope!=='native_serial_only')return false;
  }
  if(!Object.hasOwn(want,'value'))return typeof want.bytes_le==='string';
  want=want.value;
 }
 if(type==='datetime'&&!nativeRequired){
  // An explicitly allowed ISO date string denotes midnight, never a timezone
  // conversion or a truncated time. Native DateTime still requires precision.
  if(column.types?.includes('string')&&typeof want==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(want))want+='T00:00:00.000';
  if(typeof want!=='string'||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}$/.test(want))return false;
  if(cell.type==='string'&&column.types?.includes('string'))return typeof cell.value==='string'
   &&(/^\d{4}-\d{2}-\d{2}$/.test(cell.value)?cell.value+'T00:00:00.000':cell.value)===want;
  if(cell.precision!=='millisecond'||cell.representation!=='local_datetime'||cell.timezone!=='unspecified')return false;
 }
 let value=cell.value;
 if(cell.type==='integer'||column.type==='variant'&&type==='integer'){
  if(typeof value!=='string'||!/^[-]?[0-9]+$/.test(value))return false;
  const n=Number(value);value=Number.isSafeInteger(n)?n:value;
 }else if((cell.type==='real'||column.type==='variant'&&type==='real')&&cell.precision==='exact_native'){
  if(typeof value!=='string'||!Number.isFinite(Number(value)))return false;
  value=Number(value);
 }else if(cell.type==='real'&&cell.representation==='binary64'&&cell.precision==='17_significant_digits'){
  // Browser transport JSON loses the sign of numeric zero. The production
  // decoder's round-trip decimal retains it; reject contradictory evidence.
  if(typeof value!=='number'||!Number.isFinite(value)||typeof cell.decimal!=='string'
   ||!Number.isFinite(Number(cell.decimal))||Number(cell.decimal)!==value)return false;
  value=Number(cell.decimal);
 }else if(cell.type==='real'&&cell.precision==='17_significant_digits'
  &&cell.representation===undefined&&cell.value===undefined){
  // Compact user-v1 receipts retain the exact decimal instead of binary64/value.
  if(typeof cell.decimal!=='string'||!cell.decimal.trim()||!Number.isFinite(Number(cell.decimal)))return false;
  value=Number(cell.decimal);
 }
 if(column.type==='real'&&column.tolerance){
  if(typeof value!=='number'||!Number.isFinite(value)||typeof want!=='number'||!Number.isFinite(want))return false;
  const difference=Math.abs(value-want),abs=column.tolerance.abs??0,rel=column.tolerance.rel??0;
  // Opposite finite extremes can overflow their difference and the limit.
  return Number.isFinite(difference)?difference<=Math.max(abs,rel*Math.abs(want))
   :Math.abs(value/2-want/2)<=Math.max(abs/2,rel*(Math.abs(want)/2));
 }
 if(column.comparison==='json_ast')return type==='string'&&sameJsonValues(value,want);
 if(column.comparison==='rest_echo')return type==='string'&&sameRestEchoValues(value,want);
 if(Object.is(want,-0))return Object.is(value,-0);
 return Object.is(value,want)||value===want;
}
// Any civil or native DateTime value; precision and timezone are not promised.
function presentDateTime(cell){
 if(cell.type!=='datetime'||cell.is_null!==false)return false;
 if(cell.precision==='exact_native')return cell.native?.tag===7&&/^[a-f0-9]{16}$/.test(cell.native.bytes_le??'');
 return typeof cell.value==='string'&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?$/.test(cell.value)
  &&Number.isFinite(Date.parse(cell.value+'Z'));
}
export function alignFactorSigns(actual,outputs,rule){
 if(rule===undefined)return outputs;
 need(rule&&Object.keys(rule).every(k=>['columns','ports'].includes(k))&&Array.isArray(rule.columns)&&rule.columns.length>0&&rule.columns.length<=128
  &&new Set(rule.columns).size===rule.columns.length&&rule.columns.every(n=>typeof n==='string')
  &&JSON.stringify(rule.ports)==='[0,1]','EXPECTED_FACTOR_SIGNS_INVALID');
 need(outputs.length===2&&rule.ports.every(port=>outputs.some(o=>o.output_node_type==='research.factor_analysis'&&o.output_port===port&&o.ordered===true&&['exact','any'].includes(o.column_order)
  &&rule.columns.every(name=>o.columns.some(c=>c.name===name&&c.type==='real'&&c.tolerance)))),'EXPECTED_FACTOR_SIGNS_INVALID');
 const anchor=outputs.find(o=>o.output_port===1),tables=actual.filter(a=>a.type==='research.factor_analysis'&&a.output_port===1);
 need(tables.length===1,'FACTOR_SIGN_ANCHOR_MISSING');
 const data=tables[0].data,signs={};
 for(const name of rule.columns){
  const index=data.schema?.findIndex(c=>c.name===name),row=anchor.rows.findIndex(r=>typeof r[name]==='number'&&r[name]!==0);
  need(index>=0&&row>=0,'FACTOR_SIGN_ANCHOR_INVALID');
  const cell=data.sample?.[row]?.[index],value=Number(cell?.decimal??cell?.value);
  need(cell?.type==='real'&&cell.is_null===false&&Number.isFinite(value)&&value!==0,'FACTOR_SIGN_ANCHOR_INVALID');
  signs[name]=Math.sign(value)===Math.sign(anchor.rows[row][name])?1:-1;
 }
 return outputs.map(o=>({...o,rows:o.rows.map(r=>Object.fromEntries(Object.entries(r).map(([k,v])=>[k,signs[k]&&v!==null?v*signs[k]:v])))}));
}
export function matchExpectedOutputs(actual,outputs,{allowExtraPortReads=false,exportInput,exportCsv,factorSigns}={}){
 outputs=alignFactorSigns(actual,outputs,factorSigns);
 need(allowExtraPortReads?actual.length>=outputs.length:actual.length===outputs.length,'COLD_EXTRA_OR_MISSING_OUTPUT_NODE');
 need(new Set(actual.map(a=>JSON.stringify([a.node.node_id,a.output_port??0]))).size===actual.length,'COLD_DUPLICATE_OUTPUT_PORT');
 const used=new Set(),matches=[];
 const contentOutputs=outputs.filter(o=>o.output_node_type==='table_content');
 for(const [index,want] of outputs.entries()){
  const port=want.output_node_type==='export_input'?exportInput?.output_port:want.output_port??0;
  const csvOrder=want.output_node_type==='export_input'&&want.column_order==='exact'&&exportCsv!==undefined;
  const content=want.output_node_type==='table_content';
  const candidates=content?actual.filter(a=>matchesContentSchema(a.data,want)):actual.filter(a=>(want.output_node_type==='export_input'
   ?exportInput&&a.node.node_id===exportInput.node.ref.node_id&&(a.output_port??0)===exportInput.output_port
   :a.type===want.output_node_type&&(a.output_port??0)===port
    &&(want.output_node_label===undefined||a.label===want.output_node_label))
     &&(!csvOrder||matchesExportCsvOrder(a.data,want,exportCsv))
     &&matchesExpectedOutput(want.output_node_type==='export_input'?exportInputData(a.data,exportInput?.input_fields):a.data,
      csvOrder?{...want,column_order:'any'}:want));
  const matchedPort=content?candidates[0]?.output_port??0:port;
  const key=candidates.length===1?JSON.stringify([candidates[0].node.node_id,matchedPort]):undefined;
  need(candidates.length===1&&!used.has(key)&&(!content||matchesExpectedOutput(candidates[0].data,want)),
   'COLD_OUTPUT_NOT_UNIQUELY_MATCHED');
  used.add(key);matches.push({expected_index:index,node:candidates[0].node,output_port:matchedPort,execution:candidates[0].execution});
 }
 // The cold reader may inspect requested ports on indistinguishable nodes
 // before values identify each report. Only explicitly marked discovery reads
 // with unrelated schemas may be unused; extra coefficient tables still refuse.
 need(actual.every(a=>matches.some(m=>m.node.node_id===a.node.node_id)
  ||allowExtraPortReads&&contentOutputs.length>0&&a.content_candidate===true
   &&!contentOutputs.some(want=>matchesContentSchema(a.data,want))),'COLD_EXTRA_OR_MISSING_OUTPUT_NODE');
 return matches;
}
function matchesContentSchema(data,want){
 return data.schema?.length===want.columns.length&&new Set(data.schema.map(c=>c.name)).size===want.columns.length
  &&want.columns.every(c=>data.schema.some(f=>(c.name_any||f.name===c.name)&&allowsType(c,f.type)));
}
function matchesExportCsvOrder(data,want,csv){
 if(!['names','labels'].includes(csv?.header)||!Array.isArray(csv.columns))return false;
 const indices=columnIndices(data,{...want,column_order:'any'});if(!indices)return false;
 const columns=indices.map(i=>csv.header==='names'?data.schema[i].name:data.schema[i].label);
 // Duplicate labels cannot prove which source column occupies a CSV position.
 return columns.every(c=>typeof c==='string')&&new Set(columns).size===columns.length
  &&csv.columns.length===columns.length&&columns.every((c,i)=>csv.columns[i]===c);
}

const allowsType=(column,type)=>type===column.type||column.types?.includes(type)===true;
const fitsColumn=(field,column)=>field&&allowsType(column,field.type)&&(column.name_any||field.name===column.name)
 &&(column.label_any||field.label===(column.label??column.name));

// Freely named columns still need a unique semantic binding. Match complete
// column values first, then check whole rows so associations cannot be swapped.
function columnIndices(data,expected){
 if(data.schema?.length!==expected.columns.length)return null;
 if(expected.column_order==='exact')return expected.columns.every((c,i)=>fitsColumn(data.schema[i],c))?expected.columns.map((_,i)=>i):null;
 if(!expected.columns.some(c=>c.name_any)){
  const indices=expected.columns.map(c=>data.schema.findIndex(f=>fitsColumn(f,c)));
  return indices.includes(-1)?null:indices;
 }
 if(!Array.isArray(data.sample))return null;
 return matchIndices(expected.columns.map(c=>data.schema.flatMap((field,i)=>fitsColumn(field,c)
  &&matchIndices(expected.rows.map(want=>data.sample.flatMap((row,j)=>matchesCell(row[i],c,want[c.name])?[j]:[])))?[i]:[])),true);
}

function categoryKey(cell,column){
 if(!cell||cell.is_null||!allowsType(column,cell.type))return;
 if(cell.type==='string')return typeof cell.value==='string'&&cell.value.trim()?JSON.stringify(['string',cell.value]):undefined;
 if(cell.type==='integer')return typeof cell.value==='string'&&/^-?[0-9]+$/.test(cell.value)?JSON.stringify(['number',BigInt(cell.value).toString()]):undefined;
 const value=cell.precision==='exact_native'&&typeof cell.value==='string'&&cell.value.trim()?Number(cell.value):cell.value;
 return typeof value==='number'&&Number.isFinite(value)?JSON.stringify(['real',value]):undefined;
}

// A second complete assignment means the relaxed binding is ambiguous, rather
// than authorizing a guess. Strict unordered row matching keeps its old policy.
function matchIndices(options,unique=false){
 const run=(blockedRow=-1,blockedColumn=-1)=>{
  const owners=new Map();
  const assign=(row,seen)=>{
   for(const column of options[row]){
    if(row===blockedRow&&column===blockedColumn||seen.has(column))continue;
    seen.add(column);
    if(!owners.has(column)||assign(owners.get(column),seen)){owners.set(column,row);return true;}
   }
   return false;
  };
  if(!options.every((_,row)=>assign(row,new Set())))return null;
  const result=[];for(const [column,row] of owners)result[row]=column;return result;
 };
 const result=run();
 return result&&(!unique||!result.some((column,row)=>run(row,column)!==null))?result:null;
}

// run-check uses the same typed matcher before its existing CSV checks.
if(process.argv[1]&&import.meta.url===new URL('file://'+process.argv[1]).href&&process.argv[2]==='factor-signs'){
 const {readFileSync,writeFileSync}=await import('node:fs');
 const expected=JSON.parse(readFileSync(process.argv[3],'utf8')),actual=JSON.parse(readFileSync(process.argv[4],'utf8'));
 const {outputs}=parseExpectedOutputs(expected);
 const aligned=alignFactorSigns(actual,outputs,expected.factor_signs);
 matchExpectedOutputs(actual,aligned);
 writeFileSync(process.argv[5],JSON.stringify({...expected,outputs:aligned}));
}

// Optional DW external-write verification contract.
const isPlainObject=value=>Boolean(value)&&typeof value==='object'&&!Array.isArray(value);
export function parseExpectedExternalEffects(expected){
 if(!expected||expected.external_effects===undefined)return null;
 const effect=expected.external_effects;
 need(isPlainObject(effect)
  &&effect.kind==='dw_write'
  &&effect.target_node_type==='exports.warehouse'
  &&effect.cold_execute_forbidden===true
  &&Number.isSafeInteger(effect.expected_write_count)&&effect.expected_write_count>0
  &&isPlainObject(effect.before)
  &&isPlainObject(effect.after)
  &&effect.audit_query===undefined
  &&effect.write_count_query===undefined
  &&(effect.allow_empty_before===undefined||typeof effect.allow_empty_before==='boolean')
  &&(effect.allow_empty_after===undefined||typeof effect.allow_empty_after==='boolean'),'EXPECTED_EXTERNAL_EFFECTS_INVALID');
 return effect;
}
export function verifyExternalWriteAudit(audit,contract){
 need(isPlainObject(audit),'EXTERNAL_AUDIT_INVALID');
 need(contract.cold_execute_forbidden===true&&audit.cold_exports_executed===0,'COLD_EXPORT_REEXECUTION_FORBIDDEN');
 need(Number.isSafeInteger(audit.write_count)&&audit.write_count===contract.expected_write_count,'EXTERNAL_WRITE_COUNT_MISMATCH');
 need(isDeepStrictEqual(audit.before,contract.before),'EXTERNAL_BEFORE_MISMATCH');
 need(isDeepStrictEqual(audit.after,contract.after),'EXTERNAL_AFTER_MISMATCH');
 return {status:'PASS',cold_exports_executed:0,write_count:audit.write_count};
}

// Optional variable evidence is independent of the legacy table matcher.
export function parseExpectedVariableInventory(expected){
 if(expected.variable_inventory===undefined)return null;
 const v=expected.variable_inventory;
 const tableLinkOnly=v?.outputs?.length===0&&Array.isArray(v.links)&&v.links.length>0
  &&Array.isArray(expected.outputs)&&expected.outputs.some(o=>o.output_node_type==='variables.to_table'&&o.output_port===0)
  &&v.links.every(l=>l?.target?.type==='variables.to_table'&&l.kind==='variables');
 need(v&&Object.keys(v).every(k=>['outputs','links'].includes(k))&&Array.isArray(v.outputs)&&(v.outputs.length>0||tableLinkOnly)&&v.outputs.length<=16
  &&(v.links===undefined||Array.isArray(v.links)&&v.links.length<=100),'EXPECTED_VARIABLE_INVENTORY_INVALID');
 const selector=s=>s&&Object.keys(s).every(k=>['type','label'].includes(k))&&typeof s.type==='string'&&s.type.length>0
  &&(s.label===undefined||typeof s.label==='string'&&s.label.length>0);
 const ordinal=p=>Number.isInteger(p)&&p>=0&&p<100;
 for(const o of v.outputs){
  need(o&&Object.keys(o).every(k=>['node','port','ordered','column_order','variables'].includes(k))&&selector(o.node)&&ordinal(o.port)
   &&(o.column_order===undefined||['exact','any'].includes(o.column_order))&&(o.ordered===undefined||typeof o.ordered==='boolean')&&(o.node.type!=='variables.user'||o.port===4)&&Array.isArray(o.variables)&&o.variables.length<=128,'EXPECTED_VARIABLE_OUTPUT_INVALID');
  for(const x of o.variables)need(x&&Object.keys(x).every(k=>['name','label','label_any','type','value','tolerance','native_tag'].includes(k))
   &&typeof x.name==='string'&&x.name.length>0&&(x.label===undefined||typeof x.label==='string')&&['integer','real','boolean','string','datetime','variant'].includes(x.type)
   &&Object.hasOwn(x,'value')&&(x.label_any===undefined||typeof x.label_any==='boolean')
   &&(x.type!=='variant'||[1,3,5,7,8,11,20].includes(x.native_tag))
   &&(x.value===null||x.type==='variant'&&x.value&&typeof x.value==='object'&&['integer','real','boolean','string','datetime'].includes(x.value.cell_type)&&Object.hasOwn(x.value,'value')||x.type==='integer'&&Number.isSafeInteger(x.value)||x.type==='real'&&typeof x.value==='number'&&Number.isFinite(x.value)||x.type==='boolean'&&typeof x.value==='boolean'||x.type==='string'&&typeof x.value==='string'||x.type==='datetime'&&typeof x.value==='string'&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}$/.test(x.value)&&Number.isFinite(Date.parse(x.value+'Z'))),'EXPECTED_VARIABLE_VALUE_INVALID');
  for(const x of o.variables)if(x.tolerance!==undefined)need(x.type==='real'&&x.tolerance&&typeof x.tolerance==='object'&&!Array.isArray(x.tolerance)
   &&Object.keys(x.tolerance).length>0&&Object.keys(x.tolerance).every(k=>['abs','rel'].includes(k)&&typeof x.tolerance[k]==='number'&&Number.isFinite(x.tolerance[k])&&x.tolerance[k]>=0),'EXPECTED_VARIABLE_TOLERANCE_INVALID');
  for(const x of o.variables)if(x.tolerance!==undefined)need(x.type==='real'&&x.tolerance&&typeof x.tolerance==='object'&&!Array.isArray(x.tolerance)
   &&Object.keys(x.tolerance).length>0&&Object.keys(x.tolerance).every(k=>['abs','rel'].includes(k)&&typeof x.tolerance[k]==='number'&&Number.isFinite(x.tolerance[k])&&x.tolerance[k]>=0),'EXPECTED_VARIABLE_TOLERANCE_INVALID');
  need(new Set(o.variables.map(x=>x.name)).size===o.variables.length,'EXPECTED_VARIABLE_DUPLICATE');
 }
 for(const l of v.links??[])need(l&&Object.keys(l).every(k=>['source','output','target','input','kind'].includes(k))&&selector(l.source)&&selector(l.target)
  &&ordinal(l.output)&&ordinal(l.input)&&['variables','control'].includes(l.kind)&&(l.kind!=='control'||l.input===0),'EXPECTED_VARIABLE_LINK_INVALID');
 return v;
}
export function selectVariableInventoryNode(graph,selector){
 const nodes=graph.nodes.filter(n=>n.type===selector.type&&(selector.label===undefined||n.label===selector.label));
 need(nodes.length===1,'COLD_VARIABLE_NODE_AMBIGUOUS');return nodes[0];
}
export function matchVariableInventoryOutput(output,want){
 const snapshot=want.node.type==='variables.user',c=output?.completeness;
 need(output?.kind==='variables'&&output.port===want.port&&output.complete===true&&output.fresh===true&&typeof output.read_id==='string'&&output.read_id.length>0
  &&output.source===(snapshot?'snapshot':'execution')&&output.native_source===(snapshot?'VariablesEditValuesWizard':'VariablesForm')
  &&(snapshot?output.execution_id===null&&output.package_modified===false:typeof output.execution_id==='string'&&output.execution_id.length>0)
  &&Array.isArray(output.variables)&&output.count===output.variables.length&&output.count===want.variables.length
  &&c?.loaded===true&&[c.count,c.store_count,c.unique_ids].every(n=>n===output.count)
  &&new Set(output.variables.map(v=>JSON.stringify(v.id))).size===output.count&&new Set(output.variables.map(v=>v.name)).size===output.count,'COLD_VARIABLE_INCOMPLETE');
 if(want.column_order!=='any'&&['variables.replace','variables.calculator','variables.column_union'].includes(want.node.type))need(JSON.stringify(output.variables.map(v=>v.name))===JSON.stringify(want.variables.map(v=>v.name)),'COLD_VARIABLE_ORDER_MISMATCH');
 if(want.column_order!=='any'&&want.ordered===true)need(output.variables.every((v,i)=>v.index===i&&v.name===want.variables[i].name),'COLD_VARIABLE_ORDER_MISMATCH');
 for(const x of want.variables){
  const a=output.variables.find(v=>v.name===x.name),cell=a?.cell;
  if(x.type==='variant'){
   need(a&&a.type==='variant'&&cell?.type==='variant'&&(x.label_any||x.label===undefined||a.label===x.label)
    &&cell.native?.tag===x.native_tag&&matchesCell(cell,{type:'variant',native_variable:true},x.value),'COLD_VARIABLE_VALUE_MISMATCH:'+x.name);continue;
  }
  need(a&&a.type===x.type&&(x.label_any||x.label===undefined||a.label===x.label)&&cell?.type===x.type&&cell.is_null===(x.value===null)
   &&(x.value===null?cell.value===null:x.type==='integer'?cell.precision==='exact_integer'&&cell.value===String(x.value):x.type==='real'?cell.precision==='17_significant_digits'&&(x.tolerance?matchesCell(cell,x,x.value):(want.node.type==='variables.column_union'?Math.abs(cell.value-x.value)<=Math.max(1e-12,1e-12*Math.abs(x.value)):Object.is(cell.value,x.value))):x.type==='datetime'?matchesCell(cell,x,x.value):cell.value===x.value),'COLD_VARIABLE_VALUE_MISMATCH:'+x.name);
 }
 return true;
}
export function matchVariableInventoryLinks(graph,inventory){
 return (inventory.links??[]).map(want=>{
  const source=selectVariableInventoryNode(graph,want.source),target=selectVariableInventoryNode(graph,want.target);
  const matches=(graph.variable_links??[]).filter(l=>l.source===source.ref.node_id&&l.target===target.ref.node_id&&l.output===want.output&&l.input===want.input&&l.kind===want.kind);
  need(matches.length===1&&typeof matches[0].source_port_guid==='string'&&typeof matches[0].target_port_guid==='string','COLD_VARIABLE_LINK_MISMATCH');return matches[0];
 });
}

// C8 reuses the cold variable matcher for the model's own production read.
// A displayed or reconstructed summary is not evidence of a fresh port read.
export function auditLinregSummaryHistory(events,expected){
 const want=parseExpectedVariableInventory(expected)?.outputs[0];
 need(want?.node.type==='datamining.lin_regression'&&want.port===0&&want.ordered===true&&want.variables.length===15,'LINREG_SUMMARY_ORACLE');
 const same=(a,b)=>a&&b&&['document_id','workflow_id','node_id'].every(k=>typeof a[k]==='string'&&a[k]===b[k]);
 const checkpoints=events.filter(e=>e.phase==='node_checkpoint'&&e.result?.status==='SUCCEEDED'&&e.result.cleanup_complete===true).map(e=>e.result);
 const configured=checkpoints.filter(r=>r.configuration?.readback?.kind==='lin_regression'&&same(r.node,r.configuration.readback.node));
 need(configured.length>0&&configured.every(r=>same(r.node,configured[0].node)),'LINREG_SUMMARY_NODE');
 const match=checkpoints.find(r=>same(r.node,configured[0].node)&&r.execution?.status==='completed'&&r.output?.variable_ports?.some(output=>{
  if(output.execution_id!==r.execution.execution_id)return false;
  try{return matchVariableInventoryOutput(output,want);}catch{return false;}
 }));
 need(match,'LINREG_SUMMARY_READ_MISSING');
 return {status:'PASS',node:match.node,execution_id:match.execution.execution_id,port:0,count:15};
}
const referenceType='control.reference_node';
const calculatorType='transform.calculator';
const refKeys=['document_id','workflow_id','node_id'];
const evidenceId=value=>typeof value==='string'&&value.length>0;
const sameReferenceOwner=(a,b)=>refKeys.every(key=>evidenceId(a?.[key])&&a[key]===b?.[key]);

function verifyReferenceLinks(graph,nodes,prefix){
 const target=nodes.reference,referenceId=target.ref.node_id;
 need(target.inputs?.length===0&&!target.variable_inputs?.length
  &&![...graph.links,...graph.variable_links??[]].some(link=>link.target===referenceId),
  prefix+'PORTS_OR_INCOMING_LINK');
 for(const calculator of [nodes.primary,nodes.control]){
  const links=graph.links.filter(link=>link.target===calculator.ref.node_id);
  need(links.length===1&&links[0].source===nodes.import.ref.node_id&&links[0].input===0&&links[0].output===0
   &&!(graph.variable_links??[]).some(link=>link.target===calculator.ref.node_id),prefix+'IMPORT_LINK');
 }
}

export function verifyColdReferenceGraph(graph,native,expected){
 const owner={document_id:graph.document_id,workflow_id:graph.workflow_ref?.workflow_id};
 const one=(predicate)=>{
  const found=graph.nodes.filter(predicate);
  need(found.length===1&&sameReferenceOwner(found[0].ref,{...owner,node_id:found[0].ref.node_id}),
   'COLD_REFERENCE_GRAPH_OWNER');
  return found[0];
 };
 need(graph.complete===true&&native?.root_scenario===true&&Array.isArray(graph.links),'COLD_REFERENCE_ROOT_SCENARIO');
 const table=expected.outputs[0],checks=expected.reference_checks;
 const reference=one(n=>n.type===referenceType&&n.label===table.output_node_label);
 const input=one(n=>n.type==='imports.text');
 const sources=Object.fromEntries(Object.entries(checks.sources).map(([role,source])=>[role,
  one(n=>n.type===calculatorType&&n.label===source.label&&native.comments?.[n.ref.node_id]===source.comment)]));
 const nodes={reference,import:input,...sources};
 need(native.source_node_id===sources[checks.source].ref.node_id,'COLD_REFERENCE_SOURCE_IDENTITY');
 const pinned=expected.reference_audit?.nodes;
 need(!pinned||Object.entries(nodes).every(([role,n])=>n.ref.node_id===pinned[role]),'COLD_REFERENCE_SAVED_NODE_CHANGED');
 need(isDeepStrictEqual(reference.outputs,[0])
  &&!(reference.output_kinds??[]).some(kind=>kind!=='data')
  &&!reference.variable_outputs?.length&&evidenceId(native.output_port_guid)&&native.incoming_link_count===0,
 'COLD_REFERENCE_PORTS_OR_INCOMING_LINK');
 verifyReferenceLinks(graph,nodes,'COLD_REFERENCE_');
 need(!graph.nodes.some(n=>n.type.startsWith('exports.')),'COLD_REFERENCE_UNEXPECTED_EXPORT');
 return nodes;
}

function verifiedReferencePort(observed,execution,node,portGuid){
 const port=observed?.output;
 need(observed?.verified===true&&observed.cleanup_complete===true&&observed.node_context?.verified===true
  &&sameReferenceOwner(observed.node_context,node),'REFERENCE_PORT_OWNER');
 need(execution?.verified===true&&execution.owner_verified===true&&execution.status==='completed'
  &&evidenceId(execution.execution_id)&&evidenceId(execution.process_id)&&evidenceId(execution.process_record_id)
  &&port?.execution_id===execution.execution_id&&port.fresh===true
  &&port.freshness_basis==='completed_execution_port_source','REFERENCE_PORT_EXECUTION');
 need(port.port===0&&evidenceId(port.port_guid)&&(portGuid===undefined||port.port_guid===portGuid),'REFERENCE_PORT_CONTENT');
 if(port.window_binding){
  need(sameReferenceOwner(port.window_binding,node)
   &&['execution_id','process_id','process_record_id'].every(key=>port.window_binding[key]===execution[key]),
  'REFERENCE_PORT_EXECUTION');
 }
 return port;
}

export function verifyReferenceTable(observed,execution,node,want,portGuid){
 const port=verifiedReferencePort(observed,execution,node,portGuid);
 need(port.sample_complete===true&&port.sample_rows===port.row_count&&port.precision?.numbers_verified===true
  &&Array.isArray(port.sample)&&port.sample.every(row=>Array.isArray(row)&&row.length===want.columns.length
   &&row.every(cell=>cell?.is_null===false&&cell.precision==='exact_integer'))
  &&Array.isArray(port.precision.limitations)&&port.precision.limitations.length===0
  &&matchesExpectedOutput(port,want),'REFERENCE_PORT_CONTENT');
 return port;
}

// A prepared launch without a proved no-effect refusal may have run.
const referenceLaunchVerb=verb=>verb==='execute_graph_node'||verb==='execute_wizard';
const referenceGestures=outcome=>outcome?.trace?.filter(t=>t.event==='ui_gesture_applied'&&referenceLaunchVerb(t.verb))??[];
function referenceLaunches(entries){
 const prepared=entries.filter(e=>e.phase==='node_step_prepared'&&referenceLaunchVerb(e.action?.verb));
 need(entries.filter(e=>e.phase==='node_step_completed'&&referenceGestures(e.outcome).length)
  .every(e=>prepared.some(p=>p.internal_operation_id===e.internal_operation_id)),'REFERENCE_LAUNCH_UNCONFIRMED');
 return prepared.flatMap(step=>{
   const results=entries.filter(e=>e.phase==='node_step_completed'&&e.internal_operation_id===step.internal_operation_id);
   const outcome=results.length===1?results[0].outcome:null;
   const gestures=referenceGestures(outcome);
   need(evidenceId(step.internal_operation_id)&&outcome?.operation_id===step.internal_operation_id
    &&results[0].index>step.index,'REFERENCE_LAUNCH_UNCONFIRMED');
   if(!gestures.length&&outcome?.status==='NOT_APPLIED'&&outcome.effect_possible===false&&outcome.cleanup_complete===true)return [];
   need(gestures.length===1&&gestures[0].verb===step.action.verb&&outcome.status==='SUCCEEDED'
    &&outcome.cleanup_complete===true,'REFERENCE_LAUNCH_UNCONFIRMED');
   return [step];
  });
}

function mayActivateScenario(entries){
 const scenario=entries.filter(e=>e.action_key==='scenario.execution');
 if(!scenario.some(e=>['activate_node','activate_from','activate_all'].includes(e.parameters?.mode)))return false;
 const [admitted,...settlements]=scenario;
 const completed=settlements.at(-1);
 const direct=completed?.phase==='studio_op_completed'&&settlements.length===1;
 const recovered=completed?.phase==='receipt_recovered'
  &&settlements.slice(0,-1).every(e=>e.phase==='studio_op_unconfirmed');
 const outcome=completed?.outcome;
 if(admitted.phase!=='studio_op_admitted'||!(direct||recovered)
  ||!settlements.every(e=>isDeepStrictEqual(admitted.parameters,e.parameters))
  ||outcome?.operation_id!==admitted.operation_id||outcome.action_key!==admitted.action_key
  ||outcome.action_revision!==admitted.action_revision||outcome.effect_possible!==false||outcome.cleanup_complete!==true)return true;
 if(outcome.status==='NOT_APPLIED')return false;
 // Studio can verify that the requested nodes were already active without dispatching Execute.
 return !(outcome.status==='SUCCEEDED'&&outcome.output?.result==='unchanged'
  &&['document_id','workflow_id','mode','node_id'].every(key=>outcome.output[key]===admitted.parameters[key]));
}

function verifyReferenceComments(events,replies,launch,owners,sources,name){
 const {document_id,workflow_id}=owners.reference;
 const sameWorkflow=value=>value?.document_id===document_id&&value.workflow_id===workflow_id;
 const roles=new Map(['primary','control'].map(role=>[owners[role].node_id,role]));
 const admitted=new Map(),comments=new Map();
 for(let index=0;index<launch.index;index++){
  const {operation_id,action_key,phase,parameters,outcome}=events[index];
  if(action_key!=='scenario.notes'||!sameWorkflow(parameters)||!evidenceId(operation_id))continue;
  const {action,node_id}=parameters;
  const reading=action==='read';
  if(!reading&&(!roles.has(node_id)||!['comment_set','comment_delete'].includes(action)))continue;
  if(phase==='studio_op_admitted'){
   admitted.set(operation_id,{action,node_id,previous:comments.get(node_id)});
   if(!reading)comments.delete(node_id);
   continue;
  }
  const prior=admitted.get(operation_id);
  if(phase!=='studio_op_completed'||prior?.action!==action||prior.node_id!==node_id
   ||outcome?.operation_id!==operation_id||outcome.action_key!==action_key||outcome.cleanup_complete!==true)continue;
  admitted.delete(operation_id);
  if(outcome.status==='NOT_APPLIED'&&outcome.effect_possible===false){
   if(prior.previous)comments.set(node_id,prior.previous);
   continue;
  }
  if(action==='comment_delete'||outcome.status!=='SUCCEEDED'||outcome.effect_possible!==(action==='comment_set'))continue;
  const {output}=outcome;
  const notes=replies.find(r=>r.operation_id===operation_id&&r.notes)?.notes;
  const ids=reading?roles.keys():[node_id];
  if(reading)comments.clear();
  if(!sameWorkflow(output)||!sameWorkflow(notes)||output.action!==action||notes.action!==action
   ||output.package_saved!==false||notes.package_saved!==false)continue;
  const receiptRows=reading?output.comments:[output.comment];
  const replyRows=reading?notes.comments:[notes.comment];
  if(!Array.isArray(receiptRows)||!Array.isArray(replyRows))continue;
  for(const id of ids){
   const native=receiptRows.filter(row=>row?.node_id===id);
   const projected=replyRows.filter(row=>row?.node_id===id);
   if(native.length===1&&projected.length===1&&native[0].text_length===projected[0].text_length
    &&native[0].text_truncated===false&&projected[0].text_truncated===false&&evidenceId(projected[0].text_sha256)){
    comments.set(id,projected[0].text_sha256);
   }
  }
 }
 for(const [id,role] of roles){
  need(comments.has(id),'REFERENCE_CALCULATOR_COMMENT_MISSING:'+name+':'+role);
  need(comments.get(id)===createHash('sha256').update(sources[role].comment).digest('hex'),
   'REFERENCE_CALCULATOR_COMMENT:'+name+':'+role);
 }
}

export function auditReferenceHistory(events,expected,replies,files){
 const {outputs:[table]}=parseExpectedOutputs(expected),checks=expected.reference_checks;
 need(table.output_node_type===referenceType&&table.output_port===0&&checks?.source==='primary'
  &&checks.input_port_count===0&&checks.output_mapping_editable===false
  &&['r01','r02'].every(name=>{
   const want=checks.phases?.[name];
   return Array.isArray(want?.source_rows?.control)&&Array.isArray(want.source_rows.primary)
    &&isDeepStrictEqual(want.reference_rows,want.source_rows.primary)
    &&!isDeepStrictEqual(want.reference_rows,want.source_rows.control);
  })&&isDeepStrictEqual(table.rows,checks.phases.r02.reference_rows),'REFERENCE_ORACLE_INVALID');
 const operations=new Map();
 for(const [index,event] of events.entries()){
  if(!evidenceId(event.operation_id))continue;
  if(!operations.has(event.operation_id))operations.set(event.operation_id,[]);
  operations.get(event.operation_id).push({...event,index});
 }
 const calls=[],launches=[];
 for(const [id,entries] of operations){
  launches.push(...referenceLaunches(entries));
  const prepared=entries.filter(e=>e.phase==='node_apply_prepared');
  if(!prepared.length)continue;
  need(prepared.length===1,'REFERENCE_DUPLICATE_PREPARATION');
  const {request,index}=prepared[0];
  need(!request.target?.type?.startsWith('exports.'),'REFERENCE_UNEXPECTED_EXPORT');
  const checkpoints=entries.filter(e=>e.phase==='node_checkpoint'&&e.result?.status==='SUCCEEDED');
  if(!checkpoints.length)continue;
  need(checkpoints.length===1,'REFERENCE_DUPLICATE_CHECKPOINT');
  const [{result,index:completed}]=checkpoints;
  need(index<completed&&result.operation_id===id&&result.cleanup_complete===true,'REFERENCE_CHECKPOINT_INVALID');
  calls.push({id,entries,request,result,index,completed});
 }
 calls.sort((a,b)=>a.index-b.index);
 const refs=calls.filter(c=>c.request.target?.type===referenceType);
 const imports=calls.filter(c=>c.request.target?.type==='imports.text'&&c.result.configuration?.readback?.kind==='text_import');
 const executing=refs.filter(c=>c.request.finish==='execute');
 need(imports.length===2&&executing.length===2,'REFERENCE_PHASES_MISSING');
 const [initial,replacement]=imports,[first,second]=executing;
 const standaloneLaunch=[...operations].some(([id,entries])=>{
  if(mayActivateScenario(entries))return true;
  if(launches.some(step=>step.internal_operation_id===id))return false;
  const ui=entries.filter(e=>e.action_key==='ui.act');
  if(ui.some(e=>referenceGestures(e.outcome).length))return true;
  return ui.some(e=>e.phase==='prepared'&&referenceLaunchVerb(e.parameters?.action?.verb))
   &&!ui.some(e=>e.outcome?.operation_id===id&&e.outcome.status==='NOT_APPLIED'
    &&e.outcome.effect_possible===false&&e.outcome.cleanup_complete===true);
 });
 need(launches.length===2&&[first,second].every(call=>launches.filter(step=>
  step.operation_id===call.id&&step.index>call.index&&step.index<call.completed).length===1)
  &&!standaloneLaunch
  &&!events.some(e=>e.phase==='node_phase_completed'&&e.receipt?.value?.execution_started===true
   &&(e.receipt.phase!=='finish'||e.operation_id!==first.id&&e.operation_id!==second.id)),
 'REFERENCE_LAUNCH_COUNT');
 const node=first.result.node,importNode=initial.result.node;
 need(initial.completed<first.index&&first.completed<replacement.index&&replacement.completed<second.index
  &&sameReferenceOwner(importNode,replacement.result.node)&&replacement.request.target.kind==='existing'
  &&sameReferenceOwner(importNode,replacement.request.target.ref)&&second.request.target.kind==='existing'
  &&sameReferenceOwner(node,second.request.target.ref)
  &&refs.every(c=>sameReferenceOwner(c.result.node,node))
  &&refs.every(c=>!c.request.inputs?.length&&!c.request.variable_inputs?.length
   &&!c.request.mappings?.length&&!c.result.replaced_links?.length),
 'REFERENCE_PHASE_ORDER_OR_IDENTITY');

 const phaseReceipt=(call,name)=>{
  const receipts=call.entries.filter(e=>e.phase==='node_phase_completed'&&e.receipt?.phase===name);
  const receipt=receipts[0]?.receipt;
  need(receipts.length===1&&receipts[0].index>call.index&&receipts[0].index<call.completed
   &&receipt.receipt_id===call.id+':'+name&&receipt.status==='verified'
   &&receipt.value?.verified===true&&receipt.value.cleanup_complete===true,'REFERENCE_PHASE_RECEIPT');
  return receipts[0];
 };
 const phase=(call,name)=>phaseReceipt(call,name).receipt.value;
 const readback=call=>{
  const read=call.result.configuration?.readback;
  need(sameReferenceOwner(read?.node,call.result.node)&&Array.isArray(read.receipt_ids)&&read.receipt_ids.length>0
   &&new Set(read.receipt_ids).size===read.receipt_ids.length
   &&read.receipt_ids.every(id=>id.startsWith(call.id+':')&&phase(call,id.slice(call.id.length+1))),
  'REFERENCE_CONFIGURATION_RECEIPT');
  return read;
 };
 const configured=refs.filter(c=>c.result.configuration?.status==='applied');
 need(configured.length===1&&configured[0].completed<=first.completed
  &&second.result.configuration?.status==='not_requested','REFERENCE_RECONFIGURED');
 const [configuredReference]=configured;
 const binding=readback(configuredReference),primary=binding.source_node;
 const selected=phase(configuredReference,'configure').configuration;
 const mapping=phase(configuredReference,'output_mapping');
 const sameBinding=observed=>sameReferenceOwner(observed?.source_node,primary)
  &&['source_port_guid','reference_port_guid','input_port_count'].every(key=>observed[key]===binding[key]);
 need(binding.kind==='control_reference_node'&&binding.mode==='local_table'
  &&binding.input_port_count===checks.input_port_count&&mapping.not_applicable===true&&sameBinding(mapping.reference)
  &&evidenceId(binding.source_port_guid)&&evidenceId(binding.reference_port_guid)
  &&sameReferenceOwner(selected?.source_node,primary)&&selected.source_port_guid===binding.source_port_guid
  &&sameReferenceOwner(configuredReference.request.parameters?.source_node,primary)
  &&refs.every(c=>c===configuredReference||c.request.parameters?.source_node===undefined),
 'REFERENCE_SOURCE_BINDING');
 const calculators=calls.filter(c=>c.request.target?.type===calculatorType&&c.result.configuration?.status==='applied');
 const sources=calculators.filter(c=>sameReferenceOwner(c.result.node,primary));
 const controls=calculators.filter(c=>!sameReferenceOwner(c.result.node,primary));
 need(sources.length===1&&controls.length===1,'REFERENCE_CALCULATOR_CONFIGURATION');
 const authorizedConfig=new Set([configuredReference.id,...calculators.map(call=>call.id)]);
 need([...operations.values()].every(entries=>{
  const prepared=entries.find(e=>e.phase==='node_apply_prepared');
  const type=prepared?.request.target?.type;
  if(![referenceType,calculatorType].includes(type)||authorizedConfig.has(prepared.operation_id))return true;
  return !entries.some(e=>e.receipt?.phase==='configure'&&(e.phase==='node_phase_completed'
   ||type===referenceType&&e.phase==='node_phase_prepared'&&e.receipt.effect_possible===true));
 }),'REFERENCE_RECONFIGURED');
 const control=controls[0].result.node;
 const owners={reference:node,primary,control,import:importNode};
 need(Object.values(owners).every(ref=>ref?.document_id===node.document_id&&ref.workflow_id===node.workflow_id&&evidenceId(ref.node_id))
  &&new Set(Object.values(owners).map(ref=>ref.node_id)).size===4,'REFERENCE_WORKFLOW_OWNER');
 const columns=fields=>fields.filter(f=>f.excluded!==true).map(({name,label,type})=>({name,label,type}));
 let primarySchema;
 for(const [role,calc,formula] of [['primary',sources[0],/^X\s*\+\s*10$/],['control',controls[0],/^X\s*\+\s*21$/]]){
  need(calc.completed<first.index&&calc.request.finish==='done'
   &&calc.request.inputs?.length===1&&calc.request.inputs[0].input===0&&calc.request.inputs[0].output===0
   &&!calc.request.variable_inputs?.length&&sameReferenceOwner(calc.request.inputs[0].source,importNode),
  'REFERENCE_CALCULATOR_LINK');
  const read=readback(calc);
  const phases=['input_mapping','configure','node_finish','output_mapping','finish'].map(name=>({
   phase:name,receipt_id:calc.id+':'+name,status:'verified',value:phase(calc,name),
  }));
  const native=calculatorConfigurationReadback({node:owners[role],phases,operation_id:calc.id});
  const [expression]=native.expressions;
  need(isDeepStrictEqual(read,native)&&native.syntax==='expression'&&native.expressions.length===1
   &&formula.test(expression.formula.trim())&&['name','label','type'].every(key=>expression[key]===table.columns[1][key])
   &&!expression.replace&&!expression.intermediate
   &&isDeepStrictEqual(columns(native.input_mapping.fields),[table.columns[0]])
   &&isDeepStrictEqual(columns(native.output_mapping.fields),table.columns)
   &&native.input_mapping.fields[0].source_name===table.columns[0].name
   &&native.output_mapping.fields.every(field=>field.excluded||field.source_name===field.name),
  'REFERENCE_CALCULATOR_CONFIGURATION');
  if(role==='primary')primarySchema=native.output_mapping.fields.filter(f=>!f.excluded)
   .map(({name,label,type,data_kind},index)=>({index,name,label,type,data_kind}));
 }

 const matchesPortReceipt=(call,native)=>{
  const port=call.result.output.ports[0];
  if(isDeepStrictEqual(port,native))return true;
  if(!Array.isArray(native?.schema)||primarySchema.some(field=>!evidenceId(field.data_kind)))return false;
  try{
   const aligned=alignReadSchema(native.schema,primarySchema);
   if(call.request.mode===NODE_READ_MODE){
    const id=call.request.parameters.source_operation_id;
    const source=calls.find(c=>c.id===id&&c.completed<call.index&&c.request.target?.type===referenceType
     &&sameReferenceOwner(c.result.node,node));
    const admission=phase(call,'source');
    if(!source||admission.source_kind!=='completed_local_node'||admission.source_operation_id!==id
     ||!sameReferenceOwner(call.request.target.ref,node))return false;
    const saved=phase(source,'read'),prior=source.result.output;
    if(prior?.evidence_ref!==id+':read'||!isDeepStrictEqual(saved.ports,prior.ports)
     ||saved.execution_id!==phase(source,'execute').execution_id)return false;
    const retained=call.request.parameters.schemas;
    if(!isDeepStrictEqual(retained,[{port:0,schema:prior.ports[0]?.schema}])
     ||!isDeepStrictEqual(aligned,alignReadSchema(native.schema,retained[0].schema)))return false;
   }
   // The reference inherits the verified primary schema. Preserve the rest of the native read verbatim.
   const schema=native.schema.map((field,index)=>Object.hasOwn(field,'data_kind')
    ?field:{...field,data_kind:aligned[index].data_kind});
   return isDeepStrictEqual(port,{...native,schema});
  }catch{return false;}
 };

 const nativeGraph=(call,launch)=>{
  const snapshots=call.entries.filter(e=>e.phase==='node_target_checkpoint'&&e.internal_provenance==='node_target_v1'
   &&e.target_state?.completed===true&&e.index>call.index&&e.index<launch.index);
  const target=snapshots.at(-1)?.target_state;
  const graph=target?.final_graph;
  need(target?.targetId===node.node_id&&sameReferenceOwner(target.result?.node?.ref,node)
   &&graph?.complete===true&&graph.document_id===node.document_id&&graph.workflow_ref?.workflow_id===node.workflow_id
   &&Array.isArray(graph.nodes)&&Array.isArray(graph.links),'REFERENCE_GRAPH_OWNER');
  const members={};
  for(const [role,ref] of Object.entries(owners)){
   const matches=graph.nodes.filter(n=>n.ref?.node_id===ref.node_id);
   const member=matches[0];
   const type=role==='import'?'imports.text':role==='reference'?referenceType:calculatorType;
   const label=role==='reference'?table.output_node_label:checks.sources[role]?.label;
   need(matches.length===1&&sameReferenceOwner(member.ref,ref)&&member.type===type
    &&(label===undefined||member.label===label),'REFERENCE_GRAPH_OWNER');
   members[role]=member;
  }
  verifyReferenceLinks(graph,members,'REFERENCE_');
  need(!graph.nodes.some(n=>n.type.startsWith('exports.')),'REFERENCE_UNEXPECTED_EXPORT');
 };

 const proofs={};
 for(const [name,importCall,refCall,until] of [
  ['r01',initial,first,replacement.index],['r02',replacement,second,Infinity],
 ]){
  const launch=launches.find(step=>step.operation_id===refCall.id);
  nativeGraph(refCall,launch);
  verifyReferenceComments(events,replies,launch,owners,checks.sources,name);
  const want=checks.phases[name],source=readback(importCall).source?.source_path;
  const admitted=phase(importCall,'source').source,fixture=files?.[want.input];
  const importFields=importCall.result.configuration.readback.output_mapping?.fields;
  const inputColumn=table.columns[0];
  // The attachment service can prefix the stored name. Bind the readback to
  // the admitted destination and identify the frozen input by its exact bytes.
  need(evidenceId(source)&&admitted?.destination===source&&fixture
   &&admitted.bytes===fixture.bytes&&admitted.sha256===fixture.sha256&&importFields?.length===1
   &&['name','label','type'].every(key=>importFields[0][key]===inputColumn[key])
   &&importFields[0].source_name===inputColumn.name,'REFERENCE_IMPORT_SOURCE');
  const executed=phaseReceipt(refCall,'execute'),finished=phaseReceipt(refCall,'finish');
  const execution=executed.receipt.value,finish=finished.receipt.value;
  const completion=refCall.entries.find(e=>e.phase==='node_step_completed'&&e.internal_operation_id===launch.internal_operation_id);
  if(refCall!==configuredReference)need(finish.settings_applied===false,'REFERENCE_RECONFIGURED');
  need(completion.index<finished.index&&finished.index<executed.index
   &&finish.execution_started===true&&finish.execution_id===execution.execution_id&&execution.status==='completed'
   &&execution.owner_verified===true&&refCall.result.execution?.status==='completed'
   &&refCall.result.execution.execution_id===execution.execution_id&&evidenceId(execution.group_id),
  'REFERENCE_EXECUTION_RECEIPT');
  const candidates=calls.filter(c=>(c===refCall||c.index>refCall.completed)&&c.completed<until
   &&c.request.target?.type===referenceType&&sameReferenceOwner(c.result.node,node)&&c.result.output?.ports?.length);
  let executePort,matched;
  for(const call of candidates){
   const portReads=call.entries.filter(e=>e.phase==='node_port_output_read'&&e.index>call.index&&e.index<call.completed);
   const observed=portReads[0]?.outcome,ran=phaseReceipt(call,'execute'),readPhase=phaseReceipt(call,'read');
   const receipt=ran.receipt.value,read=readPhase.receipt.value;
   const output=call.result.output;
   need(portReads.length===1&&ran.index<portReads[0].index&&portReads[0].index<readPhase.index
    &&output.ports.length===1&&read.status===output.status
    &&matchesPortReceipt(call,observed?.output)
    &&call.result.execution?.status==='completed'
    &&call.result.execution?.execution_id===receipt.execution_id
    &&output.execution_id===receipt.execution_id
    &&read.execution_id===receipt.execution_id&&isDeepStrictEqual(read.ports,output.ports)
    &&output.evidence_ref===call.id+':read','REFERENCE_READ_RECEIPT');
   need(['execution_id','group_id','process_id','process_record_id'].every(key=>receipt[key]===execution[key]),
    'REFERENCE_PORT_EXECUTION');
   need(sameBinding(read.reference_source)&&isDeepStrictEqual(read.reference_source,output.reference_source),
    'REFERENCE_SOURCE_BINDING');
   if(call===refCall&&output.status==='partial'){
    executePort=verifiedReferencePort(observed,receipt,node,binding.reference_port_guid);
    need(call.request.read?.sample_rows===0&&executePort.sample_complete===false&&executePort.sample_rows===0
     &&isDeepStrictEqual(executePort.sample,[])&&executePort.row_count===want.reference_rows.length
     &&Array.isArray(executePort.schema)&&executePort.schema.length===table.columns.length&&columnIndices(executePort,table),
    'REFERENCE_PORT_CONTENT');
    continue;
   }
   if(call!==refCall){
    const source=phaseReceipt(call,'source'),done=phaseReceipt(call,'finish');
    need(executePort&&call.request.mode===NODE_READ_MODE&&call.request.finish==='done'
     &&call.request.parameters?.execution_policy==='existing'
     &&call.request.target.kind==='existing'&&sameReferenceOwner(call.request.target.ref,node)
     &&call.request.parameters.source_operation_id===refCall.id
     &&source.receipt.value.source_kind==='completed_local_node'&&source.receipt.value.source_operation_id===refCall.id
     &&isDeepStrictEqual(call.request.parameters.schemas,[{port:0,schema:refCall.result.output.ports[0].schema}])
     &&source.index<done.index&&done.index<ran.index&&done.receipt.value.mode==='done'
     &&done.receipt.value.execution_started===false&&done.receipt.value.settings_applied===false
     &&done.receipt.value.execution_id===execution.execution_id,'REFERENCE_READ_RECEIPT');
   }
   need(output.status==='complete','REFERENCE_READ_RECEIPT');
   const port=verifyReferenceTable(observed,receipt,node,{...table,rows:want.reference_rows},binding.reference_port_guid);
   if(call===refCall)executePort=port;
   else need(isDeepStrictEqual(port.schema,executePort.schema),'REFERENCE_PORT_CONTENT');
   matched={operation_id:call.id,port_guid:port.port_guid,execution_id:receipt.execution_id,
    group_id:receipt.group_id,process_record_id:receipt.process_record_id};
  }
  need(matched,'REFERENCE_PHASE_READ_MISSING:'+name+':reference');
  proofs[name]={source,reads:{reference:matched}};
 }
 need(proofs.r01.source!==proofs.r02.source,'REFERENCE_IMPORT_SOURCE');
 need(['execution_id','process_record_id'].every(key=>proofs.r01.reads.reference[key]!==proofs.r02.reads.reference[key]),
  'REFERENCE_EXECUTION_REUSED');
 const saves=replies.filter(r=>r.save_requested);
 const saved=events.filter(e=>e.phase==='completed'&&['package.save_checkpoint','package.save_as'].includes(e.action_key)
  &&(e.outcome?.status==='SUCCEEDED'||e.outcome?.effect_possible===true));
 const finalReadIds=Object.values(proofs.r02.reads).map(read=>read.operation_id);
 need(saves.length===1&&saves[0].save_confirmed===true
  &&saved.length===1&&saved[0].operation_id===saves[0].operation_id&&saved[0].outcome?.status==='SUCCEEDED'
  &&saved[0].outcome.cleanup_complete===true
  &&(saved[0].outcome.output?.package_ref?.path??saved[0].outcome.output?.path)===expected.package_path
  &&events.indexOf(saved[0])>Math.max(...calls.filter(c=>finalReadIds.includes(c.id)).map(c=>c.completed))
  &&finalReadIds.every(id=>replies.some(r=>r.operation_id===id&&r.line<saves[0].line)),
 'REFERENCE_SAVE_ORDER');
 return {status:'PASS',nodes:Object.fromEntries(Object.entries(owners).map(([role,ref])=>[role,ref.node_id])),phases:proofs};
}

if(process.argv[1]&&import.meta.url===new URL('file://'+process.argv[1]).href&&process.argv[2]==='control-referencenode'){
 const {readFileSync}=await import('node:fs');
 const [expected,evidence,replies,manifest]=process.argv.slice(3).map(path=>JSON.parse(readFileSync(path,'utf8')));
 console.log(JSON.stringify(auditReferenceHistory(evidence,expected,replies,manifest.files)));
}

if(process.argv[1]&&import.meta.url===new URL('file://'+process.argv[1]).href&&process.argv[2]==='linreg-summary'){
 const {readFileSync}=await import('node:fs');
 console.log(JSON.stringify(auditLinregSummaryHistory(JSON.parse(readFileSync(process.argv[4],'utf8')),JSON.parse(readFileSync(process.argv[3],'utf8')))));
}

export function auditUserVariableHistory(events,initial,final){
 const before=parseExpectedVariableInventory(initial)?.outputs,after=parseExpectedVariableInventory(final)?.outputs;
 need(before?.length===1&&after?.length===1&&before[0].node.type==='variables.user'&&after[0].node.type==='variables.user','USER_VARIABLE_ORACLE_INVALID');
 const requests=events.flatMap((e,index)=>e.phase==='node_apply_prepared'?[{index,request:e.request,operation_id:e.operation_id}]:[]);
 need(requests.every(e=>e.request?.target?.type==='variables.user'),'UNEXPECTED_VARIABLE_SCENARIO_NODE');
 const snapshots=events.flatMap((e,index)=>{
  const r=e.result;
  return e.phase==='node_checkpoint'&&r?.status==='SUCCEEDED'&&r.cleanup_complete===true&&r.node&&r.execution?.status==='not_requested'&&r.execution.execution_id===null
   ?(r.output?.variable_ports??[]).map(output=>({index,result:r,output})):[];
 });
 const matches=(s,want)=>{try{return matchVariableInventoryOutput(s.output,want);}catch{return false;}};
 const first=snapshots.find(s=>matches(s,before[0]));need(first,'USER_INITIAL_SNAPSHOT_MISSING');
 const updated=snapshots.filter(s=>s.index>first.index&&matches(s,after[0]));
 need(updated.length>=2&&new Set(updated.map(s=>s.output.read_id)).size>=2&&new Set(updated.map(s=>s.result.operation_id)).size>=2,'USER_INDEPENDENT_REREADS_MISSING');
 const reread=updated.find(s=>s.output.read_id!==updated[0].output.read_id&&s.result.operation_id!==updated[0].result.operation_id);
 const sameOwner=s=>['document_id','workflow_id','node_id'].every(k=>s.result.node[k]===first.result.node[k]);
 need(updated.every(s=>sameOwner(s)&&s.output.variables.every(v=>{const old=first.output.variables.find(x=>x.name===v.name);return old&&JSON.stringify(old.id)===JSON.stringify(v.id)&&old.type===v.type;})),'USER_IDS_TYPES_OR_OWNER_CHANGED');
 const patches=requests.filter(e=>e.index>first.index&&e.index<updated[0].index&&e.request.mode==='values');
 const changed=new Set();
 for(const {request,operation_id} of patches){
  need(request.target.kind==='existing'&&request.target.ref.node_id===first.result.node.node_id
   &&events.some(e=>e.phase==='node_checkpoint'&&e.result?.operation_id===operation_id&&e.result.status==='SUCCEEDED'
    &&e.result.configuration?.readback?.values_are==='independent_owned_user_variables'),'USER_PATCH_NOT_VERIFIED');
  for(const v of request.parameters.variables){need(v.type==='integer'&&v.value===({limit:5,skip:10})[v.name],'USER_PATCH_CHANGED_UNREQUESTED_VALUE');changed.add(v.name);}
 }
 need(changed.size===2,'USER_VALUES_ONLY_PATCH_MISSING');
 need(!requests.some(e=>e.index>updated[0].index&&e.index<reread.index&&e.request.mode==='values'),'USER_REREAD_RECONFIGURED');
 return {status:'PASS',snapshots:updated.length+1,node:first.result.node,initial_read_id:first.output.read_id,updated_read_ids:updated.map(s=>s.output.read_id)};
}
export function auditRestQueryVariables(events,initial,final){
 const checkpoints=events.flatMap((e,index)=>e.phase==='node_checkpoint'&&e.result?.status==='SUCCEEDED'&&e.result.cleanup_complete===true?[{index,result:e.result}]:[]);
 const requests=events.flatMap((e,index)=>e.phase==='node_apply_prepared'?[{index,request:e.request,operation_id:e.operation_id}]:[]);
 const same=(a,b)=>['document_id','workflow_id','node_id'].every(k=>a?.[k]===b?.[k]);
 const echo=(c,want)=>{
  const r=c.result,p=r.output?.ports?.find(p=>p.port===0),column=p?.schema?.findIndex(f=>f.name==='Response');
  if(r.execution?.status!=='completed'||p?.fresh!==true||p.sample_complete!==true||p.row_count!==1||!Number.isInteger(column)||column<0)return false;
  try{const response=JSON.parse(p.sample[0][column].value),w=want.outputs[0].rows[0];return response.args.limit===w.limit&&response.args.skip===w.skip&&response.url===w.url;}catch{return false;}
 };
 const configured=checkpoints.filter(c=>c.result.configuration?.readback?.kind==='rest_request');
 const first=checkpoints.find(c=>configured.some(v=>v.index<=c.index&&same(v.result.node,c.result.node))&&echo(c,initial));need(first,'REST_QUERY_INITIAL_RESPONSE');
 const snapshot=(c,want)=>c.result.output?.variable_ports?.some(p=>{try{return matchVariableInventoryOutput(p,want);}catch{return false;}});
 const before=checkpoints.filter(c=>c.index<first.index&&snapshot(c,parseExpectedVariableInventory(initial).outputs[0])).at(-1);
 need(before,'REST_QUERY_INITIAL_INTEGER_VARIABLES');
 const patches=requests.filter(e=>e.index>first.index&&e.request.target?.type==='variables.user'&&e.request.mode==='values');
 need(patches.length>0,'REST_QUERY_SOURCE_UPDATE');
 const values=Object.fromEntries(final.variable_inventory.outputs[0].variables.map(v=>[v.name,v.value])),changed=new Set();
 for(const {request} of patches){
  need(request.target.kind==='existing'&&same(request.target.ref,before.result.node),'REST_QUERY_SOURCE_CHANGED');
  for(const v of request.parameters.variables){need(v.type==='integer'&&Object.hasOwn(values,v.name)&&v.value===values[v.name],'REST_QUERY_VALUES_ONLY_UPDATE');changed.add(v.name);}
 }
 need(changed.size===2,'REST_QUERY_BOTH_VARIABLES_UPDATED');
 const after=checkpoints.find(c=>c.index>patches[0].index&&same(c.result.node,before.result.node)&&snapshot(c,final.variable_inventory.outputs[0]));
 need(after,'REST_QUERY_UPDATED_INTEGER_VARIABLES');
 const ids=c=>c.result.output.variable_ports.find(p=>p.port===4).variables.map(v=>[v.id,v.index,v.name,v.type]);
 need(JSON.stringify(ids(before))===JSON.stringify(ids(after)),'REST_QUERY_VARIABLE_IDENTITIES_CHANGED');
 const second=checkpoints.find(c=>c.index>after.index&&same(c.result.node,first.result.node)&&echo(c,final)&&c.result.execution.execution_id!==first.result.execution.execution_id);
 need(second,'REST_QUERY_UPDATED_SAME_REST');
 const a=configured.find(c=>c.index<=first.index&&same(c.result.node,first.result.node)&&c.result.configuration.readback.connection)?.result.configuration.readback,b=second.result.configuration?.readback;
 need(a,'REST_QUERY_INITIAL_CONNECTION_READBACK');
 need(a.method==='GET'&&(!b||b.method==='GET')&&a.connection?.base_url==='https://httpbin.org/anything','REST_QUERY_CONNECTION');
 need(!b?.connection||JSON.stringify(a.connection)===JSON.stringify(b.connection),'REST_QUERY_CONNECTION');
 need(JSON.stringify(a.query_parameters.map(p=>p.name))==='["limit","skip"]'&&(!b||JSON.stringify(a.query_parameters)===JSON.stringify(b.query_parameters)),'REST_QUERY_BINDINGS_CHANGED');
 for(const e of requests.filter(e=>e.index>first.index&&e.index<second.index)){
  const r=e.request;if(r.target.type!=='integration.rest_request'&&!same(r.target.ref,first.result.node))continue;
  need(r.target.kind==='existing'&&!r.mappings?.length&&Object.keys(r.parameters??{}).every(k=>r.mode==='read_existing_output'
   &&(['source_operation_id','schemas'].includes(k)||k==='execution_policy'&&r.parameters[k]==='execute'&&r.finish==='execute')),'REST_QUERY_RECONFIGURED');
  if(Object.hasOwn(r.parameters??{},'schemas')){
   const source=checkpoints.findLast(c=>c.index<e.index&&c.result.operation_id===r.parameters.source_operation_id&&same(c.result.node,r.target.ref));
   const schemas=r.parameters.schemas,ports=r.read?.ports,outputs=source?.result.output?.ports;
   need(r.finish==='execute'&&!r.bindings?.length&&source?.result.execution?.status==='completed'
    &&Array.isArray(outputs)&&Array.isArray(schemas)&&schemas.length>0&&Array.isArray(ports)
    &&ports.length===schemas.length&&new Set(ports).size===ports.length
    &&schemas.every(s=>s&&Object.keys(s).sort().join(',')==='port,schema'&&Number.isInteger(s.port)
      &&ports.includes(s.port)&&Array.isArray(s.schema)&&s.schema.length>0)
    &&new Set(schemas.map(s=>s.port)).size===schemas.length
    &&schemas.every(s=>{const matches=outputs.filter(p=>p.port===s.port);
      return matches.length===1&&isDeepStrictEqual(s.schema,matches[0].schema);}),
    'REST_QUERY_RECONFIGURED');
  }
  need(r.target.type==='integration.rest_request'&&same(r.target.ref,first.result.node)&&!r.inputs?.length&&!r.variable_inputs?.length,'REST_QUERY_REPLACED');
 }
 const completed=requests.flatMap(q=>{const c=checkpoints.find(c=>c.result.operation_id===q.operation_id);return c?[{...q,node:c.result.node,output:c.result.output}]:[];});
 const tables=completed.filter(q=>q.request.target.type==='variables.to_table'&&q.request.variable_inputs?.some(i=>i.kind==='variables'&&i.input===0&&i.output===4&&same(i.source,before.result.node)));
 const edges=completed.flatMap(q=>(q.request.inputs??[]).map(i=>({source:i.source.node_id,target:q.node.node_id})));
 const path=(id,target,seen=new Set())=>id===target?[id]:seen.has(id)?null:(seen.add(id),edges.filter(e=>e.source===id).map(e=>path(e.target,target,new Set(seen))).find(Boolean)?.toSpliced(0,0,id));
 need(tables.some(q=>{
  if(path(q.node.node_id,first.result.node.node_id)?.some(id=>completed.some(c=>c.node.node_id===id&&c.request.target.type==='transform.calculator')))return true;
  // Columns preserves the verified integer variable types even when no table read was requested.
  const fields=q.output?.ports?.find(p=>p.port===0)?.schema??(!q.request.mappings?.length?before.result.output.variable_ports.find(p=>p.port===4).variables:[]);
  return q.request.mode==='columns'&&q.index<first.index
   &&a.query_parameters.every(p=>fields.some(f=>f.name===p.field&&f.type==='integer'))
   &&completed.some(c=>c.index<first.index&&same(c.node,first.result.node)
    &&c.request.inputs?.length===1&&c.request.inputs[0].input===0&&c.request.inputs[0].output===0&&same(c.request.inputs[0].source,q.node));
 }),'REST_QUERY_VARIABLE_TABLE_STRING_CONVERSION');
 return {status:'PASS',source:before.result.node,rest:first.result.node,initial_execution_id:first.result.execution.execution_id,updated_execution_id:second.result.execution.execution_id};
}
if(process.argv[1]&&import.meta.url===new URL('file://'+process.argv[1]).href&&process.argv[2]==='rest-query-variables'){
 const {readFileSync}=await import('node:fs');
 console.log(JSON.stringify(auditRestQueryVariables(JSON.parse(readFileSync(process.argv[5],'utf8')),JSON.parse(readFileSync(process.argv[3],'utf8')),JSON.parse(readFileSync(process.argv[4],'utf8')))));
}
if(process.argv[1]&&import.meta.url===new URL('file://'+process.argv[1]).href&&process.argv[2]==='variables-user'){
 const {readFileSync}=await import('node:fs');
 console.log(JSON.stringify(auditUserVariableHistory(JSON.parse(readFileSync(process.argv[5],'utf8')),JSON.parse(readFileSync(process.argv[3],'utf8')),JSON.parse(readFileSync(process.argv[4],'utf8')))));
}
if(process.argv[1]&&import.meta.url===new URL('file://'+process.argv[1]).href&&process.argv[2]==='xml-import'){
 const {readFileSync}=await import('node:fs');
 const {outputs}=parseExpectedOutputs(JSON.parse(readFileSync(process.argv[3],'utf8')));
 const actual=JSON.parse(readFileSync(process.argv[4],'utf8'));
 need(outputs.length===1&&outputs[0].output_node_type==='imports.xml'
  &&outputs[0].output_port===actual.port&&matchesExpectedOutput(actual,outputs[0]),'XML_IMPORT_FULL_PORT_MISMATCH');
}
