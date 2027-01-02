import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import {AjvJsonSchemaValidator} from '@modelcontextprotocol/sdk/validation/ajv';
import {NODE_TYPES} from '../lib/node-contracts.mjs';
import {dispatchNodeApi,nodeApiTools} from '../lib/node-api.mjs';
import {validateNodeApplyRequest} from '../lib/node-apply.mjs';
import {buildNodeReadRequest} from '../lib/node-read-contract.mjs';
import {nodeJobResultSchema} from '../lib/node-result-schema.mjs';
import {createCandidateNodeSupport} from '../lib/node-support.mjs';
import {makeExecNodeReadCode,requireExecNodeBase} from '../lib/control-execnode-context.mjs';
import {execNodeConfigurationReadback} from '../lib/control-execnode-readback.mjs';

const ref=(node_id,workflow_id='workflow')=>({document_id:'document',workflow_id,node_id});
const request={
 operation_id:'configure',contract_revision:'1.0.0',document_id:'document',
 workflow_ref:{workflow_id:'workflow',tab_tid:'MF;cntMain;cntWorkspace;Workspace;t.br;tb',prefix:'MF;TF',
  navigation_path:[{tid:'MF;TF;cnrNaviMode;b.s_Workflow',label:'Workflow'}]},
 target:{kind:'new',type:'control.exec_node',position:{x:200,y:200}},mode:'tabular',
 parameters:{base_ref:ref('base'),save_own_configuration:false},inputs:[],mappings:[],finish:'done',
 read:{ports:[],sample_rows:0,require_exact_numbers:true},budgets:{configure_ms:10000,execute_ms:10000,total_ms:20000},
};
const existing={...request,operation_id:'execute',target:{kind:'existing',type:'control.exec_node',ref:ref('exec')},
 parameters:{},finish:'execute',read:{...request.read,ports:[0]}};
const studio={targetOrigin:'https://example.test',targetBuild:'7.4.2'};
const {nodeApplyHandlers,nodeApplyDriverFactory}=createCandidateNodeSupport(studio);
const validate=r=>validateNodeApplyRequest(r,nodeApplyHandlers);
const tableInput={source:ref('new-input'),output:0,input:0};

function executionFixture({input='new-input',links,variableLinks,ownConfiguration=false,baseAvailable=true,
 vendor={Guid:'00000000-0000-0000-0000-000000000001'},modelUnit}={}){
 const initialRequest=existing;
 const node=initialRequest.target.ref;
 const ctx={document_id:node.document_id,workflow_ref:initialRequest.workflow_ref,node,deadline:Date.now()+10000};
 const baseComponent={};
 const base={FGuid:'base',FIconCls:'bg-vendor-icon-calcdata',data:{Component:baseComponent}};
 const exec={FGuid:node.node_id,FIconCls:'bg-vendor-icon-execnode',data:{Component:{
  ReferencedVendor:{BaseComponent:baseAvailable?baseComponent:null,...vendor},
  SaveOwnConfiguration:ownConfiguration,
 }}};
 exec.FPorts=[{FCollection:['Input','Output'].map((direction,FType)=>({
  FType,FSubType:1,parent:exec,data:{},FGuid:direction,FCell:{getAttribute:()=>';'+direction+'_Data-0'},
 }))}];
 class ModelForm {}
 const form=Object.assign(new ModelForm(),{FModelUnit:modelUnit,FDiagram:{FNodes:{FCollection:[base,exec]},FmxGraph:{
  view:{getState:cell=>({shape:{node:cell}})},container:{contains:()=>true},
 }}});
 const bg={IBGExecNodeComponent:{},IBGDerivedModelComponentVendor:{},ObjectEquals:(a,b)=>a===b,app:{
  Version:studio.targetBuild,ModelForm,Application:{FInstance:{FMainForm:{Items:{Workspace:{
   getActiveTab:()=>({Controller:{FController:form}}),
  }}}}},
 }};
 const graph={complete:true,document_id:ctx.document_id,workflow_ref:ctx.workflow_ref,
  links:links??[{source:input,output:0,target:node.node_id,input:0}],
  ...(variableLinks?{variable_links:variableLinks}:{})};
 const executionProcedure=Error('Reached the common execution procedure');
 const driver=parameters=>nodeApplyDriverFactory({
  operation:{id:parameters.operation_id,parameters,nodeTargetAdapter:{observe:async()=>graph}},
  now:Date.now,onRecord:async()=>{},
  async execute(code){
   if(!code.includes('readExecNodeGraph'))throw executionProcedure;
   const page={evaluate:(fn,arg)=>arg.binding
    ?vm.runInNewContext('('+fn.toString()+')(arg)',{arg,bg,location:{origin:studio.targetOrigin},cast:value=>value})
    :{...node,verified:true,surface:'graph',locked:false}};
   return vm.runInNewContext(code)(page);
  },
 });
 const source={parameters:initialRequest,outcome:{status:'SUCCEEDED',cleanup_complete:true,output:{
  node,cleanup_complete:true,execution:{status:'completed'},
  output:{ports:[{port:0,schema:[{index:0,name:'X',label:'X',type:'integer'}]}]},
 }}};
 const reread=()=>dispatchNodeApi({tools:nodeApiTools,async startNodeRead(args){
  const parameters=buildNodeReadRequest(args,source);
  const readDriver=driver(parameters);
  await readDriver.beforeTarget?.(ctx);
  return readDriver.finishGraph(parameters.finish,ctx);
 }},'dock_node_read',{operation_id:'reread',source_operation_id:initialRequest.operation_id,execution:'execute'});
 return {ctx,driver,graph,reread,executionProcedure};
}

test('dock_node_read Execute refuses a saved own configuration or missing base before launch',async()=>{
 for(const options of [{ownConfiguration:true},{baseAvailable:false}]){
  await assert.rejects(executionFixture(options).reread,/saved base and disabled own configuration required/);
 }
});

test('repeating Execute with inputs: [] refuses the retained base Calculator input',async()=>{
 const f=executionFixture({input:'base'});
 await assert.rejects(()=>f.driver(existing).beforeTarget(f.ctx),/instead of the selected Calculator output/);
});

test('Execute permits a requested replacement and verifies the actual input before launch',async()=>{
 const f=executionFixture({input:'base'});
 const driver=f.driver({...existing,inputs:[{...tableInput,replace_existing:true}]});
 await driver.beforeTarget(f.ctx);
 await assert.rejects(()=>driver.finishGraph('execute',f.ctx),/instead of the selected Calculator output/);
 f.graph.links[0].source=tableInput.source.node_id;
 await assert.rejects(()=>driver.finishGraph('execute',f.ctx),error=>error===f.executionProcedure);
});

test('dock_node_read Execute checks the current input and delegates when it is safe',async()=>{
 await assert.rejects(executionFixture({input:'base'}).reread,/instead of the selected Calculator output/);
 const f=executionFixture();
 await assert.rejects(f.reread,error=>error===f.executionProcedure);
});

test('refuses indirect base Calculator ancestors through graph.links',async()=>{
 const requested={...existing,inputs:[{source:ref('filter'),output:0,input:0}]};
 const unlinked=executionFixture({links:[{source:'base',output:0,target:'filter',input:0}]});
 await assert.rejects(()=>unlinked.driver(requested).beforeTarget(unlinked.ctx),/instead of the selected Calculator output/);

 const chain=[{source:'base',output:0,target:'filter',input:0},{source:'filter',output:0,target:'exec',input:0}];
 const linked=executionFixture({links:chain});
 await assert.rejects(()=>linked.driver(existing).beforeTarget(linked.ctx),/instead of the selected Calculator output/);
 await assert.rejects(linked.reread,/instead of the selected Calculator output/);
});

test('refuses indirect base Calculator ancestors through graph.variable_links',async()=>{
 const variableLinks=[{source:'base',output:0,target:'filter',input:0,kind:'variables'}];
 const linked=executionFixture({links:[{source:'filter',output:0,target:'exec',input:0}],variableLinks});
 await assert.rejects(()=>linked.driver(existing).beforeTarget(linked.ctx),/instead of the selected Calculator output/);
 await assert.rejects(linked.reread,/instead of the selected Calculator output/);

 const requested={...existing,inputs:[{source:ref('filter'),output:0,input:0}]};
 const unlinked=executionFixture({links:[],variableLinks});
 await assert.rejects(()=>unlinked.driver(requested).beforeTarget(unlinked.ctx),/instead of the selected Calculator output/);
});

test('replace_existing allows replacing an indirect chain and terminates on upstream cycles',async()=>{
 const chain=[{source:'base',output:0,target:'filter',input:0},{source:'filter',output:0,target:'exec',input:0}];
 const f=executionFixture({links:chain});
 const driver=f.driver({...existing,inputs:[{...tableInput,replace_existing:true}]});
 await driver.beforeTarget(f.ctx);
 await assert.rejects(()=>driver.finishGraph('execute',f.ctx),/instead of the selected Calculator output/);
 f.graph.links[1].source=tableInput.source.node_id;
 await assert.rejects(()=>driver.finishGraph('execute',f.ctx),error=>error===f.executionProcedure);

 const cyclic=executionFixture({links:[
  {source:'a',output:0,target:'b',input:0},
  {source:'b',output:0,target:'a',input:0},
  {source:'a',output:0,target:'new-input',input:0},
  {source:'new-input',output:0,target:'exec',input:0},
 ]});
 const cyclicDriver=cyclic.driver(existing);
 await cyclicDriver.beforeTarget(cyclic.ctx);
 await assert.rejects(()=>cyclicDriver.finishGraph('execute',cyclic.ctx),error=>error===cyclic.executionProcedure);
});

test('vendor readback skips empty or invalid GUIDs at each fallback',async()=>{
 const vendorId='00000000-0000-0000-0000-000000000001';
 const modelUnit={GetReferringVendorItem:()=>({VendorGuid:''}),FindReferringVendor:()=>({VendorGuid:vendorId})};
 for(const options of [{vendor:{Guid:'',VendorGuid:vendorId}},
  {vendor:{Guid:'',VendorGuid:'invalid'},modelUnit}]){
  const f=executionFixture(options);
  await f.driver(existing).beforeTarget(f.ctx);
 }
});

test('the tabular contract admits two calls and preserves existing parameters on Execute',()=>{
 const card=NODE_TYPES['control.exec_node'];
 assert.equal(card.palette_group,'Управление');
 assert.deepEqual([card.tabular_inputs,card.tabular_outputs,card.modes],[1,1,['tabular']]);
 const schema=nodeApiTools.find(t=>t.name==='dock_node_apply').inputSchema;
 const parameters=schema.properties.parameters.properties;
 assert.equal(parameters.base_ref.$ref,'#/$defs/nodeRef');
 assert.equal(schema.$defs.nodeRef.properties.node_id.$ref,'#/$defs/id');
 assert.equal(schema.$defs.id.maxLength,128);
 assert.equal(parameters.save_own_configuration.const,false);
 assert.equal(validate(request).handler.unchangedExecution(request),false);
 const linked={...existing,inputs:[tableInput]};
 assert.equal(validate(linked).handler.unchangedExecution(linked),true);
 assert.deepEqual(validate(existing).graph.target.ref,ref('exec'));
 assert.deepEqual(existing.parameters,{});
});

test('rejects own configuration, foreign refs, premature links and reselection',()=>{
 for(const bad of [
  {...request,parameters:{base_ref:ref('base'),save_own_configuration:true}},
  {...request,parameters:{base_ref:ref('base','other')}},
  {...request,parameters:{}},
  {...request,inputs:[tableInput]},
  {...existing,parameters:request.parameters},
 ])assert.throws(()=>validate(bad),/ExecNode/);
});

test('base preflight resolves duplicate captions by scoped ID and refuses unsupported nodes',()=>{
 const nodes=['base','decoy','loop','reference'].map((id,i)=>({
  label:'Расчёт',ref:ref(id),type:['transform.calculator','transform.calculator','control.loop','unknown'][i],locked:false,
 }));
 const graph={complete:true,document_id:'document',workflow_ref:request.workflow_ref,nodes};
 assert.equal(requireExecNodeBase(graph,ref('base')).ref.node_id,'base');
 assert.equal(requireExecNodeBase(graph,ref('decoy')).ref.node_id,'decoy');
 for(const bad of [ref('loop'),ref('reference'),ref('base','other'),ref('missing')])
  assert.throws(()=>requireExecNodeBase(graph,bad),/ExecNode/);
 assert.throws(()=>requireExecNodeBase({...graph,nodes:[...nodes,nodes[0]]},ref('base')),/ExecNode/);
});

test('completed ExecNode configuration readback matches the job result schema',()=>{
 const operation_id=request.operation_id;
 const node=ref('exec');
 const configuration={
  node,node_context:{...node,surface:'graph'},base_ref:request.parameters.base_ref,
  vendor_id:'vendor',save_own_configuration:false,
  input:{port:0,port_guid:'input'},output:{port:0,port_guid:'output'},
 };
 const phases=[
  {phase:'configure',value:{configuration,validation:'accepted_by_loginom_next'}},
  {phase:'output_mapping',value:{not_applicable:true}},
  {phase:'finish',value:{mode:'done',settings_applied:true,execution_started:false}},
 ].map(({phase,value})=>({phase,receipt_id:operation_id+':'+phase,status:'verified',effect_possible:true,
  value:{...value,verified:true,cleanup_complete:true}}));
 const readback=execNodeConfigurationReadback({node,phases,operation_id});
 assert.equal(readback.kind,'control_exec_node');
 const completed={operation_id,status:'SUCCEEDED',effect_possible:true,cleanup_complete:true};
 const job={
  operation_id,attempt:1,state:'settled',cancel_requested:false,server_stop_requested:false,progress:null,error:null,
  outcome:{...completed,action_key:'node.apply',action_revision:'1.0.0',phase:'completed',error:null,trace:[],
   output:{...completed,node,phases:phases.map(({value,...receipt})=>receipt),
    configuration:{status:'applied',readback},execution:{status:'not_requested',execution_id:null},
    output:{status:'not_refreshed',evidence_ref:null,ports:[]},package_saved:false,warnings:[]}},
 };
 const validateJob=new AjvJsonSchemaValidator().getValidator(nodeJobResultSchema);
 const result=validateJob(job);
 assert.equal(result.valid,true,result.errorMessage);

 readback.save_own_configuration=true;
 assert.equal(validateJob(job).valid,false);
});

test('readExecNodeNative resolves Calculator description from Description or Comment.GetNote().FRawValue',async()=>{
 const node=ref('exec');
 const binding={document_id:node.document_id,workflow_ref:request.workflow_ref,node};
 const readCalculators=async calculators=>{
  const baseComponent={};
  const base={FGuid:'base',FIconCls:'bg-vendor-icon-calcdata',data:{Component:baseComponent}};
  const extra=calculators.map(({id,data={},Comment})=>({
   FGuid:id,FIconCls:'bg-vendor-icon-calcdata',data,...(Comment!==undefined?{Comment}:{}),
  }));
  const exec={FGuid:node.node_id,FIconCls:'bg-vendor-icon-execnode',data:{Component:{
   ReferencedVendor:{BaseComponent:baseComponent,Guid:'00000000-0000-0000-0000-000000000001'},
   SaveOwnConfiguration:false,
  }}};
  exec.FPorts=[{FCollection:['Input','Output'].map((direction,FType)=>({
   FType,FSubType:1,parent:exec,data:{},FGuid:direction,FCell:{getAttribute:()=>';'+direction+'_Data-0'},
  }))}];
  class ModelForm {}
  const form=Object.assign(new ModelForm(),{FDiagram:{FNodes:{FCollection:[base,...extra,exec]},FmxGraph:{
   view:{getState:cell=>({shape:{node:cell}})},container:{contains:()=>true},
  }}});
  const bg={IBGExecNodeComponent:{},IBGDerivedModelComponentVendor:{},ObjectEquals:(a,b)=>a===b,app:{
   Version:studio.targetBuild,ModelForm,Application:{FInstance:{FMainForm:{Items:{Workspace:{
    getActiveTab:()=>({Controller:{FController:form}}),
   }}}}},
  }};
  const code=makeExecNodeReadCode(binding,{origin:studio.targetOrigin,build:studio.targetBuild,
   deadline:Date.now()+10000,calculator_ids:calculators.map(c=>c.id)});
  const page={evaluate:(fn,arg)=>arg.binding
   ?vm.runInNewContext('('+fn.toString()+')(arg)',{arg,bg,location:{origin:studio.targetOrigin},cast:value=>value})
   :{...node,verified:true,surface:'graph',locked:false}};
  return (await vm.runInNewContext(code)(page)).calculators;
 };

 const resolved=await readCalculators([
  {id:'desc-only',data:{Description:'Прямое описание'}},
  {id:'desc-priority',data:{Description:'Прямое описание'},Comment:{GetNote:()=>({FRawValue:'Комментарий'})}},
  {id:'note-when-undef',data:{Description:undefined},Comment:{GetNote:()=>({FRawValue:'Основной источник'})}},
  {id:'note-when-empty',data:{Description:''},Comment:{GetNote:()=>({FRawValue:'Контрольный дубль'})}},
  {id:'empty-no-note',data:{Description:''}},
  {id:'empty-non-string-note',data:{Description:''},Comment:{GetNote:()=>({FRawValue:null})}},
 ]);
 assert.deepEqual(Array.from(resolved,c=>[c.node.node_id,c.description]),[
  ['desc-only','Прямое описание'],
  ['desc-priority','Прямое описание'],
  ['note-when-undef','Основной источник'],
  ['note-when-empty','Контрольный дубль'],
  ['empty-no-note',''],
  ['empty-non-string-note',''],
 ]);

 for(const missing of [
  {id:'missing-both',data:{}},
  {id:'missing-note-value',data:{Description:undefined},Comment:{GetNote:()=>({FRawValue:null})}},
  {id:'missing-note-object',data:{Description:undefined},Comment:{GetNote:()=>null}},
 ]){
  await assert.rejects(()=>readCalculators([missing]),/ExecNode: Calculator description unavailable/);
 }
});
