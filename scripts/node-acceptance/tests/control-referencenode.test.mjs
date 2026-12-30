import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import * as outputs from '../expected-outputs.mjs';

const expected=JSON.parse(readFileSync(new URL(
  '../../../docs/node-development/nodes/control-referencenode/acceptance/stage1/expected.json',import.meta.url)));
const files=JSON.parse(readFileSync(new URL(
  '../../../docs/node-development/nodes/control-referencenode/fixtures/manifest.json',import.meta.url))).files;

test('Reference Node requires both phases of native evidence',()=>{
  assert.throws(()=>outputs.auditReferenceHistory([],expected,[]),/REFERENCE_PHASES_MISSING/);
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
  assert.equal(outputs.verifyColdReferenceGraph(graph,native,expected).primary.ref.node_id,'primary');
  native.source_node_id='control';
  assert.throws(()=>outputs.verifyColdReferenceGraph(graph,native,expected),/COLD_REFERENCE_SOURCE_IDENTITY/);
});

test('the saved reference must have no input or incoming edge and one table output',()=>{
  const {graph,native}=coldEvidence();
  graph.links.push({source:'primary',target:'reference',input:0,output:0});
  assert.throws(()=>outputs.verifyColdReferenceGraph(graph,native,expected),/COLD_REFERENCE_PORTS_OR_INCOMING_LINK/);
  graph.links.pop();
  graph.nodes[0].output_kinds=['tree'];
  assert.throws(()=>outputs.verifyColdReferenceGraph(graph,native,expected),/COLD_REFERENCE_PORTS_OR_INCOMING_LINK/);
});

function owner(node_id,document_id='warm'){
  return {document_id,workflow_id:'flow',node_id};
}

function history(){
  const events=[],replies=[];
  const table=expected.outputs[0];
  const operation=(id,type,role,{readback,parameters={},inputs=[],resultPort,group,launch=false,existing=false}={})=>{
    const node=owner(role);
    const event=(phase,fields)=>events.push({phase,operation_id:id,...fields});
    event('node_apply_prepared',{request:{
      target:{kind:existing?'existing':'new',type,...(existing?{ref:node}:{})},
      finish:launch?'execute':'done',inputs,mappings:[],parameters,
    }});
    const complete=(phase,value)=>{
      event('node_phase_completed',{receipt:{phase,receipt_id:id+':'+phase,status:'verified',
        value:{verified:true,cleanup_complete:true,...value}}});
      return id+':'+phase;
    };
    if(readback)readback={...readback,node,receipt_ids:[complete('configure',{})]};
    if(readback?.kind==='text_import'){
      const destination=readback.source.source_path;
      const fixture=destination.endsWith('replace.csv')?'replace.csv':'source.csv';
      complete('source',{source:{destination,...files[fixture]}});
    }
    const result={operation_id:id,status:'SUCCEEDED',cleanup_complete:true,node,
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
      complete('finish',{execution_id,execution_started:launch});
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
        schema:table.columns,sample_complete:true,row_count:resultPort.length,sample_rows:resultPort.length,
        precision:{numbers_verified:true,limitations:[]},sample:resultPort.map(row=>table.columns.map(c=>({
          type:c.type,precision:'exact_integer',is_null:false,value:String(row[c.name]),
        })))};
      event('node_port_output_read',{outcome:{verified:true,cleanup_complete:true,node_context:{...node,verified:true},output:port}});
      result.execution={status:'completed',execution_id};
      result.output={status:'complete',execution_id,evidence_ref:complete('read',{execution_id,ports:[port]}),ports:[port]};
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
      operation('configure-'+role,'transform.calculator',role,{
        readback:{kind:'calculator'},inputs:[{input:0,output:0,source:owner('import')}],
      });
    }
    operation('reference-'+name,'control.reference_node','reference',{group,launch:true,existing:index>0,
      ...(index===0?{parameters:{source_ref:owner('primary')},readback:{kind:'reference_node',mode:'local_table',
        source_ref:owner('primary'),input_port_count:0,output_mapping_editable:false}}:{}),
      resultPort:phase.reference_rows});
    operation('primary-'+name,'transform.calculator','primary',{group,existing:true,resultPort:phase.source_rows.primary});
    operation('control-'+name,'transform.calculator','control',{group:group+1,launch:true,existing:true,resultPort:phase.source_rows.control});
  }
  events.push({phase:'completed',operation_id:'save',action_key:'package.save_as',outcome:{
    status:'SUCCEEDED',cleanup_complete:true,output:{package_ref:{path:expected.package_path}},
  }});
  replies.push({operation_id:'save',line:replies.length+1,save_requested:true,save_confirmed:true});
  return structuredClone({events,replies});
}

test('both phases accept complete native reads of reference, primary and control',()=>{
  const {events,replies}=history();
  const proof=outputs.auditReferenceHistory(events,expected,replies,files);
  assert.equal(proof.status,'PASS');
  assert.deepEqual(Object.keys(proof.phases),['r01','r02']);
  assert.equal(proof.phases.r02.reads.reference.execution_id,proof.phases.r02.reads.primary.execution_id);
});

test('a second Execute gesture cannot hide behind one completed reference phase',()=>{
  const {events,replies}=history();
  const stepIndex=events.findIndex(e=>e.operation_id==='reference-r02'&&e.phase==='node_step_prepared');
  const repeated=structuredClone(events.slice(stepIndex,stepIndex+2));
  for(const entry of repeated)entry.internal_operation_id+='-repeat';
  events.splice(stepIndex+2,0,...repeated);
  assert.throws(()=>outputs.auditReferenceHistory(events,expected,replies,files),/REFERENCE_LAUNCH_COUNT/);
});

test('a process in the right group belonging to another node cannot prove primary execution',()=>{
  const {events,replies}=history();
  const evidence=events.find(e=>e.phase==='node_existing_execution_observed'&&e.operation_id==='primary-r02');
  evidence.outcome.processes[1].owner.node_id='control';
  assert.throws(()=>outputs.auditReferenceHistory(events,expected,replies,files),/REFERENCE_SOURCE_PROCESS/);
});

test('the replacement filename cannot stand in for the frozen input bytes',()=>{
  const {events,replies}=history();
  const replacement=events.find(e=>e.operation_id==='import-r02'&&e.receipt?.phase==='source');
  replacement.receipt.value.source.sha256=files['source.csv'].sha256;
  assert.throws(()=>outputs.auditReferenceHistory(events,expected,replies,files),/REFERENCE_IMPORT_SOURCE/);
});

test('a checkpoint cannot replace the actual second-phase native port read',()=>{
  const {events,replies}=history();
  const withoutRead=events.filter(e=>!(e.operation_id==='reference-r02'&&e.phase==='node_port_output_read'));
  assert.throws(()=>outputs.auditReferenceHistory(withoutRead,expected,replies,files),/REFERENCE_READ_RECEIPT/);
});

test('matching table values do not admit a port read from a different workflow',()=>{
  const {events,replies}=history();
  const read=events.find(e=>e.operation_id==='reference-r02'&&e.phase==='node_port_output_read');
  read.outcome.node_context.workflow_id='other-flow';
  assert.throws(()=>outputs.auditReferenceHistory(events,expected,replies,files),/REFERENCE_PORT_OWNER/);
});
