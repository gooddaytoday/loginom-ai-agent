import test from 'node:test';
import assert from 'node:assert/strict';
import {configureDataToXml} from '../lib/data-to-xml-procedure.mjs';
import {compactNodeResult} from '../lib/user-results.mjs';
import {buildNodeReadRequest} from '../lib/node-read-contract.mjs';

const node={document_id:'document',workflow_id:'workflow',node_id:'xml'};
const xsd={source:'schema',target:'xml',output:'Output_Connection-0',input:'Input_Connection-0',
 source_port_guid:'xsd-output',target_port_guid:'xsd-input',native_link_guid:'xsd-edge'};
const workflow={workflow_id:node.workflow_id,prefix:'MF;TF-1',tab_tid:'tab',navigation_path:[]};
const fields=[{index:0,name:'XML',label:'XML',type:'string',data_kind:'Неопределенное'},
 {index:1,name:'ID',label:'ID',type:'string',data_kind:'Дискретный'}];

test('DataToXml reread binds one completed output to the original native XSD edge',()=>{
 const source={cleanupConfirmed:true,parameters:{target:{type:'integration.data_to_xml'},workflow_ref:workflow,contract_revision:'1.0.0'},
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
 assert.equal(result.parameters.xsd_source_node_id,'schema');
 assert.deepEqual(result.read,{ports:[0],sample_rows:100,require_exact_numbers:true});
 const damaged=structuredClone(source);
 damaged.outcome.output.configuration.readback.xsd_connection_link.target='other-node';
 assert.throws(()=>buildNodeReadRequest(args,damaged),/XSD/);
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
function wizardFixture({links=[],mode='all',duplicate=false}={}){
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
   ...[...fieldsOnInput,...leaves].map(({tid})=>({tid,ref:tid,allowed_actions:['drag']})),
   ...['wizard;DataToXmlRequestWizard;btnLinksDel','wizard;DataToXmlRequestWizard;btnAutoLink',
    'all-radio','row-radio','field-radio','id-picker;trg_picker','group-option'].map(tid=>({tid,ref:tid,allowed_actions:['click']}))]}});
 const channel={async observe({ready}){const snapshot=observe();assert.ok(ready(snapshot));return snapshot;},
  async perform({ready,resolve}){
   const snapshot=observe();assert.ok(ready(snapshot));
   const action=resolve(snapshot);changes.push(action);
   if(action.verb==='wizard_step'){stage=action.expected_stage;return;}
   if(action.verb==='drag'){
    leaves.find(l=>l.tid===action.target_ref).field=fieldsOnInput.find(f=>f.tid===action.source_ref).name;
    return;
   }
   if(action.ref.endsWith('btnLinksDel'))for(const leaf of leaves)leaf.field=null;
   if(action.ref.endsWith('btnAutoLink'))leaves[0].field='Item';
   if(action.ref.endsWith('-radio'))mode=action.ref.split('-')[0];
   if(action.ref==='group-option')idField={field:'Group'};
  }};
 const readNative=async()=>clone(stage===mapping?{connection_present:true,controls:{root:{selected:root}},collapsed:[],complete:true,
  fields:fieldsOnInput,leaves}:{mode,radios:['all','row','field'].map(mode=>({mode,tid:mode+'-radio'})),
  controls:{field:{tid:'id-picker',selected:idField,options:[{field:'Group',tid:'group-option'}]}}});
 return {channel,readNative,changes};
}

test('XML mappings distinguish same-named leaves and group on the exact input field',async()=>{
 const {channel,readNative,changes}=wizardFixture();
 const xml_links=[{path:['Order','Item','Code'],field:'Item'},{path:['Order','Item','Details','@Code'],field:'Group'}];
 const result=await configureDataToXml(channel,readNative,{root,xml_links:{mode:'manual',fields:xml_links},grouping:{mode:'field',field:'Group'}});
 assert.deepEqual(result,{root,xml_links,grouping:{mode:'field',field:'Group'}});
 assert.deepEqual(changes.filter(a=>a.verb==='drag').map(a=>a.target_ref),['element-code','attribute-code']);
 assert.deepEqual(changes.filter(a=>a.verb==='wizard_step').map(a=>a.expected_stage),[mapping,grouping,'done']);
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

test('compact delivery preserves all XML rows for an explicit full read',()=>{
 const sample=[[{type:'string',value:'<Order/>',is_null:false},{type:'string',value:'A',is_null:false}]];
 const result=compactNodeResult({outcome:{status:'SUCCEEDED',output:{output:{xml_full_output:true,status:'complete',
  ports:[{port:0,schema:fields,sample,sample_rows:1,sample_complete:true,row_count:1}]}}}},{wireSize:()=>46001});
 assert.deepEqual(result.output.ports[0].sample,sample);
 assert.equal(result.output.xml_full_output,true);
 assert.equal(result.output.ports[0].sample_complete,true);
});
