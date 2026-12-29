import {readOutputDefinitionPages} from './import-definition-pages.mjs';
import {reconcileCollapseOutput} from './collapse-output-reconcile.mjs';
import {alignReadSchema} from './node-read-contract.mjs';
import {configureOutputAutosync,reorderOutputFields,requestedOutputAutosync} from './port-mapping-procedure.mjs';
import {ensureGroupingOutputSources} from './grouping-output-sources.mjs';
const need=(v,m)=>{if(!v)throw Error('Factor analysis output: '+m);};
export function factorAnalysisOutputColumns(c,port){
 const features=c.fields.filter(f=>f.usage_type===3);
 const factors=features.slice(0,c.output_cap?c.output_factors:features.length).map((_,i)=>({name:'Factor'+(i+1),label:'Фактор'+(i+1),type:'real',data_kind:'Непрерывный'}));
 return port===0?[...factors,...c.fields.map(({name,label,type,data_kind})=>({name,label,type,data_kind}))]
  :[{name:'ColumnName',label:'Имя',type:'string',data_kind:'Дискретный'},{name:'ColumnDisplayName',label:'Метка',type:'string',data_kind:'Дискретный'},...factors];
}
export function alignFactorAnalysisOutput(columns,expected){
 need(columns.length===expected.length&&columns.every((c,i)=>['name','label','type'].every(k=>c[k]===expected[i][k])),'schema or field order differs');
 return columns.map((c,i)=>({...c,data_kind:expected[i].data_kind}));
}
export function factorAnalysisInlineSources(c,native,port=0){
 need(port===0||port===1,'conditional PCA port differs');
 need(native?.verified===true&&native.inventory_complete===true&&native.source_identity_verified===true
  &&native.mapping_wizard==='DerivedDataSourceMappingEngineOutputPortWizard'+(port?'-1':''),'owned complete conditional PCA output required');
 const expected=factorAnalysisOutputColumns(c,port),count=c.fields.filter(f=>f.usage_type===3).length;
 need(native.source_fields.length===expected.length&&expected.every(e=>native.source_fields.some(f=>['name','label','type'].every(k=>f[k]===e[k]))),'conditional PCA source schema differs');
 const obsolete=[];
 for(const field of native.target_fields){
  need(field.required===false&&field.inherited===false&&field.excluded===false,'unsupported retained PCA field');
  if(field.source===null){
   const factor=/^Factor([1-9][0-9]*)$/.exec(field.name);
   need(c.output_cap&&factor&&Number(factor[1])>c.output_factors&&Number(factor[1])<=count
    &&field.label==='Фактор'+factor[1]&&field.type==='real','only obsolete unbound capped factors may be removed');
   obsolete.push(field);continue;
  }
  const source=native.source_fields.find(f=>f.record_id===field.source?.record_id);
  need(source&&expected.some(e=>['name','label','type'].every(k=>field[k]===e[k]&&source[k]===e[k])),'retained PCA source link differs');
 }
 const retained=port?expected.filter(f=>!/^Factor[1-9][0-9]*$/.test(f.name)):c.fields;
 need(retained.every(f=>native.target_fields.some(t=>t.name===f.name&&t.source)),'original PCA input or loadings metadata fields must remain linked');
 return obsolete;
}
export async function configureFactorAnalysisOutputs(channel,c,_parameters,mappings,finishWizard){
 const ports=[];
 for(const port of [0,1]){
  const expected=factorAnalysisOutputColumns(c,port);
  const requested=port===0?mappings[0]:undefined;
  const order=requested?.fields?.map(field=>{
   const column=expected.find(e=>e.name===field.source?.name);
   need(column&&field.source.kind==='configured_field'&&(field.name??column.name)===column.name
    &&(field.label??column.label)===column.label&&field.excluded!==true,'PCA scores order must preserve each native field');
   return column;
  });
  need(!order||order.length===expected.length&&new Set(order).size===expected.length,'include every PCA scores field exactly once');
  await channel.openOutputPort(port);
  const observe=(condition,ready=()=>true)=>channel.observe({condition,readMappings:true,
   ready:s=>s.wizard?.stage==='output_mapping'&&s.node_mapping?.verified===true&&ready(s)});
  let state=await observe('complete PCA port '+port+' mapping');
  let mapping=state.node_mapping;
  if(mapping.target_fields.length!==expected.length&&(c.output_cap||c.output_schema_changed)){
   const full=factorAnalysisOutputColumns({...c,output_cap:false},port);
   need(mapping.target_fields.every(f=>!f.excluded&&!f.inherited&&f.required===false&&full.some(e=>['name','label','type'].every(k=>f[k]===e[k])))
    &&expected.filter(f=>!/^Factor[1-9][0-9]*$/.test(f.name)).every(e=>mapping.target_fields.some(f=>f.name===e.name)),'only intrinsic PCA factor width may change');
   state=await reconcileCollapseOutput(channel,state,expected);
   mapping=state.node_mapping;
  }
  need(mapping.target_fields.length===expected.length&&expected.every(e=>mapping.target_fields.filter(f=>f.name===e.name&&f.label===e.label&&f.type===e.type&&!f.excluded).length===1),'native output fields differ');
  const schema=order??mapping.target_fields.map(f=>expected.find(e=>e.name===f.name));
  const autosync=requested&&requestedOutputAutosync(requested);
  if(autosync===false){
   const root=state.wizard.root_ref;
   const manual=s=>s.wizard?.root_ref===root&&s.node_mapping.inventory_complete===true&&s.node_mapping.autosync===false;
   await configureOutputAutosync(channel,false,{stage:'output_mapping',mappingWizard:mapping.mapping_wizard});
   state=await observe('PCA scores mapping with autosync disabled',manual);
   if(order&&state.node_mapping.target_fields.some((f,i)=>f.name!==order[i]?.name)){
    state=await ensureGroupingOutputSources(channel,state);
    const native=state.node_mapping;
    const ordered=order.map(e=>native.target_fields.find(f=>f.name===e.name));
    need(manual(state)&&native.source_identity_verified===true&&native.node_context?.output_port?.port===0
     &&native.source_fields.length===expected.length&&ordered.every((field,i)=>field?.excluded===false
      &&field.source&&native.source_fields.some(source=>source.record_id===field.source.record_id&&source.field_id===field.source.field_id
       &&['name','label','type'].every(key=>field[key]===order[i][key]&&source[key]===field[key]))),
    'complete native PCA scores source mapping required for reorder');
    await reorderOutputFields(channel,ordered.map(f=>f.record_id),state);
    state=await observe('stable PCA scores mapping',manual);
   }
   mapping=state.node_mapping;
   need(mapping.target_fields.every(f=>!f.excluded),'active PCA scores fields required');
  }
  alignFactorAnalysisOutput(mapping.target_fields,schema);
  const definition=await readOutputDefinitionPages(channel,{expectedCount:expected.length,
   ...(port===0?{stage:'output_mapping',ready:s=>s.wizard.root_ref===state.wizard.root_ref
    &&(autosync!==false||s.wizard.output_columns?.auto_sync?.value===false)}:{})});
  need(definition.fields.every((f,i)=>['name','label','type'].every(k=>f[k]===schema[i][k])),'rendered output differs');
  await finishWizard('done',true,definition);
  ports.push({port,schema,mapping,...(order?{exact_order:true}:{})});
 }
 return {verified:true,cleanup_complete:true,effect_possible:true,ports};
}
export async function readFactorAnalysisOutputs(channel,read,ctx,mapped){
 const ports=[];
 for(const port of read.ports){
  const {output}=await channel.readOutputPort({port,execution:ctx.portExecution,sampleRows:read.sample_rows,requireExactNumbers:read.require_exact_numbers});
  const mappedPort=mapped.ports.find(p=>p.port===port);
  need(mappedPort?.schema,'missing configured schema');
  if(mappedPort.exact_order)output.schema=alignFactorAnalysisOutput(output.schema,mappedPort.schema);
  else {
   const aligned=alignReadSchema(output.schema,mappedPort.schema);
   output.schema=output.schema.map((field,index)=>({...field,data_kind:aligned[index].data_kind}));
  }
  ports.push(output);
 }
 need(new Set(ports.map(p=>p.port_guid)).size===ports.length,'distinct native output ports required');
 return {verified:true,cleanup_complete:true,effect_possible:true,status:ports.every(p=>p.sample_complete)?'complete':'partial',execution_id:ctx.execution.execution_id,evidence_ref:ctx.receipt_id,ports};
}
