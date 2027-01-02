import test from 'node:test';
import assert from 'node:assert/strict';
import {configureDataToXml} from '../lib/data-to-xml-procedure.mjs';
import {nodeResultReply} from '../lib/node-result-reply.mjs';
import {buildNodeReadRequest} from '../lib/node-read-contract.mjs';
import {createCandidateNodeSupport} from '../lib/node-support.mjs';
import {validateNodeApplyRequest} from '../lib/node-apply.mjs';

const node={document_id:'document',workflow_id:'workflow',node_id:'00000000-0000-0000-0000-000000000001'};
const xsd={source:'00000000-0000-0000-0000-000000000002',target:node.node_id,output:'Output_Connection-0',input:'Input_Connection-0',
 source_port_guid:'00000000-0000-0000-0000-000000000003',target_port_guid:'00000000-0000-0000-0000-000000000004',
 native_link_guid:'00000000-0000-0000-0000-000000000005'};
const workflow={workflow_id:node.workflow_id,prefix:'MF;TF-1',tab_tid:'MF;cntMain;cntWorkspace;Workspace;t.br;tb-1',
 navigation_path:[{tid:'path',label:'Scenario'}]};
const fields=[{index:0,name:'XML',label:'XML',type:'string',data_kind:'Неопределенное'},
 {index:1,name:'ID',label:'ID',type:'string',data_kind:'Дискретный'}];

test('DataToXml refuses Close inspection before admission when it cannot return readback',()=>{
 const request={operation_id:'inspect',contract_revision:'1.0.0',document_id:node.document_id,workflow_ref:workflow,
  target:{kind:'existing',type:'integration.data_to_xml',ref:node},mode:'xsd',parameters:{xsd_source_node_id:xsd.source},
  inputs:[],mappings:[],finish:'close',read:{ports:[],sample_rows:0,require_exact_numbers:false},
  budgets:{configure_ms:10000,execute_ms:10000,total_ms:30000}};
 assert.throws(()=>validateNodeApplyRequest(request,createCandidateNodeSupport({}).nodeApplyHandlers),
  /DataToXml Close readback is unavailable/);
});

for(const variant of ['complete','schema drift','partial'])test('DataToXml native reread: '+variant,async()=>{
 const progress_state={verified:true,source:'native_progress_record',state:'completed'};
 const execution_id=node.document_id+':root:1';
 const node_context={...node,verified:true,surface:'graph'};
 const output={port:0,port_guid:'output',fresh:true,execution_id,freshness_basis:'completed_execution_port_source',
  schema:structuredClone(fields),sample_complete:true,sample_rows:1,row_count:1,sample:[[{type:'string',value:'<Order/>'},{type:'string',value:'A'}]]};
 if(variant==='schema drift')output.schema[1].data_kind='changed';
 if(variant==='partial'){
  output.sample_complete=false;
  output.row_count=2;
 }
 const request={document_id:node.document_id,workflow_ref:workflow,target:{kind:'existing',type:'integration.data_to_xml',ref:node},
  mode:'read_existing_output',parameters:{execution_policy:'existing',source_operation_id:'original',
   schemas:[{port:0,schema:fields}],xsd_connection_link:xsd,xsd_source_node_id:xsd.source},read:{ports:[0],sample_rows:100,require_exact_numbers:true}};
 const graph={complete:true,document_id:node.document_id,workflow_ref:workflow,foreign_links:[],xsd_connection_link:xsd};
 const operation={id:'readback',parameters:request,action:{action_key:'node.apply',revision:'1.0.0'},
  nodeTargetAdapter:{observe:async()=>graph}};
 const calls=[],events=[];
 const driver=createCandidateNodeSupport({targetOrigin:'https://loginom.test',targetBuild:'7.4.2'}).nodeApplyDriverFactory({operation,now:()=>1,onRecord:async e=>{events.push(e);return e;},
  execute:async()=>{
   if(calls.push('read')===1)return {verified:true,show_completed:true,inventory_complete:true,root_id:'root',node_context,
    native_state:{active:true,running:false,locked:false},processes:[
     {process_id:'1',record_id:'group',parent_id:null,error:false,children_loaded:true,progress_state},
     {process_id:'1.1',record_id:'child',parent_id:'1',error:false,progress_state,
      owner:{verified:true,node_id:node.node_id,source:'native_process_model_identity'}}]};
   return {verified:true,cleanup_complete:true,node_context,output};
  }});
 const ctx={node,document_id:node.document_id,workflow_ref:workflow,deadline:500,receipt_id:'readback:read',execution:{execution_id}};
 await driver.beforeTarget(ctx);
 await driver.finishGraph('done',ctx);
 if(variant==='schema drift')await assert.rejects(driver.readOutput(request.read,ctx),/complete DataToXml output schema changed/i);
 else if(variant==='partial')await assert.rejects(driver.readOutput(request.read,ctx),/complete XML output exceeds/);
 else{
  const result=await driver.readOutput(request.read,ctx);
  assert.equal(result.status,'complete');
  assert.equal(result.xml_full_output,true);
  assert.equal(result.evidence_ref,ctx.receipt_id);
  assert.equal(result.execution_id,execution_id);
  assert.deepEqual(structuredClone(result.ports),[output]);
 }
 assert.deepEqual(calls,['read','read']);
 assert.deepEqual(events.filter(e=>e.phase==='node_port_output_read').map(e=>e.outcome.output),[output]);
});

test('DataToXml reread binds one completed output to the original native XSD edge',()=>{
 const source={cleanupConfirmed:true,parameters:{target:{type:'integration.data_to_xml',kind:'existing',ref:node},
  document_id:node.document_id,mode:'xsd',parameters:{xsd_source_node_id:xsd.source},workflow_ref:workflow,contract_revision:'1.0.0'},
  outcome:{status:'SUCCEEDED',cleanup_complete:true,output:{node,cleanup_complete:true,
   execution:{status:'completed',execution_id:'execution'},
   output:{evidence_ref:'original:read',execution_id:'execution',
    ports:[{port:0,schema:fields,fresh:true,execution_id:'execution',freshness_basis:'completed_execution_port_source'}]},
   phases:[{phase:'finish',receipt_id:'original:finish',status:'verified'},{phase:'read',receipt_id:'original:read',status:'verified'}],
   configuration:{status:'applied',readback:{kind:'data_to_xml',scope:'observed_after_verified_finish',
    node,xsd_connection_link:xsd,receipt_ids:['original:finish']}}}}};
 const args={operation_id:'readback',source_operation_id:'original',execution:'execute'};
 const result=buildNodeReadRequest(args,source);
 assert.deepEqual(result.parameters.xsd_connection_link,xsd);
 assert.equal(result.parameters.xsd_source_node_id,xsd.source);
 assert.deepEqual(result.read,{ports:[0],sample_rows:100,require_exact_numbers:true});
 const damaged=structuredClone(source);
 damaged.outcome.output.configuration.readback.xsd_connection_link.target='other-node';
 assert.throws(()=>buildNodeReadRequest(args,damaged),/XSD/);
 const wrongSource=structuredClone(source);
 wrongSource.outcome.output.configuration.readback.xsd_connection_link.source='00000000-0000-0000-0000-000000000006';
 assert.throws(()=>buildNodeReadRequest(args,wrongSource),/XSD/);
 const stale=structuredClone(source);
 stale.outcome.output.output.ports[0].execution_id='stale';
 assert.throws(()=>buildNodeReadRequest(args,stale),/output receipt/);
});

const root={name:'Order',namespace:'urn:example:orders'};
const mapping='data_to_xml_mapping', grouping='data_to_xml_grouping';
const fieldsOnInput=[
 {name:'Item',label:'Code',type:'integer',tid:'source-item'},
 {name:'Group',label:'Group',type:'string',tid:'source-group'},
];
function wizardFixture({links=[],mode='all',duplicate=false,afterDrag,replaceSource=false}={}){
 const changes=[];
 const leaves=[
  {path:['Order','Item','Code'],label:'Code',type:'integer',tid:'element-code',field:null},
  {path:['Order','Item','Details','@Code'],label:'Code',type:'string',tid:'attribute-code',field:null},
 ];
 if(duplicate)leaves.push({...leaves[0],path:['Order','Other','Code'],tid:'other-code'});
 for(const [index,field] of links)leaves[index].field=field;
 let stage='input_mapping',idField=null;
 const clone=value=>structuredClone(value);
 const observe=()=>({wizard:{stage,root_ref:'owner',root_tid:'wizard'},prepared_node_context:{...node,verified:true,surface:'wizard'},
  ui:{elements:[{tid:'wizard;btnNext',ref:'wizard;btnNext',allowed_actions:['wizard_step']},
   ...[...fieldsOnInput.map(f=>({...f,kind:'source'})),...leaves.map(l=>({...l,kind:'leaf'}))]
    .map(({tid,kind})=>({tid,ref:replaceSource&&kind==='source'?'different-'+tid:tid,allowed_actions:['drag'],
     signature:{data_to_xml_mapping:{kind,root_ref:'owner',record_ref:tid}}})),
   ...['wizard;DataToXmlRequestWizard;btnLinksDel','wizard;DataToXmlRequestWizard;btnAutoLink',
    'all-radio','row-radio','field-radio','id-picker;trg_picker','group-option'].map(tid=>({tid,ref:tid,allowed_actions:['click']}))]}});
 const channel={async observe({ready}){const snapshot=observe();assert.ok(ready(snapshot));return snapshot;},
  async perform({ready,resolve}){
   const snapshot=observe();assert.ok(ready(snapshot));
   const action=resolve(snapshot);changes.push(action);
   if(action.verb==='wizard_step'){stage=action.expected_stage;return;}
   if(action.verb==='drag'){
    const source=snapshot.ui.elements.find(e=>e.ref===action.source_ref);
    leaves.find(l=>l.tid===action.target_ref).field=fieldsOnInput.find(f=>f.tid===source.tid).name;
    afterDrag?.(leaves);
    return;
   }
   if(action.ref.endsWith('btnLinksDel'))for(const leaf of leaves)leaf.field=null;
   if(action.ref.endsWith('btnAutoLink'))leaves[0].field='Item';
   if(action.ref.endsWith('-radio'))mode=action.ref.split('-')[0];
   if(action.ref==='group-option')idField={field:'Group'};
  }};
 const readNative=async()=>clone(stage===mapping?{connection_present:true,controls:{root:{selected:root}},collapsed:[],complete:true,
  fields:fieldsOnInput.map(f=>({...f,ref:f.tid,record_ref:f.tid})),
  leaves:leaves.map(l=>({...l,ref:l.tid,record_ref:l.tid}))}:{mode,radios:['all','row','field'].map(mode=>({mode,tid:mode+'-radio'})),
  controls:{field:{tid:'id-picker',selected:idField,options:[{field:'Group',tid:'group-option'}]}}});
 return {channel,readNative,changes};
}

test('XML mappings distinguish same-named leaves and group on the exact input field',async()=>{
 const {channel,readNative,changes}=wizardFixture();
 const xml_links=[{field:'Item',path:['Order','Item','Code']},{path:['Order','Item','Details','@Code'],field:'Group'}];
 const result=await configureDataToXml(channel,readNative,{root,xml_links:{mode:'manual',fields:xml_links},grouping:{mode:'field',field:'Group'}});
 assert.deepEqual(result,{root,xml_links,grouping:{mode:'field',field:'Group'}});
 assert.deepEqual(changes.filter(a=>a.verb==='drag').map(a=>a.target_ref),['element-code','attribute-code']);
 assert.deepEqual(changes.filter(a=>a.verb==='wizard_step').map(a=>a.expected_stage),[mapping,grouping,'done']);
});

test('XML manual mapping refuses a replacement control with the same test ID',async()=>{
 const {channel,readNative,changes}=wizardFixture({replaceSource:true});
 await assert.rejects(configureDataToXml(channel,readNative,{xml_links:{mode:'manual',
  fields:[{field:'Item',path:['Order','Item','Code']}]}}),/unique rendered source and XSD target/);
 assert.equal(changes.some(a=>a.verb==='drag'),false);
});

test('XML manual mapping rejects different fields, paths, count and inventory order',async()=>{
 for(const [afterDrag,message] of [
  [leaves=>{leaves[0].field='ITEM';},/changed an unexpected XML link/],
  [leaves=>{leaves[0].field='Group';},/changed an unexpected XML link/],
  [leaves=>{leaves[1].field=leaves[0].field;leaves[0].field=null;},/changed an unexpected XML link/],
  [leaves=>{leaves[1].field='Item';},/changed an unexpected XML link/],
  [leaves=>{leaves[0].field=null;},/changed an unexpected XML link/],
  [leaves=>{leaves[0].path=['Order','Item','code'];},/inventory changed/],
  [leaves=>{leaves.reverse();},/inventory changed/],
 ]){
  const {channel,readNative,changes}=wizardFixture({afterDrag});
  await assert.rejects(configureDataToXml(channel,readNative,{xml_links:{mode:'manual',
   fields:[{field:'Item',path:['Order','Item','Code']}]}}),message);
  assert.deepEqual(changes.filter(a=>a.verb==='wizard_step').map(a=>a.expected_stage),[mapping]);
 }
});

test('XML automatic matching refuses an ambiguous typed label before invoking AutoLink',async()=>{
 const {channel,readNative,changes}=wizardFixture({duplicate:true});
 await assert.rejects(configureDataToXml(channel,readNative,{xml_links:{mode:'automatic'}}),/multiple destinations/);
 assert.equal(changes.filter(a=>a.ref?.endsWith('btnAutoLink')).length,0);
});

test('XML automatic matching ignores an incompatible same-named attribute',async()=>{
 const {channel,readNative}=wizardFixture();
 const result=await configureDataToXml(channel,readNative,{xml_links:{mode:'automatic'}});
 assert.deepEqual(result.xml_links,[{path:['Order','Item','Code'],field:'Item'}]);
 assert.deepEqual(result.grouping,{mode:'all'});
});

test('XML clearing removes existing links and selects one document per row',async()=>{
 const {channel,readNative}=wizardFixture({links:[[0,'Item'],[1,'Group']]});
 const result=await configureDataToXml(channel,readNative,{xml_links:{mode:'clear'},grouping:{mode:'row'}});
 assert.deepEqual(result.xml_links,[]);
 assert.deepEqual(result.grouping,{mode:'row'});
});

test('XML inspection reads saved settings without applying them',async()=>{
 const {channel,readNative,changes}=wizardFixture({links:[[0,'Item']],mode:'row'});
 const result=await configureDataToXml(channel,readNative,{},{inspect:true});
 assert.deepEqual(result,{root,xml_links:[{path:['Order','Item','Code'],field:'Item'}],grouping:{mode:'row'}});
 assert.deepEqual(changes.map(a=>[a.verb,a.expected_stage]),[['wizard_step',mapping],['wizard_step',grouping]]);
});

test('full XML delivery retains every row up to 46000 bytes and refuses beyond it',()=>{
 const sample=[[{type:'string',value:'<Order></Order>',is_null:false},{type:'string',value:'A',is_null:false}]];
 const output={xml_full_output:true,status:'complete',ports:[{port:0,schema:fields,sample,sample_rows:1,sample_complete:true,row_count:1}]};
 const result={operation_id:'xml-read',state:'settled',outcome:{status:'SUCCEEDED',output:{output}}};
 const deliver=()=>nodeResultReply(result,{userProfile:true,tool:'dock_node_wait'});
 const bytes=reply=>Buffer.byteLength(JSON.stringify(reply),'utf8');
 const headroom=46000-bytes(deliver());
 sample[0][0].value='<Order>'+'a'.repeat(headroom)+'</Order>';
 const complete=deliver(),port=JSON.parse(complete.content[0].text).output.ports[0];
 assert.equal(bytes(complete),46000);
 assert.deepEqual(port.sample,sample);
 assert.equal(port.sample_complete,true);

 sample[0][0].value='<Order>'+'a'.repeat(headroom+1)+'</Order>';
 const before=structuredClone(result);
 const refused=deliver();
 assert.equal(refused.isError,true);
 assert.equal(JSON.parse(refused.content[0].text).original_operation_id,'xml-read');
 assert.deepEqual(result,before);

 delete output.xml_full_output;
 const ordinary=deliver();
 assert.equal(ordinary.isError,undefined);
 assert.equal(JSON.parse(ordinary.content[0].text).output.ports[0].sample_complete,false);
});
