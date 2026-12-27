import test from 'node:test';
import assert from 'node:assert/strict';
import {runInNewContext} from 'node:vm';
import {validateWarehouseImportParameters, unchangedWarehouseExecution, warehouseFieldKey, warehouseImportParametersSchema} from '../lib/imports-warehouse-parameters.mjs';
import {makeWarehouseConnectionCode,selectWarehouseConnection,warehouseConnectionReference} from '../lib/imports-warehouse-connection.mjs';
import {configureWarehouse,resolveWarehouseFields,warehouseMappingPlan,makeWarehouseConfigureCode} from '../lib/imports-warehouse-procedure.mjs';
import {warehouseImportReadback} from '../lib/imports-warehouse-readback.mjs';
import {pollStudioUntil} from '../lib/studio-ops/shared-browser.mjs';
import {createActionRuntime} from '../lib/executor.mjs';
import {createWarehouseImportNodeSupport} from '../lib/imports-warehouse-node.mjs';
import {createStudioFixture} from './support/studio-fixture.mjs';

const id='66666666-6666-6666-6666-666666666666';
const firebirdPath='fixture-host.example:/test/warehouse.fdb';
const source={connection_id:id,label:firebirdPath,path:firebirdPath,warehouse:true};
const request={target:{kind:'new'}, inputs:[], mappings:[], finish:'execute', read:{ports:[0]}};
const warehouse={connection_id:id,object_id:'SALES',fields:[
 {field:'Product>Product'}, {field:'Amount',aggregations:['sum','count']},
]};
const validate=(w,mode='process',r=request)=>validateWarehouseImportParameters({warehouse:w},mode,r);

test('validates a full process and exact output order before browser access',()=>{
 const output_columns=[
  {source_field:'Amount',aggregation:'count',name:'RowCount',label:'Rows'},
  {source_field:'Product>Product',name:'Product',label:'Product'},
  {source_field:'Amount',aggregation:'sum',name:'AmountSum',label:'Amount'},
 ];
 assert.doesNotThrow(()=>validate({...warehouse,output_columns}));
 assert.throws(()=>validate({...warehouse,output_columns:output_columns.slice(1)}),/every output/i);
 assert.throws(()=>validate({...warehouse,output_columns:output_columns.map(c=>({...c,name:'Duplicate'}))}),/unique/i);
 for(const patch of [{connection_id:'invalid'},{filter:[]},{variables:[]},{provider:'postgres'},{fields:[]},
  {fields:[{field:'Amount',aggregations:['sum','sum']}]},{fields:[{field:'Amount',aggregations:['median']}]}])
  assert.throws(()=>validate({...warehouse,...patch}),/Warehouse import/);
 assert.throws(()=>validate(warehouse,'dimension'),/aggregations/i);
 assert.throws(()=>validate({...warehouse,fields:[{field:'Product'}]},'dimension',{...request,variable_inputs:[{}]}),/input/i);
});

test('requires ASCII technical output names in schema and preflight, with Unicode labels',()=>{
 const output_columns=[
  {source_field:'Product>Product',name:'_Product1',label:'Товар'},
  {source_field:'Amount',aggregation:'sum',name:'AmountSum',label:'Сумма'},
  {source_field:'Amount',aggregation:'count',name:'RowCount',label:'Количество'},
 ];
 assert.doesNotThrow(()=>validate({...warehouse,output_columns}));
 for(const name of ['Товар','Sales total','1invalid']){
  const columns=[{...output_columns[0],name},...output_columns.slice(1)];
  assert.throws(()=>validate({...warehouse,output_columns:columns}),/ASCII/);
 }
 const properties=warehouseImportParametersSchema.properties.warehouse.properties.output_columns.items.properties;
 assert.equal(properties.name.pattern,'^[A-Za-z_][A-Za-z0-9_]*$');
 assert.equal(properties.label.pattern,undefined);
});

test('empty parameters rerun an existing node only with execute and empty inputs',()=>{
 const existing={...request,target:{kind:'existing'},parameters:{},mode:'dimension'};
 assert.equal(unchangedWarehouseExecution(existing),true);
 assert.doesNotThrow(()=>validateWarehouseImportParameters({},existing.mode,existing));
 assert.throws(()=>validateWarehouseImportParameters({},'process',request),/new/i);
 assert.throws(()=>validateWarehouseImportParameters({},'dimension',{...existing,finish:'done'}),/execute/i);
 assert.equal(unchangedWarehouseExecution({...existing,inputs:[{}]}),false);
});

test('resolves an explicit GUID or the already linked GUID without exposing card metadata',()=>{
 const properties=warehouseImportParametersSchema.properties.warehouse.properties;
 const {connection_id,...settings}=warehouse;
 assert.equal(properties.connection_label,undefined);
 assert.match(connection_id,new RegExp(properties.connection_id.pattern));
 assert.match('{'+connection_id+'}',new RegExp(properties.connection_id.pattern));
 assert.doesNotMatch('{'+connection_id,new RegExp(properties.connection_id.pattern));
 assert.doesNotThrow(()=>validate(settings,'process',{...request,target:{kind:'existing'}}));
 assert.throws(()=>validate(settings),/connection_id/i);
 assert.throws(()=>validate({...settings,connection_label:source.label}),/unsupported warehouse setting/i);
 const selected={provider:'warehouse',connection_id:id};
 assert.deepEqual(selectWarehouseConnection([source],'{'+id+'}'),selected);
 assert.deepEqual(selectWarehouseConnection([source],undefined,id),selected);
 assert.throws(()=>selectWarehouseConnection([source],source.label),/GUID/i);
 assert.throws(()=>selectWarehouseConnection([source,source],id),/ambiguous/i);
 assert.throws(()=>selectWarehouseConnection([{...source,warehouse:false}],id),/Firebird/i);
 assert.throws(()=>selectWarehouseConnection([source],id,'another-card'),/different/i);
 for(const path of [undefined,null,'','  '])
  assert.throws(()=>selectWarehouseConnection([{...source,path}],id),/connection path is empty/i);
});

test('refuses a label before journaling and an empty Firebird card before graph mutation',async t=>{
 const workflow={workflow_id:'wf',tab_tid:'MF;cntMain;cntWorkspace;Workspace;t.br;tb-1',prefix:'MF;TF-1',
  navigation_path:[{tid:'path',label:'Scenario'}]};
 const {connection_id,...settings}=warehouse;
 const apply={...request,operation_id:'warehouse',contract_revision:'1.0.0',document_id:'doc',workflow_ref:workflow,
  target:{kind:'new',type:'imports.warehouse',label:'Sales'},mode:'process',parameters:{warehouse},finish:'done',
  read:{ports:[],sample_rows:0,require_exact_numbers:false},budgets:{configure_ms:10000,execute_ms:10000,total_ms:30000}};
 const events=[];
 const ok={verified:true,cleanup_complete:true,effect_possible:false};
 let generatedCode;
 const runtime=createActionRuntime({pinned:{actions:new Map(),selectors:new Map(),pins:{}},
  ...createWarehouseImportNodeSupport({targetOrigin:'https://studio.example.invalid'}),
  studioWorkspace:{loginomUrl:'https://studio.example.invalid/studio/?testable=true'},
  onRecord:async event=>{events.push(event);return structuredClone(event);},
  nodeTargetAdapterFactory:()=>({
   verifyWorkflow:async()=>({...ok,status:'SUCCEEDED',document_id:'doc',workflow_ref:workflow}),
   observe:async()=>({complete:true,document_id:'doc',workflow_ref:workflow,nodes:[],links:[]}),
   preflight:async()=>assert.fail('an empty card must not reach graph target preparation'),
   mutate:async()=>assert.fail('an empty card must not mutate the graph'),
  }),
  execute:async code=>{
   generatedCode=code;
   const step=events.findLast(event=>event.phase==='node_step_prepared');
   let output;
   try {
    output={...ok,connection:selectWarehouseConnection([{...source,path:'   '}],
     step.action.requested_connection_id)};
   } catch(error) {
    output={...ok,verified:false,error:error.message};
   }
   const receipt={status:output.verified?'SUCCEEDED':'NOT_APPLIED',action_key:'node.rest.connection.internal',
    operation_id:step.internal_operation_id,phase:'connection',cleanup_complete:true,effect_possible:false,output,
    error:output.error?{message:output.error}:null};
   return {status:'SUCCEEDED',output:{value:receipt}};
  },
 });
 await t.test('empty card refuses before create or link',async()=>{
  runtime.startNodeApply(apply);
  const {outcome}=await runtime.waitNodeApply(apply.operation_id,{timeoutMs:1000});
  assert.equal(outcome.status,'NOT_APPLIED',JSON.stringify(outcome));
  assert.match(outcome.error.message,/connection path is empty/i);
  assert.equal(outcome.effect_possible,false);
  assert.equal(outcome.cleanup_complete,true);
  const prepared=events.find(event=>event.phase==='node_apply_prepared');
  const step=events.find(event=>event.phase==='node_step_prepared');
  assert.equal(prepared.request.parameters.warehouse.connection_id,id);
  assert.equal(step.action.requested_connection_id,id);
  assert.match(generatedCode,/"pathname":"\/studio\/"/);
  assert.doesNotMatch(JSON.stringify(events),/fixture-host|warehouse\.fdb|connection_label/);
 });
 await t.test('label refuses before journal preparation',()=>{
  const recorded=events.length;
  assert.throws(()=>runtime.startNodeApply({...apply,operation_id:'label',
   parameters:{warehouse:{...settings,connection_label:firebirdPath}}}),/unsupported warehouse setting/i);
  assert.equal(events.length,recorded);
 });
});

test('warehouse connection capability requires the exact configured Studio pathname',async()=>{
 const origin='https://studio.example.invalid',pathname='/studio/';
 const f=createStudioFixture({origin,pathname});
 const {controller,document,pkg,workflow}=f;
 const workflowRef=f.workspaceContext.studioWorkspace.metadata.workflowRef;
 workflow.ParentNode={ParentNode:pkg,FWorkflowNode:workflow,FConnectionsNode:{}};
 const canvas=f.addElement(document.body,'div',{tid:workflowRef.prefix+';ModelForm;cmpDiagram'});
 const portDrawing=f.addElement(canvas,'g',{tid:workflowRef.prefix+';Graph;reference;Output_Connection-0'});
 const reference={FGuid:'reference',FIconCls:'bg-vendor-icon-fbddwconnection',
  data:{SourceNode:{Guid:id}},FPorts:[{FCollection:[{FCell:{}}]}]};
 controller.FController.FDiagram={FNodes:{FCollection:[reference]},FLinks:{FCollection:[]},
  FmxGraph:{container:canvas,view:{getState:()=>({shape:{node:portDrawing}})}}};
 const browserErrors=[];
 const page={evaluateHandle:async code=>{
  try{
   const dispatch=runInNewContext(code,{...f.globals,URL});
   return {evaluate:(fn,args)=>fn(dispatch,args),dispose:async()=>{}};
  }catch(error){
   browserErrors.push(error.message);
   throw error;
  }
 }};
 const task={deadline:Date.now()+1000,origin,document_id:'doc-1',workflow_ref:workflowRef,connection_id:id};
 const run=options=>runInNewContext(makeWarehouseConnectionCode({...task,...options}),f.globals)(page);
 f.globals.location.pathname='/app/';
 assert.equal((await run({})).reference_node_id,'reference',browserErrors.join('\n'));
 f.globals.location.pathname=pathname;
 assert.equal((await run({pathname})).reference_node_id,'reference',browserErrors.join('\n'));
 for(const wrongPath of ['/app/','/studio','/studio/other']){
  f.globals.location.pathname=wrongPath;
  assert.deepEqual(structuredClone(await run({pathname})),{verified:false,cleanup_complete:true,effect_possible:false,
   error:'Warehouse import: could not verify prepared workflow'});
 }
});

test('requires a current-module native reference and refuses an occupied connection input',()=>{
 const ref={node_id:'ref',connection_id:id,orphaned:false,output_port:'Output_Connection-0'};
 const graph={nodes:[{id:'node',type:'bg-vendor-icon-ddwimport',input:true}],references:[ref],
  edges:[{source:'ref',target:'node',output:'Output_Connection-0',input:'Input_Connection-0'}]};
 assert.equal(warehouseConnectionReference(graph,'node').linked,ref);
 assert.equal(warehouseConnectionReference({...graph,edges:[]},'node',id).reusable,ref);
 for(const replacement of [{...ref,orphaned:true},{...ref,connection_id:null},null])
  assert.throws(()=>warehouseConnectionReference({...graph,references:replacement?[replacement]:[]},'node'),/connection/i);
 assert.throws(()=>warehouseConnectionReference(graph,'node','another-card'),/different/i);
});

test('projects only owned warehouse settings from accepted configure and Done receipts',()=>{
 const node={node_id:'node',workflow_id:'wf',document_id:'doc'};
 const configured={node_context:node,mode:'process',object_id:'SALES',
  fields:[{field:'PRODUCT',aggregations:[],password:'private-sentinel'}],
  output_mapping:{port:0,fields:[{source_field:'PRODUCT',name:'Product',label:'Product',login:'private-sentinel'}]},
  connection:{...source,provider:'warehouse',reference_node_id:'ref',connection_string:'private-sentinel',connection_path:firebirdPath}};
 const entry=(phase,value)=>({phase,receipt_id:'op:'+phase,status:'verified',
  value:{verified:true,cleanup_complete:true,...value}});
 const phases=[entry('configure',{configuration:configured}),entry('node_finish',{settings_applied:true,mode:'done'}),entry('finish',{})];
 const output=warehouseImportReadback({node,phases,operation_id:'op'});
 assert.equal(output.kind,'warehouse_import');
 assert.equal(output.object_id,'SALES');
 assert.deepEqual(output.connection,{provider:'warehouse',connection_id:id,reference_node_id:'ref'});
 assert.doesNotMatch(JSON.stringify(output),/fixture-host|warehouse\.fdb/);
 assert.equal(JSON.stringify(output).includes('private-sentinel'),false);
 assert.throws(()=>warehouseImportReadback({node:{...node,node_id:'other'},phases,operation_id:'op'}),/owned/i);
});

for(const savedCondition of [{filter:1},{filter_params:true},{use_variables:true},null]){
 test(`object switch ${savedCondition?Object.keys(savedCondition)[0]:'without filters'} checks Sales before selecting Product`,async()=>{
  const node={document_id:'doc',workflow_id:'wf',node_id:'node'};
  const task={document_id:'doc',workflow_ref:{workflow_id:'wf',prefix:'tab'},node,existing:true,
   deadline:Date.now()+10000,mode:'dimension',settings:{object_id:'PRODUCT',fields:[{field:'PRODUCT'}]}};
  let stage=0,current='sales';
  const actions=[];
  const field={name:'PRODUCT',checked:true,order:0,group:1};
  const inspect=(_task,command,value)=>{
   switch(command){
    case 'state': return {stage,clean:true,connect:'Активировано',connection_present:true};
    case 'object': return {item:'product',selected:current==='product',has_selection:true};
    case 'control': return value;
    case 'fields': actions.push('fields:'+current);return [{...field,...(current==='sales'?savedCondition:{})}];
    case 'treeFields': return {leaves:[{name:'PRODUCT',path:'Product',group:1}],branches:[]};
    case 'mapping': return [{id:'1',source:'PRODUCT',name:'PRODUCT',label:'Product',type:5}];
   }
  };
  const page={evaluate:async code=>eval(code),locator:selector=>({
   count:async()=>1,
   click:async options=>{
    if(options.trial)return;
    actions.push(selector);
    if(selector==='btnNext')stage++;
    if(selector==='btnPrev')stage--;
    if(selector==='product')current='product';
   },
  })};
  const result=await configureWarehouse(page,task,async()=>({...node,verified:true,surface:'wizard'}),inspect,()=>{},
   async(_page,_deadline,fn)=>fn(),resolveWarehouseFields,warehouseMappingPlan,warehouseFieldKey,[]);
  if(savedCondition){
   assert.equal(result.verified,false);
   assert.match(result.error,/existing field filters and variables/);
   assert.deepEqual(actions,['btnNext','fields:sales']);
  }else{
   assert.equal(result.verified,true,result.error);
   assert.deepEqual(actions.slice(0,5),['btnNext','fields:sales','btnPrev','product','btnNext']);
   assert.equal(stage,3);
  }
 });
}

test('matches native field kinds and binds output columns by source even after renaming',()=>{
 const leaves=[{name:'PRODUCT',label:'Product',path:'Product>Product',group:1,process:true},
  {name:'AMOUNT',label:'Amount',path:'Amount',group:5,process:true}];
 const fields=resolveWarehouseFields(leaves,warehouse.fields);
 assert.throws(()=>resolveWarehouseFields(leaves,[{field:'Product',aggregations:['sum']}]),/facts only/);
 assert.throws(()=>resolveWarehouseFields(leaves,[{field:'Amount'}]),/required/);
 assert.throws(()=>resolveWarehouseFields([...leaves,{...leaves[0],name:'OTHER',path:'Other>Product'}],[{field:'Product'}]),/ambiguous/);
 const columns=[{name:'SavedProduct',label:'Product',source:'S_PRODUCT'},{name:'SavedSum',label:'Sum',source:'Sum_AMOUNT'},
  {name:'Count_AMOUNT',label:'Count',source:'Count_AMOUNT'}];
 const requested=[{source_field:'Amount',aggregation:'count',name:'Rows',label:'Rows'},
  {source_field:'Product>Product',name:'Product',label:'Product'},
  {source_field:'Amount',aggregation:'sum',name:'Sales',label:'Sales'}];
 assert.deepEqual(warehouseMappingPlan(fields,requested,columns).map(row=>[row.source,row.name]),
  [['Count_AMOUNT','Rows'],['S_PRODUCT','Product'],['Sum_AMOUNT','Sales']]);
 assert.throws(()=>warehouseMappingPlan(fields,requested,columns.map(row=>({...row,source:null}))),/selected DW field/);
});

test('owned wizard refuses a missing object without editing fields or exposing connection diagnostics',async()=>{
 const node={document_id:'document',workflow_id:'workflow',node_id:'node'};
 const input={document_id:node.document_id,workflow_ref:{workflow_id:node.workflow_id,prefix:'tab'},node,
  deadline:Date.now()+10000,mode:'process',settings:warehouse};
 const readNode=async()=>({...node,verified:true,surface:'wizard'});
 const inspect=(_task,command)=>command==='state'?{stage:0,connect:'Активировано',clean:true,connection_present:true}:{item:null};
 const page={evaluate:async code=>Function('return '+code)(),locator:()=>assert.fail('no wizard gesture expected')};
 const result=await configureWarehouse(page,input,readNode,inspect,()=>{},async(_page,_deadline,fn)=>fn(),
  resolveWarehouseFields,warehouseMappingPlan,()=>{},[]);
 assert.equal(result.verified,false);
 assert.equal(result.effect_possible,false);
 assert.match(result.error,/object was not found/);
 assert.equal(typeof Function('return '+makeWarehouseConfigureCode(input))(),'function');
});

for(const maskMs of [12000,18000]){
 const settlesInTime=maskMs===12000;
 test(`owned column Apply ${settlesInTime?'waits past 10 seconds':'stops at the operation deadline'}`,async t=>{
  let now=1000;
  t.mock.method(Date,'now',()=>now);
  const deadline=now+20000;
  const node={document_id:'document',workflow_id:'workflow',node_id:'node'};
  const input={document_id:node.document_id,workflow_ref:{workflow_id:node.workflow_id,prefix:'tab'},node,
   deadline,mode:'dimension',settings:{object_id:'PRODUCT',fields:[{field:'PRODUCT'}],
    output_columns:[{source_field:'PRODUCT',name:'Product',label:'Product'}]}};
  const readNode=async()=>({...node,verified:true,surface:'wizard'});
  const column={id:'1',source:'PRODUCT',name:'PRODUCT',label:'Product',type:5};
  let stage=0, dialog=null, maskedUntil=0, applyCount=0;
  const inspect=(_task,command,value)=>{
   const clean=!dialog&&now>=maskedUntil;
   switch(command){
    case 'state': return {stage,clean,dialog,connect:'Активировано',connection_present:true};
    case 'object': return {item:'product',selected:true};
    case 'control': return clean?value:null;
    case 'treeFields': return {leaves:[{name:'PRODUCT',path:'Product',group:1}],branches:[]};
    case 'fields': return [{name:'PRODUCT',group:1,checked:true,order:0}];
    case 'mapping': return clean?[column]:null;
    case 'cell': return clean?'mappingCell':null;
    case 'dialogControl': return dialog===value.kind?value.control:null;
   }
  };
  const page={
   evaluate:async code=>eval(code),
   waitForTimeout:async ms=>{now+=ms;},
   locator:selector=>({
    click:async options=>{
     if(options.trial)return;
     if(selector==='btnNext'){
      stage++;
      if(stage===2)now+=3000;
     }
     if(selector==='btnApply'){
      applyCount++;
      dialog=null;
      maskedUntil=now+maskMs;
     }
    },
    dblclick:async options=>{if(!options.trial)dialog='EditColumnDefForm';},
    locator:()=>({count:async()=>1,fill:async value=>{column[selector==='edtName'?'name':'label']=value;},press:async()=>{}}),
   }),
  };
  const result=await configureWarehouse(page,input,readNode,inspect,()=>{},pollStudioUntil,
   resolveWarehouseFields,warehouseMappingPlan,warehouseFieldKey,[]);
  assert.equal(applyCount,1,result.error);
  assert.equal(result.verified,settlesInTime,result.error);
  if(settlesInTime){
   assert.equal(stage,3);
   assert.equal(result.configuration.output_mapping.fields[0].name,'Product');
  }else{
   assert.equal(now,deadline);
   assert.equal(result.effect_possible,true);
   assert.match(result.error,/could not verify output layout/);
  }
 });
}
