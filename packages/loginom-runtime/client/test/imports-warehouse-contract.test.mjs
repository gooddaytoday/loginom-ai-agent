import test from 'node:test';
import assert from 'node:assert/strict';
import {validateWarehouseImportParameters, unchangedWarehouseExecution, warehouseFieldKey} from '../lib/imports-warehouse-parameters.mjs';
import {selectWarehouseConnection, warehouseConnectionReference} from '../lib/imports-warehouse-connection.mjs';
import {configureWarehouse,resolveWarehouseFields,warehouseMappingPlan,makeWarehouseConfigureCode} from '../lib/imports-warehouse-procedure.mjs';
import {warehouseImportReadback} from '../lib/imports-warehouse-readback.mjs';
import {pollStudioUntil} from '../lib/studio-ops/shared-browser.mjs';

const id='66666666-6666-6666-6666-666666666666';
const source={connection_id:id, label:'test/warehouse.fdb', warehouse:true};
const request={target:{kind:'new'}, inputs:[], mappings:[], finish:'execute', read:{ports:[0]}};
const warehouse={connection_label:source.label,object_id:'SALES',fields:[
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
 for(const patch of [{connection_id:id},{filter:[]},{variables:[]},{provider:'postgres'},{fields:[]},
  {fields:[{field:'Amount',aggregations:['sum','sum']}]},{fields:[{field:'Amount',aggregations:['median']}]}])
  assert.throws(()=>validate({...warehouse,...patch}),/Warehouse import/);
 assert.throws(()=>validate(warehouse,'dimension'),/aggregations/i);
 assert.throws(()=>validate({...warehouse,fields:[{field:'Product'}]},'dimension',{...request,variable_inputs:[{}]}),/input/i);
});

test('empty parameters rerun an existing node only with execute and empty inputs',()=>{
 const existing={...request,target:{kind:'existing'},parameters:{},mode:'dimension'};
 assert.equal(unchangedWarehouseExecution(existing),true);
 assert.doesNotThrow(()=>validateWarehouseImportParameters({},existing.mode,existing));
 assert.throws(()=>validateWarehouseImportParameters({},'process',request),/new/i);
 assert.throws(()=>validateWarehouseImportParameters({},'dimension',{...existing,finish:'done'}),/execute/i);
 assert.equal(unchangedWarehouseExecution({...existing,inputs:[{}]}),false);
});

test('resolves exact Firebird identity including labels containing a slash',()=>{
 assert.deepEqual(selectWarehouseConnection([source],{connection_label:source.label}),source);
 assert.deepEqual(selectWarehouseConnection([source],{connection_id:'{'+id+'}'}),source);
 assert.throws(()=>selectWarehouseConnection([source],{connection_label:'warehouse.fdb'}),/not found/i);
 assert.throws(()=>selectWarehouseConnection([source,source],{connection_label:source.label}),/ambiguous/i);
 assert.throws(()=>selectWarehouseConnection([{...source,warehouse:false}],{connection_id:id}),/Firebird/i);
 assert.throws(()=>selectWarehouseConnection([source],{connection_id:id},'another-card'),/different/i);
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
  connection:{...source,provider:'warehouse',reference_node_id:'ref',connection_string:'private-sentinel'}};
 const entry=(phase,value)=>({phase,receipt_id:'op:'+phase,status:'verified',
  value:{verified:true,cleanup_complete:true,...value}});
 const phases=[entry('configure',{configuration:configured}),entry('node_finish',{settings_applied:true,mode:'done'}),entry('finish',{})];
 const output=warehouseImportReadback({node,phases,operation_id:'op'});
 assert.equal(output.kind,'warehouse_import');
 assert.equal(output.object_id,'SALES');
 assert.equal(JSON.stringify(output).includes('private-sentinel'),false);
 assert.throws(()=>warehouseImportReadback({node:{...node,node_id:'other'},phases,operation_id:'op'}),/owned/i);
});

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
