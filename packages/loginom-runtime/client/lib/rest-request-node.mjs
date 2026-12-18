import {createTabularTransformNodeSupport} from './calculator-node.mjs';
import {validateRestRequestParameters,restRequestParametersSchema} from './rest-request-parameters.mjs';
import {makeRestConnectionCode} from './rest-connection.mjs';
import {makeRestRequestCode,makeRestLinkCode,compatibleRestParameterType} from './rest-request.mjs';
import {runRestStep} from './rest-step.mjs';
import {alignReadSchema} from './node-read-contract.mjs';
import {createJavascriptCodeNodeSupport} from './javascript-code-node.mjs';
import {JAVASCRIPT_DECLARED_TYPES} from './javascript-column-types.mjs';
import {createRedactor} from './redact.mjs';
import {applyNode,validateNodeApplyRequest,releaseNodeApply} from './node-apply.mjs';
import {prepareNodeTarget,releaseNodeTarget} from './node-target.mjs';
import {createHash} from 'node:crypto';

const need=(v,m)=>{if(!v)throw Error('REST request: '+m);};
const outputs=[
 [['RequestID','Идентификатор запроса','integer'],['Response','Ответ сервера','string']],
 [['RequestID','Идентификатор запроса','integer'],['ErrorCode','Код завершения','integer'],['ErrorDesc','Описание ошибки','string'],['HttpStatusCode','Код состояния HTTP','integer']],
].map(port=>port.map(([name,label,type])=>({name,label,type,data_kind:type==='string'?'Дискретный':'Непрерывный'})));
export function restRequestReadback({node,phases,operation_id}){
 const configured=phases.find(p=>p.phase==='configure'),saved=phases.find(p=>p.phase==='node_finish');
 const c=configured?.value?.configuration;
 need(configured?.status==='verified'&&c?.verified&&['document_id','workflow_id','node_id'].every(k=>c.node_context?.[k]===node[k]),'configuration readback owner differs');
 need(saved?.status==='verified'&&saved.value?.settings_applied===true&&saved.value.mode==='done'&&['document_id','workflow_id','node_id'].every(k=>saved.value.node_context?.[k]===node[k]),'node settings were not committed to this node');
 return {kind:'rest_request',scope:'observed_before_verified_finish',node,values_are:'observed_ui_values',method:c.method??'GET',
  ...(c.produce_error_descriptions!==undefined?{produce_error_descriptions:c.produce_error_descriptions}:{}),
  ...(c.body_field!==undefined?{body_field:c.body_field}:{}),...(c.headers!==undefined?{headers:c.headers}:{}),...(c.simulation!==undefined?{simulation:c.simulation}:{}),connection:c.connection??null,query_parameters:c.query_parameters,receipt_ids:[configured,saved].map(p=>{need(p.receipt_id===operation_id+':'+p.phase,'readback phase differs');return p.receipt_id;}),package_persistence_verified:false};
}

export function restQueryEncoderRequest(request,deadline,now=Date.now(),parameterTypes=null){
 need(request.inputs.length===1,'raw query values require one explicit table input');
 const budget=Math.min(request.budgets.total_ms,deadline-now);
 need(budget>0,'query encoding deadline elapsed');
 const {query_parameters,body_field=null}=request.parameters;
 const bindings=new Map();
 for(const {name,field} of query_parameters){
  const dest=parameterTypes===null?5:parameterTypes[name];
  need(Number.isInteger(dest)&&dest>=1&&dest<=6,'missing native type for URL parameter '+JSON.stringify(name));
  if(!bindings.has(field))bindings.set(field,[]);
  bindings.get(field).push(dest);
 }
 if(body_field&&!bindings.has(body_field))bindings.set(body_field,[]);
 const columns=[...bindings].map(([name,destinations])=>{
  // Keep the exact destination type when possible, then allow native widening for shared fields.
  const candidates=name===body_field?['string']:['string','datetime','real','integer','boolean'];
  const type=candidates.find(candidate=>destinations.every(dest=>
   compatibleRestParameterType(JAVASCRIPT_DECLARED_TYPES[candidate].value,dest)));
  need(type,'no compatible encoder type for input field '+JSON.stringify(name)+(name===body_field?' used as body_field':''));
  return {name,label:name,type,data_kind:JAVASCRIPT_DECLARED_TYPES[type].kind,usage:'Не задано'};
 });
 const operation_id='rest-url-'+createHash('sha256').update(request.operation_id).digest('hex').slice(0,32);
 return {operation_id,
  contract_revision:request.contract_revision,document_id:request.document_id,workflow_ref:request.workflow_ref,
  // Repeated REST branches must not rename their generated nodes to one rendered label.
  target:{kind:'new',type:'programming.javascript',label:'URL query encoding '+operation_id.slice(9)},inputs:request.inputs,
  mode:'script',parameters:{schema_mode:'declared',columns,
   source_text:`import {InputTable,OutputTable} from "builtIn/Data";
const fields = ${JSON.stringify(columns.map(({name,type})=>[name,type]))};
const bodyField = ${JSON.stringify(body_field)};
const accepts = {
  integer: value => Number.isSafeInteger(value) || typeof value === "boolean",
  real: value => Number.isFinite(value) || typeof value === "boolean",
  boolean: value => typeof value === "boolean",
  datetime: value => value instanceof Date && Number.isFinite(value.getTime()),
};
for (let row = 0; row < InputTable.RowCount; row++) {
  OutputTable.Append();
  for (const [name, type] of fields) {
    const value = InputTable.Get(row, name);
    if (value == null) {
      OutputTable.Set(name, null);
    } else if (type !== "string") {
      if (!accepts[type](value)) throw Error("REST URL input field " + name + " requires " + type);
      OutputTable.Set(name, value);
    } else {
      const body = name === bodyField;
      if (typeof value !== "string" && (body || !Number.isSafeInteger(value))) {
        throw Error("REST query values require raw strings or safe integers; body values require raw string fields");
      }
      OutputTable.Set(name, body ? value : encodeURIComponent(String(value)));
    }
  }
}
`},
  mappings:[],finish:'execute',read:{ports:[],sample_rows:0,require_exact_numbers:false},
  budgets:{configure_ms:budget,execute_ms:budget,total_ms:budget}};
}

async function prepareQueryEncoder(options,ctx,config,parameterTypes){
 const request=restQueryEncoderRequest(options.operation.parameters,ctx.deadline,options.now(),parameterTypes);
 const adapter=options.operation.nodeTargetAdapter,parent=options.operation.parameters.target;
 const operation={id:request.operation_id,parameters:request,action:options.operation.action,
  deadline:ctx.deadline,nodeTargetAdapter:{...adapter,
   choosePosition:(value,graph,deadline,signal)=>parent.kind==='new'
    ?adapter.choosePosition(value,graph,deadline,signal,parent.position?[parent.position]:[])
    :adapter.choosePosition(value,graph,deadline,signal)}};
 const support=createJavascriptCodeNodeSupport({...config,redactor:config.redactor??createRedactor()});
 const drivers=support.nodeApplyDriverFactory({...options,operation});
 const child={operation,drivers,handlers:support.nodeApplyHandlers,result:null};
 options.operation.restQueryEncoder=child;
 const {graph}=validateNodeApplyRequest(request,support.nodeApplyHandlers);
 const result=await applyNode({request,operation,handlers:support.nodeApplyHandlers,
  drivers:{...drivers,
   activateWorkflow:phase=>operation.nodeTargetAdapter.activateWorkflow({document_id:request.document_id,workflow_ref:request.workflow_ref},phase),
   prepareTarget:async(_,phase)=>{
    await drivers.beforeTarget(phase);
    const target=await prepareNodeTarget({request:graph,operation,adapter:operation.nodeTargetAdapter,record:options.onRecord,signal:phase.signal,now:options.now});
    need(target.status==='SUCCEEDED',target.error??'query encoder target was not created');
    return {verified:true,cleanup_complete:true,effect_possible:true,node:target.node.ref,target};
   }},record:options.onRecord,signal:ctx.signal,stopSignal:ctx.stopSignal,now:options.now});
 child.result=result;
 options.operation.nodeEffectPossible ||= result.effect_possible===true;
 if(operation.transportUncertain||result.cleanup_complete!==true){options.operation.transportUncertain ||= operation.transportUncertain===true;options.operation.cleanupConfirmed=false;}
 need(result.status==='SUCCEEDED'&&result.cleanup_complete===true&&result.execution.status==='completed','query encoder did not complete');
 return {source:result.node,output:0,input:0};
}
export async function readRestOutputs(channel,read,ctx){
 const ports=[],observed=new Map();
 const readPort=async port=>{
  const {output}=await channel.readOutputPort({port,execution:ctx.portExecution,sampleRows:read.sample_rows,requireExactNumbers:read.require_exact_numbers});
  const expected=port===1&&output.schema.length===3?outputs[1].filter(field=>field.name!=='ErrorDesc'):outputs[port];
  // Loginom appends ErrorDesc after HttpStatusCode when descriptions are reenabled.
  // Both ports keep the first two columns fixed. alignReadSchema checks every field by name, label and type.
  need(output.schema[0]?.name===expected[0].name&&output.schema[1]?.name===expected[1].name,'output field order differs from the native REST schema');
  const aligned=alignReadSchema(output.schema,expected);
  output.schema=output.schema.map((field,index)=>({...field,data_kind:aligned[index].data_kind}));
  observed.set(port,output);return output;
 };
 for(const port of read.ports)ports.push(await readPort(port));
 const scalar=cell=>cell?.is_null===false?(cell.decimal??cell.value):null;
 const failed=port=>(port?.sample??[]).filter(row=>{const code=scalar(row[1]);return code!==null&&/^-?[0-9]+$/.test(String(code))&&Number(code)!==0;});
 let body=observed.get(0),status=observed.get(1);
 // Extra reads diagnose only a failed request or an empty body, under the same
 // completed execution and existing preview limits. Returned ports stay requested.
 if(body?.row_count===0&&!status)status=await readPort(1);
 if(failed(status).length&&!body)body=await readPort(0);
 const missing=failed(status).filter(row=>{
  const id=scalar(row[0]);if(id===null||!body)return false;
  const response=body.sample.find(r=>scalar(r[0])!==null&&String(scalar(r[0]))===String(id));
  return response?response[1]?.is_null===true||scalar(response[1])==='':body.sample_complete===true;
 });
 if(missing.length){
  const codes=[...new Set(missing.map(row=>String(scalar(row[1]))))].slice(0,10).join(',');
  const message='REST_RESPONSE_BODY_MISSING: ErrorCode='+codes+'; тело ответа не получено: повтори запрос или уменьши ответ (select, limit/skip)';
  for(const port of ports)port.limitations=[...(port.limitations??[]),message];
 }
 need(new Set(ports.map(p=>p.port_guid)).size===ports.length,'outputs must have distinct native ports');
 return {verified:true,cleanup_complete:true,effect_possible:true,status:ports.every(p=>p.sample_complete)?'complete':'partial',execution_id:ctx.execution.execution_id,evidence_ref:ctx.receipt_id,ports};
}

// LAB-1904 r5/model.stdout:65→80: "create a NEW REST" alone left the old REST,
// union, Calculator and Export as a second chain. Name the replacement steps
// with the observed refs: the old REST, its generated encoder and consumers.
export function restReplacementStep(graph,restId,input){
 const node=id=>graph.nodes.find(n=>n.ref.node_id===id);
 const encoder=input&&node(input.source);
 const generated=!!encoder&&encoder.type==='programming.javascript'&&/^URL[ _]query[ _]encoding[ _][0-9a-f]{32}$/.test(encoder.label??'')
  &&graph.links.filter(e=>e.source===input.source).length===1&&!(graph.variable_links??[]).some(e=>e.source===input.source||e.target===input.source);
 // The saved connection's graph reference is removed only when this REST alone uses it.
 const services=graph.rest_connection_links??[],own=services.filter(e=>e.target===restId&&e.input==='connection:0');
 const reference=own.length===1&&services.filter(e=>e.source===own[0].source).length===1&&node(own[0].source)?own[0].source:null;
 const consumers=[...new Set(graph.links.filter(e=>e.source===restId).map(e=>e.target))].map(id=>node(id)?.type+' '+id+' inputs:['
  +graph.links.filter(e=>e.source===restId&&e.target===id).sort((a,b)=>a.input-b.input).map(e=>'{output:'+e.output+',input:'+e.input+'}').join(',')+']');
 return 'This REST keeps its saved connection: a new URL or query list needs a replacement REST, not a second chain. next_step: '
  +'1) dock_node_apply with a NEW operation_id and a NEW integration.rest_request target with a NEW unique target.label, the requested raw inputs and query_parameters and finish:"execute". '
  +'If the URL or ordered query parameter names changed, supply a NEW unique connection name and base_url; reuse the saved connection name only when both are unchanged. '
  +'2) After it succeeds, dock_node_delete the replaced REST '+restId+(generated?' and then its generated URL encoder '+input.source:'')
  +(reference?', then its connection reference '+reference+' that no other REST uses':'')+' (NodeRef only, no label). '
  +(consumers.length?'3) Reconnect each former consumer to the new REST with dock_node_apply on the SAME existing target, the new REST as source of these inputs, parameters:{} and finish:"execute": '+consumers.join('; ')+'. '
   +'Keep the existing parsing and Export; change only what the task asks. Do not duplicate the union, Calculator or Export.':'');
}
export function createRestRequestNodeSupport(config){
 const implementation={type:'integration.rest_request',mode:'request',revision:'rest-request-methods-v1',parameterSchema:restRequestParametersSchema,validate:validateRestRequestParameters,readback:restRequestReadback,keepExecutionConsoleOpen:true,
  configurationObservation:{condition:'owned REST wizard',ready:s=>s.wizard?.status==='observed'&&s.prepared_node_context?.surface==='wizard'},
  configureAllOutputs:async()=>({verified:true,cleanup_complete:true,effect_possible:false,not_applicable:true,native_output_definitions_preserved:true}),readOutputs:readRestOutputs};
 return {nodeApplyHandlers:createTabularTransformNodeSupport(config,implementation).nodeApplyHandlers,nodeApplyDriverFactory:options=>{
  let connection=null;
  const request=options.operation.parameters;
  const linkConnection=async ctx=>{
   if(!connection)return null;
   const graph=await options.operation.nodeTargetAdapter.observe({document_id:ctx.document_id,workflow_ref:ctx.workflow_ref},ctx.deadline,ctx.signal);
   need(graph.complete,'complete graph is required for the service link');
   return runRestStep(options,ctx,'link',makeRestLinkCode,{connection,dom_epoch:graph.dom_epoch},config);
  };
  const drivers=createTabularTransformNodeSupport(config,{...implementation,
   preflight:async(options,ctx)=>{
    if(!request.parameters.connection)return {verified:true,cleanup_complete:true,effect_possible:false,not_applicable:true};
    let existingInput=null;
    if(request.target.kind==='existing'&&request.inputs.length){
     const graph=await options.operation.nodeTargetAdapter.observe({document_id:request.document_id,workflow_ref:request.workflow_ref},ctx.deadline,ctx.signal);
     need(graph.complete===true&&graph.document_id===request.document_id&&JSON.stringify(graph.workflow_ref)===JSON.stringify(request.workflow_ref),'complete owned graph is required before query encoding');
     const target=graph.nodes.filter(n=>n.ref.node_id===request.target.ref.node_id);
     need(target.length===1&&target[0].type==='integration.rest_request'&&['document_id','workflow_id','node_id'].every(k=>target[0].ref[k]===request.target.ref[k]),'existing REST identity differs');
     const links=graph.links.filter(link=>link.target===request.target.ref.node_id&&link.input===0);
     need(links.length<=1,'input 0 is ambiguous');
     existingInput=links[0]??null;
     if(existingInput&&(existingInput.source!==request.inputs[0].source.node_id||existingInput.output!==request.inputs[0].output)){
      const error=Error('REST request: input 0 is connected to a different raw source or output; no encoder or connection was created. '+restReplacementStep(graph,request.target.ref.node_id,existingInput));
      error.nodePhaseRefusal={phase:'target',status:'NOT_APPLIED',effect_possible:false,cleanup_complete:true};
      throw error;
     }
    }
    let result;
    try{result=await runRestStep(options,{...ctx,document_id:request.document_id,workflow_ref:request.workflow_ref},'connection',makeRestConnectionCode,{...request.parameters,...(request.target.kind==='existing'?{existing_target:request.target.ref}:{})},config);}
    catch(error){
     // LAB-1904: an existing REST keeps its saved connection (rest-connection.mjs:148).
     // Name the same replacement steps from a read-only graph, never a bare new REST.
     if(request.target.kind!=='existing'||!/requested connection differs from the existing REST reference/.test(error?.message??''))throw error;
     let graph=null;
     try{graph=await options.operation.nodeTargetAdapter.observe({document_id:request.document_id,workflow_ref:request.workflow_ref},ctx.deadline,ctx.signal);}catch{throw error;}
     if(graph?.complete!==true||graph.document_id!==request.document_id||JSON.stringify(graph.workflow_ref)!==JSON.stringify(request.workflow_ref))throw error;
     const input=graph.links.filter(link=>link.target===request.target.ref.node_id&&link.input===0);
     error.message=error.message+'. '+restReplacementStep(graph,request.target.ref.node_id,input.length===1?input[0]:null);
     throw error;
    }
    const {parameter_types,...verifiedConnection}=result;
    connection=verifiedConnection.connection;
    // Loginom 7.4.2 concatenates string values before parsing the URL. Use the
    // saved types to encode only string columns and preserve any existing edge.
    let target_inputs=request.inputs;
    if(target_inputs.length&&!existingInput&&request.parameters.query_parameters.length){
     const parameterTypes=Object.fromEntries(parameter_types.map(({name,type})=>[name,type]));
     target_inputs=[await prepareQueryEncoder(options,ctx,config,parameterTypes)];
    }
    return {...verifiedConnection,...(target_inputs.length?{target_inputs}:{})};
   },
   beforeInput:async(_,ctx,{channel})=>{
    await linkConnection(ctx);
    if(request.parameters.headers?.some(h=>typeof h.value==='object')){
     const explicit=request.mappings.some(m=>m.kind==='variables');
     const mapped=await channel[explicit||request.target.kind==='existing'?'readVariablePortMapping':'mapVariablePort']({direction:'input',kind:'variables',port:0});
     need(mapped.verified===true&&mapped.cleanup_complete===true&&mapped.independent_readback===true,'header variable mapping was not verified');
     options.operation.restHeaderVariables=mapped.mapping;
    }
   },
   configure:async(channel,p,{request})=>{
    const ctx={document_id:request.document_id,workflow_ref:request.workflow_ref,node:options.operation.nodeApply.node,deadline:options.operation.deadline};
    const result=await runRestStep(options,ctx,'configure',makeRestRequestCode,{...p,new_node:request.target.kind==='new',...(options.operation.restHeaderVariables?{header_variables:options.operation.restHeaderVariables}:{})},config);
    return {...result,configuration:{...result.configuration,connection}};
   },
  }).nodeApplyDriverFactory(options);
  return {...drivers,async mapPorts(mappings,ctx){
   if(ctx.receipt_id===options.operation.id+':input_mapping'&&request.finish!=='close'&&!request.inputs.length&&!mappings.length){
    const graph=await options.operation.nodeTargetAdapter.observe({document_id:ctx.document_id,workflow_ref:ctx.workflow_ref},ctx.deadline,ctx.signal);
    const owned=g=>g.complete===true&&g.document_id===ctx.document_id&&JSON.stringify(g.workflow_ref)===JSON.stringify(ctx.workflow_ref);
    const connected=g=>g.links.some(link=>link.target===ctx.node.node_id&&link.input===0);
    need(owned(graph),'complete owned graph is required for an absent table input');
    if(!connected(graph)){
     const linked=await linkConnection(ctx);
     const after=linked?await options.operation.nodeTargetAdapter.observe({document_id:ctx.document_id,workflow_ref:ctx.workflow_ref},ctx.deadline,ctx.signal):graph;
     need(owned(after)&&!connected(after),'table input changed during service linking');
     return {verified:true,cleanup_complete:true,effect_possible:linked?.effect_possible===true,not_applicable:true,mappings:[],native_table_input_absent:true};
    }
   }
   return drivers.mapPorts(mappings,ctx);
  },async releaseBeforeTarget({signal,deadline}){
   const child=options.operation.restQueryEncoder;
   if(!child||child.result?.status==='SUCCEEDED'||options.operation.preTargetGraph)return;
   const original=child.operation,childRequest=original.parameters;
   need(!options.operation.targetPhase&&options.operation.nodeApply?.pending?.phase==='target'
    &&original.id===restQueryEncoderRequest(request,deadline,options.now()).operation_id
    &&childRequest.document_id===request.document_id
    &&JSON.stringify(childRequest.workflow_ref)===JSON.stringify(request.workflow_ref)
    &&childRequest.target.kind==='new'&&childRequest.target.type==='programming.javascript',
    'query encoder release owner differs');
   need(!original.transportUncertain,'query encoder transport remains uncertain');
   const result=original.nodeApply?.result??(child.result?.cleanup_complete===true&&child.result.pending_phase===null?child.result:null)??await releaseNodeApply({operation:original,
    handlers:child.handlers,drivers:child.drivers,record:options.onRecord,signal,
    releaseBeforeTarget:()=>releaseNodeTarget({operation:original,adapter:original.nodeTargetAdapter,
     record:options.onRecord,readReceipt:options.readReceipt,deadline,signal,now:options.now})});
   need(result.cleanup_complete===true&&result.pending_phase===null,'query encoder release remains unresolved');
   const graph=await options.operation.nodeTargetAdapter.observe({document_id:request.document_id,
    workflow_ref:request.workflow_ref},deadline,signal);
   need(graph.complete===true&&graph.document_id===request.document_id
    &&JSON.stringify(graph.workflow_ref)===JSON.stringify(request.workflow_ref),'query encoder release graph differs');
   need(!child.releaseGraph||JSON.stringify(child.releaseGraph)===JSON.stringify(graph),
    'query encoder release graph changed before checkpoint acknowledgement');
   child.releaseGraph??=structuredClone(graph);
   const event={operation_id:options.operation.id,phase:'rest_query_encoder_released',
    child_operation_id:original.id,result,graph};
   const saved=await options.onRecord(structuredClone(event));
   need(JSON.stringify(Object.fromEntries(Object.keys(event).map(k=>[k,saved?.[k]])))===JSON.stringify(event),
    'query encoder release journal acknowledgement differs');
   options.operation.preTargetGraph=structuredClone(graph);
   options.operation.preTargetWarnings=result.node?['The incomplete URL query encoder '+JSON.stringify(result.node)
    +' remains in the graph. Its settings and execution are unverified; release did not delete or execute it.']:[];
   options.operation.cleanupConfirmed=true;
  }};
 }};
}
