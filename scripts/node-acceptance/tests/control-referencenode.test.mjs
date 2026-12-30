import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {
  auditReferenceHistory, parseExpectedOutputs, selectColdOutputReads, verifyColdReferenceGraph, verifyReferenceTable,
} from '../expected-outputs.mjs';
import {coldProcessObservation, runColdExecution} from '../cold-reader-policy.mjs';
import {alignReadSchema, buildNodeReadRequest} from '../../../packages/loginom-runtime/client/lib/node-read-contract.mjs';

const expected=JSON.parse(readFileSync(new URL(
  '../../../docs/node-development/nodes/control-referencenode/acceptance/stage1/expected.json',import.meta.url)));
const files=JSON.parse(readFileSync(new URL(
  '../../../docs/node-development/nodes/control-referencenode/fixtures/manifest.json',import.meta.url))).files;

test('Reference Node requires both phases of native evidence',()=>{
  assert.throws(()=>auditReferenceHistory([],expected,[]),/REFERENCE_PHASES_MISSING/);
});

function coldEvidence(){
  const graph={
    complete:true,document_id:'cold',workflow_ref:{workflow_id:'flow'},
    nodes:[
      {ref:owner('reference','cold'),type:'control.reference_node',label:expected.outputs[0].output_node_label,inputs:[],outputs:[0]},
      {ref:owner('import','cold'),type:'imports.text'},
      ...['primary','control'].map(role=>({ref:owner(role,'cold'),type:'transform.calculator',
        label:expected.reference_checks.sources[role].label})),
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

function history({enrichCalculator=false}={}){
  const events=[],replies=[];
  const table=expected.outputs[0];
  const savedFields=table.columns.map((field,index)=>({
    index,...field,data_kind:index===0?'Дискретный':'Непрерывный',source_name:field.name,excluded:false,
  }));
  let executedControl;
  const operation=(id,type,role,{readback,parameters={},inputs=[],resultPort,group,launch=false,existing=false}={})=>{
    const node=owner(role);
    const event=(phase,fields)=>events.push({phase,operation_id:id,...fields});
    const request={
      target:{kind:existing?'existing':'new',type,...(existing?{ref:node}:{})},
      finish:launch?'execute':'done',inputs,mappings:[],parameters,
    };
    if(enrichCalculator&&id==='control-r02'){
      Object.assign(request,buildNodeReadRequest({
        operation_id:id,source_operation_id:'control-r01',execution:'execute',
      },executedControl));
    }
    event('node_apply_prepared',{request});
    const phases=[];
    const complete=(phase,value)=>{
      const receipt={phase,receipt_id:id+':'+phase,status:'verified',value:{verified:true,cleanup_complete:true,...value}};
      event('node_phase_completed',{receipt});
      phases.push({phase,receipt_id:receipt.receipt_id,status:receipt.status});
      return id+':'+phase;
    };
    if(readback)readback={...readback,node,receipt_ids:[complete('configure',{})]};
    if(enrichCalculator&&role==='control'&&readback){
      Object.assign(readback,{scope:'observed_before_verified_finish',values_are:'observed_ui_values',
        output_mapping:{port:0,fields:savedFields}});
      readback.receipt_ids.push(complete('output_mapping',{source_identity_verified:true,native_mapping:{
        verified:true,inventory_complete:true,source_identity_verified:true,
        node_context:{...node,verified:true,output_port:{direction:'output',port:0}},target_fields:savedFields,
      }}));
    }
    if(enrichCalculator&&id==='control-r02')complete('source',{
      source_kind:'completed_local_node',source_operation_id:'control-r01',
    });
    if(readback?.kind==='text_import'){
      const destination=readback.source.source_path;
      const fixture=destination.endsWith('replace.csv')?'replace.csv':'source.csv';
      complete('source',{source:{destination,...files[fixture]}});
    }
    const result={operation_id:id,status:'SUCCEEDED',cleanup_complete:true,node,phases,
      configuration:readback?{status:'applied',readback}:{status:'not_requested'}};
    if(resultPort){
      const execution_id='warm:root:'+group;
      const process_id=group+'.'+(role==='primary'?1:2);
      if(launch){
        const internal_operation_id=id+':launch';
        event('node_step_prepared',{internal_operation_id,action:{verb:'execute_graph_node'}});
        event('node_step_completed',{internal_operation_id,outcome:{status:'SUCCEEDED',cleanup_complete:true,
          trace:[{event:'ui_gesture_applied',verb:'execute_graph_node'}]}});
      }
      const finishId=complete('finish',{execution_id,execution_started:launch});
      if(enrichCalculator&&role==='control'&&readback)readback.receipt_ids.push(finishId);
      if(role==='primary'){
        const progress_state={state:'completed',verified:true,source:'native_progress_record'};
        event('node_existing_execution_observed',{outcome:{
          verified:true,inventory_complete:true,show_completed:true,root_id:'root',
          node_context:{...node,verified:true,surface:'graph'},native_state:{active:true,running:false,locked:false},
          processes:[
            {process_id:String(group),record_id:'group-'+group,parent_id:null,
              children_loaded:true,progress_state,error:false},
            {process_id,record_id:'process-'+process_id,parent_id:String(group),progress_state,error:false,
              owner:{verified:true,node_id:role,source:'native_process_model_identity'}},
          ],
        }});
      }
      complete('execute',{status:'completed',owner_verified:true,execution_id,group_id:String(group),
        process_id,process_record_id:'process-'+process_id});
      const port={port:0,port_guid:role+'-port',execution_id,fresh:true,freshness_basis:'completed_execution_port_source',
        schema:table.columns.map((field,index)=>({index,...field})),sample_complete:true,row_count:resultPort.length,sample_rows:resultPort.length,
        precision:{numbers_verified:true,limitations:[]},sample:resultPort.map(row=>table.columns.map(c=>({
          type:c.type,precision:'exact_integer',is_null:false,value:String(row[c.name]),
        })))};
      event('node_port_output_read',{outcome:{verified:true,cleanup_complete:true,node_context:{...node,verified:true},output:structuredClone(port)}});
      result.execution={status:'completed',execution_id};
      const retained=enrichCalculator&&role==='control'
        ?readback?savedFields:request.parameters.schemas[0].schema
        :null;
      const aligned=retained&&alignReadSchema(port.schema,retained);
      const returnedPort=aligned?{...port,schema:readback
        ?aligned.map((field,index)=>({...port.schema[index],data_kind:field.data_kind}))
        :aligned}:port;
      result.output={status:'complete',execution_id,evidence_ref:complete('read',{execution_id,ports:[returnedPort]}),ports:[returnedPort]};
      if(enrichCalculator&&id==='control-r01'){
        executedControl={parameters:request,outcome:{status:'SUCCEEDED',cleanup_complete:true,output:result}};
      }
    }
    event('node_checkpoint',{result});
    replies.push({operation_id:id,line:replies.length+1});
  };
  for(const [index,name] of ['r01','r02'].entries()){
    const phase=expected.reference_checks.phases[name],group=2*index+1;
    operation('import-'+name,'imports.text','import',{existing:index>0,readback:{
      kind:'text_import',source:{source_path:'/own/attachment-prefix-'+phase.input},
      output_mapping:{fields:[{...table.columns[0],source_name:'X'}]},
    }});
    if(index===0)for(const role of ['primary','control']){
      const executeControl=enrichCalculator&&role==='control';
      operation(executeControl?'control-r01':'configure-'+role,'transform.calculator',role,{
        readback:{kind:'calculator'},inputs:[{input:0,output:0,source:owner('import')}],
        ...(executeControl?{group:group+1,launch:true,resultPort:phase.source_rows.control}:{}),
      });
    }
    operation('reference-'+name,'control.reference_node','reference',{group,launch:true,existing:index>0,
      ...(index===0?{parameters:{source_ref:owner('primary')},readback:{kind:'reference_node',mode:'local_table',
        source_ref:owner('primary'),input_port_count:0,output_mapping_editable:false}}:{}),
      resultPort:phase.reference_rows});
    operation('primary-'+name,'transform.calculator','primary',{group,existing:true,resultPort:phase.source_rows.primary});
    if(!enrichCalculator||index>0){
      operation('control-'+name,'transform.calculator','control',{group:group+1,launch:true,existing:true,resultPort:phase.source_rows.control});
    }
  }
  events.push({phase:'completed',operation_id:'save',action_key:'package.save_as',outcome:{
    status:'SUCCEEDED',cleanup_complete:true,output:{package_ref:{path:expected.package_path}},
  }});
  replies.push({operation_id:'save',line:replies.length+1,save_requested:true,save_confirmed:true});
  return structuredClone({events,replies});
}

test('both phases accept complete native reads of reference, primary and control',()=>{
  const {events,replies}=history();
  const proof=auditReferenceHistory(events,expected,replies,files);
  assert.equal(proof.status,'PASS');
  assert.deepEqual(Object.keys(proof.phases),['r01','r02']);
  assert.equal(proof.phases.r02.reads.reference.execution_id,proof.phases.r02.reads.primary.execution_id);
});

test('warm audit accepts calculator data_kind added by alignReadSchema on Execute and saved-schema reread',()=>{
  const {events,replies}=history({enrichCalculator:true});
  const proof=auditReferenceHistory(events,expected,replies,files);
  assert.equal(proof.status,'PASS');
  assert.equal(proof.phases.r01.reads.control.operation_id,'control-r01');
  assert.equal(proof.phases.r02.reads.control.operation_id,'control-r02');
});

for(const [fault,substitute] of Object.entries({
  'source operation':({request,source})=>{
    request.parameters.source_operation_id=source.source_operation_id='primary-r01';
  },
  'source receipt':({source})=>{source.source_operation_id='primary-r01';},
  'retained schema':({request,read})=>{
    request.parameters.schemas[0].schema[0].data_kind='Непрерывный';
    read.value.ports[0].schema[0].data_kind='Непрерывный';
  },
  'read receipt ID':({read})=>{read.receipt_id='control-r01:read';},
  'unproved data_kind':({read})=>{read.value.ports[0].schema[0].data_kind='Непрерывный';},
  'port GUID':({read})=>{read.value.ports[0].port_guid='primary-port';},
  'cell value':({read})=>{read.value.ports[0].sample[0][1].value='12';},
  'saved field identity':({request})=>{request.parameters.schemas[0].schema[0].label='Different X';},
})){
  test('warm audit refuses substituted '+fault+' on an enriched read',()=>{
    const {events,replies}=history({enrichCalculator:true});
    const current=events.filter(e=>e.operation_id==='control-r02');
    const receipt=phase=>current.find(e=>e.receipt?.phase===phase).receipt;
    substitute({request:current[0].request,source:receipt('source').value,read:receipt('read')});
    assert.throws(()=>auditReferenceHistory(events,expected,replies,files),/REFERENCE_(READ|PHASE)_RECEIPT/);
  });
}

test('warm audit refuses data_kind without the calculator mapping receipt that attests it',()=>{
  const {events,replies}=history({enrichCalculator:true});
  const mapped=events.findIndex(e=>e.operation_id==='control-r01'&&e.receipt?.phase==='output_mapping');
  events.splice(mapped,1);
  assert.throws(()=>auditReferenceHistory(events,expected,replies,files),/REFERENCE_PHASE_RECEIPT/);
});

test('a second Execute gesture cannot hide behind one completed reference phase',()=>{
  const {events,replies}=history();
  const stepIndex=events.findIndex(e=>e.operation_id==='reference-r02'&&e.phase==='node_step_prepared');
  const repeated=structuredClone(events.slice(stepIndex,stepIndex+2));
  for(const entry of repeated)entry.internal_operation_id+='-repeat';
  events.splice(stepIndex+2,0,...repeated);
  assert.throws(()=>auditReferenceHistory(events,expected,replies,files),/REFERENCE_LAUNCH_COUNT/);
});

test('a process in the right group belonging to another node cannot prove primary execution',()=>{
  const {events,replies}=history();
  const evidence=events.find(e=>e.phase==='node_existing_execution_observed'&&e.operation_id==='primary-r02');
  evidence.outcome.processes[1].owner.node_id='control';
  assert.throws(()=>auditReferenceHistory(events,expected,replies,files),/REFERENCE_SOURCE_PROCESS/);
});

test('the replacement filename cannot stand in for the frozen input bytes',()=>{
  const {events,replies}=history();
  const replacement=events.find(e=>e.operation_id==='import-r02'&&e.receipt?.phase==='source');
  replacement.receipt.value.source.sha256=files['source.csv'].sha256;
  assert.throws(()=>auditReferenceHistory(events,expected,replies,files),/REFERENCE_IMPORT_SOURCE/);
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
const readLoopStart=coldSource.indexOf('  const actual=[],ownedExecutions=[];');
const readLoopEnd=coldSource.indexOf('  let conditionBranchActivity',readLoopStart);
assert.ok(readLoopStart>0&&readLoopEnd>readLoopStart);
const runCold=new Function('fixture',`return (async()=>{
  const {reference,reads,expected,expectedOutputs,channelFor,createNodeProcedure,createNodeExecutionProcedure,
    coldProcessObservation,runColdExecution,verifyReferenceTable,state,load,record}=fixture;
  const referenceChecks=expected.reference_checks,sampling=null,staticSources=null,prepared={},origin='https://example.test';
  const execute=()=>{throw Error('Unexpected browser call');};
  ${coldSource.slice(readLoopStart,readLoopEnd)}
  }
  return {actual,audit:state.referenceAudit};
})()`);

function coldRunFixture({stale=false}={}){
  const {graph,native}=coldEvidence(),{events}=history();
  const nodes=verifyColdReferenceGraph(graph,native,expected);
  const reference={nodes,portGuids:Object.fromEntries(['reference','primary','control'].map(role=>[role,role+'-port']))};
  const {outputs:expectedOutputs}=parseExpectedOutputs(expected);
  const launches=[],reads=[];
  const event=(role,phase)=>events.find(e=>e.operation_id===role+'-r02'&&e.phase===phase);
  const processes=event('primary','node_existing_execution_observed').outcome;
  processes.node_context.document_id='cold';
  const state={referenceAudit:{reads:{}}};
  const channelFor=node=>({
    readExistingProcesses:async()=>processes,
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
    expected,expectedOutputs,reference,state,channelFor,coldProcessObservation,runColdExecution,verifyReferenceTable,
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
    load:()=>import('../../../packages/loginom-runtime/client/lib/node-execution-evidence.mjs'),
    record:async()=>{},
  });
  return {run,launches,reads,processes};
}

test('cold executes only the saved reference and reads its primary from that same execution',async()=>{
  const {run,launches,reads}=coldRunFixture();
  const result=await run();
  assert.deepEqual(launches,['reference']);
  assert.deepEqual(reads,['reference','primary']);
  assert.deepEqual(Object.keys(result.audit.reads),['reference','primary']);
  assert.equal(result.audit.reads.primary.execution.execution_id,result.actual[0].execution.execution_id);
});

test('cold refuses proof missing a native owner or belonging to the other calculator without a retry',async()=>{
  for(const owner of [undefined,{verified:true,node_id:'control',source:'native_process_model_identity'}]){
    const {run,launches,reads,processes}=coldRunFixture();
    processes.processes[1].owner=owner;
    await assert.rejects(run,/No native execution record belongs to this node/);
    assert.deepEqual(launches,['reference']);
    assert.deepEqual(reads,['reference']);
  }
});

test('cold refuses the old CSV values even after executing the correct reference',async()=>{
  const {run,launches}=coldRunFixture({stale:true});
  await assert.rejects(run,/REFERENCE_PORT_CONTENT/);
  assert.deepEqual(launches,['reference']);
});
