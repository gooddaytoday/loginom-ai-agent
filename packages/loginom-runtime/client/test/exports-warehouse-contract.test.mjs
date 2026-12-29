import test from 'node:test';
import assert from 'node:assert/strict';
import {NODE_TYPES} from '../lib/node-contracts.mjs';
import {nodeApplyInputSchema,validateNodeApplyEnvelope} from '../lib/node-api.mjs';
import {createCandidateNodeSupport} from '../lib/node-support.mjs';
import {validateNodeApplyRequest} from '../lib/node-apply.mjs';
import {inputMappingGraph} from '../lib/node-input-mapping-recovery.mjs';
import {warehouseConnectionReference} from '../lib/imports-warehouse-connection.mjs';
import {planWarehouseExportLinks} from '../lib/exports-warehouse-procedure.mjs';
import {compactKnowledgeBundle} from '../lib/user-results.mjs';
import {warehouseExportReadback} from '../lib/exports-warehouse-readback.mjs';

const connection_id='11111111-2222-3333-4444-555555555555';
const node={document_id:'doc',workflow_id:'wf',node_id:'export'};
const links=[{source_column:'ProductKey',target_field:'PRODUCT_EXPORT'},{source_column:'Amount',target_field:'AMOUNT'}];
const makeRequest=()=>({
 operation_id:'dw',contract_revision:'1.0.0',document_id:'doc',
 workflow_ref:{workflow_id:'wf',tab_tid:'MF;cntMain;cntWorkspace;Workspace;t.br;tb',prefix:'MF;TF',navigation_path:[{tid:'a',label:'Scenario'}]},
 target:{kind:'new',type:'exports.warehouse'},mode:'dimension',finish:'done',
 inputs:[{source:{...node,node_id:'csv'},input:0,output:0}],mappings:[],
 read:{ports:[],sample_rows:0,require_exact_numbers:false},
 budgets:{configure_ms:1000,execute_ms:1000,total_ms:2000},
 parameters:{warehouse:{connection_id,object_id:'PRODUCT_EXPORT',links:structuredClone(links)}},
});
const {nodeApplyHandlers,nodeApplyDriverFactory}=createCandidateNodeSupport({targetOrigin:'https://example.test',targetBuild:'7.4.2'});
const validate=request=>validateNodeApplyRequest(request,nodeApplyHandlers,{fresh:true});

test('warehouse export has one logical table input and zero outputs',()=>{
 const card=NODE_TYPES['exports.warehouse'];
 assert.deepEqual([card.tabular_inputs,card.tabular_outputs,card.palette_group],[1,0,'Экспорт']);
 assert.equal(card.icon_class,'bg-vendor-icon-ddwexport');
 assert.match(card.semantics,/external write/i);
 const prepared=compactKnowledgeBundle({actions:[],node_types:[{...card,candidate_node_apply_available:true}]});
 assert.deepEqual(prepared.node_types,[{type:card.type,candidate_node_apply_available:true,modes:['dimension']}]);
 const schema=nodeApplyHandlers.get(card.type).parameter_schema;
 assert.equal(schema.additionalProperties,false);
 assert.equal(schema.properties.warehouse.additionalProperties,false);
 assert.deepEqual(schema.properties.warehouse.required,['connection_id','object_id','links']);
 assert.ok(nodeApplyInputSchema.properties.target.properties.type.enum.includes(card.type));
 const request=makeRequest();
 assert.doesNotThrow(()=>validate(request));
 const existing={kind:'existing',type:card.type,ref:node};
 assert.doesNotThrow(()=>validate({...request,target:existing,inputs:[]}));
 assert.doesNotThrow(()=>validate({...request,target:existing,inputs:[{...request.inputs[0],replace_existing:true}]}));
 const execute={...makeRequest(),finish:'execute'};
 assert.doesNotThrow(()=>validate(execute));
 assert.doesNotThrow(()=>validateNodeApplyEnvelope(execute));
});

test('warehouse export installs the full node lifecycle and refuses replay',async()=>{
 const parameters=makeRequest();
 const driver=nodeApplyDriverFactory({operation:{id:parameters.operation_id,parameters}});
 for(const method of ['verifySource','mapPorts','openWizard','finish','waitExecution','readOutput','verifyContinuation','releasePending'])
  assert.equal(typeof driver[method],'function',method);
 assert.equal(await driver.verifyContinuation(),false);
});

test('warehouse export refuses unsupported settings and ports at request admission',()=>{
 const changes=[
  r=>{r.mode='process';},
  r=>{r.parameters.warehouse.connection_id='wrong';},
  r=>{r.parameters.warehouse.object_id='Product>Export';},
  r=>{r.parameters.warehouse.links=[];},
  r=>{r.parameters.warehouse.links[1].source_column='ProductKey';},
  r=>{r.parameters.warehouse.links[1].target_field='product_export';},
  r=>{r.parameters.warehouse.links[1].aggregation='max';},
  r=>{r.parameters.warehouse.auto_link=true;},
  r=>{r.parameters.warehouse.delete_mode='all';},
  r=>{r.inputs[0].input=1;},
  r=>{r.inputs=[];},
  r=>{r.variable_inputs=[{...r.inputs[0],kind:'variables'}];},
  r=>{r.mappings=[{direction:'output',port:0}];},
  r=>{r.finish='execute';r.read.ports=[0];},
  r=>{r.finish='execute';r.read.variable_ports=[0];},
 ];
 for(const change of changes){
  const request=makeRequest();change(request);
  assert.throws(()=>validate(request),undefined,change.toString());
 }
});

test('one DW link verifier checks both component icons and rejects foreign edges',()=>{
 const ref={node_id:'dw',connection_id,output_port:'Output_Connection-0'};
 const graph={nodes:[{id:'export',input:true}],references:[ref],
  edges:[{source:'dw',target:'export',input:'Input_Connection-0',output:'Output_Connection-0'}]};
 for(const icon of ['bg-vendor-icon-ddwimport','bg-vendor-icon-ddwexport']){
  graph.nodes[0].type=icon;
  assert.equal(warehouseConnectionReference(graph,'export',connection_id).linked,ref);
  assert.equal(warehouseConnectionReference(graph,'export',connection_id,icon).linked,ref);
  assert.throws(()=>warehouseConnectionReference(graph,'export','other',icon),/different connection/);
  assert.throws(()=>warehouseConnectionReference({...graph,references:[]},'export',connection_id,icon),/foreign/);
 }
});

test('warehouse export table input and service connection have separate identities',()=>{
 const data={source:'csv',target:node.node_id,output:0,input:0};
 const service={source:'dw',target:node.node_id,output:'connection:0',input:'connection:0',tid:'dw-edge'};
 const graph={complete:true,document_id:node.document_id,workflow_ref:{workflow_id:node.workflow_id},
  links:[data],rest_connection_links:[service],foreign_links:[],
  nodes:[{ref:node,type:'exports.warehouse',inputs:[0],outputs:[]},
   {ref:{...node,node_id:'csv'},type:'imports.text',inputs:[],outputs:[0]},
   {ref:{...node,node_id:'dw'},type:'bg-vendor-icon-fbddwconnection'}]};
 const recovered=inputMappingGraph(graph,node);
 assert.deepEqual(recovered.links,[data]);
 assert.deepEqual(recovered.rest_connection_links,[service]);
 assert.throws(()=>inputMappingGraph({...graph,foreign_links:[service.tid]},node),/prepared graph/);
});

test('warehouse export plans exact name links, supported types and the dimension key',()=>{
 const source=[{name:'ProductKey',type:5},{name:'Amount',type:4}];
 const leaves=[{name:'PRODUCT_EXPORT',type:5,group:1},{name:'AMOUNT',type:4,group:6}];
 assert.deepEqual(planWarehouseExportLinks(source,leaves,links,'PRODUCT_EXPORT'),links);
 assert.throws(()=>planWarehouseExportLinks(source,leaves,[links[1]],'PRODUCT_EXPORT'),/key/i);
 assert.throws(()=>planWarehouseExportLinks(source,[leaves[0],{...leaves[1],type:5}],links,'PRODUCT_EXPORT'),/type/i);
 assert.throws(()=>planWarehouseExportLinks(source,leaves,[{...links[0],source_column:'productkey'}],'PRODUCT_EXPORT'),/source/i);
});

test('warehouse export readback requires owned receipts and projects only allowed fields',()=>{
 const phase=(name,value)=>({phase:name,receipt_id:'dw:'+name,status:'verified',value:{verified:true,cleanup_complete:true,...value}});
 const phases=[
  phase('input_mapping',{connection:{provider:'warehouse',connection_id,reference_node_id:'dw-ref',password:'private'},
   source:{node:{...node,node_id:'csv',login:'private'},output:0}}),
  phase('configure',{configuration:{node_context:node,object_id:'PRODUCT_EXPORT',links:links.map(link=>({...link,connection_string:'private'}))}}),
  phase('finish',{node_context:node,mode:'done',settings_applied:true,execution_started:false}),
 ];
 const readback=warehouseExportReadback({node,phases,operation_id:'dw'});
 assert.equal(readback.kind,'warehouse_export');
 assert.deepEqual(readback.connection,{provider:'warehouse',connection_id,reference_node_id:'dw-ref'});
 assert.deepEqual(readback.links,links);
 assert.deepEqual(readback.source,{node:{...node,node_id:'csv'},output:0});
 assert.equal(readback.package_persistence_verified,false);
 assert.throws(()=>warehouseExportReadback({node,phases:phases.slice(0,2),operation_id:'dw'}),/finish/);
});
