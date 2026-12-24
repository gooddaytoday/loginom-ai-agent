import {createTabularTransformNodeSupport} from './calculator-node.mjs';
import {validateRestRequestParameters,restRequestParametersSchema} from './rest-request-parameters.mjs';
import {makeRestConnectionCode} from './rest-connection.mjs';
import {makeRestRequestCode,makeRestLinkCode} from './rest-request.mjs';
import {runRestStep} from './rest-step.mjs';
import {alignReadSchema} from './node-read-contract.mjs';
import {createJavascriptCodeNodeSupport} from './javascript-code-node.mjs';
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
  ...(c.notes?{notes:c.notes}:{}),...(c.produce_error_descriptions!==undefined?{produce_error_descriptions:c.produce_error_descriptions}:{}),
  ...(c.body_field!==undefined?{body_field:c.body_field}:{}),...(c.headers!==undefined?{headers:c.headers}:{}),...(c.simulation!==undefined?{simulation:c.simulation}:{}),connection:c.connection??null,query_parameters:c.query_parameters,receipt_ids:[configured,saved].map(p=>{need(p.receipt_id===operation_id+':'+p.phase,'readback phase differs');return p.receipt_id;}),package_persistence_verified:false};
}

export function restQueryEncoderRequest(request,deadline,now=Date.now()){
 const fields=[...new Set([...request.parameters.query_parameters.map(q=>q.field),...(request.parameters.body_field?[request.parameters.body_field]:[])])];
 need(request.inputs.length===1,'raw query values require one explicit table input');
 const budget=Math.min(request.budgets.total_ms,deadline-now);
 need(budget>0,'query encoding deadline elapsed');
 const operation_id='rest-url-'+createHash('sha256').update(request.operation_id).digest('hex').slice(0,32);
 return {operation_id,
  contract_revision:request.contract_revision,document_id:request.document_id,workflow_ref:request.workflow_ref,
  // Repeated REST branches must not rename their generated nodes to one rendered label.
  target:{kind:'new',type:'programming.javascript',label:'URL query encoding '+operation_id.slice(9)},inputs:request.inputs,
  mode:'script',parameters:{schema_mode:'declared',columns:fields.map(name=>({name,label:name,type:'string',data_kind:'Дискретный',usage:'Не задано'})),
   source_text:'import {InputTable,OutputTable} from "builtIn/Data";\n'
    +'for(let row=0;row<InputTable.RowCount;row++){\n OutputTable.Append();\n for(const name of '+JSON.stringify(fields)+'){\n'
    +'  const value=InputTable.Get(row,name);\n  const integer=name!=='+JSON.stringify(request.parameters.body_field??null)+'&&Number.isSafeInteger(value);\n  if(value!=null&&typeof value!=="string"&&!integer)throw Error("REST query values require raw strings or safe integers; body values require raw string fields");\n  OutputTable.Set(name,value==null?null:name==='+JSON.stringify(request.parameters.body_field??null)+'?value:encodeURIComponent(String(value)));\n }\n}\n'},
  mappings:[],finish:'execute',read:{ports:[],sample_rows:0,require_exact_numbers:false},
  budgets:{configure_ms:budget,execute_ms:budget,total_ms:budget}};
}

async function prepareQueryEncoder(options,ctx,config){
 const request=restQueryEncoderRequest(options.operation.parameters,ctx.deadline,options.now());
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
async function readRestOutputs(channel,read,ctx){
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

// What an encoder carries: every bound column encoded, the body raw.
const encoderBindings=p=>({fields:[...new Set([...(p.query_parameters??[]).map(q=>q.field),...(p.body_field?[p.body_field]:[])])],body:p.body_field??null});
const sameBindings=(a,b)=>a.body===b.body&&a.fields.length===b.fields.length&&a.fields.every(name=>b.fields.includes(name));
// The URL encoder this runtime generated for one REST, recognized from the graph.
function generatedEncoder(graph,nodeId){
 const encoder=graph.nodes.find(n=>n.ref.node_id===nodeId);
 return encoder?.type==='programming.javascript'&&/^URL[ _]query[ _]encoding[ _][0-9a-f]{32}$/.test(encoder.label??'')
  &&graph.links.filter(e=>e.source===nodeId).length===1&&!(graph.variable_links??[]).some(e=>e.source===nodeId||e.target===nodeId)?encoder:null;
}

// LAB-1904 r5/model.stdout:65→80: "create a NEW REST" alone left the old REST,
// union, Calculator and Export as a second chain. Name the replacement steps
// with the observed refs: the old REST, its generated encoder and consumers.
export function restReplacementStep(graph,restId,input){
 const node=id=>graph.nodes.find(n=>n.ref.node_id===id);
 const generated=!!input&&!!generatedEncoder(graph,input.source);
 // The saved connection's graph reference is removed only when this REST alone uses it.
 const services=graph.rest_connection_links??[],own=services.filter(e=>e.target===restId&&e.input==='connection:0');
 const reference=own.length===1&&services.filter(e=>e.source===own[0].source).length===1&&node(own[0].source)?own[0].source:null;
 const consumers=[...new Set(graph.links.filter(e=>e.source===restId).map(e=>e.target))].map(id=>node(id)?.type+' '+id+' inputs:['
  +graph.links.filter(e=>e.source===restId&&e.target===id).sort((a,b)=>a.input-b.input).map(e=>'{output:'+e.output+',input:'+e.input+'}').join(',')+']');
 return 'This REST keeps its saved connection and its input: this change needs a replacement REST, not a second chain. next_step: '
  +'1) dock_node_apply with a NEW operation_id and a NEW integration.rest_request target with a NEW unique target.label, the requested raw inputs and query_parameters and finish:"execute". '
  +'If the URL or ordered query parameter names changed, supply a NEW unique connection name and base_url; reuse the saved connection name only when both are unchanged. '
  +'2) After it succeeds, dock_node_delete the replaced REST '+restId+(generated?' and then its generated URL encoder '+input.source:'')
  +(reference?', then its connection reference '+reference+' that no other REST uses':'')+' (NodeRef only, no label). '
  +(consumers.length?'3) Reconnect each former consumer to the new REST with dock_node_apply on the SAME existing target, the new REST as source of these inputs, parameters:{} and finish:"execute": '+consumers.join('; ')+'. '
   +'Keep the existing parsing and Export; change only what the task asks. Do not duplicate the union, Calculator or Export.':'');
}
export function createRestRequestNodeSupport(config){
 // This session's memory: what each encoder carries, which ones were made here, and a REST whose connection got its first query
 // list while the encoder for it is still missing.
 const encoders=new Map(),made=new Set(),unencoded=new Set();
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
    let existingInput=null,encoded=null;
    if(request.target.kind==='existing'&&request.inputs.length){
     const graph=await options.operation.nodeTargetAdapter.observe({document_id:request.document_id,workflow_ref:request.workflow_ref},ctx.deadline,ctx.signal);
     need(graph.complete===true&&graph.document_id===request.document_id&&JSON.stringify(graph.workflow_ref)===JSON.stringify(request.workflow_ref),'complete owned graph is required before query encoding');
     const target=graph.nodes.filter(n=>n.ref.node_id===request.target.ref.node_id);
     need(target.length===1&&target[0].type==='integration.rest_request'&&['document_id','workflow_id','node_id'].every(k=>target[0].ref[k]===request.target.ref[k]),'existing REST identity differs');
     const links=graph.links.filter(link=>link.target===request.target.ref.node_id&&link.input===0);
     need(links.length<=1,'input 0 is ambiguous');
     existingInput=links[0]??null;
     const carries=link=>link.source===request.inputs[0].source.node_id&&link.output===request.inputs[0].output;
     // Behind its own encoder the REST still reads the caller's table: keep the encoder link.
     const encoder=existingInput&&generatedEncoder(graph,existingInput.source);
     if(encoder&&graph.links.filter(link=>link.target===existingInput.source).every(carries)&&graph.links.some(link=>link.target===existingInput.source&&link.input===0))
      encoded={source:encoder.ref,output:existingInput.output,input:0};
     options.operation.restEncodedInput=!!encoded;options.operation.restKeptEncoder=encoded?.source.node_id;
     if(existingInput&&!encoded&&!carries(existingInput)){
      const error=Error('REST request: input 0 is connected to a different raw source or output; no encoder or connection was created. '+restReplacementStep(graph,request.target.ref.node_id,existingInput));
      error.nodePhaseRefusal={phase:'target',status:'NOT_APPLIED',effect_possible:false,cleanup_complete:true};
      throw error;
     }
    }
    // Loginom 7.4.2 concatenates raw query values before parsing the URL.
    // Prepare values through the existing JS lifecycle, rather than requiring
    // the model to author a codec or changing the caller's source table.
    // Preserve the already confirmed data edge on reconfiguration.
    // The step returned from the unchanged saved connection to a quiet graph: a known refusal, nothing to release.
    const unchanged=error=>{
     const operation=options.operation;
     if(operation.preTargetGraph&&!operation.restQueryEncoder&&!operation.transportUncertain)
      error.nodePhaseRefusal={phase:'target',status:'FAILED',effect_possible:true,cleanup_complete:true,settings_unchanged:true,
       verification:'rest_saved_connection_refused'};
     return error;
    };
    const connect=async()=>{
     try{return await runRestStep(options,{...ctx,document_id:request.document_id,workflow_ref:request.workflow_ref},'connection',makeRestConnectionCode,{...request.parameters,...(request.target.kind==='existing'?{existing_target:request.target.ref}:{})},config);}
     catch(error){
      // LAB-1904: an existing REST keeps its saved connection (rest-connection.mjs:148).
      // Name the same replacement steps from a read-only graph, never a bare new REST.
      const inPlace=/this REST uses the saved connection|the saved connection was left unchanged/.test(error?.message??'');
      if(request.target.kind!=='existing'||!inPlace&&!/requested connection differs from the existing REST reference|saved connection (method|URL) differs|saved query parameters differ/.test(error?.message??''))throw error;
      if(inPlace)throw unchanged(error);
      let graph=null;
      try{graph=await options.operation.nodeTargetAdapter.observe({document_id:request.document_id,workflow_ref:request.workflow_ref},ctx.deadline,ctx.signal);}catch{throw error;}
      if(graph?.complete!==true||graph.document_id!==request.document_id||JSON.stringify(graph.workflow_ref)!==JSON.stringify(request.workflow_ref))throw error;
      const input=graph.links.filter(link=>link.target===request.target.ref.node_id&&link.input===0);
      error.message=error.message+'. '+restReplacementStep(graph,request.target.ref.node_id,input.length===1?input[0]:null);
      throw unchanged(error);
     }
    };
    // #1408: the saved connection of an existing REST may refuse a new query list. Check it before the
    // generated encoder exists, so that refusal leaves the graph unchanged and release can settle.
    const encoder=async(...args)=>{
     const input=await (config.prepareRestQueryEncoder??prepareQueryEncoder)(...args);
     encoders.set(input.source.node_id,encoderBindings(request.parameters));made.add(input.source.node_id);return input;
    };
    const bindings=request.parameters.query_parameters,encode=request.inputs.length>0&&!existingInput&&bindings.length>0;
    const checked=(encode||existingInput)&&request.target.kind==='existing'?await connect():null;
    options.operation.restConnectionEdited=!!checked?.connection_edited;
    let target_inputs=encoded?[encoded]:request.inputs.length?(existingInput||!bindings.length?request.inputs:[await encoder(options,ctx,config)]):null;
    if(encoded&&(bindings.length||request.parameters.body_field)){
     // Another binding gets an encoder of its own in the same place, and the one it replaces goes away in the same step. An
     // encoder of an earlier session is known only by the saved connection: it stays while the method and the query list do.
     const known=encoders.get(encoded.source.node_id),before=checked.connection_edited?.before,names=bindings.map(q=>q.name);
     if(known?!sameBindings(known,encoderBindings(request.parameters)):before&&(before.method!==checked.connection.method||JSON.stringify(before.query_parameters)!==JSON.stringify(names))){
      // If a later step fails, the connection is already changed: the repeated request still sees that this encoder does not fit.
      encoders.set(encoded.source.node_id,{fields:[],body:null});
      const input=await encoder(options,ctx,config);
      options.operation.restQueryInput={edge:existingInput,encoder:input.source,retired:encoded.source,delete_retired:made.has(encoded.source.node_id)};
      options.operation.restEncodedInput=false;target_inputs=[input];
     }
    }else if(existingInput&&!encoded&&bindings.length&&(checked.connection_edited?.before.query_parameters.length===0||unencoded.has(request.target.ref.node_id))){
     unencoded.add(request.target.ref.node_id);
     // The first query list of a REST fed by its raw table: the encoder goes in between, in place of that one link.
     const input=await encoder(options,ctx,config);
     options.operation.restQueryInput={edge:existingInput,encoder:input.source};target_inputs=[input];
    }
    const result=checked??await connect();
    options.operation.restConnectionEdited=!!result.connection_edited;
    connection=result.connection;return {...result,...(target_inputs?{target_inputs}:{})};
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
    const result=await runRestStep(options,ctx,'configure',makeRestRequestCode,{...p,new_node:request.target.kind==='new',...(options.operation.restEncodedInput?{encoded_input:true}:{}),...(options.operation.restHeaderVariables?{header_variables:options.operation.restHeaderVariables}:{})},config).catch(error=>{
     // The kept encoder turned out to be made for other columns: the next request makes one for these.
     const kept=options.operation.restEncodedInput&&options.operation.nodeApply?.request?.inputs?.length?options.operation.restKeptEncoder:null;
     if(kept&&/each query parameter requires an existing string input field|body_field requires an observed string input field|was prepared for the saved body_field/.test(error?.message??'')){
      encoders.set(kept,{fields:[],body:null});error.message+='. next_step: repeat the same request with a NEW operation_id: the URL encoder will be made again for these fields';
     }
     throw error;
    });
    unencoded.delete(ctx.node.node_id);
    const retired=options.operation.restQueryInput?.retired,notes=[
     ...(options.operation.restConnectionEdited?['The saved connection «'+connection.name+'» was changed in place. It belongs to the module: a REST of another workflow or supernode that uses it now sends the changed request too. Tell the user.']:[]),
     ...(retired&&!options.operation.restQueryInput.deleted?['The URL encoder '+retired.node_id+' of the earlier query list is no longer linked. Delete it with dock_node_delete, unless the user edited its code.']:[])];
    return {...result,configuration:{...result.configuration,connection,...(notes.length?{notes}:{})}};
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
   if(options.operation.restConnectionEdited)options.operation.preTargetWarnings.push('The saved connection of this REST is already changed. Repeat the same request with a NEW operation_id to finish the change.');
   options.operation.cleanupConfirmed=true;
  }};
 }};
}
