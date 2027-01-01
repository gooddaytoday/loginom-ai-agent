import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {
  auditReferenceHistory, parseExpectedOutputs, selectColdOutputReads, verifyColdReferenceGraph, verifyReferenceTable,
} from '../expected-outputs.mjs';
import {coldProcessObservation, runColdExecution} from '../cold-reader-policy.mjs';
import {alignReadSchema, NODE_READ_MODE} from '../../../packages/loginom-runtime/client/lib/node-read-contract.mjs';
import {calculatorConfigurationReadback} from '../../../packages/loginom-runtime/client/lib/calculator-readback.mjs';

const expected=JSON.parse(readFileSync(new URL(
  '../../../docs/node-development/nodes/control-referencenode/acceptance/stage1/expected.json',import.meta.url)));
const files=JSON.parse(readFileSync(new URL(
  '../../../docs/node-development/nodes/control-referencenode/fixtures/manifest.json',import.meta.url))).files;

test('Reference Node requires both phases of native evidence',()=>{
  assert.throws(()=>auditReferenceHistory([],expected,[]),/REFERENCE_PHASES_MISSING/);
});

function coldEvidence(document_id='cold'){
  const graph={
    complete:true,document_id,workflow_ref:{workflow_id:'flow'},
    nodes:[
      {ref:owner('reference',document_id),type:'control.reference_node',label:expected.outputs[0].output_node_label,inputs:[],outputs:[0]},
      {ref:owner('import',document_id),type:'imports.text',inputs:[],outputs:[0]},
      ...['primary','control'].map(role=>({ref:owner(role,document_id),type:'transform.calculator',
        label:expected.reference_checks.sources[role].label,inputs:[0],outputs:[0]})),
    ],
    links:['primary','control'].map(target=>({source:'import',target,output:0,input:0})),
    foreign_links:[],
  };
  const native={source_node_id:'primary',output_port_guid:'reference-port',root_scenario:true,incoming_link_count:0,
    comments:Object.fromEntries(Object.entries(expected.reference_checks.sources).map(([role,source])=>[role,source.comment]))};
  return {graph,native};
}

test('cold graph rejects a reference to the other same-label calculator',()=>{
  const {graph,native}=coldEvidence();
  assert.equal(verifyColdReferenceGraph(graph,native,expected).primary.ref.node_id,'primary');
  native.source_node_id='control';
  assert.throws(()=>verifyColdReferenceGraph(graph,native,expected),/COLD_REFERENCE_SOURCE_IDENTITY/);
});

test('cold graph refuses changed comments even when the saved native target is correct',()=>{
  const {graph,native}=coldEvidence();
  [native.comments.primary,native.comments.control]=[native.comments.control,native.comments.primary];
  assert.throws(()=>verifyColdReferenceGraph(graph,native,expected),/COLD_REFERENCE_SOURCE_IDENTITY/);
});

test('the saved reference must have no input or incoming edge and one table output',()=>{
  const {graph,native}=coldEvidence();
  graph.links.push({source:'primary',target:'reference',input:0,output:0});
  assert.throws(()=>verifyColdReferenceGraph(graph,native,expected),/COLD_REFERENCE_PORTS_OR_INCOMING_LINK/);
  graph.links.pop();
  graph.nodes[0].output_kinds=['tree'];
  assert.throws(()=>verifyColdReferenceGraph(graph,native,expected),/COLD_REFERENCE_PORTS_OR_INCOMING_LINK/);
});

function owner(node_id,document_id='warm'){
  return {document_id,workflow_id:'flow',node_id};
}

function history({enrich=false,savedSchema=false,summary=false,swappedPhase,noteRead=false}={}){
  const events=[],replies=[];
  const table=expected.outputs[0];
  const schema=table.columns.map((field,index)=>({index,...field}));
  const savedFields=schema.map((field,index)=>({
    ...field,record_id:'field-'+index,data_kind:index===0?'Дискретный':'Непрерывный',
  }));
  const setComments=(stage,swapped=false)=>{
    const observed=[];
    for(const [role,other] of [['primary','control'],['control','primary']]){
      const {document_id,workflow_id,node_id}=owner(role);
      const operation_id='comment-'+stage+'-'+role,action_key='scenario.notes';
      const parameters={document_id,workflow_id,action:'comment_set',node_id};
      const text=expected.reference_checks.sources[swapped?other:role].comment;
      const comment={node_id,text_length:text.length,text_truncated:false};
      const delivered={...comment,text_sha256:createHash('sha256').update(text).digest('hex')};
      observed.push({comment,delivered});
      if(noteRead)continue;
      const output={document_id,workflow_id,action:'comment_set',package_saved:false,comment};
      events.push({operation_id,action_key,phase:'studio_op_admitted',parameters});
      events.push({operation_id,action_key,phase:'studio_op_completed',parameters,
        outcome:{operation_id,action_key,status:'SUCCEEDED',cleanup_complete:true,effect_possible:true,output}});
      replies.push({operation_id,line:replies.length+1,notes:{...output,
        comment:delivered}});
    }
    if(noteRead){
      const {document_id,workflow_id}=owner('reference');
      const operation_id='notes-'+stage,action_key='scenario.notes';
      const parameters={document_id,workflow_id,action:'read'};
      const output={document_id,workflow_id,action:'read',package_saved:false,comments:observed.map(row=>row.comment)};
      events.push({operation_id,action_key,phase:'studio_op_admitted',parameters});
      events.push({operation_id,action_key,phase:'studio_op_completed',parameters,
        outcome:{operation_id,action_key,status:'SUCCEEDED',cleanup_complete:true,effect_possible:false,output}});
      replies.push({operation_id,line:replies.length+1,notes:{...output,comments:observed.map(row=>row.delivered)}});
    }
  };
  let retainedReferenceSchema;
  const operation=(id,type,role,{readback,parameters={},inputs=[],rows,group,existing=false,sourceId}={})=>{
    const node=owner(role),context={...node,verified:true};
    const refSource={source_node:owner('primary'),source_port_guid:'primary-port',
      reference_port_guid:'reference-port',input_port_count:0};
    const event=(phase,fields)=>events.push({phase,operation_id:id,...fields});
    const request={
      target:{kind:existing?'existing':'new',type,...(existing?{ref:node}:{})},
      finish:group?'execute':'done',inputs,mappings:[],parameters,
    };
    if(type==='control.reference_node')request.mode='local_table';
    if(savedSchema&&id==='reference-r02'){
      request.mode=NODE_READ_MODE;
      request.parameters={source_operation_id:'reference-r01',execution_policy:'execute',
        schemas:[{port:0,schema:structuredClone(retainedReferenceSchema)}]};
    }
    if(group)request.read={ports:[0],sample_rows:summary&&!sourceId?0:rows.length};
    if(sourceId){
      const source=events.find(e=>e.operation_id===sourceId&&e.phase==='node_checkpoint').result;
      request.finish='done';
      request.mode=NODE_READ_MODE;
      request.parameters={source_operation_id:sourceId,execution_policy:'existing',
        schemas:source.output.ports.map(({port,schema})=>({port,schema:structuredClone(schema)}))};
    }
    event('node_apply_prepared',{request});
    const phases=[];
    const complete=(phase,value)=>{
      const receipt={phase,receipt_id:id+':'+phase,status:'verified',value:{verified:true,cleanup_complete:true,...value}};
      event('node_phase_completed',{receipt});
      phases.push(receipt);
      return receipt.receipt_id;
    };
    if(readback?.kind==='text_import'){
      const destination=readback.source.source_path;
      const fixture=destination.endsWith('replace.csv')?'replace.csv':'source.csv';
      complete('source',{source:{destination,...files[fixture]}});
    }
    if(request.mode===NODE_READ_MODE)complete('source',{
      source_kind:'completed_local_node',source_operation_id:request.parameters.source_operation_id,
    });
    const graph=coldEvidence('warm').graph;
    if(id==='reference-r01')graph.nodes[0].outputs=[];
    const target=graph.nodes.find(n=>n.ref.node_id===role);
    event('node_target_checkpoint',{internal_provenance:'node_target_v1',
      target_state:{completed:true,targetId:role,final_graph:graph,result:{node:target}}});
    complete('target',{node,target:{node:target}});
    if(type==='transform.calculator'){
      const mapping=(direction,fields)=>({
        verified:true,inventory_complete:true,source_identity_verified:true,autosync:false,
        node_context:{...context,[direction+'_port']:{direction,port:0}},
        source_fields:fields,target_fields:fields.map(source=>({...source,source,excluded:false})),
      });
      complete('input_mapping',{native_mapping:mapping('input',savedFields.slice(0,1)),
        source_identity_verified:true,finish:{settings_applied:true,node_context:context}});
      complete('configure',{configuration:{verified:true,inventory_complete:true,mode:'expression',node_context:context,
        expressions:[{...schema[1],index:0,formula:role==='primary'?'X + 10':'X + 21',description:'',
          replace:false,intermediate:false,cached:false}],input_fields:schema.slice(0,1)},
        syntax_validation:{status:'accepted_by_loginom_next',node_context:context}});
      const done={mode:'done',settings_applied:true,node_context:context,execution_started:false,execution_id:null};
      complete('node_finish',done);
      complete('output_mapping',{native_mapping:mapping('output',savedFields),source_identity_verified:true});
      complete('finish',done);
      readback=calculatorConfigurationReadback({node,phases,operation_id:id});
    }else if(readback?.kind==='control_reference_node'){
      const {source_node,source_port_guid}=refSource;
      const configure=complete('configure',{configuration:{source_node,source_port_guid}});
      const done=complete('node_finish',{mode:'done',settings_applied:true,execution_started:false,execution_id:null});
      const mapping=complete('output_mapping',{not_applicable:true,reference:refSource});
      readback={...readback,...refSource,node,receipt_ids:[configure,done,mapping]};
    }else if(readback)readback={...readback,node,receipt_ids:[complete('configure',{})]};
    const result={operation_id:id,status:'SUCCEEDED',cleanup_complete:true,node,execution:{status:'not_requested',execution_id:null},
      configuration:readback?{status:'applied',readback}:{status:'not_requested'}};
    if(group){
      const execution_id='warm:root:'+group,process_id=group+'.2';
      const internal_operation_id=id+':launch';
      if(!sourceId){
        event('node_step_prepared',{internal_operation_id,action:{verb:'execute_graph_node'}});
        event('node_step_completed',{internal_operation_id,outcome:{operation_id:internal_operation_id,status:'SUCCEEDED',cleanup_complete:true,
          trace:[{event:'ui_gesture_applied',verb:'execute_graph_node'}]}});
      }
      const finish=complete('finish',{mode:request.finish,execution_id,execution_started:!sourceId,
        settings_applied:readback?.kind==='control_reference_node'});
      if(readback?.kind==='control_reference_node')readback.receipt_ids.push(finish);
      complete('execute',{status:'completed',owner_verified:true,execution_id,group_id:String(group),
        process_id,process_record_id:'process-'+process_id});
      const sample=rows.slice(0,request.read.sample_rows);
      const port={port:0,port_guid:'reference-port',execution_id,fresh:true,freshness_basis:'completed_execution_port_source',
        schema,sample_complete:sample.length===rows.length,row_count:rows.length,sample_rows:sample.length,
        precision:{numbers_verified:true,limitations:[]},sample:sample.map(row=>table.columns.map(c=>({
          type:c.type,precision:'exact_integer',is_null:false,value:String(row[c.name]),
        })))};
      event('node_port_output_read',{outcome:{verified:true,cleanup_complete:true,node_context:context,output:structuredClone(port)}});
      result.execution={status:'completed',execution_id};
      const retained=savedFields.map(({index,name,label,type,data_kind})=>({index,name,label,type,data_kind}));
      const saved=request.parameters.schemas?.[0].schema??retained;
      const returnedPort=enrich?{...port,schema:alignReadSchema(port.schema,saved)}:port;
      if(id==='reference-r01')retainedReferenceSchema=returnedPort.schema;
      const status=port.sample_complete?'complete':'partial';
      const output={status,execution_id,ports:[returnedPort],
        reference_source:{...refSource,source_became_active:!sourceId}};
      result.output={...output,evidence_ref:complete('read',output)};
    }
    result.phases=phases.map(({phase,receipt_id,status})=>({phase,receipt_id,status}));
    event('node_checkpoint',{result});
    replies.push({operation_id:id,line:replies.length+1});
  };
  for(const [index,name] of ['r01','r02'].entries()){
    const phase=expected.reference_checks.phases[name];
    operation('import-'+name,'imports.text','import',{existing:index>0,readback:{
      kind:'text_import',source:{source_path:'/own/attachment-prefix-'+phase.input},
      output_mapping:{fields:[{...table.columns[0],source_name:'X'}]},
    }});
    if(index===0)for(const role of ['primary','control']){
      operation('configure-'+role,'transform.calculator',role,{inputs:[{input:0,output:0,source:owner('import')}]});
    }
    if(index===0||swappedPhase===name)setComments(name,swappedPhase===name);
    operation('reference-'+name,'control.reference_node','reference',{group:index+1,existing:index>0,
      ...(index===0?{parameters:{source_node:owner('primary')},readback:{kind:'control_reference_node',mode:'local_table',
        scope:'observed_before_verified_finish',values_are:'observed_ui_values'}}:{}),
      rows:phase.reference_rows});
    if(summary)operation('read-'+name,'control.reference_node','reference',{
      group:index+1,existing:true,sourceId:'reference-'+name,rows:phase.reference_rows,
    });
    if(swappedPhase===name)setComments('restore-'+name);
  }
  events.push({phase:'completed',operation_id:'save',action_key:'package.save_as',outcome:{
    status:'SUCCEEDED',cleanup_complete:true,output:{package_ref:{path:expected.package_path}},
  }});
  replies.push({operation_id:'save',line:replies.length+1,save_requested:true,save_confirmed:true});
  return structuredClone({events,replies});
}

test('both phases accept native evidence including the unchanged local_table Execute after replacing the CSV',()=>{
  const {events,replies}=history();
  const proof=auditReferenceHistory(events,expected,replies,files);
  assert.equal(proof.status,'PASS');
  assert.deepEqual(Object.keys(proof.phases),['r01','r02']);
  assert.deepEqual(Object.keys(proof.phases.r02.reads),['reference']);
});

test('each Execute summary can be followed by a full native read of the same execution',()=>{
  const {events,replies}=history({summary:true,enrich:true});
  const proof=auditReferenceHistory(events,expected,replies,files);
  assert.equal(proof.status,'PASS');
  for(const name of ['r01','r02'])assert.equal(proof.phases[name].reads.reference.operation_id,'read-'+name);
});

test('a summary without a full read in its phase does not count',()=>{
  const {events,replies}=history({summary:true});
  const read=events.filter(e=>e.operation_id==='read-r01');
  const rest=events.filter(e=>e.operation_id!=='read-r01');
  for(const journal of [rest,[...rest.slice(0,-1),...read,rest.at(-1)]]){
    assert.throws(()=>auditReferenceHistory(journal,expected,replies,files),/REFERENCE_PHASE_READ_MISSING:r01/);
  }
});

for(const [fault,detail,substitute] of [
  ['execution','PORT_EXECUTION',({execute})=>{execute.process_record_id='other-process';}],
  ['source operation','READ_RECEIPT',({request,source})=>{
    request.parameters.source_operation_id=source.source_operation_id='reference-r01';
  }],
  ['port identity','PORT_CONTENT',({ports})=>{for(const port of ports)port.port_guid='foreign-port';}],
  ['native schema','PORT_CONTENT',({ports})=>{
    for(const port of ports)port.schema=port.schema.map((field,index)=>index===0?{...field,data_kind:'Непрерывный'}:field);
  }],
  ['port receipt','PHASE_RECEIPT',({read})=>{read.receipt_id='reference-r01:read';}],
]){
  test('a full read after a summary refuses substituted '+fault,()=>{
    const {events,replies}=history({summary:true});
    const entries=events.filter(e=>e.operation_id==='read-r02');
    const phase=name=>entries.find(e=>e.receipt?.phase===name).receipt;
    const read=phase('read');
    const result=entries.find(e=>e.phase==='node_checkpoint').result;
    const native=entries.find(e=>e.phase==='node_port_output_read').outcome.output;
    substitute({read,request:entries[0].request,execute:phase('execute').value,source:phase('source').value,
      ports:[native,read.value.ports[0],result.output.ports[0]]});
    assert.throws(()=>auditReferenceHistory(events,expected,replies,files),new RegExp('REFERENCE_'+detail));
  });
}

test('warm audit refuses swapped calculator comments restored before Save in either phase',()=>{
  for(const name of ['r01','r02']){
    const {events,replies}=history({swappedPhase:name});
    assert.throws(()=>auditReferenceHistory(events,expected,replies,files),
      new RegExp('REFERENCE_CALCULATOR_COMMENT:'+name+':primary'));
  }
});

test('a saved comment or a delivered comment without its own native receipt cannot prove a phase',()=>{
  const {events,replies}=history();
  const id='comment-r01-control';
  for(const [journal,delivered] of [
    [events,replies.filter(r=>r.operation_id!==id)],
    [events.filter(e=>e.operation_id!==id||e.phase!=='studio_op_completed'),replies],
  ]){
    assert.throws(()=>auditReferenceHistory(journal,expected,delivered,files),/REFERENCE_CALCULATOR_COMMENT_MISSING:r01:control/);
  }
});

test('a native scenario notes read can establish both calculator comments',()=>{
  const {events,replies}=history({noteRead:true});
  assert.equal(auditReferenceHistory(events,expected,replies,files).status,'PASS');
});

test('a later unconfirmed comment change invalidates earlier native evidence',()=>{
  const {events,replies}=history();
  const admitted=events.find(e=>e.operation_id==='comment-r01-control'&&e.phase==='studio_op_admitted');
  const r02=events.findIndex(e=>e.operation_id==='reference-r02'&&e.phase==='node_apply_prepared');
  events.splice(r02,0,{...admitted,operation_id:'comment-unconfirmed'});
  assert.throws(()=>auditReferenceHistory(events,expected,replies,files),/REFERENCE_CALCULATOR_COMMENT_MISSING:r02:control/);
});

test('warm audit refuses matching reference data with the wrong native calculator formula',()=>{
  const {events,replies}=history();
  const configure=events.find(e=>e.operation_id==='configure-primary'&&e.receipt?.phase==='configure');
  const checkpoint=events.find(e=>e.operation_id==='configure-primary'&&e.phase==='node_checkpoint');
  configure.receipt.value.configuration.expressions[0].formula='X + 21';
  checkpoint.result.configuration.readback.expressions[0].formula='X + 21';
  assert.throws(()=>auditReferenceHistory(events,expected,replies,files),/REFERENCE_CALCULATOR_CONFIGURATION/);
});

test('warm audit accepts data_kind added by alignReadSchema from the verified primary mapping',()=>{
  for(const savedSchema of [false,true]){
    const {events,replies}=history({enrich:true,savedSchema});
    assert.equal(auditReferenceHistory(events,expected,replies,files).status,'PASS');
  }
});

for(const [fault,substitute] of Object.entries({
  'source operation':({request,source})=>{request.parameters.source_operation_id=source.source_operation_id='configure-primary';},
  'source receipt':({source})=>{source.source_operation_id='configure-control';},
  'saved schema':({request})=>{request.parameters.schemas[0].schema[0].label='Different X';},
  'read receipt ID':({read})=>{read.receipt_id='reference-r01:read';},
  'unproved data_kind':({read})=>{read.value.ports[0].schema[0].data_kind='Непрерывный';},
  'port GUID':({read})=>{read.value.ports[0].port_guid='primary-port';},
  'cell value':({read})=>{read.value.ports[0].sample[0][1].value='23';},
})){
  test('warm audit refuses substituted '+fault+' on an enriched read',()=>{
    const {events,replies}=history({enrich:true,savedSchema:true});
    const current=events.filter(e=>e.operation_id==='reference-r02');
    const receipt=phase=>current.find(e=>e.receipt?.phase===phase).receipt;
    substitute({request:current[0].request,source:receipt('source').value,read:receipt('read')});
    assert.throws(()=>auditReferenceHistory(events,expected,replies,files),/REFERENCE_(READ|PHASE)_RECEIPT/);
  });
}

test('a second Execute gesture cannot hide behind one completed reference phase',()=>{
  const {events,replies}=history();
  const stepIndex=events.findIndex(e=>e.operation_id==='reference-r02'&&e.phase==='node_step_prepared');
  const repeated=structuredClone(events.slice(stepIndex,stepIndex+2));
  for(const entry of repeated)entry.internal_operation_id+='-repeat';
  repeated[1].outcome.operation_id=repeated[1].internal_operation_id;
  events.splice(stepIndex+2,0,...repeated);
  assert.throws(()=>auditReferenceHistory(events,expected,replies,files),/REFERENCE_LAUNCH_COUNT/);
});

function addScenarioExecution(events,phase,mode,node_id){
  const operation_id='scenario-'+phase+'-'+mode;
  const {document_id,workflow_id}=owner('reference');
  const parameters={document_id,workflow_id,mode,...(node_id?{node_id}:{})};
  const journal={operation_id,action_key:'scenario.execution',action_revision:'1',parameters,
    checkpoint:{sourceOperation:'prepare',workflowRef:{workflow_id}},deadline_at:1000};
  const records=[{...journal,phase:'studio_op_admitted'},{...journal,phase:'studio_op_completed',outcome:{
    operation_id,action_key:journal.action_key,action_revision:journal.action_revision,status:'SUCCEEDED',
    phase:'verified',effect_possible:true,cleanup_complete:true,trace:[],error:null,
    output:{...parameters,result:'completed',nodes:node_id?[{node_id,status:4,running:false}]:[]},
  }}];
  const index=events.findIndex(e=>e.operation_id==='reference-'+phase&&e.phase==='node_checkpoint');
  events.splice(index+1,0,...records);
  return records;
}

test('warm audit refuses a repeat Execute of the same reference through scenario.execution',()=>{
  for(const phase of ['r01','r02']){
    const {events,replies}=history();
    addScenarioExecution(events,phase,'activate_node','reference');
    assert.throws(()=>auditReferenceHistory(events,expected,replies,files),/REFERENCE_LAUNCH_COUNT/,phase);
  }
});

test('warm audit refuses scenario activation of a different node, branch or whole scenario',()=>{
  for(const phase of ['r01','r02']){
    for(const [mode,node] of [['activate_node','control'],['activate_from','import'],['activate_all']]){
      const {events,replies}=history();
      addScenarioExecution(events,phase,mode,node);
      assert.throws(()=>auditReferenceHistory(events,expected,replies,files),/REFERENCE_LAUNCH_COUNT/,phase+' '+mode);
    }
  }
});

test('warm audit refuses scenario activation without a confirmed no-effect receipt',()=>{
  for(const phase of ['r01','r02']){
    for(const state of ['admitted','unconfirmed','ambiguous','cleanup-incomplete','foreign-receipt']){
      const {events,replies}=history();
      const [,receipt]=addScenarioExecution(events,phase,'activate_node','primary');
      if(state==='admitted')events.splice(events.indexOf(receipt),1);
      else if(state==='unconfirmed'||state==='ambiguous'){
        if(state==='unconfirmed')receipt.phase='studio_op_unconfirmed';
        Object.assign(receipt.outcome,{status:'AMBIGUOUS',phase:'unverified',cleanup_complete:false,
          output:{},error:{code:'SCENARIO_EXECUTION_UNCONFIRMED',message:'Execution outcome uncertain'}});
      }else{
        Object.assign(receipt.outcome,{status:'NOT_APPLIED',phase:'preconditions',output:{},
          effect_possible:false,cleanup_complete:state!=='cleanup-incomplete',
          error:{code:'SCENARIO_EXECUTION_PREFLIGHT',message:'Execution preconditions not met'}});
        if(state==='foreign-receipt')receipt.outcome.operation_id='another-activation';
      }
      assert.throws(()=>auditReferenceHistory(events,expected,replies,files),/REFERENCE_LAUNCH_COUNT/,phase+' '+state);
    }
  }
});

test('warm audit permits error reads, deactivation and proved preflight refusals',()=>{
  for(const phase of ['r01','r02']){
    const {events,replies}=history();
    const [,read]=addScenarioExecution(events,phase,'read_error','primary');
    read.outcome.effect_possible=false;
    read.outcome.output.result='error_read';
    const [,deactivate]=addScenarioExecution(events,phase,'deactivate_node','control');
    deactivate.outcome.output.nodes[0].status=2;
    const [,refusal]=addScenarioExecution(events,phase,'activate_from','primary');
    Object.assign(refusal.outcome,{status:'NOT_APPLIED',phase:'preconditions',effect_possible:false,output:{},
      error:{code:'SCENARIO_EXECUTION_PREFLIGHT',message:'Execution preconditions not met'}});
    assert.equal(auditReferenceHistory(events,expected,replies,files).status,'PASS');
  }
});

test('warm audit permits an already active node when Studio verifies no dispatch',()=>{
  for(const phase of ['r01','r02']){
    const {events,replies}=history();
    const [,receipt]=addScenarioExecution(events,phase,'activate_node','reference');
    receipt.outcome.effect_possible=false;
    receipt.outcome.output.result='unchanged';
    assert.equal(auditReferenceHistory(events,expected,replies,files).status,'PASS');
  }
});

test('warm audit accepts a recovered original receipt proving the activation was refused',()=>{
  const {events,replies}=history();
  const [,receipt]=addScenarioExecution(events,'r02','activate_all');
  receipt.phase='studio_op_unconfirmed';
  Object.assign(receipt.outcome,{status:'AMBIGUOUS',phase:'unverified',cleanup_complete:false,
    output:{},error:{code:'SCENARIO_EXECUTION_UNCONFIRMED',message:'Execution outcome uncertain'}});
  events.splice(events.indexOf(receipt)+1,0,{...receipt,phase:'receipt_recovered',outcome:{
    ...receipt.outcome,status:'NOT_APPLIED',phase:'preconditions',effect_possible:false,cleanup_complete:true,
    error:{code:'SCENARIO_EXECUTION_PREFLIGHT',message:'Execution preconditions not met'},
  }});
  assert.equal(auditReferenceHistory(events,expected,replies,files).status,'PASS');
});

test('a standalone Execute under an operation without a node checkpoint is refused',()=>{
  const {events,replies}=history();
  const repeated=structuredClone(events.find(e=>e.operation_id==='reference-r02'&&e.phase==='node_step_completed').outcome);
  repeated.operation_id='extra-ui-execute';
  events.push({phase:'completed',action_key:'ui.act',operation_id:repeated.operation_id,outcome:repeated});
  assert.throws(()=>auditReferenceHistory(events,expected,replies,files),/REFERENCE_LAUNCH_COUNT/);
});

test('a standalone prepared Execute without a proved refusal is rejected',()=>{
  const {events,replies}=history();
  const operation_id='extra-ui-execute';
  events.push({phase:'prepared',action_key:'ui.act',operation_id,parameters:{action:{verb:'execute_graph_node'}}});
  assert.throws(()=>auditReferenceHistory(events,expected,replies,files),/REFERENCE_LAUNCH_COUNT/);
  events.push({phase:'completed',action_key:'ui.act',operation_id,outcome:{
    operation_id,status:'NOT_APPLIED',effect_possible:false,cleanup_complete:true,
  }});
  assert.equal(auditReferenceHistory(events,expected,replies,files).status,'PASS');
});

test('a calculator Execute is refused even under its original Done operation',()=>{
  const {events,replies}=history();
  const stepIndex=events.findIndex(e=>e.operation_id==='reference-r01'&&e.phase==='node_step_prepared');
  const launch=structuredClone(events.slice(stepIndex,stepIndex+2));
  for(const e of launch){
    e.operation_id='configure-primary';
    e.internal_operation_id='extra-calculator-execute';
  }
  launch[1].outcome.operation_id=launch[1].internal_operation_id;
  events.splice(stepIndex,0,...launch);
  assert.throws(()=>auditReferenceHistory(events,expected,replies,files),/REFERENCE_LAUNCH_COUNT/);
});

test('warm audit rejects a graph with one calculator relinked after the CSV change',()=>{
  const {events,replies}=history();
  const target=events.find(e=>e.operation_id==='reference-r02'&&e.phase==='node_target_checkpoint');
  target.target_state.final_graph.links.find(e=>e.target==='control').source='primary';
  assert.throws(()=>auditReferenceHistory(events,expected,replies,files),/REFERENCE_IMPORT_LINK/);
});

test('warm audit refuses substitutes for the native source, reference ports and inherited mapping',()=>{
  for(const [fault,update] of [
    ['source',({binding})=>{binding.source_node=owner('control');}],
    ['mapping',({mapping})=>{mapping.not_applicable=false;}],
    ['input port',({binding})=>{binding.input_port_count=1;}],
    ['source port',({mapping})=>{mapping.reference.source_port_guid='other-source-port';}],
    ['second-phase source',({read})=>{read.reference_source.source_node=owner('control');}],
  ]){
    const {events,replies}=history();
    const binding=events.find(e=>e.operation_id==='reference-r01'&&e.phase==='node_checkpoint').result.configuration.readback;
    const mapping=events.find(e=>e.operation_id==='reference-r01'&&e.receipt?.phase==='output_mapping').receipt.value;
    const read=events.find(e=>e.operation_id==='reference-r02'&&e.receipt?.phase==='read').receipt.value;
    update({binding,mapping,read});
    assert.throws(()=>auditReferenceHistory(events,expected,replies,files),/REFERENCE_SOURCE_BINDING/,fault);
  }
});

test('warm audit refuses reconfiguring the saved reference during its second Execute',()=>{
  for(const fault of ['applied configuration','configure receipt','finish applied settings']){
    const {events,replies}=history();
    const second=events.filter(e=>e.operation_id==='reference-r02');
    const checkpoint=second.find(e=>e.phase==='node_checkpoint');
    const finish=second.find(e=>e.receipt?.phase==='finish');
    if(fault==='applied configuration')checkpoint.result.configuration.status='applied';
    else if(fault==='finish applied settings')finish.receipt.value.settings_applied=true;
    else{
      const configure=events.find(e=>e.operation_id==='reference-r01'&&e.receipt?.phase==='configure');
      events.splice(events.indexOf(finish),0,{...configure,operation_id:'reference-r02',receipt:{
        ...configure.receipt,receipt_id:'reference-r02:configure',
      }});
    }
    assert.throws(()=>auditReferenceHistory(events,expected,replies,files),/REFERENCE_RECONFIGURED/,fault);
  }
});

test('warm audit refuses a later reference configuration with an uncertain effect',()=>{
  const {events,replies}=history();
  const operation_id='reconfigure-reference',node=owner('reference');
  const request=structuredClone(events.find(e=>e.operation_id==='reference-r02'&&e.phase==='node_apply_prepared').request);
  request.finish='done';
  request.parameters={source_node:owner('control')};
  events.splice(events.length-1,0,
    {operation_id,phase:'node_apply_prepared',request},
    {operation_id,phase:'node_phase_prepared',receipt:{
      phase:'configure',receipt_id:operation_id+':configure',before_node:node,effect_possible:true,deadline:1000,
    }});
  assert.throws(()=>auditReferenceHistory(events,expected,replies,files),/REFERENCE_RECONFIGURED/);
});

test('the replacement filename cannot stand in for the frozen input bytes',()=>{
  for(const [phase,wrong] of [['r01','replace.csv'],['r02','source.csv']]){
    const {events,replies}=history();
    const receipt=events.find(e=>e.operation_id==='import-'+phase&&e.receipt?.phase==='source');
    receipt.receipt.value.source.sha256=files[wrong].sha256;
    assert.throws(()=>auditReferenceHistory(events,expected,replies,files),/REFERENCE_IMPORT_SOURCE/);
  }
});

test('warm audit refuses changing the import node when switching CSV',()=>{
  const {events,replies}=history();
  const checkpoint=events.find(e=>e.operation_id==='import-r02'&&e.phase==='node_checkpoint');
  checkpoint.result.node=owner('new-import');
  assert.throws(()=>auditReferenceHistory(events,expected,replies,files),/REFERENCE_PHASE_ORDER_OR_IDENTITY/);
});

test('both phases reject complete native data from the control formula',()=>{
  for(const name of ['r01','r02']){
    const {events,replies}=history();
    const current=events.filter(e=>e.operation_id==='reference-'+name);
    const observed=current.find(e=>e.phase==='node_port_output_read').outcome.output;
    const read=current.find(e=>e.receipt?.phase==='read').receipt.value.ports[0];
    for(const port of [observed,read]){
      port.sample[0][1].value=String(expected.reference_checks.phases[name].source_rows.control[0].Result);
    }
    assert.throws(()=>auditReferenceHistory(events,expected,replies,files),/REFERENCE_PORT_CONTENT/);
  }
});

test('a checkpoint cannot replace the actual second-phase native port read',()=>{
  const {events,replies}=history();
  const withoutRead=events.filter(e=>!(e.operation_id==='reference-r02'&&e.phase==='node_port_output_read'));
  assert.throws(()=>auditReferenceHistory(withoutRead,expected,replies,files),/REFERENCE_READ_RECEIPT/);
});

test('matching table values do not admit a port read from a different workflow',()=>{
  const {events,replies}=history();
  const read=events.find(e=>e.operation_id==='reference-r02'&&e.phase==='node_port_output_read');
  read.outcome.node_context.workflow_id='other-flow';
  assert.throws(()=>auditReferenceHistory(events,expected,replies,files),/REFERENCE_PORT_OWNER/);
});


// Run the cold entry point's read loop with only the browser channel and driver replaced.
const coldSource=readFileSync(new URL('../cold-check.mjs',import.meta.url),'utf8');
const savedReferenceStart=coldSource.indexOf('async function observeSavedReference(');
const savedReferenceEnd=coldSource.indexOf('const args = parseArgs(',savedReferenceStart);
assert.ok(savedReferenceStart>0&&savedReferenceEnd>savedReferenceStart);
const observeSavedReference=new Function('verifyColdReferenceGraph',
  'return '+coldSource.slice(savedReferenceStart,savedReferenceEnd))(verifyColdReferenceGraph);
const readLoopStart=coldSource.indexOf('  const actual=[],ownedExecutions=[];');
const readLoopEnd=coldSource.indexOf('  let conditionBranchActivity',readLoopStart);
assert.ok(readLoopStart>0&&readLoopEnd>readLoopStart);
const runCold=new Function('fixture',`return (async()=>{
  const {reference,reads,expected,expectedOutputs,createNodeProcedure,createNodeExecutionProcedure,
    coldProcessObservation,runColdExecution,verifyReferenceTable,state,record}=fixture;
  const sampling=null,staticSources=null,execNodeAudit=null,prepared={},origin='https://example.test';
  const execute=()=>{throw Error('Unexpected browser call');};
  ${coldSource.slice(readLoopStart,readLoopEnd)}
  }
  return {actual,audit:state.referenceAudit};
})()`);

function coldRunFixture({stale=false}={}){
  const {graph,native}=coldEvidence(),{events,replies}=history();
  const reference_audit=auditReferenceHistory(events,expected,replies,files);
  const coldExpected={...expected,reference_audit};
  const nodes=verifyColdReferenceGraph(graph,native,coldExpected);
  const reference={nodes,portGuid:native.output_port_guid};
  const {outputs:expectedOutputs}=parseExpectedOutputs(expected);
  const launches=[],reads=[];
  const event=(role,phase)=>events.find(e=>e.operation_id===role+'-r02'&&e.phase===phase);
  const state={referenceAudit:{reads:{}}};
  const channelFor=node=>({
    readOutputPort:async()=>{
      reads.push(node.node_id);
      const outcome=structuredClone(event(node.node_id,'node_port_output_read').outcome);
      outcome.node_context.document_id=node.document_id;
      outcome.output.execution_id=outcome.output.execution_id.replace('warm:','cold:');
      if(stale&&node.node_id==='reference'){
        outcome.output.sample=structuredClone(events.find(e=>e.operation_id==='reference-r01'
          &&e.phase==='node_port_output_read').outcome.output.sample);
      }
      return outcome;
    },
  });
  const run=()=>runCold({
    expected:coldExpected,expectedOutputs,reference,state,coldProcessObservation,runColdExecution,verifyReferenceTable,
    reads:selectColdOutputReads(graph,expectedOutputs),
    createNodeProcedure:({preparedNodeContext})=>channelFor(preparedNodeContext.node),
    createNodeExecutionProcedure:(_,node)=>({
      prepare:async()=>{},
      launchGraph:async()=>launches.push(node.node_id),
      identify:async()=>{},
      waitCompleted:async()=>{
        const receipt=events.find(e=>e.operation_id===node.node_id+'-r02'&&e.receipt?.phase==='execute').receipt.value;
        return {...receipt,execution_id:receipt.execution_id.replace('warm:','cold:')};
      },
    }),
    record:async()=>{},
  });
  return {run,launches,reads};
}

test('cold executes and reads only the saved reference',async()=>{
  const {run,launches,reads}=coldRunFixture();
  const result=await run();
  assert.deepEqual(launches,['reference']);
  assert.deepEqual(reads,['reference']);
  assert.deepEqual(Object.keys(result.audit.reads),['reference']);
  assert.equal(result.audit.reads.reference.execution.execution_id,result.actual[0].execution.execution_id);
});

test('cold refuses the old CSV values even after executing the correct reference',async()=>{
  const {run,launches}=coldRunFixture({stale:true});
  await assert.rejects(run,/REFERENCE_PORT_CONTENT/);
  assert.deepEqual(launches,['reference']);
});

test('cold refuses the old saved import path before running the reference',async()=>{
  const {graph,native}=coldEvidence(),{events,replies}=history();
  const reference_audit=auditReferenceHistory(events,expected,replies,files);
  const workflow_ref={...graph.workflow_ref,tab_tid:'scenario',prefix:'scenario'};
  const targetCalls=[];
  let closed=false;
  const helpers={
    selectPreparedGraphNode:async()=>{},
    openPreparedWizard:async()=>{},
    closePreparedWizard:async()=>{
      closed=true;
      return {verified:true,cleanup_complete:true,settings_applied:false};
    },
    isTextImportSourceReady:()=>true,
  };
  await assert.rejects(observeSavedReference({
    graph,prepared:{document_id:graph.document_id,workflow_ref},expected:{...expected,reference_audit},
    origin:'https://example.test',execute:async()=>native,load:async()=>helpers,
    channelFor:node=>{
      targetCalls.push(node.node_id);
      return {observe:async()=>({prepared_node_context:{surface:'graph'},wizard:{import_source:{fields:{
        source_path:{value:reference_audit.phases.r01.source},
      }}}})};
    },
  }),/COLD_REFERENCE_IMPORT_SOURCE/);
  assert.deepEqual(targetCalls,['import']);
  assert.equal(closed,true);
});
