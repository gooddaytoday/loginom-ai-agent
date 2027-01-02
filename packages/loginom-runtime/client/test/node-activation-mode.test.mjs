import test from "node:test";
import assert from "node:assert/strict";
import {evaluateApplyActivationMode,readNodeActivationModeBrowser,verifyApplyActivationMode} from "../lib/node-activation-mode.mjs";
import {createNodeProcedure} from "../lib/node-procedure.mjs";
import {buildNodeReadRequest,nodeReadHandler} from "../lib/node-read-contract.mjs";

const node={document_id:"doc",workflow_id:"wf",node_id:"nn"};

test("released neural_net_class read preserves table and Summary variable ports without Execute",()=>{
 const req={contract_revision:"1.0.0",document_id:"doc",finish:"execute",
  target:{kind:"existing",type:"datamining.neural_net_class",ref:node},
  workflow_ref:{workflow_id:"wf",prefix:"MF;TF-1",tab_tid:"MF;cntMain;cntWorkspace;Workspace;t.br;tb-1",navigation_path:[{tid:"s",label:"Scenario"}]},
  read:{ports:[0],variable_ports:[0],sample_rows:10,require_exact_numbers:true}};
 const released={parameters:req,outcome:{status:"FAILED",cleanup_complete:true,output:{
  operation_id:"nn-op",pending_phase:null,checkpoint_kind:"local_node_released",released_phase:"read",
  node,cleanup_complete:true,execution:{status:"completed",execution_id:"exec"},
  configuration:{status:"applied",readback:{
   kind:"neural_net_class",scope:"observed_before_verified_finish",values_are:"observed_ui_values",node,
   receipt_ids:["input_mapping","configure","output_mapping","finish"].map(p=>"nn-op:"+p),
  }},
  phases:["input_mapping","configure","output_mapping","finish","execute"].map(p=>({phase:p,status:"verified",receipt_id:"nn-op:"+p})),
 }}};
 const read=buildNodeReadRequest({operation_id:"reread",source_operation_id:"nn-op"},released);
 assert.equal(read.parameters.source_execution_id,"exec");
 assert.equal(read.parameters.observed_schema,true);
 assert.deepEqual(read.read.ports,[0]);
 assert.deepEqual(read.read.variable_ports,[0]);
 nodeReadHandler({}).validate(read.parameters,read.mode,read);
 assert.throws(()=>buildNodeReadRequest({operation_id:"br",source_operation_id:"op:br1"},{
  kind:"browser_recovery",status:"continuable",facts:["node_released_on_quiet_graph"],
  node,execution:{status:"completed"},request:req,
 }),/original released neural classification operation/);
 const recovered=buildNodeReadRequest({operation_id:"br2",source_operation_id:"op:br2"},{
  kind:"browser_recovery",status:"continuable",facts:["node_released_on_quiet_graph"],
  node,request:req,
 });
 assert.deepEqual(recovered.read.variable_ports,[0]);
});

test('readNodeActivationModeBrowser runs standalone without module-scope closure',()=>{
 const els={
  'rb-DefinesByCommandLine':{id:'rb-DefinesByCommandLine'},
  'rb-AlwaysRun':{id:'rb-AlwaysRun'},
  'rb-AlwaysTeach':{id:'rb-AlwaysTeach'},
 };
 const form={id:'form-el',checkVisibility:()=>true,querySelectorAll:sel=>{
  const m=/rb(\w+)/.exec(sel);
  return m?[els['rb-'+m[1]]]:[];
 }};
 const values={'rb-DefinesByCommandLine':true,'rb-AlwaysRun':false,'rb-AlwaysTeach':false};
 const fn=new Function('document','globalThis','return ('+readNodeActivationModeBrowser.toString()+')();');
 const res=fn(
  {querySelectorAll:sel=>sel==='[data-tid="ConfigureBatchProcModesForm"]'?[form]:[]},
  {
   bg:{app:{Application:{FInstance:{FMainForm:{Items:{Workspace:{getActiveTab:()=>({Controller:{FController:{FDiagram:{FIsSubmodel:false}}}})}}}}}}},
   Ext:{getCmp:id=>els[id]?{el:{dom:els[id]},getValue:()=>values[id]}:null},
  },
 );
 assert.deepEqual(res,{verified:true,own_mode:'command_line',is_submodel:false});
});

test('evaluateApplyActivationMode enforces own and native submodel rules (ignoring path depth)',()=>{
 assert.deepEqual(evaluateApplyActivationMode({verified:true,own_mode:'always_run',is_submodel:true}),
  {verified:true,own_mode:'always_run',is_submodel:true,safe_for_apply:true});
 assert.deepEqual(evaluateApplyActivationMode({verified:true,own_mode:'command_line',is_submodel:false}),
  {verified:true,own_mode:'command_line',is_submodel:false,safe_for_apply:true});
 assert.throws(()=>evaluateApplyActivationMode({verified:true,own_mode:'always_teach',is_submodel:false}),
  error=>error.code==='NODE_APPLY_ALWAYS_TEACH');
 assert.throws(()=>evaluateApplyActivationMode({verified:true,own_mode:'command_line',is_submodel:true}),
  error=>error.code==='NODE_APPLY_ACTIVATION_MODE_UNSAFE');
 assert.throws(()=>evaluateApplyActivationMode({verified:true,own_mode:'command_line',is_submodel:null}),
  error=>error.code==='NODE_APPLY_ACTIVATION_MODE_UNSAFE');
 assert.throws(()=>evaluateApplyActivationMode({verified:false,reason:'missing'}),
  error=>error.code==='NODE_APPLY_ACTIVATION_MODE_UNVERIFIED');
});

function procedureFixture({own_mode='command_line',is_submodel=false,failCancel=false}={}){
 const workflow_ref={workflow_id:'wf',prefix:'MF;TF-1',tab_tid:'MF;cntMain;cntWorkspace;Workspace;t.br;tb-1',
  navigation_path:[{tid:'p1',label:'Root'},{tid:'p2',label:'Group'},{tid:'p3',label:'Scenario'}]};
 const binding={document_id:'doc',workflow_ref,node};
 const prepared={verified:true,...node,surface:'graph',tid:'MF;TF-1;Graph;CLOPE',locked:false};
 let stage='graph';
 const actions=[],roots=[],records=[];
 const state=()=>({
  origin:'https://app.loginom.ai/',loginom_build:'7.4.2',workflow_ref,dom_epoch:{document:'dom',revision:1},
  prepared_node_context:prepared,graph_identity:{status:'observed',container_ref:'ui-diagram',native_prefix:'MF;TF-1;Graph;'},
  scan:{complete:true},wizard:{status:'absent'},
  ui:{
   dialogs:stage==='dialog'?[{ref:'ui-batch-dlg',identity:{anchor_tid:'ConfigureBatchProcModesForm',path:[]}}]:[],
   masks:stage==='dialog'?[{kind:'modal_background',dialog_ref:null,target_tid:'MF;TF-1;ModelForm',ref:'ui-mask'}]:[],
   truncated:{dialogs:false,masks:false},
   elements:stage==='graph'
    ?[{tid:'MF;TF-1;ModelForm;cmpDiagram',ref:'ui-diagram',scope:'graph',kind:'graph',allowed_actions:[]},
      {tid:'MF;TF-1;Graph;CLOPE',ref:'ui-body',scope:'graph',kind:'graph',graph_node:{part:'body'},
       identity:{anchor_tid:'MF;TF-1;Graph;CLOPE',path:[]},signature:{tag:'g',native_graph:{node_id:'clope',identity:['cell']}},
       allowed_actions:['click','right_click'],interaction:{state:'point_observed'}}]
    :stage==='menu'
     ?[{tid:'mn',ref:'ui-mn',scope:'menu',kind:'menu',allowed_actions:[]},
       {tid:'mn;mniNodeBatchMode',ref:'ui-batch-item',scope:'menu',kind:'menu_item',
        identity:{anchor_tid:'mn;mniNodeBatchMode',path:[]},signature:{tag:'a'},allowed_actions:['click'],interaction:{state:'point_observed'}}]
     :[{tid:'ConfigureBatchProcModesForm',ref:'ui-batch-dlg',scope:'dialog',kind:'dialog',allowed_actions:[]},
       {tid:'ConfigureBatchProcModesForm;btnCancel',ref:'ui-cancel',scope:'dialog',kind:'button',
        identity:{anchor_tid:'ConfigureBatchProcModesForm;btnCancel',path:[]},signature:{tag:'a',dialog_ref:'ui-batch-dlg'},
        allowed_actions:['click'],interaction:{state:'point_observed'}}],
  },
 });
 const operation={id:'act-op',deadline:10000,action:{action_key:'node.apply',revision:'1'}};
 const channel=createNodeProcedure({
  operation,preparedNodeContext:binding,targetOrigin:'https://app.loginom.ai/',targetBuild:'7.4.2',
  now:()=>1,wait:async()=>{},record:async e=>{records.push(e);return structuredClone(e);},
  wrapMutation:(code,reference)=>({reference,code}),
  execute:async req=>{
   if(typeof req==='string'){
    if(req.includes('function workspaceUiCapability')){
     const discover=req.includes('"discover_roots":true');
     if(!discover)roots.push(/"root_ref":"([^"]+)"/.exec(req)?.[1]??null);
     return {status:'SUCCEEDED',output:state()};
    }
    if(req.includes('activation_mode_owner')){
     assert.equal(req.includes("const formTid='ConfigureBatchProcModesForm'"),true);
     return {verified:stage==='dialog',own_mode,is_submodel,node_context:prepared};
    }
    throw Error('unexpected read: '+req.slice(0,80));
   }
   const ref=req.reference;
   const action=records.findLast(r=>r.internal_operation_id===ref.id&&r.action)?.action;
   actions.push(action);
   if(action.verb==='right_click')stage='menu';
   else if(action.ref==='ui-batch-item')stage='dialog';
   else if(action.ref==='ui-cancel'){
    if(failCancel)throw Error('cancel transport failed');
    stage='graph';
   }
   return {status:'SUCCEEDED',operation_id:ref.id,action_key:ref.action_key,phase:'applied',effect_possible:true,cleanup_complete:true,trace:[]};
  },
 });
 return {channel,actions,roots,stage:()=>stage};
}

test('verifyApplyActivationMode works end-to-end through real createNodeProcedure with modal mask and deep path',async()=>{
 const ok=procedureFixture({own_mode:'command_line',is_submodel:false});
 const proof=await verifyApplyActivationMode(ok.channel,node);
 assert.deepEqual(proof,{verified:true,own_mode:'command_line',is_submodel:false,safe_for_apply:true});
 assert.deepEqual(ok.actions.map(a=>a.verb==='right_click'?'right_click':a.ref),['right_click','ui-batch-item','ui-cancel']);
 assert.equal(ok.roots.includes('ui-mn'),true,'menu observation must scope to mn root');
 assert.equal(ok.roots.includes('ui-batch-dlg'),true,'dialog observation must scope to ConfigureBatchProcModesForm root');
 assert.equal(ok.stage(),'graph');

 const teach=procedureFixture({own_mode:'always_teach',is_submodel:false});
 await assert.rejects(()=>verifyApplyActivationMode(teach.channel,node),
  error=>error.code==='NODE_APPLY_ALWAYS_TEACH'
   &&error.nodePhaseRefusal?.phase==='finish'
   &&error.nodePhaseRefusal?.status==='FAILED'
   &&error.nodePhaseRefusal?.effect_possible===false
   &&error.nodePhaseRefusal?.cleanup_complete===true
   &&error.nodePhaseRefusal?.verification==='apply_activation_mode_refused'
   &&error.nodePhaseRefusal?.node?.node_id===node.node_id);
 assert.equal(teach.stage(),'graph');

 const badCancel=procedureFixture({own_mode:'always_teach',is_submodel:false,failCancel:true});
 await assert.rejects(()=>verifyApplyActivationMode(badCancel.channel,node),
  error=>error.nodePhaseRefusal===undefined&&/cancel transport failed/.test(error.message));
 assert.equal(badCancel.stage(),'dialog');
});

test('released neural_net_class reread enforces prediction schema and Summary predictor order',async()=>{
 const {createNodeReadDrivers}=await import('../lib/node-read-driver.mjs');
 const workflow_ref={workflow_id:'wf',prefix:'MF;TF-1',tab_tid:'MF;cntMain;cntWorkspace;Workspace;t.br;tb-1',navigation_path:[{tid:'s',label:'Scenario'}]};
 const execId='doc:root:1';
 const req={operation_id:'reread',contract_revision:'1.0.0',document_id:'doc',workflow_ref,
  target:{kind:'existing',type:'datamining.neural_net_class',ref:node},inputs:[],
  mode:'read_existing_output',parameters:{source_operation_id:'nn-op',execution_policy:'existing',source_execution_id:execId,
   observed_schema:true,schemas:[{port:0,schema:null}]},
  mappings:[],finish:'done',read:{ports:[0],sample_rows:10,require_exact_numbers:true},
  budgets:{configure_ms:10000,execute_ms:10000,total_ms:30000}};
 const sourceHistory=[{request:{operation_id:'nn-op'},outcome:{output:{node,execution:{status:'completed',execution_id:execId},
  configuration:{readback:{kind:'neural_net_class',input_fields:['X','Y'],target_field:'Class'}}}}}];
 const baseSchema=[
  {name:'PredictedClsID',type:'integer'},{name:'ActualClsID',type:'integer'},{name:'Class_predicted',type:'string'},
  {name:'PredictedClsProb',type:'real'},{name:'GiniIndex',type:'real'},
  {name:'X',type:'real'},{name:'Y',type:'real'},{name:'Class',type:'string'},
 ];
 const makeOutput=schema=>({port:0,fresh:true,freshness_basis:'completed_execution_port_source',execution_id:execId,sample_complete:true,schema,
  sample:[[{type:'integer',is_null:false,value:0},{type:'integer',is_null:false,value:0},{type:'string',is_null:false,value:'A'},
   {type:'real',is_null:false,value:0.9},{type:'real',is_null:false,value:0.1}]]});
 const runRead=async schema=>{
  const drivers=createNodeReadDrivers({
   operation:{id:'reread',action:{action_key:'node.apply',revision:'1'},parameters:req,nodeApply:{request:req,phases:[]}},
   execute:async code=>{
    if(typeof code==='string'&&code.includes('existingOutput'))return {verified:true,show_completed:true,inventory_complete:true,
     root_id:'root',node_context:{...node,verified:true,surface:'graph'},native_state:{active:true,running:false,locked:false},
     processes:[{process_id:'1',record_id:'g',parent_id:null,error:false,children_loaded:true,progress_state:{verified:true,source:'native_progress_record',state:'completed'}},
      {process_id:'1.1',record_id:'c',parent_id:'1',error:false,progress_state:{verified:true,source:'native_progress_record',state:'completed'},
       owner:{verified:true,node_id:node.node_id,source:'native_process_model_identity'}}]};
    return {verified:true,cleanup_complete:true,node_context:{...node,verified:true},output:makeOutput(schema)};
   },
   onRecord:async e=>structuredClone(e),now:()=>1,receiptOptions:()=>({}),nodeHistory:()=>sourceHistory,
  },{targetOrigin:'https://app.loginom.ai/',targetBuild:'7.4.2',handler:{}});
  await drivers.verifySource({}, {document_id:'doc',workflow_ref,node,deadline:10000,receipt_id:'reread:source'});
  return drivers.readOutput(req.read,{document_id:'doc',workflow_ref,node,execution:{verified:true,owner_verified:true,execution_id:execId},deadline:10000,receipt_id:'reread:read'});
 };
 const okOut=await runRead(baseSchema);
 assert.equal(okOut.ports.length,1);
 const renamed=baseSchema.map(f=>f.name==='PredictedClsProb'?{...f,name:'RenamedProb'}:f);
 await assert.rejects(()=>runRead(renamed),error=>error.code==='NODE_READ_SCHEMA_CHANGED');

 const {readNeuralNetClassSummary}=await import('../lib/neural-net-class-readback.mjs');
 const names=['TotalSamples','TotalSelectedSamples','TrainSamples','TrainRMSError','TrainClsErrorPercentage','TrainAvgCE',
  'GTest_X','GTestDF_X','GTestPValue_X','MutualInf_X','GTest_Y','GTestDF_Y','GTestPValue_Y','MutualInf_Y'];
 const mkVars=list=>list.map((name,index)=>{
  const type=/^(?:Total|TrainSamples|GTestDF_)/.test(name)?'integer':'real';
  return {index,name,type,cell:{type,is_null:false,value:0}};
 });
 const ch=list=>({readVariablePort:async()=>({verified:true,cleanup_complete:true,
  output:{port:0,kind:'variables',native_source:'VariablesForm',source:'execution',fresh:true,execution_id:execId,
   complete:true,count:list.length,variables:mkVars(list)}})});
 await readNeuralNetClassSummary(ch(names),{execution:{execution_id:execId},predictorNames:['X','Y']});
 const swapped=[...names.slice(0,6),...names.slice(10),...names.slice(6,10)];
 await assert.rejects(()=>readNeuralNetClassSummary(ch(swapped),{execution:{execution_id:execId},predictorNames:['X','Y']}),
  /Summary schema differs/);
});